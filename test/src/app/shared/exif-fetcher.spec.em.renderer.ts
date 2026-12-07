import { createDirectoryTree } from '../../../../src-shared/dir-tree/create-directory-tree.js';
import assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { nearlyEqual } from '../../../test-util/number-comparison.js';
import { ExifFetcher, PathExifPair } from '../../../../src/app/shared/exif-fetcher/exif-fetcher.js';
import { exifReadFailures } from '../../../../src/app/shared/exif-fetcher/exif-read-failures.js';
import { isExifThumbnailOnItsSide } from '../../../../src/app/shared/exif-thumbnail-on-its-side.js';
import { fetchExifOfPhoto } from '../../../../src/app/shared/exif-fetcher/fetch-exif-of-photos.js';
import { repositoryPath } from '../../../test-util/repository.js';
import { jpegWithCutShortExifThumbnail } from '../../../test-util/jpeg-with-cut-short-exif-thumbnail.mjs';
import { jpegWithEmptyGpsValues } from '../../../test-util/jpeg-with-empty-gps-values.mjs';
import { jpegWithSwappedExifSize } from '../../../test-util/jpeg-with-swapped-exif-size.mjs';
import { jpegWithThumbnailLinkPastExif } from '../../../test-util/jpeg-with-thumbnail-link-past-exif.mjs';
import { pngWithExif } from '../../../test-util/png-with-exif.mjs';
import { tiffWithDirectoriesAfterPixels } from '../../../test-util/tiff-with-directories-after-pixels.mjs';
import { exifSegmentOf } from '../../../../src-shared/jpeg/jpeg-segments.js';

const testResourceDirectory = repositoryPath('test', 'test-resources');

/**
 * `tiff`, the TIFF structure of EXIF data, with the thumbnail that its second directory links to replaced by
 * `thumbnail`, added at its end.
 */
function withThumbnailReplaced(tiff: Uint8Array, thumbnail: Uint8Array): Buffer {
  const bytes = Buffer.concat([tiff, thumbnail]);
  const littleEndian = bytes.toString('latin1', 0, 2) === 'II';
  const u16 = (at: number) => littleEndian ? bytes.readUInt16LE(at) : bytes.readUInt16BE(at);
  const u32 = (at: number) => littleEndian ? bytes.readUInt32LE(at) : bytes.readUInt32BE(at);
  const ifd0 = u32(4);
  const ifd1 = u32(ifd0 + 2 + 12 * u16(ifd0));
  for (let entry = ifd1 + 2; entry < ifd1 + 2 + 12 * u16(ifd1); entry += 12) {
    // JPEGInterchangeFormat and JPEGInterchangeFormatLength, each a LONG.
    const value = u16(entry) === 0x0201 ? tiff.length : u16(entry) === 0x0202 ? thumbnail.length : undefined;
    if (value !== undefined)
      littleEndian ? bytes.writeUInt32LE(value, entry + 8) : bytes.writeUInt32BE(value, entry + 8);
  }
  return bytes;
}

describe('fetchExifOfPhoto', () => {
  let directory: string;

  beforeEach(() => {
    directory = fs.mkdtempSync(path.join(os.tmpdir(), 'plm-exif-fetcher-'));
  });

  afterEach(() => {
    fs.rmSync(directory, { recursive: true, force: true });
  });

  // exifr 7.1.3 gave the text "NaNNaN" for such a file, which Leaflet threw on. ExifReader, which replaced it
  // (docs/tasks/20261201_exif-library/STATUS.md), gives none of the fields that the app reads: the photo has no Exif.
  it('should give no EXIF data for a photo whose EXIF data are a GPS block whose values are empty', async () => {
    const filePath = path.join(directory, 'empty-gps.JPG');
    const source = fs.readFileSync(path.join(testResourceDirectory, 'actual-photos', 'Kobe', 'IMG_4676.JPG'));
    fs.writeFileSync(filePath, jpegWithEmptyGpsValues(source));
    exifReadFailures.clear();

    assert.strictEqual(await fetchExifOfPhoto(filePath, 0), null);
    assert.deepStrictEqual(exifReadFailures.reasons, []);
  });

  // An app turned the pixels of Unga's photo by a quarter, and left its thumbnail as it was; in the copy here, it left
  // the size in its EXIF data as it was too, which Windows Photo Viewer wrote anew. The frame says how the pixels stand.
  it('should find the EXIF thumbnail on its side by the size of the frame, where the EXIF data give the size of before', async () => {
    const filePath = path.join(directory, 'turned.JPG');
    const source = fs.readFileSync(path.join(testResourceDirectory, 'actual-photos', 'Unga', 'IMG_2581.JPG'));
    fs.writeFileSync(filePath, jpegWithSwappedExifSize(source));

    const exif = await fetchExifOfPhoto(filePath, 0);
    assert.deepStrictEqual({ ...exif.imageDimensions }, { width: 2448, height: 3264 });
    assert.deepStrictEqual({ ...exif.thumbnail.dimensions }, { width: 160, height: 120 });
    assert.strictEqual(isExifThumbnailOnItsSide(exif), true);
  });

  // The page would show the rows of the thumbnail that it could decode, and the others empty, without an error.
  it('should give no thumbnail for a photo whose EXIF thumbnail is cut short, and the rest of its EXIF data, counted by why', async () => {
    const filePath = path.join(directory, 'Trip to Kyoto 0002.JPG');
    const source = fs.readFileSync(path.join(testResourceDirectory, 'actual-photos', 'Kobe', 'IMG_4676.JPG'));
    fs.writeFileSync(filePath, jpegWithCutShortExifThumbnail(source));
    exifReadFailures.clear();

    const exif = await fetchExifOfPhoto(filePath, 0);
    assert(exif !== null);
    assert.strictEqual(exif.thumbnail, null);
    assert(nearlyEqual(exif.gpsInfo.latLng.latitude, 34.688075, 1.0e-5));
    assert(exif.dateTimeOriginal);
    assert.deepStrictEqual(exifReadFailures.reasons, [{ reason: 'thumbnail-cut-short', files: 1 }]);
    // The photo as it was has its thumbnail, whole.
    exifReadFailures.clear();
    fs.writeFileSync(filePath, source);
    assert.deepStrictEqual({ ...(await fetchExifOfPhoto(filePath, 0)).thumbnail.dimensions }, { width: 160, height: 120 });
    assert.deepStrictEqual(exifReadFailures.reasons, []);
  });

  // exifr looked for a TIFF file's thumbnail in its first 64 KB, and threw for one whose directories lie past them, as
  // libtiff and ImageIO write a file, after its pixels: the main process reads a TIFF file's thumbnail itself
  // (src-main/tiff/tiff-file.ts). The photo has its location and its date, and no failure is counted for it.
  it('should give the EXIF data of a TIFF file whose directories lie past its first 64 KB, without a thumbnail or a failure', async () => {
    const filePath = path.join(directory, 'Trip to Kyoto 0004.tif');
    fs.writeFileSync(filePath, tiffWithDirectoriesAfterPixels(34.688075, 135.195861, '2024:04:01 09:30:00'));
    exifReadFailures.clear();

    const exif = await fetchExifOfPhoto(filePath, 0);
    assert(exif !== null);
    assert(nearlyEqual(exif.gpsInfo.latLng.latitude, 34.688075, 1.0e-5));
    assert(nearlyEqual(exif.gpsInfo.latLng.longitude, 135.195861, 1.0e-5));
    assert(exif.dateTimeOriginal);
    assert.strictEqual(exif.thumbnail, undefined);
    assert.deepStrictEqual(exifReadFailures.reasons, []);
  });

  // exifr 7.1.3 threw "RangeError: Offset is outside the bounds of the DataView" so too, for a JPEG whose EXIF data
  // link to the thumbnail's IFD past their end, which was counted as extract-failed. ExifReader finds no thumbnail there.
  it('should give the EXIF data of a JPEG whose EXIF data link to the thumbnail past their end, without a thumbnail or a failure', async () => {
    const filePath = path.join(directory, 'Trip to Kyoto 0003.JPG');
    const source = fs.readFileSync(path.join(testResourceDirectory, 'actual-photos', 'Kobe', 'IMG_4676.JPG'));
    fs.writeFileSync(filePath, jpegWithThumbnailLinkPastExif(source));
    exifReadFailures.clear();

    const exif = await fetchExifOfPhoto(filePath, 0);
    assert(exif !== null);
    assert(nearlyEqual(exif.gpsInfo.latLng.latitude, 34.688075, 1.0e-5));
    assert(exif.dateTimeOriginal);
    assert.strictEqual(exif.cameraMake, 'Apple');
    assert.strictEqual(exif.thumbnail, undefined);
    assert.deepStrictEqual(exifReadFailures.reasons, []);
  });

  // An EXIF thumbnail that is not a JPEG whose frame the page decodes is turned on a canvas from its bytes, which became
  // a text of base64 with all of them as the arguments of one call: that call threw for too many, outside what turns a
  // failure into a photo without a thumbnail, and the photo lost all of its EXIF data. A JPEG's EXIF data are under 64
  // KB, in an APP1 segment, but not a PNG's or a HEIF photo's.
  it('should give the EXIF data of a PNG whose EXIF thumbnail is too large to turn as text, without the thumbnail, counted by why', async () => {
    const filePath = path.join(directory, 'Trip to Kyoto 0005.png');
    const tiff = exifSegmentOf(fs.readFileSync(path.join(testResourceDirectory, 'actual-photos', 'Kobe', 'IMG_4676.JPG')));
    fs.writeFileSync(filePath, pngWithExif(withThumbnailReplaced(tiff, new Uint8Array(1_000_000).fill(7))));
    exifReadFailures.clear();

    const exif = await fetchExifOfPhoto(filePath, 0);
    assert(exif !== null);
    assert(nearlyEqual(exif.gpsInfo.latLng.latitude, 34.688075, 1.0e-5));
    assert(exif.dateTimeOriginal);
    assert.strictEqual(exif.thumbnail, null);
    const [reason, ...others] = exifReadFailures.reasons;
    assert.deepStrictEqual(others, []);
    assert.deepStrictEqual([reason.reason.split(':')[0], reason.files], ['rotate-failed', 1]);
  });

  it('should count a file that cannot be read by why, without its name', async () => {
    const filePath = path.join(directory, 'Trip to Kyoto 0001.jpg');
    fs.writeFileSync(filePath, 'not a photo');
    exifReadFailures.clear();

    assert.strictEqual(await fetchExifOfPhoto(filePath, 0), null);
    assert.strictEqual(await fetchExifOfPhoto(filePath, 0), null);

    const [reason, ...others] = exifReadFailures.reasons;
    assert.deepStrictEqual(others, []);
    assert.strictEqual(reason.files, 2);
    assert.match(reason.reason, /^read-failed: /);
    assert(!reason.reason.includes('Kyoto'), reason.reason);
    assert(!reason.reason.includes(directory), reason.reason);
  });
});

describe('ExifFetcher', () => {
  describe('generatePathExifPairs', () => {
    let pathExifPairs: PathExifPair[];

    before(async () => {
      const directoryTreeObject = createDirectoryTree(testResourceDirectory);
      assert(!!directoryTreeObject === true);
      pathExifPairs = await ExifFetcher.generatePathExifPairs(directoryTreeObject);
    });

    it('should generate PathExifPairs', () => {
      assert(pathExifPairs.length !== 0);
    });

    it('should return GPS info for actual-photos/Kobe/IMG_4676.JPG', () => {
      const IMG_4676_path = path.join(testResourceDirectory, 'actual-photos', 'Kobe', 'IMG_4676.JPG');
      const IMG_4676_pathExifPair = pathExifPairs.find(pair => pair.path === IMG_4676_path);
      assert(!!IMG_4676_pathExifPair === true);

      const actual_IMG_4676_latitude = IMG_4676_pathExifPair.exif.gpsInfo.latLng.latitude;
      const expected_IMG_4676_latitude = 34.688075;
      assert(nearlyEqual(actual_IMG_4676_latitude, expected_IMG_4676_latitude, 1.0e-5));

      const actual_IMG_4676_longitude = IMG_4676_pathExifPair.exif.gpsInfo.latLng.longitude;
      const expected_IMG_4676_longitude = 135.19586111111113;
      assert(nearlyEqual(actual_IMG_4676_longitude, expected_IMG_4676_longitude, 1.0e-5));
    });

    // This test is added to check if negative latitude value is gotten when GPSLatitudeRef is "S" (not "N").
    it('should return GPS info for actual-photos/Gold Coast/IMG_1579.JPG', () => {
      const IMG_1579_path = path.join(testResourceDirectory, 'actual-photos', 'Gold Coast', 'IMG_1579.JPG');
      const IMG_1579_pathExifPair = pathExifPairs.find(pair => pair.path === IMG_1579_path);
      assert(!!IMG_1579_pathExifPair === true);

      const actual_IMG_1579_latitude = IMG_1579_pathExifPair.exif.gpsInfo.latLng.latitude;
      const expected_IMG_1579_latitude = -28.006441666666667;    // Negative value because GPSLatitudeRef is "S".
      assert(nearlyEqual(actual_IMG_1579_latitude, expected_IMG_1579_latitude, 1.0e-5));

      const actual_IMG_1579_longitude = IMG_1579_pathExifPair.exif.gpsInfo.latLng.longitude;
      const expected_IMG_1579_longitude = 153.42967222222222;
      assert(nearlyEqual(actual_IMG_1579_longitude, expected_IMG_1579_longitude, 1.0e-5));
    });

    // This test is added to check if negative longitude value is gotten when GPSLongitudeRef is "W" (not "E").
    it('should return GPS info for actual-photos/Apple Park/IMG_5769.JPG', () => {
      const IMG_5769_path = path.join(testResourceDirectory, 'actual-photos', 'Apple Park', 'IMG_5769.JPG');
      const IMG_5769_pathExifPair = pathExifPairs.find(pair => pair.path === IMG_5769_path);
      assert(!!IMG_5769_pathExifPair === true);

      const actual_IMG_5769_latitude = IMG_5769_pathExifPair.exif.gpsInfo.latLng.latitude;
      const expected_IMG_5769_latitude = 37.33255833333334;
      assert(nearlyEqual(actual_IMG_5769_latitude, expected_IMG_5769_latitude, 1.0e-5));

      const actual_IMG_5769_longitude = IMG_5769_pathExifPair.exif.gpsInfo.latLng.longitude;
      const expected_IMG_5769_longitude = -122.00566111111111;    // Negative value because GPSLongitudeRef is "W".
      assert(nearlyEqual(actual_IMG_5769_longitude, expected_IMG_5769_longitude, 1.0e-5));
    });

    // Windows Photo Viewer turned the pixels of the photo in actual-photos/Unga, of which the other file is a copy without
    // its location, and left its thumbnail as it was. The cameras' portrait photos say so by their orientation, which
    // turns their thumbnails too.
    it('should find the EXIF thumbnail on its side only where an app turned the photo\'s pixels without it', () => {
      const onItsSide = (...segments: string[]) => {
        const pair = pathExifPairs.find(candidate => candidate.path === path.join(testResourceDirectory, 'actual-photos', ...segments));
        assert(pair?.exif?.thumbnail && pair.exif.imageDimensions, `${segments.join('/')} has a thumbnail and a size`);
        return isExifThumbnailOnItsSide(pair.exif);
      };
      assert.strictEqual(onItsSide('Unga', 'IMG_2581.JPG'), true);
      assert.strictEqual(onItsSide('Unga', 'IMG_2581_WithoutGpsInfo.JPG'), true);
      assert.strictEqual(onItsSide('Kobe', 'IMG_4676.JPG'), false);
      assert.strictEqual(onItsSide('Apple Park', 'IMG_5769.JPG'), false);
      assert.strictEqual(onItsSide('Gold Coast', 'IMG_1579.JPG'), false);
    });

    it('should return null for unsupported-files/Invalid Photo.JPG', () => {
      const Invalid_Photo_path = path.join(testResourceDirectory, 'unsupported-files', 'Invalid Photo.JPG');
      const Invalid_Photo_pathExifPair = pathExifPairs.find(pair => pair.path === Invalid_Photo_path);
      assert(!!Invalid_Photo_pathExifPair === true);
      assert(Invalid_Photo_pathExifPair.exif === null);
    });
  });
});

