import assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { readCr3Preview } from '../../../src-main/cr3/cr3-preview.js';
import { readExif } from '../../../src-main/exif/read-exif.js';
import { ascii, box, makeCr3Fixture, makeJpeg, tiff } from '../../test-util/cr3-fixture.js';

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
    const file = write(makeCr3Fixture({ gps: null }));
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
    const result = await readExif(write(makeCr3Fixture({ gps })));
    assert.strictEqual(result.parse, 'ok');
    if (result.parse !== 'ok') return;
    assert(result.output.DateTimeOriginal instanceof Date);
    assert.strictEqual(result.output.latitude, undefined);
    assert.strictEqual(result.output.longitude, undefined);
  });

  it('leaves a preview already stored upright alone', async () => {
    const portrait = makeJpeg(32, 48);
    const result = await readCr3Preview(write(makeCr3Fixture({ large: portrait })), true);
    assert(result);
    assert.deepStrictEqual(Buffer.from(result.bytes), portrait.bytes);
    assert.strictEqual(result.orientation, 1);
  });

  it('falls back to the small JPEG when the larger preview is cut short', async () => {
    const small = makeJpeg(16, 12);
    const large = makeJpeg(48, 32);
    const truncated = { ...large, bytes: large.bytes.subarray(0, -2) };
    const result = await readCr3Preview(write(makeCr3Fixture({ small, large: truncated })), true);
    assert(result);
    assert.deepStrictEqual(Buffer.from(result.bytes), small.bytes);
  });

  it('falls back to the small JPEG when the larger preview has an unsupported frame', async () => {
    const small = makeJpeg(16, 12);
    const large = makeJpeg(48, 32);
    const frame = large.bytes.indexOf(Buffer.from([0xff, 0xc0]));
    assert(frame >= 0);
    large.bytes[frame + 1] = 0xc3; // Lossless JPEG
    const result = await readCr3Preview(write(makeCr3Fixture({ small, large })), true);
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
      const preview = await readCr3Preview(file, true);
      assert(preview);
      assert.deepStrictEqual(Buffer.from(preview.bytes), small.bytes);
    }
  });

  it('rejects an incomplete box or a different container', async () => {
    const truncated = write(makeCr3Fixture().subarray(0, -1));
    assert.notStrictEqual((await readExif(truncated)).parse, 'ok');
    assert.strictEqual(await readCr3Preview(truncated, true), null);
    const otherFileType = write(makeCr3Fixture({ majorBrand: 'mp42' }));
    assert.notStrictEqual((await readExif(otherFileType)).parse, 'ok');
    assert.strictEqual(await readCr3Preview(otherFileType, true), null);
  });

  it('does not take a Canon RAW movie for a still photo just because it has the same container brand', async () => {
    const file = write(makeCr3Fixture({ codec: 'CanonCRM', small: makeJpeg(16, 12) }));
    assert.notStrictEqual((await readExif(file)).parse, 'ok');
    assert.strictEqual(await readCr3Preview(file, false), null);
  });
});
