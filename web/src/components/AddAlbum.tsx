import { useState } from "react";
import type { FormEvent } from "react";
import { api, ApiError, formatTime } from "../api";
import type { Preview } from "../api";
import { Art, seedFromId } from "./Art";
import { Icon } from "./Icon";
import { Empty, TitleBlock } from "./ui";
import { field, solid } from "../styles";

const FIELDS = [
  { key: "artist", label: "Artist", placeholder: "e.g. Boards of Canada" },
  { key: "album", label: "Album", placeholder: "e.g. Geogaddi" },
  { key: "year", label: "Year (optional)", placeholder: "e.g. 2002" },
  { key: "genre", label: "Genre (optional)", placeholder: "e.g. Electronic" },
] as const;

type FormState = { artist: string; album: string; year: string; genre: string };

export function AddAlbum({
  notify,
  onQueued,
}: {
  notify: (message: string) => void;
  onQueued: () => void;
}) {
  const [form, setForm] = useState<FormState>({
    artist: "",
    album: "",
    year: "",
    genre: "",
  });
  const [preview, setPreview] = useState<Preview | null>(null);
  const [state, setState] = useState<"idle" | "loading" | "missing">("idle");
  const [confirming, setConfirming] = useState(false);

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

  return (
    <>
      <TitleBlock
        title="Add album"
        sub="Find an album and send a download request to your home PC."
      />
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
