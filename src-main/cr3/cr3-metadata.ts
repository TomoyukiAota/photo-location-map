import type { FileHandle } from 'node:fs/promises';
import { managedExifr } from '../../electron-util/managed-exifr.js';
import { exifOutputOf } from '../exif/exif-output.js';
import { tiffExifOfBlocks } from '../tiff/tiff-file.js';
import { Cr3Container, Cr3FileRange, readCr3Range } from './cr3-container.js';

/** The bytes of a TIFF block of the CR3 file of `handle`; undefined where it has none, or where it cannot be read. */
async function blockOf(handle: FileHandle, range: Cr3FileRange | undefined): Promise<Buffer | undefined> {
  if (!range)
    return undefined;
  // A damaged block can leave the photo's other blocks, including its location, readable.
  return readCr3Range(handle, range).catch(() => undefined);
}

/**
 * The metadata of a CR3, from its IFD0, ExifIFD and GPSInfo, which Canon writes as TIFF blocks of their own, each with
 * its directory first, read by the app's TIFF reader (tiffExifOfBlocks in src-main/tiff/tiff-file.ts), by the names
 * that readExif() gives them (exifOutputOf in src-main/exif/exif-output.ts). What readExif() gives of a CR3 photo
 * (src-main/exif/read-exif.ts), which the photo data cache keeps: bump readerVersion (src-main/exif/photo-data-cache.ts)
 * when it changes.
 */
export async function readCr3Metadata(handle: FileHandle, metadata: Cr3Container['metadata']): Promise<Record<string, unknown>> {
  const [ifd0, exif, gps] = await Promise.all([blockOf(handle, metadata.ifd0), blockOf(handle, metadata.exif), blockOf(handle, metadata.gps)]);
  return exifOutputOf(await tiffExifOfBlocks({ ifd0, exif, gps }));
}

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

/**
 * Every tag of a CR3's IFD0, ExifIFD and GPSInfo, as exifr reads them with its options of `true`, which Photo Data
 * Viewer shows of a CR3 photo (src-main/photo-data-viewer/cr3-photo-for-viewer.ts). The app's own reader reads only the
 * fields that readExif() gives; this goes with exifr (docs/tasks/20261201_exif-library/STATUS.md).
 */
export async function readCr3MetadataForViewer(handle: FileHandle, metadata: Cr3Container['metadata']): Promise<Record<string, unknown>> {
  const read = async (range: Cr3FileRange | undefined, tag?: number) => {
    const bytes = await blockOf(handle, range);
    const tiff = bytes && (tag === undefined ? bytes : withSubdirectory(bytes, tag));
    return tiff ? await managedExifr.parse(tiff, true).catch(() => undefined) : undefined;
  };
  const [ifd0, exif, gps] = await Promise.all([read(metadata.ifd0), read(metadata.exif, 0x8769), read(metadata.gps, 0x8825)]);
  return { ...ifd0, ...exif, ...gps };
}
