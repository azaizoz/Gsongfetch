import { useRef } from "react";
import type { SoundControls } from "../hooks/useSound";
import { BANDS, FADES, PARAM_GROUPS, pullBands } from "../soundLogic";
import type { Param } from "../soundLogic";
import { PRESETS } from "../soundPresets";
import { field, outline, solid } from "../styles";
import { Modal } from "./ui";

const GROUPS = [...new Set(PRESETS.map((p) => p.group).filter(Boolean))];

const signed = (value: number) => (value > 0 ? `+${value}` : `${value}`);

export function SoundSettings({ controls, close }: { controls: SoundControls; close: () => void }) {
  const { settings, sound } = controls;
  // The bands as they were when a drag started, so neighbours follow it.
  const grab = useRef<number[] | null>(null);
  const release = () => {
    grab.current = null;
  };

  const chip = (label: string, pressed: boolean, run: () => void) => (
    <button key={label} aria-pressed={pressed} className={pressed ? solid : outline} onClick={run}>
      {label}
    </button>
  );

  const slider = ({ key, label, min, max, step, unit }: Param) => (
    <label key={key} className="grid grid-cols-[7rem_1fr_4rem] items-center gap-2 text-sm">
      <span className="text-muted">{label}</span>
      <input
        type="range"
        className="h-6 min-w-0"
        min={min}
        max={max}
        step={step}
        value={sound[key]}
        onChange={(e) => controls.set({ [key]: +e.target.value })}
      />
      <span className="text-right tabular-nums">
        {min < 0 ? signed(sound[key]) : sound[key]} {unit}
      </span>
    </label>
  );

  return (
    <Modal title="Sound" close={close}>
      <div className="space-y-4">
        {!controls.supported && (
          <p className="rounded-xl border border-line px-3 py-2 text-sm text-muted">
            The equalizer and 8D need a secure (HTTPS) connection in this browser. Song fades still work.
          </p>
        )}
        {controls.problem && <p role="alert" className="text-sm text-amber-300">{controls.problem}</p>}

        {controls.supported && (
          <>
            <div className="flex flex-wrap gap-2">
              {chip(settings.on ? "Equalizer on" : "Equalizer off", settings.on, () =>
                controls.update({ on: !settings.on }))}
              {chip("Auto", settings.auto, () =>
                // Switched off, the preset now playing stays.
                controls.update({ auto: !settings.auto, preset: controls.preset.key, on: true }))}
              {chip("8D", settings.eight, () => controls.update({ eight: !settings.eight }))}
              {controls.changed && (
                <button className={outline} onClick={controls.reset}>
                  Back to the preset
                </button>
              )}
            </div>
            {settings.eight && (
              <label className="flex items-center gap-2 text-sm">
                <span className="text-muted">8D, for headphones</span>
                <input
                  type="range"
                  className="h-6 min-w-0 flex-1"
                  min="4"
                  max="20"
                  step="1"
                  value={settings.turn}
                  onChange={(e) => controls.update({ turn: +e.target.value })}
                />
                <span className="tabular-nums">{settings.turn} s a turn</span>
              </label>
            )}
            <label className="block text-sm">
              <span className="mb-1 block font-bold">Preset</span>
              <select
                className={field}
                value={controls.preset.key}
                onChange={(e) => controls.update({ preset: e.target.value, auto: false, on: true })}
              >
                <option value={PRESETS[0].key}>{PRESETS[0].name}</option>
                {GROUPS.map((group) => (
                  <optgroup key={group} label={group}>
                    {PRESETS.filter((p) => p.group === group).map((p) => (
                      <option key={p.key} value={p.key}>
                        {p.name}
                      </option>
                    ))}
                  </optgroup>
                ))}
              </select>
            </label>

            {settings.auto && settings.on && controls.genre !== null && (
              <p className="text-sm text-muted">
                {controls.genre ? `Genre: ${controls.genre}` : "No genre found for this song."}
              </p>
            )}

            <div className={`space-y-4 ${settings.on ? "" : "opacity-50"}`}>
              <div className="grid grid-cols-10 text-center text-xs tabular-nums">
                {BANDS.map((frequency, i) => {
                  const label = frequency >= 1000 ? `${Math.floor(frequency / 1000)}k` : `${frequency}`;
                  return (
                    <label key={frequency} className="flex flex-col items-center gap-1">
                      <span>{signed(sound.eq[i])}</span>
                      <input
                        type="range"
                        aria-label={`${label} Hz`}
                        className="h-36 w-6 touch-none [direction:rtl] [writing-mode:vertical-lr]"
                        min="-12"
                        max="12"
                        step="0.5"
                        value={sound.eq[i]}
                        onChange={(e) => {
                          grab.current ??= [...sound.eq];
                          controls.set(pullBands(grab.current, i, +e.target.value));
                        }}
                        onPointerUp={release}
                        onPointerCancel={release}
                        onKeyUp={release}
                        onBlur={release}
                      />
                      <span className="text-muted">{label}</span>
                    </label>
                  );
                })}
              </div>
              {PARAM_GROUPS.map((group) => (
                <fieldset key={group.title} className="space-y-1">
                  <legend className="mb-1 font-display text-base font-extrabold text-ink">{group.title}</legend>
                  {group.params.map(slider)}
                </fieldset>
              ))}
            </div>
          </>
        )}

        <div>
          <span className="mb-1 block text-sm font-bold">Fade between songs</span>
          <div className="flex flex-wrap gap-2">
            {FADES.map((seconds) =>
              chip(seconds ? `${seconds} s` : "None", settings.fade === seconds, () =>
                controls.update({ fade: seconds })))}
          </div>
          <p className="mt-1 text-sm text-muted">
            How long a song takes to fade out and the next one to fade in.
          </p>
        </div>
        <p className="text-sm text-muted">Sound settings are saved on this device.</p>
      </div>
    </Modal>
  );
}
