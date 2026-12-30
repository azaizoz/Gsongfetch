import { useEffect, useMemo, useRef, useState } from "react";
import { api, formatTime } from "../api";
import type {
  ImportCandidate,
  ImportConfirmResponse,
  ImportEntry,
  ImportPreview,
} from "../api";
import {
  buildSelections,
  defaultChoices,
  importCounts,
  isSelectable,
  reasonLabel,
  statusLabel,
} from "../importLogic";
import type { ImportChoice } from "../importLogic";
import { Art, seedFromId } from "./Art";
import { Icon } from "./Icon";
import { TitleBlock } from "./ui";
import { field, outline, solid } from "../styles";

function errorMessage(err: unknown, fallback: string): string {
  return err instanceof Error && err.message ? err.message : fallback;
}

function StatusBadge({ entry }: { entry: ImportEntry }) {
  const styles =
    entry.status === "owned"
      ? "bg-lime/10 text-lime"
      : entry.status === "matched"
        ? "bg-sky-400/10 text-sky-300"
        : entry.status === "doubtful"
          ? "bg-amber-400/10 text-amber-300"
          : "bg-white/8 text-muted";
  return (
    <span
      className={`inline-flex shrink-0 items-center gap-1.5 rounded-md px-2 py-1 text-xs font-bold ${styles}`}
    >
      <span className="size-1.5 rounded-full bg-current" />
      {statusLabel(entry.status)}
    </span>
  );
}

function CandidateLine({ candidate }: { candidate: ImportCandidate }) {
  return (
    <span className="flex min-w-0 items-center gap-2.5">
      <span className="block size-10 shrink-0 overflow-hidden rounded-lg">
        {candidate.coverUrl ? (
          <img
            src={candidate.coverUrl}
            alt=""
            className="block h-full w-full object-cover"
          />
        ) : (
          <Art n={seedFromId(String(candidate.dzId))} />
        )}
      </span>
      <span className="min-w-0">
        <span className="block break-words text-sm font-bold">
          {candidate.title}
        </span>
        <span className="block truncate text-sm text-muted">
          {candidate.artist} · {candidate.album} ·{" "}
          {formatTime(candidate.duration)}
          {candidate.alreadyQueued && (
            <span className="text-amber-300"> · Already queued</span>
          )}
        </span>
      </span>
    </span>
  );
}

/** Import a public/unlisted YouTube playlist (PLAN-V2 Phase 4):
 * paste link -> preview with already-have / matched / doubtful /
 * not-found -> untick or pick doubtful versions -> confirm creates
 * the playlist in the original order and downloads only the missing
 * songs. Doubtful songs start unticked. */
export function ImportPlaylist({
  close,
  onBack,
  initialUrl = "",
  autoPreview = false,
  notify,
  onImported,
  goDownloads,
}: {
  close: () => void;
  /** Back button target when it differs from close (Discover). */
  onBack?: () => void;
  /** Prefilled playlist link (a Discover suggestion). */
  initialUrl?: string;
  /** Load the preview for initialUrl immediately on mount. */
  autoPreview?: boolean;
  notify: (message: string) => void;
  onImported: (result: ImportConfirmResponse) => void;
  goDownloads: () => void;
}) {
  const [url, setUrl] = useState(initialUrl);
  const [preview, setPreview] = useState<ImportPreview | null>(null);
  const [name, setName] = useState("");
  const [choices, setChoices] = useState<Map<number, ImportChoice>>(
    new Map(),
  );
  const [busy, setBusy] = useState<"preview" | "confirm" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<ImportConfirmResponse | null>(null);

  const counts = useMemo(
    () =>
      preview
        ? importCounts(preview.entries, choices)
        : { selected: 0, alreadyHave: 0, toDownload: 0 },
    [preview, choices],
  );

  async function loadPreview(target?: string) {
    const link = (target ?? url).trim();
    if (busy || !link) return;
    setBusy("preview");
    setError(null);
    setDone(null);
    try {
      const data = await api.importPreview(link);
      setPreview(data);
      setName(data.name);
      setChoices(defaultChoices(data.entries));
    } catch (err) {
      setPreview(null);
      setError(
        errorMessage(
          err,
          "The playlist could not be read. Check the link and try again.",
        ),
      );
    } finally {
      setBusy(null);
    }
  }

  // A Discover suggestion opens this same preview flow prefilled:
  // load its preview once, exactly as if the link was pasted and
  // Preview pressed. Nothing downloads until confirm.
  const autoStarted = useRef(false);
  useEffect(() => {
    if (autoPreview && initialUrl && !autoStarted.current) {
      autoStarted.current = true;
      void loadPreview(initialUrl);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function setChoice(index: number, patch: Partial<ImportChoice>) {
    setChoices((current) => {
      const next = new Map(current);
      const existing = next.get(index) ?? { checked: false, dzId: null };
      next.set(index, { ...existing, ...patch });
      return next;
    });
  }

  function tickMatched() {
    if (!preview) return;
    setChoices(defaultChoices(preview.entries));
  }

  function untickAll() {
    if (!preview) return;
    setChoices(
      new Map(
        preview.entries.map((entry) => [
          entry.index,
          { checked: false, dzId: choices.get(entry.index)?.dzId ?? null },
        ]),
      ),
    );
  }

  async function confirm() {
    if (busy || !preview || counts.selected === 0) return;
    setBusy("confirm");
    setError(null);
    try {
      const result = await api.importConfirm({
        previewId: preview.previewId,
        name: name.trim() || preview.name,
        selections: buildSelections(preview.entries, choices),
      });
      setDone(result);
      notify(
        `Imported “${result.playlist.name}” (${result.counts.selected} songs).`,
      );
      onImported(result);
    } catch (err) {
      setError(
        errorMessage(err, "The import could not be finished. Try again."),
      );
    } finally {
      setBusy(null);
    }
  }

  if (done) {
    return (
      <>
        <TitleBlock
          title="Playlist imported"
          sub={`“${done.playlist.name}” is in your playlists, in the original order.`}
        />
        <section className="rounded-2xl border border-line bg-panel p-4 sm:p-5">
          <p className="text-sm text-muted">
            {done.counts.selected}{" "}
            {done.counts.selected === 1 ? "song" : "songs"} ·{" "}
            {done.counts.alreadyHave} already in your library
            {done.counts.alreadyQueued > 0 &&
              ` · ${done.counts.alreadyQueued} already queued`}
            {done.counts.downloading > 0
              ? ` · ${done.counts.downloading} downloading now`
              : " · nothing to download"}
            . Songs still downloading keep their place in the playlist
            and appear when ready.
          </p>
          <div className="mt-4 flex flex-wrap gap-2">
            <button className={solid} onClick={close}>
              <Icon name="playlist" size={17} /> View playlist
            </button>
            {done.job && (
              <button className={outline} onClick={goDownloads}>
                <Icon name="download" size={17} /> See Downloads
              </button>
            )}
            <button
              className={outline}
              onClick={() => {
                setDone(null);
                setPreview(null);
                setUrl("");
              }}
            >
              Import another
            </button>
          </div>
        </section>
      </>
    );
  }

  return (
    <>
      <button
        onClick={onBack ?? close}
        className="mb-4 inline-flex min-h-11 items-center gap-2 rounded-lg px-2 text-sm font-bold text-muted hover:text-ink"
      >
        <Icon name="back" size={17} />{" "}
        {onBack ? "Back to Discover" : "Back to playlists"}
      </button>
      <TitleBlock
        title="Import from YouTube"
        sub="Paste a public or unlisted YouTube or YouTube Music playlist link. Nothing downloads until you confirm."
      />
      <section className="mb-5 rounded-2xl border border-line bg-panel p-3 sm:p-4">
        <label className="block text-sm font-bold" htmlFor="import-url">
          Playlist link
        </label>
        <div className="mt-2 flex flex-col gap-2 sm:flex-row">
          <input
            id="import-url"
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") void loadPreview();
            }}
            placeholder="https://music.youtube.com/playlist?list=…"
            inputMode="url"
            autoFocus
            className={field}
          />
          <button
            className={`${solid} shrink-0`}
            disabled={!url.trim() || busy !== null}
            onClick={() => void loadPreview()}
          >
            <Icon name="search" size={17} />
            {busy === "preview" ? "Reading playlist…" : "Preview"}
          </button>
        </div>
        <p className="mt-2 text-sm text-muted">
          Private playlists, Watch Later and radio/mix lists cannot be
          imported — no account or cookies are used. Up to 500 songs;
          matching every song can take a while on long playlists.
        </p>
        {error && (
          <p className="mt-3 flex items-center gap-2 text-sm text-amber-300">
            <Icon name="alert" size={17} /> {error}
          </p>
        )}
      </section>

      {preview && (
        <>
          <section className="mb-4 rounded-2xl border border-line bg-panel p-3 sm:p-4">
            <label className="block text-sm font-bold" htmlFor="import-name">
              Playlist name
            </label>
            <input
              id="import-name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              maxLength={80}
              className={`${field} mt-2`}
            />
            <p className="mt-2 text-sm text-muted">
              {preview.total} songs · {preview.counts.owned} already
              have · {preview.counts.matched} matched ·{" "}
              {preview.counts.doubtful} doubtful (unticked — pick a
              version to include) · {preview.counts.notfound} not found.
              {preview.truncated &&
                ` This playlist is longer than ${preview.maxEntries} songs; only the first ${preview.maxEntries} are shown.`}{" "}
              If the name already exists, a number is added; you can
              rename it later.
            </p>
            <div className="mt-3 flex flex-wrap gap-2">
              <button className={outline} onClick={tickMatched}>
                Tick already-have + matched
              </button>
              <button className={outline} onClick={untickAll}>
                Untick all
              </button>
            </div>
          </section>

          <div className="rounded-xl border border-line bg-panel">
            {preview.entries.map((entry) => {
              const choice = choices.get(entry.index) ?? {
                checked: false,
                dzId: null,
              };
              const reason = reasonLabel(entry);
              return (
                <div
                  key={entry.index}
                  className="border-b border-line px-3 py-2.5 last:border-0"
                >
                  <div className="flex min-w-0 items-start gap-2.5">
                    <input
                      type="checkbox"
                      aria-label={`Include ${entry.title}`}
                      checked={choice.checked}
                      disabled={!isSelectable(entry)}
                      onChange={(e) =>
                        setChoice(entry.index, {
                          checked: e.target.checked,
                        })
                      }
                      className="mt-1 size-5 shrink-0 accent-[#d9f99d]"
                    />
                    <span className="hidden w-7 shrink-0 pt-0.5 text-right text-sm tabular-nums text-muted sm:block">
                      {entry.index + 1}
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="break-words text-sm font-bold">
                        {entry.title}
                      </div>
                      <div className="truncate text-sm text-muted">
                        {entry.artist || "Unknown artist"}
                        {entry.duration > 0 &&
                          ` · ${formatTime(entry.duration)}`}
                        {entry.status === "owned" && entry.ownedAlbum && (
                          <> · in {entry.ownedAlbum}</>
                        )}
                      </div>
                      {entry.status === "matched" && entry.match && (
                        <div className="mt-2">
                          <CandidateLine candidate={entry.match} />
                        </div>
                      )}
                      {entry.status === "doubtful" && (
                        <div className="mt-2 space-y-1.5">
                          {entry.candidates.map((candidate) => (
                            <label
                              key={candidate.dzId}
                              className="flex min-h-11 cursor-pointer items-center gap-2.5 rounded-xl border border-line bg-base px-2.5 py-1.5"
                            >
                              <input
                                type="radio"
                                name={`doubtful-${entry.index}`}
                                aria-label={`Use ${candidate.title} by ${candidate.artist} from ${candidate.album}`}
                                checked={choice.dzId === candidate.dzId}
                                onChange={() =>
                                  setChoice(entry.index, {
                                    dzId: candidate.dzId,
                                    checked: true,
                                  })
                                }
                                className="size-5 shrink-0 accent-[#d9f99d]"
                              />
                              <CandidateLine candidate={candidate} />
                            </label>
                          ))}
                        </div>
                      )}
                      {reason && entry.status !== "matched" && (
                        <p className="mt-1.5 text-sm text-muted">{reason}</p>
                      )}
                    </div>
                    <StatusBadge entry={entry} />
                  </div>
                </div>
              );
            })}
          </div>

          <div className="sticky bottom-3 mt-4 flex flex-wrap items-center gap-2 rounded-2xl border border-line bg-panel p-3 shadow-lg">
            <p className="min-w-0 flex-1 text-sm text-muted">
              {counts.selected}{" "}
              {counts.selected === 1 ? "song" : "songs"} ticked ·{" "}
              {counts.alreadyHave} already have · {counts.toDownload} to
              download. Unfinished songs keep their place in the
              playlist.
            </p>
            <button
              className={solid}
              disabled={counts.selected === 0 || busy !== null}
              onClick={() => void confirm()}
            >
              <Icon name="download" size={17} />
              {busy === "confirm"
                ? "Importing…"
                : `Create playlist (${counts.selected})`}
            </button>
          </div>
        </>
      )}
    </>
  );
}
