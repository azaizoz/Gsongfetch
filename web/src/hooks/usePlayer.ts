import { useCallback, useEffect, useRef, useState } from "react";
import type { Album, PlayerSettings, Track } from "../api";
import { cycleRepeat, endDecision, shuffleNext, shuffleRestart } from "../playerLogic";

export type QueueKind = "album" | "all-music" | "playlist" | "offline-playlist";

export type QueueContext = {
  kind?: QueueKind;
  playlistId?: string;
  playlistName?: string;
};

export type Queue = {
  album: Album;
  index: number;
  kind: QueueKind;
  playlistId?: string;
  playlistName?: string;
};

/** Resolves what auto-continue plays after a playlist ends: the next
 * playlist in the list with something playable, or null. Registered
 * by App, which knows the playlist order and offline saves. */
export type Continuation = (
  queue: Queue,
) => Promise<{ album: Album; index: number; context: QueueContext } | null>;

export function usePlayer(
  onError: (message: string) => void,
  settings: PlayerSettings,
  updateSettings: (change: Partial<PlayerSettings>) => void,
) {
  const audioRef = useRef<HTMLAudioElement>(null);
  const [queue, setQueue] = useState<Queue | null>(null);
  const [playing, setPlaying] = useState(false);
  const [position, setPosition] = useState(0);
  const [duration, setDuration] = useState(0);
  const [muted, setMuted] = useState(false);
  const wantPlay = useRef(false);
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const continuationRef = useRef<Continuation | null>(null);
  // Shuffle cycle: indices already played in this queue, so shuffle
  // does not repeat a song until every song has played. History lets
  // Previous walk back through the shuffle order.
  const playedRef = useRef<Set<number>>(new Set());
  const historyRef = useRef<number[]>([]);
  const queueRef = useRef<Queue | null>(null);
  queueRef.current = queue;

  const track: Track | null = queue ? (queue.album.tracks[queue.index] ?? null) : null;

  const setContinuation = useCallback((fn: Continuation | null) => {
    continuationRef.current = fn;
  }, []);

  const start = useCallback(
    (album: Album, index: number, context: QueueContext = {}, fresh = true) => {
      wantPlay.current = true;
      setPosition(0);
      setDuration(album.tracks[index]?.duration ?? 0);
      if (fresh) {
        playedRef.current = new Set([index]);
        historyRef.current = [];
      } else {
        playedRef.current.add(index);
      }
      setQueue({
        album,
        index,
        kind: context.kind ?? "album",
        playlistId: context.playlistId,
        playlistName: context.playlistName,
      });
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
    (album: Album, index = 0, context: QueueContext = {}) => {
      const current = queue?.album.tracks[queue.index];
      const next = album.tracks[index];
      // Same track from the same source toggles; switching stream <-> saved
      // blob (or a fresh blob URL) starts playback from the new source.
      if (
        queue?.album.id === album.id &&
        queue.index === index &&
        (queue.playlistId ?? null) === (context.playlistId ?? null) &&
        current?.streamUrl === next?.streamUrl
      ) {
        toggle();
        return;
      }
      start(album, index, context);
    },
    [queue, start, toggle],
  );

  /** Manual next/previous. Next wraps inside the queue; in shuffle it
   * picks an unplayed song (starting a new cycle when exhausted). */
  const step = useCallback(
    (direction: 1 | -1) => {
      if (!queue) return;
      const count = queue.album.tracks.length;
      if (!count) return;
      const context: QueueContext = {
        kind: queue.kind,
        playlistId: queue.playlistId,
        playlistName: queue.playlistName,
      };
      if (direction === -1 && historyRef.current.length) {
        const index = historyRef.current.pop() as number;
        start(queue.album, index, context, false);
        return;
      }
      let index: number;
      if (settingsRef.current.shuffle && count > 1 && direction === 1) {
        const next = shuffleNext(count, queue.index, playedRef.current);
        if (next === null) {
          // Cycle exhausted: start a new one, avoiding an immediate repeat.
          playedRef.current = new Set([queue.index]);
          index = shuffleNext(count, queue.index, playedRef.current) ?? queue.index;
        } else {
          index = next;
        }
      } else {
        index = (queue.index + direction + count) % count;
      }
      historyRef.current.push(queue.index);
      start(queue.album, index, context, false);
    },
    [queue, start],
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
    playedRef.current = new Set();
    historyRef.current = [];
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
      album: queue.playlistName ?? queue.album.title,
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

  const handleEnded = useCallback(() => {
    const current = queueRef.current;
    const audio = audioRef.current;
    if (!current || !audio) return;
    const currentSettings = settingsRef.current;
    const count = current.album.tracks.length;
    const isPlaylist =
      current.kind === "playlist" || current.kind === "offline-playlist";
    const decision = endDecision({
      repeat: currentSettings.repeat,
      shuffle: currentSettings.shuffle,
      count,
      index: current.index,
      playedCount: playedRef.current.size,
      isPlaylist,
      autoContinue: currentSettings.autoContinue,
      // The continuation resolver decides whether a next playlist
      // actually has something playable; ask it whenever allowed.
      hasNextPlaylist: Boolean(continuationRef.current),
    });
    const context: QueueContext = {
      kind: current.kind,
      playlistId: current.playlistId,
      playlistName: current.playlistName,
    };
    if (decision === "repeat-one") {
      audio.currentTime = 0;
      wantPlay.current = true;
      void audio.play().catch(() => undefined);
      return;
    }
    if (decision === "advance") {
      if (currentSettings.shuffle) {
        const next = shuffleNext(count, current.index, playedRef.current);
        if (next !== null) {
          historyRef.current.push(current.index);
          start(current.album, next, context, false);
          return;
        }
      } else {
        historyRef.current.push(current.index);
        start(current.album, current.index + 1, context, false);
        return;
      }
    }
    if (decision === "repeat-queue") {
      const index = currentSettings.shuffle
        ? shuffleRestart(count, current.index)
        : 0;
      start(current.album, index, context, true);
      return;
    }
    if (decision === "next-playlist" && continuationRef.current) {
      const fromQueue = current;
      void continuationRef.current(current)
        .then((next) => {
          // The user may have started something else meanwhile.
          if (queueRef.current !== fromQueue) return;
          if (next && next.album.tracks.length) {
            onError(`Continuing with "${next.context.playlistName ?? next.album.title}".`);
            start(next.album, next.index, next.context, true);
          } else {
            wantPlay.current = false;
            setPlaying(false);
          }
        })
        .catch(() => {
          wantPlay.current = false;
          setPlaying(false);
        });
      return;
    }
    // End of the queue: stop here, keep the last track on screen.
    wantPlay.current = false;
    setPlaying(false);
  }, [onError, start]);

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
    onEnded: handleEnded,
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
    shuffle: settings.shuffle,
    repeat: settings.repeat,
    autoContinue: settings.autoContinue,
    muted,
    playAlbum,
    toggle,
    step,
    seek,
    stop,
    setContinuation,
    setShuffle: (value: boolean) => updateSettings({ shuffle: value }),
    cycleRepeat: () => updateSettings({ repeat: cycleRepeat(settings.repeat) }),
    setAutoContinue: (value: boolean) =>
      updateSettings({ autoContinue: value }),
    setMuted,
  };
}

export type Player = ReturnType<typeof usePlayer>;
