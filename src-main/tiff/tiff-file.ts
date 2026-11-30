import { open, type FileHandle } from 'fs/promises';
import type { ThumbnailQuality } from '../../src-shared/user-settings/thumbnail-quality.js';
import { isBrowserDecodableFrame, jpegFrameSize } from '../../src-shared/jpeg/jpeg-segments.js';

// TL;DR: Reads what the thumbnail of a TIFF file is made from: the images that its directories describe, its pages and
// the images of their SubIFDs, at their sizes, and the JPEGs in it that the page decodes, with as little of the file
// as they need. tiff-decoding.ts decodes such an image in a utility process.
// Details:
// - A TIFF file's directories may be anywhere in it, after the pixels as libtiff and ImageIO write them, so each is read
//   where the one before it, or the header, says. Only the tags that a thumbnail needs are read of each.
// - Which image a thumbnail is made from: the smallest that is as large as the thumbnail, so that a GeoTIFF of 305
//   megapixels with its reduced copies (overviews) takes 0.1 s rather than 5 (sourceForThumbnail). Most TIFF files with a
//   location have none: exports of photos (Photos, Lightroom) and the bands of drones' cameras
//   (docs/tasks/20261201_tiff-thumbnails/STATUS.md).
// - The limits below keep a broken file from making the main process allocate what the file's sizes claim, and from
//   reading its directories in a loop.

const maxDirectories = 64;
const maxEntriesPerDirectory = 4096;
/** The most bytes of one tag's values that are read, as a broken count could claim gigabytes. */
const maxValueBytes = 32 * 1024 * 1024;
const maxPhotoshopResources = 1024;
/** The JPEGs in a TIFF file that the page may decode, up to this many pixels: as large as a camera's photo. */
const maxJpegPixels = 100_000_000;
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
  stripOffsets: 273, orientation: 274, samplesPerPixel: 277, rowsPerStrip: 278, stripByteCounts: 279,
  planarConfiguration: 284, predictor: 317, colorMap: 320, tileWidth: 322, tileLength: 323, tileOffsets: 324,
  tileByteCounts: 325, subIfds: 330, sampleFormat: 339, jpegTables: 347, jpegInterchangeFormat: 513,
  jpegInterchangeFormatLength: 514, photoshop: 34377,
} as const;
const neededTags: ReadonlySet<number> = new Set(Object.values(tiffTag));

/** The size in bytes of one value of each type of TIFF and BigTIFF. */
const typeSizes: Readonly<Record<number, number>> = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 6: 1, 7: 1, 8: 2, 9: 4, 10: 8, 11: 4, 12: 8, 13: 4, 16: 8, 17: 8, 18: 8 };

/**
 * An image of a TIFF file, as its directory describes it, which a message to the utility process copies as it is.
 * `blockWidth` × `blockHeight` is the size of a tile, or of a strip, which is as wide as the image.
 */
export interface TiffImage {
  /** The first page, another page, or an image of a page's SubIFDs. */
  readonly kind: 'first' | 'page' | 'sub';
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
}

/** What a TIFF file holds for its thumbnail. */
export interface TiffStructure {
  readonly littleEndian: boolean;
  readonly images: readonly TiffImage[];
  readonly jpegs: readonly TiffJpeg[];
  /** EXIF's Orientation of the first page, from 1 to 8, at which its images are shown. */
  readonly orientation: number;
}

class TiffFormatError extends Error {}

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

class TiffReader {
  private constructor(private readonly handle: FileHandle, private readonly fileSize: number,
                      public readonly littleEndian: boolean, private readonly big: boolean) {}

  public static async open(handle: FileHandle): Promise<TiffReader | null> {
    const { size } = await handle.stat();
    if (size < 8)
      return null;
    const head = await readAt(handle, 0, Math.min(16, size));
    const order = head.toString('latin1', 0, 2);
    if (order !== 'II' && order !== 'MM')
      return null;
    const littleEndian = order === 'II';
    const magic = littleEndian ? head.readUInt16LE(2) : head.readUInt16BE(2);
    if (magic !== 42 && magic !== 43)
      return null;
    return new TiffReader(handle, size, littleEndian, magic === 43);
  }

  public async firstDirectory(): Promise<number> {
    const head = await this.read(0, this.big ? 16 : 8);
    return this.big ? this.u64(head, 8) : this.u32(head, 4);
  }

  public async read(position: number, length: number): Promise<Buffer> {
    if (!Number.isSafeInteger(position) || position < 0 || length < 0 || position + length > this.fileSize)
      throw new TiffFormatError(`A part of ${length} bytes at ${position} is not in the file.`);
    return readAt(this.handle, position, length);
  }

  public u16(buffer: Buffer, at: number): number { return this.littleEndian ? buffer.readUInt16LE(at) : buffer.readUInt16BE(at); }
  public u32(buffer: Buffer, at: number): number { return this.littleEndian ? buffer.readUInt32LE(at) : buffer.readUInt32BE(at); }
  public u64(buffer: Buffer, at: number): number {
    const value = this.littleEndian ? buffer.readBigUInt64LE(at) : buffer.readBigUInt64BE(at);
    if (value > BigInt(Number.MAX_SAFE_INTEGER))
      throw new TiffFormatError('An offset is past what the file can hold.');
    return Number(value);
  }

  /** The entries of the tags that the thumbnail needs, of the directory at `offset`, and where the next one is. */
  public async directory(offset: number): Promise<{ entries: Map<number, Entry>, next: number }> {
    const countBytes = this.big ? 8 : 2, entryBytes = this.big ? 20 : 12, inlineBytes = this.big ? 8 : 4;
    const count = this.big ? this.u64(await this.read(offset, 8), 0) : this.u16(await this.read(offset, 2), 0);
    if (count > maxEntriesPerDirectory)
      throw new TiffFormatError(`A directory says that it has ${count} entries.`);
    const body = await this.read(offset + countBytes, count * entryBytes + (this.big ? 8 : 4));
    const entries = new Map<number, Entry>();
    for (let index = 0; index < count; index++) {
      const at = index * entryBytes;
      const tag = this.u16(body, at), type = this.u16(body, at + 2);
      if (!neededTags.has(tag) || !typeSizes[type])
        continue;
      const valueCount = this.big ? this.u64(body, at + 4) : this.u32(body, at + 4);
      const field = at + (this.big ? 12 : 8);
      const fits = valueCount * typeSizes[type] <= inlineBytes;
      entries.set(tag, fits ? { type, count: valueCount, valueOffset: -1, inline: body.subarray(field, field + inlineBytes) }
        : { type, count: valueCount, valueOffset: this.big ? this.u64(body, field) : this.u32(body, field) });
    }
    const nextAt = count * entryBytes;
    return { entries, next: this.big ? this.u64(body, nextAt) : this.u32(body, nextAt) };
  }

  /** The values of an entry, as numbers: integers, or the bytes of BYTE and UNDEFINED. */
  public async numbers(entry: Entry | undefined): Promise<number[] | undefined> {
    if (!entry)
      return undefined;
    const size = typeSizes[entry.type];
    if (entry.count * size > maxValueBytes)
      throw new TiffFormatError(`A tag says that it has ${entry.count} values.`);
    const bytes = entry.inline ?? await this.read(entry.valueOffset, entry.count * size);
    const values: number[] = new Array(entry.count);
    for (let index = 0; index < entry.count; index++) {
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

  /** The bytes of an entry of BYTE or UNDEFINED, such as JPEGTables. */
  public async bytes(entry: Entry | undefined): Promise<Uint8Array | undefined> {
    if (!entry || (entry.type !== 1 && entry.type !== 7) || entry.count > maxValueBytes)
      return undefined;
    return Uint8Array.from(entry.inline?.subarray(0, entry.count) ?? await this.read(entry.valueOffset, entry.count));
  }

  /** A JPEG of `length` bytes at `offset` that the page decodes, with the size of its frame; undefined for another. */
  public async jpegAt(offset: number, length: number, role: TiffJpeg['role']): Promise<TiffJpeg | undefined> {
    if (length < 4 || offset + length > this.fileSize)
      return undefined;
    const frame = await jpegFrameSize(async (at, count) => at + count <= length ? this.read(offset + at, count) : undefined,
      isBrowserDecodableFrame).catch(() => null);
    return frame && frame.width * frame.height <= maxJpegPixels ? { offset, length, ...frame, role } : undefined;
  }

  /**
   * The JPEG of Photoshop's thumbnail, its image resource 1036, in the resources that `entry` holds (tag 34377).
   * TL;DR: Each resource is '8BIM', its number, its name as a Pascal string of an even length, its size, and its data,
   * of an even length; the thumbnail's data are a header of 28 bytes, then a JPEG.
   * Details: Resource 1033, of Photoshop 4.0, holds its colors in the order BGR, and is left out.
   */
  public async photoshopThumbnail(entry: Entry | undefined): Promise<TiffJpeg | undefined> {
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
        return header.readUInt32BE(0) === 1 ? this.jpegAt(dataAt + 28, Math.min(header.readUInt32BE(20), size - 28), 'thumbnail') : undefined;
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
  const [offset] = await reader.numbers(entries.get(tiffTag.jpegInterchangeFormat)) ?? [];
  const [length] = await reader.numbers(entries.get(tiffTag.jpegInterchangeFormatLength)) ?? [];
  return offset && length ? reader.jpegAt(offset, length, image?.compression === 6 ? 'image' : 'thumbnail') : undefined;
}

async function imageOf(reader: TiffReader, entries: Map<number, Entry>, kind: TiffImage['kind']): Promise<TiffImage | undefined> {
  const first = async (tag: number, fallback: number) => (await reader.numbers(entries.get(tag)))?.[0] ?? fallback;
  const width = await first(tiffTag.imageWidth, 0), height = await first(tiffTag.imageLength, 0);
  if (width <= 0 || height <= 0)
    return undefined;
  const samplesPerPixel = await first(tiffTag.samplesPerPixel, 1);
  const tiled = entries.has(tiffTag.tileWidth) && entries.has(tiffTag.tileOffsets);
  const blockWidth = tiled ? await first(tiffTag.tileWidth, 0) : width;
  const blockHeight = tiled ? await first(tiffTag.tileLength, 0) : Math.min(await first(tiffTag.rowsPerStrip, height), height);
  const offsets = await reader.numbers(entries.get(tiled ? tiffTag.tileOffsets : tiffTag.stripOffsets));
  const byteCounts = await reader.numbers(entries.get(tiled ? tiffTag.tileByteCounts : tiffTag.stripByteCounts));
  if (blockWidth <= 0 || blockHeight <= 0 || !offsets || !byteCounts || offsets.length !== byteCounts.length)
    return undefined;
  const compression = await first(tiffTag.compression, 1);
  return {
    kind, width, height, samplesPerPixel, tiled, blockWidth, blockHeight, offsets, byteCounts, compression,
    bitsPerSample: await first(tiffTag.bitsPerSample, 1),
    sampleFormat: await first(tiffTag.sampleFormat, 1),
    photometric: await first(tiffTag.photometric, samplesPerPixel >= 3 ? 2 : 1),
    planar: await first(tiffTag.planarConfiguration, 1),
    predictor: await first(tiffTag.predictor, 1),
    subfileType: await first(tiffTag.newSubfileType, 0),
    jpegTables: compression === 7 ? await reader.bytes(entries.get(tiffTag.jpegTables)) : undefined,
    colorMap: await reader.numbers(entries.get(tiffTag.colorMap)),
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
    const visit = async (offset: number, kind: TiffImage['kind']) => {
      seen.add(offset);
      const { entries, next } = await reader.directory(offset);
      const image = await imageOf(reader, entries, kind);
      if (image)
        images.push(image);
      const jpeg = await directoryJpeg(reader, entries, image);
      if (jpeg)
        jpegs.push(jpeg);
      if (kind === 'first') {
        orientation = (await reader.numbers(entries.get(tiffTag.orientation)))?.[0] ?? 1;
        const thumbnail = await reader.photoshopThumbnail(entries.get(tiffTag.photoshop));
        if (thumbnail)
          jpegs.push(thumbnail);
      }
      return { next, subIfds: await reader.numbers(entries.get(tiffTag.subIfds)) ?? [] };
    };
    for (let offset = await reader.firstDirectory(); offset && !seen.has(offset) && seen.size < maxDirectories;) {
      const { next, subIfds } = await visit(offset, seen.size === 0 ? 'first' : 'page');
      for (const sub of subIfds)
        if (sub && !seen.has(sub) && seen.size < maxDirectories)
          await visit(sub, 'sub');
      offset = next;
    }
    return { littleEndian: reader.littleEndian, images, jpegs, orientation: orientation >= 1 && orientation <= 8 ? orientation : 1 };
  } catch (error) {
    if (error instanceof TiffFormatError || error instanceof RangeError)
      return null;
    throw error;
  }
}

/**
 * Whether tiff-decoding.ts decodes the image: what the TIFF files of photos, scanners, drones and GIS hold. Not
 * floating point, as of a GIS's heights, nor the codings of fax, of old-style JPEG, of LogLuv or of CIELab, which no
 * photo with a location was seen to have.
 */
export function isDecodable(image: TiffImage): boolean {
  const { compression, photometric, bitsPerSample: bits, samplesPerPixel: samples, planar, predictor, sampleFormat } = image;
  if (![1, 5, 7, 8, 32773, 32946].includes(compression) || ![1, 2].includes(predictor) || sampleFormat === 3)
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

/**
 * What the thumbnail of `longerSide` pixels on its longer side, at `quality`, is made from; null where nothing in the
 * file can be: an image too large to decode without a reduced copy (maxDecodedPixels), or none that is decodable.
 * TL;DR: At High quality, the smallest of the decodable images and the JPEGs that is as large as the thumbnail, or
 * the largest of them where none is. At Fast, the smallest of the reduced copies and the JPEGs that is, or the
 * largest of them, as Fast shows the thumbnail that a photo holds (src-shared/user-settings/thumbnail-quality.ts),
 * and the first page only where the file holds none.
 * Details:
 * - A reduced copy is an image of the first page's shape whose NewSubfileType says that it is one, a page of a
 *   GeoTIFF's overviews or an image of SubIFDs. A JPEG is preferred to an image of its size, as the page decodes it
 *   with Chromium's decoder.
 * - Not the JPEG that a place shows as the file's EXIF thumbnail (exifThumbnailOf): the page has the app make a
 *   thumbnail only where that one is smaller than the size, or cannot be shown, as it lies on its side or does not
 *   decode (needsMadeThumbnail in src/app/jpeg-png-thumbnail/jpeg-png-thumbnail.service.ts).
 */
export function sourceForThumbnail(structure: TiffStructure, longerSide: number, quality: ThumbnailQuality): TiffThumbnailSource | null {
  const [first] = structure.images;
  const shapeOfFirst = (image: TiffImage) => first && Math.abs(image.width / image.height - first.width / first.height)
    <= 0.02 * (first.width / first.height);
  const reduced = structure.images.filter(image => image !== first && (image.subfileType & 1) && !(image.subfileType & 4) && shapeOfFirst(image));
  const images = (first ? [first, ...reduced] : []).filter(isDecodable);
  const exifThumbnail = exifThumbnailOf(structure);
  const candidates: (TiffThumbnailSource & { size: number })[] = [
    ...structure.jpegs.filter(jpeg => jpeg !== exifThumbnail).map(jpeg => ({ kind: 'jpeg' as const, jpeg, size: longerSideOf(jpeg) })),
    ...images.map(image => ({ kind: 'image' as const, image, size: longerSideOf(image) })),
  ];
  const held = candidates.filter(candidate => candidate.kind === 'jpeg' || candidate.image !== first);
  const pool = quality === 'fast' && held.length > 0 ? held : candidates;
  // The smallest as large as the thumbnail, a JPEG before an image of its size; or else the largest.
  const bySize = [...pool].sort((a, b) => a.size - b.size || (a.kind === 'jpeg' ? -1 : 1) - (b.kind === 'jpeg' ? -1 : 1));
  const chosen = bySize.find(candidate => candidate.size >= longerSide) ?? bySize[bySize.length - 1];
  if (!chosen || (chosen.kind === 'image' && chosen.image.width * chosen.image.height > maxDecodedPixels))
    return null;
  return chosen.kind === 'jpeg' ? { kind: 'jpeg', jpeg: chosen.jpeg } : { kind: 'image', image: chosen.image };
}

/**
 * The JPEG that the file holds as its thumbnail, which a place shows as a JPEG photo's EXIF thumbnail: the largest
 * of Photoshop's and those of its directories up to maxExifThumbnailLongerSide, not the pixels of an image of
 * old-style JPEG.
 */
export function exifThumbnailOf(structure: TiffStructure): TiffJpeg | undefined {
  return structure.jpegs.filter(jpeg => jpeg.role === 'thumbnail' && longerSideOf(jpeg) <= maxExifThumbnailLongerSide)
    .sort((a, b) => longerSideOf(b) - longerSideOf(a))[0];
}

/**
 * The JPEG that the TIFF file at `filePath` holds as its thumbnail (exifThumbnailOf), which a place
 * shows as a JPEG photo's EXIF thumbnail; undefined for a TIFF file without one, and null for a file that is not a
 * TIFF file, whatever its name says, or whose directories cannot be read, which exifr may read as it did before.
 * TL;DR: Read here rather than by exifr, which looks only in the first 64 KB of the file for its thumbnail, and only
 * in the second page: it threw for the directories after the pixels, as libtiff and ImageIO write them, and gave the
 * file's first 64 KB as the thumbnail of a file with a second page of another kind.
 */
export async function tiffExifThumbnail(filePath: string): Promise<Buffer | undefined | null> {
  const handle = await open(filePath, 'r');
  try {
    const structure = await readTiffStructure(handle);
    if (!structure)
      return null;
    const jpeg = exifThumbnailOf(structure);
    return jpeg ? await readAt(handle, jpeg.offset, jpeg.length) : undefined;
  } finally {
    await handle.close();
  }
}
