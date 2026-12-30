import { useState } from "react";
import { api, ApiError } from "../api";
import type { Job } from "../api";
import { Art, seedFromId } from "./Art";
import { Icon } from "./Icon";
import { Badge, Empty, TitleBlock } from "./ui";
import { outline } from "../styles";
import { jobHeading, jobSubheading } from "../addLogic";

const STATE_LABEL: Record<Job["state"], string> = {
  queued: "Waiting",
  running: "Downloading",
  busy: "Busy",
  paused: "Paused",
  failed: "Failed",
  done: "Done",
};

const TRACK_LABEL: Record<string, string> = {
  waiting: "Waiting",
  downloaded: "Downloaded",
  done: "Done",
  nomatch: "No match",
  error: "Error",
  review: "Review",
};

export function Downloads({
  jobs,
  activeJobs,
  loading,
  error,
  reload,
  notify,
}: {
  jobs: Job[];
  activeJobs: number;
  loading: boolean;
  error: string | null;
  reload: () => void;
  notify: (message: string) => void;
}) {
  const [openId, setOpenId] = useState<string | null>(null);
  const [retrying, setRetrying] = useState<string | null>(null);

  async function retry(job: Job) {
    setRetrying(job.id);
    try {
      await api.retryJob(job.id);
      notify("Download queued again.");
      reload();
    } catch (err) {
      notify(
        err instanceof ApiError
          ? err.message
          : "Retry failed. Try again in a moment.",
      );
    } finally {
      setRetrying(null);
    }
  }

  return (
    <>
      <TitleBlock
        title="Downloads"
        sub={`${activeJobs} active ${activeJobs === 1 ? "request" : "requests"} · Home PC download queue`}
      />
      {error ? (
        <Empty
          icon="alert"
          title="Downloads could not be loaded"
          detail={error}
          action={
            <button className={outline} onClick={reload}>
              Try again
            </button>
          }
        />
      ) : loading && jobs.length === 0 ? (
        <Empty
          icon="download"
          title="Loading downloads…"
          detail="Reading the queue from your home PC."
        />
      ) : jobs.length === 0 ? (
        <Empty
          icon="download"
          title="No downloads yet"
          detail="Albums and songs you request will appear here while your home PC fetches them."
        />
      ) : (
        <div className="grid gap-3">
          {jobs.map((job) => {
            const open = openId === job.id;
            const progress = job.progress;
            const doneWithErrors = job.displayState === "done_with_errors";
            const canRetry =
              job.state === "paused" || job.state === "failed" ||
              doneWithErrors;
            return (
              <article
                key={job.id}
                className="min-w-0 rounded-2xl border border-line bg-panel p-3 sm:p-4"
              >
                <button
                  className="flex w-full items-center gap-3 rounded-lg text-left"
                  onClick={() => setOpenId(open ? null : job.id)}
                  aria-expanded={open}
                >
                  <span className="block size-12 shrink-0 overflow-hidden rounded-lg">
                    {job.coverUrl ? (
                      <img
                        src={job.coverUrl}
                        alt=""
                        className="block h-full w-full object-cover"
                      />
                    ) : (
                      <Art n={seedFromId(jobHeading(job))} />
                    )}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-bold">
                      {jobHeading(job)}
                    </span>
                    <span className="block truncate text-sm text-muted">
                      {jobSubheading(job)}
                    </span>
                  </span>
                  {job.kind === "song" && <Badge>Song</Badge>}
                  {job.kind === "import" && <Badge>Import</Badge>}
                  <Badge>
                    {doneWithErrors
                      ? "Done with errors"
                      : STATE_LABEL[job.state]}
                  </Badge>
                  <Icon name={open ? "up" : "down"} size={17} />
                </button>
                <div className="my-3 flex items-center gap-3">
                  <div
                    className="h-1.5 flex-1 overflow-hidden rounded-full bg-white/10"
                    role="progressbar"
                    aria-label={`${jobHeading(job)} download progress`}
                    aria-valuenow={progress.percent}
                    aria-valuemin={0}
                    aria-valuemax={100}
                  >
                    <div
                      className="h-full rounded-full bg-lime transition-all"
                      style={{ width: `${progress.percent}%` }}
                    />
                  </div>
                  <span className="w-10 text-right text-sm text-muted">
                    {progress.percent}%
                  </span>
                </div>
                <p className="text-sm text-muted">
                  {progress.ok} of {progress.total} downloaded
                  {progress.error > 0 &&
                    ` · ${progress.error} error${progress.error === 1 ? "" : "s"}`}
                  {progress.nomatch > 0 &&
                    ` · ${progress.nomatch} no match`}
                  {progress.verifiedReview + progress.verifiedBad > 0 &&
                    ` · ${progress.verifiedReview + progress.verifiedBad} to review`}
                  {job.state === "running" && progress.currentSong
                    ? ` · last: ${progress.currentSong}`
                    : ""}
                </p>
                {job.note && (
                  <p className="mt-2 flex items-center gap-2 text-sm">
                    <Icon name="alert" size={17} /> {job.note}
                  </p>
                )}
                {job.state === "failed" && job.error && (
                  <p className="mt-2 flex items-center gap-2 text-sm">
                    <Icon name="alert" size={17} /> Download failed. Press
                    Retry to run the same batch again.
                  </p>
                )}
                {canRetry && (
                  <button
                    onClick={() => retry(job)}
                    disabled={retrying === job.id}
                    className={`${outline} mt-3`}
                  >
                    <Icon name="download" size={17} />
                    {retrying === job.id ? "Queueing…" : "Retry download"}
                  </button>
                )}
                {open && (
                  <>
                    <div className="mt-3 rounded-xl border border-line bg-base">
                      {progress.tracks.map((track) => (
                        <div
                          key={track.id}
                          className="flex min-h-11 items-center gap-3 border-b border-line px-3 py-1 last:border-0"
                        >
                          <span className="text-sm text-muted">
                            {track.disc > 1 ? `${track.disc}-` : ""}
                            {track.track}
                          </span>
                          <span className="min-w-0 flex-1 break-words text-sm">
                            {track.title}
                          </span>
                          <Badge>{TRACK_LABEL[track.status]}</Badge>
                        </div>
                      ))}
                    </div>
                  </>
                )}
              </article>
            );
          })}
        </div>
      )}
    </>
  );
}
