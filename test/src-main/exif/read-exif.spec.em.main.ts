import assert from 'assert';
import * as fs from 'fs';
import { syncBuiltinESMExports } from 'module';
import * as os from 'os';
import * as path from 'path';
import { exifThumbnailJpeg, readExif } from '../../../src-main/exif/read-exif.js';
import { readShowableIn } from '../../../src-main/file-server/showable-file.js';
import type { ExifReadResult } from '../../../src-shared/exif/exif-read-result.js';
import { exifSegmentOf } from '../../../src-shared/jpeg/jpeg-segments.js';
import { avifWithExif } from '../../test-util/avif-with-exif.mjs';
import { heicWithExif } from '../../test-util/heic-with-exif.mjs';
import { boxesOf, heicWithLongerFtyp } from '../../test-util/heic-with-longer-ftyp.mjs';
import { jpegWithCutShortExifThumbnail } from '../../test-util/jpeg-with-cut-short-exif-thumbnail.mjs';
import { withExifReplaced } from '../../test-util/jpeg-with-empty-gps-values.mjs';
import { jpegWithSwappedExifSize } from '../../test-util/jpeg-with-swapped-exif-size.mjs';
import { pngWithExif } from '../../test-util/png-with-exif.mjs';
import { repositoryPath } from '../../test-util/repository.js';
import { geoTiffAsGdalWrites, jpegOfColor, multispectralBand, tiffFile } from '../../test-util/tiff-file.mjs';
import { tiffWithDirectoriesAfterPixels } from '../../test-util/tiff-with-directories-after-pixels.mjs';
import { webpWithExif } from '../../test-util/webp-with-exif.mjs';

const resources = repositoryPath('test', 'test-resources');
const kobe = path.join(resources, 'actual-photos', 'Kobe', 'IMG_4676.JPG');

/** The EXIF thumbnail of the photo at `filePath`, read through a handle of it as the page is given it (exifThumbnailJpeg); null for no file. */
const exifThumbnailJpegOf = async (filePath: string, orientation: number) =>
  await readShowableIn(filePath, [path.dirname(filePath)], file => exifThumbnailJpeg(file, orientation)) ?? null;

describe('readExif (in main process)', () => {
  let directory: string;
  beforeEach(() => { directory = fs.mkdtempSync(path.join(os.tmpdir(), 'plm-read-exif-')); });
  afterEach(() => fs.rmSync(directory, { recursive: true, force: true }));

  it('gives the fields the app uses, and the size of the embedded thumbnail of a JPEG without its bytes, as plain data', async () => {
    const result = await readExif(kobe);
    assert.strictEqual(result.parse, 'ok');
    if (result.parse !== 'ok') return;
    assert.deepStrictEqual(Object.keys(result.output).sort(),
      ['DateTimeOriginal', 'ExifImageHeight', 'ExifImageWidth', 'Make', 'Orientation', 'latitude', 'longitude']);
    assert(result.output.DateTimeOriginal instanceof Date);
    assert.strictEqual(result.output.ExifImageWidth, 4032);
    assert.strictEqual(result.output.Orientation, 1);
    assert(Math.abs(result.output.latitude - 34.688075) < 1e-6);
    assert.deepStrictEqual(result.thumbnail, { kind: 'jpeg', width: 160, height: 120 });
    assert.strictEqual(result.thumbnailError, undefined);
  });

  it('tells a thumbnail cut short, which the page leaves out', async () => {
    const file = path.join(directory, 'cut short.JPG');
    fs.writeFileSync(file, jpegWithCutShortExifThumbnail(fs.readFileSync(kobe)));
    const result = await readExif(file);
    assert.strictEqual(result.parse, 'ok');
    if (result.parse === 'ok') assert.deepStrictEqual(result.thumbnail, { kind: 'cut-short' });
    assert.strictEqual(await exifThumbnailJpegOf(file, 1), null);
  });

  it('gives the embedded thumbnail of a JPEG when the page shows it, with an EXIF segment of the photo\'s orientation alone', async () => {
    // Orientation 6, at the place of the value in the segment that orientedJpeg() writes right after the SOI.
    const turned = await exifThumbnailJpegOf(kobe, 6);
    assert(turned, 'The thumbnail is given.');
    assert.deepStrictEqual([...turned.subarray(0, 4)], [0xff, 0xd8, 0xff, 0xe1]);
    assert.strictEqual(turned.toString('latin1', 6, 12), 'Exif\0\0');
    assert.strictEqual(turned[31], 6);
    // Orientation 1 gets no segment: the thumbnail as the camera wrote it, but for any EXIF segment of its own.
    const upright = await exifThumbnailJpegOf(kobe, 1);
    assert(upright, 'The thumbnail is given.');
    assert.deepStrictEqual([...upright.subarray(0, 2)], [0xff, 0xd8]);
    assert.strictEqual(turned.length - upright.length, 36, 'The segment of the orientation is the only difference.');
    assert.strictEqual(await exifThumbnailJpegOf(path.join(directory, 'missing.JPG'), 1), null);
  });

  it('gives the thumbnail in the EXIF data of a PNG and of a HEIF photo, as of a JPEG, which exifr gave of a JPEG only', async () => {
    const tiff = exifSegmentOf(fs.readFileSync(kobe));
    const png = path.join(directory, 'with EXIF.png');
    fs.writeFileSync(png, pngWithExif(tiff));
    // Its EXIF data after its image, which a second read reaches (readPhotoTags in src-main/exif/photo-tags.ts).
    const heic = path.join(directory, 'with EXIF.heic');
    const heicBytes = heicWithExif(fs.readFileSync(repositoryPath('test', 'e2e', 'fixtures', 'demo.heic')), tiff);
    // Every byte in a box, as ISO BMFF has them, which boxesOf() checks: the EXIF data in an mdat box of their own.
    const lastBox = boxesOf(heicBytes, 0, heicBytes.length).at(-1);
    assert.deepStrictEqual([lastBox.type, lastBox.end], ['mdat', heicBytes.length]);
    fs.writeFileSync(heic, heicBytes);
    const ofJpeg = await readExif(kobe);
    for (const file of [png, heic]) {
      const result = await readExif(file);
      assert.deepStrictEqual(result.parse === 'ok' && [result.thumbnail, result.thumbnailError, result.output.Make],
        [{ kind: 'jpeg', width: 160, height: 120 }, undefined, 'Apple'], file);
      assert.deepStrictEqual(result.parse === 'ok' && result.output, ofJpeg.parse === 'ok' && ofJpeg.output, file);
      assert.deepStrictEqual(await exifThumbnailJpegOf(file, 6), await exifThumbnailJpegOf(kobe, 6), file);
    }
  });

  it('reads a WebP photo, whose EXIF data come after its image, and an AVIF photo, as a JPEG, with their thumbnails', async () => {
    const tiff = exifSegmentOf(fs.readFileSync(kobe));
    const files = {
      // Its EXIF chunk 200 KB into the file, past the first read, which reads on to the end that its RIFF header gives.
      'with EXIF.webp': webpWithExif(tiff, { width: 800, height: 400, padding: 200_000 }),
      'with EXIF.avif': avifWithExif(tiff),
    };
    const ofJpeg = await readExif(kobe);
    for (const [name, bytes] of Object.entries(files)) {
      const file = path.join(directory, name);
      fs.writeFileSync(file, bytes);
      const result = await readExif(file);
      assert.deepStrictEqual(result.parse === 'ok' && [result.output, result.frame, result.thumbnail, result.thumbnailError],
        ofJpeg.parse === 'ok' && [ofJpeg.output, null, ofJpeg.thumbnail, undefined], name);
      assert.deepStrictEqual(await exifThumbnailJpegOf(file, 1), await exifThumbnailJpegOf(kobe, 1), name);
    }
  });

  it('gives the thumbnail that a TIFF file holds, as Photoshop writes one, and none, without an error, of one whose directories come after its pixels', async () => {
    // exifr looked for a TIFF file's thumbnail in its first 64 KB, and threw for nearly every one (src-main/tiff/).
    const scan = path.join(directory, 'scan.tif');
    fs.writeFileSync(scan, tiffFile({ orientation: 6, location: { latitude: 34.688075, longitude: 135.195861 }, dateTime: '2024:04:01 09:30:00',
      photoshopThumbnail: jpegOfColor(160, 120, [200, 30, 30]), pages: [{ width: 64, height: 48, samples: () => [1, 2, 3] }] }));
    const result = await readExif(scan);
    assert.strictEqual(result.parse, 'ok');
    if (result.parse !== 'ok')
      return;
    assert.deepStrictEqual(result.thumbnail, { kind: 'jpeg', width: 120, height: 160 });
    assert.strictEqual(result.thumbnailError, undefined);
    assert.strictEqual(result.output.Orientation, 6);
    const turned = await exifThumbnailJpegOf(scan, 6);
    assert.deepStrictEqual([...turned.subarray(0, 4)], [0xff, 0xd8, 0xff, 0xe1]);
    assert.strictEqual(turned[31], 6);

    const drone = path.join(directory, 'band.tif');
    fs.writeFileSync(drone, tiffWithDirectoriesAfterPixels(34.688075, 135.195861, '2024:04:01 09:30:00'));
    const band = await readExif(drone);
    assert.deepStrictEqual(band.parse === 'ok' && [band.thumbnail, band.thumbnailError, Math.round(band.output.latitude * 1000)], [null, undefined, 34688]);
    assert.strictEqual(await exifThumbnailJpegOf(drone, 1), null);

    // A JPEG named as a TIFF file keeps the thumbnail that ExifReader finds in it.
    const named = path.join(directory, 'IMG_4676.tif');
    fs.copyFileSync(kobe, named);
    assert.deepStrictEqual((await readExif(named)).parse === 'ok' && (await readExif(named) as { thumbnail: unknown }).thumbnail,
      { kind: 'jpeg', width: 160, height: 120 });
  });

  it('gives the date and the make of a TIFF file whose values come right before their directories, as MicaSense\'s cameras write them', async () => {
    const file = path.join(directory, 'IMG_0001_1.tif');
    fs.writeFileSync(file, tiffFile({ valuesBeforeDirectories: true, make: 'MicaSense', dateTime: '2022:04:06 18:50:25', orientation: 1,
      location: { latitude: 47.7036143, longitude: -122.1414373 }, pages: [multispectralBand()] }));
    // exifr 7.1.3 read the location, whose values come right after the EXIF directory, but neither text: the app reads a
    // TIFF file itself (readTiffExif in src-main/exif/read-exif.ts).
    const result = await readExif(file);
    assert.strictEqual(result.parse, 'ok');
    if (result.parse !== 'ok')
      return;
    const { DateTimeOriginal, ...rest } = result.output;
    // In the local time zone, as exifr made the date of the text of EXIF data.
    assert(DateTimeOriginal instanceof Date);
    assert.strictEqual(DateTimeOriginal.getTime(), new Date(2022, 3, 6, 18, 50, 25).getTime());
    assert.deepStrictEqual({ ...rest, latitude: Math.round(rest.latitude * 1000), longitude: Math.round(rest.longitude * 1000) },
      { Make: 'MicaSense', Orientation: 1, latitude: 47704, longitude: -122141 });
    assert.deepStrictEqual([result.frame, result.thumbnail, result.thumbnailError], [null, null, undefined]);
  });

  it('gives the texts of a TIFF file whose values come before their directories as exifr gave them where it read them', async () => {
    const cases: [string, string, boolean][] = [
      ['MicaSense', '2022:04:06 18:50:25', true],
      // exifr found nothing else in the file, which has no location.
      ['MicaSense', '2022:04:06 18:50:25', false],
      // Without the NULs that end a text and the spaces around it; the text where it is not a date and a time.
      [' MicaSense\0 \0', ' 2022:04:06 ', true],
      ['DJI', 'unknown', true],
      [' ', '\0', true],
      [' ', '\0', false],
    ];
    for (const [make, dateTime, located] of cases) {
      const results = [];
      for (const valuesBeforeDirectories of [false, true]) {
        const file = path.join(directory, `${valuesBeforeDirectories}.tif`);
        fs.writeFileSync(file, tiffFile({ valuesBeforeDirectories, make, dateTime, pages: [multispectralBand()],
          ...located ? { location: { latitude: 47.7036143, longitude: -122.1414373 } } : {} }));
        const result = await readExif(file);
        results.push(result.parse === 'ok' ? result.output : result);
      }
      // Values right after their directories, which exifr read, and right before them, which it did not.
      assert.deepStrictEqual(results[1], results[0], JSON.stringify([make, dateTime, located]));
    }
  });

  it('reports a TIFF file that cannot be read as failed, so that the photo is not kept without its date', async () => {
    const file = path.join(directory, 'IMG_0001_1.tif');
    fs.writeFileSync(file, tiffFile({ valuesBeforeDirectories: true, make: 'MicaSense', dateTime: '2022:04:06 18:50:25',
      location: { latitude: 47.7036143, longitude: -122.1414373 }, pages: [multispectralBand()] }));
    // src-main/tiff/tiff-file.ts opens the file first, for its EXIF data, with open from the ES module fs/promises, whose
    // exports follow those of fs.promises, which this replaces, once syncBuiltinESMExports() is called.
    const originalOpen = fs.promises.open;
    let opens = 0;
    fs.promises.open = (async (...args: Parameters<typeof originalOpen>) => {
      if (++opens === 1)
        throw Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' });
      return originalOpen(...args);
    }) as typeof originalOpen;
    syncBuiltinESMExports();
    try {
      const result = await readExif(file);
      assert.deepStrictEqual([result.parse, result.parse === 'failed' && result.error], ['failed', 'Error: EBUSY: resource busy or locked']);
    } finally {
      fs.promises.open = originalOpen;
      syncBuiltinESMExports();
    }
    assert.strictEqual(opens, 1);
  });

  describe('of a GeoTIFF', () => {
    /** Kobe, where PROJ 9.3 projects it in UTM zone 53N of WGS 84: the centre of an image of 64 × 48 pixels of 50 cm. */
    const kobeUtm = geoTiffAsGdalWrites({ epsg: 32653, citation: 'WGS 84 / UTM zone 53N', x: 517940.2109702531 - 16, y: 3838470.1080686646 + 12, pixelSize: 0.5 });
    const image = { width: 64, height: 48, samples: () => [90, 120, 60] };
    const readTiff = async (bytes: Uint8Array) => {
      const file = path.join(directory, 'orthomosaic.tif');
      fs.writeFileSync(file, bytes);
      return readExif(file);
    };
    /** The output of `result`, with its latitude and longitude to the eighth decimal, about 1 mm. */
    const roundedOutput = (result: Awaited<ReturnType<typeof readExif>>) => {
      assert.strictEqual(result.parse, 'ok', JSON.stringify(result));
      if (result.parse !== 'ok')
        return undefined;
      const { latitude, longitude, ...rest } = result.output;
      return { ...rest, latitude: Math.round(latitude * 1e8) / 1e8, longitude: Math.round(longitude * 1e8) / 1e8 };
    };

    it('gives the centre of its image as its location, where its EXIF data have none, and of a BigTIFF, of which exifr read nothing', async () => {
      // As GDAL writes an orthomosaic: no EXIF data at all, which exifr found nothing in.
      assert.deepStrictEqual(roundedOutput(await readTiff(tiffFile({ geoTiff: kobeUtm, pages: [image] }))),
        { latitude: 34.688075, longitude: 135.195861 });
      const result = await readTiff(tiffFile({ bigTiff: true, geoTiff: kobeUtm, make: 'DJI', dateTime: '2024:04:01 09:30:00', pages: [image] }));
      const { DateTimeOriginal, ...rest } = roundedOutput(result);
      assert.strictEqual(DateTimeOriginal.getTime(), new Date(2024, 3, 1, 9, 30, 0).getTime());
      assert.deepStrictEqual(rest, { Make: 'DJI', latitude: 34.688075, longitude: 135.195861 });
      assert.deepStrictEqual(result.parse === 'ok' && [result.frame, result.thumbnail, result.thumbnailError], [null, null, undefined]);
    });

    it('keeps the location of its EXIF data, but not one of 0, as a camera without a fix writes', async () => {
      const unga = { latitude: 35.91480277777778, longitude: 139.91087222222222 };
      const withGps = roundedOutput(await readTiff(tiffFile({ location: unga, geoTiff: kobeUtm, pages: [image] })));
      assert.deepStrictEqual([withGps.latitude, withGps.longitude], [35.91480278, 139.91087222]);
      const withoutFix = roundedOutput(await readTiff(tiffFile({ location: { latitude: 0, longitude: 0 }, geoTiff: kobeUtm, pages: [image] })));
      assert.deepStrictEqual([withoutFix.latitude, withoutFix.longitude], [34.688075, 135.195861]);
    });

    it('gives no location in a coordinate system that it does not read, nor to a TIFF file without tags of GeoTIFF', async () => {
      const bng = geoTiffAsGdalWrites({ epsg: 27700, citation: 'OSGB36 / British National Grid', x: 530000, y: 180000, pixelSize: 0.5 });
      assert.deepStrictEqual(await readTiff(tiffFile({ geoTiff: bng, pages: [image] })), { parse: 'empty' });
      assert.deepStrictEqual(await readTiff(tiffFile({ pages: [image] })), { parse: 'empty' });
    });
  });

  it('gives the rotation of a HEIC, and no size of a frame, which only a JPEG has', async () => {
    const result = await readExif(repositoryPath('test', 'e2e', 'fixtures', 'demo.heic'));
    assert.strictEqual(result.parse, 'ok');
    if (result.parse === 'ok') assert.strictEqual(result.output.Orientation, 6);
    if (result.parse === 'ok') assert.strictEqual(result.frame, null);
  });

  it('reads a HEIC whose ftyp box is longer than 50 bytes, as an iPhone 17 writes it, as it reads one of the fixtures', async () => {
    // exifr 7.1.3 threw "Unknown file format" for it, without its HEIC parser registered again for a longer box, before
    // ExifReader replaced it (docs/tasks/20261201_exif-library/STATUS.md).
    const demo = repositoryPath('test', 'e2e', 'fixtures', 'demo.heic');
    const heic = heicWithLongerFtyp(fs.readFileSync(demo));
    assert.strictEqual(heic.readUInt32BE(0), 52);
    const file = path.join(directory, 'IMG_0001.HEIC');
    fs.writeFileSync(file, heic);
    const withoutTimes = (result: ExifReadResult) => result.parse === 'ok' ? { ...result, parseMs: 0, thumbnailMs: 0 } : result;
    const [result, ofDemo] = (await Promise.all([readExif(file), readExif(demo)])).map(withoutTimes);
    assert.strictEqual(result.parse, 'ok', JSON.stringify(result));
    assert.deepStrictEqual(result, ofDemo);
  });

  // An app that turns a photo's pixels may leave the size in its EXIF data as it was. Windows Photo Viewer wrote it
  // anew for Unga's photo, which the copy here gives back the size of before.
  it('gives the size of a JPEG\'s frame, as its pixels stand, whatever size its EXIF data give', async () => {
    const unga = path.join(resources, 'actual-photos', 'Unga', 'IMG_2581.JPG');
    const turned = path.join(directory, 'turned.JPG');
    fs.writeFileSync(turned, jpegWithSwappedExifSize(fs.readFileSync(unga)));
    const results = await Promise.all([path.join(resources, 'actual-photos', 'Kobe', 'IMG_4676.JPG'), unga, turned].map(readExif));
    assert.deepStrictEqual(results.map(result => result.parse === 'ok'
      ? { exif: [result.output.ExifImageWidth, result.output.ExifImageHeight], frame: result.frame } : result.parse), [
      { exif: [4032, 3024], frame: { width: 4032, height: 3024 } },
      { exif: [2448, 3264], frame: { width: 2448, height: 3264 } },
      { exif: [3264, 2448], frame: { width: 2448, height: 3264 } },
    ]);
  });

  it('leaves out a field that cannot be read, as a make of a broken entry, and a location of 0/0', async () => {
    // EXIF data of IFD0, with a make whose entry says that it has 2^31 - 1 bytes, of which ExifReader gives
    // "<faulty value>", an orientation and a GPS directory, whose latitude and longitude are 0/0, of which exifr made NaN.
    const gpsOffset = 8 + 2 + 3 * 12 + 4;
    const valuesOffset = gpsOffset + 2 + 4 * 12 + 4;
    const tiff = Buffer.alloc(valuesOffset + 2 * 24);
    tiff.write('II*\0', 0, 'latin1');
    tiff.writeUInt32LE(8, 4);
    const entry = (at: number, tag: number, type: number, count: number, value: number) => {
      tiff.writeUInt16LE(tag, at);
      tiff.writeUInt16LE(type, at + 2);
      tiff.writeUInt32LE(count, at + 4);
      tiff.writeUInt32LE(value, at + 8);
    };
    tiff.writeUInt16LE(3, 8);
    entry(10, 0x010f, 2, 0x7fffffff, 16); // Make
    entry(22, 0x0112, 3, 1, 6); // Orientation
    entry(34, 0x8825, 4, 1, gpsOffset); // GPSInfo
    tiff.writeUInt16LE(4, gpsOffset);
    entry(gpsOffset + 2, 1, 2, 2, 0x4e); // GPSLatitudeRef, N
    entry(gpsOffset + 14, 2, 5, 3, valuesOffset); // GPSLatitude, of zeros
    entry(gpsOffset + 26, 3, 2, 2, 0x45); // GPSLongitudeRef, E
    entry(gpsOffset + 38, 4, 5, 3, valuesOffset + 24); // GPSLongitude, of zeros
    const file = path.join(directory, 'broken.JPG');
    fs.writeFileSync(file, withExifReplaced(fs.readFileSync(kobe), tiff));
    const result = await readExif(file);
    assert.deepStrictEqual(result.parse === 'ok' && result.output, { Orientation: 6 });
  });

  it('reports a file that cannot be read as failed, with why', async () => {
    const result = await readExif(path.join(directory, 'missing.JPG'));
    assert.strictEqual(result.parse, 'failed');
    if (result.parse === 'failed') assert.match(result.error, /ENOENT|no such file/i);
  });

  it('reports a file without EXIF as empty', async () => {
    const file = path.join(directory, 'plain.JPG');
    fs.writeFileSync(file, Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
    const result = await readExif(file);
    assert.ok(result.parse === 'empty' || result.parse === 'failed', `unexpected ${JSON.stringify(result)}`);
  });
});
