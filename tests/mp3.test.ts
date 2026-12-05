import { expect, test } from "bun:test";
import { mp3DurationMs } from "../src/server/quiz/mp3.ts";
import { silentMp3 } from "./audio-fixture.ts";

test("MP3 duration excludes encoder delay and padding when the gapless frame count matches", () => {
  const clip = silentMp3(3);
  const view = new DataView(clip.buffer);
  clip.set(new TextEncoder().encode("Info"), 21);
  view.setUint32(25, 1);
  view.setUint32(29, 2);
  clip.set(new TextEncoder().encode("Lavc"), 33);
  clip.set([0x24, 0x01, 0x20], 54);
  expect(mp3DurationMs(clip)).toBeCloseTo(32.653, 3);
  view.setUint32(29, 1);
  expect(mp3DurationMs(clip)).toBeCloseTo(52.245, 3);
});

test("MP3 duration ignores trailing APEv2 and ID3v1 tags", () => {
  const clip = silentMp3();
  const tagged = new Uint8Array(clip.length + 64 + 128);
  tagged.set(clip);
  const tag = new TextEncoder().encode("APETAGEX");
  const view = new DataView(tagged.buffer);
  for (const offset of [clip.length, clip.length + 32]) {
    tagged.set(tag, offset);
    view.setUint32(offset + 8, 2000, true);
    view.setUint32(offset + 12, 32, true);
    view.setUint32(offset + 20, offset === clip.length ? 0xa0000000 : 0x80000000, true);
  }
  tagged.set(new TextEncoder().encode("TAG"), clip.length + 64);
  expect(mp3DurationMs(tagged)).toBeCloseTo(2612.245, 2);
  view.setUint32(clip.length + 32 + 12, tagged.length, true);
  expect(mp3DurationMs(tagged)).toBeNull();
});
