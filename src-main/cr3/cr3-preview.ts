import { FileHandle, open } from 'node:fs/promises';
import { managedExifr } from '../../electron-util/managed-exifr.js';
import { isCutShort } from '../../src-shared/jpeg/cut-short-jpeg.js';
import { FrameSize, isBrowserDecodableFrame, jpegFrameSize } from '../../src-shared/jpeg/jpeg-segments.js';
import { Cr3Container, readCr3Container, readCr3Range } from './cr3-container.js';
import { readCr3Metadata } from './cr3-metadata.js';

/** The normal PRVW is about 2 MP. Keep corrupt or unusually large JPEGs from using excessive memory when decoded. */
const maxPreviewPixels = 16_000_000;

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

/** Reads only the selected JPEG and its orientation, falling back to another embedded JPEG if it is unusable. */
export async function readCr3PreviewFrom(handle: FileHandle, { metadata, previews }: Cr3Container, preferLarge: boolean):
    Promise<{ bytes: Uint8Array; orientation: number } | null> {
  const candidates = [...previews].sort((first, second) => {
    const byArea = first.width * first.height - second.width * second.height;
    return preferLarge ? -byArea : byArea;
  });
  for (const candidate of candidates) {
    const bytes = await readCr3Range(handle, candidate).catch(() => null);
    if (!bytes)
      continue;
    const frame = await jpegFrameSize(
      async (offset, length) => offset + length <= bytes.length ? bytes.subarray(offset, offset + length) : undefined,
      isBrowserDecodableFrame,
    );
    if (!frame || frame.width * frame.height > maxPreviewPixels || isCutShort(bytes))
      continue;
    const details = await readCr3Metadata(handle, { ifd0: metadata.ifd0, exif: metadata.exif });
    return { bytes, orientation: await orientationOf(bytes, frame, details) };
  }
  return null;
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
