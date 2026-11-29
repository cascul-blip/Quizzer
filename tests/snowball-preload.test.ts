import { expect, test } from "bun:test";
import phoneSheet from "../src/client/shared/duel/christmas/phone/elf-sheet.webp";
import phonePuff from "../src/client/shared/duel/christmas/phone/snow-puff.webp";
import arenaTwo from "../src/client/shared/duel/christmas/phone/street-1.webp";
import arenaThree from "../src/client/shared/duel/christmas/phone/street-2.webp";
import { createSnowballPreloader } from "../src/client/shared/duel-christmas.tsx";

test("a phone loads only its own arena's backdrop, one file at a time, then the next arena when it moves", async () => {
  const fetched: string[] = [];
  const pending: (() => void)[] = [];
  const preloadSnowballArt = createSnowballPreloader(() => ({
    set src(url: string) {
      fetched.push(url);
    },
    decode() {
      return new Promise<void>((resolve) => pending.push(resolve));
    },
  }));
  const settleDecode = async () => {
    const resolve = pending.shift();
    if (resolve === undefined) throw new Error("Expected an image to be decoding");
    resolve();
    await new Promise<void>((done) => setImmediate(done));
  };

  preloadSnowballArt(true, 3);
  expect(fetched).toEqual([arenaThree]);
  await settleDecode();
  expect(fetched).toEqual([arenaThree, phoneSheet]);
  await settleDecode();
  expect(fetched).toEqual([arenaThree, phoneSheet, phonePuff]);
  await settleDecode();
  expect(fetched).toEqual([arenaThree, phoneSheet, phonePuff]);

  preloadSnowballArt(true, 2);
  await settleDecode();
  expect(fetched).toEqual([arenaThree, phoneSheet, phonePuff, arenaTwo]);
});
