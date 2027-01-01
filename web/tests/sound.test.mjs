// Sound settings, filter maths and the audio worklet. Run: npm test
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";
import {
  chainParams,
  fadeGain,
  parseSettings,
  pullBands,
  roomImpulse,
  setValues,
  withOwn,
} from "../src/soundLogic.ts";
import { presetForGenre } from "../src/genreLogic.ts";
import { PRESETS } from "../src/soundPresets.ts";

const RATE = 48000;
const flat = PRESETS[0];

function worklet(name) {
  const made = {};
  const context = vm.createContext({
    sampleRate: RATE,
    AudioWorkletProcessor: class {
      constructor() {
        this.port = {};
      }
    },
    registerProcessor: (key, cls) => {
      made[key] = cls;
    },
  });
  vm.runInContext(readFileSync(new URL("../public/eq-worklet.js", import.meta.url), "utf8"), context);
  return new made[name]();
}

/** One second of a loud two-tone through a processor; returns the output. */
function play(processor, seconds = 1) {
  const out = [[], []];
  for (let from = 0; from < RATE * seconds; from += 128) {
    const input = [0, 1].map((c) =>
      Float32Array.from({ length: 128 }, (_, n) => {
        const t = (from + n) / RATE;
        return 0.6 * Math.sin(2 * Math.PI * 55 * t) + 0.5 * Math.sin(2 * Math.PI * (c ? 3100 : 2000) * t);
      }),
    );
    const output = [new Float32Array(128), new Float32Array(128)];
    processor.process([input], [output]);
    output.forEach((channel, c) => out[c].push(...channel));
  }
  return out;
}

test("every preset has ten bands and plays finite sound under the ceiling", () => {
  assert.equal(new Set(PRESETS.map((p) => p.key)).size, PRESETS.length);
  for (const preset of PRESETS) {
    assert.equal(preset.eq.length, 10, preset.key);
    const chain = chainParams(preset, RATE);
    const pre = worklet("sound-pre");
    const post = worklet("sound-post");
    pre.port.onmessage({ data: { chain } });
    post.port.onmessage({ data: { chain, eight: true, turn: 4 } });
    const shaped = play(pre, 0.5);
    let at = 0;
    for (let from = 0; from < shaped[0].length; from += 128, at += 1) {
      const output = [new Float32Array(128), new Float32Array(128)];
      post.process([shaped.map((c) => Float32Array.from(c.slice(from, from + 128)))], [output]);
      for (const channel of output) {
        assert.ok(channel.every((v) => Number.isFinite(v) && Math.abs(v) <= 0.9701), preset.key);
      }
    }
  }
});

test("with nothing switched on the sound passes unchanged", () => {
  const out = play(worklet("sound-pre"), 0.1);
  assert.ok(Math.abs(out[0][100] - (0.6 * Math.sin((2 * Math.PI * 55 * 100) / RATE)
    + 0.5 * Math.sin((2 * Math.PI * 2000 * 100) / RATE))) < 1e-6);
});

test("the room is the same every time and has unit energy before filtering", () => {
  const sound = { ...flat, wet: 20 };
  const [left, right] = roomImpulse(sound, RATE);
  assert.equal(left.length, right.length);
  assert.deepEqual(roomImpulse(sound, RATE)[0], left);
  const energy = left.reduce((sum, v) => sum + v * v, 0);
  assert.ok(energy > 0.2 && energy < 1.5, String(energy));
});

test("changes by hand are kept per preset and forgotten at the preset value", () => {
  let settings = setValues(parseSettings(null), flat, { eq2: 3, warm: 10 });
  assert.equal(settings.on, true);
  assert.equal(withOwn(flat, settings.own.flat).eq[2], 3);
  assert.equal(flat.eq[2], 0);
  settings = setValues(settings, flat, { eq2: 0, warm: 0 });
  assert.deepEqual(settings.own, {});
});

test("broken saved settings fall back to the defaults", () => {
  assert.equal(parseSettings("{oops").on, false);
  assert.equal(parseSettings("null").preset, "flat");
  const read = parseSettings('{"fade":3,"turn":99,"own":{"flat":{"eq0":50,"bogus":1,"warm":"x"}}}');
  assert.equal(read.fade, 0);
  assert.equal(read.turn, 20);
  assert.deepEqual(read.own, { flat: { eq0: 12 } });
});

test("a dragged band draws its neighbours, and fades cover both ends", () => {
  const moved = pullBands(Array(10).fill(0), 0, 10);
  assert.deepEqual([moved.eq0, moved.eq1, moved.eq2, moved.eq4], [10, 5.5, 2, 0]);
  assert.equal(fadeGain(0, 100, 4), 0);
  assert.equal(fadeGain(50, 100, 4), 1);
  assert.ok(fadeGain(98, 100, 4) < 0.75);
  assert.equal(fadeGain(0, 100, 0), 1);
});

test("genres pick a preset, narrow ones before broad ones", () => {
  const picks = {
    Metal: "biker", "Black Metal": "frostnatt", "Nu-Metal": "basement", "Rap/Hip Hop": "nba",
    "Trap Metal": "dogboy", "Post-Punk": "metr", "Pop": "mog", "Synth-pop": "vice", "Raï": "wahrane",
    "Neo Soul": "soul", "R&B": "velvet", "Electro": "cyber", "Classical": "lift", "Trip Hop": "bus",
  };
  for (const [genre, key] of Object.entries(picks)) assert.equal(presetForGenre(genre), key, genre);
  assert.equal(presetForGenre(""), null);
  assert.equal(presetForGenre("Spoken word"), null);
});

test("similar presets sit together and carry no description", () => {
  const groups = PRESETS.map((p) => p.group);
  assert.equal(groups.filter((g, i) => g !== groups[i - 1]).length, new Set(groups).size);
  assert.ok(PRESETS.every((p) => !p.name.includes(":")));
});
