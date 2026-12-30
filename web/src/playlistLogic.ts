/** Pure helpers for playlists (PLAN-V2 Phase 3); unit-tested in web/tests/. */
import type {
  Album,
  Playlist,
  PlaylistEntryInput,
  Song,
  Track,
} from "./api";
import { isSongSaved } from "./songsLogic.ts";

export function entryFromSong(song: Song): PlaylistEntryInput {
  return { key: song.key, title: song.title, artist: song.artist };
}

/** Entries for a whole album, in album order. Tracks without a song
 * key (should not happen after Phase 1) are skipped, never invented. */
export function entriesFromAlbum(album: Album): PlaylistEntryInput[] {
  return album.tracks
    .filter((track) => Boolean(track.songKey))
    .map((track) => ({
      key: track.songKey as string,
      title: track.title,
      artist: track.artist,
    }));
}

export function entryFromTrack(track: Track): PlaylistEntryInput | null {
  if (!track.songKey) return null;
  return { key: track.songKey, title: track.title, artist: track.artist };
}

/** Build the playable queue for a playlist: unavailable entries (song
 * not in the library yet) are skipped, and the caller can say how
 * many. `queueIndexByEntry` maps playlist entry position to queue
 * position so tapping an entry plays from there. */
export function playlistQueue(playlist: Playlist): {
  album: Album;
  skipped: number;
  queueIndexByEntry: Map<number, number>;
} {
  const tracks: Track[] = [];
  const queueIndexByEntry = new Map<number, number>();
  playlist.entries.forEach((entry, entryIndex) => {
    if (!entry.available || !entry.song) return;
    queueIndexByEntry.set(entryIndex, tracks.length);
    tracks.push({
      id: entry.song.trackId,
      title: entry.song.title,
      artist: entry.song.artist,
      albumId: entry.song.albumId,
      disc: 1,
      track: tracks.length + 1,
      duration: entry.song.duration,
      streamUrl: entry.song.streamUrl,
      coverUrl: entry.song.coverUrl,
      songKey: entry.key,
    });
  });
  return {
    album: {
      id: `playlist:${playlist.id}`,
      title: playlist.name,
      artist: "",
      albumArtist: "",
      year: "",
      genre: "",
      trackCount: tracks.length,
      addedAt: "",
      coverUrl: tracks[0]?.coverUrl ?? null,
      tracks,
    },
    skipped: playlist.entries.length - tracks.length,
    queueIndexByEntry,
  };
}

/** The next playlist in list order after `playlistId`, or null at the
 * end of the list (auto-continue does not wrap). */
export function nextPlaylistAfter(
  playlists: Playlist[],
  playlistId: string,
): Playlist | null {
  const index = playlists.findIndex((p) => p.id === playlistId);
  if (index < 0) return null;
  return playlists[index + 1] ?? null;
}

/** Playlists after `playlistId`, in list order (auto-continue skips
 * ones with nothing playable). */
export function playlistsAfter(
  playlists: Playlist[],
  playlistId: string,
): Playlist[] {
  const index = playlists.findIndex((p) => p.id === playlistId);
  return index < 0 ? [] : playlists.slice(index + 1);
}

export function moveItem<T>(list: T[], from: number, to: number): T[] {
  if (from < 0 || from >= list.length || to < 0 || to >= list.length) {
    return [...list];
  }
  const next = [...list];
  const [item] = next.splice(from, 1);
  next.splice(to, 0, item);
  return next;
}

/** What "Download playlist" would fetch: each missing song once, even
 * if the playlist lists it twice or another saved collection already
 * holds it. Unavailable entries cannot download yet. */
export function playlistDownloadSelection(
  playlist: Playlist,
  savedTrackIds: ReadonlySet<string>,
  savedSongKeys: ReadonlySet<string>,
): {
  songs: Song[];
  count: number;
  bytes: number;
  alreadySaved: number;
  unavailable: number;
} {
  const unique = new Map<string, Song>();
  let unavailable = 0;
  for (const entry of playlist.entries) {
    if (!entry.available || !entry.song) {
      unavailable += 1;
    } else if (!unique.has(entry.key)) {
      unique.set(entry.key, entry.song);
    }
  }
  const songs = [...unique.values()];
  const missing = songs.filter(
    (song) => !isSongSaved(song, savedTrackIds, savedSongKeys),
  );
  return {
    songs: missing,
    count: missing.length,
    bytes: missing.reduce((sum, song) => sum + (song.size || 0), 0),
    alreadySaved: songs.length - missing.length,
    unavailable,
  };
}

/** True when a saved-on-device snapshot already matches this playlist
 * entry for entry, in order. */
export function isSnapshotSynced(
  snapshotKeys: string[],
  playlist: Playlist,
): boolean {
  return (
    snapshotKeys.length === playlist.entries.length &&
    snapshotKeys.every((key, index) => key === playlist.entries[index].key)
  );
}
