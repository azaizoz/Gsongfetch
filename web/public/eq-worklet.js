/* The per-sample half of the sound processing (port of Radio Stills' fx.py).
 * "sound-pre": low cut and 10 bands -> bass attack/sustain and treble attack
 * -> sub harmonics, warmth, air -> stereo width (bass kept in the middle).
 * The reverb is a ConvolverNode between the two (see src/sound.ts).
 * "sound-post": compressor -> loudness matched -> 8D -> limiter.
 * Filter numbers come from src/soundLogic.ts. Precached by sw.js: bump its
 * CACHE_VERSION when this file changes.
 */
const F = 64; // samples per step of the envelope followers
const FADE = 0.25; // seconds to pass from one setting to the next

function butter(kind, f) {
  const w = (2 * Math.PI * f) / sampleRate;
  const c = Math.cos(w);
  const al = Math.sin(w) / Math.SQRT2;
  const s = kind === "lowpass" ? 1 : -1;
  const a0 = 1 + al;
  const b0 = (1 - s * c) / 2 / a0;
  return [b0, 2 * s * b0, b0, (-2 * c) / a0, (1 - al) / a0];
}

/** Butterworth band-pass of order 2 (two sections), by the bilinear transform. */
function bandpass(low, high) {
  const k = 2 * sampleRate;
  const [w1, w2] = [low, high].map((f) => k * Math.tan((Math.PI * f) / sampleRate));
  const half = ((w2 - w1) / 2) * Math.SQRT1_2;
  // The two poles: -half + j half, plus and minus sqrt of (that squared - w1 w2).
  const re = -w1 * w2;
  const im = -2 * half * half;
  const size = Math.hypot(re, im);
  const root = [Math.sqrt((size + re) / 2), -Math.sqrt((size - re) / 2)];
  const sections = [1, -1].map((sign) => {
    const x = -half + sign * root[0];
    const y = half + sign * root[1];
    const below = (k - x) ** 2 + y ** 2;
    const zr = (k * k - x * x - y * y) / below;
    const zi = (2 * k * y) / below;
    return [1, 0, -1, -2 * zr, zr * zr + zi * zi];
  });
  // Gain 1 in the middle of the band.
  const w = 2 * Math.atan(Math.sqrt(w1 * w2) / k);
  let gain = 1;
  for (const [, , , a1, a2] of sections) {
    gain *= (2 * Math.abs(Math.sin(w)))
      / Math.hypot(1 + a1 * Math.cos(w) + a2 * Math.cos(2 * w), a1 * Math.sin(w) + a2 * Math.sin(2 * w));
  }
  const each = 1 / Math.sqrt(gain);
  return sections.map(([b0, b1, b2, a1, a2]) => [b0 * each, b1, b2 * each, a1, a2]);
}

/** A cascade of second-order sections over one channel. */
class Filter {
  constructor(sos) {
    this.sos = sos;
    this.z = sos.map(() => [0, 0]);
  }

  run(x) {
    const y = Float64Array.from(x);
    this.sos.forEach(([b0, b1, b2, a1, a2], i) => {
      let [z1, z2] = this.z[i];
      for (let n = 0; n < y.length; n += 1) {
        const v = y[n];
        const out = b0 * v + z1;
        z1 = b1 * v - a1 * out + z2;
        z2 = b2 * v - a2 * out;
        y[n] = out;
      }
      this.z[i] = [z1, z2];
    });
    return y;
  }
}

const pair = (sos) => [new Filter(sos), new Filter(sos)];
const both = (filters, x) => [filters[0].run(x[0]), filters[1].run(x[1])];

/** Loudest sample of either channel in every run of F. */
function peaks(x) {
  const out = new Array(Math.ceil(x[0].length / F)).fill(0);
  for (let n = 0; n < x[0].length; n += 1) {
    const i = (n / F) | 0;
    out[i] = Math.max(out[i], Math.abs(x[0][n]), Math.abs(x[1][n]));
  }
  return out;
}

/** Gain given every F samples -> applied per sample, joined to the block before. */
function ramp(x, last, steps) {
  for (let n = 0; n < x[0].length; n += 1) {
    const at = (n + 1) / F;
    const i = Math.min(steps.length - 1, Math.max(0, Math.ceil(at) - 1));
    const from = i ? steps[i - 1] : last;
    const gain = from + (steps[i] - from) * Math.min(1, at - i);
    x[0][n] *= gain;
    x[1][n] *= gain;
  }
}

/** Turns the start of each hit up or down (attack), and what rings after it. */
class Transient {
  constructor(attack, sustain) {
    this.att = attack;
    this.sus = sustain;
    this.fast = 0;
    this.slow = 0;
    this.g = 1;
  }

  run(x) {
    if (!this.att && !this.sus) return x;
    const gains = peaks(x).map((p) => {
      this.fast += (p - this.fast) * (p > this.fast ? 0.75 : 0.06);
      this.slow += (p - this.slow) * (p > this.slow ? 0.06 : 0.012);
      const d = (this.fast - this.slow) / (Math.max(this.fast, this.slow) + 1e-6);
      const db = this.slow > 1e-4
        ? (d > 0 ? this.att * Math.min(1, d * 1.6) : this.sus * Math.min(1, -d * 1.6))
        : 0;
      return 10 ** (db / 20);
    });
    ramp(x, this.g, gains);
    this.g = gains[gains.length - 1];
    return x;
  }
}

class Pre {
  constructor(p) {
    this.p = p;
    this.eq = pair(p.sos);
    this.lows = pair([butter("lowpass", 160)]);
    this.highs = pair([butter("highpass", 2500)]);
    this.punch = new Transient(p.punch, p.sustain);
    this.snap = new Transient(p.snap, 0);
    this.sublow = pair([butter("lowpass", 100)]);
    this.subband = pair(bandpass(75, 260));
    this.airin = pair([butter("highpass", 6000)]);
    this.side = new Filter([butter("highpass", 130)]);
  }

  run(x) {
    const { sub, warm, air, width } = this.p;
    const size = x[0].length;
    const y = both(this.eq, x);
    const low = both(this.lows, y);
    const rest = y.map((channel, c) => channel.map((v, n) => v - low[c][n]));
    const high = both(this.highs, rest);
    const mid = rest.map((channel, c) => channel.map((v, n) => v - high[c][n]));
    const punched = this.punch.run(low);
    const snapped = this.snap.run(high);
    const out = punched.map((channel, c) => channel.map((v, n) => v + mid[c][n] + snapped[c][n]));
    if (sub) {
      // Octaves over the deepest bass, so small speakers have it too.
      const under = both(this.sublow, out).map((channel) => channel.map(Math.abs));
      both(this.subband, under).forEach((channel, c) => {
        for (let n = 0; n < size; n += 1) out[c][n] += 1.2 * sub * channel[n];
      });
    }
    if (warm) {
      for (const channel of out) {
        for (let n = 0; n < size; n += 1) channel[n] += warm * (Math.tanh(1.8 * channel[n]) / 1.8 - channel[n]);
      }
    }
    if (air) {
      both(this.airin, out).forEach((channel, c) => {
        for (let n = 0; n < size; n += 1) out[c][n] += (air * Math.tanh(8 * channel[n])) / 8;
      });
    }
    const side = this.side.run(out[0].map((v, n) => (v - out[1][n]) / 2));
    for (let n = 0; n < size; n += 1) {
      const centre = (out[0][n] + out[1][n]) / 2;
      out[0][n] = centre + side[n] * width;
      out[1][n] = centre - side[n] * width;
    }
    return out;
  }
}

class Post {
  constructor(p) {
    this.p = p;
    this.level = -90;
    this.g = 1;
  }

  run(x) {
    const { ratio, thresh, makeup } = this.p;
    const out = [Float64Array.from(x[0]), Float64Array.from(x[1])];
    if (ratio > 1) {
      const gains = [];
      for (let from = 0; from < out[0].length; from += F) {
        let sum = 0;
        for (let n = from; n < from + F; n += 1) sum += (out[0][n] ** 2 + out[1][n] ** 2) / 2;
        const d = 20 * Math.log10(Math.sqrt(sum / F) + 1e-9);
        this.level += (d - this.level) * (d > this.level ? 0.09 : 0.007);
        gains.push(10 ** ((-Math.max(0, this.level - thresh) * (1 - 1 / ratio)) / 20));
      }
      ramp(out, this.g, gains);
      this.g = gains[gains.length - 1];
    }
    for (const channel of out) for (let n = 0; n < channel.length; n += 1) channel[n] *= makeup;
    return out;
  }
}

/** 8D: the sound goes round the head, for headphones. Each ear gets the
 * difference a real place would give it: loudness, up to 0.65 ms of delay,
 * and the head dulling the far ear and what is behind. */
class Orbit {
  constructor() {
    this.amount = 0;
    this.angle = 0;
    this.low = new Filter([butter("lowpass", 140)]);
    this.dull = new Filter([butter("lowpass", 2800)]);
    this.ear = 0.00065 * sampleRate;
    this.keep = 128;
    this.past = [new Float64Array(this.keep), new Float64Array(this.keep)];
  }

  run(x, on, turn) {
    const size = x[0].length;
    const a0 = this.amount;
    const step = size / sampleRate / 0.6;
    const a1 = on ? Math.min(1, a0 + step) : Math.max(0, a0 - step);
    this.amount = a1;
    if (!a0 && !a1) {
      this.angle = 0; // starts from the front next time
      return x;
    }
    const mid = x[0].map((v, n) => (v + x[1][n]) / 2);
    const side = x[0].map((v, n) => (v - x[1][n]) / 2);
    const bass = this.low.run(mid);
    const voice = mid.map((v, n) => v - bass[n]);
    const now = [voice, this.dull.run(voice)];
    const line = now.map((part, i) => {
      const joined = new Float64Array(this.keep + size);
      joined.set(this.past[i]);
      joined.set(part, this.keep);
      this.past[i] = joined.slice(size);
      return joined;
    });
    const out = [new Float64Array(size), new Float64Array(size)];
    for (let n = 0; n < size; n += 1) {
      const angle = this.angle + (2 * Math.PI * (n + 1)) / sampleRate / Math.max(1, turn);
      const lat = Math.sin(angle);
      const back = Math.max(0, -Math.cos(angle));
      const k = a0 + ((a1 - a0) * n) / (size - 1);
      [-1, 1].forEach((e, c) => {
        const far = Math.max(0, -e * lat);
        const when = n + this.keep - far * this.ear;
        const i = Math.floor(when);
        const part = when - i;
        const read = (b) => b[i] + ((b[i + 1] ?? b[i]) - b[i]) * part;
        const clear = read(line[0]);
        const soft = read(line[1]);
        const shade = Math.min(1, 0.9 * far + 0.65 * back);
        const ear = (clear + (soft - clear) * shade) * Math.sqrt(1 + 0.8 * e * lat) * (1 - 0.2 * back)
          + bass[n] - e * 0.35 * side[n];
        out[c][n] = x[c][n] * (1 - k) + ear * k;
      });
    }
    this.angle = (this.angle + (2 * Math.PI * size) / sampleRate / Math.max(1, turn)) % (2 * Math.PI);
    return out;
  }
}

/** Nothing over CEIL: the gain comes down one step before the peak. */
class Limiter {
  constructor() {
    this.held = [new Float64Array(F), new Float64Array(F)];
    this.g = 1;
  }

  run(x) {
    const size = x[0].length;
    const y = x.map((channel, c) => {
      const joined = new Float64Array(F + size);
      joined.set(this.held[c]);
      joined.set(channel, F);
      return joined;
    });
    const need = peaks(y).map((p) => Math.min(1, 0.97 / (p + 1e-9)));
    let g = this.g;
    const gains = need.slice(0, -1).map((a, i) => {
      g = Math.min(a, need[i + 1], g + (1 - g) * 0.03);
      return g;
    });
    this.held = y.map((joined) => joined.slice(size));
    const out = y.map((joined) => joined.slice(0, size));
    ramp(out, this.g, gains);
    this.g = g;
    for (const channel of out) {
      for (let n = 0; n < size; n += 1) channel[n] = Math.max(-0.97, Math.min(0.97, channel[n]));
    }
    return out;
  }
}

/** Holds the current chain (null = untouched sound) and fades to a new one
 * so a change never clicks. */
class Rack extends AudioWorkletProcessor {
  constructor(Chain) {
    super();
    this.chain = null;
    this.coming = null;
    this.next = undefined; // latest wanted while a fade is running
    this.done = -1;
    this.port.onmessage = ({ data }) => {
      if (data.chain !== undefined) this.next = data.chain && new Chain(data.chain);
      this.message(data);
    };
  }

  message() {}

  blend(x) {
    if (this.next !== undefined && this.done < 0) {
      this.coming = this.next;
      this.next = undefined;
      this.done = 0;
    }
    const y = this.chain ? this.chain.run(x) : x;
    if (this.done < 0) return y;
    const z = this.coming ? this.coming.run(x) : x;
    const length = FADE * sampleRate;
    const out = y.map((channel, c) => channel.map((v, n) => {
      const t = Math.min(1, (this.done + n + 1) / length);
      return v * (1 - t) + z[c][n] * t;
    }));
    this.done += x[0].length;
    if (this.done >= length) {
      this.chain = this.coming;
      this.coming = null;
      this.done = -1;
    }
    return out;
  }

  finish(x) {
    return x;
  }

  process(inputs, outputs) {
    const output = outputs[0];
    const input = inputs[0];
    const left = input[0] ?? new Float32Array(output[0].length);
    const y = this.finish(this.blend([left, input[1] ?? left]));
    output[0].set(y[0]);
    output[1]?.set(y[1]);
    return true;
  }
}

registerProcessor("sound-pre", class extends Rack {
  constructor() {
    super(Pre);
  }
});

registerProcessor("sound-post", class extends Rack {
  constructor() {
    super(Post);
    this.orbit = new Orbit();
    this.limiter = new Limiter();
    this.eight = false;
    this.turn = 9;
  }

  message(data) {
    if (data.eight !== undefined) this.eight = data.eight;
    if (data.turn !== undefined) this.turn = data.turn;
  }

  finish(x) {
    return this.limiter.run(this.orbit.run(x, this.eight, this.turn));
  }
});
