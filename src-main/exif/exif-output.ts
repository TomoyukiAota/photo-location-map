import type { TiffExif } from '../tiff/tiff-file.js';
import { exifDate } from './exif-date.js';

/**
 * The EXIF fields that the app's own reader read (TiffExif in src-main/tiff/tiff-file.ts), by the names that readExif()
 * gives them (src-main/exif/read-exif.ts), which exifr gave them: DateTimeOriginal as a Date of its clock in the local
 * time zone (exifDate), and the size of the photo as ExifImageWidth and ExifImageHeight. A field that was not read is
 * left out. The photo data cache keeps what readExif() gives: bump readerVersion (src-main/exif/photo-data-cache.ts)
 * when this changes.
 */
export function exifOutputOf(fields: TiffExif): Record<string, unknown> {
  const output: Record<string, unknown> = {
    DateTimeOriginal: fields.dateTimeOriginal === undefined ? undefined : exifDate(fields.dateTimeOriginal),
    ExifImageHeight: fields.pixelYDimension,
    ExifImageWidth: fields.pixelXDimension,
    latitude: fields.latitude,
    longitude: fields.longitude,
    Orientation: fields.orientation,
    Make: fields.make,
  };
  return Object.fromEntries(Object.entries(output).filter(([, value]) => value !== undefined));
}
