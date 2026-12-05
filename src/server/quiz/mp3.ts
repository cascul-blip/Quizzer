const MPEG_1_BITRATES = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320];
const MPEG_2_BITRATES = [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160];
const MPEG_1_SAMPLE_RATES = [44100, 48000, 32000];

function hasTag(bytes: Uint8Array, offset: number, tag: string): boolean {
  return offset >= 0 && [...tag].every((c, i) => bytes[offset + i] === c.charCodeAt(0));
}

function readGapless(bytes: Uint8Array, tagOffset: number, frameEnd: number): { frames: number; trim: number } | null {
  if (tagOffset + 12 > frameEnd) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset);
  const flags = view.getUint32(tagOffset + 4);
  if ((flags & 1) === 0 || flags > 15) return null;
  const frames = view.getUint32(tagOffset + 8);
  const encoder = tagOffset + 12 + (flags & 2 ? 4 : 0) + (flags & 4 ? 100 : 0) + (flags & 8 ? 4 : 0);
  if (encoder + 24 > frameEnd || (!hasTag(bytes, encoder, "LAME") && !hasTag(bytes, encoder, "Lavc"))) return null;
  const trimAt = encoder + 21;
  const delay = (bytes[trimAt]! << 4) + (bytes[trimAt + 1]! >> 4);
  const padding = ((bytes[trimAt + 1]! & 15) << 8) + bytes[trimAt + 2]!;
  return { frames, trim: delay + padding };
}

function audioEnd(bytes: Uint8Array, start: number): number {
  const id3v1Offset = bytes.length - 128;
  const end = hasTag(bytes, id3v1Offset, "TAG") ? id3v1Offset : bytes.length;
  const footer = end - 32;
  if (!hasTag(bytes, footer, "APETAGEX")) return end;
  const view = new DataView(bytes.buffer, bytes.byteOffset + footer, 32);
  const version = view.getUint32(8, true);
  const size = view.getUint32(12, true);
  const flags = view.getUint32(20, true);
  if ((version !== 1000 && version !== 2000) || size < 32 || size > end - start || (flags & 0x60000000) !== 0) return end;
  const tagStart = end - size;
  if ((flags & 0x80000000) === 0) return tagStart;
  return tagStart - 32 >= start && hasTag(bytes, tagStart - 32, "APETAGEX") ? tagStart - 32 : end;
}

export function mp3DurationMs(bytes: Uint8Array): number | null {
  let start = 0;
  if (hasTag(bytes, 0, "ID3")) {
    const version = bytes[3] ?? 0;
    if (bytes.length < 10 || version < 2 || version > 4) return null;
    let size = 0;
    for (let i = 6; i < 10; i++) {
      const b = bytes[i]!;
      if (b > 127) return null;
      size = (size << 7) | b;
    }
    start = 10 + size;
    if (version === 4 && bytes[5]! & 0x10) {
      if (!hasTag(bytes, start, "3DI")) return null;
      start += 10;
    }
  }

  const end = audioEnd(bytes, start);
  let samples = 0;
  let rate = 0;
  let firstFrameSamples = 0;
  let gapless: ReturnType<typeof readGapless> = null;
  let frames = 0;
  for (let offset = start; offset < end; ) {
    if (offset + 4 > end) return null;
    const b = bytes[offset + 1]!;
    const c = bytes[offset + 2]!;
    const version = (b >> 3) & 3;
    if (bytes[offset] !== 0xff || (b & 0xe0) !== 0xe0 || version === 1 || (b & 0x06) !== 0x02) return null;
    const mpeg1 = version === 3;
    const baseRate = MPEG_1_SAMPLE_RATES[(c >> 2) & 3];
    const kbps = (mpeg1 ? MPEG_1_BITRATES : MPEG_2_BITRATES)[c >> 4];
    if (!baseRate || !kbps || (bytes[offset + 3]! & 3) === 2) return null;
    const sampleRate = baseRate / (mpeg1 ? 1 : version === 2 ? 2 : 4);
    if (rate && sampleRate !== rate) return null;
    rate = sampleRate;
    const frameSamples = mpeg1 ? 1152 : 576;
    const length = Math.floor((frameSamples * 125 * kbps) / rate) + ((c >> 1) & 1);
    const mono = (bytes[offset + 3]! & 0xc0) === 0xc0;
    const sideInfoBytes = mpeg1 ? (mono ? 17 : 32) : mono ? 9 : 17;
    const sideInfoOffset = offset + 4 + ((b & 1) === 0 ? 2 : 0);
    if (sideInfoOffset + sideInfoBytes > offset + length || offset + length > end) return null;
    if (frames === 0) {
      if (bytes[sideInfoOffset] !== 0 || (mpeg1 && (bytes[sideInfoOffset + 1]! & 0x80) !== 0)) return null;
      const tagOffset = sideInfoOffset + sideInfoBytes;
      if (tagOffset + 4 <= offset + length && (hasTag(bytes, tagOffset, "Xing") || hasTag(bytes, tagOffset, "Info"))) {
        firstFrameSamples = frameSamples;
        gapless = readGapless(bytes, tagOffset, offset + length);
      }
    }
    samples += frameSamples;
    frames++;
    offset += length;
  }
  if (frames < 2) return null;
  const audioSamples = samples - firstFrameSamples;
  if (gapless?.frames === frames - 1 && gapless.trim < audioSamples) return ((audioSamples - gapless.trim) * 1000) / rate;
  return (audioSamples * 1000) / rate;
}
