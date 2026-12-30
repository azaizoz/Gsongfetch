/** Offline storage (Phase 4): hand-rolled IndexedDB, no new dependency.
 *
 * Two stores:
 * - albums: album metadata + cover Blob (one copy per album)
 * - tracks: track metadata + audio Blob + cover Blob, indexed by albumId
 *
 * Saving an album fetches every missing track first, then writes album +
 * tracks in ONE transaction, so a failure (including QuotaExceededError)
 * never leaves a partial album behind. Already-saved tracks are skipped.
 */
import type { Album, Song, Track } from "./api";
import { friendlySaveError } from "./offlineLogic";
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
const DB_VERSION = 1;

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

export async function listSaved(): Promise<{
  albums: SavedAlbumMeta[];
  tracks: SavedTrackMeta[];
}> {
  const db = await openDb();
  const tx = db.transaction(["albums", "tracks"], "readonly");
  const [albumRecords, trackRecords] = await Promise.all([
    requestToPromise(tx.objectStore("albums").getAll() as IDBRequest<AlbumRecord[]>),
    requestToPromise(tx.objectStore("tracks").getAll() as IDBRequest<TrackRecord[]>),
  ]);
  return {
    albums: albumRecords.map(({ cover: _cover, ...meta }) => meta),
    tracks: trackRecords.map(({ audio: _audio, cover: _cover, ...meta }) => meta),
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

async function putSaved(album: AlbumRecord, tracks: TrackRecord[]): Promise<void> {
  return putSavedMany([album], tracks);
}

async function putSavedMany(
  albums: AlbumRecord[],
  tracks: TrackRecord[],
): Promise<void> {
  const db = await openDb();
  const tx = db.transaction(["albums", "tracks"], "readwrite");
  for (const album of albums) tx.objectStore("albums").put(album);
  for (const track of tracks) tx.objectStore("tracks").put(track);
  await transactionDone(tx);
}

export async function deleteSavedAlbum(albumId: string): Promise<void> {
  const db = await openDb();
  const tx = db.transaction(["albums", "tracks"], "readwrite");
  const keys = await requestToPromise(
    tx.objectStore("tracks").index("albumId").getAllKeys(albumId),
  );
  for (const key of keys) tx.objectStore("tracks").delete(key);
  tx.objectStore("albums").delete(albumId);
  await transactionDone(tx);
}

export async function deleteSavedTrack(trackId: string): Promise<void> {
  const db = await openDb();
  const tx = db.transaction(["albums", "tracks"], "readwrite");
  const store = tx.objectStore("tracks");
  const record = await requestToPromise(store.get(trackId) as IDBRequest<TrackRecord | undefined>);
  store.delete(trackId);
  if (record) {
    const remaining = await requestToPromise(
      store.index("albumId").getAllKeys(record.albumId),
    );
    // The just-deleted key may still be listed inside this transaction;
    // only drop the album shell when nothing else remains.
    if (remaining.every((key) => key === trackId)) {
      tx.objectStore("albums").delete(record.albumId);
    }
  }
  await transactionDone(tx);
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

/** Save every not-yet-saved track of an album, atomically. A track
 * whose song key is already saved (via another album copy or All
 * music) is skipped, so the same song is never stored twice. */
export async function saveAlbumToDevice(
  album: Album,
  alreadySaved: ReadonlySet<string>,
  onProgress: (progress: SaveProgress) => void,
  alreadySavedSongKeys: ReadonlySet<string> = new Set(),
): Promise<{ saved: number; skipped: number }> {
  const missing = album.tracks.filter(
    (track) =>
      !alreadySaved.has(track.id) &&
      !(track.songKey && alreadySavedSongKeys.has(track.songKey)),
  );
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
  try {
    await putSaved(albumRecord(album, cover), records);
  } catch (err) {
    // One transaction: nothing partial was written.
    throw new Error(friendlySaveError(err));
  }
  return { saved: records.length, skipped: album.tracks.length - missing.length };
}

export async function saveTrackToDevice(
  album: Album,
  track: Track,
  onProgress: (progress: SaveProgress) => void,
): Promise<void> {
  const cover = await fetchCover(album);
  onProgress({ done: 0, total: 1, bytes: 0, currentTitle: track.title });
  const audio = await fetchBlob(track.streamUrl, (received) =>
    onProgress({ done: 0, total: 1, bytes: received, currentTitle: track.title }),
  );
  try {
    await putSaved(albumRecord(album, cover), [trackRecord(album, track, audio, cover)]);
  } catch (err) {
    throw new Error(friendlySaveError(err));
  }
  onProgress({ done: 1, total: 1, bytes: audio.size, currentTitle: track.title });
}

/** Save deduped songs (All music) to this device, atomically: every
 * missing song is fetched first, then all album shells + tracks land
 * in ONE transaction, so a failure (including quota) saves nothing.
 * Songs are stored under their first album, keyed by song key, so a
 * later album save of another copy does not duplicate the audio. */
export async function saveSongsToDevice(
  songs: Song[],
  albumsById: ReadonlyMap<string, Album>,
  alreadySaved: ReadonlySet<string>,
  alreadySavedSongKeys: ReadonlySet<string>,
  onProgress: (progress: SaveProgress) => void,
): Promise<{ saved: number; skipped: number }> {
  const missing = songs.filter(
    (song) =>
      !alreadySavedSongKeys.has(song.key) &&
      !song.occurrenceTrackIds.some((id) => alreadySaved.has(id)),
  );
  const covers = new Map<string, Blob | null>();
  const albumRecords = new Map<string, AlbumRecord>();
  const records: TrackRecord[] = [];
  let bytes = 0;
  for (const [index, song] of missing.entries()) {
    onProgress({ done: index, total: missing.length, bytes, currentTitle: song.title });
    const album = albumsById.get(song.albumId);
    if (!covers.has(song.albumId)) {
      covers.set(song.albumId, album ? await fetchCover(album) : null);
    }
    const cover = covers.get(song.albumId) ?? null;
    if (album && !albumRecords.has(album.id)) {
      albumRecords.set(album.id, albumRecord(album, cover));
    }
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
  try {
    await putSavedMany([...albumRecords.values()], records);
  } catch (err) {
    throw new Error(friendlySaveError(err));
  }
  return { saved: records.length, skipped: songs.length - missing.length };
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
