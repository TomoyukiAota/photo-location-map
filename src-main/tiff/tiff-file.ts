import type { BigIntStats } from 'fs';
import { open, type FileHandle } from 'fs/promises';
import { isBrowserDecodableFrame, jpegFrameSize } from '../../src-shared/jpeg/jpeg-segments.js';
import { geoTiffLocation, type GeoLocation } from './geotiff-location.js';
import { maxIccProfileBytes } from './icc-profile.js';

// TL;DR: Reads what the thumbnail of a TIFF file is made from: the images that its directories describe, its pages and
// the images of their SubIFDs, at their sizes, the JPEGs in it that the page decodes, and where its ICC profile is,
// with as little of the file as they need. tiff-decoding.ts decodes such an image in a utility process. Reads too the
// texts of its EXIF data that exifr leaves out (tiffExifTexts), and where a GeoTIFF is (tiffGeoLocation).
// Details:
// - A TIFF file's directories may be anywhere in it, after the pixels as libtiff and ImageIO write them, so each is read
//   where the one before it, or the header, says. Only the tags that a thumbnail needs are read of each.
// - Which image a thumbnail is made from: the smallest that is as large as the thumbnail, so that a GeoTIFF of 305
//   megapixels with its reduced copies (overviews) takes 0.1 s rather than 5 (sourceForThumbnail). Most TIFF files with a
//   location have none: exports of photos (Photos, Lightroom) and the bands of drones' cameras
//   (docs/tasks/20261201_tiff-thumbnails/STATUS.md).
// - The limits below keep a broken or crafted file from making the main process allocate what the file's sizes claim,
//   and from reading its directories in a loop: of each image, only as many offsets of strips or tiles as its size
//   needs are read, and all the values of the file's directories that are read together are at most maxValueBytesOfFile,
//   as several directories may point to the same values.

const maxDirectories = 64;
const maxEntriesPerDirectory = 4096;
/** The most bytes of one tag's values that are read, as a broken count could claim gigabytes. */
const maxValueBytes = 16 * 1024 * 1024;
/** The most bytes of values that are read of a file's directories together: 2 million tiles' offsets and sizes. */
const maxValueBytesOfFile = 32 * 1024 * 1024;
const maxPhotoshopResources = 1024;
/** The JPEGs in a TIFF file that the page may decode, up to this many pixels: as large as a camera's photo. */
const maxJpegPixels = 100_000_000;
/** And up to this many bytes, which the main process reads and sends to the page. */
const maxJpegBytes = 64 * 1024 * 1024;
/**
 * The most pixels of an image that the app decodes for a thumbnail, without a reduced copy that it could take: about 7
 * s of a utility process for one of Deflate in tiles, on an Apple M5, and a decoding whose memory does not grow with
 * the image (tiff-decoding.ts). A larger one, such as a GIS image of gigapixels, shows that it has no thumbnail.
 */
const maxDecodedPixels = 500_000_000;
/**
 * The longest side of a JPEG in a TIFF file that a place shows as the thumbnail that the file holds, as a JPEG photo's
 * EXIF thumbnail (tiffExifThumbnail): Photoshop's, of 160 pixels, and the JPEGs of reduced images.
 */
const maxExifThumbnailLongerSide = 1024;

const tiffTag = {
  newSubfileType: 254, imageWidth: 256, imageLength: 257, bitsPerSample: 258, compression: 259, photometric: 262,
  fillOrder: 266, stripOffsets: 273, orientation: 274, samplesPerPixel: 277, rowsPerStrip: 278, stripByteCounts: 279,
  planarConfiguration: 284, predictor: 317, colorMap: 320, tileWidth: 322, tileLength: 323, tileOffsets: 324,
  tileByteCounts: 325, subIfds: 330, sampleFormat: 339, jpegTables: 347, jpegInterchangeFormat: 513,
  jpegInterchangeFormatLength: 514, photoshop: 34377, iccProfile: 34675,
} as const;
const neededTags: ReadonlySet<number> = new Set(Object.values(tiffTag));

/**
 * The tags of EXIF data that tiffExif reads: of the first page, its make and its orientation, and where its EXIF and
 * GPS directories are; of its EXIF directory, the date and the size of the photo.
 */
const exifTag = {
  make: 0x010f, orientation: 0x0112, exifIfd: 0x8769, gpsIfd: 0x8825, dateTimeOriginal: 0x9003, pixelXDimension: 0xa002,
  pixelYDimension: 0xa003,
} as const;
const exifTags: ReadonlySet<number> = new Set(Object.values(exifTag));
/** The tags of a GPS directory that tiffExif reads: the latitude and the longitude, with the hemispheres of each. */
const gpsTag = { latitudeRef: 1, latitude: 2, longitudeRef: 3, longitude: 4 } as const;
const gpsTags: ReadonlySet<number> = new Set(Object.values(gpsTag));
/** The most bytes of a text that is read: far more than a camera's make or a date has. */
const maxTextBytes = 1024;
/** UTF-8, as exifr decodes a text. */
const utf8 = new TextDecoder('utf-8');

/** The tags that tiffGeoLocation reads, of the first page: the size of its image, and those of GeoTIFF. */
const geoTiffTag = {
  imageWidth: 256, imageLength: 257, modelPixelScale: 33550, modelTiepoint: 33922, modelTransformation: 34264,
  geoKeyDirectory: 34735, geoDoubleParams: 34736, geoAsciiParams: 34737,
} as const;
const geoTiffTags: ReadonlySet<number> = new Set(Object.values(geoTiffTag));
/** The most GeoKeys that are read, of a directory that may say that it has more: GDAL writes 5 to 21. */
const maxGeoKeys = 256;
/** The most values of GeoDoubleParams that are read: GDAL writes 8 for a Transverse Mercator of the file's own. */
const maxGeoDoubles = 256;
/** The most bytes of GeoAsciiParams that are read: Esri's description of Web Mercator, the longest seen, takes 443. */
const maxGeoAsciiBytes = 16 * 1024;

/** The size in bytes of one value of each type of TIFF and BigTIFF. */
const typeSizes: Readonly<Record<number, number>> = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 6: 1, 7: 1, 8: 2, 9: 4, 10: 8, 11: 4, 12: 8, 13: 4, 16: 8, 17: 8, 18: 8 };

/**
 * An image of a TIFF file, as its directory describes it, which a message to the utility process copies as it is.
 * `blockWidth` × `blockHeight` is the size of a tile, or of a strip, which is as wide as the image.
 */
export interface TiffImage {
  /** The first page, another page, an image of the first page's SubIFDs, or one of another page's SubIFDs. */
  readonly kind: 'first' | 'page' | 'sub' | 'subOfPage';
  readonly width: number;
  readonly height: number;
  readonly bitsPerSample: number;
  readonly samplesPerPixel: number;
  /** 1 for unsigned integers, 2 for signed ones, 3 for floating point. */
  readonly sampleFormat: number;
  readonly compression: number;
  readonly photometric: number;
  /** 1 for the samples of a pixel together, 2 for each sample in a plane of its own. */
  readonly planar: number;
  readonly predictor: number;
  /**
   * FillOrder: 1 for the bits of each byte of the strips or tiles from the highest, 2 from the lowest, as some fax
   * software writes them.
   */
  readonly fillOrder: number;
  /** NewSubfileType: bit 0 for a reduced copy of another image, bit 2 for a mask. */
  readonly subfileType: number;
  readonly tiled: boolean;
  readonly blockWidth: number;
  readonly blockHeight: number;
  readonly offsets: readonly number[];
  readonly byteCounts: readonly number[];
  readonly jpegTables?: Uint8Array;
  readonly colorMap?: readonly number[];
}

/** A JPEG in a TIFF file that the page decodes: Photoshop's thumbnail, or one that a directory points to. */
export interface TiffJpeg {
  readonly offset: number;
  readonly length: number;
  /** The size of its frame. */
  readonly width: number;
  readonly height: number;
  /** A thumbnail, or the pixels of an image of old-style JPEG (compression 6), which a directory points to too. */
  readonly role: 'thumbnail' | 'image';
  /**
   * The image that the JPEG's directory describes, which the JPEG shows: Photoshop's thumbnail shows the first page;
   * none for a directory that describes no image, as EXIF's IFD1 of a thumbnail. A JPEG of another page's SubIFDs is
   * not kept, whether its directory describes an image or not.
   */
  readonly ofImage?: TiffImage;
}

/**
 * Where the ICC profile of a TIFF file's first page is (InterColorProfile, tag 34675), which the utility process reads
 * (tiff-thumbnail-worker.ts): the colors of the photo, of its reduced copies too, whose directories have none.
 */
export interface TiffIccProfile {
  readonly offset: number;
  readonly length: number;
}

/** What a TIFF file holds for its thumbnail. */
export interface TiffStructure {
  readonly littleEndian: boolean;
  readonly images: readonly TiffImage[];
  readonly jpegs: readonly TiffJpeg[];
  /** EXIF's Orientation of the first page, from 1 to 8, at which its images are shown. */
  readonly orientation: number;
  readonly iccProfile?: TiffIccProfile;
}

class TiffFormatError extends Error {}

/**
 * Which file a TIFF file is, and which version of it: its device and its inode, its size, and when it was last
 * written, in nanoseconds. As text, as Windows gives inodes past 2^53, which a number would round to another's.
 */
export interface TiffFileVersion {
  readonly dev: string;
  readonly ino: string;
  readonly size: string;
  readonly mtimeNs: string;
}

/** The version of a file by its stats, read with `{ bigint: true }`. */
export const fileVersionOf = ({ dev, ino, size, mtimeNs }: BigIntStats): TiffFileVersion =>
  ({ dev: String(dev), ino: String(ino), size: String(size), mtimeNs: String(mtimeNs) });

/** Whether two versions are of the same file, unchanged. */
export const isSameFileVersion = (a: TiffFileVersion, b: TiffFileVersion) =>
  a.dev === b.dev && a.ino === b.ino && a.size === b.size && a.mtimeNs === b.mtimeNs;

/** Reads `length` bytes at `position`, all of them, or throws. */
export async function readAt(handle: FileHandle, position: number, length: number): Promise<Buffer> {
  const buffer = Buffer.alloc(length);
  let done = 0;
  while (done < length) {
    const { bytesRead } = await handle.read(buffer, done, length - done, position + done);
    if (bytesRead === 0)
      throw new TiffFormatError(`The file ends before ${position + length}.`);
    done += bytesRead;
  }
  return buffer;
}

interface Entry {
  readonly type: number;
  readonly count: number;
  /** Where the values are: in the entry itself, or where it points. */
  readonly valueOffset: number;
  readonly inline?: Buffer;
}

/** What a TiffReader reads: a file, through its handle, or bytes in memory, as a TIFF block of a CR3 file. */
interface TiffBytes {
  readonly size: number;
  /** The `length` bytes at `position`, which are within `size`. */
  read(position: number, length: number): Promise<Buffer>;
}

class TiffReader {
  /** How many more bytes of values may be read of the file's directories (maxValueBytesOfFile). */
  private valueBytesLeft = maxValueBytesOfFile;

  private constructor(private readonly source: TiffBytes, public readonly littleEndian: boolean, private readonly big: boolean) {}

  /** The reader of the TIFF file of `handle`; null for a file that is not a TIFF file. */
  public static async open(handle: FileHandle): Promise<TiffReader | null> {
    const { size } = await handle.stat();
    return TiffReader.of({ size, read: (position, length) => readAt(handle, position, length) });
  }

  /** The reader of the TIFF structure in `bytes`, as a TIFF block of a CR3 file; null for bytes that are not one. */
  public static ofBytes(bytes: Uint8Array): Promise<TiffReader | null> {
    const buffer = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    return TiffReader.of({ size: buffer.length, read: async (position, length) => buffer.subarray(position, position + length) });
  }

  private static async of(bytes: TiffBytes): Promise<TiffReader | null> {
    if (bytes.size < 8)
      return null;
    const head = await bytes.read(0, Math.min(16, bytes.size));
    const order = head.toString('latin1', 0, 2);
    if (order !== 'II' && order !== 'MM')
      return null;
    const littleEndian = order === 'II';
    const u16 = (at: number) => littleEndian ? head.readUInt16LE(at) : head.readUInt16BE(at);
    const magic = u16(2);
    // BigTIFF's header says that its offsets are of 8 bytes, then 0, before the first directory's offset.
    if (magic === 42 || (magic === 43 && head.length === 16 && u16(4) === 8 && u16(6) === 0))
      return new TiffReader(bytes, littleEndian, magic === 43);
    return null;
  }

  public async firstDirectory(): Promise<number> {
    const head = await this.read(0, this.big ? 16 : 8);
    return this.big ? this.u64(head, 8) : this.u32(head, 4);
  }

  public async read(position: number, length: number): Promise<Buffer> {
    if (!Number.isSafeInteger(position) || position < 0 || length < 0 || position + length > this.source.size)
      throw new TiffFormatError(`A part of ${length} bytes at ${position} is not in the file.`);
    return this.source.read(position, length);
  }

  public u16(buffer: Buffer, at: number): number { return this.littleEndian ? buffer.readUInt16LE(at) : buffer.readUInt16BE(at); }
  public u32(buffer: Buffer, at: number): number { return this.littleEndian ? buffer.readUInt32LE(at) : buffer.readUInt32BE(at); }
  public i32(buffer: Buffer, at: number): number { return this.littleEndian ? buffer.readInt32LE(at) : buffer.readInt32BE(at); }
  public u64(buffer: Buffer, at: number): number {
    const value = this.littleEndian ? buffer.readBigUInt64LE(at) : buffer.readBigUInt64BE(at);
    if (value > BigInt(Number.MAX_SAFE_INTEGER))
      throw new TiffFormatError('An offset is past what the file can hold.');
    return Number(value);
  }

  /**
   * The entries of `tags`, those that the thumbnail needs by default, of the directory at `offset`, and where the next
   * one is. Throws for an entry whose count or offset is past what a number holds, as of a broken BigTIFF file, but
   * leaves out one of the ICC profile, which only gives the thumbnail its colors, as the profile was before it was read.
   */
  public async directory(offset: number, tags = neededTags): Promise<{ entries: Map<number, Entry>, next: number }> {
    const countBytes = this.big ? 8 : 2, entryBytes = this.big ? 20 : 12;
    const count = this.big ? this.u64(await this.read(offset, 8), 0) : this.u16(await this.read(offset, 2), 0);
    if (count > maxEntriesPerDirectory)
      throw new TiffFormatError(`A directory says that it has ${count} entries.`);
    const body = await this.read(offset + countBytes, count * entryBytes + (this.big ? 8 : 4));
    const entries = new Map<number, Entry>();
    for (let index = 0; index < count; index++) {
      const at = index * entryBytes;
      const tag = this.u16(body, at), type = this.u16(body, at + 2);
      if (!tags.has(tag) || !typeSizes[type])
        continue;
      try {
        entries.set(tag, this.entryAt(body, at, type));
      } catch (error) {
        if (!(tag === tiffTag.iccProfile && error instanceof TiffFormatError))
          throw error;
      }
    }
    const nextAt = count * entryBytes;
    return { entries, next: this.big ? this.u64(body, nextAt) : this.u32(body, nextAt) };
  }

  /** The entry of `type` at `at` of a directory's `body`; throws where its count or offset is past what a number holds. */
  private entryAt(body: Buffer, at: number, type: number): Entry {
    const inlineBytes = this.big ? 8 : 4;
    const count = this.big ? this.u64(body, at + 4) : this.u32(body, at + 4);
    const field = at + (this.big ? 12 : 8);
    return count * typeSizes[type] <= inlineBytes ? { type, count, valueOffset: -1, inline: body.subarray(field, field + inlineBytes) }
      : { type, count, valueOffset: this.big ? this.u64(body, field) : this.u32(body, field) };
  }

  /** Takes `bytes` of values from what may be read of the file's directories, or throws. */
  private takeValueBytes(bytes: number): void {
    if (bytes > maxValueBytes || bytes > this.valueBytesLeft)
      throw new TiffFormatError(`The directories say that they have more values than a TIFF file of a photo has (${bytes} bytes).`);
    this.valueBytesLeft -= bytes;
  }

  /** The values of an entry, the first `limit` of them where it has more, as numbers: integers, or bytes. */
  public async numbers(entry: Entry | undefined, limit = Infinity): Promise<number[] | undefined> {
    if (!entry)
      return undefined;
    const size = typeSizes[entry.type];
    const count = Math.min(entry.count, limit);
    if (!entry.inline)
      this.takeValueBytes(count * size);
    const bytes = entry.inline ?? await this.read(entry.valueOffset, count * size);
    const values: number[] = new Array(count);
    for (let index = 0; index < count; index++) {
      const at = index * size;
      switch (entry.type) {
        case 3: values[index] = this.u16(bytes, at); break;
        case 4: case 13: values[index] = this.u32(bytes, at); break;
        case 16: case 18: values[index] = this.u64(bytes, at); break;
        case 1: case 6: case 7: values[index] = bytes[at]; break;
        default: return undefined; // A type that none of the tags read here has.
      }
    }
    return values;
  }

  /**
   * The values of an entry of RATIONAL or SRATIONAL, the first `limit` of them where it has more, each its numerator
   * divided by its denominator, as exifr gave them: NaN for 0/0.
   */
  public async rationals(entry: Entry | undefined, limit = Infinity): Promise<number[] | undefined> {
    if (!entry || (entry.type !== 5 && entry.type !== 10))
      return undefined;
    const count = Math.min(entry.count, limit);
    if (!entry.inline)
      this.takeValueBytes(count * 8);
    const bytes = entry.inline ?? await this.read(entry.valueOffset, count * 8);
    const part = entry.type === 10 ? (at: number) => this.i32(bytes, at) : (at: number) => this.u32(bytes, at);
    return Array.from({ length: count }, (_, index) => part(index * 8) / part(index * 8 + 4));
  }

  /**
   * The text of an entry of ASCII, as exifr gives one: its bytes as UTF-8, without the NULs that end it and the spaces
   * around it. Undefined for an empty one, and for one of more than maxTextBytes or not in the file, as of a broken
   * entry, so that another text of the file is still read.
   */
  public async text(entry: Entry | undefined): Promise<string | undefined> {
    if (!entry || entry.type !== 2 || entry.count > maxTextBytes)
      return undefined;
    if (!entry.inline && entry.valueOffset + entry.count > this.source.size)
      return undefined;
    const bytes = entry.inline?.subarray(0, entry.count) ?? await this.read(entry.valueOffset, entry.count);
    return utf8.decode(bytes).replace(/\0+$/, '').trim() || undefined;
  }

  /** The values of an entry of DOUBLE or FLOAT, the first `limit` of them where it has more, as GeoTIFF's tags have them. */
  public async reals(entry: Entry | undefined, limit = Infinity): Promise<number[] | undefined> {
    if (!entry || (entry.type !== 11 && entry.type !== 12))
      return undefined;
    const size = typeSizes[entry.type];
    const count = Math.min(entry.count, limit);
    if (!entry.inline)
      this.takeValueBytes(count * size);
    const bytes = entry.inline ?? await this.read(entry.valueOffset, count * size);
    return Array.from({ length: count }, (_, index) => size === 8
      ? (this.littleEndian ? bytes.readDoubleLE(index * 8) : bytes.readDoubleBE(index * 8))
      : (this.littleEndian ? bytes.readFloatLE(index * 4) : bytes.readFloatBE(index * 4)));
  }

  /**
   * The first `limit` bytes of an entry of ASCII as they are, a character for each, as GeoAsciiParams holds texts that
   * the GeoKeys find by their bytes.
   */
  public async latin1(entry: Entry | undefined, limit: number): Promise<string | undefined> {
    if (!entry || entry.type !== 2)
      return undefined;
    const count = Math.min(entry.count, limit);
    if (!entry.inline)
      this.takeValueBytes(count);
    return (entry.inline?.subarray(0, count) ?? await this.read(entry.valueOffset, count)).toString('latin1');
  }

  /**
   * Where the ICC profile of an entry of UNDEFINED or BYTE is, of at most maxIccProfileBytes, which a JPEG holds;
   * undefined for another, or one not in the file. Its bytes are not read here, but by the utility process that decodes
   * the image, as the main process reads the directories of every TIFF file of a folder.
   */
  public iccProfileAt(entry: Entry | undefined): TiffIccProfile | undefined {
    if (!entry || entry.inline || (entry.type !== 1 && entry.type !== 7) || entry.count > maxIccProfileBytes)
      return undefined;
    return entry.valueOffset + entry.count <= this.source.size ? { offset: entry.valueOffset, length: entry.count } : undefined;
  }

  /** The bytes of an entry of BYTE or UNDEFINED, such as JPEGTables. */
  public async bytes(entry: Entry | undefined): Promise<Uint8Array | undefined> {
    if (!entry || (entry.type !== 1 && entry.type !== 7))
      return undefined;
    if (entry.inline)
      return Uint8Array.from(entry.inline.subarray(0, entry.count));
    this.takeValueBytes(entry.count);
    return Uint8Array.from(await this.read(entry.valueOffset, entry.count));
  }

  /**
   * A JPEG of `length` bytes at `offset` that the page decodes, of at most maxJpegPixels and maxJpegBytes, with the
   * size of its frame; undefined for another.
   */
  public async jpegAt(offset: number, length: number, role: TiffJpeg['role'], ofImage: TiffImage | undefined): Promise<TiffJpeg | undefined> {
    if (length < 4 || length > maxJpegBytes || offset + length > this.source.size)
      return undefined;
    const frame = await jpegFrameSize(async (at, count) => at + count <= length ? this.read(offset + at, count) : undefined,
      isBrowserDecodableFrame).catch(() => null);
    return frame && frame.width * frame.height <= maxJpegPixels ? { offset, length, ...frame, role, ofImage } : undefined;
  }

  /**
   * The JPEG of Photoshop's thumbnail, its image resource 1036, in the resources that `entry` holds (tag 34377).
   * TL;DR: Each resource is '8BIM', its number, its name as a Pascal string of an even length, its size, and its data,
   * of an even length; the thumbnail's data are a header of 28 bytes, then a JPEG.
   * Details: Resource 1033, of Photoshop 4.0, holds its colors in the order BGR, and is left out.
   */
  public async photoshopThumbnail(entry: Entry | undefined, ofImage: TiffImage | undefined): Promise<TiffJpeg | undefined> {
    if (!entry || entry.inline || (entry.type !== 1 && entry.type !== 7))
      return undefined;
    const end = entry.valueOffset + entry.count;
    let at = entry.valueOffset;
    for (let resource = 0; resource < maxPhotoshopResources && at + 12 <= end; resource++) {
      const head = await this.read(at, Math.min(256 + 12, end - at));
      if (head.toString('latin1', 0, 4) !== '8BIM')
        return undefined;
      const id = head.readUInt16BE(4);
      const nameBytes = (head[6] + 2) & ~1; // The length byte and the name, padded to an even length.
      const sizeAt = 6 + nameBytes;
      if (sizeAt + 4 > head.length)
        return undefined;
      const size = head.readUInt32BE(sizeAt);
      const dataAt = at + sizeAt + 4;
      if (dataAt + size > end)
        return undefined;
      if (id === 1036 && size > 28) {
        const header = await this.read(dataAt, 28);
        // Format 1 is JFIF; its size, after the header.
        return header.readUInt32BE(0) === 1
          ? this.jpegAt(dataAt + 28, Math.min(header.readUInt32BE(20), size - 28), 'thumbnail', ofImage) : undefined;
      }
      at = dataAt + size + (size & 1);
    }
    return undefined;
  }
}

/**
 * The JPEG that a directory points to with JPEGInterchangeFormat: a thumbnail, as EXIF puts one in a TIFF file's IFD1,
 * whose directory says compression 6 too but describes no strips; or the pixels of `image`, of old-style JPEG
 * (compression 6), which the directory describes the strips of as well.
 */
async function directoryJpeg(reader: TiffReader, entries: Map<number, Entry>, image: TiffImage | undefined): Promise<TiffJpeg | undefined> {
  const [offset] = await reader.numbers(entries.get(tiffTag.jpegInterchangeFormat), 1) ?? [];
  const [length] = await reader.numbers(entries.get(tiffTag.jpegInterchangeFormatLength), 1) ?? [];
  return offset && length ? reader.jpegAt(offset, length, image?.compression === 6 ? 'image' : 'thumbnail', image) : undefined;
}

async function imageOf(reader: TiffReader, entries: Map<number, Entry>, kind: TiffImage['kind']): Promise<TiffImage | undefined> {
  const first = async (tag: number, fallback: number) => (await reader.numbers(entries.get(tag), 1))?.[0] ?? fallback;
  const width = await first(tiffTag.imageWidth, 0), height = await first(tiffTag.imageLength, 0);
  if (width <= 0 || height <= 0)
    return undefined;
  const samplesPerPixel = Math.max(1, await first(tiffTag.samplesPerPixel, 1));
  const planar = await first(tiffTag.planarConfiguration, 1);
  const tiled = entries.has(tiffTag.tileWidth) && entries.has(tiffTag.tileOffsets);
  const blockWidth = tiled ? await first(tiffTag.tileWidth, 0) : width;
  const blockHeight = tiled ? await first(tiffTag.tileLength, 0) : Math.min(await first(tiffTag.rowsPerStrip, height), height);
  if (blockWidth <= 0 || blockHeight <= 0)
    return undefined;
  // As many offsets and sizes as the strips or tiles of the image's size, which a broken count does not change.
  const blocks = (tiled ? Math.ceil(width / blockWidth) : 1) * Math.ceil(height / blockHeight) * (planar === 2 ? samplesPerPixel : 1);
  const offsets = await reader.numbers(entries.get(tiled ? tiffTag.tileOffsets : tiffTag.stripOffsets), blocks);
  const byteCounts = await reader.numbers(entries.get(tiled ? tiffTag.tileByteCounts : tiffTag.stripByteCounts), blocks);
  if (offsets?.length !== blocks || byteCounts?.length !== blocks)
    return undefined;
  const compression = await first(tiffTag.compression, 1);
  const bitsPerSample = await first(tiffTag.bitsPerSample, 1);
  const photometric = await first(tiffTag.photometric, samplesPerPixel >= 3 ? 2 : 1);
  const paletteEntries = photometric === 3 && bitsPerSample <= 8 ? 2 ** bitsPerSample : 0;
  return {
    kind, width, height, samplesPerPixel, tiled, blockWidth, blockHeight, offsets, byteCounts, compression, bitsPerSample,
    photometric, planar,
    sampleFormat: await first(tiffTag.sampleFormat, 1),
    predictor: await first(tiffTag.predictor, 1),
    fillOrder: await first(tiffTag.fillOrder, 1),
    subfileType: await first(tiffTag.newSubfileType, 0),
    jpegTables: compression === 7 ? await reader.bytes(entries.get(tiffTag.jpegTables)) : undefined,
    colorMap: paletteEntries ? await reader.numbers(entries.get(tiffTag.colorMap), 3 * paletteEntries) : undefined,
  };
}

/**
 * What the TIFF file of `handle` holds for its thumbnail: its pages and the images of their SubIFDs, in their order,
 * and its JPEGs that the page decodes; null for a file that is not a TIFF file, or whose directories cannot be read.
 */
export async function readTiffStructure(handle: FileHandle): Promise<TiffStructure | null> {
  const reader = await TiffReader.open(handle);
  if (!reader)
    return null;
  try {
    const images: TiffImage[] = [];
    const jpegs: TiffJpeg[] = [];
    const seen = new Set<number>();
    let orientation = 1;
    let iccProfile: TiffIccProfile | undefined;
    const visit = async (offset: number, kind: TiffImage['kind']) => {
      seen.add(offset);
      const { entries, next } = await reader.directory(offset);
      const image = await imageOf(reader, entries, kind);
      if (image)
        images.push(image);
      // One of another page's SubIFDs is of that page, as its images are, even where its directory describes none.
      const jpeg = kind === 'subOfPage' ? undefined : await directoryJpeg(reader, entries, image);
      if (jpeg)
        jpegs.push(jpeg);
      if (kind === 'first') {
        orientation = (await reader.numbers(entries.get(tiffTag.orientation), 1))?.[0] ?? 1;
        iccProfile = reader.iccProfileAt(entries.get(tiffTag.iccProfile));
        const thumbnail = await reader.photoshopThumbnail(entries.get(tiffTag.photoshop), image);
        if (thumbnail)
          jpegs.push(thumbnail);
      }
      return { next, subIfds: await reader.numbers(entries.get(tiffTag.subIfds), maxDirectories) ?? [] };
    };
    for (let offset = await reader.firstDirectory(); offset && !seen.has(offset) && seen.size < maxDirectories;) {
      const isFirst = seen.size === 0;
      const { next, subIfds } = await visit(offset, isFirst ? 'first' : 'page');
      for (const sub of subIfds)
        if (sub && !seen.has(sub) && seen.size < maxDirectories)
          await visit(sub, isFirst ? 'sub' : 'subOfPage');
      offset = next;
    }
    return { littleEndian: reader.littleEndian, images, jpegs, orientation: orientation >= 1 && orientation <= 8 ? orientation : 1, iccProfile };
  } catch (error) {
    if (error instanceof TiffFormatError || error instanceof RangeError)
      return null;
    throw error;
  }
}

/**
 * The most bytes of a strip or a tile that tiff-decoding.ts decompresses whole, which a broken file could claim more
 * of. A strip without compression is read a part at a time instead, as a file may hold its whole image in one, of any
 * size: only a row of it has to fit.
 */
export const maxBlockBytes = 256 * 1024 * 1024;

/** The geometry of an image's strips or tiles, decompressed. */
export interface TiffBlocks {
  readonly across: number;
  readonly down: number;
  readonly planes: number;
  /** The samples of a pixel in a block: 1 in a plane of its own, 3 for JPEG, which comes out as RGB. */
  readonly samples: number;
  readonly bits: number;
  readonly rowBytes: number;
  readonly bytes: number;
}

/** Whether the image's strips have no compression, which tiff-decoding.ts reads a part at a time. */
export const isInUncompressedStrips = (image: TiffImage) => image.compression === 1 && !image.tiled;

/**
 * The geometry of the image's strips or tiles, decompressed; null where the decoding would hold more than
 * maxBlockBytes of one at a time, or where the directory gives fewer of them than the image's size needs.
 */
export function blocksOf(image: TiffImage): TiffBlocks | null {
  const { width, height, blockWidth, blockHeight, planar, compression, samplesPerPixel, bitsPerSample } = image;
  const samples = planar === 2 ? 1 : compression === 7 ? 3 : samplesPerPixel;
  const bits = compression === 7 ? 8 : bitsPerSample;
  const rowBytes = Math.ceil(blockWidth * samples * bits / 8);
  const blocks = {
    across: image.tiled ? Math.ceil(width / blockWidth) : 1, down: Math.ceil(height / blockHeight),
    planes: planar === 2 ? samplesPerPixel : 1, samples, bits, rowBytes, bytes: rowBytes * blockHeight,
  };
  const largestRead = isInUncompressedStrips(image) ? rowBytes : blocks.bytes;
  return largestRead <= maxBlockBytes && blocks.across * blocks.down * blocks.planes <= image.offsets.length ? blocks : null;
}

/**
 * Whether tiff-decoding.ts decodes the image: what the TIFF files of photos, scanners, drones and GIS hold, in strips
 * or tiles that it can hold (blocksOf). Not floating point, as of a GIS's heights, nor the codings of fax, of
 * old-style JPEG, of LogLuv or of CIELab, which no photo with a location was seen to have.
 */
export function isDecodable(image: TiffImage): boolean {
  const { compression, photometric, bitsPerSample: bits, samplesPerPixel: samples, planar, predictor, sampleFormat } = image;
  if (![1, 5, 7, 8, 32773, 32946].includes(compression) || ![1, 2].includes(predictor) || sampleFormat === 3
    || ![1, 2].includes(image.fillOrder) || !blocksOf(image))
    return false;
  // Signed samples are those of a grey band, as some cameras of heat write.
  if (sampleFormat === 2 && photometric > 1)
    return false;
  if (compression === 7)
    return bits === 8 && planar === 1 && (photometric === 6 || photometric === 2 || photometric === 1);
  if (predictor === 2 && bits !== 8 && bits !== 16)
    return false;
  switch (photometric) {
    case 0: case 1: return [1, 2, 4, 8, 12, 16].includes(bits) && (samples === 1 || planar === 1);
    case 2: return (bits === 8 || bits === 16) && samples >= 3;
    case 3: return [1, 2, 4, 8].includes(bits) && samples === 1 && image.colorMap?.length === 3 * 2 ** bits;
    case 5: return (bits === 8 || bits === 16) && samples >= 4 && planar === 1;
    default: return false;
  }
}

/** What a thumbnail is made from: a JPEG in the file, which the page decodes, or an image that the app decodes. */
export type TiffThumbnailSource =
  | { readonly kind: 'jpeg', readonly jpeg: TiffJpeg }
  | { readonly kind: 'image', readonly image: TiffImage };

const longerSideOf = (source: { width: number, height: number }) => Math.max(source.width, source.height);

/** The image of the first page, the photo; undefined where its directory describes none that can be read. */
const firstPageOf = (structure: TiffStructure) => structure.images.find(image => image.kind === 'first');

/**
 * What the thumbnail of `longerSide` pixels on its longer side is made from: the smallest of the images that the app
 * decodes and the JPEGs that the page decodes that is as large as the thumbnail, or the largest of them where none is;
 * null where nothing in the file can be.
 * TL;DR: The same at High quality and at Fast, so that the thumbnail that the cache keeps of a photo at a size is the
 * one that either would make: the cache knows a thumbnail by its photo and its size only. Fast shows the JPEG that a
 * TIFF file holds as its thumbnail as it is, as a JPEG photo's EXIF thumbnail (exifThumbnailOf), which the cache does
 * not keep.
 * Details:
 * - The images are the first page and its reduced copies of its shape and no larger: those that the first page's
 *   SubIFDs point to, and the pages that NewSubfileType says are reduced copies, a GeoTIFF's overviews; not a mask,
 *   nor another page, nor an image of another page's SubIFDs; none where the first directory describes no image that
 *   can be read. Not one larger than maxDecodedPixels, nor one that the decoding does not take (isDecodable), as of a
 *   strip too large, so that a reduced copy, of any size, is taken rather than none.
 * - The JPEGs are those of the first page and of its reduced copies, and one of a directory that describes no image,
 *   as EXIF's IFD1: not one of another page's image, nor of another page's SubIFDs. A JPEG is preferred to an image of
 *   its size, as the page decodes it with Chromium's decoder.
 * - Not the JPEG that a place shows as the file's EXIF thumbnail: the page has the app make a thumbnail only where
 *   that one is smaller than the size, or cannot be shown, as it lies on its side or does not decode (needsMadeThumbnail
 *   in src/app/jpeg-png-thumbnail/jpeg-png-thumbnail.service.ts).
 */
export function sourceForThumbnail(structure: TiffStructure, longerSide: number): TiffThumbnailSource | null {
  const first = firstPageOf(structure);
  const isCopyOfFirst = (image: TiffImage) => image !== first && first && !(image.subfileType & 4)
    && (image.kind === 'sub' || (image.kind === 'page' && (image.subfileType & 1)))
    && image.width <= first.width && image.height <= first.height
    && Math.abs(image.width / image.height - first.width / first.height) <= 0.02 * (first.width / first.height);
  const ofPhoto = new Set(first ? [first, ...structure.images.filter(isCopyOfFirst)] : []);
  const images = [...ofPhoto].filter(image => isDecodable(image) && image.width * image.height <= maxDecodedPixels);
  const exifThumbnail = exifThumbnailOf(structure);
  const jpegs = structure.jpegs.filter(jpeg => jpeg !== exifThumbnail && (!jpeg.ofImage || ofPhoto.has(jpeg.ofImage)));
  const candidates: (TiffThumbnailSource & { size: number })[] = [
    ...jpegs.map(jpeg => ({ kind: 'jpeg' as const, jpeg, size: longerSideOf(jpeg) })),
    ...images.map(image => ({ kind: 'image' as const, image, size: longerSideOf(image) })),
  ];
  // By size, a JPEG before an image of its size; the smallest as large as the thumbnail, or else the first of the largest.
  const bySize = candidates.sort((a, b) => a.size - b.size || (a.kind === 'jpeg' ? -1 : 1) - (b.kind === 'jpeg' ? -1 : 1));
  const largest = bySize.length ? bySize[bySize.length - 1].size : 0;
  const chosen = bySize.find(candidate => candidate.size >= longerSide) ?? bySize.find(candidate => candidate.size === largest);
  if (!chosen)
    return null;
  return chosen.kind === 'jpeg' ? { kind: 'jpeg', jpeg: chosen.jpeg } : { kind: 'image', image: chosen.image };
}

/**
 * The JPEG that the file holds as its thumbnail, which a place shows as a JPEG photo's EXIF thumbnail: the largest
 * of Photoshop's and those of its directories up to maxExifThumbnailLongerSide, of the first page or of a directory
 * that describes no image, as EXIF's IFD1; not the pixels of an image of old-style JPEG.
 */
export function exifThumbnailOf(structure: TiffStructure): TiffJpeg | undefined {
  const first = firstPageOf(structure);
  return structure.jpegs.filter(jpeg => jpeg.role === 'thumbnail' && (!jpeg.ofImage || jpeg.ofImage === first)
    && longerSideOf(jpeg) <= maxExifThumbnailLongerSide).sort((a, b) => longerSideOf(b) - longerSideOf(a))[0];
}

/**
 * The JPEG that the TIFF file at `filePath` holds as its thumbnail (exifThumbnailOf), read through `opened` where it is
 * given, which is left open, which a place shows as a JPEG photo's EXIF thumbnail; undefined for a TIFF file without
 * one, and null for a file that is not a TIFF file, whatever its name says, or whose directories cannot be read, which
 * exifr may read as it did before.
 * TL;DR: Read here rather than by exifr, which looks only in the first 64 KB of the file for its thumbnail, and only
 * in the second page: it threw for the directories after the pixels, as libtiff and ImageIO write them, and gave the
 * file's first 64 KB as the thumbnail of a file with a second page of another kind.
 */
export async function tiffExifThumbnail(filePath: string, opened?: FileHandle): Promise<Buffer | undefined | null> {
  const handle = opened ?? await open(filePath, 'r');
  try {
    const structure = await readTiffStructure(handle);
    if (!structure)
      return null;
    const jpeg = exifThumbnailOf(structure);
    return jpeg ? await readAt(handle, jpeg.offset, jpeg.length) : undefined;
  } finally {
    if (!opened)
      await handle.close();
  }
}

/** Texts of a TIFF file's EXIF data, as exifr gives a text (TiffReader.text). */
export interface TiffExifTexts {
  /** Make, the camera's maker, of the first page's directory. */
  readonly make?: string;
  /** DateTimeOriginal, of the first page's EXIF directory, as EXIF writes it: "YYYY:MM:DD HH:MM:SS". */
  readonly dateTimeOriginal?: string;
}

/**
 * What `read` reads of the TIFF file at `filePath`; null for a file that is not a TIFF file, whatever its name says, or
 * whose directories cannot be read. Throws where the file cannot be opened or read.
 */
async function readTiffFile<T>(filePath: string, read: (reader: TiffReader) => Promise<T>): Promise<T | null> {
  const handle = await open(filePath, 'r');
  try {
    const reader = await TiffReader.open(handle);
    return reader ? await read(reader) : null;
  } catch (error) {
    if (error instanceof TiffFormatError || error instanceof RangeError)
      return null;
    throw error;
  } finally {
    await handle.close();
  }
}

/**
 * Make and DateTimeOriginal of the TIFF file at `filePath`, which readExif() takes where exifr left them out
 * (withTiffExifTexts in src-main/exif/read-exif.ts); null for a file that is not a TIFF file, whatever its name says,
 * or whose directories cannot be read. Only the first page's directory and its EXIF directory are read, and the two
 * texts. The photo data cache keeps what readExif() gives: bump readerVersion (src-main/exif/photo-data-cache.ts) when
 * this changes.
 */
export function tiffExifTexts(filePath: string): Promise<TiffExifTexts | null> {
  return readTiffFile(filePath, async reader => {
    const { entries } = await reader.directory(await reader.firstDirectory(), exifTags);
    const [exifDirectory] = await reader.numbers(entries.get(exifTag.exifIfd), 1) ?? [];
    const exifEntries = exifDirectory ? (await reader.directory(exifDirectory, exifTags)).entries : undefined;
    return { make: await reader.text(entries.get(exifTag.make)), dateTimeOriginal: await reader.text(exifEntries?.get(exifTag.dateTimeOriginal)) };
  });
}

/**
 * Where the GeoTIFF at `filePath` is: the centre of its first page's image in latitude and longitude, by its tags of
 * GeoTIFF (geoTiffLocation in geotiff-location.ts), which readExif() takes where the EXIF data have no location
 * (withGeoTiffLocation in src-main/exif/read-exif.ts). Undefined for a TIFF file without GeoKeys, or whose coordinate
 * system is not read there; null for a file that is not a TIFF file, whatever its name says, or whose directories
 * cannot be read. Only the first page's directory is read, and its values of GeoTIFF, a few kilobytes at most: of a
 * tiepoint, the first, and of the GeoKeys and their values, as many as maxGeoKeys, maxGeoDoubles and maxGeoAsciiBytes
 * say. The photo data cache keeps what readExif() gives: bump readerVersion (src-main/exif/photo-data-cache.ts) when
 * this changes.
 */
export function tiffGeoLocation(filePath: string): Promise<GeoLocation | undefined | null> {
  return readTiffFile(filePath, async reader => {
    const { entries } = await reader.directory(await reader.firstDirectory(), geoTiffTags);
    const keyDirectory = await reader.numbers(entries.get(geoTiffTag.geoKeyDirectory), 4 + 4 * maxGeoKeys);
    if (!keyDirectory)
      return undefined;
    const [width] = await reader.numbers(entries.get(geoTiffTag.imageWidth), 1) ?? [];
    const [height] = await reader.numbers(entries.get(geoTiffTag.imageLength), 1) ?? [];
    return geoTiffLocation({
      width: width ?? 0, height: height ?? 0, keyDirectory,
      pixelScale: await reader.reals(entries.get(geoTiffTag.modelPixelScale), 3),
      tiepoint: await reader.reals(entries.get(geoTiffTag.modelTiepoint), 6),
      transformation: await reader.reals(entries.get(geoTiffTag.modelTransformation), 16),
      doubleParams: await reader.reals(entries.get(geoTiffTag.geoDoubleParams), maxGeoDoubles),
      asciiParams: await reader.latin1(entries.get(geoTiffTag.geoAsciiParams), maxGeoAsciiBytes),
    });
  });
}

/**
 * The fields of a TIFF structure's EXIF data that readExif() gives (src-main/exif/read-exif.ts), as exifr gave them: of
 * its first directory, its EXIF directory and its GPS directory. The photo data cache keeps what readExif() gives: bump
 * readerVersion (src-main/exif/photo-data-cache.ts) when this changes.
 */
export interface TiffExif {
  /** Make, the camera's maker. */
  readonly make?: string;
  readonly orientation?: number;
  /** DateTimeOriginal, as EXIF writes it: "YYYY:MM:DD HH:MM:SS". */
  readonly dateTimeOriginal?: string;
  /** PixelXDimension and PixelYDimension, which exifr named ExifImageWidth and ExifImageHeight. */
  readonly pixelXDimension?: number;
  readonly pixelYDimension?: number;
  /** In degrees, negative in the south and in the west. */
  readonly latitude?: number;
  readonly longitude?: number;
}

/** The fields of the first directory, at `offset`, and where its EXIF and GPS directories are. */
async function firstDirectoryExif(reader: TiffReader, offset: number): Promise<TiffExif & { exifIfd?: number, gpsIfd?: number }> {
  const { entries } = await reader.directory(offset, exifTags);
  const number = async (tag: number) => (await reader.numbers(entries.get(tag), 1))?.[0];
  return {
    make: await reader.text(entries.get(exifTag.make)), orientation: await number(exifTag.orientation),
    exifIfd: await number(exifTag.exifIfd), gpsIfd: await number(exifTag.gpsIfd),
  };
}

/** The fields of the EXIF directory at `offset`. */
async function exifDirectoryExif(reader: TiffReader, offset: number): Promise<TiffExif> {
  const { entries } = await reader.directory(offset, exifTags);
  const number = async (tag: number) => (await reader.numbers(entries.get(tag), 1))?.[0];
  return {
    dateTimeOriginal: await reader.text(entries.get(exifTag.dateTimeOriginal)),
    pixelXDimension: await number(exifTag.pixelXDimension), pixelYDimension: await number(exifTag.pixelYDimension),
  };
}

/**
 * The degrees of a latitude or a longitude of GPS data, as exifr gave them (ConvertDMSToDD in its
 * src/segment-parsers/tiff-exif.mjs): its degrees, minutes and seconds, the first three values of its entry, negative
 * where `reference` is S or W. Undefined for fewer values, of which exifr made NaN or threw. Of more values, as of a
 * broken entry, exifr took the fourth for the reference.
 */
function degreesOf(values: number[] | undefined, reference: string | undefined): number | undefined {
  if (!values || values.length < 3)
    return undefined;
  const [degrees, minutes, seconds] = values;
  const value = degrees + (minutes / 60) + (seconds / (60 * 60));
  return reference === 'S' || reference === 'W' ? value * -1 : value;
}

/** The location of the GPS directory at `offset`, where it has both its latitude and its longitude, as exifr gave one. */
async function gpsDirectoryExif(reader: TiffReader, offset: number): Promise<TiffExif> {
  const { entries } = await reader.directory(offset, gpsTags);
  const latitude = degreesOf(await reader.rationals(entries.get(gpsTag.latitude), 3), await reader.text(entries.get(gpsTag.latitudeRef)));
  const longitude = degreesOf(await reader.rationals(entries.get(gpsTag.longitude), 3), await reader.text(entries.get(gpsTag.longitudeRef)));
  return latitude !== undefined && longitude !== undefined ? { latitude, longitude } : {};
}

/**
 * What `read` gives of a directory of EXIF data; nothing for one that cannot be read, so that the fields of the others
 * are still given, as exifr gave them.
 */
async function partOf(read: () => Promise<TiffExif>): Promise<TiffExif> {
  try {
    return await read();
  } catch (error) {
    if (error instanceof TiffFormatError || error instanceof RangeError)
      return {};
    throw error;
  }
}

/** `fields` without those that are undefined, as the photo data cache keeps them. */
const definedOf = (fields: TiffExif): TiffExif => Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined));

/**
 * The EXIF fields of the TIFF file at `filePath`, of its first page (TiffExif); null for a file that is not a TIFF
 * file, whatever its name says, or whose first directory cannot be read. Its EXIF and GPS directories are read where
 * the first directory says that they are; one of them that cannot be read gives nothing.
 * TL;DR: Read by the app rather than by exifr, which read a TIFF file's first 64 KB and each of its directories from
 * its start, and gave nothing where the values or the directories were elsewhere: no date or make of MicaSense's
 * bands, whose values come right before their directories; nothing of a BigTIFF file; and nothing of a file whose
 * directories come after its first 64 KB, with a GPS directory but no EXIF directory
 * (docs/tasks/20261201_exif-library/STATUS.md).
 */
export async function tiffExif(filePath: string): Promise<TiffExif | null> {
  const handle = await open(filePath, 'r');
  try {
    const reader = await TiffReader.open(handle);
    if (!reader)
      return null;
    const { exifIfd, gpsIfd, ...first } = await firstDirectoryExif(reader, await reader.firstDirectory());
    return definedOf({
      ...first,
      ...exifIfd ? await partOf(() => exifDirectoryExif(reader, exifIfd)) : {},
      ...gpsIfd ? await partOf(() => gpsDirectoryExif(reader, gpsIfd)) : {},
    });
  } catch (error) {
    if (error instanceof TiffFormatError || error instanceof RangeError)
      return null;
    throw error;
  } finally {
    await handle.close();
  }
}

/** The TIFF blocks of a CR3 file's metadata (src-main/cr3/cr3-metadata.ts), as Canon writes them, each a TIFF structure of its own. */
export interface TiffExifBlocks {
  /** Whose first directory is the photo's first directory (CMT1). */
  readonly ifd0?: Uint8Array;
  /** Whose first directory is the EXIF directory (CMT2). */
  readonly exif?: Uint8Array;
  /** Whose first directory is the GPS directory (CMT4). */
  readonly gps?: Uint8Array;
}

/**
 * The EXIF fields of `blocks` (TiffExif): those of a CR3 file's metadata. A block that is missing, or that cannot be
 * read, gives nothing, as a damaged directory can leave the others, the location among them, readable. Its pointers
 * to the EXIF and GPS directories are not followed, as those are blocks of their own.
 */
export async function tiffExifOfBlocks(blocks: TiffExifBlocks): Promise<TiffExif> {
  const read = (bytes: Uint8Array | undefined, readDirectory: (reader: TiffReader, offset: number) => Promise<TiffExif>) =>
    partOf(async () => {
      const reader = bytes && await TiffReader.ofBytes(bytes);
      return reader ? readDirectory(reader, await reader.firstDirectory()) : {};
    });
  const [first, exif, gps] = await Promise.all([read(blocks.ifd0, firstDirectoryExif), read(blocks.exif, exifDirectoryExif),
    read(blocks.gps, gpsDirectoryExif)]);
  const { make, orientation } = first;
  return definedOf({ make, orientation, ...exif, ...gps });
}
