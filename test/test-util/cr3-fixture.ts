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

interface Cr3Options {
  small?: Jpeg;
  large?: Jpeg;
  gps?: Buffer | null;
  majorBrand?: string;
  codec?: string;
}

// Builds the parts that carry EXIF and embedded JPEGs, without a camera file or its sensor image.
export function makeCr3Fixture({ small, large, gps = tiff(ascii(1, 'S'), degrees(2, 34, 56, 0), ascii(3, 'W'), degrees(4, 12, 34, 0)),
  majorBrand = 'crx ', codec = 'CanonCR3' }: Cr3Options = {}): Buffer {
  const metadata = [
    box('CNCV', Buffer.from(`${codec}_001/00.10.00/00.00.00`, 'ascii')),
    box('CMT1', tiff(ascii(0x010f, 'Canon'), short(0x0112, 6))),
    box('CMT2', tiff(ascii(0x9003, captureTime), short(0xa002, 6000), short(0xa003, 4000))),
  ];
  if (gps) metadata.push(box('CMT4', gps));
  if (small) metadata.push(embeddedJpeg('THMB', small));
  const preview = large ? [box('uuid', previewUuid, Buffer.from([0, 0, 0, 0, 0, 0, 0, 1]), embeddedJpeg('PRVW', large))] : [];
  return Buffer.concat([
    box('ftyp', Buffer.from(majorBrand, 'ascii'), Buffer.from([0, 0, 0, 1]), Buffer.from(`${majorBrand}isom`, 'ascii')),
    box('moov', box('uuid', metadataUuid, ...metadata)),
    ...preview,
  ]);
}
