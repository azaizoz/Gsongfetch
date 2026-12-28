import type { Album } from "../api";
import { formatTime } from "../api";
import { AlbumArt } from "./Art";
import { Icon } from "./Icon";
import { iconButton } from "../styles";

export function AlbumCard({
  album,
  list,
  open,
  play,
}: {
  album: Album;
  list: boolean;
  open: () => void;
  play: () => void;
}) {
  return (
    <article
      className={`group relative min-w-0 ${
        list ? "flex items-center gap-4 rounded-xl border border-line bg-panel p-2 pr-3" : ""
      }`}
    >
      <button
        onClick={open}
        aria-label={`Open ${album.title} by ${album.artist}`}
        className={`relative block overflow-hidden rounded-xl bg-panel ${
          list ? "size-16 shrink-0" : "aspect-square w-full"
        }`}
      >
        <div className="h-full w-full transition duration-300 group-hover:scale-[1.035]">
          <AlbumArt album={album} />
        </div>
      </button>
      <div className={`flex min-w-0 items-center justify-between gap-1 ${list ? "flex-1" : "pt-1.5"}`}>
        <button onClick={open} className="min-w-0 flex-1 rounded-md py-1 text-left">
          <span className="block truncate text-[15px] font-bold leading-5">{album.title}</span>
          <span className="mt-0.5 block truncate text-sm text-muted">
            {album.artist}
            <span className="px-1.5">·</span>
            {album.year || "—"}
          </span>
        </button>
        <button
          onClick={play}
          className={iconButton}
          aria-label={`Play ${album.title}`}
          title="Play album"
        >
          <Icon name="play" size={18} />
        </button>
      </div>
    </article>
  );
}

export function TrackRow({
  album,
  index,
  play,
  active,
  playing,
}: {
  album: Album;
  index: number;
  play: () => void;
  active?: boolean;
  playing?: boolean;
}) {
  const track = album.tracks[index];
  return (
    <div className="flex min-w-0 items-center gap-1 border-b border-line px-1 last:border-0 sm:gap-3 sm:px-3">
      <button
        onClick={play}
        aria-label={`${active && playing ? "Pause" : "Play"} ${track.title}`}
        className={iconButton}
      >
        <Icon name={active && playing ? "pause" : active ? "wave" : "play"} size={17} />
      </button>
      <span className="hidden w-7 shrink-0 text-right text-sm tabular-nums text-muted sm:block">
        {track.track || index + 1}
      </span>
      <div className="min-w-0 flex-1 py-2">
        <div className={`break-words text-sm font-bold ${active ? "text-lime" : ""}`}>
          {track.title}
        </div>
        <div className="text-sm text-muted">{track.artist}</div>
      </div>
      <span className="pr-2 text-sm tabular-nums text-muted sm:pr-0">
        {formatTime(track.duration)}
      </span>
    </div>
  );
}
