/**
 * The options with which exifr reads the EXIF data of a photo, and the metadata of a CR3
 * (src-main/cr3/cr3-metadata.ts), for readExif() (src-main/exif/read-exif.ts). The photo data cache keeps what
 * readExif() gives: bump readerVersion (src-main/exif/photo-data-cache.ts) when these change, or when an upgrade of
 * exifr changes what it gives, which test/src-main/exif/read-exif-pinned.spec.em.main.ts tells.
 */
export const exifrOptions = {
  translateValues: false,
  pick: [
    'DateTimeOriginal',
    'ExifImageHeight',
    'ExifImageWidth',
    'GPSLatitude',     // Required for exifrParseOutput.latitude
    'GPSLatitudeRef',  // Required for exifrParseOutput.latitude to be correctly calculated
    'GPSLongitude',    // Required for exifrParseOutput.longitude
    'GPSLongitudeRef', // Required for exifrParseOutput.longitude to be correctly calculated
    'Orientation',
    'Make',            // For analytics: which cameras users shoot with.
  ],
};
