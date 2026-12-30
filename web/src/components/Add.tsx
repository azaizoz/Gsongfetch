import { useState } from "react";
import type { FormEvent } from "react";
import { api, ApiError, formatTime } from "../api";
import type { Preview, SongPreview, SongSearchResult } from "../api";
import {
  canConfirmSongPreview,
  songResultLabel,
  songResultState,
} from "../addLogic";
import { Art, seedFromId } from "./Art";
import { Icon } from "./Icon";
import { Badge, Empty, TitleBlock } from "./ui";
import { ArtistAdd } from "./ArtistAdd";
import { field, solid } from "../styles";

const FIELDS = [
  { key: "artist", label: "Artist", placeholder: "e.g. Boards of Canada" },
  { key: "album", label: "Album", placeholder: "e.g. Geogaddi" },
  { key: "year", label: "Year (optional)", placeholder: "e.g. 2002" },
  { key: "genre", label: "Genre (optional)", placeholder: "e.g. Electronic" },
] as const;

type FormState = { artist: string; album: string; year: string; genre: string };
type SongFormState = { artist: string; title: string };
type Mode = "album" | "song" | "artist";

export function Add({
  notify,
  onQueued,
}: {
  notify: (message: string) => void;
  onQueued: () => void;
}) {
  const [mode, setMode] = useState<Mode>("album");
  const [form, setForm] = useState<FormState>({
    artist: "",
    album: "",
    year: "",
    genre: "",
  });
  const [preview, setPreview] = useState<Preview | null>(null);
  const [state, setState] = useState<"idle" | "loading" | "missing">("idle");
  const [confirming, setConfirming] = useState(false);

  const [songForm, setSongForm] = useState<SongFormState>({
    artist: "",
    title: "",
  });
  const [results, setResults] = useState<SongSearchResult[] | null>(null);
  const [songState, setSongState] = useState<"idle" | "loading" | "missing">(
    "idle",
  );
  const [songPreview, setSongPreview] = useState<SongPreview | null>(null);
  const [picking, setPicking] = useState<number | null>(null);

  function switchMode(next: Mode) {
    setMode(next);
    setPreview(null);
    setState("idle");
    setResults(null);
    setSongState("idle");
    setSongPreview(null);
    setPicking(null);
  }

  async function find(e: FormEvent) {
    e.preventDefault();
    setPreview(null);
    setState("loading");
    try {
      const result = await api.preview(form);
      if (!result.found) {
        setState("missing");
        return;
      }
      setPreview(result);
      setState("idle");
    } catch (error) {
      setState("idle");
      notify(
        error instanceof ApiError && error.status === 400
          ? error.message
          : "Album lookup failed. Check the connection and try again.",
      );
    }
  }

  async function confirm() {
    if (!preview || preview.trackCount === 0) return;
    setConfirming(true);
    try {
      await api.createJob(form);
      setPreview(null);
      setForm({ artist: "", album: "", year: "", genre: "" });
      notify("Album request added to the queue.");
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

  async function findSong(e: FormEvent) {
    e.preventDefault();
    setResults(null);
    setSongPreview(null);
    setSongState("loading");
    try {
      const result = await api.songSearch(songForm);
      if (result.results.length === 0) {
        setSongState("missing");
        return;
      }
      setResults(result.results);
      setSongState("idle");
    } catch (error) {
      setSongState("idle");
      notify(
        error instanceof ApiError &&
          (error.status === 400 || error.status === 429)
          ? error.message
          : "Song search failed. Check the connection and try again.",
      );
    }
  }

  async function pick(result: SongSearchResult) {
    setPicking(result.dzId);
    setSongPreview(null);
    try {
      setSongPreview(await api.songPreview(result.dzId));
    } catch (error) {
      notify(
        error instanceof ApiError
          ? error.message
          : "Song lookup failed. Check the connection and try again.",
      );
    } finally {
      setPicking(null);
    }
  }

  async function confirmSong() {
    if (!canConfirmSongPreview(songPreview) || !songPreview) return;
    setConfirming(true);
    try {
      await api.createSongJob(songPreview.dzId);
      setSongPreview(null);
      setResults(null);
      setSongForm({ artist: "", title: "" });
      notify("Song request added to the queue.");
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

  const toggle = (
    <div
      className="mb-4 inline-flex rounded-xl border border-line bg-panel p-1"
      role="group"
      aria-label="Add an album, a single song, or all songs by an artist"
    >
      {(
        [
          ["album", "Album"],
          ["song", "Song"],
          ["artist", "Artist"],
        ] as const
      ).map(([value, label]) => (
        <button
          key={value}
          type="button"
          aria-pressed={mode === value}
          onClick={() => switchMode(value)}
          className={`min-h-11 rounded-lg px-5 text-sm font-bold transition ${
            mode === value
              ? "bg-lime text-[#171e10]"
              : "text-muted hover:bg-white/5 hover:text-ink"
          }`}
        >
          {label}
        </button>
      ))}
    </div>
  );

  if (mode === "artist") {
    return (
      <>
        <TitleBlock
          title="Add"
          sub="Find an album, a single song, or all songs by an artist and send a download request to your home PC."
        />
        {toggle}
        <ArtistAdd notify={notify} onQueued={onQueued} />
      </>
    );
  }

  if (mode === "song") {
    return (
      <>
        <TitleBlock
          title="Add"
          sub="Find an album, a single song, or all songs by an artist and send a download request to your home PC."
        />
        {toggle}
        <div className="grid gap-4 lg:grid-cols-2">
          <div className="space-y-4">
            <form
              className="space-y-4 rounded-2xl border border-line bg-panel p-4 sm:p-6"
              onSubmit={findSong}
            >
              <h2 className="font-display text-xl font-bold">Song details</h2>
              <div className="grid gap-3 sm:grid-cols-2">
                <label className="block text-sm font-semibold">
                  Artist (optional)
                  <input
                    className={`${field} mt-1.5 !bg-base`}
                    value={songForm.artist}
                    placeholder="e.g. Boards of Canada"
                    onChange={(e) => {
                      setResults(null);
                      setSongPreview(null);
                      setSongState("idle");
                      setSongForm({ ...songForm, artist: e.target.value });
                    }}
                  />
                </label>
                <label className="block text-sm font-semibold">
                  Song title
                  <input
                    className={`${field} mt-1.5 !bg-base`}
                    required
                    value={songForm.title}
                    placeholder="e.g. Roygbiv"
                    onChange={(e) => {
                      setResults(null);
                      setSongPreview(null);
                      setSongState("idle");
                      setSongForm({ ...songForm, title: e.target.value });
                    }}
                  />
                </label>
              </div>
              <button className={solid} disabled={songState === "loading"}>
                <Icon name="search" size={17} />
                {songState === "loading" ? "Searching…" : "Find song"}
              </button>
            </form>
            {results && (
              <section
                className="rounded-2xl border border-line bg-panel p-4 sm:p-6"
                aria-live="polite"
              >
                <h2 className="mb-3 font-display text-xl font-bold">
                  Matches
                </h2>
                <div className="grid gap-2">
                  {results.map((result) => {
                    const resultState = songResultState(result);
                    const label = songResultLabel(resultState);
                    const inner = (
                      <>
                        <span className="block size-12 shrink-0 overflow-hidden rounded-lg">
                          {result.coverUrl ? (
                            <img
                              src={result.coverUrl}
                              alt=""
                              className="block h-full w-full object-cover"
                            />
                          ) : (
                            <Art n={seedFromId(result.album)} />
                          )}
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="block break-words font-bold">
                            {result.title}
                          </span>
                          <span className="block break-words text-sm text-muted">
                            {result.artist} · {result.album}
                            {resultState === "owned" && result.ownedAlbum
                              ? ` · in ${result.ownedAlbum}`
                              : ""}
                          </span>
                          <span className="mt-1 flex flex-wrap items-center gap-2 text-sm tabular-nums text-muted">
                            {formatTime(result.duration)}
                            {label && <Badge>{label}</Badge>}
                          </span>
                        </span>
                        {!label && <Icon name="right" size={17} />}
                      </>
                    );
                    return resultState === "available" ? (
                      <button
                        key={result.dzId}
                        type="button"
                        onClick={() => void pick(result)}
                        disabled={picking !== null}
                        aria-pressed={songPreview?.dzId === result.dzId}
                        className={`flex min-h-14 w-full items-center gap-3 rounded-xl border bg-base px-3 py-2 text-left transition hover:border-lime/60 ${
                          songPreview?.dzId === result.dzId
                            ? "border-lime/70"
                            : "border-line"
                        }`}
                      >
                        {inner}
                      </button>
                    ) : (
                      <div
                        key={result.dzId}
                        className="flex min-h-14 w-full items-center gap-3 rounded-xl border border-line bg-base px-3 py-2"
                      >
                        {inner}
                      </div>
                    );
                  })}
                </div>
              </section>
            )}
          </div>
          <section
            className="rounded-2xl border border-line bg-panel p-4 sm:p-6"
            aria-live="polite"
          >
            <h2 className="mb-4 font-display text-xl font-bold">Preview</h2>
            {songState === "loading" || picking !== null ? (
              <Empty
                icon="search"
                title="Searching for a match…"
                detail="Checking song details and library availability."
              />
            ) : songState === "missing" ? (
              <Empty
                icon="alert"
                title="Not found"
                detail="Check the artist and song spelling, then try again."
              />
            ) : songPreview ? (
              <>
                <div className="flex items-center gap-3">
                  <div className="size-20 shrink-0 overflow-hidden rounded-xl">
                    {songPreview.coverUrl ? (
                      <img
                        src={songPreview.coverUrl}
                        alt=""
                        className="block h-full w-full object-cover"
                      />
                    ) : (
                      <Art n={seedFromId(songPreview.album)} />
                    )}
                  </div>
                  <div className="min-w-0">
                    <h3 className="break-words text-lg font-bold">
                      {songPreview.title}
                    </h3>
                    <p className="break-words text-sm text-muted">
                      {songPreview.artist} · {songPreview.album}
                      {songPreview.year ? ` · ${songPreview.year}` : ""} ·{" "}
                      {formatTime(songPreview.duration)} · ~
                      {Math.round(songPreview.estimatedSizeMb)} MB
                    </p>
                  </div>
                </div>
                {songPreview.warnings.map((warning) => (
                  <p
                    key={warning}
                    className="mt-3 flex items-center gap-2 text-sm"
                  >
                    <Icon name="alert" size={17} /> {warning}
                  </p>
                ))}
                {songPreview.tracks.length > 0 && (
                  <div className="mt-4 rounded-xl border border-line bg-base">
                    {songPreview.tracks.map((track) => (
                      <div
                        key={`${track.disc}-${track.track}-${track.title}`}
                        className="flex min-h-11 items-center gap-3 px-3 py-1"
                      >
                        <span className="text-sm text-muted">
                          {track.disc > 1 ? `${track.disc}-` : ""}
                          {track.track}
                        </span>
                        <span className="min-w-0 flex-1 break-words text-sm">
                          {track.title}
                        </span>
                        <span className="text-sm tabular-nums text-muted">
                          {formatTime(track.duration)}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
                {canConfirmSongPreview(songPreview) && (
                  <button
                    className={`${solid} mt-4`}
                    onClick={confirmSong}
                    disabled={confirming}
                  >
                    <Icon name="check" size={17} />
                    {confirming ? "Queueing…" : "Confirm request"}
                  </button>
                )}
              </>
            ) : results ? (
              <Empty
                icon="music"
                title="Pick a song"
                detail="Choose a match to check its album, duration, and estimated size before queueing."
              />
            ) : (
              <Empty
                icon="music"
                title="No preview yet"
                detail="Search for a song to see up to five matches, then pick the one to download."
              />
            )}
          </section>
        </div>
      </>
    );
  }

  return (
    <>
      <TitleBlock
        title="Add"
        sub="Find an album, a single song, or all songs by an artist and send a download request to your home PC."
      />
      {toggle}
      <div className="grid gap-4 lg:grid-cols-2">
        <form
          className="space-y-4 rounded-2xl border border-line bg-panel p-4 sm:p-6"
          onSubmit={find}
        >
          <h2 className="font-display text-xl font-bold">Album details</h2>
          <div className="grid gap-3 sm:grid-cols-2">
            {FIELDS.map((f) => (
              <label key={f.key} className="block text-sm font-semibold">
                {f.label}
                <input
                  className={`${field} mt-1.5 !bg-base`}
                  required={f.key === "artist" || f.key === "album"}
                  pattern={f.key === "year" ? "[0-9]{4}" : undefined}
                  inputMode={f.key === "year" ? "numeric" : undefined}
                  value={form[f.key]}
                  placeholder={f.placeholder}
                  onChange={(e) => {
                    setPreview(null);
                    setState("idle");
                    setForm({ ...form, [f.key]: e.target.value });
                  }}
                />
              </label>
            ))}
          </div>
          <button className={solid} disabled={state === "loading"}>
            <Icon name="search" size={17} />
            {state === "loading" ? "Searching…" : "Find album"}
          </button>
        </form>
        <section
          className="rounded-2xl border border-line bg-panel p-4 sm:p-6"
          aria-live="polite"
        >
          <h2 className="mb-4 font-display text-xl font-bold">Preview</h2>
          {state === "loading" ? (
            <Empty
              icon="search"
              title="Searching for a match…"
              detail="Checking album details and track availability."
            />
          ) : state === "missing" ? (
            <Empty
              icon="alert"
              title="Not found"
              detail="Check the artist and album spelling, then try again."
            />
          ) : preview ? (
            <>
              <div className="flex items-center gap-3">
                <div className="size-20 shrink-0 overflow-hidden rounded-xl">
                  {preview.coverUrl ? (
                    <img
                      src={preview.coverUrl}
                      alt=""
                      className="block h-full w-full object-cover"
                    />
                  ) : (
                    <Art n={seedFromId(preview.album)} />
                  )}
                </div>
                <div className="min-w-0">
                  <h3 className="break-words text-lg font-bold">
                    {preview.album}
                  </h3>
                  <p className="break-words text-sm text-muted">
                    {preview.artist}
                    {preview.year ? ` · ${preview.year}` : ""} ·{" "}
                    {preview.trackCount} tracks · ~
                    {Math.round(preview.estimatedSizeMb)} MB
                  </p>
                </div>
              </div>
              {preview.warnings.map((warning) => (
                <p key={warning} className="mt-3 flex items-center gap-2 text-sm">
                  <Icon name="alert" size={17} /> {warning}
                </p>
              ))}
              {preview.tracks.length > 0 && (
                <div className="mt-4 max-h-72 overflow-auto rounded-xl border border-line bg-base">
                  {preview.tracks.map((track) => (
                    <div
                      key={`${track.disc}-${track.track}-${track.title}`}
                      className="flex min-h-11 items-center gap-3 border-b border-line px-3 py-1 last:border-0"
                    >
                      <span className="text-sm text-muted">
                        {track.disc > 1 ? `${track.disc}-` : ""}
                        {track.track}
                      </span>
                      <span className="min-w-0 flex-1 break-words text-sm">
                        {track.title}
                      </span>
                      <span className="text-sm tabular-nums text-muted">
                        {formatTime(track.duration)}
                      </span>
                    </div>
                  ))}
                </div>
              )}
              <button
                className={`${solid} mt-4`}
                onClick={confirm}
                disabled={confirming || preview.trackCount === 0}
              >
                <Icon name="check" size={17} />
                {confirming
                  ? "Queueing…"
                  : preview.trackCount === 0
                    ? "Nothing new to download"
                    : "Confirm request"}
              </button>
            </>
          ) : (
            <Empty
              icon="music"
              title="No preview yet"
              detail="Search for an album to check its cover, tracks, and estimated size."
            />
          )}
        </section>
      </div>
    </>
  );
}
