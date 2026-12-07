import assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { readCr3JpegForThumbnail, readCr3Preview } from '../../../../src-main/cr3/cr3-preview.js';
import { fileVersionOf, readTiffStructure } from '../../../../src-main/tiff/tiff-file.js';
import { decodeToJpeg } from '../../../../src-main/tiff/tiff-thumbnail-worker.js';
import { exifSegmentOf } from '../../../../src-shared/jpeg/jpeg-segments.js';
import { decodeImageBitmap, imageTypeOf, makeThumbnailJpeg, orientedJpegToDecode } from '../../../../src/app/jpeg-png-thumbnail/jpeg-png-image-decoding.js';
import { avifWithExif } from '../../../test-util/avif-with-exif.mjs';
import { cmykIccProfile, inkColors, labOfInks, rgbIccProfile, srgbColorants } from '../../../test-util/icc-profile.mjs';
import { repositoryPath } from '../../../test-util/repository.js';
import { tiffFile } from '../../../test-util/tiff-file.mjs';
import { webpWithExif } from '../../../test-util/webp-with-exif.mjs';

// The thumbnails that the page makes of JPEG and PNG photos, with Chromium's decoder, which only a page has: decoded as
// Chromium shows the photo, at the longer side that the settings choose, 400 pixels by default.

/** Photos of 4032x3024 as an iPhone writes them: one turned by its EXIF orientation (6), one not (1). */
const turnedPhoto = repositoryPath('test', 'test-resources', 'actual-photos', 'Apple Park', 'IMG_5769.JPG');
const uprightPhoto = repositoryPath('test', 'test-resources', 'actual-photos', 'Kobe', 'IMG_4676.JPG');
/** A Canon CR3 photo of 6000x4000 without its sensor data, with the three JPEGs of its camera (test/e2e/fixtures/README.md). */
const cr3Photo = repositoryPath('test', 'e2e', 'fixtures', 'IMG_0028-without-sensor-data.CR3');

const bytesOf = (filePath: string) => new Uint8Array(fs.readFileSync(filePath));

/** The pixels of a JPEG, or of an image, which is closed, as RGBA. */
async function pixelsOf(image: Blob | ImageBitmap): Promise<ImageData> {
  const bitmap = image instanceof Blob ? await createImageBitmap(image) : image;
  try {
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    const context = canvas.getContext('2d');
    context.drawImage(bitmap, 0, 0);
    return context.getImageData(0, 0, bitmap.width, bitmap.height);
  } finally {
    bitmap.close();
  }
}

/** The colour of the pixel at x, y, without its alpha. */
function colourAt(image: ImageData, x: number, y: number): number[] {
  const offset = (y * image.width + x) * 4;
  return Array.from(image.data.slice(offset, offset + 3));
}

/** An image drawn by `draw` on a canvas of `width` x `height`, encoded as `type`. */
async function imageFile(width: number, height: number, type: string, draw: (context: OffscreenCanvasRenderingContext2D) => void): Promise<Uint8Array> {
  const canvas = new OffscreenCanvas(width, height);
  draw(canvas.getContext('2d'));
  return new Uint8Array(await (await canvas.convertToBlob({ type, quality: 1 })).arrayBuffer());
}

describe('makeThumbnailJpeg', function () {
  it('makes a JPEG of 400 pixels on the longer side of a photo of 12 megapixels', async () => {
    const jpeg = await makeThumbnailJpeg(bytesOf(uprightPhoto), uprightPhoto, 400);
    assert.strictEqual(jpeg.type, 'image/jpeg');
    const pixels = await pixelsOf(jpeg);
    assert.deepStrictEqual([pixels.width, pixels.height], [400, 300]);
  });

  it('makes a JPEG of the longer side that it is given, the size that the settings choose', async () => {
    for (const [longerSide, height] of [[600, 450], [1000, 750]]) {
      const pixels = await pixelsOf(await makeThumbnailJpeg(bytesOf(uprightPhoto), uprightPhoto, longerSide));
      assert.deepStrictEqual([pixels.width, pixels.height], [longerSide, height]);
    }
  });

  it('turns the thumbnail as the photo\'s EXIF orientation says, as an img element shows the photo', async () => {
    const pixels = await pixelsOf(await makeThumbnailJpeg(bytesOf(turnedPhoto), turnedPhoto, 400));
    assert.deepStrictEqual([pixels.width, pixels.height], [300, 400]);
  });

  it('keeps a photo smaller than a thumbnail at its own size', async () => {
    const small = await imageFile(300, 200, 'image/jpeg', context => {
      context.fillStyle = '#336699';
      context.fillRect(0, 0, 300, 200);
    });
    const pixels = await pixelsOf(await makeThumbnailJpeg(small, '/photos/small.jpg', 400));
    assert.deepStrictEqual([pixels.width, pixels.height], [300, 200]);
  });

  it('shows what a PNG leaves transparent white, as the page around the thumbnail is, rather than black', async () => {
    // The left half transparent, the right half red.
    const png = await imageFile(800, 600, 'image/png', context => {
      context.fillStyle = '#ff0000';
      context.fillRect(400, 0, 400, 600);
    });
    const pixels = await pixelsOf(await makeThumbnailJpeg(png, '/photos/sticker.png', 400));
    assert.deepStrictEqual([pixels.width, pixels.height], [400, 300]);
    const [left, right] = [colourAt(pixels, 50, 150), colourAt(pixels, 350, 150)];
    assert(left.every(channel => channel >= 250), `The transparent half is ${left}, not white.`);
    assert(right[0] >= 240 && right[1] <= 15 && right[2] <= 15, `The red half is ${right}.`);
  });

  it('decodes a file by what its bytes are, whatever its name says', async () => {
    assert.strictEqual(imageTypeOf(bytesOf(uprightPhoto), '/photos/named-as.png'), 'image/jpeg');
    const pixels = await pixelsOf(await makeThumbnailJpeg(bytesOf(uprightPhoto), '/photos/named-as.png', 400));
    assert.deepStrictEqual([pixels.width, pixels.height], [400, 300]);
    const png = await imageFile(10, 10, 'image/png', () => {});
    assert.strictEqual(imageTypeOf(png, '/photos/named-as.jpg'), 'image/png');
    // Neither: by its name.
    assert.strictEqual(imageTypeOf(new Uint8Array([0, 0, 0, 0]), '/photos/a.PNG'), 'image/png');
    assert.strictEqual(imageTypeOf(new Uint8Array([0, 0, 0, 0]), '/photos/a.jpg'), 'image/jpeg');
    assert.strictEqual(imageTypeOf(new Uint8Array([0, 0, 0, 0]), '/photos/a.WEBP'), 'image/webp');
    assert.strictEqual(imageTypeOf(new Uint8Array([0, 0, 0, 0]), '/photos/a.avif'), 'image/avif');
  });

  it('makes the thumbnail of a WebP and of an AVIF photo, which it tells by their bytes, as of a PNG', async () => {
    const tiff = exifSegmentOf(bytesOf(uprightPhoto));
    const webp = new Uint8Array(webpWithExif(tiff, { width: 800, height: 400, color: [0x33, 0x66, 0xcc] }));
    const avif = new Uint8Array(avifWithExif(tiff));
    assert.strictEqual(imageTypeOf(webp, '/photos/named-as.jpg'), 'image/webp');
    assert.strictEqual(imageTypeOf(avif, '/photos/named-as.jpg'), 'image/avif');
    // An AVIF of the major brand mif1, which lists avif among its compatible brands, and a HEIF, which does not.
    const mif1Avif = new Uint8Array(avif);
    mif1Avif.set(new TextEncoder().encode('mif1'), 8);
    assert.strictEqual(imageTypeOf(mif1Avif, '/photos/named-as.webp'), 'image/avif');
    const heif = bytesOf(repositoryPath('test', 'e2e', 'fixtures', 'demo.heic'));
    assert.strictEqual(imageTypeOf(heif, '/photos/named-as.webp'), 'image/webp');
    // Of #3366cc, within what a JPEG of quality 0.92 and, for the AVIF, its YUV change of it.
    for (const [bytes, size] of [[webp, [400, 200]], [avif, [64, 48]], [mif1Avif, [64, 48]]] as const) {
      const pixels = await pixelsOf(await makeThumbnailJpeg(bytes, '/photos/photo', 400));
      assert.deepStrictEqual([pixels.width, pixels.height], size);
      const colour = colourAt(pixels, size[0] / 2, size[1] / 2);
      assert(colour.every((channel, index) => Math.abs(channel - [0x33, 0x66, 0xcc][index]) <= 8), `${colour}`);
    }
  });

  it('gives the decoder the bytes\' buffer where they are the whole of it, and copies the bytes of a part of one', async () => {
    const whole = bytesOf(uprightPhoto);
    await makeThumbnailJpeg(whole, uprightPhoto, 400);
    assert.strictEqual(whole.byteLength, 0);

    const file = bytesOf(uprightPhoto);
    const larger = new Uint8Array(file.byteLength + 16);
    larger.set(file, 16);
    const part = larger.subarray(16);
    const pixels = await pixelsOf(await makeThumbnailJpeg(part, uprightPhoto, 400));
    assert.deepStrictEqual([pixels.width, pixels.height], [400, 300]);
    assert.strictEqual(part.byteLength, file.byteLength);
  });

  it('rejects a photo whose file is cut short, which the decoder refuses', async () => {
    const cutShort = bytesOf(uprightPhoto).slice(0, 2_000_000);
    await assert.rejects(makeThumbnailJpeg(cutShort, uprightPhoto, 400), (error: unknown) => error instanceof DOMException && error.name === 'EncodingError');
  });
});

describe('the thumbnail of a CR3 photo, made from a JPEG that its camera wrote in it', function () {
  it('is of the size that the settings choose: from PRVW, of 1620x1080, up to 1,600 pixels, and from the JPEG as large as the photo above that', async () => {
    for (const [longerSide, size] of [[400, [400, 267]], [1600, [1600, 1067]], [2000, [2000, 1333]]] as const) {
      // Read through a handle of the file, as the main process reads one that the page asks for.
      const handle = await fs.promises.open(cr3Photo, 'r');
      const jpeg = await readCr3JpegForThumbnail(handle, longerSide).finally(() => handle.close());
      assert(jpeg, `${longerSide}`);
      const pixels = await pixelsOf(await makeThumbnailJpeg(orientedJpegToDecode(jpeg), cr3Photo, longerSide));
      assert.deepStrictEqual([pixels.width, pixels.height], size, `${longerSide}`);
    }
  });

  it('is turned as the photo\'s orientation says, which the camera\'s JPEG does not hold', async () => {
    // The camera's JPEG lies as the sensor does: of a photo taken with the camera turned clockwise, orientation 6, its
    // left half is the top of the photo.
    const jpeg = await imageFile(300, 200, 'image/jpeg', context => {
      context.fillStyle = '#ff0000';
      context.fillRect(0, 0, 150, 200);
      context.fillStyle = '#0000ff';
      context.fillRect(150, 0, 150, 200);
    });
    const pixels = await pixelsOf(await makeThumbnailJpeg(orientedJpegToDecode({ bytes: jpeg, orientation: 6 }), '/photos/a.CR3', 400));
    assert.deepStrictEqual([pixels.width, pixels.height], [200, 300]);
    const [top, bottom] = [colourAt(pixels, 100, 50), colourAt(pixels, 100, 250)];
    assert(top[0] >= 240 && top[2] <= 15, `The top is ${top}, not red.`);
    assert(bottom[2] >= 240 && bottom[0] <= 15, `The bottom is ${bottom}, not blue.`);
  });

  it('is not made of what is not a JPEG that the page decodes', () => {
    assert.strictEqual(orientedJpegToDecode({ bytes: new Uint8Array([0, 0, 0, 0x18, 0x43, 0x49, 0x53, 0x5a]), orientation: 1 }), null);
  });
});

describe('the thumbnail of a TIFF photo, made from a JPEG that the app makes of its image', function () {
  let folder: string;
  beforeEach(() => { folder = fs.mkdtempSync(path.join(os.tmpdir(), 'plm-tiff-colors-')); });
  afterEach(() => fs.rmSync(folder, { recursive: true, force: true }));

  /**
   * The thumbnail of 400 pixels of the TIFF file of `file`, as the app makes it: a JPEG of its first image by the
   * utility process (src-main/tiff/tiff-thumbnail-worker.ts), turned and made into the thumbnail by the page.
   */
  async function thumbnailOf(file: Parameters<typeof tiffFile>[0]): Promise<ImageData> {
    const filePath = path.join(folder, 'photo.tif');
    fs.writeFileSync(filePath, tiffFile(file));
    const handle = await fs.promises.open(filePath, 'r');
    const [structure, stats] = await Promise.all([readTiffStructure(handle), handle.stat({ bigint: true })]).finally(() => handle.close());
    const version = fileVersionOf(stats);
    const bytes = await decodeToJpeg(filePath, structure.images[0], structure.littleEndian, 400, version, structure.iccProfile);
    return pixelsOf(await makeThumbnailJpeg(orientedJpegToDecode({ bytes, orientation: structure.orientation }), filePath, 400));
  }

  it('shows the colors of the file\'s ICC profile of RGB, which the JPEG carries, turned as the photo is', async () => {
    // A profile of sRGB's colorants with red and green swapped, so that the file's red shows green, and its green red.
    const swapped = rgbIccProfile({ red: srgbColorants.green, green: srgbColorants.red, blue: srgbColorants.blue });
    const samples = (x: number) => x < 150 ? [255, 0, 0] : [0, 255, 0];
    for (const orientation of [1, 6]) {
      const pixels = await thumbnailOf({ orientation, iccProfile: swapped, pages: [{ width: 300, height: 200, samples }] });
      // Turned clockwise, the left half is the top.
      const [first, second] = orientation === 1 ? [colourAt(pixels, 75, 100), colourAt(pixels, 225, 100)] : [colourAt(pixels, 100, 75), colourAt(pixels, 100, 225)];
      assert(first[1] >= 240 && first[0] <= 15 && first[2] <= 15, `orientation ${orientation}: the file's red is ${first}, not green.`);
      assert(second[0] >= 240 && second[1] <= 15 && second[2] <= 15, `orientation ${orientation}: the file's green is ${second}, not red.`);
    }
  });

  it('shows the colors of the file\'s ICC profile of CMYK, which the app applies', async () => {
    const pixels = await thumbnailOf({ iccProfile: cmykIccProfile(labOfInks), pages: [{ width: 300, height: 200, samplesPerPixel: 4, photometric: 5,
      samples: (x: number) => x < 150 ? [255, 0, 0, 0] : [0, 0, 0, 255] }] });
    for (const [actual, expected] of [[colourAt(pixels, 75, 100), inkColors.c], [colourAt(pixels, 225, 100), inkColors.k]])
      assert(actual.every((value, index) => Math.abs(value - expected[index]) <= 6), `${actual} against ${expected}`);
  });
});

describe('the image of a CR3 photo that the search for faces looks at, from a JPEG that its camera wrote in it', function () {
  it('is the JPEG of 1620x1080 scaled down to 640 pixels, the input of the detector', async () => {
    // Read as the main process reads the one that a place shows at High quality where the app makes no thumbnail.
    const handle = await fs.promises.open(cr3Photo, 'r');
    const jpeg = await readCr3Preview(handle, true).finally(() => handle.close());
    assert(jpeg);
    const pixels = await pixelsOf(await decodeImageBitmap(orientedJpegToDecode(jpeg), cr3Photo, 640));
    assert.deepStrictEqual([pixels.width, pixels.height], [640, 427]);
  });

  it('is turned as the photo\'s orientation says, and not enlarged', async () => {
    // Of a photo taken with the camera turned clockwise, orientation 6, the left half of the JPEG is the top.
    const jpeg = await imageFile(300, 200, 'image/jpeg', context => {
      context.fillStyle = '#ff0000';
      context.fillRect(0, 0, 150, 200);
      context.fillStyle = '#0000ff';
      context.fillRect(150, 0, 150, 200);
    });
    const pixels = await pixelsOf(await decodeImageBitmap(orientedJpegToDecode({ bytes: jpeg, orientation: 6 }), '/photos/a.CR3', 640));
    assert.deepStrictEqual([pixels.width, pixels.height], [200, 300]);
    const [top, bottom] = [colourAt(pixels, 100, 50), colourAt(pixels, 100, 250)];
    assert(top[0] >= 240 && top[2] <= 15, `The top is ${top}, not red.`);
    assert(bottom[2] >= 240 && bottom[0] <= 15, `The bottom is ${bottom}, not blue.`);
  });
});
