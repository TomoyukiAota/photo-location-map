import { open, type FileHandle } from 'node:fs/promises';
import { extname } from 'node:path';
import { ExifReadOutput, ExifReadResult, ExifThumbnailRead } from '../../src-shared/exif/exif-read-result.js';
import { FilenameExtension } from '../../src-shared/filename-extension/filename-extension.js';
import { isCutShort } from '../../src-shared/jpeg/cut-short-jpeg.js';
import { FrameSize, jpegFrameSize, ReadBytes } from '../../src-shared/jpeg/jpeg-segments.js';
import { orientedJpeg } from '../../src-shared/jpeg/oriented-jpeg.js';
import { readCr3Container } from '../cr3/cr3-container.js';
import { readCr3Metadata } from '../cr3/cr3-metadata.js';
import type { ShowableFile } from '../file-server/showable-file.js';
import { tiffExif, tiffExifThumbnail, tiffGeoLocation } from '../tiff/tiff-file.js';
import { exifOutputOf } from './exif-output.js';
import { exifOptions, exifOutputOfTags, exifThumbnailOfTags, hasWhole, isJpeg, readPhotoTags } from './photo-tags.js';

/** An error as one line for the log: its name and message, or what was thrown as a string. */
const describe = (error: unknown): string => (error instanceof Error ? `${error.name}: ${error.message}` : String(error));

/**
 * Only the fields the app uses, so that IPC copies no more than it needs. The photo data cache keeps them: bump
 * readerVersion (src-main/exif/photo-data-cache.ts) when they change.
 */
function pickOutput(output: Record<string, unknown>): ExifReadOutput {
  const picked: ExifReadOutput = {};
  for (const key of ['DateTimeOriginal', 'ExifImageHeight', 'ExifImageWidth', 'latitude', 'longitude', 'Orientation', 'Make'] as const) {
    if (output[key] !== undefined) (picked as Record<string, unknown>)[key] = output[key];
  }
  return picked;
}

/**
 * The size of a JPEG's frame, read with `read`; null for another file, or where the file could not be read, for which
 * the renderer takes the size in the EXIF data. The photo data cache keeps it: bump readerVersion
 * (src-main/exif/photo-data-cache.ts) when it changes.
 */
async function frameSizeOf(read: ReadBytes): Promise<FrameSize | null> {
  try {
    return await jpegFrameSize(read);
  } catch {
    return null;
  }
}

/**
 * Reads the bytes of the file of `handle`, of `size` bytes, from `head`, its first bytes that were read already, where
 * they are in it, and through the handle otherwise: undefined where the file has fewer.
 */
function readBytesOf(handle: FileHandle, size: number, head: Buffer): ReadBytes {
  return async (offset, length) => {
    if (offset + length <= head.length)
      return head.subarray(offset, offset + length);
    if (offset < 0 || offset + length > size)
      return undefined;
    const bytes = Buffer.alloc(length);
    const { bytesRead } = await handle.read(bytes, 0, length, offset);
    return bytesRead === length ? bytes : undefined;
  };
}

/** What readExif() reads of a photo that is not a TIFF or CR3 file: its EXIF data, and of a JPEG its frame and EXIF thumbnail. */
interface PhotoRead {
  readonly output: Record<string, unknown> | undefined;
  readonly frame: FrameSize | null;
  readonly thumbnail: Buffer | undefined;
}

/**
 * The EXIF data of the JPEG, HEIF, PNG, WebP or AVIF photo of `handle` (readPhotoTags in photo-tags.ts), by the names
 * that exifr gave them, undefined where it has none of them; the thumbnail in its EXIF data; and of a JPEG, the size of
 * its frame, read through the same handle, which is left open. The photo data cache keeps what this gives: bump
 * readerVersion (src-main/exif/photo-data-cache.ts) when it changes.
 * TL;DR: With ExifReader, which replaced exifr 7.1.3, from the first bytes of the file, as few as it needs
 * (docs/tasks/20261201_exif-library/STATUS.md).
 * Details:
 * - The frame's size is read from the same bytes where it is in them, as it nearly always is, and through the same
 *   handle otherwise: the size of the pixels for certain, against which the renderer checks the thumbnail's shape
 *   (isExifThumbnailOnItsSide in src/app/shared/exif-thumbnail-on-its-side.ts).
 * - The EXIF thumbnail of each of them, which exifr gave of a JPEG only. A PNG, WebP or AVIF photo shows it as a JPEG
 *   photo does, where a place may show it (hasUsableExifThumbnail in
 *   src/app/jpeg-png-thumbnail/jpeg-png-thumbnail.service.ts). A HEIF photo shows it only until the thumbnail item that
 *   the file holds, or one that the app makes, is decoded (src/app/heif-thumbnail/), which is larger as a rule: 320
 *   pixels or more in an iPhone's photo, where a camera's EXIF thumbnail is 160 in most photos.
 */
async function readPhotoExifOf(handle: FileHandle): Promise<PhotoRead> {
  const { size } = await handle.stat();
  const { tags, head } = await readPhotoTags(handle, size, exifOptions, (read, length) => hasWhole(read, 'exif', length));
  const fields = exifOutputOfTags(tags);
  const output = Object.keys(fields).length ? fields : undefined;
  const thumbnail = exifThumbnailOfTags(tags);
  if (!isJpeg(head))
    return { output, frame: null, thumbnail };
  return { output, frame: await frameSizeOf(readBytesOf(handle, size, head)), thumbnail };
}

/**
 * The bytes of the thumbnail in the EXIF data of the photo at `filePath`, read through `handle`, which is left open;
 * undefined for a photo without one. For a TIFF file, the JPEG that the file holds as its thumbnail, as src-main/tiff/
 * reads it (tiffExifThumbnail in src-main/tiff/tiff-file.ts); for another file, the thumbnail that readExif() gave
 * (readPhotoExifOf).
 */
async function exifThumbnailBytes(filePath: string, handle: FileHandle): Promise<Buffer | undefined> {
  if (FilenameExtension.isTiff(extname(filePath).toLowerCase())) {
    const thumbnail = await tiffExifThumbnail(filePath, handle);
    if (thumbnail !== null)
      return thumbnail;
  }
  return (await readPhotoExifOf(handle)).thumbnail;
}

/**
 * The EXIF data of the TIFF file at `filePath`, read by the app's own reader (tiffExif in src-main/tiff/tiff-file.ts),
 * by the names that exifr gave them (exifOutputOf in exif-output.ts); undefined where it has none of the fields, as
 * exifr gave; null for a file that is not a TIFF file, whatever its name says, or whose first directory cannot be
 * read, which readPhotoExifOf reads. The photo data cache keeps what this gives: bump readerVersion
 * (src-main/exif/photo-data-cache.ts) when it changes.
 * TL;DR: Read by the app rather than by exifr, which read a TIFF file's first 64 KB and each of its directories from its
 * start, and gave as empty, without an error, what was elsewhere in the file.
 * Details:
 * - exifr gave the bands of MicaSense's cameras (RedEdge, Altum), which write each directory's values right before
 *   it, after the pixels, a location but no date and no make, so that they were left out of the chart and of the order
 *   by date; nothing of a BigTIFF file; and nothing of a file whose directories come after its first 64 KB, with a GPS
 *   directory but no EXIF directory. Where exifr read the fields, this gives what it gave
 *   (test/src-main/tiff/tiff-file.spec.em.main.ts).
 * - Throws where the file cannot be read, so that the photo fails, which the photo data cache does not keep.
 */
async function readTiffExif(filePath: string): Promise<Record<string, unknown> | undefined | null> {
  const fields = await tiffExif(filePath);
  if (!fields)
    return null;
  return Object.keys(fields).length ? exifOutputOf(fields) : undefined;
}

/**
 * Whether the EXIF data gave a location that the page puts on the map, as LatLng.isLocation in
 * src/app/shared/model/lat-lng.model.ts tells one: finite numbers within -90 to 90 and -180 to 180, and not 0.
 */
function hasLocation(output: Record<string, unknown> | undefined): boolean {
  const { latitude, longitude } = output ?? {};
  return typeof latitude === 'number' && typeof longitude === 'number' && Number.isFinite(latitude) && Number.isFinite(longitude)
    && Math.abs(latitude) <= 90 && Math.abs(longitude) <= 180 && latitude !== 0 && longitude !== 0;
}

/**
 * What readTiffExif gave of the TIFF file at `filePath`, with the centre of a GeoTIFF's image as its location where the
 * EXIF data have none that the page shows, read by the app's own reader (tiffGeoLocation in src-main/tiff/tiff-file.ts).
 * The photo data cache keeps what this gives: bump readerVersion (src-main/exif/photo-data-cache.ts) when it changes.
 * TL;DR: A GeoTIFF, such as a drone's orthomosaic or a GIS's export, has no GPS data: its tags of GeoTIFF place its
 * image, which exifr did not read, so that it was in the folder tree only, not on the map.
 * Details: Throws where the file cannot be read, as readTiffExif does, so that the photo fails, which the photo data
 * cache does not keep, rather than be kept without its location. A file whose directories cannot be read keeps what
 * readTiffExif gave.
 */
async function withGeoTiffLocation(filePath: string, output: Record<string, unknown> | undefined): Promise<Record<string, unknown> | undefined> {
  if (hasLocation(output))
    return output;
  const location = await tiffGeoLocation(filePath);
  return location ? { ...output, latitude: location.latitude, longitude: location.longitude } : output;
}

/**
 * Reads the EXIF of a photo and, when it has EXIF, its embedded thumbnail and, for a JPEG, the size of its frame, in
 * the main process.
 * TL;DR: The photos are read here, not in the renderer.
 * Details:
 * - With exifr in the renderer, loading was slower, and loading many files failed. The renderer builds its Exif model
 *   from this result. Of the thumbnail it gets only its size as shown (exifThumbnailRead), and it shows the thumbnail
 *   from the main process, which reads it again then (exifThumbnailJpeg).
 * - A JPEG, HEIF, PNG, WebP or AVIF photo is read with ExifReader, once through one handle, which `parseMs` counts
 *   (readPhotoExifOf), and the thumbnail found so with it.
 * - A TIFF file is read with the app's own reader, and a GeoTIFF's location where its EXIF data have none, which
 *   `parseMs` counts too; ExifReader reads one only where it is not a TIFF file, whatever its name says (readTiffExif,
 *   withGeoTiffLocation).
 * - The photo data cache keeps what this gives (src-main/exif/photo-data-cache.ts): bump readerVersion there when it
 *   changes, here or in what this calls. test/src-main/exif/read-exif-pinned.spec.em.main.ts pins what it gives of
 *   the test photos with readerVersion, and fails when it changes; it does not bump readerVersion, but what its
 *   failure prints to pin passes only with readerVersion bumped.
 */
export async function readExif(filePath: string): Promise<ExifReadResult> {
  const extension = extname(filePath).toLowerCase();
  if (FilenameExtension.isCr3(extension))
    return readCr3Exif(filePath);
  const parseStart = performance.now();
  let read: PhotoRead;
  let isTiffFile = false;
  try {
    const tiff = FilenameExtension.isTiff(extension) ? await readTiffExif(filePath) : null;
    if (tiff !== null) {
      isTiffFile = true;
      read = { output: await withGeoTiffLocation(filePath, tiff), frame: null, thumbnail: undefined };
    } else {
      const handle = await open(filePath, 'r');
      try {
        read = await readPhotoExifOf(handle);
      } finally {
        await handle.close();
      }
    }
  } catch (error) {
    return { parse: 'failed', error: describe(error) };
  }
  const parseMs = performance.now() - parseStart;
  if (!read.output) return { parse: 'empty' };

  const picked = pickOutput(read.output);
  const { frame } = read;
  const thumbnailStart = performance.now();
  try {
    const bytes = isTiffFile ? (await tiffExifThumbnail(filePath)) ?? undefined : read.thumbnail;
    return { parse: 'ok', output: picked, frame, thumbnail: bytes ? exifThumbnailRead(bytes, picked.Orientation) : null, parseMs,
      thumbnailMs: performance.now() - thumbnailStart };
  } catch (error) {
    return { parse: 'ok', output: picked, frame, thumbnail: null, thumbnailError: describe(error), parseMs,
      thumbnailMs: performance.now() - thumbnailStart };
  }
}

/**
 * What the page is told of the thumbnail `bytes` of a photo whose EXIF data say `orientation`, which assumes 1 where
 * they say none, as the page did: its size as shown, for a JPEG that the page decodes, which it shows from the main
 * process when it shows it (exifThumbnailJpeg); or that it is cut short; or its bytes, for another one. The photo data
 * cache keeps what this gives: bump readerVersion (src-main/exif/photo-data-cache.ts) when it changes.
 */
export function exifThumbnailRead(bytes: Uint8Array, orientation = 1): ExifThumbnailRead {
  if (isCutShort(bytes))
    return { kind: 'cut-short' };
  const oriented = orientedJpeg(bytes, orientation);
  return oriented ? { kind: 'jpeg', ...oriented.dimensions } : { kind: 'other', bytes };
}

/**
 * The thumbnail in the EXIF data of the photo `file`, read through its handle, which is left open, as a JPEG that the
 * page shows turned as `orientation` says, which its EXIF data said when the photo was read; null when the photo no
 * longer has such a thumbnail, as when it changed since, or when it cannot be read.
 */
export async function exifThumbnailJpeg(file: ShowableFile, orientation: number): Promise<Buffer | null> {
  const bytes = await exifThumbnailBytes(file.path, file.handle).catch(() => undefined);
  const oriented = bytes && !isCutShort(bytes) ? orientedJpeg(bytes, orientation) : null;
  return oriented ? Buffer.concat(oriented.parts) : null;
}


/**
 * Reads the data needed to open a folder. CR3 previews are read separately when a view asks for one. The photo data
 * cache keeps what this gives: bump readerVersion (src-main/exif/photo-data-cache.ts) when it changes, as when the CR3
 * reader (src-main/cr3/) reads another box.
 */
async function readCr3Exif(filePath: string): Promise<ExifReadResult> {
  const parseStart = performance.now();
  try {
    const handle = await open(filePath, 'r');
    try {
      const { metadata } = await readCr3Container(handle);
      const output = pickOutput(await readCr3Metadata(handle, metadata));
      return Object.keys(output).length ? {
        parse: 'ok', output, frame: null, thumbnail: null, parseMs: performance.now() - parseStart, thumbnailMs: 0,
      } : { parse: 'empty' };
    } finally {
      await handle.close();
    }
  } catch (error) {
    return { parse: 'failed', error: describe(error) };
  }
}
