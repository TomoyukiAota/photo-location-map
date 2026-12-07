// A PNG photo whose eXIf chunk holds EXIF data with a thumbnail, as an app that keeps a photo's EXIF data when it
// writes the photo as a PNG leaves them. Made here, so that no such file has to be committed.
import { crc32, deflateSync } from 'node:zlib';

/** A chunk of a PNG: its length, its type, its data and the CRC of its type and data. */
function chunk(type, data) {
  const bytes = Buffer.alloc(12 + data.length);
  bytes.writeUInt32BE(data.length, 0);
  bytes.write(type, 4, 'latin1');
  Buffer.from(data).copy(bytes, 8);
  bytes.writeUInt32BE(crc32(bytes.subarray(4, 8 + data.length)), 8 + data.length);
  return bytes;
}

/**
 * A grey PNG of `width` x `height` pixels, of 8-bit RGB, with `tiff` in its eXIf chunk: the TIFF structure of EXIF
 * data, as a JPEG's APP1 segment holds it after "Exif\0\0" (exifSegmentOf in src-shared/jpeg/jpeg-segments.ts), whose
 * offsets are from its own start, as in the PNG. The chunk comes before IDAT, as the PNG specification asks.
 */
export function pngWithExif(tiff, { width = 64, height = 48 } = {}) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8; // bits for each sample
  header[9] = 2; // RGB
  // Each row starts with its filter, none.
  const row = Buffer.alloc(1 + 3 * width, 0x80);
  row[0] = 0;
  const pixels = Buffer.concat(Array.from({ length: height }, () => row));
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('eXIf', tiff),
    chunk('IDAT', deflateSync(pixels)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}
