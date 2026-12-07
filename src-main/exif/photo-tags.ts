import ExifReader from 'exifreader';
import type { FileHandle } from 'node:fs/promises';
import type { ExpandedTags } from 'exifreader';
import { exifDate } from './exif-date.js';

// TL;DR: The metadata of a JPEG, HEIF, PNG, WebP or AVIF photo, read with ExifReader from the first bytes of its file,
// read through a handle of it, as few as ExifReader needs: one read of 128 KiB for a phone's JPEG or HEIC.
// Details:
// - ExifReader replaced exifr 7.1.3, which had had no release since 2021, and failed for a HEIC of an iPhone 17 and
//   for every file with Node.js 26 (docs/tasks/20261201_exif-library/STATUS.md).
// - ExifReader reads the bytes it is given, from the start of the file. Its `metadataRange` says where the metadata end
//   and whether they are all in what was read; more is read where they are not, at most maxReads times and
//   maxMetadataBytes in all. A HEIF file whose meta box comes after its image gives no range: it is read whole, up to
//   maxMetadataBytes. A read stops once the block that is wanted is whole, as the EXIF data of a PNG file, which
//   ExifReader would otherwise read to its end for the texts that may follow its image. A WebP file's EXIF chunk comes
//   after its image, as the WebP specification has it: a file larger than the first read, which says that it holds
//   one, is read up to the end that its RIFF header gives.
// - ExifReader's own `length: 'auto'` does the same by the path, but throws for a file without metadata, which exifr
//   gave as empty, and reads by the path rather than through the handle whose path was checked
//   (src-main/file-server/showable-file.ts).

/** The bytes of a file that are read first: the metadata of a phone's JPEG or HEIC, with their EXIF thumbnail. */
const headBytes = 128 * 1024;
/** The most bytes of a file that are read for its metadata. */
const maxMetadataBytes = 64 * 1024 * 1024;
/** The most reads of a file for its metadata. */
const maxReads = 4;

/** What ExifReader reads for readExif(): the EXIF data, with their thumbnail; not ICC, XMP, IPTC, Photoshop's data or MPF. */
export const exifOptions = {
  expanded: true, includeOffsets: true, excludeTags: { mpf: true, xmp: true, iptc: true, icc: true, photoshop: true },
} as const;

/** What ExifReader reads for the search for faces: the XMP data. */
export const xmpOptions = { expanded: true, includeOffsets: true, includeTags: { xmp: true } } as const;

/** The tags of a file, and the bytes of it that were read, from its start. */
export interface PhotoTags {
  readonly tags: ExpandedTags;
  readonly head: Buffer;
}

/** The first `length` bytes of the file of `handle`, as many of them as it has. */
async function readHead(handle: FileHandle, length: number): Promise<Buffer> {
  const buffer = Buffer.alloc(length);
  let done = 0;
  while (done < length) {
    const { bytesRead } = await handle.read(buffer, done, length - done, done);
    if (bytesRead === 0)
      break;
    done += bytesRead;
  }
  return buffer.subarray(0, done);
}

/** Whether `head` is of an ISO base media file, as HEIF is, whose meta box may come after its image. */
const isIsoBmff = (head: Buffer) => head.length >= 12 && head.toString('latin1', 4, 8) === 'ftyp';

/** Whether the block of `type` that ExifReader found is whole in the first `length` bytes that it was given. */
export function hasWhole(tags: ExpandedTags, type: 'exif' | 'xmp', length: number): boolean {
  return tags.metadataRange?.blocks?.some(block => block.type === type && block.end <= length) ?? false;
}

/**
 * The tags of the file of `handle`, of `size` bytes, that ExifReader reads with `options`, from as few of its first
 * bytes as it needs, read through the handle, which is left open; `wanted` says that what was read has what is wanted.
 * Throws, as ExifReader does, for a file of a format that it does not read, and where the file cannot be read.
 */
export async function readPhotoTags(handle: FileHandle, size: number, options: typeof exifOptions | typeof xmpOptions,
                                    wanted: (tags: ExpandedTags, length: number) => boolean): Promise<PhotoTags> {
  let length = Math.min(size, headBytes);
  for (let reads = 1; ; reads++) {
    const head = await readHead(handle, length);
    const tags = ExifReader.load(head, options);
    const range = tags.metadataRange;
    if (wanted(tags, head.length) || range?.complete || head.length >= size || head.length < length || reads >= maxReads)
      return { tags, head };
    const next = range && range.end > head.length ? range.end : !range && isIsoBmff(head) ? size : 0;
    const longer = Math.min(size, maxMetadataBytes, Math.max(next, length * 2));
    if (!next || longer <= head.length)
      return { tags, head };
    length = longer;
  }
}

/**
 * What ExifReader gives as the value of a tag that it cannot read, as of a broken entry (FAULTY_VALUE in its
 * src/tags-helpers.js), which is left out rather than taken for a text, such as the camera's make.
 */
const faultyValue = '<faulty value>';

/** The text of a tag of ASCII, as exifr gave it: without the NULs that end it and the spaces around it; undefined for none. */
function textOf(tag: { value?: unknown } | undefined): string | undefined {
  const value = Array.isArray(tag?.value) ? tag.value[0] : tag?.value;
  return typeof value === 'string' && value !== faultyValue ? value.replace(/\0+$/, '').trim() || undefined : undefined;
}

/** The number of a tag of one value. */
function numberOf(tag: { value?: unknown } | undefined): number | undefined {
  const value = Array.isArray(tag?.value) ? tag.value[0] : tag?.value;
  return typeof value === 'number' ? value : undefined;
}

/**
 * The degrees of a latitude or a longitude, as exifr gave them (ConvertDMSToDD in its src/segment-parsers/tiff-exif.mjs):
 * its degrees, minutes and seconds, each a rational, negative where `reference` is S or W; undefined for fewer than
 * three, and for what is not a number, as of 0/0, of which exifr made NaN, which no place takes for a location.
 */
function degreesOf(tag: { value?: unknown } | undefined, reference: string | undefined): number | undefined {
  const values = Array.isArray(tag?.value) ? tag.value.slice(0, 3) : [];
  if (values.length < 3 || !values.every(value => Array.isArray(value) && value.length === 2))
    return undefined;
  const [degrees, minutes, seconds] = (values as [number, number][]).map(([numerator, denominator]) => numerator / denominator);
  const value = degrees + (minutes / 60) + (seconds / (60 * 60));
  if (!Number.isFinite(value))
    return undefined;
  return reference === 'S' || reference === 'W' ? value * -1 : value;
}

/**
 * The fields of the EXIF data that readExif() gives (src-main/exif/read-exif.ts), by the names that exifr gave them:
 * DateTimeOriginal as a Date of its clock in the local time zone (exifDate), the size of the photo as ExifImageWidth and
 * ExifImageHeight, and the location where the GPS data have both its latitude and its longitude. A field that the
 * photo does not have is left out. The photo data cache keeps what readExif() gives: bump readerVersion
 * (src-main/exif/photo-data-cache.ts) when this changes.
 */
export function exifOutputOfTags(tags: ExpandedTags): Record<string, unknown> {
  const exif = (tags.exif ?? {}) as Record<string, { value?: unknown } | undefined>;
  const dateTimeOriginal = textOf(exif.DateTimeOriginal);
  const latitude = degreesOf(exif.GPSLatitude, textOf(exif.GPSLatitudeRef));
  const longitude = degreesOf(exif.GPSLongitude, textOf(exif.GPSLongitudeRef));
  const located = latitude !== undefined && longitude !== undefined;
  const output: Record<string, unknown> = {
    DateTimeOriginal: dateTimeOriginal === undefined ? undefined : exifDate(dateTimeOriginal),
    ExifImageHeight: numberOf(exif.PixelYDimension),
    ExifImageWidth: numberOf(exif.PixelXDimension),
    latitude: located ? latitude : undefined,
    longitude: located ? longitude : undefined,
    Orientation: numberOf(exif.Orientation),
    Make: textOf(exif.Make),
  };
  return Object.fromEntries(Object.entries(output).filter(([, value]) => value !== undefined));
}

/** Whether `head` is of a JPEG, the size of whose frame readExif() gives (src-main/exif/read-exif.ts). */
export const isJpeg = (head: Uint8Array) => head.length >= 2 && head[0] === 0xff && head[1] === 0xd8;

/** The bytes of the thumbnail in the EXIF data of `tags`; undefined where they have none. */
export function exifThumbnailOfTags(tags: ExpandedTags): Buffer | undefined {
  const image = tags.thumbnail?.image;
  if (!image || !image.byteLength)
    return undefined;
  return Buffer.isBuffer(image) ? image : Buffer.from(image as ArrayBuffer);
}
