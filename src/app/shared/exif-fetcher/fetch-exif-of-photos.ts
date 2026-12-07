import { bridge } from '../../../../src-shared/bridge/plm-bridge.js';
import { ExifReadOutput, ExifReadResult, ExifThumbnailRead } from '../../../../src-shared/exif/exif-read-result.js';
import { getRotatedSize } from '../../../../src-shared/exif/rotated-size.js';
import type { FrameSize } from '../../../../src-shared/jpeg/jpeg-segments.js';
import { Logger } from '../../../../src-shared/log/logger.js';
import { exifThumbnailUrl } from '../../../../src-shared/main-window-schemes.js';
import { DateTimeOriginal } from '../model/date-time-original.js';
import { Dimensions } from '../model/dimensions.model.js';
import { Exif } from '../model/exif.model.js';
import { GpsInfo } from '../model/gps-info.model.js';
import { LatLng } from '../model/lat-lng.model.js';
import { Thumbnail } from '../model/thumbnail.model.js';
import { rotateImage } from '../image-rotation.js';
import { addExifFileTime, exifPerfStats } from './exif-perf-stats.js';
import { ExifReadError, exifReadFailures } from './exif-read-failures.js';

// The main process reads the photos (src-main/exif/read-exif.ts), and finds what the embedded thumbnail is. When the
// renderer read them with exifr, 1) it was slower, and 2) loading files failed when many files were loaded.
// One request for photos of a folder, which the main process takes from the cache of what it read of them where they
// have not changed since (src-main/exif/photo-data-cache.ts).
async function readPhotosInMainProcess(filePaths: string[], lastOfFolder: boolean): Promise<ExifReadResult[]> {
  const startMs = performance.now();
  const read = await bridge().exif.readPhotos(filePaths, lastOfFolder);
  exifPerfStats.readMs += performance.now() - startMs;
  exifPerfStats.fromCache += read.fromCache;
  for (const result of read.results) {
    if (result.parse === 'ok') {
      exifPerfStats.parseMs += result.parseMs;
      exifPerfStats.thumbnailMs += result.thumbnailMs;
    }
  }
  return read.results;
}

/**
 * A photo to read: its path, and its modification time, which its listing gave, for the address of its EXIF thumbnail
 * (exifThumbnailUrl).
 */
export interface PhotoToRead {
  readonly path: string;
  readonly modifiedMs: number;
}

/**
 * The Exif of each of `photos`, which are of one folder, in their order: null for a photo without EXIF data or one
 * that could not be read. `lastOfFolder` says that every photo of the folder has been asked for with these, so that the
 * main process writes the folder's file of its cache (src-main/exif/photo-data-cache.ts). Never rejects.
 */
export async function fetchExifOfPhotos(photos: readonly PhotoToRead[], lastOfFolder: boolean): Promise<Exif[]> {
  const startMs = performance.now();
  let results: ExifReadResult[];
  try {
    results = await readPhotosInMainProcess(photos.map(photo => photo.path), lastOfFolder);
  } catch (error) {
    for (const photo of photos) {
      Logger.info(`[EXIF] Failed to fetch EXIF from ${photo.path}`, error);
      exifReadFailures.add('read-failed', error);
      addExifFileTime(photo.path, performance.now() - startMs);
    }
    return photos.map(() => null);
  }
  return Promise.all(photos.map((photo, k) => exifOf(results[k], photo.path, photo.modifiedMs)
    // Counted for the log's line of the folder, which takes the place of a line per photo (exifSummaryLine).
    .finally(() => addExifFileTime(photo.path, performance.now() - startMs))));
}

/** The photo's Exif, as fetchExifOfPhotos() gives it, for one photo, not all of its folder's. */
export async function fetchExifOfPhoto(filePath: string, modifiedMs: number): Promise<Exif> {
  return (await fetchExifOfPhotos([{ path: filePath, modifiedMs }], false))[0];
}

/** The Exif of what the main process read of the photo at `filePath`; null where it read none, counted by why. */
function exifOf(result: ExifReadResult, filePath: string, modifiedMs: number): Promise<Exif> {
  return Promise.resolve(result)
    .then(exifReadOf)
    .catch(error => {
      Logger.info(`[EXIF] Failed to fetch EXIF from ${filePath}`, error);
      exifReadFailures.add('read-failed', error instanceof ExifReadError ? error.description : error);
      return null;
    })
    .then(async read => await createExif(read, filePath, modifiedMs))
    .catch(error => {
      Logger.info(`[EXIF] Failed to create Exif class instance of ${filePath}`, error);
      if (error instanceof ExifReadError)
        exifReadFailures.add(error.status, error.description);
      else
        exifReadFailures.add('exif-failed', error);
      return null;
    });
}

interface ExifRead {
  output: ExifReadOutput;
  /** The size of a JPEG's frame, as stored, which the main process read; null for another file. */
  frame: FrameSize | null;
  thumbnail: ExifThumbnailRead | null;
  thumbnailError?: string;
}

/** What the main process read, or null for a photo without EXIF. Throws where it could not read the photo. */
function exifReadOf(result: ExifReadResult): ExifRead | null {
  if (result.parse === 'failed')
    throw new ExifReadError('read-failed', result.error);

  return result.parse === 'ok'
    ? { output: result.output, frame: result.frame ?? null, thumbnail: result.thumbnail, thumbnailError: result.thumbnailError }
    : null;
}

/**
 * The app's Exif of what the main process read: the date, the size as shown, the location, the camera's make
 * and the thumbnail. Null when nothing was read.
 */
async function createExif(read: ExifRead | null, filePath: string, modifiedMs: number): Promise<Exif> {
  if (!read)
    return null;

  const output = read.output;
  const exif = new Exif();

  if (output.DateTimeOriginal) {
    exif.dateTimeOriginal = new DateTimeOriginal(output.DateTimeOriginal);
  }

  // The size of the pixels: a JPEG's frame's, or else the size that the EXIF data give, which an app that turned the
  // pixels may have left as it was (isExifThumbnailOnItsSide in ../exif-thumbnail-on-its-side.ts).
  const { ExifImageWidth, ExifImageHeight } = output;
  const storedSize = read.frame ?? (ExifImageWidth && ExifImageHeight ? { width: ExifImageWidth, height: ExifImageHeight } : null);
  if (storedSize) {
    const rotatedSize = getRotatedSize(storedSize.width, storedSize.height, output.Orientation);
    exif.imageDimensions = new Dimensions(rotatedSize.width, rotatedSize.height);
  }

  if (LatLng.isLocation(output.latitude, output.longitude)) {
    const gpsInfo = new GpsInfo();
    gpsInfo.latLng = new LatLng(output.latitude, output.longitude);
    exif.gpsInfo = gpsInfo;
  }

  if (typeof output.Make === 'string' && output.Make.trim()) {
    exif.cameraMake = output.Make.trim();
  }

  // TL;DR: A thumbnail that the main process could not extract leaves the photo without a thumbnail of its EXIF data,
  // as a photo whose EXIF data have none, and with the rest of them, its date and its location among them.
  // Details:
  // - The photo had no Exif at all, as when the renderer extracted the thumbnail and exifr threw, so a photo with a
  //   location was not on the map, though exifr had read the location.
  // - exifr 7.1.3, which the app used until December 2026, threw "RangeError: Offset is outside the bounds of the
  //   DataView" for a JPEG whose EXIF data link to the thumbnail past their end: it read the directories where they are
  //   when it parsed the file, but looked for them in its first 64 KB when it extracted the thumbnail. It threw so for
  //   nearly every TIFF file too, whose directories come after the pixels as libtiff and ImageIO write them: the main
  //   process reads a TIFF file's thumbnail itself (src-main/tiff/tiff-file.ts).
  if (read.thumbnailError) {
    Logger.info(`[EXIF] The thumbnail of "${filePath}" could not be extracted, so the photo is shown as one without it.`,
      read.thumbnailError);
    exifReadFailures.add('extract-failed', read.thumbnailError);
    return exif;
  }

  if (read.thumbnail) {
    const orientation = output.Orientation ?? 1;   // If orientation is not available, assume 1, and display thumbnail.
    const rotateStartMs = performance.now();
    exif.thumbnail = await createThumbnail(read.thumbnail, orientation, filePath, modifiedMs);
    exifPerfStats.rotateMs += performance.now() - rotateStartMs;
  }

  return exif;
}

/**
 * The thumbnail that the camera wrote into the photo's EXIF data, turned as the photo is.
 * TL;DR: A JPEG thumbnail is shown from its address, which the main process answers with the thumbnail as it is, and
 * the photo's orientation in an EXIF segment of its own, which the img element applies as it shows it (orientedJpeg()
 * in src-shared/jpeg/oriented-jpeg.ts): nothing of it comes to the page until a place shows it. Only another thumbnail
 * is turned on a canvas, from its bytes, as every one was, which took most of the time that a folder of photos took to
 * open: its rows of 10,000 photos came after 18.6 s, and came after 3.2 s with the JPEG thumbnails in Blobs.
 * Details:
 * - Each JPEG thumbnail came to the page when its folder opened, in a Blob with an object URL, until November 2026:
 *   most of the time that the page took to read the folder, and memory of the main process, where Chromium keeps the
 *   data of Blobs (ExifThumbnailRead in src-shared/exif/exif-read-result.ts).
 * - canvas.toBlob() encodes the PNG in an idle task of the page, which Chromium runs only in the idle time after a
 *   frame, and the page draws a frame every 16.7 ms while a folder opens. So a photo's thumbnail came after the next
 *   frame, and with the 10 photos that ExifFetcher reads at once, at most 10 came in a frame: 16.7 s for 10,000
 *   photos. The call also read the canvas back from the GPU, for 0.8 ms a photo on the page's thread. Measured on
 *   macOS, November 2026 (docs/tasks/20261122_exif-thumbnail-orientation-tag/STATUS.md).
 * - Nothing decodes the thumbnail while the folder opens, as the canvas did, so one that the page cannot decode is
 *   found once it is shown: the viewers then show what they show for a photo without one, the thumbnail that the app
 *   makes of a JPEG or PNG photo (UndecodableThumbnailService). The canvas left such a photo without a thumbnail
 *   ('rotate-failed').
 * - A thumbnail cut short is left out, so that the photo is one without a thumbnail of its EXIF data from the start,
 *   and a JPEG or PNG photo gets the thumbnail that the app makes, at Fast too ('thumbnail-cut-short'). The page
 *   decodes such a thumbnail without an error, and shows its first rows only. The main process finds it
 *   (isCutShort() in src-shared/jpeg/cut-short-jpeg.ts).
 * - A thumbnail that an app left as it was when it turned the photo's pixels lies on its side against the photo. It is
 *   kept, unlike one cut short, as it shows the whole photo: the viewers show a JPEG or PNG photo with such a thumbnail
 *   as one without it, and a photo that the app makes no thumbnail of, as a TIFF file, with it
 *   (isExifThumbnailOnItsSide in src/app/shared/exif-thumbnail-on-its-side.ts).
 */
async function createThumbnail(read: ExifThumbnailRead, orientation: number, filePath: string, modifiedMs: number): Promise<Thumbnail> {
  if (read.kind === 'cut-short') {
    Logger.info(`[EXIF] The thumbnail of "${filePath}" is cut short, so the photo is shown as one without it.`);
    exifReadFailures.add('thumbnail-cut-short');
    return null;
  }

  if (read.kind === 'jpeg')
    return new Thumbnail(exifThumbnailUrl(filePath, orientation, modifiedMs), new Dimensions(read.width, read.height));

  // Within the chain, so that a failure leaves the photo without the thumbnail alone, not without its EXIF data.
  return Promise.resolve()
    .then(() => rotateImage(`data:image/jpg;base64,${base64Of(read.bytes)}`, orientation))
    .then(rotatedImage => new Thumbnail(rotatedImage.objectUrl, rotatedImage.dimensions))
    .catch((error: unknown) => {
      Logger.info(`[EXIF] Failed to rotate the thumbnail of "${filePath}". Error: `, error);
      exifReadFailures.add('rotate-failed', error);
      return null;
    });
}

/**
 * `bytes` as a text of base64.
 * TL;DR: Made of parts of 32 KiB, as a call takes only so many arguments.
 * Details: The bytes were the arguments of a single String.fromCharCode, which threw a RangeError for a thumbnail of a
 * million bytes: a JPEG's EXIF data are under 64 KB, in an APP1 segment, but not a PNG's or a HEIF photo's, whose
 * thumbnails readExif() gives too (src-main/exif/read-exif.ts).
 */
function base64Of(bytes: Uint8Array): string {
  let text = '';
  for (let start = 0; start < bytes.length; start += 0x8000)
    text += String.fromCharCode(...bytes.subarray(start, start + 0x8000));
  return btoa(text);
}
