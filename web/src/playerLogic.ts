/** Pure player-queue decisions (PLAN-V2 Phase 3); unit-tested. */
import type { RepeatMode } from "./api";

export function cycleRepeat(repeat: RepeatMode): RepeatMode {
  return repeat === "off" ? "playlist" : repeat === "playlist" ? "one" : "off";
}

/** Next index in shuffle order: a random song that has not played yet
 * in this cycle, so nothing repeats until every song has played.
 * Returns null when the cycle is exhausted. */
export function shuffleNext(
  count: number,
  current: number,
  played: ReadonlySet<number>,
  random: () => number = Math.random,
): number | null {
  const remaining: number[] = [];
  for (let index = 0; index < count; index += 1) {
    if (index !== current && !played.has(index)) remaining.push(index);
  }
  if (!remaining.length) return null;
  const pick = Math.min(
    remaining.length - 1,
    Math.max(0, Math.floor(random() * remaining.length)),
  );
  return remaining[pick];
}

/** First index of a fresh shuffle cycle (repeat playlist + shuffle):
 * any song except, when possible, the one that just finished. */
export function shuffleRestart(
  count: number,
  current: number,
  random: () => number = Math.random,
): number {
  if (count <= 1) return 0;
  let index = Math.floor(random() * count);
  if (index === current) index = (index + 1) % count;
  return index;
}

export type EndDecision =
  | "repeat-one"
  | "advance"
  | "repeat-queue"
  | "next-playlist"
  | "stop";

/** What happens when a track ends.
 * - repeat one always replays the track;
 * - otherwise advance while songs remain (in shuffle, while unplayed
 *   songs remain in the cycle);
 * - at the end of the queue, repeat playlist restarts it;
 * - else a playlist auto-continues to the next playlist in the list
 *   when that setting is on and a next playlist exists;
 * - otherwise playback stops. */
export function endDecision(input: {
  repeat: RepeatMode;
  shuffle: boolean;
  count: number;
  index: number;
  playedCount: number;
  isPlaylist: boolean;
  autoContinue: boolean;
  hasNextPlaylist: boolean;
}): EndDecision {
  if (input.count <= 0) return "stop";
  if (input.repeat === "one") return "repeat-one";
  const hasMore = input.shuffle
    ? input.playedCount < input.count
    : input.index < input.count - 1;
  if (hasMore) return "advance";
  if (input.repeat === "playlist") return "repeat-queue";
  if (input.isPlaylist && input.autoContinue && input.hasNextPlaylist) {
    return "next-playlist";
  }
  return "stop";
}
