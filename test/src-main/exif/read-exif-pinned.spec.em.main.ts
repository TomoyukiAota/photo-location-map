import assert from 'assert';
import { createHash } from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { readerVersion } from '../../../src-main/exif/photo-data-cache.js';
import { readExif } from '../../../src-main/exif/read-exif.js';
import type { ExifReadResult } from '../../../src-shared/exif/exif-read-result.js';
import { jpegWithCutShortExifThumbnail } from '../../test-util/jpeg-with-cut-short-exif-thumbnail.mjs';
import { jpegWithSwappedExifSize } from '../../test-util/jpeg-with-swapped-exif-size.mjs';
import { jpegWithoutExifThumbnail } from '../../test-util/jpeg-without-exif-thumbnail.mjs';
import { repositoryPath } from '../../test-util/repository.js';
import { geoTiffAsGdalWrites, jpegOfColor, multispectralBand, tiffFile } from '../../test-util/tiff-file.mjs';
import { tiffWithDirectoriesAfterPixels } from '../../test-util/tiff-with-directories-after-pixels.mjs';

// TL;DR: What readExif() gives of the test photos, pinned with readerVersion of the photo data cache, so that a change
// of what it gives fails here, and what the failure prints to pin passes only with readerVersion bumped.
// Details: The photo data cache (src-main/exif/photo-data-cache.ts) gives a photo that has not changed on disk as
// readExif() gave it when the photo was kept, until readerVersion changes, which has every photo read again. A change
// of what readExif() gives without a bump would leave the unchanged photos of every user as they were read before,
// such as without a field that it reads now, until the user deletes the cache from the Cache tab.

/** The photos of the repository, by their paths in it. */
const photosOfRepository = [
  'test/test-resources/actual-photos/Apple Park/IMG_5769.JPG',
  'test/test-resources/actual-photos/Gold Coast/IMG_1579.JPG',
  'test/test-resources/actual-photos/Kobe/IMG_4676.JPG',
  'test/test-resources/actual-photos/Unga/IMG_2581.JPG',
  'test/test-resources/actual-photos/Unga/IMG_2581_WithoutGpsInfo.JPG',
  'test/e2e/fixtures/faces/astronaut-crew.jpg',
  'test/e2e/fixtures/faces/astronaut-portrait.jpg',
  'test/e2e/fixtures/demo.heic',
  'test/e2e/fixtures/demo-with-thumbnail.heic',
  'test/e2e/fixtures/uniform-tiles.heic',
  'test/e2e/fixtures/IMG_0028-without-sensor-data.CR3',
  'test/e2e/fixtures/EOS-R5-Mark-II-HDR-PQ-without-sensor-data.CR3',
];

const kobe = () => fs.readFileSync(repositoryPath('test', 'test-resources', 'actual-photos', 'Kobe', 'IMG_4676.JPG'));
const unga = () => fs.readFileSync(repositoryPath('test', 'test-resources', 'actual-photos', 'Unga', 'IMG_2581.JPG'));

/** JPEGs made here, by what they are, for what no photo of the repository has. */
const madeJpegs: Record<string, () => Uint8Array> = {
  'Kobe/IMG_4676.JPG, with its EXIF thumbnail cut short': () => jpegWithCutShortExifThumbnail(kobe()),
  'Kobe/IMG_4676.JPG, without its EXIF thumbnail': () => jpegWithoutExifThumbnail(kobe()),
  'Unga/IMG_2581.JPG, with the size in its EXIF data swapped': () => jpegWithSwappedExifSize(unga()),
  'A JPEG of its start and its end alone, without EXIF data': () => Uint8Array.from([0xff, 0xd8, 0xff, 0xd9]),
};

/** TIFF files made here, by what they are, whose thumbnails the main process reads itself (src-main/tiff/). */
const madeTiffs: Record<string, () => Uint8Array> = {
  'A TIFF file whose directories come after its pixels, without a thumbnail': () =>
    tiffWithDirectoriesAfterPixels(34.688075, 135.195861, '2024:04:01 09:30:00'),
  'A TIFF file with Photoshop\'s thumbnail, turned by its orientation': () => tiffFile({ orientation: 6, dateTime: '2024:04:01 09:30:00',
    location: { latitude: 35.91480277777778, longitude: 139.91087222222222 }, photoshopThumbnail: jpegOfColor(160, 120, [200, 30, 30]),
    pages: [{ width: 64, height: 48, samples: () => [1, 2, 3], compression: 'lzw' }] }),
  'A TIFF file whose values come right before their directories, as MicaSense\'s cameras write them': () => tiffFile({
    valuesBeforeDirectories: true, make: 'MicaSense', dateTime: '2022:04:06 18:50:25', orientation: 1,
    location: { latitude: 47.7036143, longitude: -122.1414373 }, pages: [multispectralBand()] }),
  'A GeoTIFF in UTM, as GDAL writes an orthomosaic, without EXIF data': () => tiffFile({
    geoTiff: geoTiffAsGdalWrites({ epsg: 32653, citation: 'WGS 84 / UTM zone 53N', x: 517924.2109702531, y: 3838482.1080686646, pixelSize: 0.5 }),
    pages: [{ width: 64, height: 48, samples: () => [90, 120, 60] }] }),
  'A GeoTIFF in Japan\'s Plane Rectangular CS IX of JGD2011, by its EPSG code alone, as GDAL writes it': () => tiffFile({
    geoTiff: geoTiffAsGdalWrites({ epsg: 6677, citation: 'JGD2011 / Japan Plane Rectangular CS IX', x: 6982.004975854255, y: -9437.60844821748,
      pixelSize: 0.5 }),
    pages: [{ width: 64, height: 48, samples: () => [90, 120, 60] }] }),
  'A BigTIFF file of a band, with its location, of which exifr gave nothing': () => tiffFile({ bigTiff: true, make: 'MicaSense',
    dateTime: '2022:04:06 18:50:25', orientation: 1, location: { latitude: 47.7036143, longitude: -122.1414373 }, pages: [multispectralBand()] }),
  'A TIFF file with a GPS directory but no EXIF directory, after its first 64 KB, of which exifr gave nothing': () => tiffFile({
    location: { latitude: -33.8568, longitude: 151.2153 }, pages: [multispectralBand()] }),
};

const twoDigits = (value: number) => String(value).padStart(2, '0');

/**
 * `date` as its time on the clock of the local time zone. readExif() makes a Date of the EXIF data's date and time in
 * the local time zone, as exifr made it, so that this is the same in every time zone, whereas the Date itself is not:
 * the runners of CI are in UTC, and the owner's computer is in JST.
 */
function localClockOf(date: Date): string {
  return `${date.getFullYear()}-${twoDigits(date.getMonth() + 1)}-${twoDigits(date.getDate())} `
    + `${twoDigits(date.getHours())}:${twoDigits(date.getMinutes())}:${twoDigits(date.getSeconds())}`
    + `.${String(date.getMilliseconds()).padStart(3, '0')}`;
}

/** `value` as it is pinned: a Date as its time on the local clock, and bytes as their length and SHA-256. */
function pinnable(value: unknown): unknown {
  if (value instanceof Date)
    return { localClock: localClockOf(value) };
  if (value instanceof Uint8Array)
    return { bytes: value.length, sha256: createHash('sha256').update(value).digest('hex') };
  if (Array.isArray(value))
    return value.map(pinnable);
  if (value !== null && typeof value === 'object')
    return Object.fromEntries(Object.entries(value).map(([key, each]) => [key, pinnable(each)]));
  return value;
}

/** What readExif() gave, as it is pinned, without the times that it took, which differ each time. */
function pinnableResult(result: ExifReadResult): unknown {
  if (result.parse !== 'ok')
    return pinnable(result);
  const { parseMs: _parseMs, thumbnailMs: _thumbnailMs, ...rest } = result;
  return pinnable(rest);
}

/**
 * What readExif() gave of each photo with the readerVersion here. Each of them is one that the photo data cache keeps:
 * none failed, and none has a thumbnail that could not be extracted, or one that comes with its bytes.
 * Pin here what a failure prints, with readerVersion of the cache bumped to its number: results changed here by hand,
 * with the readerVersion here as it was, would pass without the bump.
 */
const pinned = {
  readerVersion: 7,
  results: {
    'test/test-resources/actual-photos/Apple Park/IMG_5769.JPG': {
      parse: 'ok',
      output: {
        DateTimeOriginal: { localClock: '2019-03-16 17:29:58.000' }, ExifImageHeight: 3024, ExifImageWidth: 4032,
        latitude: 37.33255833333334, longitude: -122.00566111111111, Orientation: 6, Make: 'Apple',
      },
      frame: { width: 4032, height: 3024 },
      thumbnail: { kind: 'jpeg', width: 120, height: 160 },
    },
    'test/test-resources/actual-photos/Gold Coast/IMG_1579.JPG': {
      parse: 'ok',
      output: {
        DateTimeOriginal: { localClock: '2013-12-18 15:43:34.000' }, ExifImageHeight: 2448, ExifImageWidth: 3264,
        latitude: -28.006441666666667, longitude: 153.42967222222222, Orientation: 6, Make: 'Apple',
      },
      frame: { width: 3264, height: 2448 },
      thumbnail: { kind: 'jpeg', width: 120, height: 160 },
    },
    'test/test-resources/actual-photos/Kobe/IMG_4676.JPG': {
      parse: 'ok',
      output: {
        DateTimeOriginal: { localClock: '2017-12-16 20:11:22.000' }, ExifImageHeight: 3024, ExifImageWidth: 4032,
        latitude: 34.688075, longitude: 135.19586111111113, Orientation: 1, Make: 'Apple',
      },
      frame: { width: 4032, height: 3024 },
      thumbnail: { kind: 'jpeg', width: 160, height: 120 },
    },
    'test/test-resources/actual-photos/Unga/IMG_2581.JPG': {
      parse: 'ok',
      output: {
        DateTimeOriginal: { localClock: '2015-01-08 12:30:51.000' }, ExifImageHeight: 3264, ExifImageWidth: 2448,
        latitude: 35.91480277777778, longitude: 139.91087222222222, Orientation: 1, Make: 'Apple',
      },
      frame: { width: 2448, height: 3264 },
      thumbnail: { kind: 'jpeg', width: 160, height: 120 },
    },
    'test/test-resources/actual-photos/Unga/IMG_2581_WithoutGpsInfo.JPG': {
      parse: 'ok',
      output: {
        DateTimeOriginal: { localClock: '2015-01-08 12:30:51.000' }, ExifImageHeight: 3264, ExifImageWidth: 2448,
        Orientation: 1, Make: 'Apple',
      },
      frame: { width: 2448, height: 3264 },
      thumbnail: { kind: 'jpeg', width: 160, height: 120 },
    },
    'test/e2e/fixtures/faces/astronaut-crew.jpg': {
      parse: 'ok',
      output: {
        DateTimeOriginal: { localClock: '2004-07-01 10:00:00.000' }, latitude: 29.5593, longitude: -95.08999999999999,
        Make: 'NASA',
      },
      frame: { width: 640, height: 511 },
      thumbnail: null,
    },
    'test/e2e/fixtures/faces/astronaut-portrait.jpg': {
      parse: 'ok',
      output: {
        DateTimeOriginal: { localClock: '1999-07-01 10:00:00.000' }, latitude: 29.5593, longitude: -95.08999999999999,
        Make: 'NASA',
      },
      frame: { width: 512, height: 640 },
      thumbnail: null,
    },
    'test/e2e/fixtures/demo.heic': {
      parse: 'ok',
      output: {
        DateTimeOriginal: { localClock: '2019-03-16 17:29:58.000' }, ExifImageHeight: 3024, ExifImageWidth: 4032,
        latitude: 37.33255833333334, longitude: -122.00566111111111, Orientation: 6, Make: 'Apple',
      },
      frame: null,
      thumbnail: null,
    },
    'test/e2e/fixtures/demo-with-thumbnail.heic': {
      parse: 'ok',
      output: {
        DateTimeOriginal: { localClock: '2019-03-16 17:29:58.000' }, ExifImageHeight: 1512, ExifImageWidth: 2016,
        latitude: 37.33255833333334, longitude: -122.00566111111111, Orientation: 6, Make: 'Apple',
      },
      frame: null,
      thumbnail: null,
    },
    'test/e2e/fixtures/uniform-tiles.heic': { parse: 'empty' },
    'test/e2e/fixtures/IMG_0028-without-sensor-data.CR3': {
      parse: 'ok',
      output: {
        DateTimeOriginal: { localClock: '2023-10-27 06:52:37.000' }, ExifImageHeight: 4000, ExifImageWidth: 6000,
        latitude: 30.785623333333334, longitude: -92.26705166666666, Orientation: 1, Make: 'Canon',
      },
      frame: null,
      thumbnail: null,
    },
    'test/e2e/fixtures/EOS-R5-Mark-II-HDR-PQ-without-sensor-data.CR3': {
      parse: 'ok',
      output: {
        DateTimeOriginal: { localClock: '2024-08-20 12:16:04.000' }, ExifImageHeight: 5464, ExifImageWidth: 8192,
        Orientation: 1, Make: 'Canon',
      },
      frame: null,
      thumbnail: null,
    },
    'Kobe/IMG_4676.JPG, with its EXIF thumbnail cut short': {
      parse: 'ok',
      output: {
        DateTimeOriginal: { localClock: '2017-12-16 20:11:22.000' }, ExifImageHeight: 3024, ExifImageWidth: 4032,
        latitude: 34.688075, longitude: 135.19586111111113, Orientation: 1, Make: 'Apple',
      },
      frame: { width: 4032, height: 3024 },
      thumbnail: { kind: 'cut-short' },
    },
    'Kobe/IMG_4676.JPG, without its EXIF thumbnail': {
      parse: 'ok',
      output: {
        DateTimeOriginal: { localClock: '2017-12-16 20:11:22.000' }, ExifImageHeight: 3024, ExifImageWidth: 4032,
        latitude: 34.688075, longitude: 135.19586111111113, Orientation: 1, Make: 'Apple',
      },
      frame: { width: 4032, height: 3024 },
      thumbnail: null,
    },
    'Unga/IMG_2581.JPG, with the size in its EXIF data swapped': {
      parse: 'ok',
      output: {
        DateTimeOriginal: { localClock: '2015-01-08 12:30:51.000' }, ExifImageHeight: 2448, ExifImageWidth: 3264,
        latitude: 35.91480277777778, longitude: 139.91087222222222, Orientation: 1, Make: 'Apple',
      },
      frame: { width: 2448, height: 3264 },
      thumbnail: { kind: 'jpeg', width: 160, height: 120 },
    },
    'A JPEG of its start and its end alone, without EXIF data': { parse: 'empty' },
    'A TIFF file whose directories come after its pixels, without a thumbnail': {
      parse: 'ok',
      output: { DateTimeOriginal: { localClock: '2024-04-01 09:30:00.000' }, latitude: 34.688075, longitude: 135.19586111111113 },
      frame: null,
      thumbnail: null,
    },
    'A TIFF file with Photoshop\'s thumbnail, turned by its orientation': {
      parse: 'ok',
      output: {
        DateTimeOriginal: { localClock: '2024-04-01 09:30:00.000' }, latitude: 35.91480277777778, longitude: 139.91087222222222,
        Orientation: 6,
      },
      frame: null,
      thumbnail: { kind: 'jpeg', width: 120, height: 160 },
    },
    'A TIFF file whose values come right before their directories, as MicaSense\'s cameras write them': {
      parse: 'ok',
      output: {
        DateTimeOriginal: { localClock: '2022-04-06 18:50:25.000' }, latitude: 47.70361388888889, longitude: -122.14143611111112,
        Orientation: 1, Make: 'MicaSense',
      },
      frame: null,
      thumbnail: null,
    },
    'A GeoTIFF in UTM, as GDAL writes an orthomosaic, without EXIF data': {
      parse: 'ok',
      output: { latitude: 34.688075, longitude: 135.195861 },
      frame: null,
      thumbnail: null,
    },
    'A GeoTIFF in Japan\'s Plane Rectangular CS IX of JGD2011, by its EPSG code alone, as GDAL writes it': {
      parse: 'ok',
      output: { latitude: 35.91480277777913, longitude: 139.910872222223 },
      frame: null,
      thumbnail: null,
    },
    'A BigTIFF file of a band, with its location, of which exifr gave nothing': {
      parse: 'ok',
      output: {
        DateTimeOriginal: { localClock: '2022-04-06 18:50:25.000' }, latitude: 47.70361388888889, longitude: -122.14143611111112,
        Orientation: 1, Make: 'MicaSense',
      },
      frame: null,
      thumbnail: null,
    },
    'A TIFF file with a GPS directory but no EXIF directory, after its first 64 KB, of which exifr gave nothing': {
      parse: 'ok',
      output: { latitude: -33.8568, longitude: 151.21529999999998 },
      frame: null,
      thumbnail: null,
    },
  },
};

describe('What readExif() gives of the test photos (in main process)', () => {
  let directory: string;
  beforeEach(() => { directory = fs.mkdtempSync(path.join(os.tmpdir(), 'plm-read-exif-pinned-')); });
  afterEach(() => fs.rmSync(directory, { recursive: true, force: true }));

  it('is what was pinned with readerVersion of the photo data cache', async () => {
    const results: Record<string, unknown> = {};
    for (const photo of photosOfRepository)
      results[photo] = pinnableResult(await readExif(repositoryPath(...photo.split('/'))));
    for (const [index, [name, make]] of Object.entries(madeJpegs).entries()) {
      const file = path.join(directory, `${index}.JPG`);
      fs.writeFileSync(file, make());
      results[name] = pinnableResult(await readExif(file));
    }
    for (const [index, [name, make]] of Object.entries(madeTiffs).entries()) {
      const file = path.join(directory, `${index}.tif`);
      fs.writeFileSync(file, make());
      results[name] = pinnableResult(await readExif(file));
    }

    const now = { readerVersion, results };
    // What to pin is printed with a readerVersion after the one pinned here, so that pinning it fails until
    // readerVersion of the cache is that too: pinning what a failure prints is easily done without the bump.
    const toPin = { readerVersion: Math.max(readerVersion, pinned.readerVersion + 1), results };
    assert.deepStrictEqual(now, pinned, [
      'What readExif() gives of the test photos, or readerVersion, is not what was pinned here.',
      'The photo data cache gives a photo that has not changed on disk as readExif() gave it when the photo was kept,',
      'until readerVersion changes, which has every photo read again.',
      'Pin here what readExif() gives now, below, which has a readerVersion after the one pinned here, and set',
      'readerVersion in src-main/exif/photo-data-cache.ts to that number too: the test fails until both are so.',
      JSON.stringify(toPin, null, 2),
    ].join('\n'));
  });
});
