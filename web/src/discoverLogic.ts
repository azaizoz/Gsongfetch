import type { DiscoverGroup, DiscoverResponse } from "./api";

/** Discover pure helpers (PLAN-V2 Phase 6). Suggestions are public
 * YouTube playlists for library artists; picking one only opens the
 * Phase 4 import preview — nothing downloads by itself. */

/** Groups worth rendering: an artist heading with no suggestions is
 * noise, and a malformed payload must not break the screen. */
export function visibleGroups(
  data: DiscoverResponse | null,
): DiscoverGroup[] {
  if (!data || !Array.isArray(data.groups)) return [];
  return data.groups.filter(
    (group) =>
      group &&
      typeof group.artist === "string" &&
      group.artist.trim() !== "" &&
      Array.isArray(group.suggestions) &&
      group.suggestions.length > 0,
  );
}

export function suggestionTotal(data: DiscoverResponse | null): number {
  return visibleGroups(data).reduce(
    (sum, group) => sum + group.suggestions.length,
    0,
  );
}

export type DiscoverState =
  | "loading"
  | "ready"
  | "stale"
  | "no-artists"
  | "unavailable"
  | "error";

export function discoverState(
  data: DiscoverResponse | null,
  loading: boolean,
  error: string | null,
): DiscoverState {
  if (loading && !data) return "loading";
  if (!data) return error ? "error" : "loading";
  if (suggestionTotal(data) > 0) return data.stale ? "stale" : "ready";
  if (data.reason === "no_artists") return "no-artists";
  return "unavailable";
}

/** "12 songs · Some Channel" — only the parts YouTube actually gave. */
export function suggestionMeta(suggestion: {
  count: number | null;
  uploader: string | null;
}): string {
  const parts: string[] = [];
  if (suggestion.count && suggestion.count > 0) {
    parts.push(
      `${suggestion.count} ${suggestion.count === 1 ? "song" : "songs"}`,
    );
  }
  if (suggestion.uploader) parts.push(suggestion.uploader);
  return parts.join(" · ");
}

/** Human date for the stale-cache label; "" when unknown/invalid. */
export function fetchedLabel(fetchedAt: string | null): string {
  if (!fetchedAt) return "";
  const date = new Date(fetchedAt);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleDateString(undefined, {
    day: "numeric",
    month: "short",
    year: "numeric",
  });
}
