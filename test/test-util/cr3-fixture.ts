import { nativeImage } from 'electron';

const metadataUuid = Buffer.from('85c0b687820f11e08111f4ce462b6a48', 'hex');
const previewUuid = Buffer.from('eaf42b5e1c984b88b9fbb7dc406e4d16', 'hex');
const captureTime = '2026:11:28 12:34:56';

export function box(type: string, ...parts: Buffer[]): Buffer {
  const header = Buffer.alloc(8);
  header.writeUInt32BE(header.length + parts.reduce((size, part) => size + part.length, 0));
  header.write(type, 4, 'ascii');
  return Buffer.concat([header, ...parts]);
}

interface TiffField {
  id: number;
  type: number;
  count: number;
  value: Buffer;
}

export function ascii(id: number, value: string): TiffField {
  const bytes = Buffer.from(`${value}\0`, 'ascii');
  return { id, type: 2, count: bytes.length, value: bytes };
}

function short(id: number, value: number): TiffField {
  const bytes = Buffer.alloc(2);
  bytes.writeUInt16LE(value);
  return { id, type: 3, count: 1, value: bytes };
}

function degrees(id: number, degrees: number, minutes: number, seconds: number): TiffField {
  const bytes = Buffer.alloc(24);
  [degrees, minutes, seconds].forEach((part, index) => {
    bytes.writeUInt32LE(part, index * 8);
    bytes.writeUInt32LE(1, index * 8 + 4);
  });
  return { id, type: 5, count: 3, value: bytes };
}

/** The Canon metadata boxes each have their own TIFF header and directory. */
export function tiff(...fields: TiffField[]): Buffer {
  const header = Buffer.alloc(8 + 2 + 12 * fields.length + 4);
  header.write('II*\0', 0, 'latin1');
  header.writeUInt32LE(8, 4);
  header.writeUInt16LE(fields.length, 8);
  const parts = [header];
  let dataOffset = header.length;
  fields.forEach(({ id, type, count, value }, index) => {
    const entry = 10 + index * 12;
    header.writeUInt16LE(id, entry);
    header.writeUInt16LE(type, entry + 2);
    header.writeUInt32LE(count, entry + 4);
    if (value.length <= 4) {
      value.copy(header, entry + 8);
    } else {
      header.writeUInt32LE(dataOffset, entry + 8);
      parts.push(value);
      dataOffset += value.length;
    }
  });
  return Buffer.concat(parts);
}

interface Jpeg {
  bytes: Buffer;
  width: number;
  height: number;
}

export function makeJpeg(width: number, height: number): Jpeg {
  const pixels = Buffer.alloc(width * height * 4, 255);
  return { bytes: nativeImage.createFromBitmap(pixels, { width, height }).toJPEG(80), width, height };
}

function embeddedJpeg(type: 'THMB' | 'PRVW', image: Jpeg): Buffer {
  const header = Buffer.alloc(16);
  if (type === 'THMB') {
    header.writeUInt16BE(image.width, 4);
    header.writeUInt16BE(image.height, 6);
    header.writeUInt32BE(image.bytes.length, 8);
    header.writeUInt16BE(1, 12);
  } else {
    header.writeUInt16BE(1, 4);
    header.writeUInt16BE(image.width, 6);
    header.writeUInt16BE(image.height, 8);
    header.writeUInt16BE(1, 10);
    header.writeUInt32BE(image.bytes.length, 12);
  }
  return box(type, header, image.bytes);
}

function uint32(value: number): Buffer {
  const bytes = Buffer.alloc(4);
  bytes.writeUInt32BE(value);
  return bytes;
}

/**
 * Track 1 of a CR3 photo, of one sample at `offset`, as large as the photo: a sample entry CRAW, whose 82 bytes of
 * fields give the size, with a box of the image's coding, JPEG, or HEVC as in a photo taken with HDR PQ.
 */
function imageTrack(image: Jpeg, coding: string, offset: number): Buffer {
  const fields = Buffer.alloc(82);
  fields.writeUInt16BE(1, 6);
  fields.writeUInt16BE(image.width, 24);
  fields.writeUInt16BE(image.height, 26);
  const offsetBytes = Buffer.alloc(8);
  offsetBytes.writeBigUInt64BE(BigInt(offset));
  const versionAndFlags = uint32(0);
  return box('trak', box('mdia', box('minf', box('stbl',
    box('stsd', versionAndFlags, uint32(1), box('CRAW', fields, box(coding, uint32(0)))),
    box('stsz', versionAndFlags, uint32(0), uint32(1), uint32(image.bytes.length)),
    box('co64', versionAndFlags, uint32(1), offsetBytes)))));
}

interface Cr3Options {
  small?: Jpeg;
  large?: Jpeg;
  /** The JPEG of track 1, in mdat, as large as the photo. */
  full?: Jpeg;
  /** The coding of track 1: JPEG, or HEVC, whose image the app does not decode. */
  fullCoding?: 'JPEG' | 'HEVC';
  gps?: Buffer | null;
  majorBrand?: string;
  codec?: string;
}

// Builds the parts that carry EXIF and embedded JPEGs, without a camera file or its sensor image.
export function makeCr3Fixture({ small, large, full, fullCoding = 'JPEG',
  gps = tiff(ascii(1, 'S'), degrees(2, 34, 56, 0), ascii(3, 'W'), degrees(4, 12, 34, 0)),
  majorBrand = 'crx ', codec = 'CanonCR3' }: Cr3Options = {}): Buffer {
  const metadata = [
    box('CNCV', Buffer.from(`${codec}_001/00.10.00/00.00.00`, 'ascii')),
    box('CMT1', tiff(ascii(0x010f, 'Canon'), short(0x0112, 6))),
    box('CMT2', tiff(ascii(0x9003, captureTime), short(0xa002, 6000), short(0xa003, 4000))),
  ];
  if (gps) metadata.push(box('CMT4', gps));
  if (small) metadata.push(embeddedJpeg('THMB', small));
  const fileType = box('ftyp', Buffer.from(majorBrand, 'ascii'), Buffer.from([0, 0, 0, 1]), Buffer.from(`${majorBrand}isom`, 'ascii'));
  const preview = large ? [box('uuid', previewUuid, Buffer.from([0, 0, 0, 0, 0, 0, 0, 1]), embeddedJpeg('PRVW', large))] : [];
  const movie = (offset: number) => box('moov', box('uuid', metadataUuid, ...metadata), ...full ? [imageTrack(full, fullCoding, offset)] : []);
  // The track's sample starts after mdat's header, which comes after moov, whose size does not depend on the offset.
  const sampleOffset = fileType.length + movie(0).length + preview.reduce((size, part) => size + part.length, 0) + 8;
  return Buffer.concat([fileType, movie(sampleOffset), ...preview, ...full ? [box('mdat', full.bytes)] : []]);
}
