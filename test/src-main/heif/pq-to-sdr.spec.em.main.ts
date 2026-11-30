import assert from 'assert';
import { downscaled, nitsOfPq, pqToSdr } from '../../../src-main/heif/pq-to-sdr.js';
import type { RgbaImage } from '../../../src-main/heif/transform-rgba.js';

/** A picture of one row of pixels, each of the RGB given, opaque. */
function row(...pixels: [number, number, number][]): RgbaImage {
  return { width: pixels.length, height: 1, data: Uint8ClampedArray.from(pixels.flatMap(pixel => [...pixel, 255])) };
}

/** The 8-bit value that PQ gives nearest `nits`. */
function pqOf(nits: number): number {
  let best = 0;
  for (let value = 0; value < 256; value++) {
    if (Math.abs(nitsOfPq(value / 255) - nits) < Math.abs(nitsOfPq(best / 255) - nits))
      best = value;
  }
  return best;
}

const pixel = (picture: RgbaImage, index: number) => [...picture.data.subarray(index * 4, index * 4 + 4)];

describe('pqToSdr, which makes a picture of HDR PQ one of SDR', () => {
  it('reads the brightness of PQ as SMPTE ST 2084 gives it', () => {
    assert.strictEqual(nitsOfPq(0), 0);
    assert(Math.abs(nitsOfPq(1) - 10000) < 1e-6);
    // ITU-R BT.2408's white of HDR, 203 nits, is coded as 58%.
    assert(Math.abs(nitsOfPq(0.5807) - 203) < 1);
  });

  it('shows the white of 203 nits as the screen\'s white, and black as black', () => {
    const white = pqOf(203);
    const converted = pqToSdr(row([white, white, white], [0, 0, 0]));
    assert.deepStrictEqual(pixel(converted, 0), [255, 255, 255, 255]);
    assert.deepStrictEqual(pixel(converted, 1), [0, 0, 0, 255]);
  });

  it('shows a grey of 18%, about 37 nits relative to that white, in the middle of sRGB', () => {
    const grey = pqOf(203 * 0.18);
    const [r, g, b] = pixel(pqToSdr(row([grey, grey, grey])), 0);
    assert.strictEqual(r, g);
    assert.strictEqual(g, b);
    // sRGB codes 18% of its white as 118 of 255.
    assert(Math.abs(r - 118) <= 3, `${r}`);
  });

  it('rolls what is brighter than the white off to the picture\'s brightest pixel, which becomes white', () => {
    const white = pqOf(203);
    const highlight = pqOf(1000);
    const converted = pqToSdr(row([white, white, white], [highlight, highlight, highlight]));
    assert.deepStrictEqual(pixel(converted, 1), [255, 255, 255, 255]);
    const [shownWhite] = pixel(converted, 0);
    // Below the screen's white, which now stands for the highlight, though brighter than 75% of it.
    assert(shownWhite < 255 && shownWhite > 225, `${shownWhite}`);
  });

  it('keeps a red of BT.2020 red in sRGB, whose primaries are less saturated', () => {
    const [r, g, b] = pixel(pqToSdr(row([pqOf(150), pqOf(20), pqOf(10)])), 0);
    assert(r > 3 * Math.max(g, b), `${[r, g, b]}`);
  });
});

describe('downscaled', () => {
  it('makes each pixel the mean of those that it covers', () => {
    const picture = { width: 4, height: 2, data: Uint8ClampedArray.from([
      0, 0, 0, 255, 100, 100, 100, 255, 200, 200, 200, 255, 0, 0, 0, 255,
      100, 100, 100, 255, 200, 200, 200, 255, 0, 0, 0, 255, 200, 200, 200, 255,
    ]) };
    const smaller = downscaled(picture, 2);
    assert.deepStrictEqual([smaller.width, smaller.height], [2, 1]);
    assert.deepStrictEqual([...smaller.data], [100, 100, 100, 255, 100, 100, 100, 255]);
  });

  it('weighs the pixels at the edges of a smaller pixel by how much of them it covers, the same at the left and the right', () => {
    // A row of 1620 black pixels with white ones at 4 and 1615, which mirror each other, made 400 pixels: each pixel of
    // the 400 covers 4.05 of the 1620.
    const wide = { width: 1620, height: 1, data: new Uint8ClampedArray(1620 * 4) };
    for (const x of [4, 1615])
      wide.data.set([255, 255, 255, 255], x * 4);
    for (let x = 0; x < 1620; x++)
      wide.data[x * 4 + 3] = 255;
    const smaller = downscaled(wide, 400);
    assert.strictEqual(smaller.width, 400);
    const red = (x: number) => smaller.data[x * 4];
    assert.deepStrictEqual([red(0), red(1)], [red(399), red(398)]);
    // 0.05 and 0.95 of a white pixel, in pixels of 4.05.
    assert.deepStrictEqual([red(0), red(1)], [Math.round(255 * 0.05 / 4.05), Math.round(255 * 0.95 / 4.05)]);
  });

  it('leaves a picture no larger than the size as it is', () => {
    const picture = row([1, 2, 3], [4, 5, 6]);
    assert.strictEqual(downscaled(picture, 2), picture);
  });
});
