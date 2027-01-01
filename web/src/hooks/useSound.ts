import { useCallback, useEffect, useRef, useState } from "react";
import type { RefObject } from "react";
import { createSoundEngine, soundSupported } from "../sound";
import { fadeGain, parseSettings, setValues, withOwn } from "../soundLogic";
import type { SoundSettings } from "../soundLogic";
import { PRESETS } from "../soundPresets";

const KEY = "songfetch-sound";

function read(): SoundSettings {
  try {
    return parseSettings(localStorage.getItem(KEY));
  } catch {
    return parseSettings(null);
  }
}

/** Equalizer, 8D and song fades. Saved on this device only: speakers and
 * headphones differ from device to device. */
export function useSound(audioRef: RefObject<HTMLAudioElement | null>, playing: boolean) {
  const [settings, setSettings] = useState(read);
  const [problem, setProblem] = useState("");
  const engine = useRef<ReturnType<typeof createSoundEngine> | null>(null);
  const preset = PRESETS.find((p) => p.key === settings.preset) ?? PRESETS[0];
  const sound = withOwn(preset, settings.own[preset.key]);

  const change = useCallback((next: (current: SoundSettings) => SoundSettings) => {
    setSettings((current) => next(current));
  }, []);

  useEffect(() => {
    try {
      localStorage.setItem(KEY, JSON.stringify(settings));
    } catch {
      // Private mode or full storage: the settings last until reload.
    }
  }, [settings]);

  const supported = soundSupported();
  const state = JSON.stringify({
    sound: settings.on ? sound : null,
    eight: settings.eight,
    turn: settings.turn,
  });
  useEffect(() => {
    const audio = audioRef.current;
    if (!audio || !supported) return;
    engine.current ??= createSoundEngine(audio);
    engine.current.update(JSON.parse(state)).then(
      () => setProblem(""),
      () => setProblem("The sound processing could not start in this browser."),
    );
  }, [audioRef, state, playing, supported]);

  useEffect(() => {
    const audio = audioRef.current;
    if (!audio || !settings.fade) return;
    const apply = () => {
      audio.volume = fadeGain(audio.currentTime, audio.duration, settings.fade);
    };
    const silence = () => {
      audio.volume = 0;
    };
    const timer = setInterval(apply, 50);
    audio.addEventListener("timeupdate", apply);
    audio.addEventListener("emptied", silence);
    return () => {
      clearInterval(timer);
      audio.removeEventListener("timeupdate", apply);
      audio.removeEventListener("emptied", silence);
      audio.volume = 1;
    };
  }, [audioRef, settings.fade]);

  return {
    settings,
    preset,
    sound,
    supported,
    problem,
    changed: Boolean(settings.own[preset.key]),
    update: (values: Partial<SoundSettings>) => change((s) => ({ ...s, ...values })),
    set: (values: Record<string, number>) => change((s) => setValues(s, preset, values)),
    reset: () =>
      change((s) => {
        const own = { ...s.own };
        delete own[preset.key];
        return { ...s, own };
      }),
  };
}

export type SoundControls = ReturnType<typeof useSound>;
