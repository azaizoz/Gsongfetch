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
