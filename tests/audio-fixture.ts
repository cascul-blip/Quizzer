import { AudioRefSchema } from "../src/shared/quiz-schema.ts";

export const audioRef = AudioRefSchema.parse(`media/${"a".repeat(64)}.mp3`);

export function silentMp3(frameCount = 100): Uint8Array<ArrayBuffer> {
  const frameBytes = 417;
  const frame = new Uint8Array(frameBytes);
  frame.set([0xff, 0xfb, 0x90, 0xc4]);
  const bytes = new Uint8Array(frameCount * frameBytes);
  for (let offset = 0; offset < bytes.length; offset += frameBytes) bytes.set(frame, offset);
  return bytes;
}
