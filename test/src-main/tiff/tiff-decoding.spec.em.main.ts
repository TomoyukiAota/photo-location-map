import assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { decodeTiffImage, type DecodedTiffImage } from '../../../src-main/tiff/tiff-decoding.js';
import { readAt, readTiffStructure } from '../../../src-main/tiff/tiff-file.js';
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
    assert(actual.every((value, index) => Math.abs(value - expected[quarter][index]) <= tolerance),
      `${what}, ${quarter}: ${actual} against ${expected[quarter]}`);
  }
}

describe('Decoding an image of a TIFF file for its thumbnail (in main process)', () => {
  let folder: string;
  beforeEach(() => { folder = fs.mkdtempSync(path.join(os.tmpdir(), 'plm-tiff-decoding-')); });
  afterEach(() => fs.rmSync(folder, { recursive: true, force: true }));

  /** The first image of the file decoded at `longerSide`, through the file, as the utility process reads it. */
  async function decoded(bytes: Uint8Array, longerSide = 64, imageIndex = 0): Promise<DecodedTiffImage> {
    const file = path.join(folder, 'a.tif');
    fs.writeFileSync(file, bytes);
    const handle = await fs.promises.open(file, 'r');
    try {
      const structure = await readTiffStructure(handle);
      return await decodeTiffImage((offset, length) => readAt(handle, offset, length), structure.images[imageIndex], structure.littleEndian, longerSide);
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

  it('keeps the shape of the image, does not enlarge a small one, and takes a strip without compression a part at a time', async () => {
    const tall = await decoded(tiffFile({ pages: [{ width: 30, height: 900, samples: quarters(30, 900), rowsPerStrip: 900 }] }), 400);
    assert.deepStrictEqual([tall.width, tall.height], [13, 400]);
    const small = await decoded(tiffFile({ pages: [{ width: 30, height: 20, samples: quarters(30, 20) }] }), 400);
    assert.deepStrictEqual([small.width, small.height], [30, 20]);
    assertQuarters(small, colors, 0, 'small');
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
