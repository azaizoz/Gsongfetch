/** Pure helpers for YouTube playlist import (PLAN-V2 Phase 4);
 * unit-tested in web/tests/import.test.mjs. */
import type {
  ImportEntry,
  ImportSelection,
  ImportStatus,
} from "./api";

export type ImportChoice = {
  checked: boolean;
  /** Picked Deezer ID for a doubtful song; null until picked. */
  dzId: number | null;
};

/** Default ticks: already-have and confidently matched songs are
 * ticked; doubtful songs are NOT ticked (the user picks a version
 * first); not-found songs cannot be ticked. */
export function defaultChoices(
  entries: ImportEntry[],
): Map<number, ImportChoice> {
  const choices = new Map<number, ImportChoice>();
  for (const entry of entries) {
    choices.set(entry.index, {
      checked: entry.status === "owned" || entry.status === "matched",
      dzId: entry.status === "matched" ? entry.match?.dzId ?? null : null,
    });
  }
  return choices;
}

export function isSelectable(entry: ImportEntry): boolean {
  return entry.status !== "notfound";
}

/** A ticked doubtful song needs a picked candidate before confirm. */
export function choiceReady(
  entry: ImportEntry,
  choice: ImportChoice | undefined,
): boolean {
  if (!choice?.checked) return false;
  if (entry.status === "doubtful") return choice.dzId !== null;
  return isSelectable(entry);
}

export function importCounts(
  entries: ImportEntry[],
  choices: Map<number, ImportChoice>,
): { selected: number; alreadyHave: number; toDownload: number } {
  let selected = 0;
  let alreadyHave = 0;
  const downloadIds = new Set<number>();
  for (const entry of entries) {
    const choice = choices.get(entry.index);
    if (!choiceReady(entry, choice)) continue;
    selected += 1;
    if (entry.status === "owned") {
      alreadyHave += 1;
    } else if (choice?.dzId !== null && choice?.dzId !== undefined) {
      // Duplicates in the playlist download once.
      downloadIds.add(choice.dzId);
    }
  }
  return { selected, alreadyHave, toDownload: downloadIds.size };
}

export function buildSelections(
  entries: ImportEntry[],
  choices: Map<number, ImportChoice>,
): ImportSelection[] {
  const selections: ImportSelection[] = [];
  for (const entry of entries) {
    const choice = choices.get(entry.index);
    if (!choiceReady(entry, choice)) continue;
    selections.push(
      entry.status === "owned"
        ? { index: entry.index }
        : { index: entry.index, dzId: choice?.dzId ?? undefined },
    );
  }
  return selections;
}

export function statusLabel(status: ImportStatus): string {
  switch (status) {
    case "owned":
      return "Already have";
    case "matched":
      return "Matched";
    case "doubtful":
      return "Doubtful";
    case "notfound":
      return "Not found";
  }
}

export function reasonLabel(entry: ImportEntry): string | null {
  switch (entry.reason) {
    case "duration_off":
      return "Length differs from the video — check this version.";
    case "version_mismatch":
      return "Only a different version was found (live, remix, …).";
    case "artist_mismatch":
      return "Same title, different artist — check this version.";
    case "multiple":
      return "Several versions with different lengths — pick one.";
    case "weak_match":
      return "Weak match — check this version.";
    case "unavailable":
      return "This video is deleted or private.";
    case "lookup_failed":
      return "Lookup failed — try the import again.";
    case "no_match":
      return "No match on Deezer.";
    default:
      return null;
  }
}
