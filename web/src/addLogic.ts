/** Pure helpers for the Add screen (album/song) and Downloads rows;
 * unit-tested in web/tests/add.test.mjs. */
import type { Job, SongPreview, SongSearchResult } from "./api";

export type SongResultState = "owned" | "queued" | "available";

/** An already-owned song is never downloadable again; an already-queued
 * one goes through Downloads/retry. Neither gets a dead button. */
export function songResultState(
  result: Pick<SongSearchResult, "alreadyOwned" | "alreadyQueued">,
): SongResultState {
  if (result.alreadyOwned) return "owned";
  if (result.alreadyQueued) return "queued";
  return "available";
}

export function songResultLabel(state: SongResultState): string | null {
  if (state === "owned") return "Already in your library";
  if (state === "queued") return "Already queued";
  return null;
}

export function canConfirmSongPreview(
  preview: Pick<
    SongPreview,
    "trackCount" | "alreadyOwned" | "alreadyQueued"
  > | null,
): boolean {
  return (
    preview !== null &&
    preview.trackCount > 0 &&
    preview.alreadyOwned === 0 &&
    preview.alreadyQueued === 0
  );
}

/** Downloads heading: a single-song job is named by its song, an
 * import job by its playlist, an album job (including jobs from
 * before kinds existed) by its album. */
export function jobHeading(
  job: Pick<Job, "kind" | "title" | "album">,
): string {
  return (job.kind === "song" || job.kind === "import") && job.title
    ? job.title
    : job.album;
}

export function jobSubheading(
  job: Pick<Job, "kind" | "artist" | "album" | "year">,
): string {
  const year = job.year ? ` · ${job.year}` : "";
  if (job.kind === "import") return "YouTube playlist import";
  return job.kind === "song"
    ? `${job.artist} · ${job.album}${year}`
    : `${job.artist}${year}`;
}
