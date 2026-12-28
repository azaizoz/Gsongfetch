import { useState } from "react";
import { api, ApiError, formatTime } from "../api";
import type { Album, ReviewItem } from "../api";
import type { Player } from "../hooks/usePlayer";
import { Art, seedFromId } from "./Art";
import { Icon } from "./Icon";
import { Empty, Modal, TitleBlock } from "./ui";
import { iconButton, outline, solid } from "../styles";

/** Play a review item through the real player as a one-track album. */
function asAlbum(item: ReviewItem): Album {
  return {
    id: `review-${item.id}`,
    title: item.album,
    artist: item.albumArtist,
    albumArtist: item.albumArtist,
    year: item.year,
    genre: item.genre,
    trackCount: 1,
    addedAt: "",
    coverUrl: item.coverUrl,
    tracks: [
      {
        id: item.id,
        title: item.title,
        artist: item.artist,
        albumId: `review-${item.id}`,
        disc: item.disc,
        track: item.track,
        duration: item.duration,
        streamUrl: item.streamUrl,
        coverUrl: item.coverUrl,
      },
    ],
  };
}

function details(item: ReviewItem): string[] {
  const reasons = item.reasons;
  const lines: string[] = [];
  if (reasons.soundErr !== null && reasons.soundErr !== undefined) {
    lines.push(
      `Sound difference from the album preview: ${Math.round(reasons.soundErr * 100)}%`,
    );
  }
  if (reasons.videoTitle) {
    lines.push(
      `Downloaded from: “${reasons.videoTitle}”${reasons.channel ? ` · ${reasons.channel}` : ""}`,
    );
  } else if (reasons.channel) {
    lines.push(`Downloaded from channel: ${reasons.channel}`);
  }
  if (
    reasons.lengthDiffSec !== null &&
    reasons.lengthDiffSec !== undefined &&
    reasons.lengthDiffSec !== 0
  ) {
    const diff = Math.abs(Math.round(reasons.lengthDiffSec));
    lines.push(
      `Length is ${diff}s ${reasons.lengthDiffSec > 0 ? "longer" : "shorter"} than the album version${reasons.expectedDuration ? ` (${formatTime(reasons.expectedDuration)})` : ""}`,
    );
  }
  return lines;
}

export function Review({
  items,
  loading,
  error,
  reload,
  notify,
  player,
  onDecided,
}: {
  items: ReviewItem[];
  loading: boolean;
  error: string | null;
  reload: () => void;
  notify: (message: string) => void;
  player: Player;
  onDecided: () => void;
}) {
  const [busyId, setBusyId] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<ReviewItem | null>(null);

  async function decide(item: ReviewItem, action: "keep" | "delete") {
    setBusyId(item.id);
    try {
      await api.reviewAction(item.id, action);
      if (player.track?.id === item.id) player.stop();
      notify(
        action === "keep"
          ? "Track kept in your library."
          : "Track deleted.",
      );
      onDecided();
    } catch (err) {
      notify(
        err instanceof ApiError && err.status === 409
          ? "That track was already decided."
          : err instanceof ApiError && err.status === 404
            ? "That track is no longer waiting for review."
            : "That did not work. Try again in a moment.",
      );
      reload();
    } finally {
      setBusyId(null);
      setConfirmDelete(null);
    }
  }

  return (
    <>
      <TitleBlock
        title="Review"
        sub={`${items.length} ${items.length === 1 ? "track needs" : "tracks need"} your attention.`}
      />
      {error ? (
        <Empty
          icon="alert"
          title="Review could not be loaded"
          detail={error}
          action={
            <button className={outline} onClick={reload}>
              Try again
            </button>
          }
        />
      ) : loading && items.length === 0 ? (
        <Empty
          icon="review"
          title="Loading review…"
          detail="Reading doubtful downloads from your home PC."
        />
      ) : items.length ? (
        <div className="grid gap-3">
          {items.map((item) => {
            const active = player.track?.id === item.id;
            const busy = busyId === item.id;
            return (
              <article
                key={item.id}
                className="flex flex-wrap items-center gap-3 rounded-xl border border-line bg-panel p-3"
              >
                <div className="size-12 shrink-0 overflow-hidden rounded-lg">
                  {item.coverUrl ? (
                    <img
                      src={item.coverUrl}
                      alt=""
                      className="block h-full w-full object-cover"
                    />
                  ) : (
                    <Art n={seedFromId(item.id)} />
                  )}
                </div>
                <div className="min-w-0 flex-1 basis-36">
                  <h2 className="font-bold">
                    {item.title}{" "}
                    <span className="text-sm font-medium text-muted">
                      · {item.artist}
                    </span>
                  </h2>
                  <p className="text-sm text-muted">
                    {item.album}
                    {item.year ? ` · ${item.year}` : ""}
                    {item.duration
                      ? ` · ${formatTime(item.duration)}`
                      : ""}
                  </p>
                  <p className="mt-1 text-sm text-muted">{item.reason}</p>
                  {details(item).map((line) => (
                    <p key={line} className="text-sm text-muted">
                      {line}
                    </p>
                  ))}
                </div>
                <div className="flex gap-2">
                  <button
                    className={iconButton}
                    aria-label={`Play ${item.title}`}
                    onClick={() => player.playAlbum(asAlbum(item), 0)}
                  >
                    <Icon
                      name={active && player.playing ? "pause" : "play"}
                      size={17}
                    />
                  </button>
                  <button
                    className={outline}
                    disabled={busy}
                    onClick={() => void decide(item, "keep")}
                  >
                    {busy ? "Working…" : "Keep"}
                  </button>
                  <button
                    className={outline}
                    disabled={busy}
                    onClick={() => setConfirmDelete(item)}
                  >
                    Delete
                  </button>
                </div>
              </article>
            );
          })}
        </div>
      ) : (
        <Empty
          icon="check"
          title="All caught up"
          detail="New tracks that need a closer listen will appear here."
        />
      )}
      {confirmDelete && (
        <Modal title="Delete track" close={() => setConfirmDelete(null)}>
          <p className="text-sm text-muted">
            Delete “{confirmDelete.title}” by {confirmDelete.artist}? The
            downloaded file will be removed from your home PC.
          </p>
          <div className="mt-5 flex justify-end gap-2">
            <button
              className={outline}
              onClick={() => setConfirmDelete(null)}
            >
              Cancel
            </button>
            <button
              className={solid}
              disabled={busyId === confirmDelete.id}
              onClick={() => void decide(confirmDelete, "delete")}
            >
              Delete
            </button>
          </div>
        </Modal>
      )}
    </>
  );
}
