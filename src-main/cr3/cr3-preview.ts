import { FileHandle, open } from 'node:fs/promises';
import { managedExifr } from '../../electron-util/managed-exifr.js';
import type { Cr3JpegForThumbnail } from '../../src-shared/bridge/plm-bridge.js';
import { isCutShort } from '../../src-shared/jpeg/cut-short-jpeg.js';
import { FrameSize, isBrowserDecodableFrame, jpegFrameSize } from '../../src-shared/jpeg/jpeg-segments.js';
import { Cr3Container, Cr3Preview, readCr3Container, readCr3Range } from './cr3-container.js';
import { cr3HevcPreviewToJpeg } from './cr3-hevc-preview.js';
import { readCr3Metadata } from './cr3-metadata.js';

/** The normal PRVW is about 2 MP. Keep corrupt or unusually large JPEGs from using excessive memory when decoded. */
const maxPreviewPixels = 16_000_000;

/**
 * The JPEG of track 1 is as large as the photo, 45 megapixels from an EOS R5. The page decodes it at a fraction of that
 * for a thumbnail (src/app/jpeg-png-thumbnail/jpeg-png-image-decoding.ts), so it may be larger than a preview, though
 * not larger than any camera's photo, as a corrupt one could say.
 */
const maxFullSizePixels = 100_000_000;

/** Returns an EXIF orientation from 1 to 8. */
function validOrientation(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 8 ? value : undefined;
}

async function orientationOf(bytes: Buffer, frame: FrameSize, metadata: Record<string, unknown>): Promise<number> {
  try {
    // If the embedded JPEG describes its own pixels, use its orientation.
    const jpeg = await managedExifr.parse(bytes, { translateValues: false, pick: ['Orientation'] });
    const orientation = validOrientation(jpeg?.Orientation);
    if (orientation !== undefined)
      return orientation;
  } catch {
    // A bad APP1 segment does not prevent the JPEG from being shown with the camera's orientation.
  }

  const orientation = validOrientation(metadata.Orientation) ?? 1;
  const width = metadata.ExifImageWidth;
  const height = metadata.ExifImageHeight;
  if (orientation >= 5 && typeof width === 'number' && typeof height === 'number' && width > 0 && height > 0
    && width !== height && frame.width !== frame.height && (width > height) !== (frame.width > frame.height)) {
    // The camera's preview already has the turned dimensions.
    return 1;
  }
  return orientation;
}

/**
 * The JPEG of a candidate: its bytes, or, for one of HEVC, a JPEG of SDR made of it (cr3-hevc-preview.ts), at most
 * `longerSide` pixels on its longer side where it is given; null when it cannot be read or decoded.
 */
async function jpegOf(handle: FileHandle, candidate: Cr3Preview, longerSide?: number): Promise<Buffer | null> {
  const bytes = await readCr3Range(handle, candidate).catch(() => null);
  if (!bytes || candidate.coding === 'jpeg')
    return bytes;
  const jpeg = await cr3HevcPreviewToJpeg(bytes, candidate.width, candidate.height, longerSide).catch(() => null);
  return jpeg && Buffer.from(jpeg.buffer, jpeg.byteOffset, jpeg.byteLength);
}

/**
 * The first of `candidates` that is a whole JPEG, of a frame that the page decodes and of at most `maxPixels`, with the
 * size of its frame; null when none is. One of HEVC is made a JPEG at most `longerSide` pixels on its longer side.
 */
async function firstUsableJpeg(handle: FileHandle, candidates: readonly Cr3Preview[], maxPixels: number,
                               longerSide?: number): Promise<{ bytes: Buffer; frame: FrameSize } | null> {
  for (const candidate of candidates) {
    const bytes = await jpegOf(handle, candidate, longerSide);
    if (!bytes)
      continue;
    const frame = await jpegFrameSize(
      async (offset, length) => offset + length <= bytes.length ? bytes.subarray(offset, offset + length) : undefined,
      isBrowserDecodableFrame,
    );
    if (frame && frame.width * frame.height <= maxPixels && !isCutShort(bytes))
      return { bytes, frame };
  }
  return null;
}

/** Reads only the selected JPEG and its orientation, falling back to another embedded JPEG if it is unusable. */
export async function readCr3PreviewFrom(handle: FileHandle, { metadata, previews }: Cr3Container, preferLarge: boolean):
    Promise<{ bytes: Uint8Array; orientation: number } | null> {
  const candidates = [...previews].sort((first, second) => {
    const byArea = first.width * first.height - second.width * second.height;
    return preferLarge ? -byArea : byArea;
  });
  const jpeg = await firstUsableJpeg(handle, candidates, maxPreviewPixels);
  if (!jpeg)
    return null;
  const details = await readCr3Metadata(handle, { ifd0: metadata.ifd0, exif: metadata.exif });
  return { bytes: jpeg.bytes, orientation: await orientationOf(jpeg.bytes, jpeg.frame, details) };
}

export async function readCr3Preview(filePath: string, preferLarge: boolean):
    Promise<{ bytes: Uint8Array; orientation: number } | null> {
  try {
    const handle = await open(filePath, 'r');
    try {
      const container = await readCr3Container(handle);
      return await readCr3PreviewFrom(handle, container, preferLarge);
    } finally {
      await handle.close();
    }
  } catch {
    // The preview is optional. A photo can still appear on the map if its metadata was read.
    return null;
  }
}

/**
 * The JPEGs that a thumbnail of `longerSide` pixels on its longer side is made from, in the order that they are tried:
 * the smallest that is at least as large, then the larger ones, then the smaller ones from the largest.
 */
function jpegsForThumbnail(images: readonly Cr3Preview[], longerSide: number): Cr3Preview[] {
  const areaOf = (image: Cr3Preview) => image.width * image.height;
  const isLargeEnough = (image: Cr3Preview) => Math.max(image.width, image.height) >= longerSide;
  return [
    ...images.filter(isLargeEnough).sort((first, second) => areaOf(first) - areaOf(second)),
    ...images.filter(image => !isLargeEnough(image)).sort((first, second) => areaOf(second) - areaOf(first)),
  ];
}

/**
 * The JPEG that the camera wrote in a Canon CR3 photo from which the page makes its thumbnail of `longerSide` pixels on
 * the longer side, at High quality (src/app/jpeg-png-thumbnail/), with the orientation at which to show it and the
 * time that the file had when it was read, which the cache keeps; null when the file holds no image that can be used,
 * or when it cannot be read.
 * TL;DR: The smallest of the camera's JPEGs that is at least as large as the thumbnail, so that the thumbnail is not
 * stretched, and is made fast: PRVW, of 1620 x 1080, for up to 1,600 pixels, and the JPEG of track 1, as large as the
 * photo, above that. Where one cannot be used, the next larger, and then the smaller ones, THMB of 160 x 120 last.
 * Details:
 * - A photo taken with HDR PQ holds HEVC instead, of which a JPEG of SDR is made, no larger than the thumbnail
 *   (cr3-hevc-preview.ts): from PRVW, at most 1,620 pixels, as track 1 is not decoded.
 * - Only that JPEG is read, not the sensor data, which the app does not develop: the camera developed these JPEGs from
 *   it, with its picture style and its corrections of the lens, as its screen showed the photo. LibRaw, which can
 *   develop the sensor data of CR3 files, applies neither, and took 0.2 to 0.6 s for a photo at half its size.
 * - Measured on an Apple M5, the page made a thumbnail of 400 pixels from PRVW in 7 to 11 ms, and one of 2,000 pixels
 *   from the JPEG of track 1, of 0.7 to 2.8 MB, in 50 to 191 ms (docs/tasks/20261130_cr3-thumbnails/STATUS.md).
 */
export async function readCr3JpegForThumbnail(filePath: string, longerSide: number): Promise<Cr3JpegForThumbnail | null> {
  try {
    const handle = await open(filePath, 'r');
    try {
      const { mtime } = await handle.stat();
      const { metadata, previews, fullSizeJpeg } = await readCr3Container(handle, { fullSizeJpeg: true });
      const images = fullSizeJpeg ? [...previews, fullSizeJpeg] : previews;
      const jpeg = await firstUsableJpeg(handle, jpegsForThumbnail(images, longerSide), maxFullSizePixels, longerSide);
      if (!jpeg)
        return null;
      const details = await readCr3Metadata(handle, { ifd0: metadata.ifd0, exif: metadata.exif });
      return { bytes: jpeg.bytes, orientation: await orientationOf(jpeg.bytes, jpeg.frame, details), lastModified: mtime.toISOString() };
    } finally {
      await handle.close();
    }
  } catch {
    // The page shows the camera's preview as it is then, or the image that says that there is none.
    return null;
  }
}
