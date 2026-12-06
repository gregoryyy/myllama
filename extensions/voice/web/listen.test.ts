import { describe, expect, it } from "vitest";
import { SpeechDetector, toWav, type DetectorEvent } from "./listen.ts";

const frame = new Float32Array(1024);
/** run a detector over loudness levels, 20 ms a frame */
function run(d: SpeechDetector, levels: Array<[number, number]>): DetectorEvent[] {
  const out: DetectorEvent[] = [];
  for (const [db, ms] of levels)
    for (let t = 0; t < ms; t += 20) {
      const e = d.push(frame, db);
      if (e) out.push(e);
    }
  return out;
}

describe("speech detection", () => {
  it("hears a turn after the room's noise, and ends it at a pause", () => {
    const d = new SpeechDetector(20);
    const ev = run(d, [
      [-62, 1000],
      [-30, 1500],
      [-62, 1200],
    ]);
    expect(ev.map((e) => e.type)).toEqual(["start", "end"]);
    const end = ev[1] as Extract<DetectorEvent, { type: "end" }>;
    expect(end.ms).toBeGreaterThan(1400);
    // with a moment from before the start
    expect(end.samples.length * 20).toBeGreaterThan(1500 + 300);
  });

  it("ignores clicks and learns a louder room", () => {
    const d = new SpeechDetector(20);
    expect(
      run(d, [
        [-62, 800],
        [-25, 60],
        [-62, 800],
      ]),
    ).toEqual([]);
    expect(
      run(d, [
        [-62, 400],
        [-25, 200],
        [-62, 1200],
      ]).map((e) => e.type),
    ).toEqual(["start", "discard"]);
    // a fan comes on: after a while it's the floor, not speech
    run(d, [[-45, 32_000]]);
    expect(d.floor).toBeGreaterThan(-50);
    expect(run(d, [[-45, 5000]])).toEqual([]);
  });

  it("needs more than the answer's own sound while it's read aloud", () => {
    const d = new SpeechDetector(20);
    run(d, [[-62, 1000]]);
    d.bargeIn = true;
    // the speaker as the microphone hears it: no turn
    expect(run(d, [[-40, 3000]]).filter((e) => e.type !== "discard")).toEqual([]);
    // you, louder: a turn
    expect(
      run(d, [
        [-18, 1200],
        [-40, 1200],
      ]).map((e) => e.type),
    ).toEqual(["start", "end"]);
  });

  it("hears speech that dips between syllables over the answer being read", () => {
    const d = new SpeechDetector(20);
    run(d, [[-62, 1000]]);
    d.bargeIn = true;
    run(d, [[-60, 800]]);
    // "Make the keeper": loud syllables with short dips, none 240 ms long
    const syllables: Array<[number, number]> = [];
    for (let i = 0; i < 6; i++) syllables.push([-18, 160], [-50, 40]);
    const ev = run(d, [...syllables, [-60, 1200]]);
    expect(ev.map((e) => e.type)).toEqual(["start", "end"]);
    // from the first syllable on (600 ms kept from before the start)
    expect((ev[1] as Extract<DetectorEvent, { type: "end" }>).samples.length * 20).toBeGreaterThanOrEqual(1200);
  });

  it("writes 16 kHz mono WAV", async () => {
    const wav = toWav([new Float32Array(48_000).fill(0.5)], 48_000);
    const b = new DataView(await wav.arrayBuffer());
    expect(b.getUint32(24, true)).toBe(16_000);
    expect(b.getUint32(40, true)).toBe(32_000);
    expect(b.getInt16(44 + 100, true)).toBe(Math.round(0.5 * 0x7fff - 0.5));
  });
});
