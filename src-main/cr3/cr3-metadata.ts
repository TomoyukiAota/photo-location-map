import type { FileHandle } from 'node:fs/promises';
import { managedExifr } from '../../electron-util/managed-exifr.js';
import { exifrOptions } from '../exif/exifr-options.js';
import { Cr3Container, Cr3FileRange, readCr3Range } from './cr3-container.js';

/**
 * A Canon CR3 stores IFD0, ExifIFD and GPSInfo in separate TIFF blocks. Exifr expects a TIFF's first IFD to point at its
 * Exif and GPS subdirectories. Add that first IFD at the end of a block and point its header there, so the offsets of
 * the existing directory and its values stay relative to the same TIFF header.
 */
function withSubdirectory(bytes: Buffer, tag: number): Buffer | undefined {
  if (bytes.length < 8)
    return undefined;
  const littleEndian = bytes.toString('ascii', 0, 2) === 'II';
  if (!littleEndian && bytes.toString('ascii', 0, 2) !== 'MM')
    return undefined;

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const originalIfd = view.getUint32(4, littleEndian);
  if (view.getUint16(2, littleEndian) !== 42 || originalIfd < 8 || originalIfd + 2 > bytes.length)
    return undefined;

  const newIfd = bytes.length + bytes.length % 2;
  const wrapped = Buffer.alloc(newIfd + 18); // Entry count, one 12-byte entry and a zero next-IFD pointer.
  bytes.copy(wrapped);
  const output = new DataView(wrapped.buffer, wrapped.byteOffset, wrapped.byteLength);
  output.setUint32(4, newIfd, littleEndian);
  output.setUint16(newIfd, 1, littleEndian);
  output.setUint16(newIfd + 2, tag, littleEndian);
  output.setUint16(newIfd + 4, 4, littleEndian); // TIFF LONG
  output.setUint32(newIfd + 6, 1, littleEndian);
  output.setUint32(newIfd + 10, originalIfd, littleEndian);
  return wrapped;
}

type ParseOptions = Parameters<typeof managedExifr.parse>[1];

async function readDirectory(handle: FileHandle, range: Cr3FileRange | undefined, options: ParseOptions, tag?: number):
    Promise<Record<string, unknown> | undefined> {
  if (!range)
    return undefined;
  try {
    const bytes = await readCr3Range(handle, range);
    const tiff = tag === undefined ? bytes : withSubdirectory(bytes, tag);
    return tiff && await managedExifr.parse(tiff, options);
  } catch {
    // A damaged directory can leave the photo's other directories, including its location, readable.
    return undefined;
  }
}

/**
 * The metadata of a CR3, from its IFD0, ExifIFD and GPSInfo, as exifr reads them with `options`. With exifrOptions,
 * what readExif() gives of a CR3 photo (src-main/exif/read-exif.ts), which the photo data cache keeps: bump
 * readerVersion (src-main/exif/photo-data-cache.ts) when it changes.
 */
export async function readCr3Metadata(
  handle: FileHandle, metadata: Cr3Container['metadata'], options: ParseOptions = exifrOptions,
): Promise<Record<string, unknown>> {
  const [ifd0, exif, gps] = await Promise.all([
    readDirectory(handle, metadata.ifd0, options),
    readDirectory(handle, metadata.exif, options, 0x8769),
    readDirectory(handle, metadata.gps, options, 0x8825),
  ]);
  return { ...ifd0, ...exif, ...gps };
}
