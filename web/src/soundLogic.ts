/** Pure sound-settings logic and filter maths, ported from Radio Stills
 * (still/fx.py, still/presets.py); unit-tested. */

export const BANDS = [31, 62, 125, 250, 500, 1000, 2000, 4000, 8000, 16000];

export type ParamKey =
  | "room" | "wet" | "decay" | "pre" | "damp" | "punch" | "sustain"
  | "snap" | "sub" | "warm" | "air" | "width" | "comp" | "cut";

export type Sound = Record<ParamKey, number> & { eq: number[] };

export type Param = {
  key: ParamKey;
  label: string;
  min: number;
  max: number;
  step: number;
  unit: string;
};

const param = (key: ParamKey, label: string, min: number, max: number, step: number, unit: string): Param =>
  ({ key, label, min, max, step, unit });

export const PARAM_GROUPS: { title: string; params: Param[] }[] = [
  {
    title: "Room",
    params: [
      param("room", "Room size", 0, 100, 1, "%"),
      param("wet", "Reverb", 0, 40, 1, "%"),
      param("decay", "Decay", 0.2, 3, 0.1, "s"),
      param("pre", "Pre-delay", 0, 80, 1, "ms"),
      param("damp", "Damping", 0, 100, 1, "%"),
      param("width", "Stereo width", 50, 160, 1, "%"),
      param("air", "Air", 0, 100, 1, "%"),
    ],
  },
  {
    title: "Attack and colour",
    params: [
      param("punch", "Bass attack", -6, 9, 0.5, "dB"),
      param("sustain", "Bass sustain", -6, 6, 0.5, "dB"),
      param("snap", "Treble attack", -6, 6, 0.5, "dB"),
      param("sub", "Sub harmonics", 0, 100, 1, "%"),
      param("warm", "Warmth", 0, 100, 1, "%"),
      param("comp", "Compression", 0, 100, 1, "%"),
      param("cut", "Low cut", 20, 80, 1, "Hz"),
    ],
  },
];

const PARAMS = PARAM_GROUPS.flatMap((group) => group.params);

export const FADES = [0, 2, 4, 6, 10]; // seconds

export type SoundSettings = {
  on: boolean;
  eight: boolean;
  /** Take the preset from the song's genre, `preset` when none fits. */
  auto: boolean;
  turn: number; // seconds for one 8D round
  fade: number;
  preset: string;
  /** Changes by hand, per preset: a param name, or "eq0".."eq9" in dB. */
  own: Record<string, Record<string, number>>;
};

export const DEFAULT_SETTINGS: SoundSettings = {
  on: false,
  eight: false,
  auto: true,
  turn: 9,
  fade: 0,
  preset: "flat",
  own: {},
};

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Range of "eq3" or a param name; null for anything else. */
function range(key: string): { min: number; max: number } | null {
  if (/^eq[0-9]$/.test(key)) return { min: -12, max: 12 };
  return PARAMS.find((p) => p.key === key) ?? null;
}

/** Saved settings read back; anything missing or broken takes the default. */
export function parseSettings(raw: string | null): SoundSettings {
  let data: unknown;
  try {
    data = JSON.parse(raw ?? "{}");
  } catch {
    data = {};
  }
  if (!isRecord(data)) return DEFAULT_SETTINGS;
  const own: SoundSettings["own"] = {};
  for (const [preset, values] of Object.entries(isRecord(data.own) ? data.own : {})) {
    if (!isRecord(values)) continue;
    for (const [key, value] of Object.entries(values)) {
      const limits = range(key);
      if (limits && typeof value === "number" && Number.isFinite(value)) {
        (own[preset] ??= {})[key] = clamp(value, limits.min, limits.max);
      }
    }
  }
  return {
    on: data.on === true,
    eight: data.eight === true,
    auto: data.auto !== false,
    turn: typeof data.turn === "number" ? clamp(data.turn, 4, 20) : DEFAULT_SETTINGS.turn,
    fade: FADES.includes(data.fade as number) ? (data.fade as number) : 0,
    preset: typeof data.preset === "string" ? data.preset : DEFAULT_SETTINGS.preset,
    own,
  };
}

/** The preset with what was changed by hand. */
export function withOwn(preset: Sound, own: Record<string, number> = {}): Sound {
  const sound = { ...preset, eq: [...preset.eq] };
  for (const [key, value] of Object.entries(own)) {
    if (key.startsWith("eq")) sound.eq[Number(key.slice(2))] = value;
    else sound[key as ParamKey] = value;
  }
  return sound;
}

/** Changes by hand to the current preset; a value back at the preset's own
 * is forgotten. Moving a control also switches the equalizer on. */
export function setValues(
  settings: SoundSettings,
  preset: Sound & { key: string },
  values: Record<string, number>,
): SoundSettings {
  const mine = { ...settings.own[preset.key] };
  for (const [key, value] of Object.entries(values)) {
    const was = key.startsWith("eq") ? preset.eq[Number(key.slice(2))] : preset[key as ParamKey];
    if (value === was) delete mine[key];
    else mine[key] = value;
  }
  const own = { ...settings.own, [preset.key]: mine };
  if (!Object.keys(mine).length) delete own[preset.key];
  return { ...settings, on: true, own };
}

const PULL = [1, 0.55, 0.22, 0.07];

/** Band `index` to `value` dB; its neighbours are drawn after it, less the
 * further away they are. `from` = the bands when the drag started. */
export function pullBands(from: number[], index: number, value: number): Record<string, number> {
  const move = value - from[index];
  return Object.fromEntries(
    from.map((was, j) => [
      `eq${j}`,
      Math.round(clamp(was + move * (PULL[Math.abs(index - j)] ?? 0), -12, 12) * 2) / 2,
    ]),
  );
}

/** Gain of a song at `time` for a fade of `fade` seconds at both ends. */
export function fadeGain(time: number, duration: number, fade: number): number {
  if (!fade || !Number.isFinite(duration) || duration <= 0) return 1;
  const length = Math.min(fade, duration / 3);
  const edge = (t: number) => Math.sin((Math.PI / 2) * clamp(t / length, 0, 1));
  return edge(time) * edge(duration - time);
}

/** One second-order section [b0, b1, b2, a1, a2] (the audio cookbook). */
export function biquad(
  kind: "peak" | "low" | "high" | "lowpass" | "highpass",
  frequency: number,
  db: number,
  rate: number,
  q = 1.1,
): number[] {
  const A = 10 ** (db / 40);
  const w = (2 * Math.PI * Math.min(frequency, rate * 0.49)) / rate;
  const c = Math.cos(w);
  let b: number[];
  let a: number[];
  if (kind === "peak") {
    const al = Math.sin(w) / (2 * q);
    b = [1 + al * A, -2 * c, 1 - al * A];
    a = [1 + al / A, -2 * c, 1 - al / A];
  } else if (kind === "low" || kind === "high") {
    const s = kind === "low" ? 1 : -1;
    const r = (2 * Math.sqrt(A) * Math.sin(w)) / (2 * 0.707);
    b = [
      A * (A + 1 - s * (A - 1) * c + r),
      s * 2 * A * (A - 1 - s * (A + 1) * c),
      A * (A + 1 - s * (A - 1) * c - r),
    ];
    a = [A + 1 + s * (A - 1) * c + r, -s * 2 * (A - 1 + s * (A + 1) * c), A + 1 + s * (A - 1) * c - r];
  } else {
    // Butterworth, order 2.
    const al = Math.sin(w) / Math.SQRT2;
    const s = kind === "lowpass" ? 1 : -1;
    b = [(1 - s * c) / 2, s * (1 - s * c), (1 - s * c) / 2];
    a = [1 + al, -2 * c, 1 - al];
  }
  return [b[0] / a[0], b[1] / a[0], b[2] / a[0], a[1] / a[0], a[2] / a[0]];
}

const TARGET = -15; // loudness (dB) the compressor is set around

export type ChainParams = {
  sos: number[][];
  punch: number;
  sustain: number;
  snap: number;
  sub: number;
  warm: number;
  air: number;
  width: number;
  ratio: number;
  thresh: number;
  makeup: number;
};

/** What the audio worklet needs for one sound. */
export function chainParams(sound: Sound, rate: number): ChainParams {
  const sos = [biquad("highpass", sound.cut, 0, rate)];
  sound.eq.forEach((db, i) => {
    sos.push(biquad(i === 0 ? "low" : i === 9 ? "high" : "peak", BANDS[i], db, rate));
  });
  // Loudness kept as it was: what the equalizer adds over pink noise is
  // taken back, and part of what the compressor takes is given back.
  let power = 0;
  const points = 120;
  for (let n = 0; n < points; n += 1) {
    const w = (2 * Math.PI * 60 * 200 ** (n / (points - 1))) / rate;
    let gain = 1;
    for (const [b0, b1, b2, a1, a2] of sos) {
      const size = (x0: number, x1: number, x2: number) =>
        Math.hypot(x0 + x1 * Math.cos(w) + x2 * Math.cos(2 * w), x1 * Math.sin(w) + x2 * Math.sin(2 * w));
      gain *= size(b0, b1, b2) / size(1, a1, a2);
    }
    power += gain ** 2 / points;
  }
  const comp = sound.comp / 100;
  const wet = sound.wet / 100;
  return {
    sos,
    punch: sound.punch,
    sustain: sound.sustain,
    snap: sound.snap,
    sub: sound.sub / 100,
    warm: sound.warm / 100,
    air: sound.air / 100,
    width: sound.width / 100,
    ratio: 1 + 3 * comp,
    thresh: TARGET + 5 - 9 * comp,
    makeup: 10 ** ((comp * 2) / 20) / Math.sqrt(power * (1 + wet ** 2)),
  };
}

function filter(x: Float32Array, [b0, b1, b2, a1, a2]: number[]) {
  let z1 = 0;
  let z2 = 0;
  for (let n = 0; n < x.length; n += 1) {
    const v = x[n];
    const y = b0 * v + z1;
    z1 = b1 * v - a1 * y + z2;
    z2 = b2 * v - a2 * y;
    x[n] = y;
  }
}

/** A made room as its answer to one click: first walls, then a tail whose
 * highs die sooner. The same seed gives the same room every time. */
export function roomImpulse(sound: Sound, rate: number): [Float32Array, Float32Array] {
  let seed = 7;
  const random = () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const size = sound.room / 100;
  const length = Math.floor(Math.min(3, sound.decay) * rate);
  const delay = Math.floor((sound.pre / 1000) * rate);
  const channels: [Float32Array, Float32Array] = [
    new Float32Array(delay + length),
    new Float32Array(delay + length),
  ];
  for (const ir of channels) {
    const tail = ir.subarray(delay);
    const noise = new Float32Array(length);
    for (let n = 0; n < length; n += 1) {
      noise[n] = Math.sqrt(-2 * Math.log(1 - random())) * Math.cos(2 * Math.PI * random());
    }
    const low = noise.slice();
    filter(low, biquad("lowpass", 2500, 0, rate));
    const shortDecay = sound.decay * (1 - 0.85 * (sound.damp / 100));
    for (let n = 0; n < length; n += 1) {
      const t = n / rate;
      const swell = Math.min(1, t / (0.004 + 0.05 * size));
      tail[n] = swell * (low[n] * Math.exp((-6.9 * t) / sound.decay)
        + (noise[n] - low[n]) * Math.exp((-6.9 * t) / shortDecay));
    }
  }
  const normalise = () => {
    const energy = channels.reduce((sum, ir) => sum + ir.reduce((s, v) => s + v * v, 0), 0) / 2;
    const gain = 1 / Math.sqrt(energy || 1);
    for (const ir of channels) for (let n = 0; n < ir.length; n += 1) ir[n] *= gain;
  };
  normalise();
  const span = 0.006 + 0.07 * size; // the first walls
  for (const ir of channels) {
    for (let k = 0; k < 8; k += 1) {
      const at = Math.floor(((span * (k + 0.4 + 0.9 * random())) / 8) * rate);
      if (at < length) ir[delay + at] += (random() < 0.5 ? -1 : 1) * 0.45 * (1 - k / 10);
    }
  }
  normalise();
  for (const ir of channels) {
    // No boom and no fizz in the room.
    filter(ir, biquad("highpass", 220, 0, rate));
    filter(ir, biquad("lowpass", 9000, 0, rate));
  }
  return channels;
}
