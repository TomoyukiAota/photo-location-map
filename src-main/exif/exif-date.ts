/**
 * The date of a text of EXIF data, such as DateTimeOriginal's "YYYY:MM:DD HH:MM:SS", as a Date of that clock in the
 * local time zone, as exifr 7.1.3 made it; the text itself where it is not a date. The photo data cache keeps it: bump
 * readerVersion (src-main/exif/photo-data-cache.ts) when it changes.
 * TL;DR: exifr's reviveDate (its src/dicts/tiff-revivers.mjs), to its quirks, so that what readExif() gives of a photo
 * stays as it was while the app reads the EXIF data itself and with ExifReader rather than with exifr
 * (docs/tasks/20261201_exif-library/STATUS.md).
 * Details:
 * - The text is cut at each "-", ":" and space, and its parts made numbers: "2022:04:06 18:50:25" is 6 April 2022 at
 *   18:50:25 on the local clock. OffsetTimeOriginal is not read, as the app never read it.
 * - A text of a date alone, "2003:08:30", gives the text: its time, undefined rather than NaN, makes the Date invalid.
 */
export function exifDate(text: string): Date | string {
  const [year, month, day, hours, minutes, seconds] = text.trim().split(/[-: ]/g).map(Number);
  const date = new Date(year, month - 1, day);
  if (!Number.isNaN(hours) && !Number.isNaN(minutes) && !Number.isNaN(seconds)) {
    date.setHours(hours);
    date.setMinutes(minutes);
    date.setSeconds(seconds);
  }
  return Number.isNaN(date.getTime()) ? text : date;
}
