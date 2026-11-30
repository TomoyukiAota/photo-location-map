import type { RgbaImage } from './transform-rgba.js';

// TL;DR: Makes the colors of a picture of HDR, as a Canon camera codes it with HDR PQ, those of an ordinary screen: the
// brightness that PQ gives each value, in nits, relative to a white of 203 nits, the colors of BT.2020 in those of
// sRGB, and what is brighter than that white rolled off rather than cut.
// Details:
// - PQ (SMPTE ST 2084) codes absolute brightness, up to 10,000 nits. An ordinary screen's white stands for the white of
//   a scene; ITU-R BT.2408 puts that white at 203 nits in HDR, which an HDR screen shows as bright as an SDR screen's
//   white. The EOS R8's preview, so converted, looked as macOS's own development of its sensor data did
//   (docs/tasks/20261130_cr3-thumbnails/STATUS.md).
// - What is above 75% of that white is rolled off to the picture's brightest pixel, which becomes white, by its
//   luminance, which keeps its hue: highlights keep their shades, as the sky or a white object in the sun.
// - libheif decodes the picture to 8 bits a channel, from its 10, which is enough for a thumbnail.

const referenceWhiteNits = 203;
/** From what part of the white highlights are rolled off. */
const knee = 0.75;

/** SMPTE ST 2084's constants. */
const m1 = 2610 / 16384;
const m2 = (2523 / 4096) * 128;
const c1 = 3424 / 4096;
const c2 = (2413 / 4096) * 32;
const c3 = (2392 / 4096) * 32;

/** The brightness that PQ gives a value from 0 to 1, in nits. */
export function nitsOfPq(value: number): number {
  const power = Math.pow(value, 1 / m2);
  return 10000 * Math.pow(Math.max(power - c1, 0) / (c2 - c3 * power), 1 / m1);
}

/** The linear light of each 8-bit value, relative to the white. */
const relativeOf = Float64Array.from({ length: 256 }, (_, value) => nitsOfPq(value / 255) / referenceWhiteNits);

/** From the primaries of BT.2020 to those of BT.709, which sRGB has, in linear light (ITU-R BT.2087). */
const toBt709 = [
  [1.6605, -0.5876, -0.0728],
  [-0.1246, 1.1329, -0.0083],
  [-0.0182, -0.1006, 1.1187],
] as const;

const srgbSteps = 4096;
/** sRGB's 8-bit value of a linear light from 0 to 1, by steps of 1/4095. */
const srgbOf = Uint8Array.from({ length: srgbSteps }, (_, step) => {
  const linear = step / (srgbSteps - 1);
  return Math.round(255 * (linear <= 0.0031308 ? 12.92 * linear : 1.055 * Math.pow(linear, 1 / 2.4) - 0.055));
});

/** The pixel at `offset` in linear light of BT.709 relative to the white, without what BT.709 does not have. */
function linearBt709(data: RgbaImage['data'], offset: number, rgb: number[]): number[] {
  const r = relativeOf[data[offset]];
  const g = relativeOf[data[offset + 1]];
  const b = relativeOf[data[offset + 2]];
  for (let row = 0; row < 3; row++)
    rgb[row] = Math.max(0, toBt709[row][0] * r + toBt709[row][1] * g + toBt709[row][2] * b);
  return rgb;
}

const luminanceOf = (rgb: number[]) => 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2];

/** The picture, RGBA of PQ and BT.2020 as libheif decodes it, in sRGB: a new picture, opaque. */
export function pqToSdr(picture: RgbaImage): RgbaImage {
  const { width, height, data } = picture;
  const rgb = [0, 0, 0];
  let peak = 1;
  for (let offset = 0; offset < width * height * 4; offset += 4)
    peak = Math.max(peak, luminanceOf(linearBt709(data, offset, rgb)));

  const converted = new Uint8ClampedArray(width * height * 4);
  for (let offset = 0; offset < width * height * 4; offset += 4) {
    linearBt709(data, offset, rgb);
    const luminance = luminanceOf(rgb);
    let scale = 1;
    if (peak > 1 && luminance > knee) {
      const along = Math.min((luminance - knee) / (peak - knee), 1);
      scale = (knee + (1 - knee) * (1 - (1 - along) * (1 - along))) / luminance;
    }
    for (let channel = 0; channel < 3; channel++)
      converted[offset + channel] = srgbOf[Math.round(Math.min(rgb[channel] * scale, 1) * (srgbSteps - 1))];
    converted[offset + 3] = 255;
  }
  return { width, height, data: converted };
}

/**
 * For each of `to` pixels along a side of `from` pixels, the pixels of the side that it covers, with how much of each,
 * from 0 to 1: a pixel covers `from / to` of the side, which need not be whole.
 */
function coverageAlong(from: number, to: number): { index: number, weight: number }[][] {
  const span = from / to;
  return Array.from({ length: to }, (_, out) => {
    const start = out * span;
    const end = Math.min(from, (out + 1) * span);
    const covered: { index: number, weight: number }[] = [];
    for (let index = Math.floor(start); index < Math.ceil(end); index++)
      covered.push({ index, weight: Math.min(index + 1, end) - Math.max(index, start) });
    return covered;
  });
}

/**
 * The picture at most `longerSide` pixels on its longer side, each pixel the mean of the part of the picture that it
 * covers, each pixel of the picture weighed by how much of it that part covers; the picture itself where it is no
 * larger.
 * TL;DR: Along the rows, then down the columns, as the part that a pixel covers is the product of its two sides.
 * Details: Without the parts of the pixels at its edges, a pixel of 400 made of 1620 covered 4 of its 4.05, and a thin
 * highlight moved by up to a pixel, differently at the left and at the right.
 */
export function downscaled(picture: RgbaImage, longerSide: number): RgbaImage {
  const { width, height, data } = picture;
  const scale = longerSide / Math.max(width, height);
  if (scale >= 1)
    return picture;
  const outWidth = Math.max(1, Math.round(width * scale));
  const outHeight = Math.max(1, Math.round(height * scale));
  const across = coverageAlong(width, outWidth);
  const down = coverageAlong(height, outHeight);
  const spanAcross = width / outWidth;
  const spanDown = height / outHeight;

  const rows = new Float64Array(outWidth * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < outWidth; x++) {
      const to = (y * outWidth + x) * 4;
      for (const { index, weight } of across[x]) {
        const from = (y * width + index) * 4;
        for (let channel = 0; channel < 4; channel++)
          rows[to + channel] += data[from + channel] * weight;
      }
      for (let channel = 0; channel < 4; channel++)
        rows[to + channel] /= spanAcross;
    }
  }

  const out = new Uint8ClampedArray(outWidth * outHeight * 4);
  for (let y = 0; y < outHeight; y++) {
    for (let x = 0; x < outWidth; x++) {
      const sums = [0, 0, 0, 0];
      for (const { index, weight } of down[y]) {
        const from = (index * outWidth + x) * 4;
        for (let channel = 0; channel < 4; channel++)
          sums[channel] += rows[from + channel] * weight;
      }
      const to = (y * outWidth + x) * 4;
      for (let channel = 0; channel < 4; channel++)
        out[to + channel] = Math.round(sums[channel] / spanDown);
    }
  }
  return { width: outWidth, height: outHeight, data: out };
}
