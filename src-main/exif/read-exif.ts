import { open, type FileHandle } from 'node:fs/promises';
import { extname } from 'node:path';
import { ExifReadOutput, ExifReadResult, ExifThumbnailRead } from '../../src-shared/exif/exif-read-result.js';
import { FilenameExtension } from '../../src-shared/filename-extension/filename-extension.js';
import { isCutShort } from '../../src-shared/jpeg/cut-short-jpeg.js';
import { FrameSize, jpegFrameSize, ReadBytes } from '../../src-shared/jpeg/jpeg-segments.js';
import { orientedJpeg } from '../../src-shared/jpeg/oriented-jpeg.js';
// The managed reader closes exifr's file handles on every path.
import { managedExifr } from '../../electron-util/managed-exifr.js';

import { readCr3Container } from '../cr3/cr3-container.js';
import { readCr3Metadata } from '../cr3/cr3-metadata.js';
import type { ShowableFile } from '../file-server/showable-file.js';
import { tiffExifTexts, tiffExifThumbnail, tiffGeoLocation } from '../tiff/tiff-file.js';
import { exifrOptions } from './exifr-options.js';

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
 * The size of a JPEG's frame, read through the file that exifr opened to parse its EXIF data; null for another file,
 * or where the file could not be read, for which the renderer takes the size in the EXIF data. The photo data cache
 * keeps it: bump readerVersion (src-main/exif/photo-data-cache.ts) when it changes.
 */
async function frameSizeOf(read: ReadBytes): Promise<FrameSize | null> {
  try {
    return await jpegFrameSize(read);
  } catch {
    return null;
  }
}

/**
 * The bytes of the thumbnail in the EXIF data of the photo at `filePath`, read through `handle` where it is given, which
 * is left open; undefined for a photo without one. For a TIFF file, the JPEG that the file holds as its thumbnail, as
 * src-main/tiff/ reads it (tiffExifThumbnail in src-main/tiff/tiff-file.ts): exifr looks for it only in the first 64 KB
 * of the file, and threw for a TIFF file whose directories come after its pixels, as libtiff and ImageIO write them,
 * nearly every one. The photo data cache keeps what this gives: bump readerVersion (src-main/exif/photo-data-cache.ts)
 * when it changes.
 */
async function exifThumbnailBytes(filePath: string, handle?: FileHandle): Promise<Buffer | undefined> {
  if (FilenameExtension.isTiff(extname(filePath).toLowerCase())) {
    const thumbnail = await tiffExifThumbnail(filePath, handle);
    if (thumbnail !== null)
      return thumbnail;
  }
  return managedExifr.thumbnail(filePath, handle);
}

/**
 * What exifr gave of the TIFF file at `filePath`, with the Make and DateTimeOriginal that exifr left out, read by the
 * app's own reader (tiffExifTexts in src-main/tiff/tiff-file.ts). The photo data cache keeps what this gives: bump
 * readerVersion (src-main/exif/photo-data-cache.ts) when it changes.
 * TL;DR: exifr 7.1.3 gives no value that a TIFF file holds right before its directory, as MicaSense's cameras write
 * them, so that their photos had a location but no date, and were left out of the chart and of the order by date.
 * Details:
 * - exifr reads a TIFF file in parts: its first 64 KB, then each directory from its start, and gives a value that is
 *   outside them as empty, without an error. MicaSense's cameras (RedEdge, Altum) write each directory's values right
 *   before it, after the pixels: exifr gave their bands of 2 to 19 MB no date nor make, but a location, whose values
 *   come right after the EXIF directory, which exifr reads with it, and an orientation, which is in its directory. A
 *   band small enough to be read whole, the thermal one of 160 × 120 pixels, had them all.
 * - exifr's `chunked: false` gives them too, but reads every TIFF file whole, megabytes for each photo.
 * - DateTimeOriginal is made a Date as exifr makes it, with its own reviver of the tag: the date and the time of the
 *   text in the local time zone, or the text itself where it is not a date.
 * - Throws where the file cannot be read, so that the photo fails as one that exifr cannot read, which the photo data
 *   cache does not keep, rather than be kept without its date. A file whose directories cannot be read keeps what
 *   exifr gave.
 */
async function withTiffExifTexts(filePath: string, output: Record<string, unknown> | undefined): Promise<Record<string, unknown> | undefined> {
  if (output?.DateTimeOriginal !== undefined && output.Make !== undefined)
    return output;
  const texts = await tiffExifTexts(filePath);
  const filled = { ...output };
  if (filled.DateTimeOriginal === undefined && texts?.dateTimeOriginal !== undefined) {
    // exifr's reviver of the EXIF directory's tag 0x9003, DateTimeOriginal.
    const revive = managedExifr.tagRevivers.get('exif')?.get(0x9003);
    filled.DateTimeOriginal = revive ? revive(texts.dateTimeOriginal) : texts.dateTimeOriginal;
  }
  if (filled.Make === undefined && texts?.make !== undefined)
    filled.Make = texts.make;
  // A file that exifr found nothing in has EXIF data where a text was found.
  if (!output && !Object.keys(filled).length)
    return undefined;
  return filled;
}

/**
 * Whether exifr gave a location that the page puts on the map, as LatLng.isLocation in
 * src/app/shared/model/lat-lng.model.ts tells one: finite numbers within -90 to 90 and -180 to 180, and not 0.
 */
function hasLocation(output: Record<string, unknown> | undefined): boolean {
  const { latitude, longitude } = output ?? {};
  return typeof latitude === 'number' && typeof longitude === 'number' && Number.isFinite(latitude) && Number.isFinite(longitude)
    && Math.abs(latitude) <= 90 && Math.abs(longitude) <= 180 && latitude !== 0 && longitude !== 0;
}

/**
 * What exifr gave of the TIFF file at `filePath`, with the centre of a GeoTIFF's image as its location where the EXIF
 * data have none that the page shows, read by the app's own reader (tiffGeoLocation in src-main/tiff/tiff-file.ts).
 * The photo data cache keeps what this gives: bump readerVersion (src-main/exif/photo-data-cache.ts) when it changes.
 * TL;DR: A GeoTIFF, such as a drone's orthomosaic or a GIS's export, has no GPS data: its tags of GeoTIFF place its
 * image, which exifr does not read, so that it was in the folder tree only, not on the map.
 * Details: Throws where the file cannot be read, as withTiffExifTexts does, so that the photo fails as one that exifr
 * cannot read, which the photo data cache does not keep, rather than be kept without its location. A file whose
 * directories cannot be read keeps what exifr gave.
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
 * TL;DR: exifr runs here, not in the renderer.
 * Details:
 * - With exifr in the renderer, loading was slower, and loading many files failed. The renderer builds its Exif model
 *   from this result. Of the thumbnail it gets only its size as shown (exifThumbnailRead), and it shows the thumbnail
 *   from the main process, which reads it again then (exifThumbnailJpeg).
 * - The frame's size is read through the file that exifr opened for the parse, which `parseMs` counts too
 *   (managedExifr.parseWithRead()): the size of the pixels for certain, against which the renderer checks the
 *   thumbnail's shape (isExifThumbnailOnItsSide in src/app/shared/exif-thumbnail-on-its-side.ts).
 * - Of a TIFF file, the texts that exifr left out are read with the app's own reader, and a GeoTIFF's location, which
 *   `parseMs` counts too (withTiffExifTexts, withGeoTiffLocation).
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
  let output: Record<string, unknown> | undefined;
  let frame: FrameSize | null;
  try {
    ({ output, read: frame } = await managedExifr.parseWithRead(filePath, exifrOptions, frameSizeOf));
    if (FilenameExtension.isTiff(extension))
      output = await withGeoTiffLocation(filePath, await withTiffExifTexts(filePath, output));
  } catch (error) {
    return { parse: 'failed', error: describe(error) };
  }
  const parseMs = performance.now() - parseStart;
  if (!output) return { parse: 'empty' };

  const picked = pickOutput(output);
  const thumbnailStart = performance.now();
  try {
    const bytes = await exifThumbnailBytes(filePath);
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
