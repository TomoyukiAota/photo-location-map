import assert from 'assert';
import { nativeImage } from 'electron';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { readCr3Preview } from '../../../src-main/cr3/cr3-preview.js';
import { readExif } from '../../../src-main/exif/read-exif.js';

const metadataUuid = Buffer.from('85c0b687820f11e08111f4ce462b6a48', 'hex');
const previewUuid = Buffer.from('eaf42b5e1c984b88b9fbb7dc406e4d16', 'hex');
const captureTime = '2026:11:28 12:34:56';

function box(type: string, ...parts: Buffer[]): Buffer {
  const header = Buffer.alloc(8);
  header.writeUInt32BE(header.length + parts.reduce((size, part) => size + part.length, 0));
  header.write(type, 4, 'ascii');
  return Buffer.concat([header, ...parts]);
}

interface TiffField {
  id: number;
  type: number;
  count: number;
  value: Buffer;
}

function ascii(id: number, value: string): TiffField {
  const bytes = Buffer.from(`${value}\0`, 'ascii');
  return { id, type: 2, count: bytes.length, value: bytes };
}

function short(id: number, value: number): TiffField {
  const bytes = Buffer.alloc(2);
  bytes.writeUInt16LE(value);
  return { id, type: 3, count: 1, value: bytes };
}

function degrees(id: number, degrees: number, minutes: number, seconds: number): TiffField {
  const bytes = Buffer.alloc(24);
  [degrees, minutes, seconds].forEach((part, index) => {
    bytes.writeUInt32LE(part, index * 8);
    bytes.writeUInt32LE(1, index * 8 + 4);
  });
  return { id, type: 5, count: 3, value: bytes };
}

/** The Canon metadata boxes each have their own TIFF header and directory. */
function tiff(...fields: TiffField[]): Buffer {
  const header = Buffer.alloc(8 + 2 + 12 * fields.length + 4);
  header.write('II*\0', 0, 'latin1');
  header.writeUInt32LE(8, 4);
  header.writeUInt16LE(fields.length, 8);
  const parts = [header];
  let dataOffset = header.length;
  fields.forEach(({ id, type, count, value }, index) => {
    const entry = 10 + index * 12;
    header.writeUInt16LE(id, entry);
    header.writeUInt16LE(type, entry + 2);
    header.writeUInt32LE(count, entry + 4);
    if (value.length <= 4) {
      value.copy(header, entry + 8);
    } else {
      header.writeUInt32LE(dataOffset, entry + 8);
      parts.push(value);
      dataOffset += value.length;
    }
  });
  return Buffer.concat(parts);
}

interface Jpeg {
  bytes: Buffer;
  width: number;
  height: number;
}

function makeJpeg(width: number, height: number): Jpeg {
  const pixels = Buffer.alloc(width * height * 4, 255);
  return { bytes: nativeImage.createFromBitmap(pixels, { width, height }).toJPEG(80), width, height };
}

function embeddedJpeg(type: 'THMB' | 'PRVW', image: Jpeg): Buffer {
  const header = Buffer.alloc(16);
  if (type === 'THMB') {
    header.writeUInt16BE(image.width, 4);
    header.writeUInt16BE(image.height, 6);
    header.writeUInt32BE(image.bytes.length, 8);
    header.writeUInt16BE(1, 12);
  } else {
    header.writeUInt16BE(1, 4);
    header.writeUInt16BE(image.width, 6);
    header.writeUInt16BE(image.height, 8);
    header.writeUInt16BE(1, 10);
    header.writeUInt32BE(image.bytes.length, 12);
  }
  return box(type, header, image.bytes);
}

interface Cr3Options {
  small?: Jpeg;
  large?: Jpeg;
  gps?: Buffer | null;
  majorBrand?: string;
  codec?: string;
}

function cr3({ small, large, gps = tiff(ascii(1, 'S'), degrees(2, 34, 56, 0), ascii(3, 'W'), degrees(4, 12, 34, 0)),
  majorBrand = 'crx ', codec = 'CanonCR3' }: Cr3Options = {}): Buffer {
  const metadata = [
    box('CNCV', Buffer.from(`${codec}_001/00.10.00/00.00.00`, 'ascii')),
    box('CMT1', tiff(ascii(0x010f, 'Canon'), short(0x0112, 6))),
    box('CMT2', tiff(ascii(0x9003, captureTime), short(0xa002, 6000), short(0xa003, 4000))),
  ];
  if (gps) metadata.push(box('CMT4', gps));
  if (small) metadata.push(embeddedJpeg('THMB', small));
  const preview = large ? [box('uuid', previewUuid, Buffer.from([0, 0, 0, 0, 0, 0, 0, 1]), embeddedJpeg('PRVW', large))] : [];
  return Buffer.concat([
    box('ftyp', Buffer.from(majorBrand, 'ascii'), Buffer.from([0, 0, 0, 1]), Buffer.from(`${majorBrand}isom`, 'ascii')),
    box('moov', box('uuid', metadataUuid, ...metadata)),
    ...preview,
  ]);
}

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
    const result = await readExif(write(cr3({ small: makeJpeg(16, 12) })));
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
    const file = write(cr3({ small, large }));
    const fast = await readCr3Preview(file, false);
    const highQuality = await readCr3Preview(file, true);
    assert(fast);
    assert(highQuality);
    assert.deepStrictEqual(Buffer.from(fast.bytes), small.bytes);
    assert.deepStrictEqual(Buffer.from(highQuality.bytes), large.bytes);
    assert.strictEqual(fast.orientation, 6);
    assert.strictEqual(highQuality.orientation, 6);
  });

  it('preserves the photo metadata without GPS or a preview', async () => {
    const file = write(cr3({ gps: null }));
    const result = await readExif(file);
    assert.strictEqual(result.parse, 'ok');
    if (result.parse !== 'ok') return;
    assert(result.output.DateTimeOriginal instanceof Date);
    assert.strictEqual(result.output.latitude, undefined);
    assert.strictEqual(result.output.longitude, undefined);
    assert.strictEqual(await readCr3Preview(file, false), null);
  });

  it('preserves the photo metadata when the GPS directory is outside its TIFF box', async () => {
    const gps = tiff(ascii(1, 'S'));
    gps.writeUInt32LE(gps.length + 1, 4);
    const result = await readExif(write(cr3({ gps })));
    assert.strictEqual(result.parse, 'ok');
    if (result.parse !== 'ok') return;
    assert(result.output.DateTimeOriginal instanceof Date);
    assert.strictEqual(result.output.latitude, undefined);
    assert.strictEqual(result.output.longitude, undefined);
  });

  it('leaves a preview already stored upright alone', async () => {
    const portrait = makeJpeg(32, 48);
    const result = await readCr3Preview(write(cr3({ large: portrait })), true);
    assert(result);
    assert.deepStrictEqual(Buffer.from(result.bytes), portrait.bytes);
    assert.strictEqual(result.orientation, 1);
  });

  it('falls back to the small JPEG when the larger preview is cut short', async () => {
    const small = makeJpeg(16, 12);
    const large = makeJpeg(48, 32);
    const truncated = { ...large, bytes: large.bytes.subarray(0, -2) };
    const result = await readCr3Preview(write(cr3({ small, large: truncated })), true);
    assert(result);
    assert.deepStrictEqual(Buffer.from(result.bytes), small.bytes);
  });

  it('falls back to the small JPEG when the larger preview has an unsupported frame', async () => {
    const small = makeJpeg(16, 12);
    const large = makeJpeg(48, 32);
    const frame = large.bytes.indexOf(Buffer.from([0xff, 0xc0]));
    assert(frame >= 0);
    large.bytes[frame + 1] = 0xc3; // Lossless JPEG
    const result = await readCr3Preview(write(cr3({ small, large })), true);
    assert(result);
    assert.deepStrictEqual(Buffer.from(result.bytes), small.bytes);
  });

  it('keeps intact metadata and the small JPEG when trailing image data is cut short', async () => {
    const small = makeJpeg(16, 12);
    const samples = [
      cr3({ small, large: makeJpeg(48, 32) }).subarray(0, -20),
      Buffer.concat([cr3({ small }), box('mdat', Buffer.alloc(16)).subarray(0, -8)]),
    ];
    for (const sample of samples) {
      const file = write(sample);
      const exif = await readExif(file);
      assert.strictEqual(exif.parse, 'ok');
      if (exif.parse === 'ok') assert(exif.output.DateTimeOriginal instanceof Date);
      const preview = await readCr3Preview(file, true);
      assert(preview);
      assert.deepStrictEqual(Buffer.from(preview.bytes), small.bytes);
    }
  });

  it('rejects an incomplete box or a different container', async () => {
    const truncated = write(cr3().subarray(0, -1));
    assert.notStrictEqual((await readExif(truncated)).parse, 'ok');
    assert.strictEqual(await readCr3Preview(truncated, true), null);
    const otherFileType = write(cr3({ majorBrand: 'mp42' }));
    assert.notStrictEqual((await readExif(otherFileType)).parse, 'ok');
    assert.strictEqual(await readCr3Preview(otherFileType, true), null);
  });

  it('does not take a Canon RAW movie for a still photo just because it has the same container brand', async () => {
    const file = write(cr3({ codec: 'CanonCRM', small: makeJpeg(16, 12) }));
    assert.notStrictEqual((await readExif(file)).parse, 'ok');
    assert.strictEqual(await readCr3Preview(file, false), null);
  });
});
