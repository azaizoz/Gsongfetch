import { useCallback, useEffect, useRef, useState } from "react";
import type { Album, Track } from "../api";

export type Queue = { album: Album; index: number };

export function usePlayer(onError: (message: string) => void) {
  const audioRef = useRef<HTMLAudioElement>(null);
  const [queue, setQueue] = useState<Queue | null>(null);
  const [playing, setPlaying] = useState(false);
  const [position, setPosition] = useState(0);
  const [duration, setDuration] = useState(0);
  const [shuffle, setShuffle] = useState(false);
  const [repeat, setRepeat] = useState(false);
  const [muted, setMuted] = useState(false);
  const wantPlay = useRef(false);

  const track: Track | null = queue ? (queue.album.tracks[queue.index] ?? null) : null;

  const start = useCallback(
    (album: Album, index: number) => {
      wantPlay.current = true;
      setPosition(0);
      setDuration(album.tracks[index]?.duration ?? 0);
      setQueue({ album, index });
    },
    [],
  );

  const toggle = useCallback(() => {
    const audio = audioRef.current;
    if (!audio || !track) return;
    if (audio.paused) {
      wantPlay.current = true;
      void audio.play().catch(() => onError("Playback could not start. Try pressing Play again."));
    } else {
      wantPlay.current = false;
      audio.pause();
    }
  }, [track, onError]);

  const playAlbum = useCallback(
    (album: Album, index = 0) => {
      const current = queue?.album.tracks[queue.index];
      const next = album.tracks[index];
      // Same track from the same source toggles; switching stream <-> saved
      // blob (or a fresh blob URL) starts playback from the new source.
      if (
        queue?.album.id === album.id &&
        queue.index === index &&
        current?.streamUrl === next?.streamUrl
      ) {
        toggle();
        return;
      }
      start(album, index);
    },
    [queue, start, toggle],
  );

  const step = useCallback(
    (direction: 1 | -1) => {
      if (!queue) return;
      const count = queue.album.tracks.length;
      if (!count) return;
      let index: number;
      if (shuffle && count > 1) {
        do {
          index = Math.floor(Math.random() * count);
        } while (index === queue.index);
      } else {
        index = (queue.index + direction + count) % count;
      }
      start(queue.album, index);
    },
    [queue, shuffle, start],
  );

  const seek = useCallback((seconds: number) => {
    const audio = audioRef.current;
    if (!audio) return;
    audio.currentTime = seconds;
    setPosition(seconds);
  }, []);

  const stop = useCallback(() => {
    wantPlay.current = false;
    audioRef.current?.pause();
    setQueue(null);
    setPlaying(false);
    setPosition(0);
    setDuration(0);
  }, []);

  // Load the selected track into the single <audio> element.
  useEffect(() => {
    const audio = audioRef.current;
    if (!audio || !track) return;
    const sourceKey = `${track.id}|${track.streamUrl}`;
    if (audio.dataset.sourceKey !== sourceKey) {
      audio.dataset.sourceKey = sourceKey;
      audio.src = track.streamUrl;
      audio.load();
    }
    if (wantPlay.current) {
      void audio.play().catch(() => {
        wantPlay.current = false;
        onError("Playback could not start. Try pressing Play again.");
      });
    }
  }, [track, onError]);

  useEffect(() => {
    if (audioRef.current) audioRef.current.muted = muted;
  }, [muted]);

  // Media Session: lock-screen / notification controls on the phone.
  useEffect(() => {
    if (!("mediaSession" in navigator) || !track || !queue) return;
    const cover = track.coverUrl ?? queue.album.coverUrl;
    const artwork = cover
      ? [{ src: new URL(cover, window.location.href).href }]
      : [];
    navigator.mediaSession.metadata = new MediaMetadata({
      title: track.title,
      artist: track.artist,
      album: queue.album.title,
      artwork,
    });
    navigator.mediaSession.playbackState = playing ? "playing" : "paused";
    const handlers: [MediaSessionAction, MediaSessionActionHandler][] = [
      ["play", () => toggle()],
      ["pause", () => toggle()],
      ["previoustrack", () => step(-1)],
      ["nexttrack", () => step(1)],
      [
        "seekto",
        (details) => {
          if (details.seekTime !== undefined) seek(details.seekTime);
        },
      ],
    ];
    for (const [action, handler] of handlers) {
      try {
        navigator.mediaSession.setActionHandler(action, handler);
      } catch {
        // Unsupported action on this browser; the in-app controls still work.
      }
    }
    return () => {
      for (const [action] of handlers) {
        try {
          navigator.mediaSession.setActionHandler(action, null);
        } catch {
          // ignore
        }
      }
    };
  }, [track, queue, playing, toggle, step, seek]);

  const audioHandlers = {
    onPlay: () => setPlaying(true),
    onPause: () => setPlaying(false),
    onTimeUpdate: () => {
      const audio = audioRef.current;
      if (audio) setPosition(audio.currentTime);
    },
    onLoadedMetadata: () => {
      const audio = audioRef.current;
      if (audio && Number.isFinite(audio.duration)) setDuration(audio.duration);
    },
    onDurationChange: () => {
      const audio = audioRef.current;
      if (audio && Number.isFinite(audio.duration)) setDuration(audio.duration);
    },
    onEnded: () => {
      const audio = audioRef.current;
      if (repeat && audio) {
        audio.currentTime = 0;
        void audio.play().catch(() => undefined);
      } else {
        step(1);
      }
    },
    onError: () => {
      if (!track) return;
      onError(
        track.source === "blob"
          ? "This saved track could not be played from this device."
          : "This track could not be loaded from your home PC.",
      );
    },
  };

  return {
    audioRef,
    audioHandlers,
    queue,
    track,
    playing,
    position,
    duration,
    shuffle,
    repeat,
    muted,
    playAlbum,
    toggle,
    step,
    seek,
    stop,
    setShuffle,
    setRepeat,
    setMuted,
  };
}

export type Player = ReturnType<typeof usePlayer>;
