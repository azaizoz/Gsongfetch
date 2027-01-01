import type { Block, Job } from "./api";

export type Blocked = { job: Job; block: Block };

/** The newest refusal to tell the user about, or null. */
export function currentBlock(jobs: Job[]): Blocked | null {
  let found: Blocked | null = null;
  for (const job of jobs) {
    if (job.block && (!found || job.block.when > found.block.when)) {
      found = { job, block: job.block };
    }
  }
  return found;
}

/** One key per refusal, so each one is announced and dismissed once. */
export function blockKey({ job, block }: Blocked): string {
  return `${job.id}:${block.when}`;
}

export function blockTitle({ block }: Blocked): string {
  if (block.waiting) return "YouTube is blocking downloads";
  return block.kind === "unknown" ? "Downloads stopped" : "Downloads paused by YouTube";
}

/** What happened and what to do; `now` in milliseconds. */
export function blockDetail({ block }: Blocked, now: number): string {
  const reason = {
    bot: block.hasCookies
      ? "YouTube asks to confirm you are not a bot, so your cookies have probably expired. Export fresh ones"
      : "YouTube asks to confirm you are not a bot. Add your cookies",
    rate: "You reached YouTube's hourly limit",
    forbidden: "YouTube refused the downloads (403). Update yt-dlp by running ./setup.sh on your home PC",
    unknown: "Several downloads failed in a row. Check the home PC's connection",
  }[block.kind];
  if (block.waiting) {
    return `${reason}. Your home PC waits 20 minutes and tries again by itself.`;
  }
  let when = "then resume";
  if (block.retryAt) {
    const at = Date.parse(block.retryAt);
    when =
      at > now
        ? `resume after ${new Date(at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`
        : "you can resume now";
  }
  return `${reason}, ${when}. Songs already downloaded are kept.`;
}
