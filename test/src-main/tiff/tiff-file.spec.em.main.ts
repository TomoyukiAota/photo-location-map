import assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import type { GeoLocation } from '../../../src-main/tiff/geotiff-location.js';
import { maxIccProfileBytes } from '../../../src-main/tiff/icc-profile.js';
import { managedExifr } from '../../../electron-util/managed-exifr.js';
import { exifOutputOf } from '../../../src-main/exif/exif-output.js';
import { exifrOptions } from '../../../src-main/exif/exifr-options.js';
import { exifThumbnailOf, isDecodable, readTiffStructure, sourceForThumbnail, tiffExif, tiffExifOfBlocks, tiffExifThumbnail,
  tiffGeoLocation, type TiffStructure } from '../../../src-main/tiff/tiff-file.js';
import { rgbIccProfile, srgbColorants } from '../../test-util/icc-profile.mjs';
import { geoTiffAsGdalWrites, jpegOfColor, multispectralBand, tiffFile } from '../../test-util/tiff-file.mjs';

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

  it('finds where the first page\'s ICC profile is, in either byte order and in BigTIFF, without reading it', async () => {
    const profile = rgbIccProfile(srgbColorants);
    for (const layout of [{}, { littleEndian: false }, { bigTiff: true }]) {
      const bytes = tiffFile({ ...layout, iccProfile: profile, pages: [grey(64, 48), grey(32, 24, { subfileType: 1 })] });
      const { iccProfile } = await structureOf(bytes);
      assert.deepStrictEqual(bytes.subarray(iccProfile.offset, iccProfile.offset + iccProfile.length), profile, JSON.stringify(layout));
    }
    assert.strictEqual((await structureOf(tiffFile({ pages: [grey(64, 48)] }))).iccProfile, undefined);
  });

  it('takes no ICC profile past the end of the file, larger than a JPEG holds, or of another type than UNDEFINED or BYTE', async () => {
    const bytes = tiffFile({ iccProfile: rgbIccProfile(srgbColorants), pages: [grey(64, 48)] });
    const at = firstDirectoryEntries(bytes).entries.get(34675);
    const changed = (change: (copy: Buffer) => void) => {
      const copy = Buffer.from(bytes);
      change(copy);
      return copy;
    };
    assert.notStrictEqual((await structureOf(changed(copy => copy.writeUInt16LE(1, at + 2)))).iccProfile, undefined, 'BYTE');
    assert.strictEqual((await structureOf(changed(copy => copy.writeUInt16LE(3, at + 2)))).iccProfile, undefined, 'SHORT');
    assert.strictEqual((await structureOf(changed(copy => copy.writeUInt32LE(bytes.length - 100, at + 8)))).iccProfile, undefined, 'past the end');
    // In a file large enough to hold it.
    const file = write(changed(copy => copy.writeUInt32LE(maxIccProfileBytes + 1, at + 4)));
    fs.truncateSync(file, maxIccProfileBytes + 2 * bytes.length);
    const handle = await fs.promises.open(file, 'r');
    try {
      assert.strictEqual((await readTiffStructure(handle)).iccProfile, undefined, 'larger than a JPEG holds');
    } finally {
      await handle.close();
    }
  });

  it('leaves out the ICC profile, rather than the file, where its entry\'s count or offset is past what a number holds, as of a broken BigTIFF file', async () => {
    const bytes = tiffFile({ bigTiff: true, iccProfile: rgbIccProfile(srgbColorants), pages: [grey(64, 48)] });
    // BigTIFF's first directory: its count of 8 bytes, then entries of 20, each a tag, a type, a count and an offset.
    const directory = Number(bytes.readBigUInt64LE(8));
    const entryOf = (tag: number) => Array.from({ length: Number(bytes.readBigUInt64LE(directory)) }, (_, index) => directory + 8 + 20 * index)
      .find(at => bytes.readUInt16LE(at) === tag);
    const broken = (tag: number, field: number) => {
      const copy = Buffer.from(bytes);
      copy.writeBigUInt64LE(2n ** 53n, entryOf(tag) + field);
      return copy;
    };
    for (const field of [4, 12]) {
      const structure = await structureOf(broken(34675, field));
      assert.deepStrictEqual([structure.images.length, structure.iccProfile], [1, undefined], `the profile's ${field === 4 ? 'count' : 'offset'}`);
    }
    // The strips' offsets, which the image needs, as before.
    assert.strictEqual(await structureOf(broken(273, 4)), null);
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

  it('makes the thumbnail of the smallest image as large as it, a reduced copy where the file holds one, or else of the largest', async () => {
    const structure = await structureOf(tiffFile({
      pages: [grey(2000, 1500), grey(1000, 750, { subfileType: 1 }), grey(500, 375, { subfileType: 1 }), grey(250, 188, { subfileType: 1 })],
    }));
    const chosen = (longerSide: number) => {
      const source = sourceForThumbnail(structure, longerSide);
      return source.kind === 'image' ? `${source.image.width}x${source.image.height}` : source.kind;
    };
    assert.strictEqual(chosen(400), '500x375');
    assert.strictEqual(chosen(600), '1000x750');
    assert.strictEqual(chosen(2000), '2000x1500');
    assert.strictEqual(chosen(3000), '2000x1500');

    // The first page where no reduced copy is as large as the thumbnail, so that the cache's thumbnail of a size is
    // the same at either quality.
    const small = await structureOf(tiffFile({ pages: [grey(2000, 1500), grey(250, 188, { subfileType: 1 })] }));
    assert.deepStrictEqual(sourceForThumbnail(small, 400), { kind: 'image', image: small.images[0] });

    // Not a page of another shape, as of a document of pages, nor a page that is not said to be a reduced copy.
    const pages = await structureOf(tiffFile({ pages: [grey(2000, 1500), grey(500, 500, { subfileType: 1 }), grey(500, 375)] }));
    assert.deepStrictEqual(sourceForThumbnail(pages, 400), { kind: 'image', image: pages.images[0] });

    // An image of the SubIFDs of the first page's shape is a reduced copy, whether or not NewSubfileType says so.
    const subIfd = await structureOf(tiffFile({ pages: [grey(2000, 1500)], subIfds: [grey(600, 450)] }));
    assert.deepStrictEqual(sourceForThumbnail(subIfd, 400), { kind: 'image', image: subIfd.images[1] });
    // Not one of another page's SubIFDs, which shows that page, flagged as a reduced copy or not.
    const ofAnotherPage = await structureOf(tiffFile({
      pages: [grey(2000, 1500), grey(1200, 900, { subIfds: [grey(600, 450), grey(400, 300, { subfileType: 1 })] })],
    }));
    assert.deepStrictEqual(ofAnotherPage.images.map(image => [image.kind, image.width]),
      [['first', 2000], ['page', 1200], ['subOfPage', 600], ['subOfPage', 400]]);
    assert.deepStrictEqual(sourceForThumbnail(ofAnotherPage, 400), { kind: 'image', image: ofAnotherPage.images[0] });
  });

  it('leaves out the JPEG of another page, which shows another picture', async () => {
    const structure = await structureOf(tiffFile({
      pages: [grey(800, 600), grey(600, 450, { jpegInterchange: jpegOfColor(600, 450, [0, 0, 0]) })],
    }));
    assert.strictEqual(structure.jpegs.length, 1);
    assert.strictEqual(exifThumbnailOf(structure), undefined);
    assert.deepStrictEqual(sourceForThumbnail(structure, 400), { kind: 'image', image: structure.images[0] });

    // Nor one of another page's SubIFDs, which shows that page, though its directory describes no image.
    const ofSubIfd = await structureOf(tiffFile({
      pages: [grey(2000, 1500), grey(1200, 900, { subIfds: [grey(600, 450, { withoutStrips: true, jpegInterchange: jpegOfColor(600, 450, [0, 0, 0]) })] })],
    }));
    assert.deepStrictEqual(ofSubIfd.jpegs, []);
    assert.strictEqual(exifThumbnailOf(ofSubIfd), undefined);
    assert.deepStrictEqual(sourceForThumbnail(ofSubIfd, 400), { kind: 'image', image: ofSubIfd.images[0] });
    // One of the first page's SubIFDs is the file's, as one of an IFD1.
    const ofFirstSubIfd = await structureOf(tiffFile({
      pages: [grey(2000, 1500)], subIfds: [grey(160, 120, { withoutStrips: true, jpegInterchange: jpegOfColor(160, 120, [0, 0, 0]) })],
    }));
    assert.strictEqual(exifThumbnailOf(ofFirstSubIfd), ofFirstSubIfd.jpegs[0]);
  });

  it('takes no other image for the photo where the first directory describes none that can be read', async () => {
    for (const file of [
      { pages: [grey(2000, 1500, { withoutStrips: true }), grey(1000, 750, { subfileType: 1, jpegInterchange: jpegOfColor(160, 120, [0, 0, 0]) })] },
      { pages: [grey(2000, 1500, { withoutStrips: true })], subIfds: [grey(1000, 750, { subfileType: 1 })] },
    ]) {
      const structure = await structureOf(tiffFile(file));
      assert.deepStrictEqual(structure.images.map(image => image.kind), [file.subIfds ? 'sub' : 'page']);
      assert.strictEqual(sourceForThumbnail(structure, 400), null);
      assert.strictEqual(exifThumbnailOf(structure), undefined);
    }
  });

  it('prefers a JPEG of the file to an image of its size, but not the one shown as the thumbnail that the file holds', async () => {
    const structure = await structureOf(tiffFile({
      photoshopThumbnail: jpegOfColor(160, 120, [200, 30, 30]),
      exifThumbnail: jpegOfColor(640, 480, [30, 200, 30]),
      pages: [grey(1600, 1200), grey(640, 480, { subfileType: 1 })],
    }));
    // The JPEG of 640 pixels is the thumbnail that the file holds: the page made one as it could not show that one.
    assert.deepStrictEqual(exifThumbnailOf(structure), structure.jpegs.find(jpeg => jpeg.width === 640));
    assert.deepStrictEqual(sourceForThumbnail(structure, 400), { kind: 'image', image: structure.images[1] });
    assert.deepStrictEqual(sourceForThumbnail(structure, 100), { kind: 'jpeg', jpeg: structure.jpegs.find(jpeg => jpeg.width === 160) });

    // A JPEG as large as the first page, larger than a thumbnail that the file holds, before the first page itself:
    // where it is as large as the thumbnail, and where nothing is.
    const tie = await structureOf(tiffFile({ photoshopThumbnail: jpegOfColor(1280, 960, [0, 0, 0]), pages: [grey(1280, 960)] }));
    assert.strictEqual(exifThumbnailOf(tie), undefined);
    for (const longerSide of [1000, 1600])
      assert.deepStrictEqual(sourceForThumbnail(tie, longerSide), { kind: 'jpeg', jpeg: tie.jpegs[0] }, `${longerSide}`);
  });

  it('makes no thumbnail of an image larger than 500 megapixels without a reduced copy, nor of one that it does not decode', async () => {
    // 16 x 16 pixels in strips of 16 rows, one strip as of 30,000 x 20,000 in strips as tall as they.
    const huge = await structureOf(withFirstImageSaidToBe(tiffFile({ pages: [grey(16, 16, { rowsPerStrip: 20_000 })] }), 30_000, 20_000));
    assert.strictEqual(huge.images[0].width, 30_000);
    assert.strictEqual(sourceForThumbnail(huge, 400), null);
    const withCopy = (copy: number[]) => tiffFile({ pages: [grey(16, 16, { rowsPerStrip: 20_000 }), grey(copy[0], copy[1], { subfileType: 1 })] });
    const hugeWithCopy = await structureOf(withFirstImageSaidToBe(withCopy([600, 400]), 30_000, 20_000));
    assert.deepStrictEqual(sourceForThumbnail(hugeWithCopy, 400), { kind: 'image', image: hugeWithCopy.images[1] });
    // A reduced copy smaller than the thumbnail rather than none.
    const hugeWithSmallCopy = await structureOf(withFirstImageSaidToBe(withCopy([300, 200]), 30_000, 20_000));
    assert.deepStrictEqual(sourceForThumbnail(hugeWithSmallCopy, 400), { kind: 'image', image: hugeWithSmallCopy.images[1] });
    // Nor of one in a strip larger than the decoding holds, 330 MB of Deflate as of 11,000 x 10,000 in one strip: its
    // reduced copy, though smaller than the thumbnail. A strip without compression is read a part at a time.
    const inOneStrip = (compression: string) => withFirstImageSaidToBe(tiffFile({
      pages: [grey(16, 16, { rowsPerStrip: 20_000, compression }), grey(330, 300, { subfileType: 1 })],
    }), 11_000, 10_000);
    const deflated = await structureOf(inOneStrip('deflate'));
    assert.strictEqual(isDecodable(deflated.images[0]), false);
    assert.deepStrictEqual(sourceForThumbnail(deflated, 400), { kind: 'image', image: deflated.images[1] });
    const uncompressed = await structureOf(inOneStrip('none'));
    assert.deepStrictEqual(sourceForThumbnail(uncompressed, 400), { kind: 'image', image: uncompressed.images[0] });

    const image = (await structureOf(tiffFile({ pages: [grey(16, 16)] }))).images[0];
    assert.strictEqual(isDecodable(image), true);
    for (const unsupported of [{ sampleFormat: 3 }, { compression: 4 }, { compression: 6 }, { photometric: 8 }, { predictor: 3 },
      { bitsPerSample: 32 }, { photometric: 3, colorMap: undefined }, { sampleFormat: 2, photometric: 2 }, { fillOrder: 3 }])
      assert.strictEqual(isDecodable({ ...image, ...unsupported }), false, JSON.stringify(unsupported));
    const floats = await structureOf(tiffFile({ pages: [grey(16, 16, { samplesPerPixel: 1, bitsPerSample: 16, sampleFormat: 3, samples: () => [0] })] }));
    assert.strictEqual(sourceForThumbnail(floats, 400), null);
  });

  it('gives null for a file that is not TIFF, one cut short, and reads no directory twice when they link in a loop', async () => {
    assert.strictEqual(await structureOf(jpegOfColor(16, 16, [0, 0, 0])), null);
    assert.strictEqual(await structureOf(Buffer.from('II*\0')), null);
    // BigTIFF's header says that its offsets are of 8 bytes, then 0.
    const bigTiff = tiffFile({ bigTiff: true, pages: [grey(16, 16)] });
    assert.notStrictEqual(await structureOf(bigTiff), null);
    for (const [at, value] of [[4, 4], [6, 1]]) {
      const broken = Buffer.from(bigTiff);
      broken.writeUInt16LE(value, at);
      assert.strictEqual(await structureOf(broken), null, `${at}: ${value}`);
    }
    const bytes = tiffFile({ pages: [grey(64, 64)] });
    // The directories come after the pixels.
    assert.strictEqual(await structureOf(bytes.subarray(0, firstDirectoryEntries(bytes).directory + 20)), null);

    const loop = Buffer.from(bytes);
    const { directory, nextAt } = firstDirectoryEntries(loop);
    loop.writeUInt32LE(directory, nextAt);
    assert.deepStrictEqual((await structureOf(loop)).images.map(image => image.kind), ['first']);
  });

  it('reads at most 32 MB of the values of a file\'s directories, which several directories may share', async () => {
    // Directories of 32,768 x 16,384 pixels in 2,097,152 tiles of 16 x 16, whose offsets and sizes, 8 MB each, are
    // the same 8 MB of zeros of the file: 16 MB to read for each directory, though the file holds 8.
    const tiles = 2048 * 1024;
    const valuesAt = 8, directoriesAt = valuesAt + tiles * 4;
    const fileOf = (directories: number) => {
      const entries = [[256, 4, 1, 32_768], [257, 4, 1, 16_384], [322, 4, 1, 16], [323, 4, 1, 16], [324, 4, tiles, valuesAt], [325, 4, tiles, valuesAt]];
      const directoryBytes = 2 + 12 * entries.length + 4;
      const bytes = Buffer.alloc(directoriesAt + directories * directoryBytes);
      bytes.write('II*\0', 0, 'latin1');
      bytes.writeUInt32LE(directoriesAt, 4);
      for (let index = 0; index < directories; index++) {
        const at = directoriesAt + index * directoryBytes;
        bytes.writeUInt16LE(entries.length, at);
        entries.forEach(([tag, type, count, value], entry) => {
          bytes.writeUInt16LE(tag, at + 2 + 12 * entry);
          bytes.writeUInt16LE(type, at + 4 + 12 * entry);
          bytes.writeUInt32LE(count, at + 6 + 12 * entry);
          bytes.writeUInt32LE(value, at + 10 + 12 * entry);
        });
        bytes.writeUInt32LE(index + 1 < directories ? at + directoryBytes : 0, at + 2 + 12 * entries.length);
      }
      return bytes;
    };
    assert.strictEqual((await structureOf(fileOf(2))).images.length, 2);
    assert.strictEqual(await structureOf(fileOf(3)), null);
  });
});

describe('The texts of a TIFF file\'s EXIF data (in main process)', () => {
  let folder: string;
  beforeEach(() => { folder = fs.mkdtempSync(path.join(os.tmpdir(), 'plm-tiff-texts-')); });
  afterEach(() => fs.rmSync(folder, { recursive: true, force: true }));

  let files = 0;
  const textsOf = async (bytes: Uint8Array) => {
    const file = path.join(folder, `${files++}.tif`);
    fs.writeFileSync(file, bytes);
    const exif = await tiffExif(file);
    return exif && { make: exif.make, dateTimeOriginal: exif.dateTimeOriginal };
  };

  it('reads Make and DateTimeOriginal where their values are, after or before their directories, in either byte order and in BigTIFF', async () => {
    for (const layout of [{}, { valuesBeforeDirectories: true }, { littleEndian: false, valuesBeforeDirectories: true }, { bigTiff: true, valuesBeforeDirectories: true }]) {
      assert.deepStrictEqual(await textsOf(tiffFile({ ...layout, make: 'MicaSense', dateTime: '2022:04:06 18:50:25', pages: [grey(64, 48)] })),
        { make: 'MicaSense', dateTimeOriginal: '2022:04:06 18:50:25' }, JSON.stringify(layout));
    }
    // A make of up to 3 letters, with its NUL, is in its entry.
    assert.deepStrictEqual(await textsOf(tiffFile({ make: 'DJI', pages: [grey(64, 48)] })), { make: 'DJI', dateTimeOriginal: undefined });
    assert.deepStrictEqual(await textsOf(tiffFile({ pages: [grey(64, 48)] })), { make: undefined, dateTimeOriginal: undefined });
    assert.strictEqual(await textsOf(jpegOfColor(16, 16, [0, 0, 0])), null);
  });

  it('gives a text as exifr does, without the NULs that end it and the spaces around it, and none for an empty one', async () => {
    assert.deepStrictEqual(await textsOf(tiffFile({ make: ' Mica\0Sense \0\0', dateTime: ' ', pages: [grey(64, 48)] })),
      { make: 'Mica\0Sense', dateTimeOriginal: undefined });
  });

  it('leaves out a text whose entry is broken, and reads the other', async () => {
    const bytes = tiffFile({ valuesBeforeDirectories: true, make: 'MicaSense', dateTime: '2022:04:06 18:50:25', pages: [grey(64, 48)] });
    const directory = bytes.readUInt32LE(4);
    const makeAt = Array.from({ length: bytes.readUInt16LE(directory) }, (_, index) => directory + 2 + 12 * index)
      .find(at => bytes.readUInt16LE(at) === 0x010f);
    const pastTheEnd = Buffer.from(bytes);
    pastTheEnd.writeUInt32LE(bytes.length - 4, makeAt + 8);
    const tooLong = Buffer.from(bytes);
    tooLong.writeUInt32LE(1025, makeAt + 4);
    for (const broken of [pastTheEnd, tooLong])
      assert.deepStrictEqual(await textsOf(broken), { make: undefined, dateTimeOriginal: '2022:04:06 18:50:25' });
  });
});

describe('Where a GeoTIFF is, by the tags of GeoTIFF of its first page (in main process)', () => {
  let folder: string;
  beforeEach(() => { folder = fs.mkdtempSync(path.join(os.tmpdir(), 'plm-tiff-geo-')); });
  afterEach(() => fs.rmSync(folder, { recursive: true, force: true }));

  let files = 0;
  const locationOf = (bytes: Uint8Array) => {
    const file = path.join(folder, `${files++}.tif`);
    fs.writeFileSync(file, bytes);
    return tiffGeoLocation(file);
  };

  /** Kobe (test/test-resources/actual-photos/Kobe/), where PROJ 9.3 projects it in UTM zone 53N of WGS 84. */
  const kobe = { latitude: 34.688075, longitude: 135.195861 };
  /** The tags of GeoTIFF of an image of 64 × 48 pixels of 50 cm whose centre is at Kobe, in UTM, as GDAL writes them. */
  const kobeInUtm = geoTiffAsGdalWrites({ epsg: 32653, citation: 'WGS 84 / UTM zone 53N', x: 517940.2109702531 - 16, y: 3838470.1080686646 + 12, pixelSize: 0.5 });
  const assertAtKobe = (location: GeoLocation | null | undefined, message: string) => {
    assert(location, `${message}: there is no location.`);
    assert(Math.abs(location.latitude - kobe.latitude) < 1e-8 && Math.abs(location.longitude - kobe.longitude) < 1e-8,
      `${message}: ${JSON.stringify(location)}`);
  };

  it('reads the tags where their values are, after or before their directory, in either byte order and in BigTIFF', async () => {
    for (const layout of [{}, { valuesBeforeDirectories: true }, { littleEndian: false }, { littleEndian: false, valuesBeforeDirectories: true },
      { bigTiff: true }, { bigTiff: true, littleEndian: false }])
      assertAtKobe(await locationOf(tiffFile({ ...layout, geoTiff: kobeInUtm, pages: [grey(64, 48)] })), JSON.stringify(layout));
    // A DOUBLE in its entry, which BigTIFF's entries hold: the prime meridian of a datum defined by its ellipsoid.
    const geographic = { pixelScale: [0.25, 0.25, 0], tiepoints: [0, 0, 0, 135, 35, 0], keys: [[1024, 2], [2048, 32767], [2056, 7019], [2061, [0]]] };
    for (const layout of [{}, { bigTiff: true }])
      assert.deepStrictEqual(await locationOf(tiffFile({ ...layout, geoTiff: geographic, pages: [grey(4, 4)] })), { latitude: 34.5, longitude: 135.5 },
        JSON.stringify(layout));
  });

  it('reads where a GeoTIFF is beside the other tags of its first directory, and leaves them to the reader of the thumbnail, an ICC profile among them', async () => {
    const profile = rgbIccProfile(srgbColorants);
    const bytes = tiffFile({ iccProfile: profile, geoTiff: kobeInUtm, pages: [grey(64, 48)] });
    assertAtKobe(await locationOf(bytes), 'With an ICC profile');
    const file = path.join(folder, `${files++}.tif`);
    fs.writeFileSync(file, bytes);
    const handle = await fs.promises.open(file, 'r');
    try {
      const structure = await readTiffStructure(handle);
      assert.deepStrictEqual([structure.images.length, structure.iccProfile?.length], [1, profile.length]);
    } finally {
      await handle.close();
    }
  });

  it('gives no location for a TIFF file without tags of GeoTIFF, and null for a file that is not TIFF, or whose tags are not in it', async () => {
    assert.strictEqual(await locationOf(tiffFile({ location: kobe, pages: [grey(64, 48)] })), undefined);
    assert.strictEqual(await locationOf(jpegOfColor(16, 16, [0, 0, 0])), null);
    const bytes = tiffFile({ geoTiff: kobeInUtm, pages: [grey(64, 48)] });
    const { entries } = firstDirectoryEntries(bytes);
    bytes.writeUInt32LE(bytes.length - 2, entries.get(34735) + 8);
    assert.strictEqual(await locationOf(bytes), null);
  });

  it('reads a few kilobytes at most of entries that say that they have far more values, as a broken file could', async () => {
    // A second page of 3,000 strips, whose offsets and sizes come after the first page's values, so that the parts of
    // them that are read are in the file.
    const bytes = tiffFile({ geoTiff: kobeInUtm, pages: [grey(64, 48), grey(1, 3000, { rowsPerStrip: 1 })] });
    const { entries } = firstDirectoryEntries(bytes);
    for (const tag of [33922, 34735, 34737])
      bytes.writeUInt32LE(0x7fffffff, entries.get(tag) + 4);
    assertAtKobe(await locationOf(bytes), 'With counts of 2^31 - 1');
  });
});

describe('The EXIF data of a TIFF file, as readExif() gives them (in main process)', () => {
  let folder: string;
  beforeEach(() => { folder = fs.mkdtempSync(path.join(os.tmpdir(), 'plm-tiff-exif-')); });
  afterEach(() => fs.rmSync(folder, { recursive: true, force: true }));

  let files = 0;
  const write = (bytes: Uint8Array) => {
    const file = path.join(folder, `${files++}.tif`);
    fs.writeFileSync(file, bytes);
    return file;
  };
  /** What readExif() gave of the file with exifr, its fields of the photo data cache (src-main/exif/read-exif.ts). */
  const byExifr = async (file: string) => Object.fromEntries(Object.entries(await managedExifr.parse(file, exifrOptions) ?? {})
    .filter(([key]) => ['DateTimeOriginal', 'ExifImageHeight', 'ExifImageWidth', 'latitude', 'longitude', 'Orientation', 'Make'].includes(key)));
  const located = (latitude: number, longitude: number) => ({ location: { latitude, longitude } });

  it('gives what exifr gave of the first directory, the EXIF directory and the GPS directory where exifr read them', async () => {
    const fieldsOfFiles = [
      { make: 'Apple', dateTime: '2019:03:16 17:29:58', orientation: 6, ...located(37.33255833333334, -122.00566111111111) },
      { ...located(-28.006441666666667, 153.42967222222222) },
      { ...located(34.688075, 135.195861), dateTime: '2024:04:01 09:30:00' },
      { orientation: 3, make: 'DJI' },
      { dateTime: '2003:08:30' },
      {},
    ];
    for (const littleEndian of [true, false]) {
      for (const fields of fieldsOfFiles) {
        const file = write(tiffFile({ littleEndian, ...fields, pages: [grey(64, 48)] }));
        assert.deepStrictEqual(exifOutputOf(await tiffExif(file)), await byExifr(file), JSON.stringify({ littleEndian, ...fields }));
      }
    }
  });

  it('gives the date and the make of a band whose values come right before their directories, as MicaSense\'s cameras write them, which exifr left out', async () => {
    const file = write(tiffFile({ valuesBeforeDirectories: true, make: 'MicaSense', dateTime: '2022:04:06 18:50:25', orientation: 1,
      ...located(47.7036143, -122.1414373), pages: [multispectralBand()] }));
    const exif = await tiffExif(file);
    assert.deepStrictEqual({ ...exif, latitude: Math.round(exif.latitude * 1e6), longitude: Math.round(exif.longitude * 1e6) },
      { make: 'MicaSense', orientation: 1, dateTimeOriginal: '2022:04:06 18:50:25', latitude: 47703614, longitude: -122141436 });
    const exifr = await byExifr(file);
    assert.deepStrictEqual([exifr.DateTimeOriginal, exifr.Make], [undefined, undefined], 'exifr 7.1.3 leaves them out.');
  });

  it('gives the location of a file whose directories come after its first 64 KB, with a GPS directory but no EXIF directory, of which exifr gave nothing', async () => {
    const file = write(tiffFile({ ...located(-33.8568, 151.2153), pages: [multispectralBand()] }));
    const { latitude, longitude } = await tiffExif(file);
    assert.deepStrictEqual([Math.round(latitude * 1e4), Math.round(longitude * 1e4)], [-338568, 1512153]);
    assert.deepStrictEqual(await byExifr(file), {}, 'exifr 7.1.3 gives nothing of it.');
  });

  it('gives the EXIF data of a BigTIFF file, of which exifr gave nothing', async () => {
    const file = write(tiffFile({ bigTiff: true, make: 'MicaSense', dateTime: '2022:04:06 18:50:25', orientation: 1,
      ...located(47.7036143, -122.1414373), pages: [multispectralBand()] }));
    const exif = await tiffExif(file);
    assert.deepStrictEqual([exif.make, exif.dateTimeOriginal, exif.orientation, Math.round(exif.latitude * 1e6)],
      ['MicaSense', '2022:04:06 18:50:25', 1, 47703614]);
  });

  it('gives the fields of the other directories where one of them cannot be read, and null for what is not a TIFF file', async () => {
    const bytes = tiffFile({ make: 'MicaSense', dateTime: '2022:04:06 18:50:25', ...located(47.7036143, -122.1414373), pages: [grey(64, 48)] });
    const directory = bytes.readUInt32LE(4);
    const gpsAt = Array.from({ length: bytes.readUInt16LE(directory) }, (_, index) => directory + 2 + 12 * index)
      .find(at => bytes.readUInt16LE(at) === 0x8825);
    const brokenGps = Buffer.from(bytes);
    brokenGps.writeUInt32LE(bytes.length + 100, gpsAt + 8);
    assert.deepStrictEqual(await tiffExif(write(brokenGps)), { make: 'MicaSense', dateTimeOriginal: '2022:04:06 18:50:25' });
    assert.strictEqual(await tiffExif(write(jpegOfColor(16, 16, [0, 0, 0]))), null);
    const brokenFirst = Buffer.from(bytes);
    brokenFirst.writeUInt32LE(bytes.length + 100, 4);
    assert.strictEqual(await tiffExif(write(brokenFirst)), null);
  });

  it('reads the TIFF blocks of a CR3 file from memory, each with its directory first, and nothing of a block that cannot be read', async () => {
    // Canon writes IFD0, the EXIF directory and the GPS directory as TIFF structures of their own (src-main/cr3/).
    const ifd0 = blockOf([{ tag: 0x010f, type: 2, values: 'Canon' }, { tag: 0x0112, type: 3, values: [6] }]);
    const exif = blockOf([{ tag: 0x9003, type: 2, values: '2023:10:27 06:52:37' }, { tag: 0xa002, type: 4, values: [6000] },
      { tag: 0xa003, type: 3, values: [4000] }]);
    const gps = blockOf([{ tag: 1, type: 2, values: 'N' }, { tag: 2, type: 5, values: [[30, 1], [47, 1], [841, 100]] },
      { tag: 3, type: 2, values: 'W' }, { tag: 4, type: 5, values: [[92, 1], [16, 1], [138, 10]] }]);
    const fields = await tiffExifOfBlocks({ ifd0, exif, gps });
    assert.deepStrictEqual(fields, { make: 'Canon', orientation: 6, dateTimeOriginal: '2023:10:27 06:52:37', pixelXDimension: 6000,
      pixelYDimension: 4000, latitude: 30 + 47 / 60 + 8.41 / 3600, longitude: (92 + 16 / 60 + 13.8 / 3600) * -1 });
    const broken = Uint8Array.from([0x49, 0x49, 0x2a, 0x00, 0xff, 0xff, 0x00, 0x00]);
    assert.deepStrictEqual(await tiffExifOfBlocks({ ifd0, exif: broken, gps: broken.subarray(0, 3) }), { make: 'Canon', orientation: 6 });
    assert.deepStrictEqual(await tiffExifOfBlocks({}), {});
  });
});

/** An entry of blockOf: a tag of ASCII (2), SHORT (3), LONG (4) or RATIONAL (5), of a text, numbers or pairs of numbers. */
interface BlockEntry {
  readonly tag: number;
  readonly type: 2 | 3 | 4 | 5;
  readonly values: string | number[] | [number, number][];
}

/** A little-endian TIFF structure in memory whose one directory, first, has `entries`, as a block of a CR3 file does. */
function blockOf(entries: BlockEntry[]): Uint8Array {
  const valuesOf = ({ type, values }: BlockEntry): Buffer => {
    if (type === 2)
      return Buffer.from(`${values as string}\0`, 'latin1');
    const size = { 3: 2, 4: 4, 5: 8 }[type];
    const bytes = Buffer.alloc((values as unknown[]).length * size);
    (values as (number | [number, number])[]).forEach((value, index) => {
      if (type === 3) bytes.writeUInt16LE(value as number, index * 2);
      else if (type === 4) bytes.writeUInt32LE(value as number, index * 4);
      else bytes.writeUInt32LE((value as [number, number])[0], index * 8), bytes.writeUInt32LE((value as [number, number])[1], index * 8 + 4);
    });
    return bytes;
  };
  const directoryEnd = 8 + 2 + 12 * entries.length + 4;
  const parts = entries.map(valuesOf);
  const outside = parts.filter(part => part.length > 4);
  const block = Buffer.alloc(directoryEnd + outside.reduce((sum, part) => sum + part.length, 0));
  block.write('II', 0, 'latin1');
  block.writeUInt16LE(42, 2);
  block.writeUInt32LE(8, 4);
  block.writeUInt16LE(entries.length, 8);
  let valueAt = directoryEnd;
  entries.forEach((entry, index) => {
    const at = 10 + 12 * index, part = parts[index];
    block.writeUInt16LE(entry.tag, at);
    block.writeUInt16LE(entry.type, at + 2);
    block.writeUInt32LE(entry.type === 2 ? part.length : (entry.values as unknown[]).length, at + 4);
    if (part.length <= 4) {
      part.copy(block, at + 8);
    } else {
      block.writeUInt32LE(valueAt, at + 8);
      part.copy(block, valueAt);
      valueAt += part.length;
    }
  });
  return block;
}
