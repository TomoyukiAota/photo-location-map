import assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { exifThumbnailOf, isDecodable, readTiffStructure, sourceForThumbnail, tiffExifThumbnail, type TiffStructure }
  from '../../../src-main/tiff/tiff-file.js';
import { jpegOfColor, tiffFile } from '../../test-util/tiff-file.mjs';

/** An image of one grey, as the test-util writes it, with what else `extra` says. */
const grey = (width: number, height: number, extra: Record<string, unknown> = {}) =>
  ({ width, height, samples: () => [128, 128, 128], ...extra });

/** The entries of the first directory of a little-endian TIFF file, by tag, as where each entry is. */
function firstDirectoryEntries(bytes: Buffer): { directory: number, entries: Map<number, number>, nextAt: number } {
  const directory = bytes.readUInt32LE(4);
  const count = bytes.readUInt16LE(directory);
  const entries = new Map<number, number>();
  for (let index = 0; index < count; index++)
    entries.set(bytes.readUInt16LE(directory + 2 + 12 * index), directory + 2 + 12 * index);
  return { directory, entries, nextAt: directory + 2 + 12 * count };
}

/** The file, with its first image's size in its directory said to be `width` × `height`, as a broken one could. */
function withFirstImageSaidToBe(bytes: Buffer, width: number, height: number): Buffer {
  const copy = Buffer.from(bytes);
  const { entries } = firstDirectoryEntries(copy);
  copy.writeUInt32LE(width, entries.get(256) + 8);
  copy.writeUInt32LE(height, entries.get(257) + 8);
  return copy;
}

describe('The structure of a TIFF file for its thumbnail (in main process)', () => {
  let folder: string;
  beforeEach(() => { folder = fs.mkdtempSync(path.join(os.tmpdir(), 'plm-tiff-file-')); });
  afterEach(() => fs.rmSync(folder, { recursive: true, force: true }));

  let files = 0;
  const write = (bytes: Uint8Array) => {
    const file = path.join(folder, `${files++}.tif`);
    fs.writeFileSync(file, bytes);
    return file;
  };
  async function structureOf(bytes: Uint8Array): Promise<TiffStructure | null> {
    const handle = await fs.promises.open(write(bytes), 'r');
    try {
      return await readTiffStructure(handle);
    } finally {
      await handle.close();
    }
  }

  it('reads the pages and the images of their SubIFDs, in their order, with the first page\'s orientation, in either byte order and in BigTIFF', async () => {
    for (const layout of [{}, { littleEndian: false }, { bigTiff: true }]) {
      const structure = await structureOf(tiffFile({
        ...layout, orientation: 6,
        pages: [grey(400, 300, { compression: 'lzw', predictor: true, rowsPerStrip: 7 }), grey(100, 75, { subfileType: 1, tile: 16 })],
        subIfds: [grey(200, 150, { subfileType: 1, compression: 'deflate' })],
      }));
      assert.strictEqual(structure.littleEndian, layout.littleEndian ?? true);
      assert.strictEqual(structure.orientation, 6);
      assert.deepStrictEqual(structure.images.map(image => [image.kind, image.width, image.height, image.subfileType]),
        [['first', 400, 300, 0], ['sub', 200, 150, 1], ['page', 100, 75, 1]]);
      const [first, sub, page] = structure.images;
      assert.deepStrictEqual([first.compression, first.predictor, first.tiled, first.blockHeight, first.offsets.length], [5, 2, false, 7, 43]);
      assert.deepStrictEqual([sub.compression, sub.blockHeight, sub.offsets.length], [8, 150, 1]);
      assert.deepStrictEqual([page.tiled, page.blockWidth, page.blockHeight, page.offsets.length], [true, 16, 16, 35]);
    }
  });

  it('finds Photoshop\'s thumbnail and the JPEG that an IFD1 points to as EXIF puts one, and the JPEG that a place shows as the thumbnail that the file holds', async () => {
    const photoshop = jpegOfColor(160, 120, [200, 30, 30]);
    const withPhotoshop = await structureOf(tiffFile({ photoshopThumbnail: photoshop, pages: [grey(400, 300)] }));
    assert.deepStrictEqual(withPhotoshop.jpegs.map(({ width, height, length, role }) => ({ width, height, length, role })),
      [{ width: 160, height: 120, length: photoshop.length, role: 'thumbnail' }]);
    assert.strictEqual(exifThumbnailOf(withPhotoshop), withPhotoshop.jpegs[0]);

    const exif = jpegOfColor(160, 107, [30, 200, 30]);
    const withExif = await structureOf(tiffFile({ exifThumbnail: exif, pages: [grey(600, 400)] }));
    assert.deepStrictEqual(withExif.jpegs.map(({ width, height, role }) => ({ width, height, role })), [{ width: 160, height: 107, role: 'thumbnail' }]);
    // The directory of the thumbnail describes no image.
    assert.deepStrictEqual(withExif.images.map(image => image.kind), ['first']);

    // A JPEG larger than a thumbnail, as a preview of 1,280 pixels, is not shown as the thumbnail that the file holds.
    const large = await structureOf(tiffFile({ photoshopThumbnail: jpegOfColor(1280, 960, [0, 0, 0]), pages: [grey(400, 300)] }));
    assert.strictEqual(large.jpegs.length, 1);
    assert.strictEqual(exifThumbnailOf(large), undefined);
    assert.strictEqual(exifThumbnailOf(await structureOf(tiffFile({ pages: [grey(400, 300)] }))), undefined);
  });

  it('reads the thumbnail that the file holds, and nothing of a file that is not TIFF, whatever its name', async () => {
    const photoshop = jpegOfColor(160, 120, [200, 30, 30]);
    assert.deepStrictEqual(await tiffExifThumbnail(write(tiffFile({ photoshopThumbnail: photoshop, pages: [grey(40, 30)] }))), photoshop);
    assert.strictEqual(await tiffExifThumbnail(write(tiffFile({ pages: [grey(40, 30)] }))), undefined);
    assert.strictEqual(await tiffExifThumbnail(write(jpegOfColor(40, 30, [0, 0, 0]))), null);
  });

  it('makes the thumbnail at High quality of the smallest image as large as it, and at Fast of a reduced copy that the file holds', async () => {
    const structure = await structureOf(tiffFile({
      pages: [grey(2000, 1500), grey(1000, 750, { subfileType: 1 }), grey(500, 375, { subfileType: 1 }), grey(250, 188, { subfileType: 1 })],
    }));
    const chosen = (longerSide: number, quality: 'high' | 'fast') => {
      const source = sourceForThumbnail(structure, longerSide, quality);
      return source.kind === 'image' ? `${source.image.width}x${source.image.height}` : source.kind;
    };
    assert.strictEqual(chosen(400, 'high'), '500x375');
    assert.strictEqual(chosen(600, 'high'), '1000x750');
    assert.strictEqual(chosen(2000, 'high'), '2000x1500');
    assert.strictEqual(chosen(400, 'fast'), '500x375');

    // At Fast, the largest of the reduced copies where none is as large as the thumbnail; the first page where the
    // file holds none.
    const small = await structureOf(tiffFile({ pages: [grey(2000, 1500), grey(250, 188, { subfileType: 1 })] }));
    assert.deepStrictEqual(sourceForThumbnail(small, 400, 'fast').kind === 'image' && sourceForThumbnail(small, 400, 'fast'),
      { kind: 'image', image: small.images[1] });
    const alone = await structureOf(tiffFile({ pages: [grey(2000, 1500)] }));
    assert.deepStrictEqual(sourceForThumbnail(alone, 400, 'fast'), { kind: 'image', image: alone.images[0] });

    // Not a page of another shape, as of a document of pages, nor a page that is not said to be a reduced copy.
    const pages = await structureOf(tiffFile({ pages: [grey(2000, 1500), grey(500, 500, { subfileType: 1 }), grey(500, 375)] }));
    assert.deepStrictEqual(sourceForThumbnail(pages, 400, 'high'), { kind: 'image', image: pages.images[0] });
  });

  it('prefers a JPEG of the file to an image of its size, but not the one shown as the thumbnail that the file holds', async () => {
    const structure = await structureOf(tiffFile({
      photoshopThumbnail: jpegOfColor(160, 120, [200, 30, 30]),
      exifThumbnail: jpegOfColor(640, 480, [30, 200, 30]),
      pages: [grey(1600, 1200), grey(640, 480, { subfileType: 1 })],
    }));
    // The JPEG of 640 pixels is the thumbnail that the file holds: the page made one as it could not show that one.
    assert.deepStrictEqual(exifThumbnailOf(structure), structure.jpegs.find(jpeg => jpeg.width === 640));
    assert.deepStrictEqual(sourceForThumbnail(structure, 400, 'high'), { kind: 'image', image: structure.images[1] });
    assert.deepStrictEqual(sourceForThumbnail(structure, 100, 'high'), { kind: 'jpeg', jpeg: structure.jpegs.find(jpeg => jpeg.width === 160) });
  });

  it('makes no thumbnail of an image larger than 500 megapixels without a reduced copy, nor of one that it does not decode', async () => {
    const huge = await structureOf(withFirstImageSaidToBe(tiffFile({ pages: [grey(16, 16)] }), 30_000, 20_000));
    assert.strictEqual(huge.images[0].width, 30_000);
    assert.strictEqual(sourceForThumbnail(huge, 400, 'high'), null);
    const hugeWithCopy = await structureOf(withFirstImageSaidToBe(tiffFile({ pages: [grey(16, 16), grey(600, 400, { subfileType: 1 })] }), 30_000, 20_000));
    assert.deepStrictEqual(sourceForThumbnail(hugeWithCopy, 400, 'high'), { kind: 'image', image: hugeWithCopy.images[1] });

    const image = (await structureOf(tiffFile({ pages: [grey(16, 16)] }))).images[0];
    assert.strictEqual(isDecodable(image), true);
    for (const unsupported of [{ sampleFormat: 3 }, { compression: 4 }, { compression: 6 }, { photometric: 8 }, { predictor: 3 },
      { bitsPerSample: 32 }, { photometric: 3, colorMap: undefined }, { sampleFormat: 2, photometric: 2 }])
      assert.strictEqual(isDecodable({ ...image, ...unsupported }), false, JSON.stringify(unsupported));
    const floats = await structureOf(tiffFile({ pages: [grey(16, 16, { samplesPerPixel: 1, bitsPerSample: 16, sampleFormat: 3, samples: () => [0] })] }));
    assert.strictEqual(sourceForThumbnail(floats, 400, 'high'), null);
  });

  it('gives null for a file that is not TIFF, one cut short, and reads no directory twice when they link in a loop', async () => {
    assert.strictEqual(await structureOf(jpegOfColor(16, 16, [0, 0, 0])), null);
    assert.strictEqual(await structureOf(Buffer.from('II*\0')), null);
    const bytes = tiffFile({ pages: [grey(64, 64)] });
    // The directories come after the pixels.
    assert.strictEqual(await structureOf(bytes.subarray(0, firstDirectoryEntries(bytes).directory + 20)), null);

    const loop = Buffer.from(bytes);
    const { directory, nextAt } = firstDirectoryEntries(loop);
    loop.writeUInt32LE(directory, nextAt);
    assert.deepStrictEqual((await structureOf(loop)).images.map(image => image.kind), ['first']);
  });
});
