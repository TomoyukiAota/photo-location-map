import type { FrameSize } from '../jpeg/jpeg-segments.js';

/**
 * The EXIF fields that the app uses, by the names and in the forms that exifr gave them with `translateValues: false`
 * and its `pick` option, which the main process keeps (src-main/exif/read-exif.ts). Plain data, which IPC copies as it
 * is; Date stays a Date. The photo data cache keeps them: bump readerVersion (src-main/exif/photo-data-cache.ts) when
 * they change.
 */
export interface ExifReadOutput {
  DateTimeOriginal?: Date;
  ExifImageHeight?: number;
  ExifImageWidth?: number;
  latitude?: number;
  longitude?: number;
  Orientation?: number;
  Make?: string;
}

/**
 * The thumbnail in a photo's EXIF data, as the main process found it when it read the photo:
 * - 'jpeg': a JPEG whose frame the page decodes (orientedJpeg in src-shared/jpeg/oriented-jpeg.ts), of `width` ×
 *   `height` as it is shown, turned as the photo's orientation says. The page shows it from its address
 *   (exifThumbnailUrl in src-shared/main-window-schemes.ts), which the main process answers by reading it again.
 * - 'cut-short': a JPEG whose end is missing (isCutShort in src-shared/jpeg/cut-short-jpeg.ts), which the page would
 *   show the first rows of, so that the photo is one without a thumbnail of its EXIF data.
 * - 'other': another thumbnail, which the page turns on a canvas from its bytes, as it did every one before.
 * The photo data cache keeps it, but for 'other': bump readerVersion (src-main/exif/photo-data-cache.ts) when what the
 * main process finds changes.
 * TL;DR: Its bytes are not sent, but for 'other', which seldom comes, so that a folder's thumbnails are read only as
 * they are shown.
 * Details: Every photo's thumbnail was sent when its folder opened, and the page made a Blob and an object URL of each:
 * 28.7 s of the 50.6 s that reading the EXIF data of 100,000 photos took, and 3.2 GB of the main process for 271,070,
 * as Chromium keeps the data of Blobs in the browser process, on an Apple M5 in November 2026
 * (docs/tasks/20261130_metadata-cache/STATUS.md).
 */
export type ExifThumbnailRead =
  | { kind: 'jpeg'; width: number; height: number }
  | { kind: 'cut-short' }
  | { kind: 'other'; bytes: Uint8Array };

/**
 * What the main process read from one photo. A failure is described in `error`, as an IPC rejection would keep only
 * its message anyway, and the renderer handles each failure as it did when it called exifr itself, but the thumbnail's:
 * - 'failed': parsing threw; the photo has no Exif.
 * - 'empty': the photo has no EXIF; it has no Exif.
 * - 'ok': parsed. The embedded thumbnail was then extracted, or `thumbnailError` says why it could not be, and the
 *   photo has the rest of its Exif without it (createExif in src/app/shared/exif-fetcher/fetch-exif-of-photos.ts).
 *   `frame` is the size of a JPEG's frame, its pixels as they are stored, before the orientation turns them, which the
 *   EXIF data may not give as it is (jpegFrameSize in src-shared/jpeg/jpeg-segments.ts); null for another file, or one
 *   whose frame header was not found.
 * The photo data cache keeps it, but for a failure and the cases that its comment lists: bump readerVersion
 * (src-main/exif/photo-data-cache.ts) when it changes.
 */
export type ExifReadResult =
  | { parse: 'failed'; error: string }
  | { parse: 'empty' }
  | { parse: 'ok'; output: ExifReadOutput; frame?: FrameSize | null; thumbnail: ExifThumbnailRead | null; thumbnailError?: string;
      /** How long parsing and extracting took in the main process, for the performance comparisons. */
      parseMs: number; thumbnailMs: number };

/** What the main process read of photos of a folder, in the order asked, and how many of them came from its cache. */
export interface PhotosRead {
  readonly results: ExifReadResult[];
  readonly fromCache: number;
}
