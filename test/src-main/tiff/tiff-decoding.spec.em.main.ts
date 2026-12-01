import assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { srgbConversionOf, type SrgbConversion } from '../../../src-main/tiff/icc-conversion.js';
import { decodeTiffImage, profileColorSpaceOf, type DecodedTiffImage } from '../../../src-main/tiff/tiff-decoding.js';
import { readAt, readTiffStructure, type TiffImage } from '../../../src-main/tiff/tiff-file.js';
import { cmykIccProfile, greyIccProfile, inkColors, labOfInks } from '../../test-util/icc-profile.mjs';
import { tiffFile } from '../../test-util/tiff-file.mjs';

// An image of four colors, one in each quarter, so that a thumbnail of any layout shows them in their places.
const colors = { topLeft: [220, 40, 40], topRight: [40, 200, 60], bottomLeft: [40, 60, 220], bottomRight: [240, 240, 240] };
const quarterOf = (x: number, y: number, width: number, height: number) =>
  y < height / 2 ? (x < width / 2 ? 'topLeft' : 'topRight') : (x < width / 2 ? 'bottomLeft' : 'bottomRight');
/** The samples of the four colors' image, `toSamples` making each color the samples of the layout. */
const quarters = (width: number, height: number, toSamples: (rgb: number[]) => number[] = rgb => rgb) =>
  (x: number, y: number) => toSamples(colors[quarterOf(x, y, width, height)]);

/** The color at the middle of a quarter of a decoded image, as RGB. */
function colorIn(image: DecodedTiffImage, quarter: keyof typeof colors): number[] {
  const x = Math.floor(image.width * (quarter.endsWith('Left') ? 0.25 : 0.75));
  const y = Math.floor(image.height * (quarter.startsWith('top') ? 0.25 : 0.75));
  return [...image.rgba.subarray((y * image.width + x) * 4, (y * image.width + x) * 4 + 3)];
}

function assertQuarters(image: DecodedTiffImage, expected: Record<keyof typeof colors, number[]>, tolerance: number, what: string) {
  for (const quarter of Object.keys(colors) as (keyof typeof colors)[]) {
    const actual = colorIn(image, quarter);
    assert.strictEqual(actual.length, 3, `${what}, ${quarter}: no pixel`);
    assert(actual.every((value, index) => Math.abs(value - expected[quarter][index]) <= tolerance),
      `${what}, ${quarter}: ${actual} against ${expected[quarter]}`);
  }
}

describe('Decoding an image of a TIFF file for its thumbnail (in main process)', () => {
  let folder: string;
  beforeEach(() => { folder = fs.mkdtempSync(path.join(os.tmpdir(), 'plm-tiff-decoding-')); });
  afterEach(() => fs.rmSync(folder, { recursive: true, force: true }));

  /** The first image of the file decoded at `longerSide`, through the file, as the utility process reads it. */
  async function decoded(bytes: Uint8Array, longerSide = 64, imageIndex = 0, conversion?: SrgbConversion): Promise<DecodedTiffImage> {
    const file = path.join(folder, 'a.tif');
    fs.writeFileSync(file, bytes);
    const handle = await fs.promises.open(file, 'r');
    try {
      const structure = await readTiffStructure(handle);
      return await decodeTiffImage((offset, length) => readAt(handle, offset, length), structure.images[imageIndex], structure.littleEndian, longerSide, conversion);
    } finally {
      await handle.close();
    }
  }

  it('decodes 8-bit RGB of each compression, in strips and tiles, in either byte order, with and without the predictor', async () => {
    for (const compression of ['none', 'lzw', 'deflate', 'packbits'] as const)
      for (const blocks of [{ rowsPerStrip: 9 }, { tile: 16 }])
        for (const littleEndian of [true, false])
          for (const predictor of compression === 'lzw' || compression === 'deflate' ? [false, true] : [false]) {
            const what = JSON.stringify({ compression, blocks, littleEndian, predictor });
            const image = await decoded(tiffFile({ littleEndian, pages: [{ width: 120, height: 80, samples: quarters(120, 80), compression, predictor, ...blocks }] }));
            assert.deepStrictEqual([image.width, image.height], [64, 43], what);
            assertQuarters(image, colors, 1, what);
          }
  });

  it('decodes JPEG in tiles and strips, as GIS writes it in YCbCr, and in BigTIFF', async () => {
    for (const blocks of [{ tile: 32 }, { rowsPerStrip: 16 }])
      assertQuarters(await decoded(tiffFile({ pages: [{ width: 120, height: 80, samples: quarters(120, 80), compression: 'jpeg', ...blocks }] })),
        colors, 8, JSON.stringify(blocks));
    assertQuarters(await decoded(tiffFile({ bigTiff: true, pages: [{ width: 120, height: 80, samples: quarters(120, 80), compression: 'deflate' }] })),
      colors, 1, 'BigTIFF');
  });

  it('decodes 16-bit RGB, as Lightroom exports it, to its higher bits, in either byte order, with the predictor', async () => {
    for (const littleEndian of [true, false]) {
      const image = await decoded(tiffFile({ littleEndian, pages: [{ width: 120, height: 80, bitsPerSample: 16, compression: 'deflate',
        predictor: true, rowsPerStrip: 8, samples: quarters(120, 80, rgb => rgb.map(value => value * 257 + 100)) }] }));
      assertQuarters(image, colors, 1, `16 bits, little-endian ${littleEndian}`);
    }
  });

  it('decodes RGB in planes, CMYK, a palette, grey and black and white', async () => {
    assertQuarters(await decoded(tiffFile({ pages: [{ width: 120, height: 80, samples: quarters(120, 80), planar: true, compression: 'lzw', tile: 16 }] })),
      colors, 1, 'planes');
    assertQuarters(await decoded(tiffFile({ pages: [{ width: 120, height: 80, samplesPerPixel: 4, photometric: 5, compression: 'lzw',
      samples: quarters(120, 80, ([red, green, blue]) => [255 - red, 255 - green, 255 - blue, 0]) }] })), colors, 1, 'CMYK');

    const palette = Object.values(colors);
    const colorMap = [0, 1, 2].flatMap(channel => Array.from({ length: 16 }, (_, index) => (palette[index]?.[channel] ?? 0) * 257));
    assertQuarters(await decoded(tiffFile({ pages: [{ width: 120, height: 80, samplesPerPixel: 1, photometric: 3, bitsPerSample: 4, colorMap,
      samples: quarters(120, 80, rgb => [palette.indexOf(rgb)]) }] })), colors, 1, 'palette');

    const greys = Object.fromEntries(Object.entries(colors).map(([quarter, [red]]) => [quarter, [red, red, red]])) as Record<keyof typeof colors, number[]>;
    assertQuarters(await decoded(tiffFile({ pages: [{ width: 120, height: 80, samplesPerPixel: 1, compression: 'packbits',
      samples: quarters(120, 80, ([red]) => [red]) }] })), greys, 1, 'grey');
    assertQuarters(await decoded(tiffFile({ pages: [{ width: 120, height: 80, samplesPerPixel: 1, photometric: 0,
      samples: quarters(120, 80, ([red]) => [255 - red]) }] })), greys, 1, 'white is zero');

    const blackAndWhite = { topLeft: [0, 0, 0], topRight: [255, 255, 255], bottomLeft: [255, 255, 255], bottomRight: [0, 0, 0] };
    assertQuarters(await decoded(tiffFile({ pages: [{ width: 120, height: 80, samplesPerPixel: 1, bitsPerSample: 1, compression: 'packbits',
      samples: (x: number, y: number) => [(x < 60) === (y < 40) ? 0 : 1] }] })), blackAndWhite, 0, '1 bit');
  });

  it('decodes CMYK of 8 and 16 bits, and grey, in the colors of the file\'s ICC profile, through its conversion', async () => {
    const cmyk = srgbConversionOf(cmykIccProfile(labOfInks));
    const inks = { topLeft: [1, 0, 0, 0], topRight: [0, 1, 0, 0], bottomLeft: [0, 0, 1, 0], bottomRight: [0, 0, 0, 0] };
    for (const bitsPerSample of [8, 16]) {
      const image = await decoded(tiffFile({ pages: [{ width: 120, height: 80, samplesPerPixel: 4, photometric: 5, compression: 'lzw', bitsPerSample,
        samples: (x: number, y: number) => inks[quarterOf(x, y, 120, 80)].map(ink => ink * (2 ** bitsPerSample - 1)) }] }), 64, 0, cmyk);
      assertQuarters(image, { topLeft: inkColors.c, topRight: inkColors.m, bottomLeft: inkColors.y, bottomRight: [255, 255, 255] }, 2, `CMYK of ${bitsPerSample} bits`);
    }

    // Half as light as white, which sRGB writes as 188.
    const linear = srgbConversionOf(greyIccProfile(1));
    const halfGrey = (bitsPerSample: number) => tiffFile({ pages: [{ width: 120, height: 80, samplesPerPixel: 1, bitsPerSample,
      samples: (x: number) => [x < 60 ? 0 : Math.round((2 ** bitsPerSample - 1) / 2)] }] });
    const greys = await decoded(halfGrey(8), 64, 0, linear);
    assertQuarters(greys, { topLeft: [0, 0, 0], topRight: [188, 188, 188], bottomLeft: [0, 0, 0], bottomRight: [188, 188, 188] }, 1, 'grey');
    // Not a band of 16 bits, stretched, whose values are no longer the file's.
    const band = await decoded(halfGrey(16), 64, 0, linear);
    assertQuarters(band, { topLeft: [0, 0, 0], topRight: [255, 255, 255], bottomLeft: [0, 0, 0], bottomRight: [255, 255, 255] }, 1, 'band');
    // Nor a conversion of other colors than the image's.
    const cmykOfGrey = await decoded(halfGrey(8), 64, 0, cmyk);
    assertQuarters(cmykOfGrey, { topLeft: [0, 0, 0], topRight: [128, 128, 128], bottomLeft: [0, 0, 0], bottomRight: [128, 128, 128] }, 1, 'grey with CMYK');
  });

  it('converts CMYK without a profile pixel by pixel before it averages the colors, as before profiles were applied', async () => {
    // A pixel of cyan and one of black in one pixel of the thumbnail: dark cyan, their colors averaged; their inks
    // averaged would make (64, 128, 128).
    const image = await decoded(tiffFile({ pages: [{ width: 2, height: 1, samplesPerPixel: 4, photometric: 5,
      samples: (x: number) => x === 0 ? [255, 0, 0, 0] : [0, 0, 0, 255] }] }), 1);
    assert.deepStrictEqual([...image.rgba.subarray(0, 3)], [0, 128, 128]);
  });

  it('tells the colors of an ICC profile that describes what it decodes of each image', async () => {
    const imageOf = async (spec: Record<string, unknown>) => {
      const file = path.join(folder, 'colors.tif');
      fs.writeFileSync(file, tiffFile({ pages: [{ width: 16, height: 16, samples: () => [0, 0, 0, 0], ...spec }] }));
      const handle = await fs.promises.open(file, 'r');
      try {
        return (await readTiffStructure(handle)).images[0];
      } finally {
        await handle.close();
      }
    };
    for (const [spec, colorSpace] of [
      [{}, 'RGB '], [{ bitsPerSample: 16 }, 'RGB '], [{ planar: true }, 'RGB '], [{ compression: 'jpeg' }, 'RGB '],
      [{ samplesPerPixel: 1, photometric: 3, bitsPerSample: 4, colorMap: Array(48).fill(0) }, 'RGB '],
      [{ samplesPerPixel: 4, photometric: 5 }, 'CMYK'],
      [{ samplesPerPixel: 1 }, 'GRAY'], [{ samplesPerPixel: 1, bitsPerSample: 1 }, 'GRAY'], [{ samplesPerPixel: 1, photometric: 0 }, 'GRAY'],
      [{ samplesPerPixel: 1, bitsPerSample: 16 }, undefined], [{ samplesPerPixel: 1, bitsPerSample: 12 }, undefined],
      [{ samplesPerPixel: 1, sampleFormat: 2 }, undefined],
    ] as const)
      assert.strictEqual(profileColorSpaceOf(await imageOf(spec)), colorSpace, JSON.stringify(spec));
  });

  it('takes the bits of each byte from the lowest where FillOrder says so, as some fax software writes them, compressed or not', async () => {
    // Eight pixels of black and white in a byte, of which only the first is white.
    for (const compression of ['none', 'lzw'] as const) {
      const image = await decoded(tiffFile({ pages: [{ width: 8, height: 1, samplesPerPixel: 1, bitsPerSample: 1, compression, fillOrder: 2,
        samples: (x: number) => [x === 0 ? 1 : 0] }] }), 8);
      assert.deepStrictEqual(Array.from({ length: 8 }, (_, x) => image.rgba[x * 4]), [255, 0, 0, 0, 0, 0, 0, 0], compression);
    }
    assertQuarters(await decoded(tiffFile({ pages: [{ width: 120, height: 80, samples: quarters(120, 80), compression: 'deflate', fillOrder: 2 }] })),
      colors, 1, '8-bit RGB');
  });

  it('decodes signed grey of 4 and 8 bits within their ranges, where white is zero too', async () => {
    // The lowest and the highest values of each: black and white, or white and black where white is zero.
    for (const [bits, lowest, highest] of [[4, -8, 7], [8, -128, 127]] as const)
      for (const photometric of [1, 0]) {
        const image = await decoded(tiffFile({ pages: [{ width: 2, height: 1, samplesPerPixel: 1, bitsPerSample: bits, sampleFormat: 2, photometric,
          samples: (x: number) => [x === 0 ? lowest : highest] }] }), 2);
        assert.deepStrictEqual([image.rgba[0], image.rgba[4]], photometric === 1 ? [0, 255] : [255, 0], JSON.stringify({ bits, photometric }));
      }
  });

  it('decodes a row wider than it reads into numbers at once, of 80,000 pixels of black and white', async () => {
    // White to the 66,000th pixel, past the first part of 65,536, where a column of the thumbnail ends: 330 of 400.
    const image = await decoded(tiffFile({ pages: [{ width: 80_000, height: 2, samplesPerPixel: 1, bitsPerSample: 1,
      samples: (x: number) => [x < 66_000 ? 1 : 0] }] }), 400);
    assert.deepStrictEqual([image.width, image.height], [400, 1]);
    const greys = Array.from({ length: 400 }, (_, x) => image.rgba[x * 4]);
    assert.deepStrictEqual([greys.slice(0, 330).every(grey => grey === 255), greys.slice(330).every(grey => grey === 0)], [true, true]);
  });

  it('stretches a band of 12 bits whose values are signed, from below zero to above', async () => {
    // -2 on the left and 2 on the right, which are 4094 and 2 unsigned.
    const image = await decoded(tiffFile({ pages: [{ width: 64, height: 16, samplesPerPixel: 1, bitsPerSample: 12, sampleFormat: 2,
      samples: (x: number) => [x < 32 ? -2 : 2] }] }), 64);
    assert(image.rgba[0] < image.rgba[63 * 4], `left ${image.rgba[0]}, right ${image.rgba[63 * 4]}`);
  });

  it('stretches a band of 16 or 12 bits from its 1st to its 99th percentile, as a drone\'s camera of heat writes values in a narrow range', async () => {
    // Values of a field from 7,647 to 7,907, as a camera of heat wrote them, which show as one grey unstretched.
    const field = (x: number, y: number) => [7647 + Math.round(260 * ((x + y) % 40) / 39)];
    for (const [bits, littleEndian, signed] of [[16, true, false], [16, false, false], [12, true, false], [16, true, true]] as const) {
      const image = await decoded(tiffFile({ littleEndian, pages: [{ width: 160, height: 120, samplesPerPixel: 1, bitsPerSample: bits,
        sampleFormat: signed ? 2 : 1, samples: (x: number, y: number) => [bits === 12 ? field(x, y)[0] >> 2 : field(x, y)[0] - (signed ? 9000 : 0)] }] }), 160);
      const greys = Array.from({ length: image.width * image.height }, (_, pixel) => image.rgba[pixel * 4]);
      const what = JSON.stringify({ bits, littleEndian, signed });
      assert(Math.min(...greys) <= 5 && Math.max(...greys) >= 250, `${what}: ${Math.min(...greys)} to ${Math.max(...greys)}`);
    }
  });

  it('keeps the shape of the image, and does not enlarge a small one', async () => {
    const tall = await decoded(tiffFile({ pages: [{ width: 30, height: 900, samples: quarters(30, 900), rowsPerStrip: 900 }] }), 400);
    assert.deepStrictEqual([tall.width, tall.height], [13, 400]);
    const small = await decoded(tiffFile({ pages: [{ width: 30, height: 20, samples: quarters(30, 20) }] }), 400);
    assert.deepStrictEqual([small.width, small.height], [30, 20]);
    assertQuarters(small, colors, 0, 'small');
  });

  /** An image of 8-bit RGB in one strip without compression, of the size given, which `read` gives the bytes of. */
  const oneStrip = (width: number, height: number, byteCount = width * height * 3): TiffImage => ({
    kind: 'first', width, height, bitsPerSample: 8, samplesPerPixel: 3, sampleFormat: 1, compression: 1, photometric: 2,
    planar: 1, predictor: 1, fillOrder: 1, subfileType: 0, tiled: false, blockWidth: width, blockHeight: height, offsets: [1000],
    byteCounts: [byteCount],
  });

  it('reads a strip without compression 8 MB at a time, so that one of any size is decoded, as one of 288 MB', async () => {
    const reads: [number, number][] = [];
    // Grey 200 in the top half and 50 below, as the bytes of the file say.
    const readOf = (width: number, height: number) => async (offset: number, length: number) => {
      reads.push([offset, length]);
      const bytes = new Uint8Array(length);
      for (let at = 0; at < length; at++) bytes[at] = (offset - 1000 + at) / (width * 3) < height / 2 ? 200 : 50;
      return bytes;
    };
    const twelve = await decodeTiffImage(readOf(4000, 1000), oneStrip(4000, 1000), true, 400);
    assert.deepStrictEqual(reads, [[1000, 699 * 12_000], [1000 + 699 * 12_000, 301 * 12_000]]);
    assert.deepStrictEqual([twelve.width, twelve.height, twelve.rgba[0], twelve.rgba[(twelve.height - 1) * twelve.width * 4]], [400, 100, 200, 50]);

    reads.length = 0;
    const large = await decodeTiffImage(readOf(12_000, 8000), oneStrip(12_000, 8000), true, 400);
    assert.deepStrictEqual([large.width, large.height], [400, 267]);
    assert(reads.every(([, length]) => length <= 8 * 1024 * 1024), 'no read of more than 8 MB');
    assert.strictEqual(reads.reduce((sum, [, length]) => sum + length, 0), 12_000 * 8000 * 3);
  });

  it('reads a strip without compression within the bytes that it is said to have, and takes the rest as black', async () => {
    const reads: [number, number][] = [];
    const read = async (offset: number, length: number) => {
      reads.push([offset, length]);
      return new Uint8Array(length).fill(200);
    };
    // A strip of 100 rows of 30 pixels said to have the bytes of 40 rows.
    const image = await decodeTiffImage(read, oneStrip(30, 100, 40 * 90), true, 100);
    assert.deepStrictEqual(reads, [[1000, 40 * 90]]);
    assert.deepStrictEqual([image.rgba[0], image.rgba[(99 * 30) * 4]], [200, 0]);
  });

  it('decodes a tile that the file leaves out, as GDAL does one of zeros, to black, and rejects data that do not decompress', async () => {
    const bytes = tiffFile({ pages: [{ width: 64, height: 64, samples: () => [200, 200, 200], tile: 32, compression: 'deflate' }] });
    const file = path.join(folder, 'sparse.tif');
    // Zeros after the file, which are neither zlib's data nor raw Deflate's: a stored block of zeros says lengths that
    // do not match.
    fs.writeFileSync(file, Buffer.concat([bytes, Buffer.alloc(64)]));
    const handle = await fs.promises.open(file, 'r');
    try {
      const structure = await readTiffStructure(handle);
      const image = structure.images[0];
      const sparse = { ...image, offsets: [0, ...image.offsets.slice(1)], byteCounts: [0, ...image.byteCounts.slice(1)] };
      const read = (offset: number, length: number) => readAt(handle, offset, length);
      const decodedSparse = await decodeTiffImage(read, sparse, true, 64);
      assert.deepStrictEqual(colorIn(decodedSparse, 'topLeft'), [0, 0, 0]);
      assert.deepStrictEqual(colorIn(decodedSparse, 'bottomRight'), [200, 200, 200]);

      const broken = { ...image, offsets: image.offsets.map(() => bytes.length), byteCounts: image.byteCounts.map(() => 64) };
      await assert.rejects(decodeTiffImage(read, broken, true, 64));
      const pastTheEnd = { ...image, byteCounts: image.byteCounts.map(() => 1_000_000) };
      await assert.rejects(decodeTiffImage(read, pastTheEnd, true, 64));
    } finally {
      await handle.close();
    }
  });
});
