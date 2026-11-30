import type { FileHandle } from 'node:fs/promises';

const boxHeaderBytes = 8;
const uuidBytes = 16;
const jpegBoxHeaderBytes = 16;
const maxBoxes = 128;
const maxMetadataBytes = 1024 * 1024;
const maxPreviewBytes = 16 * 1024 * 1024;

// The UUID in moov contains Canon's TIFF directories and small JPEG. The other UUID wraps the larger preview.
const canonMetadataUuid = '85c0b687820f11e08111f4ce462b6a48';
const canonPreviewUuid = 'eaf42b5e1c984b88b9fbb7dc406e4d16';

export interface Cr3FileRange {
  readonly offset: number;
  readonly length: number;
}

export interface Cr3Preview extends Cr3FileRange {
  /** THMB, of 160 x 120; PRVW, of 1620 x 1080 in most cameras; or the JPEG of track 1, as large as the photo. */
  readonly kind: 'thumbnail' | 'preview' | 'fullSize';
  /**
   * A JPEG, or, in a photo taken with HDR PQ, the boxes of an HEVC picture (cr3-hevc-preview.ts), of 320 x 214 in
   * THMB and 1620 x 1080 in PRVW.
   */
  readonly coding: 'jpeg' | 'hevc';
  readonly width: number;
  readonly height: number;
}

interface Cr3MetadataRanges {
  ifd0?: Cr3FileRange;
  exif?: Cr3FileRange;
  gps?: Cr3FileRange;
}

export interface Cr3Container {
  readonly metadata: Readonly<Cr3MetadataRanges>;
  /** THMB and PRVW. */
  readonly previews: readonly Cr3Preview[];
  /** The JPEG of track 1, as large as the photo, where it was asked for (readCr3Container) and found. */
  readonly fullSizeJpeg?: Cr3Preview;
}

interface Box {
  readonly type: string;
  readonly content: number;
  readonly end: number;
}

async function readBytes(handle: FileHandle, offset: number, length: number): Promise<Buffer> {
  const buffer = Buffer.alloc(length);
  let read = 0;
  while (read < length) {
    const { bytesRead } = await handle.read(buffer, read, length - read, offset + read);
    if (bytesRead === 0)
      throw new Error('The CR3 file ends before its declared contents.');
    read += bytesRead;
  }
  return buffer;
}

/** Reads a checked CR3 metadata or preview range. The caller owns the file handle. */
export async function readCr3Range(handle: FileHandle, range: Cr3FileRange): Promise<Buffer> {
  const { offset, length } = range;
  if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(length) || length <= 0
    || length > maxPreviewBytes || !Number.isSafeInteger(offset + length))
    throw new Error('The CR3 file range is out of bounds.');
  return readBytes(handle, offset, length);
}

async function boxAt(handle: FileHandle, start: number, end: number): Promise<Box | null> {
  if (end - start < boxHeaderBytes)
    return null;

  const header = await readBytes(handle, start, boxHeaderBytes);
  const type = header.toString('latin1', 4);
  let size = header.readUInt32BE(0);
  let headerLength = boxHeaderBytes;
  if (size === 1) {
    headerLength += 8;
    if (end - start < headerLength)
      return null;
    const extendedSize = await readBytes(handle, start + boxHeaderBytes, 8);
    size = Number(extendedSize.readBigUInt64BE(0));
  } else if (size === 0) {
    size = end - start;
  }

  return Number.isSafeInteger(start + size) && size >= headerLength
    ? { type, content: start + headerLength, end: start + size }
    : null;
}

async function* boxesIn(
  handle: FileHandle, start: number, end: number, allowTruncatedBox?: (box: Box) => Promise<boolean>,
): AsyncGenerator<Box> {
  for (let count = 0; start < end; count++) {
    if (count >= maxBoxes)
      throw new Error('The CR3 container holds too many boxes.');
    const box = await boxAt(handle, start, end);
    if (!box || box.end > end) {
      if (box && allowTruncatedBox && await allowTruncatedBox(box))
        return;
      throw new Error('A CR3 box does not fit in its container.');
    }
    yield box;
    start = box.end;
  }
}

async function uuidOf(handle: FileHandle, box: Box): Promise<string | undefined> {
  if (box.type !== 'uuid' || box.end - box.content < uuidBytes)
    return undefined;
  return (await readBytes(handle, box.content, uuidBytes)).toString('hex');
}

async function tiffRangeOf(handle: FileHandle, box: Box): Promise<Cr3FileRange | undefined> {
  const length = box.end - box.content;
  if (length < 8 || length > maxMetadataBytes)
    return undefined;

  const header = await readBytes(handle, box.content, 4);
  const signature = header.readUInt32BE();
  if (signature !== 0x49492a00 && signature !== 0x4d4d002a)
    return undefined;
  return { offset: box.content, length };
}

async function jpegRangeOf(handle: FileHandle, box: Box, kind: 'thumbnail' | 'preview'): Promise<Cr3Preview | undefined> {
  if (box.end - box.content < jpegBoxHeaderBytes)
    return undefined;

  // The first byte is the version: 0 for a JPEG, 1 for HEVC, as with HDR PQ. THMB of version 0 has its fields at other
  // offsets than THMB of version 1 and PRVW. The byte count excludes the padding at the end of the box.
  const header = await readBytes(handle, box.content, jpegBoxHeaderBytes);
  const version = header[0];
  if (version > 1)
    return undefined;
  const isJpegThumbnail = kind === 'thumbnail' && version === 0;
  const width = header.readUInt16BE(isJpegThumbnail ? 4 : 6);
  const height = header.readUInt16BE(isJpegThumbnail ? 6 : 8);
  const length = header.readUInt32BE(isJpegThumbnail ? 8 : 12);
  const offset = box.content + jpegBoxHeaderBytes;
  if (!width || !height || length < 4 || length > maxPreviewBytes || length > box.end - offset)
    return undefined;
  return { kind, coding: version === 1 ? 'hevc' : 'jpeg', width, height, offset, length };
}

/**
 * The boxes of a CR3 that hold its metadata, which readExif() reads of a CR3 photo (src-main/cr3/cr3-metadata.ts). The
 * photo data cache keeps what readExif() gives: bump readerVersion (src-main/exif/photo-data-cache.ts) when what is
 * read of them changes.
 */
const metadataKeys: Readonly<Partial<Record<string, keyof Cr3MetadataRanges>>> = {
  CMT1: 'ifd0',
  CMT2: 'exif',
  CMT4: 'gps',
};

async function readCanonMetadata(handle: FileHandle, container: Box): Promise<Cr3Container | undefined> {
  const metadata: Cr3MetadataRanges = {};
  const previews: Cr3Preview[] = [];
  let isStillPhoto = false;
  for await (const box of boxesIn(handle, container.content + uuidBytes, container.end)) {
    if (box.type === 'CNCV' && box.end - box.content >= 8) {
      // Still photos and CRM video can both use the crx brand. CNCV identifies which kind of Canon RAW this is.
      const version = await readBytes(handle, box.content, 8);
      isStillPhoto = version.toString('latin1') === 'CanonCR3';
    } else if (box.type === 'THMB') {
      const preview = await jpegRangeOf(handle, box, 'thumbnail');
      if (preview)
        previews.push(preview);
    } else {
      const key = metadataKeys[box.type];
      if (key && !metadata[key]) {
        const range = await tiffRangeOf(handle, box);
        if (range)
          metadata[key] = range;
      }
    }
  }

  return isStillPhoto ? { metadata, previews } : undefined;
}

async function readMovieBox(handle: FileHandle, movie: Box): Promise<Cr3Container | undefined> {
  for await (const box of boxesIn(handle, movie.content, movie.end)) {
    if (await uuidOf(handle, box) === canonMetadataUuid)
      return readCanonMetadata(handle, box);
  }
  return undefined;
}

async function readPreviewBox(handle: FileHandle, wrapper: Box): Promise<Cr3Preview | undefined> {
  // Eight bytes precede the PRVW box inside the UUID. A malformed preview does not invalidate the photo's EXIF.
  const box = await boxAt(handle, wrapper.content + uuidBytes + 8, wrapper.end);
  return box?.type === 'PRVW' && box.end <= wrapper.end ? jpegRangeOf(handle, box, 'preview') : undefined;
}

/** The first box of `type` in `parent`. */
async function childOf(handle: FileHandle, parent: Box, type: string): Promise<Box | undefined> {
  for await (const box of boxesIn(handle, parent.content, parent.end)) {
    if (box.type === type)
      return box;
  }
  return undefined;
}

/**
 * The size of the image of a track whose sample description, of the stsd box, is a CRAW sample entry that holds a JPEG
 * box. The tracks of the sensor data hold CMP1 instead, and track 1 of a photo taken with HDR PQ holds HEVC.
 * TL;DR: CRAW is an ISOBMFF visual sample entry: 82 bytes of fields, with the width and the height at 24 and 26, and
 * then its boxes.
 * Details: stsd is a full box, whose version and flags, then the number of its entries, come before the entries.
 */
async function jpegImageSizeOf(handle: FileHandle, descriptions: Box): Promise<{ width: number; height: number } | undefined> {
  const fieldBytes = 82;
  for await (const entry of boxesIn(handle, descriptions.content + 8, descriptions.end)) {
    if (entry.type !== 'CRAW' || entry.end - entry.content < fieldBytes)
      return undefined;
    const fields = await readBytes(handle, entry.content, fieldBytes);
    const width = fields.readUInt16BE(24);
    const height = fields.readUInt16BE(26);
    for await (const box of boxesIn(handle, entry.content + fieldBytes, entry.end)) {
      if (box.type === 'JPEG')
        return width && height ? { width, height } : undefined;
    }
    return undefined;
  }
  return undefined;
}

/**
 * The size of a track's first sample, from its stsz box: a full box, whose version and flags come before the size of
 * every sample, or 0 when each has a size of its own, the number of samples, and then those sizes.
 */
async function firstSampleSizeOf(handle: FileHandle, sizes: Box): Promise<number | undefined> {
  if (sizes.end - sizes.content < 12)
    return undefined;
  const fields = await readBytes(handle, sizes.content, 12);
  if (fields.readUInt32BE(8) < 1)
    return undefined;
  const size = fields.readUInt32BE(4);
  if (size || sizes.end - sizes.content < 16)
    return size || undefined;
  return (await readBytes(handle, sizes.content + 12, 4)).readUInt32BE(0);
}

/**
 * Where a track's first chunk is in the file, from its co64 box, or stco: a full box, whose version and flags come
 * before the number of chunks and each one's offset, of 8 bytes in co64 and 4 in stco. The first sample starts there.
 */
async function firstChunkOffsetOf(handle: FileHandle, offsets: Box): Promise<number | undefined> {
  const offsetBytes = offsets.type === 'co64' ? 8 : 4;
  if (offsets.end - offsets.content < 8 + offsetBytes)
    return undefined;
  const fields = await readBytes(handle, offsets.content, 8 + offsetBytes);
  if (fields.readUInt32BE(4) < 1)
    return undefined;
  const offset = offsetBytes === 8 ? Number(fields.readBigUInt64BE(8)) : fields.readUInt32BE(8);
  return Number.isSafeInteger(offset) ? offset : undefined;
}

/**
 * The JPEG of track 1, which the camera developed from the sensor data as large as the photo, at the start of mdat:
 * the first sample of the first track of moov, where its sample entry holds a JPEG box. Undefined where it holds none,
 * as in a photo taken with HDR PQ, whose images are all HEVC, or where it cannot be read: the photo's other images are
 * still shown then.
 */
async function readFullSizeJpeg(handle: FileHandle, movie: Box, fileSize: number): Promise<Cr3Preview | undefined> {
  try {
    let box = await childOf(handle, movie, 'trak');
    for (const type of ['mdia', 'minf', 'stbl'])
      box = box && await childOf(handle, box, type);
    if (!box)
      return undefined;

    let size: { width: number; height: number } | undefined;
    let length: number | undefined;
    let offset: number | undefined;
    for await (const table of boxesIn(handle, box.content, box.end)) {
      if (table.type === 'stsd')
        size = await jpegImageSizeOf(handle, table);
      else if (table.type === 'stsz')
        length = await firstSampleSizeOf(handle, table);
      else if (table.type === 'co64' || table.type === 'stco')
        offset = await firstChunkOffsetOf(handle, table);
    }
    if (!size || length === undefined || offset === undefined || length < 4 || length > maxPreviewBytes
      || offset + length > fileSize)
      return undefined;
    return { kind: 'fullSize', coding: 'jpeg', ...size, offset, length };
  } catch {
    return undefined;
  }
}

/**
 * Finds the parts of a Canon CR3 still photo that the app can show. Only box headers and short tag headers are read.
 * The CMT boxes hold standalone TIFF directories and the THMB and PRVW boxes hold JPEGs, separate from the RAW data.
 * With `fullSizeJpeg`, the JPEG of track 1 too, whose boxes take about 20 more small reads, for the thumbnails that
 * the page makes (readCr3JpegForThumbnail()), not for the photos' metadata, which every folder's photos are read for.
 * See https://github.com/lclevy/canon_cr3 for the Canon-specific box layouts.
 */
export async function readCr3Container(handle: FileHandle, { fullSizeJpeg = false } = {}): Promise<Cr3Container> {
  const stat = await handle.stat();
  const { size } = stat;
  if (!stat.isFile() || !Number.isSafeInteger(size) || size < boxHeaderBytes)
    throw new Error('The CR3 file has an invalid size.');

  const fileType = await boxAt(handle, 0, size);
  if (!fileType || fileType.type !== 'ftyp' || fileType.end > size || fileType.end - fileType.content < 8
    || (await readBytes(handle, fileType.content, 4)).toString('latin1') !== 'crx ')
    throw new Error('The file does not have the Canon RAW container brand.');

  let photo: Cr3Container | undefined;
  let fullSize: Cr3Preview | undefined;
  const previews: Cr3Preview[] = [];
  // Incomplete image data at EOF can leave a usable EXIF directory and small thumbnail in moov.
  const allowTruncatedImage = async (box: Box) => !!photo
    && (box.type === 'mdat' || await uuidOf(handle, { ...box, end: size }) === canonPreviewUuid);
  for await (const box of boxesIn(handle, fileType.end, size, allowTruncatedImage)) {
    if (box.type === 'moov') {
      if (!photo) {
        photo = await readMovieBox(handle, box);
        if (photo && fullSizeJpeg)
          fullSize = await readFullSizeJpeg(handle, box, size);
      }
    } else if (await uuidOf(handle, box) === canonPreviewUuid) {
      const preview = await readPreviewBox(handle, box);
      if (preview)
        previews.push(preview);
    }
  }

  if (!photo)
    throw new Error('The Canon RAW container does not identify a CR3 still photo.');
  return { metadata: photo.metadata, previews: [...photo.previews, ...previews], ...fullSize && { fullSizeJpeg: fullSize } };
}
