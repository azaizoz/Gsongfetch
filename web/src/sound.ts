/** The audio graph behind the <audio> element:
 * element -> sound-pre -> (dry + room reverb) -> sound-post -> speakers.
 * It is built only once the equalizer or 8D is first switched on, so playback
 * is untouched (and needs no AudioContext) for anyone who never uses them. */
import { chainParams, roomImpulse } from "./soundLogic.ts";
import type { Sound } from "./soundLogic.ts";

export type SoundState = { sound: Sound | null; eight: boolean; turn: number };

type Graph = {
  pre: AudioWorkletNode;
  post: AudioWorkletNode;
  room: { key: string; gain: GainNode; convolver: ConvolverNode | null } | null;
};

export const soundSupported = () =>
  typeof AudioContext !== "undefined" && typeof AudioWorkletNode !== "undefined";

export function createSoundEngine(audio: HTMLAudioElement) {
  let context: AudioContext | null = null;
  let loaded: Promise<void> | null = null;
  let graph: Graph | null = null;
  let wanted: SoundState = { sound: null, eight: false, turn: 9 };
  let sent = "";

  function setRoom(ctx: AudioContext, target: Graph, sound: Sound | null) {
    const wet = (sound?.wet ?? 0) / 100;
    const key = sound && wet ? [sound.room, sound.decay, sound.pre, sound.damp].join() : "";
    const now = ctx.currentTime;
    if (target.room?.key === key) {
      target.room.gain.gain.setTargetAtTime(wet, now, 0.08);
      return;
    }
    const old = target.room;
    if (old) {
      old.gain.gain.setTargetAtTime(0, now, 0.06);
      setTimeout(() => {
        if (old.convolver) target.pre.disconnect(old.convolver);
        old.gain.disconnect();
      }, 500);
    }
    const gain = ctx.createGain();
    gain.gain.value = 0;
    let convolver: ConvolverNode | null = null;
    if (sound && wet) {
      convolver = ctx.createConvolver();
      convolver.normalize = false;
      const impulse = roomImpulse(sound, ctx.sampleRate);
      const buffer = ctx.createBuffer(2, impulse[0].length, ctx.sampleRate);
      impulse.forEach((channel, i) => buffer.getChannelData(i).set(channel));
      convolver.buffer = buffer;
      target.pre.connect(convolver).connect(gain).connect(target.post);
      gain.gain.setTargetAtTime(wet, now, 0.08);
    }
    target.room = { key, gain, convolver };
  }

  function send() {
    if (!context || !graph) return;
    const { sound, eight, turn } = wanted;
    graph.post.port.postMessage({ eight, turn });
    const key = JSON.stringify(sound);
    if (key === sent) return;
    sent = key;
    const chain = sound && chainParams(sound, context.sampleRate);
    graph.pre.port.postMessage({ chain });
    graph.post.port.postMessage({ chain });
    setRoom(context, graph, sound);
  }

  async function build(): Promise<void> {
    context ??= new AudioContext({ latencyHint: "playback" });
    loaded ??= context.audioWorklet.addModule("/eq-worklet.js").catch((error) => {
      loaded = null;
      throw error;
    });
    await loaded;
    // Without a tap the context may stay suspended, and routing the element
    // into it would silence playback: wait until it really runs.
    await Promise.race([context.resume(), new Promise((done) => setTimeout(done, 500))]);
    if (graph || context.state !== "running") return;
    const options: AudioWorkletNodeOptions = {
      channelCount: 2,
      channelCountMode: "explicit",
      outputChannelCount: [2],
    };
    const pre = new AudioWorkletNode(context, "sound-pre", options);
    const post = new AudioWorkletNode(context, "sound-post", options);
    context.createMediaElementSource(audio).connect(pre).connect(post).connect(context.destination);
    graph = { pre, post, room: null };
    send();
  }

  return {
    /** Apply settings; safe to call again (for example on every Play). */
    async update(state: SoundState): Promise<void> {
      wanted = state;
      if (graph) {
        if (context?.state !== "running") void context?.resume();
        send();
      } else if (state.sound || state.eight) {
        await build();
      }
    },
  };
}
