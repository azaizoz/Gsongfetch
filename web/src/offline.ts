/** Offline storage (Phase 4 + PLAN-V2 Phase 3): hand-rolled IndexedDB,
 * no new dependency.
 *
 * Three stores:
 * - albums: album metadata + cover Blob (one copy per album)
 * - tracks: track metadata + audio Blob + cover Blob, indexed by albumId
 * - collections: what the user asked this device to keep -- a saved
 *   album, a downloaded playlist, or All-music saves -- as song keys.
 *
 * Audio is stored once per song, however many collections use it.
 * Removing a collection (or one song from it) deletes audio only when
 * no remaining saved collection still needs that song key. Saves from
 * before collections existed are migrated on first read: each saved
 * album shell becomes an album collection holding its tracks.
 *
 * Saving fetches every missing track first, then writes shells +
 * tracks + collection in ONE transaction, so a failure (including
 * QuotaExceededError) never leaves a partial save behind.
 * Already-saved tracks are skipped.
 */
import type { Album, Playlist, Song, Track } from "./api";
import {
  ALL_MUSIC_COLLECTION_ID,
  albumCollectionId,
  friendlySaveError,
  neededKeys,
  playlistCollectionId,
  sortSavedTracks,
  tracksToPrune,
  unionEntries,
} from "./offlineLogic";
import type { SavedCollection, SavedCollectionEntry } from "./offlineLogic";
import { createTimeout } from "./timeout";

export type SavedAlbumMeta = {
  id: string;
  title: string;
  artist: string;
  albumArtist: string;
  year: string;
  genre: string;
  trackCount: number;
  coverSize: number;
  savedAt: string;
};

export type SavedTrackMeta = {
  id: string;
  albumId: string;
  /** Stable song key, when saved after PLAN-V2 Phase 1. Older saves
   * have none and are matched by track id instead. */
  songKey?: string;
  title: string;
  artist: string;
  disc: number;
  track: number;
  duration: number;
  size: number;
  savedAt: string;
};

type AlbumRecord = SavedAlbumMeta & { cover: Blob | null };
type TrackRecord = SavedTrackMeta & { audio: Blob; cover: Blob | null };

export type SaveProgress = {
  done: number;
  total: number;
  bytes: number;
  currentTitle: string;
};

const DB_NAME = "songfetch-offline";
const DB_VERSION = 2;

let dbPromise: Promise<IDBDatabase> | null = null;

function openDb(): Promise<IDBDatabase> {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const request = indexedDB.open(DB_NAME, DB_VERSION);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains("albums")) {
          db.createObjectStore("albums", { keyPath: "id" });
        }
        if (!db.objectStoreNames.contains("tracks")) {
          const tracks = db.createObjectStore("tracks", { keyPath: "id" });
          tracks.createIndex("albumId", "albumId", { unique: false });
        }
        if (!db.objectStoreNames.contains("collections")) {
          db.createObjectStore("collections", { keyPath: "id" });
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  }
  return dbPromise;
}

function requestToPromise<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function transactionDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error ?? new Error("Storage transaction aborted."));
  });
}

async function readAll(): Promise<{
  albums: AlbumRecord[];
  tracks: TrackRecord[];
  collections: SavedCollection[];
}> {
  const db = await openDb();
  const tx = db.transaction(["albums", "tracks", "collections"], "readonly");
  const [albums, tracks, collections] = await Promise.all([
    requestToPromise(tx.objectStore("albums").getAll() as IDBRequest<AlbumRecord[]>),
    requestToPromise(tx.objectStore("tracks").getAll() as IDBRequest<TrackRecord[]>),
    requestToPromise(
      tx.objectStore("collections").getAll() as IDBRequest<SavedCollection[]>,
    ),
  ]);
  return { albums, tracks, collections };
}

/** Collections for tracks no collection needs yet: saves from before
 * collections existed (or an interrupted write). Each such track joins
 * an album collection for its album shell, so existing saved music
 * keeps working and stays removable. */
function migratedCollections(
  albums: AlbumRecord[],
  tracks: TrackRecord[],
  collections: SavedCollection[],
): SavedCollection[] {
  const needed = neededKeys(collections);
  const orphans = tracks.filter(
    (track) =>
      !needed.has(`track:${track.id}`) &&
      !(track.songKey && needed.has(track.songKey)),
  );
  if (!orphans.length) return [];
  const byAlbum = new Map<string, TrackRecord[]>();
  for (const track of orphans) {
    const group = byAlbum.get(track.albumId) ?? [];
    group.push(track);
    byAlbum.set(track.albumId, group);
  }
  const out: SavedCollection[] = [];
  for (const [albumId, group] of byAlbum) {
    const shell = albums.find((album) => album.id === albumId);
    const entries = sortSavedTracks(group).map((track) => ({
      key: track.songKey ?? `track:${track.id}`,
      title: track.title,
      artist: track.artist,
    }));
    const existing = collections.find(
      (collection) => collection.id === albumCollectionId(albumId),
    );
    out.push({
      id: albumCollectionId(albumId),
      kind: "album",
      title: shell?.title ?? existing?.title ?? "Saved album",
      albumId,
      entries: unionEntries(existing?.entries ?? [], entries),
      songKeys: [
        ...new Set([
          ...(existing?.songKeys ?? []),
          ...entries.map((entry) => entry.key),
        ]),
      ],
      updatedAt: new Date().toISOString(),
    });
  }
  return out;
}

export async function listSaved(): Promise<{
  albums: SavedAlbumMeta[];
  tracks: SavedTrackMeta[];
  collections: SavedCollection[];
}> {
  const { albums, tracks, collections } = await readAll();
  const migrated = migratedCollections(albums, tracks, collections);
  let allCollections = collections;
  if (migrated.length) {
    const db = await openDb();
    const tx = db.transaction("collections", "readwrite");
    for (const collection of migrated) {
      tx.objectStore("collections").put(collection);
    }
    await transactionDone(tx);
    const byId = new Map(collections.map((c) => [c.id, c]));
    for (const collection of migrated) byId.set(collection.id, collection);
    allCollections = [...byId.values()];
  }
  return {
    albums: albums.map(({ cover: _cover, ...meta }) => meta),
    tracks: tracks.map(({ audio: _audio, cover: _cover, ...meta }) => meta),
    collections: allCollections,
  };
}

export async function getTrackAudio(id: string): Promise<Blob | null> {
  const db = await openDb();
  const record = await requestToPromise(
    db.transaction("tracks", "readonly").objectStore("tracks").get(id) as IDBRequest<
      TrackRecord | undefined
    >,
  );
  return record?.audio ?? null;
}

export async function getAlbumCover(id: string): Promise<Blob | null> {
  const db = await openDb();
  const record = await requestToPromise(
    db.transaction("albums", "readonly").objectStore("albums").get(id) as IDBRequest<
      AlbumRecord | undefined
    >,
  );
  return record?.cover ?? null;
}

async function getCollection(id: string): Promise<SavedCollection | null> {
  const db = await openDb();
  const record = await requestToPromise(
    db.transaction("collections", "readonly").objectStore("collections").get(id) as IDBRequest<
      SavedCollection | undefined
    >,
  );
  return record ?? null;
}

/** One transaction: apply puts/deletes, then prune audio (and orphan
 * album shells) that no remaining saved collection needs. Returns how
 * many track audios were pruned. */
async function writeAndPrune(change: {
  albums?: AlbumRecord[];
  tracks?: TrackRecord[];
  collections?: SavedCollection[];
  deleteCollectionIds?: string[];
}): Promise<number> {
  const db = await openDb();
  const tx = db.transaction(["albums", "tracks", "collections"], "readwrite");
  for (const album of change.albums ?? []) tx.objectStore("albums").put(album);
  for (const track of change.tracks ?? []) tx.objectStore("tracks").put(track);
  for (const collection of change.collections ?? []) {
    tx.objectStore("collections").put(collection);
  }
  for (const id of change.deleteCollectionIds ?? []) {
    tx.objectStore("collections").delete(id);
  }
  const [collections, tracks, albums] = await Promise.all([
    requestToPromise(
      tx.objectStore("collections").getAll() as IDBRequest<SavedCollection[]>,
    ),
    requestToPromise(tx.objectStore("tracks").getAll() as IDBRequest<TrackRecord[]>),
    requestToPromise(tx.objectStore("albums").getAll() as IDBRequest<AlbumRecord[]>),
  ]);
  const pruned = tracksToPrune(tracks, collections);
  const prunedIds = new Set(pruned.map((track) => track.id));
  for (const track of pruned) tx.objectStore("tracks").delete(track.id);
  const remaining = tracks.filter((track) => !prunedIds.has(track.id));
  const albumCollectionIds = new Set(
    collections
      .filter((collection) => collection.kind === "album" && collection.albumId)
      .map((collection) => collection.albumId as string),
  );
  for (const album of albums) {
    const stillUsed =
      albumCollectionIds.has(album.id) ||
      remaining.some((track) => track.albumId === album.id);
    if (!stillUsed) tx.objectStore("albums").delete(album.id);
  }
  await transactionDone(tx);
  return pruned.length;
}

/** Migration of pre-collection saves must happen before any write,
 * or pruning could mistake legacy saved tracks for unneeded audio.
 * listSaved performs it; every write waits for that once. */
let migrationPromise: Promise<void> | null = null;
function ensureMigrated(): Promise<void> {
  if (!migrationPromise) {
    migrationPromise = listSaved().then(() => undefined);
  }
  return migrationPromise;
}

/** Remove one saved collection from this device. Audio still needed by
 * another saved album/playlist/All-music save stays. */
export async function deleteSavedCollection(
  collectionId: string,
): Promise<{ pruned: number }> {
  await ensureMigrated();
  const pruned = await writeAndPrune({ deleteCollectionIds: [collectionId] });
  return { pruned };
}

/** Remove one song from one saved collection. A playlist snapshot
 * keeps the entry (shown unsaved, skipped offline); album and
 * All-music collections drop it. Audio is pruned only when nothing
 * else saved needs the song. */
export async function removeTrackFromCollection(
  collectionId: string,
  key: string,
): Promise<{ pruned: number }> {
  await ensureMigrated();
  const collection = await getCollection(collectionId);
  if (!collection) return { pruned: 0 };
  const next: SavedCollection = {
    ...collection,
    songKeys: collection.songKeys.filter((k) => k !== key),
    entries:
      collection.kind === "playlist"
        ? collection.entries
        : collection.entries.filter((entry) => entry.key !== key),
    updatedAt: new Date().toISOString(),
  };
  if (next.kind !== "playlist" && next.entries.length === 0) {
    return deleteSavedCollection(collectionId);
  }
  const pruned = await writeAndPrune({ collections: [next] });
  return { pruned };
}

async function fetchBlob(url: string, onBytes?: (bytes: number) => void): Promise<Blob> {
  // Stall-aware bound: abort if no bytes arrive for 15s (headers count
  // as the first chunk). A slow-but-moving transfer over Tailscale is
  // fine; a server that accepts and never answers is not.
  const timeout = createTimeout(15000);
  try {
    const response = await fetch(url, {
      credentials: "same-origin",
      signal: timeout.signal,
    });
    if (!response.ok) {
      throw new Error(
        response.status === 401
          ? "Your session expired. Sign in again, then save the album."
          : "Your home PC could not send this track. Try again.",
      );
    }
    if (!response.body) return await response.blob();
    const reader = response.body.getReader();
    const chunks: BlobPart[] = [];
    let received = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      timeout.reset();
      chunks.push(value);
      received += value.byteLength;
      onBytes?.(received);
    }
    return new Blob(chunks, {
      type: response.headers.get("Content-Type") ?? "application/octet-stream",
    });
  } catch (err) {
    if (timeout.timedOut) {
      throw new Error("Your home PC stopped answering. Check it is awake and try again.");
    }
    throw err;
  } finally {
    timeout.clear();
  }
}

function albumRecord(album: Album, cover: Blob | null): AlbumRecord {
  return {
    id: album.id,
    title: album.title,
    artist: album.artist,
    albumArtist: album.albumArtist,
    year: album.year,
    genre: album.genre,
    trackCount: album.trackCount,
    coverSize: cover?.size ?? 0,
    savedAt: new Date().toISOString(),
    cover,
  };
}

function trackRecord(album: Album, track: Track, audio: Blob, cover: Blob | null): TrackRecord {
  return {
    id: track.id,
    albumId: album.id,
    songKey: track.songKey,
    title: track.title,
    artist: track.artist,
    disc: track.disc,
    track: track.track,
    duration: track.duration,
    size: audio.size,
    savedAt: new Date().toISOString(),
    audio,
    cover,
  };
}

async function fetchCover(album: Album): Promise<Blob | null> {
  if (!album.coverUrl) return null;
  try {
    return await fetchBlob(album.coverUrl);
  } catch {
    return null; // Music matters more than artwork; generated art is the fallback.
  }
}

function trackEntry(track: Track): SavedCollectionEntry {
  return {
    key: track.songKey ?? `track:${track.id}`,
    title: track.title,
    artist: track.artist,
  };
}

function grownCollection(
  existing: SavedCollection | null,
  base: Omit<SavedCollection, "entries" | "songKeys" | "updatedAt">,
  added: SavedCollectionEntry[],
): SavedCollection {
  const entries = unionEntries(existing?.entries ?? [], added);
  return {
    ...base,
    entries,
    songKeys: entries.map((entry) => entry.key),
    updatedAt: new Date().toISOString(),
  };
}

/** Save every not-yet-saved track of an album, atomically, and record
 * the album as a saved collection. A track whose song key is already
 * saved (via another album copy, a playlist or All music) is not
 * fetched again, so the same song is never stored twice -- but the
 * album collection still claims it, so removing the other collection
 * later keeps the audio. */
export async function saveAlbumToDevice(
  album: Album,
  alreadySaved: ReadonlySet<string>,
  onProgress: (progress: SaveProgress) => void,
  alreadySavedSongKeys: ReadonlySet<string> = new Set(),
): Promise<{ saved: number; skipped: number }> {
  await ensureMigrated();
  const missing = album.tracks.filter(
    (track) =>
      !alreadySaved.has(track.id) &&
      !(track.songKey && alreadySavedSongKeys.has(track.songKey)),
  );
  const existing = await getCollection(albumCollectionId(album.id));
  const cover = await fetchCover(album);
  const records: TrackRecord[] = [];
  let bytes = 0;
  for (const [index, track] of missing.entries()) {
    onProgress({ done: index, total: missing.length, bytes, currentTitle: track.title });
    const before = bytes;
    const audio = await fetchBlob(track.streamUrl, (received) => {
      onProgress({
        done: index,
        total: missing.length,
        bytes: before + received,
        currentTitle: track.title,
      });
    });
    bytes += audio.size;
    records.push(trackRecord(album, track, audio, cover));
    onProgress({ done: index + 1, total: missing.length, bytes, currentTitle: track.title });
  }
  const collection = grownCollection(
    existing,
    {
      id: albumCollectionId(album.id),
      kind: "album",
      title: album.title,
      albumId: album.id,
    },
    album.tracks.map(trackEntry),
  );
  try {
    await writeAndPrune({
      albums: [albumRecord(album, cover)],
      tracks: records,
      collections: [collection],
    });
  } catch (err) {
    // One transaction: nothing partial was written.
    throw new Error(friendlySaveError(err));
  }
  return { saved: records.length, skipped: album.tracks.length - missing.length };
}

/** Save one track and claim it for its album collection. When the
 * audio is already on the device (saved via a playlist or All music)
 * nothing is fetched; the album collection simply claims the song. */
export async function saveTrackToDevice(
  album: Album,
  track: Track,
  onProgress: (progress: SaveProgress) => void,
  alreadySaved = false,
): Promise<void> {
  await ensureMigrated();
  const existing = await getCollection(albumCollectionId(album.id));
  const cover = await fetchCover(album);
  const records: TrackRecord[] = [];
  let size = 0;
  if (!alreadySaved) {
    onProgress({ done: 0, total: 1, bytes: 0, currentTitle: track.title });
    const audio = await fetchBlob(track.streamUrl, (received) =>
      onProgress({ done: 0, total: 1, bytes: received, currentTitle: track.title }),
    );
    size = audio.size;
    records.push(trackRecord(album, track, audio, cover));
  }
  const collection = grownCollection(
    existing,
    {
      id: albumCollectionId(album.id),
      kind: "album",
      title: album.title,
      albumId: album.id,
    },
    [trackEntry(track)],
  );
  try {
    await writeAndPrune({
      albums: [albumRecord(album, cover)],
      tracks: records,
      collections: [collection],
    });
  } catch (err) {
    throw new Error(friendlySaveError(err));
  }
  onProgress({ done: 1, total: 1, bytes: size, currentTitle: track.title });
}

/** Fetch the missing songs once each, with one cover fetch per album.
 * `shellFor` may return an album shell to store for cover/metadata. */
async function fetchSongRecords(
  missing: Song[],
  coverUrlFor: (song: Song) => string | null,
  shellFor: (song: Song, cover: Blob | null) => AlbumRecord | null,
  onProgress: (progress: SaveProgress) => void,
): Promise<{ records: TrackRecord[]; shells: AlbumRecord[] }> {
  const covers = new Map<string, Blob | null>();
  const shells = new Map<string, AlbumRecord>();
  const records: TrackRecord[] = [];
  let bytes = 0;
  for (const [index, song] of missing.entries()) {
    onProgress({ done: index, total: missing.length, bytes, currentTitle: song.title });
    if (!covers.has(song.albumId)) {
      const coverUrl = coverUrlFor(song);
      let cover: Blob | null = null;
      if (coverUrl) {
        try {
          cover = await fetchBlob(coverUrl);
        } catch {
          cover = null; // Music matters more than artwork.
        }
      }
      covers.set(song.albumId, cover);
      const shell = shellFor(song, cover);
      if (shell && !shells.has(shell.id)) shells.set(shell.id, shell);
    }
    const cover = covers.get(song.albumId) ?? null;
    const before = bytes;
    const audio = await fetchBlob(song.streamUrl, (received) => {
      onProgress({
        done: index,
        total: missing.length,
        bytes: before + received,
        currentTitle: song.title,
      });
    });
    bytes += audio.size;
    records.push({
      id: song.trackId,
      albumId: song.albumId,
      songKey: song.key,
      title: song.title,
      artist: song.artist,
      disc: 1,
      track: 0,
      duration: song.duration,
      size: audio.size,
      savedAt: new Date().toISOString(),
      audio,
      cover,
    });
    onProgress({ done: index + 1, total: missing.length, bytes, currentTitle: song.title });
  }
  return { records, shells: [...shells.values()] };
}

function missingSongs(
  songs: Song[],
  alreadySaved: ReadonlySet<string>,
  alreadySavedSongKeys: ReadonlySet<string>,
): Song[] {
  const unique = new Map<string, Song>();
  for (const song of songs) {
    if (!unique.has(song.key)) unique.set(song.key, song);
  }
  return [...unique.values()].filter(
    (song) =>
      !alreadySavedSongKeys.has(song.key) &&
      !song.occurrenceTrackIds.some((id) => alreadySaved.has(id)),
  );
}

/** Save deduped songs (All music) to this device, atomically, and
 * record them in the All-music saved collection -- even when every
 * song's audio is already here via an album or playlist, so removing
 * that album later does not take these songs with it. */
export async function saveSongsToDevice(
  songs: Song[],
  albumsById: ReadonlyMap<string, Album>,
  alreadySaved: ReadonlySet<string>,
  alreadySavedSongKeys: ReadonlySet<string>,
  onProgress: (progress: SaveProgress) => void,
): Promise<{ saved: number; skipped: number }> {
  await ensureMigrated();
  const missing = missingSongs(songs, alreadySaved, alreadySavedSongKeys);
  const existing = await getCollection(ALL_MUSIC_COLLECTION_ID);
  const { records, shells } = await fetchSongRecords(
    missing,
    (song) => albumsById.get(song.albumId)?.coverUrl ?? song.coverUrl,
    (song, cover) => {
      const album = albumsById.get(song.albumId);
      return album ? albumRecord(album, cover) : null;
    },
    onProgress,
  );
  const collection = grownCollection(
    existing,
    { id: ALL_MUSIC_COLLECTION_ID, kind: "all-music", title: "All music" },
    songs.map((song) => ({ key: song.key, title: song.title, artist: song.artist })),
  );
  try {
    await writeAndPrune({ albums: shells, tracks: records, collections: [collection] });
  } catch (err) {
    throw new Error(friendlySaveError(err));
  }
  return { saved: records.length, skipped: songs.length - missing.length };
}

/** Download a playlist to this device: each available song stored
 * once, however many playlists use it. The saved snapshot replaces
 * any older one (entries in playlist order, unavailable songs kept
 * and skipped offline); audio the new snapshot no longer needs is
 * pruned only when no other saved collection needs it. */
export async function savePlaylistToDevice(
  playlist: Playlist,
  order: number,
  alreadySaved: ReadonlySet<string>,
  alreadySavedSongKeys: ReadonlySet<string>,
  onProgress: (progress: SaveProgress) => void,
): Promise<{ saved: number; skipped: number; unavailable: number }> {
  await ensureMigrated();
  const availableSongs = playlist.entries
    .filter((entry) => entry.available && entry.song)
    .map((entry) => entry.song as Song);
  const missing = missingSongs(availableSongs, alreadySaved, alreadySavedSongKeys);
  const { albums: existingShells } = await readAll();
  const existingShellIds = new Set(existingShells.map((album) => album.id));
  const { records, shells } = await fetchSongRecords(
    missing,
    (song) => song.coverUrl,
    (song, cover) =>
      existingShellIds.has(song.albumId)
        ? null
        : {
            id: song.albumId,
            title: song.album,
            artist: song.artist,
            albumArtist: song.artist,
            year: "",
            genre: "",
            trackCount: 0,
            coverSize: cover?.size ?? 0,
            savedAt: new Date().toISOString(),
            cover,
          },
    onProgress,
  );
  const collection: SavedCollection = {
    id: playlistCollectionId(playlist.id),
    kind: "playlist",
    title: playlist.name,
    playlistId: playlist.id,
    order,
    entries: playlist.entries.map((entry) => ({
      key: entry.key,
      title: entry.title,
      artist: entry.artist,
    })),
    songKeys: [...new Set(playlist.entries.map((entry) => entry.key))],
    updatedAt: new Date().toISOString(),
  };
  try {
    await writeAndPrune({ albums: shells, tracks: records, collections: [collection] });
  } catch (err) {
    throw new Error(friendlySaveError(err));
  }
  return {
    saved: records.length,
    skipped: new Set(availableSongs.map((song) => song.key)).size - missing.length,
    unavailable: playlist.entries.length - availableSongs.length,
  };
}

/** Ask the browser to keep saved music (best effort; may be refused). */
export async function requestPersistentStorage(): Promise<boolean> {
  try {
    if (navigator.storage?.persist) return await navigator.storage.persist();
  } catch {
    // Unsupported or refused; saved music still works, it just may be
    // evicted under storage pressure.
  }
  return false;
}

export async function storageEstimate(): Promise<{
  usage: number | null;
  quota: number | null;
  persisted: boolean | null;
}> {
  try {
    const estimate = navigator.storage?.estimate
      ? await navigator.storage.estimate()
      : null;
    const persisted = navigator.storage?.persisted
      ? await navigator.storage.persisted()
      : null;
    return {
      usage: estimate?.usage ?? null,
      quota: estimate?.quota ?? null,
      persisted,
    };
  } catch {
    return { usage: null, quota: null, persisted: null };
  }
}
