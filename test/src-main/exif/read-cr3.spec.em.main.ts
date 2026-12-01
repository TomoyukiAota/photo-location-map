import assert from 'assert';
import { nativeImage } from 'electron';
import * as fs from 'fs';
import { open, type FileHandle } from 'fs/promises';
import * as os from 'os';
import * as path from 'path';
import { readCr3Container, readCr3Range } from '../../../src-main/cr3/cr3-container.js';
import { cr3HevcPreviewToJpeg } from '../../../src-main/cr3/cr3-hevc-preview.js';
import { readCr3JpegForThumbnail, readCr3Preview } from '../../../src-main/cr3/cr3-preview.js';
import { readExif } from '../../../src-main/exif/read-exif.js';
import { codedSizeOf, hevcConfigurationOf } from '../../../src-main/heif/hevc-configuration.js';
import { ascii, box, makeCr3Fixture, makeJpeg, tiff } from '../../test-util/cr3-fixture.mjs';
import { repositoryPath } from '../../test-util/repository.js';

/**
 * A photo of a Canon EOS Rebel T8i, as its camera wrote it, without its sensor data (test/e2e/fixtures/README.md): a
 * CR3 file as a camera writes one, with its three JPEGs.
 */
const cameraPhoto = repositoryPath('test', 'e2e', 'fixtures', 'IMG_0028-without-sensor-data.CR3');

/** What `read` gives of the CR3 file at `filePath`, read through a handle of it, as the main process reads a file that the page asks for. */
async function through<T>(filePath: string, read: (handle: FileHandle) => Promise<T>): Promise<T> {
  const handle = await open(filePath, 'r');
  try {
    return await read(handle);
  } finally {
    await handle.close();
  }
}

/** The container of the CR3 file, with the JPEG of track 1. */
const containerOf = (filePath: string, fullSizeJpeg = true) => through(filePath, handle => readCr3Container(handle, { fullSizeJpeg }));

/** The preview of the CR3 file at `filePath` (readCr3Preview). */
const previewOf = (filePath: string, preferLarge: boolean) => through(filePath, handle => readCr3Preview(handle, preferLarge));

/** The JPEG of the CR3 file at `filePath` that its thumbnail of `longerSide` pixels is made from (readCr3JpegForThumbnail). */
const jpegForThumbnailOf = (filePath: string, longerSide: number) => through(filePath, handle => readCr3JpegForThumbnail(handle, longerSide));

describe('A Canon CR3 photo as its camera wrote it, in the main process', () => {
  it('has the maker, shooting time, location, size and orientation of its metadata', async () => {
    const result = await readExif(cameraPhoto);
    assert.strictEqual(result.parse, 'ok');
    if (result.parse !== 'ok') return;
    assert.strictEqual(result.output.Make, 'Canon');
    assert.deepStrictEqual(result.output.DateTimeOriginal, new Date(2023, 9, 27, 6, 52, 37));
    // 30° 47' 8.244" N, 92° 16' 1.386" W.
    assert(Math.abs(result.output.latitude - (30 + 47 / 60 + 8.244 / 3600)) < 1e-9);
    assert(Math.abs(result.output.longitude - -(92 + 16 / 60 + 1.386 / 3600)) < 1e-9);
    assert.strictEqual(result.output.ExifImageWidth, 6000);
    assert.strictEqual(result.output.ExifImageHeight, 4000);
    assert.strictEqual(result.output.Orientation, 1);
  });

  it('holds three JPEGs of the camera: THMB, PRVW and that of track 1, as large as the photo', async () => {
    const { previews, fullSizeJpeg } = await containerOf(cameraPhoto);
    const sizes = (jpeg: { kind: string, width: number, height: number, length: number }) =>
      ({ kind: jpeg.kind, width: jpeg.width, height: jpeg.height, length: jpeg.length });
    // THMB says that its JPEG is of 8,887 bytes, which ExifTool reads with the byte of padding after it.
    assert.deepStrictEqual(previews.map(sizes), [
      { kind: 'thumbnail', width: 160, height: 120, length: 8887 },
      { kind: 'preview', width: 1620, height: 1080, length: 155547 },
    ]);
    assert.deepStrictEqual(sizes(fullSizeJpeg), { kind: 'fullSize', width: 6000, height: 4000, length: 1147111 });
    // The folder's photos are read without it, as their metadata need only the boxes before it.
    assert.strictEqual((await containerOf(cameraPhoto, false)).fullSizeJpeg, undefined);
  });

  it('makes its thumbnails from PRVW up to 1,600 pixels, and from the JPEG as large as the photo above that', async () => {
    const lastModified = fs.statSync(cameraPhoto).mtime.toISOString();
    for (const [longerSide, length] of [[400, 155547], [1600, 155547], [1700, 1147111], [2000, 1147111]]) {
      const jpeg = await jpegForThumbnailOf(cameraPhoto, longerSide);
      assert(jpeg, `${longerSide}`);
      assert.strictEqual(jpeg.bytes.length, length, `${longerSide}`);
      assert.deepStrictEqual([...jpeg.bytes.subarray(0, 3)], [0xff, 0xd8, 0xff]);
      assert.strictEqual(jpeg.orientation, 1);
      assert.strictEqual(jpeg.lastModified, lastModified);
    }
  });
});

/**
 * A photo of an EOS R5 Mark II taken with HDR PQ, as its camera wrote it, without its sensor data
 * (test/e2e/fixtures/README.md): its THMB and PRVW are HEVC, of PQ and BT.2020, rather than JPEG.
 */
const hdrPhoto = repositoryPath('test', 'e2e', 'fixtures', 'EOS-R5-Mark-II-HDR-PQ-without-sensor-data.CR3');

/** The size of a JPEG, and the luminance of its pixels, from 0 to 255, from the darkest. */
function sizeAndLuminanceOf(jpeg: Uint8Array): { width: number, height: number, luminance: number[] } {
  const image = nativeImage.createFromBuffer(Buffer.from(jpeg));
  const bitmap = image.toBitmap();
  const luminance: number[] = [];
  // BGRA.
  for (let offset = 0; offset < bitmap.length; offset += 4)
    luminance.push(0.0722 * bitmap[offset] + 0.7152 * bitmap[offset + 1] + 0.2126 * bitmap[offset + 2]);
  return { ...image.getSize(), luminance: luminance.sort((first, second) => first - second) };
}

/**
 * An HEVC configuration of 4:2:2 that has a sequence parameter set alone, of a picture coded at `coded` that its
 * conformance window crops to `decoded` (ITU-T H.265, 7.3.2.2), as a crafted file could have it.
 */
function hvcCOf(coded: { width: number, height: number }, decoded: { width: number, height: number }): Buffer {
  const bits: number[] = [];
  const put = (value: number, count: number) => {
    for (let bit = count - 1; bit >= 0; bit--)
      bits.push(Math.floor(value / 2 ** bit) % 2);
  };
  // ue(v): as many zeros as value + 1 has bits after its first, then those bits.
  const ue = (value: number) => {
    const count = (value + 1).toString(2).length;
    put(0, count - 1);
    put(value + 1, count);
  };
  put(0, 4);  // sps_video_parameter_set_id
  put(0, 3);  // sps_max_sub_layers_minus1
  put(1, 1);  // sps_temporal_id_nesting_flag
  // profile_tier_level: the range extensions, their flag of compatibility, no constraints, and level 5.
  put(4, 8);
  put(0x08000000, 32);
  put(0, 48);
  put(150, 8);
  ue(0);  // sps_seq_parameter_set_id
  ue(2);  // chroma_format_idc: 4:2:2, whose conformance window counts 2 pixels across and 1 down
  ue(coded.width);
  ue(coded.height);
  put(1, 1);  // conformance_window_flag
  ue(0);
  ue((coded.width - decoded.width) / 2);
  ue(0);
  ue(coded.height - decoded.height);
  put(1, 1);  // rbsp_stop_one_bit, then zeros to the end of the byte
  while (bits.length % 8 !== 0)
    bits.push(0);

  // The NAL unit's header, of type 33, a sequence parameter set, then its bytes, with an emulation prevention byte
  // where two zeros are followed by a byte up to 3.
  const nalUnit = [0x42, 0x01];
  let zeros = 0;
  for (let offset = 0; offset < bits.length; offset += 8) {
    const byte = bits.slice(offset, offset + 8).reduce((value, bit) => value * 2 + bit, 0);
    if (zeros >= 2 && byte <= 3) {
      nalUnit.push(3);
      zeros = 0;
    }
    nalUnit.push(byte);
    zeros = byte === 0 ? zeros + 1 : 0;
  }
  // HEVCDecoderConfigurationRecord: version, profile, compatibility, constraints and level as above, 4:2:2 of 10 bits,
  // lengths of 4 bytes, then one array of one NAL unit.
  const record = Buffer.from([1, 4, 0x08, 0, 0, 0, 0, 0, 0, 0, 0, 0, 150, 0xf0, 0, 0xfc, 0xfe, 0xfa, 0xfa, 0, 0, 0x0f, 1,
    0x80 | 33, 0, 1, nalUnit.length >> 8, nalUnit.length & 0xff]);
  return Buffer.concat([record, Buffer.from(nalUnit)]);
}

/** The boxes of a CR3 preview of HEVC, with the content of the one of `type` replaced by `content`. */
function withBox(payload: Buffer, type: string, content: Buffer): Buffer {
  const boxes: Buffer[] = [];
  let offset = 0;
  while (offset + 8 <= payload.length) {
    const size = payload.readUInt32BE(offset);
    const isReplaced = payload.toString('latin1', offset + 4, offset + 8) === type;
    boxes.push(isReplaced ? box(type, content) : payload.subarray(offset, offset + size));
    offset += size;
  }
  return Buffer.concat([...boxes, payload.subarray(offset)]);
}

describe('A Canon CR3 photo taken with HDR PQ, in the main process', () => {
  it('has its metadata, and HEVC in place of the JPEGs of THMB and PRVW, without a JPEG of track 1', async () => {
    const result = await readExif(hdrPhoto);
    assert.strictEqual(result.parse, 'ok');
    if (result.parse !== 'ok') return;
    assert.strictEqual(result.output.Make, 'Canon');
    assert.deepStrictEqual(result.output.DateTimeOriginal, new Date(2024, 7, 20, 12, 16, 4));
    assert.strictEqual(result.output.ExifImageWidth, 8192);
    assert.strictEqual(result.output.ExifImageHeight, 5464);
    const { previews, fullSizeJpeg } = await containerOf(hdrPhoto);
    assert.deepStrictEqual(previews.map(({ kind, coding, width, height }) => ({ kind, coding, width, height })), [
      { kind: 'thumbnail', coding: 'hevc', width: 320, height: 214 },
      { kind: 'preview', coding: 'hevc', width: 1620, height: 1080 },
    ]);
    assert.strictEqual(fullSizeJpeg, undefined);
  });

  it('gives JPEGs of SDR made of them: THMB at Fast, PRVW otherwise, no larger than the thumbnail asked for', async () => {
    const cases = [
      ['Fast', await previewOf(hdrPhoto, false), [320, 214]],
      ['High quality', await previewOf(hdrPhoto, true), [1620, 1080]],
      ['a thumbnail of 400 pixels', await jpegForThumbnailOf(hdrPhoto, 400), [400, 267]],
      // PRVW is the largest image that is decoded.
      ['a thumbnail of 2,000 pixels', await jpegForThumbnailOf(hdrPhoto, 2000), [1620, 1080]],
    ] as const;
    for (const [name, jpeg, size] of cases) {
      assert(jpeg, name);
      assert.strictEqual(jpeg.orientation, 1, name);
      const { width, height, luminance } = sizeAndLuminanceOf(jpeg.bytes);
      assert.deepStrictEqual([width, height], size, name);
      // In the colors of an ordinary screen: its white cap white, which the values that PQ codes show as light grey,
      // below 170 of 255.
      const brightest = luminance[Math.floor(luminance.length * 0.99)];
      assert(brightest > 220, `${name}: the brightest 1% from ${brightest}`);
    }
  });

  it('decodes no HEVC picture coded at more pixels than the limit, before the decoder takes its memory', async () => {
    const handle = await open(hdrPhoto, 'r');
    try {
      const { previews } = await readCr3Container(handle);
      const [thumbnail, preview] = await Promise.all(previews.map(image => readCr3Range(handle, image)));
      // PRVW is coded at 1664x1088, and THMB at 320x320.
      const limit = 1_000_000;
      await assert.rejects(cr3HevcPreviewToJpeg(preview, 1620, 1080, undefined, limit), /coded at 1664x1088/);
      assert(await cr3HevcPreviewToJpeg(thumbnail, 320, 214, undefined, limit));
    } finally {
      await handle.close();
    }
  });

  it('decodes no HEVC picture coded at more pixels than the limit, though its conformance window crops it to fewer', async () => {
    // 16384x16384, a gigabyte as the decoder holds it in 4:2:2 of 10 bits, cropped to the size of PRVW's picture.
    const hvcC = hvcCOf({ width: 16384, height: 16384 }, { width: 1664, height: 1088 });
    const { codedWidth, codedHeight } = hevcConfigurationOf(hvcC);
    assert.deepStrictEqual([codedWidth, codedHeight], [1664, 1088]);
    assert.deepStrictEqual(codedSizeOf(hvcC), { width: 16384, height: 16384 });

    const handle = await open(hdrPhoto, 'r');
    try {
      const { previews } = await readCr3Container(handle);
      const preview = await readCr3Range(handle, previews[1]);
      await assert.rejects(cr3HevcPreviewToJpeg(withBox(preview, 'hvcC', hvcC), 1620, 1080), /coded at 16384x16384/);
    } finally {
      await handle.close();
    }
  });
});

describe('Canon CR3 photos in the main process', () => {
  let directory: string;
  beforeEach(() => { directory = fs.mkdtempSync(path.join(os.tmpdir(), 'plm-read-cr3-')); });
  afterEach(() => fs.rmSync(directory, { recursive: true, force: true }));

  function write(bytes: Buffer): string {
    const file = path.join(directory, 'photo.CR3');
    fs.writeFileSync(file, bytes);
    return file;
  }

  it('reads the camera, capture time, dimensions, orientation and signed GPS without loading a preview', async () => {
    const result = await readExif(write(makeCr3Fixture({ small: makeJpeg(16, 12) })));
    assert.strictEqual(result.parse, 'ok');
    if (result.parse !== 'ok') return;
    assert.strictEqual(result.output.Make, 'Canon');
    assert.deepStrictEqual(result.output.DateTimeOriginal, new Date(2026, 10, 28, 12, 34, 56));
    assert.strictEqual(result.output.ExifImageWidth, 6000);
    assert.strictEqual(result.output.ExifImageHeight, 4000);
    assert.strictEqual(result.output.Orientation, 6);
    assert(Math.abs(result.output.latitude - (-34 - 56 / 60)) < 1e-9);
    assert(Math.abs(result.output.longitude - (-12 - 34 / 60)) < 1e-9);
    assert.strictEqual(result.thumbnail, null);
    assert.strictEqual(result.frame, null);
  });

  it('uses the small or larger JPEG according to the preview quality', async () => {
    const small = makeJpeg(16, 12);
    const large = makeJpeg(48, 32);
    const file = write(makeCr3Fixture({ small, large }));
    const fast = await previewOf(file, false);
    const highQuality = await previewOf(file, true);
    assert(fast);
    assert(highQuality);
    assert.deepStrictEqual(Buffer.from(fast.bytes), small.bytes);
    assert.deepStrictEqual(Buffer.from(highQuality.bytes), large.bytes);
    assert.strictEqual(fast.orientation, 6);
    assert.strictEqual(highQuality.orientation, 6);
  });

  it('preserves the photo metadata without GPS or a preview', async () => {
    const file = write(makeCr3Fixture({ gps: null }));
    const result = await readExif(file);
    assert.strictEqual(result.parse, 'ok');
    if (result.parse !== 'ok') return;
    assert(result.output.DateTimeOriginal instanceof Date);
    assert.strictEqual(result.output.latitude, undefined);
    assert.strictEqual(result.output.longitude, undefined);
    assert.strictEqual(await previewOf(file, false), null);
  });

  it('preserves the photo metadata when the GPS directory is outside its TIFF box', async () => {
    const gps = tiff(ascii(1, 'S'));
    gps.writeUInt32LE(gps.length + 1, 4);
    const result = await readExif(write(makeCr3Fixture({ gps })));
    assert.strictEqual(result.parse, 'ok');
    if (result.parse !== 'ok') return;
    assert(result.output.DateTimeOriginal instanceof Date);
    assert.strictEqual(result.output.latitude, undefined);
    assert.strictEqual(result.output.longitude, undefined);
  });

  it('leaves a preview already stored upright alone', async () => {
    const portrait = makeJpeg(32, 48);
    const result = await previewOf(write(makeCr3Fixture({ large: portrait })), true);
    assert(result);
    assert.deepStrictEqual(Buffer.from(result.bytes), portrait.bytes);
    assert.strictEqual(result.orientation, 1);
  });

  it('falls back to the small JPEG when the larger preview is cut short', async () => {
    const small = makeJpeg(16, 12);
    const large = makeJpeg(48, 32);
    const truncated = { ...large, bytes: large.bytes.subarray(0, -2) };
    const result = await previewOf(write(makeCr3Fixture({ small, large: truncated })), true);
    assert(result);
    assert.deepStrictEqual(Buffer.from(result.bytes), small.bytes);
  });

  it('falls back to the small JPEG when the larger preview has an unsupported frame', async () => {
    const small = makeJpeg(16, 12);
    const large = makeJpeg(48, 32);
    const frame = large.bytes.indexOf(Buffer.from([0xff, 0xc0]));
    assert(frame >= 0);
    large.bytes[frame + 1] = 0xc3; // Lossless JPEG
    const result = await previewOf(write(makeCr3Fixture({ small, large })), true);
    assert(result);
    assert.deepStrictEqual(Buffer.from(result.bytes), small.bytes);
  });

  it('keeps intact metadata and the small JPEG when trailing image data is cut short', async () => {
    const small = makeJpeg(16, 12);
    const samples = [
      makeCr3Fixture({ small, large: makeJpeg(48, 32) }).subarray(0, -20),
      Buffer.concat([makeCr3Fixture({ small }), box('mdat', Buffer.alloc(16)).subarray(0, -8)]),
    ];
    for (const sample of samples) {
      const file = write(sample);
      const exif = await readExif(file);
      assert.strictEqual(exif.parse, 'ok');
      if (exif.parse === 'ok') assert(exif.output.DateTimeOriginal instanceof Date);
      const preview = await previewOf(file, true);
      assert(preview);
      assert.deepStrictEqual(Buffer.from(preview.bytes), small.bytes);
    }
  });

  it('rejects an incomplete box or a different container', async () => {
    const truncated = write(makeCr3Fixture().subarray(0, -1));
    assert.notStrictEqual((await readExif(truncated)).parse, 'ok');
    assert.strictEqual(await previewOf(truncated, true), null);
    const otherFileType = write(makeCr3Fixture({ majorBrand: 'mp42' }));
    assert.notStrictEqual((await readExif(otherFileType)).parse, 'ok');
    assert.strictEqual(await previewOf(otherFileType, true), null);
  });

  it('does not take a Canon RAW movie for a still photo just because it has the same container brand', async () => {
    const file = write(makeCr3Fixture({ codec: 'CanonCRM', small: makeJpeg(16, 12) }));
    assert.notStrictEqual((await readExif(file)).parse, 'ok');
    assert.strictEqual(await previewOf(file, false), null);
  });

  describe('the JPEG that a thumbnail is made from', () => {
    const small = makeJpeg(16, 12);
    const large = makeJpeg(48, 32);
    const full = makeJpeg(96, 64);

    it('is the smallest that is at least as large as the thumbnail, or the largest where none is', async () => {
      const file = write(makeCr3Fixture({ small, large, full }));
      for (const [longerSide, jpeg] of [[10, small], [16, small], [17, large], [48, large], [49, full], [200, full]] as const) {
        const result = await jpegForThumbnailOf(file, longerSide);
        assert(result, `${longerSide}`);
        assert.deepStrictEqual(Buffer.from(result.bytes), jpeg.bytes, `${longerSide}`);
        // The camera's orientation, as the JPEGs lie as the sensor does.
        assert.strictEqual(result.orientation, 6);
        assert.strictEqual(result.lastModified, fs.statSync(file).mtime.toISOString());
      }
    });

    it('is the next larger, then the smaller ones from the largest, where the one that fits cannot be used', async () => {
      const cutShort = (jpeg: typeof full) => ({ ...jpeg, bytes: jpeg.bytes.subarray(0, -2) });
      const withoutPreview = write(makeCr3Fixture({ small, large: cutShort(large), full }));
      assert.deepStrictEqual(Buffer.from((await jpegForThumbnailOf(withoutPreview, 17)).bytes), full.bytes);
      const withoutFullSize = write(makeCr3Fixture({ small, large, full: cutShort(full) }));
      assert.deepStrictEqual(Buffer.from((await jpegForThumbnailOf(withoutFullSize, 49)).bytes), large.bytes);
    });

    it('is not taken from track 1 where that holds HEVC, as in a photo taken with HDR PQ', async () => {
      const file = write(makeCr3Fixture({ large, full, fullCoding: 'HEVC' }));
      assert.strictEqual((await containerOf(file)).fullSizeJpeg, undefined);
      assert.deepStrictEqual(Buffer.from((await jpegForThumbnailOf(file, 200)).bytes), large.bytes);
    });

    it('is not taken from track 1 where the file ends before its sample, and the metadata are still read', async () => {
      const file = write(makeCr3Fixture({ large, full }).subarray(0, -10));
      assert.strictEqual((await containerOf(file)).fullSizeJpeg, undefined);
      assert.deepStrictEqual(Buffer.from((await jpegForThumbnailOf(file, 200)).bytes), large.bytes);
      assert.strictEqual((await readExif(file)).parse, 'ok');
    });

    it('is none where the file holds no JPEG that the page decodes', async () => {
      assert.strictEqual(await jpegForThumbnailOf(write(makeCr3Fixture({ full, fullCoding: 'HEVC' })), 400), null);
    });
  });
});
