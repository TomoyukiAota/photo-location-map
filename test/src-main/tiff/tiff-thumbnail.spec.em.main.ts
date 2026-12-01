import assert from 'assert';
import * as fs from 'fs';
import jpegJs from 'jpeg-js';
import * as os from 'os';
import * as path from 'path';
import { readShowableIn } from '../../../src-main/file-server/showable-file.js';
import { fileVersionOf, readTiffStructure } from '../../../src-main/tiff/tiff-file.js';
import { readTiffJpegForThumbnail } from '../../../src-main/tiff/tiff-thumbnail.js';
import { decodeToJpeg } from '../../../src-main/tiff/tiff-thumbnail-worker.js';
import { cmykIccProfile, greyIccProfile, inkColors, labOfInks, rgbIccProfile, srgbColorants } from '../../test-util/icc-profile.mjs';
import { jpegOfColor, tiffFile } from '../../test-util/tiff-file.mjs';

/** An image whose left half is red and right half blue, so that a turn or a mirror would show. */
const halves = (width: number) => (x: number) => x < width / 2 ? [220, 40, 40] : [40, 60, 220];

/** The ICC profile that a JPEG holds in its APP2 segments, joined in their order; undefined where it holds none. */
function iccProfileOf(jpeg: Uint8Array): Buffer | undefined {
  const bytes = Buffer.from(jpeg);
  const parts: { number: number, bytes: Buffer }[] = [];
  for (let at = 2; bytes[at + 1] !== 0xda; at += 2 + bytes.readUInt16BE(at + 2)) {
    if (bytes[at + 1] === 0xe2 && bytes.toString('latin1', at + 4, at + 16) === 'ICC_PROFILE\0')
      parts.push({ number: bytes[at + 16], bytes: bytes.subarray(at + 18, at + 2 + bytes.readUInt16BE(at + 2)) });
  }
  return parts.length ? Buffer.concat(parts.sort((a, b) => a.number - b.number).map(part => part.bytes)) : undefined;
}

/** The color at the middle of the left and of the right half of a JPEG, as jpeg-js decodes it, without a profile. */
function halvesOf(jpeg: Uint8Array): number[][] {
  const { width, height, data } = jpegJs.decode(jpeg);
  const at = (x: number) => [...data.subarray((Math.floor(height / 2) * width + x) * 4, (Math.floor(height / 2) * width + x) * 4 + 3)];
  return [at(Math.floor(width / 4)), at(Math.floor(width * 3 / 4))];
}

function assertNear(actual: number[], expected: number[], tolerance: number, what: string) {
  assert(actual.every((value, index) => Math.abs(value - expected[index]) <= tolerance), `${what}: ${actual} against ${expected}`);
}

describe('The JPEG from which the page makes the thumbnail of a TIFF photo (in main process)', () => {
  let folder: string;
  beforeEach(() => { folder = fs.mkdtempSync(path.join(os.tmpdir(), 'plm-tiff-thumbnail-')); });
  afterEach(() => fs.rmSync(folder, { recursive: true, force: true }));

  /** What the page is given for the thumbnail of `longerSide` pixels of the TIFF file at `filePath`, as the main process opens it for the page. */
  const jpegForThumbnailOf = async (filePath: string, longerSide: number) =>
    await readShowableIn(filePath, [folder], file => readTiffJpegForThumbnail(file, longerSide)) ?? null;

  const write = (name: string, bytes: Uint8Array) => {
    const file = path.join(folder, name);
    fs.writeFileSync(file, bytes);
    return file;
  };

  it('is made of the image in a utility process, at the size, as the file stores the pixels, with the file\'s orientation and time', async () => {
    // As ImageIO writes a portrait photo: big-endian, LZW with the predictor, turned by its orientation.
    const file = write('portrait.tif', tiffFile({ littleEndian: false, orientation: 6,
      pages: [{ width: 600, height: 400, samples: halves(600), compression: 'lzw', predictor: true, rowsPerStrip: 10 }] }));
    const jpeg = await jpegForThumbnailOf(file, 400);
    assert.strictEqual(jpeg.orientation, 6);
    assert.strictEqual(jpeg.lastModified, fs.statSync(file).mtime.toISOString());
    const decoded = jpegJs.decode(jpeg.bytes);
    assert.deepStrictEqual([decoded.width, decoded.height], [400, 267]);
    const at = (x: number) => [...decoded.data.subarray((133 * 400 + x) * 4, (133 * 400 + x) * 4 + 3)];
    assert(at(50).every((value, index) => Math.abs(value - [220, 40, 40][index]) <= 8), `left: ${at(50)}`);
    assert(at(350).every((value, index) => Math.abs(value - [40, 60, 220][index]) <= 8), `right: ${at(350)}`);
  });

  it('is a JPEG that the file holds, as it is, where that one is the smallest as large as the size, without the file\'s ICC profile', async () => {
    const preview = jpegOfColor(1280, 960, [30, 200, 30]);
    const file = write('preview.tif', tiffFile({ photoshopThumbnail: preview, iccProfile: rgbIccProfile(srgbColorants, 1.8),
      pages: [{ width: 1600, height: 1200, samples: () => [0, 0, 0], tile: 512, compression: 'deflate' }] }));
    assert.deepStrictEqual(Buffer.from((await jpegForThumbnailOf(file, 400)).bytes), preview);
  });

  it('carries the file\'s ICC profile of RGB, which the page\'s decoder applies, with the pixels as the file stores them, of a reduced copy too', async () => {
    // As Lightroom exports in ProPhoto RGB: of other colorants and gamma than sRGB's.
    const profile = rgbIccProfile({ red: [0.7977, 0.288, 0], green: [0.1352, 0.7119, 0], blue: [0.0313, 0.0001, 0.8249] }, 1.8);
    for (const pages of [
      [{ width: 600, height: 400, samples: halves(600), compression: 'lzw' as const, predictor: true }],
      [{ width: 1600, height: 1200, samples: () => [0, 0, 0] }, { width: 600, height: 450, samples: halves(600), subfileType: 1 }],
      [{ width: 600, height: 400, bitsPerSample: 16, samples: (x: number) => halves(600)(x).map(value => value * 257) }],
    ]) {
      const jpeg = await jpegForThumbnailOf(write('rgb.tif', tiffFile({ iccProfile: profile, pages })), 400);
      assert.deepStrictEqual(iccProfileOf(jpeg.bytes), profile, `${pages.length} pages`);
      const [left, right] = halvesOf(jpeg.bytes);
      assertNear(left, [220, 40, 40], 8, 'left');
      assertNear(right, [40, 60, 220], 8, 'right');
    }
  });

  it('is in the colors of the file\'s ICC profile of CMYK or of grey, applied here, without the profile', async () => {
    // Cyan ink on the left, as the profile has it, and black on the right.
    const cmyk = write('cmyk.tif', tiffFile({ iccProfile: cmykIccProfile(labOfInks), pages: [{ width: 600, height: 400, samplesPerPixel: 4, photometric: 5,
      compression: 'lzw', samples: (x: number) => x < 300 ? [255, 0, 0, 0] : [0, 0, 0, 255] }] }));
    const cmykJpeg = await jpegForThumbnailOf(cmyk, 400);
    assert.strictEqual(iccProfileOf(cmykJpeg.bytes), undefined);
    const [cyan, black] = halvesOf(cmykJpeg.bytes);
    assertNear(cyan, inkColors.c, 4, 'cyan');
    assertNear(black, inkColors.k, 4, 'black');

    // Half as light as white, which sRGB writes as 188.
    const grey = write('grey.tif', tiffFile({ iccProfile: greyIccProfile(1), pages: [{ width: 600, height: 400, samplesPerPixel: 1, samples: () => [128] }] }));
    const greyJpeg = await jpegForThumbnailOf(grey, 400);
    assert.strictEqual(iccProfileOf(greyJpeg.bytes), undefined);
    assertNear(halvesOf(greyJpeg.bytes)[0], [188, 188, 188], 2, 'grey');
  });

  it('leaves out a profile of other colors than the image\'s, or that is not one, as Chromium leaves it out', async () => {
    const rgbImage = { width: 600, height: 400, samples: halves(600) };
    const cmykImage = { width: 600, height: 400, samplesPerPixel: 4, photometric: 5, samples: () => [255, 0, 0, 0] };
    const notAProfile = Buffer.from(rgbIccProfile(srgbColorants));
    notAProfile.write('xxxx', 36, 'latin1');
    for (const [what, iccProfile, image] of [
      ['RGB with a profile of CMYK', cmykIccProfile(labOfInks), rgbImage],
      ['RGB with what is not a profile', notAProfile, rgbImage],
      ['CMYK with a profile of RGB', rgbIccProfile(srgbColorants), cmykImage],
    ] as const) {
      const jpeg = await jpegForThumbnailOf(write('other.tif', tiffFile({ iccProfile, pages: [image] })), 400);
      assert.strictEqual(iccProfileOf(jpeg.bytes), undefined, what);
      // As the file stores the pixels, and CMYK without the ink's profile: cyan.
      assertNear(halvesOf(jpeg.bytes)[0], image === rgbImage ? [220, 40, 40] : [0, 255, 255], 8, what);
    }
  });

  it('is made of a reduced copy that the file holds where it is as large as the size, and of the first page where none is', async () => {
    const file = write('copies.tif', tiffFile({ pages: [
      { width: 1600, height: 1200, samples: () => [0, 0, 0], compression: 'deflate', rowsPerStrip: 64 },
      { width: 400, height: 300, samples: halves(400), subfileType: 1 },
    ] }));
    const copy = jpegJs.decode((await jpegForThumbnailOf(file, 400)).bytes);
    assert.deepStrictEqual([copy.width, copy.height, copy.data[0] > 150], [400, 300, true]);
    // The first page, black.
    const first = jpegJs.decode((await jpegForThumbnailOf(file, 800)).bytes);
    assert.deepStrictEqual([first.width, first.height, first.data[0]], [800, 600, 0]);
  });

  it('is not made of another file than the one whose directories were read, nor of one that changed then or while it was decoded, whose pixels would not be those of its orientation and time', async () => {
    const file = write('replaced.tif', tiffFile({ pages: [{ width: 64, height: 48, samples: halves(64), rowsPerStrip: 8 }] }));
    const handle = await fs.promises.open(file, 'r');
    try {
      const structure = await readTiffStructure(handle);
      const version = fileVersionOf(await handle.stat({ bigint: true }));
      await decodeToJpeg(file, structure.images[0], true, 400, version);
      // One more of each, exactly, as an inode of Windows is past 2^53.
      const next = (value: string) => String(BigInt(value) + 1n);
      for (const changed of [{ mtimeNs: next(version.mtimeNs) }, { size: next(version.size) }, { ino: next(version.ino) }, { dev: next(version.dev) }])
        await assert.rejects(decodeToJpeg(file, structure.images[0], true, 400, { ...version, ...changed }), /changed after/, JSON.stringify(changed));

      // Another program writes the file between the reads of two of its six strips.
      const prototype = Object.getPrototypeOf(handle) as { read: (...args: unknown[]) => Promise<unknown> };
      const read = prototype.read;
      let reads = 0;
      prototype.read = function (this: unknown, ...args: unknown[]) {
        if (++reads === 2)
          fs.utimesSync(file, new Date(), new Date(fs.statSync(file).mtimeMs + 5000));
        return read.apply(this, args);
      };
      try {
        await assert.rejects(decodeToJpeg(file, structure.images[0], true, 400, version), /changed while it was decoded/);
      } finally {
        prototype.read = read;
      }
      assert.strictEqual(reads > 2, true, `${reads} reads`);
    } finally {
      await handle.close();
    }
  });

  it('is made of several photos asked for at once, in one process', async () => {
    const files = [1, 2, 3].map(index => write(`${index}.tif`, tiffFile({ pages: [{ width: 300 * index, height: 200, samples: halves(300 * index), compression: 'packbits' }] })));
    const jpegs = await Promise.all(files.map(file => jpegForThumbnailOf(file, 400)));
    assert.deepStrictEqual(jpegs.map(jpeg => { const { width, height } = jpegJs.decode(jpeg.bytes); return [width, height]; }),
      [[300, 200], [400, 133], [400, 89]]);
  });

  it('is null for a file that is not TIFF, for an image too large to decode without a reduced copy, and for data that do not decode', async () => {
    assert.strictEqual(await jpegForThumbnailOf(write('jpeg.tif', jpegOfColor(64, 64, [0, 0, 0])), 400), null);

    // One strip, of 30,000 rows once its size says 40,000 x 30,000: 1.2 gigapixels, past the limit.
    const bytes = tiffFile({ pages: [{ width: 64, height: 64, samples: () => [9, 9, 9], compression: 'deflate', rowsPerStrip: 30_000 }] });
    const directory = bytes.readUInt32LE(4);
    const huge = Buffer.from(bytes);
    for (let index = 0; index < huge.readUInt16LE(directory); index++) {
      const entry = directory + 2 + 12 * index;
      const tag = huge.readUInt16LE(entry);
      if (tag === 256 || tag === 257)
        huge.writeUInt32LE(tag === 256 ? 40_000 : 30_000, entry + 8);
    }
    assert.strictEqual(await jpegForThumbnailOf(write('huge.tif', huge), 400), null);

    const broken = write('broken.tif', bytes);
    const handle = await fs.promises.open(broken, 'r+');
    try {
      const [image] = (await readTiffStructure(handle)).images;
      await handle.write(Buffer.alloc(image.byteCounts[0]), 0, image.byteCounts[0], image.offsets[0]);
    } finally {
      await handle.close();
    }
    assert.strictEqual(await jpegForThumbnailOf(broken, 400), null);
  });
});
