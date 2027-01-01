import { useState } from "react";
import { formatTime } from "../api";
import type { Player as PlayerState } from "../hooks/usePlayer";
import { AlbumArt } from "./Art";
import { useSound } from "../hooks/useSound";
import { Icon } from "./Icon";
import type { Glyph } from "./Icon";
import { SoundSettings } from "./SoundSettings";
import { Modal } from "./ui";
import { iconButton } from "../styles";

export function Player({ player }: { player: PlayerState }) {
  const [full, setFull] = useState(false);
  const { queue, track, playing, position, duration } = player;
  const [soundOpen, setSoundOpen] = useState(false);
  const sound = useSound(player.audioRef, playing, track?.id);
  const soundActive = sound.settings.on || sound.settings.eight;
  const openSound = () => {
    setFull(false);
    setSoundOpen(true);
  };

  const control = (
    name: Glyph,
    label: string,
    run: () => void,
    pressed?: boolean,
  ) => (
    <button
      aria-label={label}
      title={label}
      aria-pressed={pressed}
      className={`${iconButton} ${pressed ? "!text-lime" : ""}`}
      onClick={run}
    >
      <Icon name={name} size={18} />
    </button>
  );
  const playButton = (
    <button
      className="grid size-11 shrink-0 place-items-center rounded-full bg-lime text-[#171e10] hover:bg-[#e6ffa9]"
      aria-label={playing ? "Pause" : "Play"}
      onClick={player.toggle}
    >
      <Icon name={playing ? "pause" : "play"} size={18} />
    </button>
  );
  const seek = (
    <input
      aria-label="Seek"
      className="h-5 min-w-0 flex-1"
      type="range"
      min="0"
      max={Math.max(duration, 0)}
      step="0.1"
      value={Math.min(position, duration || position)}
      onChange={(e) => player.seek(+e.target.value)}
    />
  );

  const repeatLabel =
    player.repeat === "one"
      ? "Repeat one song (press for repeat off)"
      : player.repeat === "playlist"
        ? "Repeat playlist (press for repeat one)"
        : "Repeat off (press for repeat playlist)";
  const repeatControl = control(
    player.repeat === "one" ? "repeatOne" : "repeat",
    repeatLabel,
    player.cycleRepeat,
    player.repeat !== "off",
  );
  const toggleRow = (
    label: string,
    detail: string,
    value: boolean,
    change: (next: boolean) => void,
  ) => (
    <button
      aria-pressed={value}
      onClick={() => change(!value)}
      className="flex min-h-11 w-full items-center justify-between gap-3 rounded-xl border border-line bg-panel px-3 text-left"
    >
      <span className="min-w-0">
        <span className="block text-sm font-bold">{label}</span>
        <span className="block text-sm text-muted">{detail}</span>
      </span>
      <span
        className={`shrink-0 rounded-md px-2 py-1 text-xs font-bold ${value ? "bg-lime/10 text-lime" : "bg-white/8 text-muted"}`}
      >
        {value ? "On" : "Off"}
      </span>
    </button>
  );

  return (
    <>
      <audio ref={player.audioRef} preload="metadata" {...player.audioHandlers} />
      {queue && track && (
        <footer className="fixed inset-x-0 bottom-14 z-30 border-t border-line bg-[#181a17] md:bottom-0">
          <div className="mx-auto flex min-h-[66px] max-w-[1700px] items-center gap-2 px-3 md:grid md:min-h-[86px] md:grid-cols-[1fr_minmax(270px,1.35fr)_1fr] md:gap-4 md:px-6">
            <button
              aria-label="Expand player"
              onClick={() => setFull(true)}
              className="flex min-w-0 flex-1 items-center gap-2.5 rounded-lg text-left"
            >
              <span className="block size-10 shrink-0 overflow-hidden rounded-lg md:size-12">
                <AlbumArt album={{ ...queue.album, coverUrl: track.coverUrl ?? queue.album.coverUrl }} />
              </span>
              <span className="min-w-0">
                <span className="block truncate text-sm font-bold">{track.title}</span>
                <span className="block truncate text-sm text-muted">
                  {track.artist}
                  {queue.playlistName && ` · ${queue.playlistName}`}
                </span>
              </span>
            </button>
            <div className="flex items-center gap-1 md:flex-col md:gap-0">
              <div className="flex items-center gap-1 md:gap-2">
                <span className="hidden md:block">
                  {control("shuffle", "Shuffle", () => player.setShuffle(!player.shuffle), player.shuffle)}
                </span>
                <span className="hidden md:block">
                  {control("prev", "Previous track", () => player.step(-1))}
                </span>
                {playButton}
                {control("next", "Next track", () => player.step(1))}
                <span className="hidden md:block">
                  {repeatControl}
                </span>
              </div>
              <div className="hidden w-full max-w-[450px] items-center gap-2 pb-1.5 text-xs tabular-nums text-muted md:flex">
                <span>{formatTime(position)}</span>
                {seek}
                <span>{formatTime(duration)}</span>
              </div>
            </div>
            <div className="flex items-center justify-end md:gap-2">
              <span className="hidden md:block">
                {control("sliders", "Sound settings", openSound, soundActive)}
              </span>
              <span className="hidden md:block">
                {control(
                  player.muted ? "mute" : "volume",
                  player.muted ? "Unmute" : "Mute",
                  () => player.setMuted(!player.muted),
                  player.muted,
                )}
              </span>
              {control("up", "Expand player", () => setFull(true))}
            </div>
          </div>
          <div className="absolute inset-x-0 bottom-0 h-px bg-line md:hidden">
            <div
              className="h-full bg-lime"
              style={{ width: `${duration ? Math.min(100, (position / duration) * 100) : 0}%` }}
            />
          </div>
        </footer>
      )}
      {full && queue && track && (
        <Modal title="Now playing" close={() => setFull(false)}>
          <div className="mx-auto aspect-square max-w-[300px] overflow-hidden rounded-2xl">
            <AlbumArt album={{ ...queue.album, coverUrl: track.coverUrl ?? queue.album.coverUrl }} />
          </div>
          <h3 className="mt-4 font-display text-2xl font-extrabold">{track.title}</h3>
          <p className="text-sm text-muted">
            {track.artist} · {queue.playlistName ?? queue.album.title}
          </p>
          <div className="mt-3 flex items-center gap-2 text-sm tabular-nums text-muted">
            <span>{formatTime(position)}</span>
            {seek}
            <span>{formatTime(duration)}</span>
          </div>
          <div className="mt-2 flex items-center justify-center gap-1 sm:gap-3">
            {control("shuffle", "Shuffle", () => player.setShuffle(!player.shuffle), player.shuffle)}
            {control("prev", "Previous track", () => player.step(-1))}
            {playButton}
            {control("next", "Next track", () => player.step(1))}
            {repeatControl}
          </div>
          <div className="mt-4 space-y-2">
            <button
              onClick={openSound}
              className="flex min-h-11 w-full items-center justify-between gap-3 rounded-xl border border-line bg-panel px-3 text-left"
            >
              <span className="min-w-0">
                <span className="block text-sm font-bold">Sound</span>
                <span className="block text-sm text-muted">Equalizer, presets, 8D and song fades.</span>
              </span>
              <Icon name="sliders" size={18} />
            </button>
            {toggleRow(
              "Shuffle",
              "Songs play in random order, without repeating until all have played.",
              player.shuffle,
              player.setShuffle,
            )}
            {toggleRow(
              "Auto-continue playlists",
              "When a playlist ends, continue with the next one in your list.",
              player.autoContinue,
              player.setAutoContinue,
            )}
            <p className="px-1 text-sm text-muted">
              Repeat:{" "}
              {player.repeat === "one"
                ? "one song"
                : player.repeat === "playlist"
                  ? "whole playlist / queue"
                  : "off"}{" "}
              — press the repeat button to change. Settings are saved on
              your home PC and shared with your other devices.
            </p>
          </div>
        </Modal>
      )}
      {soundOpen && <SoundSettings controls={sound} close={() => setSoundOpen(false)} />}
    </>
  );
}
