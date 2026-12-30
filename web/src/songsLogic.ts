/** Pure helpers for the All music screen; unit-tested in web/tests/. */
import type { Song } from "./api";

export type SongSort = "title" | "artist" | "album" | "dateAdded";
export type SortDirection = "asc" | "desc";

export function searchSongs(songs: Song[], query: string): Song[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return songs;
  return songs.filter((song) =>
    `${song.title} ${song.artist} ${song.album}`.toLowerCase().includes(needle),
  );
}

const byText = (a: string, b: string) =>
  a.localeCompare(b, undefined, { sensitivity: "base" });

export function sortSongs(
  songs: Song[],
  sort: SongSort,
  direction: SortDirection,
): Song[] {
  const sign = direction === "asc" ? 1 : -1;
  return [...songs].sort((a, b) => {
    let primary = 0;
    if (sort === "title") primary = byText(a.title, b.title);
    else if (sort === "artist")
      primary = byText(a.artist, b.artist) || byText(a.title, b.title);
    else if (sort === "album")
      primary =
        byText(a.album, b.album) ||
        byText(a.artist, b.artist) ||
        byText(a.title, b.title);
    else primary = a.dateAdded.localeCompare(b.dateAdded);
    if (primary !== 0) return primary * sign;
    // Stable, direction-independent tie-break so equal rows never jump.
    return byText(a.artist, b.artist) || byText(a.title, b.title) ||
      a.key.localeCompare(b.key);
  });
}

/** A song is on this device if any of its album copies was saved (by
 * track id, including saves from before song keys existed) or a saved
 * track carries its song key. */
export function isSongSaved(
  song: Song,
  savedTrackIds: ReadonlySet<string>,
  savedSongKeys: ReadonlySet<string>,
): boolean {
  if (savedSongKeys.has(song.key)) return true;
  return song.occurrenceTrackIds.some((id) => savedTrackIds.has(id));
}

export function downloadSelection(
  songs: Song[],
  savedTrackIds: ReadonlySet<string>,
  savedSongKeys: ReadonlySet<string>,
): { songs: Song[]; count: number; bytes: number } {
  const missing = songs.filter(
    (song) => !isSongSaved(song, savedTrackIds, savedSongKeys),
  );
  return {
    songs: missing,
    count: missing.length,
    bytes: missing.reduce((sum, song) => sum + (song.size || 0), 0),
  };
}
