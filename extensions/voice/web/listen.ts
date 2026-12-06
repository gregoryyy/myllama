// Hands-free listening (DESIGN.md §2.7, M24): the microphone stays open, and speech detection decides
// when you start and stop talking. Each stretch of speech becomes a WAV recording (16 kHz mono, with a
// moment from before you started, so the first word isn't cut) for whisper.cpp on this computer.
// Detection compares the loudness with the room's noise floor, which it keeps learning. While an
// answer is read aloud it needs louder and longer speech, so the speaker heard by the microphone
// doesn't count as you talking (whatever still gets through is checked against what was read).

export interface DetectorOptions {
  /** how long a pause ends what you said */
  silenceMs: number;
  /** shorter sounds are ignored (a cough, a click) */
  minSpeechMs: number;
  /** a turn ends after this, even without a pause */
  maxSpeechMs: number;
}

export const DEFAULT_DETECTOR: DetectorOptions = { silenceMs: 900, minSpeechMs: 350, maxSpeechMs: 30_000 };

export type DetectorEvent = { type: "start" } | { type: "end"; samples: Float32Array[]; ms: number } | { type: "discard" };

/** Speech detection over loudness frames (dBFS), separate from the audio plumbing so it can be tested. */
export class SpeechDetector {
  floor = -60;
  /** loudness of the answer being read aloud, as the microphone hears it */
  echo = -90;
  private frames = 0;
  private speaking = false;
  /** recent frames: loud enough or not (speech dips between syllables, so onset counts within a window) */
  private recent: boolean[] = [];
  private quietMs = 0;
  private speechMs = 0;
  private buf: Float32Array[] = [];
  private pre: Float32Array[] = [];
  private dbSum = 0;
  private barge = false;
  /** after reading starts, a moment to learn how loud it is before anything counts as you */
  private warmMs = 0;

  /** an answer is being read aloud: stricter, and learning how loud the speaker is */
  get bargeIn(): boolean {
    return this.barge;
  }
  set bargeIn(on: boolean) {
    if (on && !this.barge) {
      this.warmMs = 600;
      this.echo = -90;
    }
    this.barge = on;
  }

  constructor(
    private readonly frameMs: number,
    private readonly o: DetectorOptions = DEFAULT_DETECTOR,
  ) {}

  /** the level speech has to reach now */
  threshold(): number {
    return this.barge ? Math.max(this.floor + 18, this.echo + 8, -42) : Math.max(this.floor + 14, -52);
  }

  get active(): boolean {
    return this.speaking;
  }

  /** one frame: its samples and loudness; returns what happened, if anything */
  push(samples: Float32Array, db: number): DetectorEvent | null {
    this.frames++;
    const th = this.threshold();
    if (!this.speaking) {
      // the room's noise floor: follows quiet quickly, louder sounds slowly (about 1 dB a second)
      if (this.frames < 8) this.floor = this.frames === 1 ? db : this.floor * 0.7 + db * 0.3;
      else if (db < this.floor) this.floor = this.floor * 0.8 + db * 0.2;
      else this.floor += (this.frameMs / 1000) * (db < th ? 1 : 0.5);
      // the speaker's loudness: up quickly, down slowly (it pauses between sentences)
      // (not from what may be you: only the first moment, then what stays under the threshold)
      if (this.barge && (this.warmMs > 0 || db < th))
        this.echo = this.echo < -80 ? db : db > this.echo ? this.echo * 0.7 + db * 0.3 : this.echo * 0.99 + db * 0.01;
      if (this.warmMs > 0) this.warmMs -= this.frameMs;
      this.pre.push(samples);
      // about 600 ms from before you started
      while (this.pre.length * this.frameMs > 600) this.pre.shift();
      // speech starts with `onset` ms of sound within a window half as long again
      const onset = this.barge ? 240 : 90;
      this.recent.push(db >= th && this.warmMs <= 0);
      while (this.recent.length * this.frameMs > onset * 1.5) this.recent.shift();
      const loud = this.recent.filter(Boolean).length;
      if (loud * this.frameMs >= onset) {
        this.speaking = true;
        this.buf = [...this.pre];
        this.pre = [];
        this.quietMs = 0;
        this.speechMs = this.recent.length * this.frameMs;
        this.dbSum = db * this.recent.length;
        this.recent = [];
        return { type: "start" };
      }
      return null;
    }
    this.buf.push(samples);
    this.speechMs += this.frameMs;
    this.dbSum += db;
    // a little lower to keep going than to start (hysteresis)
    this.quietMs = db < th - 6 ? this.quietMs + this.frameMs : 0;
    if (this.quietMs >= this.o.silenceMs || this.speechMs >= this.o.maxSpeechMs) {
      // no pause in all that time: likely a steady noise (a fan, music), so make it the floor
      if (this.quietMs < this.o.silenceMs) this.floor = this.dbSum / (this.speechMs / this.frameMs) - 2;
      this.speaking = false;
      const spoken = this.speechMs - this.quietMs;
      const samplesOut = this.buf;
      this.buf = [];
      return spoken < this.o.minSpeechMs ? { type: "discard" } : { type: "end", samples: samplesOut, ms: spoken };
    }
    return null;
  }

  /** forget a turn in progress (e.g. when listening pauses) */
  reset(): void {
    this.speaking = false;
    this.recent = [];
    this.buf = [];
  }
}

export function dbfs(samples: Float32Array): number {
  let sum = 0;
  for (const v of samples) sum += v * v;
  return 10 * Math.log10(sum / Math.max(1, samples.length) + 1e-12);
}

/** Float samples at `rate` as a 16 kHz mono 16-bit WAV. */
export function toWav(chunks: Float32Array[], rate: number, outRate = 16_000): Blob {
  const total = chunks.reduce((n, c) => n + c.length, 0);
  const all = new Float32Array(total);
  let o = 0;
  for (const c of chunks) {
    all.set(c, o);
    o += c.length;
  }
  const ratio = rate / outRate;
  const n = Math.floor(total / ratio);
  const pcm = new Int16Array(n);
  for (let i = 0; i < n; i++) {
    // average the samples this one stands for (a simple low-pass before dropping the rate)
    const from = Math.floor(i * ratio);
    const to = Math.max(from + 1, Math.floor((i + 1) * ratio));
    let s = 0;
    for (let j = from; j < to && j < total; j++) s += all[j]!;
    const v = Math.max(-1, Math.min(1, s / (to - from)));
    pcm[i] = v < 0 ? v * 0x8000 : v * 0x7fff;
  }
  const buf = new ArrayBuffer(44 + pcm.byteLength);
  const d = new DataView(buf);
  const str = (at: number, t: string) => [...t].forEach((ch, i) => d.setUint8(at + i, ch.charCodeAt(0)));
  str(0, "RIFF");
  d.setUint32(4, 36 + pcm.byteLength, true);
  str(8, "WAVE");
  str(12, "fmt ");
  d.setUint32(16, 16, true);
  d.setUint16(20, 1, true);
  d.setUint16(22, 1, true);
  d.setUint32(24, outRate, true);
  d.setUint32(28, outRate * 2, true);
  d.setUint16(32, 2, true);
  d.setUint16(34, 16, true);
  str(36, "data");
  d.setUint32(40, pcm.byteLength, true);
  new Int16Array(buf, 44).set(pcm);
  return new Blob([buf], { type: "audio/wav" });
}

const WORKLET = `class Tap extends AudioWorkletProcessor {
  constructor() { super(); this.buf = new Float32Array(1024); this.n = 0; }
  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (ch) for (let i = 0; i < ch.length; i++) {
      this.buf[this.n++] = ch[i];
      if (this.n === this.buf.length) { this.port.postMessage(this.buf.slice()); this.n = 0; }
    }
    return true;
  }
}
registerProcessor("myllama-tap", Tap);`;

export interface Listener {
  detector: SpeechDetector;
  stop: () => void;
}

/** Open the microphone and listen. Throws with a readable message when it can't. */
export async function listen(on: { event: (e: DetectorEvent, wav?: Blob) => void; level: (v: number) => void }, o = DEFAULT_DETECTOR): Promise<Listener> {
  if (!navigator.mediaDevices?.getUserMedia || typeof AudioWorkletNode === "undefined") throw new Error("This browser can't listen to the microphone.");
  let stream: MediaStream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
  } catch (err) {
    const name = (err as DOMException).name;
    throw new Error(
      name === "NotAllowedError"
        ? "Microphone access is blocked. Allow it for this site in the browser's settings."
        : name === "NotFoundError"
          ? "No microphone found."
          : (err as Error).message,
    );
  }
  const ctx = new AudioContext();
  const url = URL.createObjectURL(new Blob([WORKLET], { type: "text/javascript" }));
  try {
    await ctx.audioWorklet.addModule(url);
  } finally {
    URL.revokeObjectURL(url);
  }
  const node = new AudioWorkletNode(ctx, "myllama-tap");
  const src = ctx.createMediaStreamSource(stream);
  src.connect(node);
  const detector = new SpeechDetector((1024 / ctx.sampleRate) * 1000, o);
  // for looking at it while developing
  if ((import.meta as ImportMeta & { env?: { DEV?: boolean } }).env?.DEV)
    (window as unknown as { __myllamaDetector?: SpeechDetector }).__myllamaDetector = detector;
  let level = 0;
  node.port.onmessage = (m: MessageEvent<Float32Array>) => {
    const db = dbfs(m.data);
    level = level * 0.6 + Math.max(0, Math.min(1, (db - detector.floor) / 35)) * 0.4;
    on.level(level);
    const e = detector.push(m.data, db);
    if (e) on.event(e, e.type === "end" ? toWav(e.samples, ctx.sampleRate) : undefined);
  };
  return {
    detector,
    stop: () => {
      node.port.onmessage = null;
      src.disconnect();
      node.disconnect();
      for (const t of stream.getTracks()) t.stop();
      void ctx.close().catch(() => undefined);
    },
  };
}
