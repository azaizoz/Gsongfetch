/** Pure helpers for offline saving; unit-tested in web/tests/. */

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 MB";
  const units = ["B", "KB", "MB", "GB"];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  const digits = unit === 0 ? 0 : value >= 100 ? 0 : 1;
  return `${value.toFixed(digits).replace(/\.0$/, "")} ${units[unit]}`;
}

export function isQuotaError(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    "name" in err &&
    (err as { name?: unknown }).name === "QuotaExceededError"
  );
}

export function friendlySaveError(err: unknown): string {
  if (isQuotaError(err)) {
    return "This device is out of storage space for saved music. Remove a saved album and try again.";
  }
  if (err instanceof Error && err.message) return err.message;
  return "Saving to this device failed. Check your connection to your home PC and try again.";
}

export type SavedState = "none" | "partial" | "all";

export function savedState(savedCount: number, total: number): SavedState {
  if (total <= 0 || savedCount <= 0) return "none";
  return savedCount >= total ? "all" : "partial";
}

export function sortSavedTracks<T extends { disc: number; track: number; title: string }>(
  tracks: T[],
): T[] {
  return [...tracks].sort(
    (a, b) =>
      a.disc - b.disc || a.track - b.track || a.title.localeCompare(b.title),
  );
}

export function progressPercent(done: number, total: number): number {
  if (total <= 0) return 100;
  return Math.min(100, Math.round((done / total) * 100));
}

/** Saved collections (PLAN-V2 Phase 3): what the user asked this device
 * to keep -- a saved album, a downloaded playlist, or All-music saves.
 * Audio is stored once per song; a track's audio is removed only when
 * no saved collection still needs its song key. `entries` is the
 * display snapshot in order (a playlist snapshot keeps unsaved songs,
 * which offline playback skips); `songKeys` is the set this collection
 * keeps on the device. For albums and All music the two match. */
export type SavedCollectionKind = "album" | "playlist" | "all-music";

export type SavedCollectionEntry = {
  key: string;
  title: string;
  artist: string;
};

export type SavedCollection = {
  id: string;
  kind: SavedCollectionKind;
  title: string;
  albumId?: string;
  playlistId?: string;
  /** Position in the server playlist list when downloaded, so offline
   * auto-continue follows the same order. */
  order?: number;
  entries: SavedCollectionEntry[];
  songKeys: string[];
  updatedAt: string;
};

export const ALL_MUSIC_COLLECTION_ID = "all-music";
export const albumCollectionId = (albumId: string) => `album:${albumId}`;
export const playlistCollectionId = (playlistId: string) =>
  `playlist:${playlistId}`;

/** Identity keys a saved track record satisfies: its song key (when
 * known) and its track id, so saves from before song keys existed
 * still count as needed. */
export function trackIdentityKeys(track: {
  id: string;
  songKey?: string;
}): string[] {
  return track.songKey ? [track.songKey, `track:${track.id}`] : [`track:${track.id}`];
}

export function savedIdentityKeys(
  tracks: { id: string; songKey?: string }[],
): Set<string> {
  const keys = new Set<string>();
  for (const track of tracks) {
    for (const key of trackIdentityKeys(track)) keys.add(key);
  }
  return keys;
}

/** Every song key some saved collection still needs. */
export function neededKeys(collections: SavedCollection[]): Set<string> {
  const keys = new Set<string>();
  for (const collection of collections) {
    for (const key of collection.songKeys) keys.add(key);
  }
  return keys;
}

/** Saved tracks whose audio nothing saved needs any more. */
export function tracksToPrune<T extends { id: string; songKey?: string }>(
  tracks: T[],
  collections: SavedCollection[],
): T[] {
  const needed = neededKeys(collections);
  return tracks.filter(
    (track) => !trackIdentityKeys(track).some((key) => needed.has(key)),
  );
}

/** Union of snapshot entries by key, existing order first. Saving more
 * of an album (or more All-music songs) grows the collection; it never
 * shrinks except by explicit removal. */
export function unionEntries(
  existing: SavedCollectionEntry[],
  added: SavedCollectionEntry[],
): SavedCollectionEntry[] {
  const seen = new Set(existing.map((entry) => entry.key));
  const out = [...existing];
  for (const entry of added) {
    if (!seen.has(entry.key)) {
      seen.add(entry.key);
      out.push(entry);
    }
  }
  return out;
}

/** How many of a collection's entries are actually on this device. */
export function savedEntryCount(
  collection: SavedCollection,
  identityKeys: ReadonlySet<string>,
): number {
  return collection.entries.filter((entry) => identityKeys.has(entry.key))
    .length;
}
