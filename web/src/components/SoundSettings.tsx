import type { SoundControls } from "../hooks/useSound";
import { FADES, PARAM_GROUPS } from "../soundLogic";
import type { Param } from "../soundLogic";
import { PRESETS } from "../soundPresets";
import { field, iconButton } from "../styles";
import { EqCurve } from "./EqCurve";
import { Icon } from "./Icon";
import { Modal } from "./ui";

const GROUPS = [...new Set(PRESETS.map((p) => p.group).filter(Boolean))];

const signed = (value: number) => (value > 0 ? `+${value}` : `${value}`);

export function SoundSettings({ controls, close }: { controls: SoundControls; close: () => void }) {
  const { settings, sound } = controls;

  const chip = (label: string, pressed: boolean, run: () => void) => (
    <button
      key={label}
      aria-pressed={pressed}
      className={`min-h-9 rounded-full px-4 text-sm font-semibold transition ${
        pressed ? "bg-lime text-[#0a0a0d]" : "bg-white/10 text-ink hover:bg-white/20"
      }`}
      onClick={run}
    >
      {label}
    </button>
  );

  // Filled from zero for a control that goes both ways, else from the left.
  const slider = ({ key, label, min, max, step, unit }: Param) => {
    const place = (value: number) => ((value - min) / (max - min)) * 100;
    const zero = place(min < 0 ? 0 : min);
    const at = place(sound[key]);
    return (
      <label key={key} className="grid h-8 grid-cols-[7rem_1fr_3.75rem] items-center gap-2 text-[13px]">
        <span className="text-white/75">{label}</span>
        <input
          type="range"
          className="sound-range min-w-0"
          style={{ "--from": `${Math.min(zero, at)}%`, "--to": `${Math.max(zero, at)}%` } as React.CSSProperties}
          min={min}
          max={max}
          step={step}
          value={sound[key]}
          onChange={(e) => controls.set({ [key]: +e.target.value })}
        />
        <span className="text-right text-xs tabular-nums">
          {min < 0 ? signed(sound[key]) : sound[key]} {unit}
        </span>
      </label>
    );
  };

  const turnTo = (by: number) => {
    const here = PRESETS.indexOf(controls.preset);
    const next = PRESETS[(here + by + PRESETS.length) % PRESETS.length].key;
    controls.update({ preset: next, auto: false, on: true });
  };

  return (
    <Modal title="Equalizer" close={close} wide>
      <div className="space-y-4">
        {!controls.supported && (
          <p className="rounded-xl border border-line px-3 py-2 text-sm text-muted">
            The equalizer and 8D need a secure (HTTPS) connection in this browser. Song fades still work.
          </p>
        )}
        {controls.problem && <p role="alert" className="text-sm text-amber-300">{controls.problem}</p>}

        {controls.supported && (
          <>
            <div className="flex items-center gap-1">
              <button className={iconButton} aria-label="Previous preset" onClick={() => turnTo(-1)}>
                <Icon name="prev" />
              </button>
              <select
                aria-label="Preset"
                className={`${field} min-w-0 flex-1 font-display font-bold`}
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
              <button className={iconButton} aria-label="Next preset" onClick={() => turnTo(1)}>
                <Icon name="next" />
              </button>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {chip("On", settings.on, () => controls.update({ on: true }))}
              {chip("Off", !settings.on, () => controls.update({ on: false }))}
              <span className="w-2" />
              {chip("Auto", settings.auto, () =>
                // Switched off, the preset now playing stays.
                controls.update({ auto: !settings.auto, preset: controls.preset.key, on: true }))}
              {chip("8D", settings.eight, () => controls.update({ eight: !settings.eight }))}
              {settings.eight && (
                <label className="flex min-w-48 flex-1 items-center gap-3 text-xs text-white/70">
                  {/* Further right goes round faster: 20 s a turn down to 4 s. */}
                  <input
                    type="range"
                    aria-label="8D speed"
                    aria-valuetext={`${settings.turn} seconds a turn`}
                    className="sound-range min-w-0 flex-1"
                    style={{ "--from": "0%", "--to": `${((20 - settings.turn) / 16) * 100}%` } as React.CSSProperties}
                    min="4"
                    max="20"
                    step="1"
                    value={24 - settings.turn}
                    onChange={(e) => controls.update({ turn: 24 - +e.target.value })}
                  />
                  <span className="whitespace-nowrap tabular-nums">{settings.turn} s a turn</span>
                </label>
              )}
              {controls.changed && <span className="ml-auto">{chip("Back to the preset", false, controls.reset)}</span>}
            </div>

            {settings.auto && settings.on && controls.genre !== null && (
              <p className="text-[13px] text-white/55">
                {controls.genre ? `Genre: ${controls.genre}` : "No genre found for this song."}
              </p>
            )}

            <EqCurve bands={sound.eq} on={settings.on} set={controls.set} />

            <div className="grid gap-x-9 gap-y-4 md:grid-cols-2">
              {PARAM_GROUPS.map((group) => (
                <fieldset key={group.title} className={settings.on ? "" : "sound-off"}>
                  <legend className="mb-2 font-display text-lg font-extrabold text-lime">{group.title}</legend>
                  {group.params.map(slider)}
                </fieldset>
              ))}
            </div>
          </>
        )}

        <div>
          <span className="mb-2 block font-display text-lg font-extrabold text-lime">Fade between songs</span>
          <div className="flex flex-wrap gap-2">
            {FADES.map((seconds) =>
              chip(seconds ? `${seconds} s` : "None", settings.fade === seconds, () =>
                controls.update({ fade: seconds })))}
          </div>
          <p className="mt-2 text-[13px] text-white/55">
            How long a song takes to fade out and the next one to fade in. Sound settings are saved on this device.
          </p>
        </div>
      </div>
    </Modal>
  );
}
