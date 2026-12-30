import { useMemo, useState } from "react";
import type { FormEvent } from "react";
import { api, ApiError } from "../api";
import type { ArtistPreview, ArtistSearchResult } from "../api";
import {
  defaultSelectedIds,
  formatFreeDisk,
  formatSizeMb,
  releaseKindLabel,
  selectionTotals,
} from "../artistLogic";
import { Art, seedFromId } from "./Art";
import { Icon } from "./Icon";
import { Badge, Empty } from "./ui";
import { field, outline, solid } from "../styles";

/** All songs of an artist (PLAN-V2 Phase 5): search, pick the right
 * artist, tick releases (albums + EPs by default), see the total size
 * next to the free disk space, then confirm one batched request. */
export function ArtistAdd({
  notify,
  onQueued,
}: {
  notify: (message: string) => void;
  onQueued: () => void;
}) {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<ArtistSearchResult[] | null>(null);
  const [state, setState] = useState<
    "idle" | "searching" | "missing" | "loading"
  >("idle");
  const [preview, setPreview] = useState<ArtistPreview | null>(null);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [confirming, setConfirming] = useState(false);

  const totals = useMemo(
    () => (preview ? selectionTotals(preview, selected) : null),
    [preview, selected],
  );

  async function find(e: FormEvent) {
    e.preventDefault();
    setResults(null);
    setPreview(null);
    setState("searching");
    try {
      const result = await api.artistSearch(query.trim());
      if (result.results.length === 0) {
        setState("missing");
        return;
      }
      setResults(result.results);
      setState("idle");
    } catch (error) {
      setState("idle");
      notify(
        error instanceof ApiError &&
          (error.status === 400 || error.status === 429)
          ? error.message
          : "Artist search failed. Check the connection and try again.",
      );
    }
  }

  async function pick(result: ArtistSearchResult) {
    setPreview(null);
    setState("loading");
    try {
      const loaded = await api.artistPreview(result.dzId);
      setPreview(loaded);
      setSelected(defaultSelectedIds(loaded));
      setState("idle");
    } catch (error) {
      setState("idle");
      notify(
        error instanceof ApiError
          ? error.message
          : "Artist lookup failed. Check the connection and try again.",
      );
    }
  }

  function toggleRelease(dzId: number) {
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(dzId)) next.delete(dzId);
      else next.add(dzId);
      return next;
    });
  }

  async function confirm() {
    if (!preview || !totals?.canConfirm) return;
    setConfirming(true);
    try {
      const result = await api.createArtistJob(
        preview.artist.dzId,
        [...selected],
      );
      notify(
        `Artist request added to the queue: ${result.counts.downloading} songs in batches. Pause or cancel it in Downloads.`,
      );
      setPreview(null);
      setResults(null);
      setQuery("");
      setSelected(new Set());
      onQueued();
    } catch (error) {
      notify(
        error instanceof ApiError
          ? error.message
          : "The request could not be queued. Try again.",
      );
    } finally {
      setConfirming(false);
    }
  }

  return (
    <div className="grid items-start gap-4 lg:grid-cols-[380px_1fr]">
      <div className="space-y-4 lg:sticky lg:top-4">
        <form
          className="space-y-4 rounded-2xl border border-line bg-panel p-4 sm:p-6"
          onSubmit={find}
        >
          <h2 className="font-display text-xl font-bold">Artist</h2>
          <label className="block text-sm font-semibold">
            Artist name
            <input
              className={`${field} mt-1.5 !bg-base`}
              required
              value={query}
              placeholder="e.g. Boards of Canada"
              onChange={(e) => {
                setResults(null);
                setPreview(null);
                setState("idle");
                setQuery(e.target.value);
              }}
            />
          </label>
          <button className={solid} disabled={state === "searching"}>
            <Icon name="search" size={17} />
            {state === "searching" ? "Searching…" : "Find artist"}
          </button>
          {results && !preview && (
            <div className="grid gap-2" aria-live="polite">
              {results.map((result) => (
                <button
                  key={result.dzId}
                  type="button"
                  onClick={() => void pick(result)}
                  disabled={state === "loading"}
                  aria-pressed={false}
                  className="flex min-h-14 w-full items-center gap-3 rounded-xl border border-line bg-base px-3 py-2 text-left transition hover:border-lime/60"
                >
                  <span className="block size-12 shrink-0 overflow-hidden rounded-lg">
                    {result.pictureUrl ? (
                      <img
                        src={result.pictureUrl}
                        alt=""
                        className="block h-full w-full object-cover"
                      />
                    ) : (
                      <Art n={seedFromId(result.name)} />
                    )}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block break-words font-bold">
                      {result.name}
                    </span>
                    <span className="block text-sm text-muted">
                      {result.albumCount} releases
                      {result.fanCount
                        ? ` · ${result.fanCount.toLocaleString()} fans`
                        : ""}
                    </span>
                  </span>
                  <Icon name="right" size={17} />
                </button>
              ))}
            </div>
          )}
        </form>

        {preview && totals && (
          <section
            className="rounded-2xl border border-line bg-panel p-4 sm:p-6"
            aria-live="polite"
          >
            <div className="flex items-center gap-3">
              <div className="size-14 shrink-0 overflow-hidden rounded-xl">
                {preview.artist.pictureUrl ? (
                  <img
                    src={preview.artist.pictureUrl}
                    alt=""
                    className="block h-full w-full object-cover"
                  />
                ) : (
                  <Art n={seedFromId(preview.artist.name)} />
                )}
              </div>
              <div className="min-w-0">
                <h3 className="break-words text-lg font-bold">
                  {preview.artist.name}
                </h3>
                <p className="text-sm text-muted">
                  {preview.releaseCount} releases · {totals.releases}{" "}
                  ticked
                </p>
              </div>
            </div>
            <dl className="mt-4 grid gap-1.5 text-sm">
              <div className="flex justify-between gap-3">
                <dt className="text-muted">Songs to download</dt>
                <dd className="font-bold tabular-nums">{totals.songs}</dd>
              </div>
              <div className="flex justify-between gap-3">
                <dt className="text-muted">Already in your library</dt>
                <dd className="tabular-nums">{totals.alreadyHave}</dd>
              </div>
              {totals.alreadyQueued > 0 && (
                <div className="flex justify-between gap-3">
                  <dt className="text-muted">Already queued</dt>
                  <dd className="tabular-nums">{totals.alreadyQueued}</dd>
                </div>
              )}
              {totals.duplicates > 0 && (
                <div className="flex justify-between gap-3">
                  <dt className="text-muted">
                    Duplicates across editions skipped
                  </dt>
                  <dd className="tabular-nums">{totals.duplicates}</dd>
                </div>
              )}
              <div className="flex justify-between gap-3">
                <dt className="text-muted">Estimated size</dt>
                <dd className="font-bold tabular-nums">
                  ~{formatSizeMb(totals.estimatedSizeMb)}
                </dd>
              </div>
              <div className="flex justify-between gap-3">
                <dt className="text-muted">Free disk space</dt>
                <dd className="tabular-nums">
                  {formatFreeDisk(preview.freeDiskBytes)}
                </dd>
              </div>
            </dl>
            {!totals.fitsDisk && (
              <p className="mt-3 flex items-center gap-2 text-sm">
                <Icon name="alert" size={17} /> Not enough free disk
                space for this selection. Untick some releases.
              </p>
            )}
            {totals.songs === 0 && (
              <p className="mt-3 flex items-center gap-2 text-sm">
                <Icon name="alert" size={17} /> Nothing new to download
                in the ticked releases.
              </p>
            )}
            <button
              className={`${solid} mt-4 w-full`}
              onClick={confirm}
              disabled={confirming || !totals.canConfirm}
            >
              <Icon name="check" size={17} />
              {confirming
                ? "Queueing…"
                : totals.songs === 0
                  ? "Nothing new to download"
                  : `Download ${totals.songs} songs in batches`}
            </button>
            <p className="mt-2 text-sm text-muted">
              Runs in batches of 25 through the queue. You can pause or
              cancel it in Downloads; songs already downloaded stay.
            </p>
          </section>
        )}
      </div>

      <section
        className="rounded-2xl border border-line bg-panel p-4 sm:p-6"
        aria-live="polite"
      >
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
          <h2 className="font-display text-xl font-bold">Releases</h2>
          {preview && (
            <div className="flex gap-2">
              <button
                type="button"
                className={`${outline} !min-h-9 px-3 text-xs`}
                onClick={() => setSelected(defaultSelectedIds(preview))}
              >
                Albums &amp; EPs
              </button>
              <button
                type="button"
                className={`${outline} !min-h-9 px-3 text-xs`}
                onClick={() => setSelected(new Set())}
              >
                None
              </button>
            </div>
          )}
        </div>
        {state === "searching" || state === "loading" ? (
          <Empty
            icon="search"
            title={
              state === "loading"
                ? "Reading the discography…"
                : "Searching for the artist…"
            }
            detail={
              state === "loading"
                ? "Checking every release against your library. This can take a moment for a big catalogue."
                : "Finding artists with that name."
            }
          />
        ) : state === "missing" ? (
          <Empty
            icon="alert"
            title="Not found"
            detail="Check the artist spelling, then try again."
          />
        ) : preview ? (
          <>
            {preview.warnings.map((warning) => (
              <p
                key={warning}
                className="mb-3 flex items-center gap-2 text-sm"
              >
                <Icon name="alert" size={17} /> {warning}
              </p>
            ))}
            <div className="grid gap-2">
              {preview.releases.map((release) => {
                const ticked = selected.has(release.dzId);
                return (
                  <label
                    key={release.dzId}
                    className={`flex min-h-14 items-center gap-3 rounded-xl border bg-base px-3 py-2 transition ${
                      release.unavailable
                        ? "border-line opacity-60"
                        : ticked
                          ? "border-lime/70"
                          : "border-line hover:border-lime/60"
                    }`}
                  >
                    <input
                      type="checkbox"
                      className="size-5 shrink-0 accent-[#d9f99d]"
                      checked={ticked}
                      disabled={release.unavailable}
                      onChange={() => toggleRelease(release.dzId)}
                      aria-label={`Download ${release.title}`}
                    />
                    <span className="block size-12 shrink-0 overflow-hidden rounded-lg">
                      {release.coverUrl ? (
                        <img
                          src={release.coverUrl}
                          alt=""
                          loading="lazy"
                          className="block h-full w-full object-cover"
                        />
                      ) : (
                        <Art n={seedFromId(release.title)} />
                      )}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block break-words font-bold">
                        {release.title}
                      </span>
                      <span className="block text-sm text-muted">
                        {release.year ? `${release.year} · ` : ""}
                        {release.trackCount} songs
                        {release.alreadyHave > 0
                          ? ` · ${release.alreadyHave} already have`
                          : ""}
                        {release.alreadyQueued > 0
                          ? ` · ${release.alreadyQueued} queued`
                          : ""}
                        {release.newCount > 0
                          ? ` · ~${formatSizeMb(release.estimatedSizeMb)}`
                          : ""}
                        {release.unavailable ? " · could not be read" : ""}
                      </span>
                    </span>
                    <Badge>{releaseKindLabel(release)}</Badge>
                  </label>
                );
              })}
            </div>
          </>
        ) : results ? (
          <Empty
            icon="music"
            title="Pick the artist"
            detail="Choose the right artist to see every album, EP, single, compilation and live release."
          />
        ) : (
          <Empty
            icon="music"
            title="No artist yet"
            detail="Search for an artist, pick the right one, then tick the releases to download. Albums and EPs start ticked."
          />
        )}
      </section>
    </div>
  );
}
