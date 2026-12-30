/** Pure helpers for the artist discography screen (PLAN-V2 Phase 5);
 * unit-tested in web/tests/artist.test.mjs. */
import type { ArtistPreview, ArtistRelease } from "./api";

/** ~16 KiB per second of duration, same estimate as the server. */
export const SIZE_BYTES_PER_SECOND = 16 * 1024;

export type SelectionTotals = {
  releases: number;
  /** Unique new songs (duplicates across editions counted once). */
  songs: number;
  alreadyHave: number;
  alreadyQueued: number;
  duplicates: number;
  estimatedBytes: number;
  estimatedSizeMb: number;
  fitsDisk: boolean;
  canConfirm: boolean;
};

/** Albums and EPs start ticked; singles, compilations and live
 * releases do not. A release the server could not read cannot be
 * ticked at all. */
export function defaultSelectedIds(preview: ArtistPreview): Set<number> {
  return new Set(
    preview.releases
      .filter((release) => release.defaultSelected && !release.unavailable)
      .map((release) => release.dzId),
  );
}

export function selectionTotals(
  preview: ArtistPreview,
  selected: Set<number>,
): SelectionTotals {
  const byKey = new Map<string, { status: string; duration: number }>();
  let occurrences = 0;
  let releases = 0;
  for (const release of preview.releases) {
    if (!selected.has(release.dzId) || release.unavailable) continue;
    releases += 1;
    for (const track of release.tracks) {
      occurrences += 1;
      if (!byKey.has(track.key)) {
        byKey.set(track.key, {
          status: track.status,
          duration: track.duration,
        });
      }
    }
  }
  let songs = 0;
  let alreadyHave = 0;
  let alreadyQueued = 0;
  let seconds = 0;
  for (const track of byKey.values()) {
    if (track.status === "new") {
      songs += 1;
      seconds += track.duration;
    } else if (track.status === "owned") {
      alreadyHave += 1;
    } else if (track.status === "queued") {
      alreadyQueued += 1;
    }
  }
  const estimatedBytes = seconds * SIZE_BYTES_PER_SECOND;
  const fitsDisk = estimatedBytes <= preview.freeDiskBytes;
  return {
    releases,
    songs,
    alreadyHave,
    alreadyQueued,
    duplicates: occurrences - byKey.size,
    estimatedBytes,
    estimatedSizeMb: estimatedBytes / 1_000_000,
    fitsDisk,
    canConfirm: songs > 0 && fitsDisk,
  };
}

export function releaseKindLabel(release: Pick<ArtistRelease, "kind">): string {
  switch (release.kind) {
    case "album":
      return "Album";
    case "ep":
      return "EP";
    case "single":
      return "Single";
    case "compilation":
      return "Compilation";
    case "live":
      return "Live";
    default:
      return "Release";
  }
}

/** Human size: MB under 1 GB, GB above, one decimal at most. */
export function formatSizeMb(mb: number): string {
  if (!Number.isFinite(mb) || mb < 0) return "0 MB";
  if (mb >= 1000) return `${(mb / 1000).toFixed(mb >= 10000 ? 0 : 1)} GB`;
  return `${Math.round(mb)} MB`;
}

export function formatFreeDisk(bytes: number): string {
  return formatSizeMb(bytes / 1_000_000);
}
