// Canon CR3 files made for the tests of CR3 photos (src-main/cr3/) and of the search for faces in them: the boxes that
// the app reads, the metadata and the JPEGs of the camera, without the sensor data. In JavaScript, so that the e2e
// tests, which Node.js runs, can import it, as the Electron-Mocha tests do.
import jpegJs from 'jpeg-js';

const metadataUuid = Buffer.from('85c0b687820f11e08111f4ce462b6a48', 'hex');
const previewUuid = Buffer.from('eaf42b5e1c984b88b9fbb7dc406e4d16', 'hex');
const captureTime = '2026:11:28 12:34:56';

/**
 * A box of an ISO base media file, of `type`, which holds `parts`.
 * @param {string} type
 * @param {...Buffer} parts
 * @returns {Buffer}
 */
export function box(type, ...parts) {
  const header = Buffer.alloc(8);
  header.writeUInt32BE(header.length + parts.reduce((size, part) => size + part.length, 0));
  header.write(type, 4, 'ascii');
  return Buffer.concat([header, ...parts]);
}

/**
 * @typedef {object} TiffField A field of a TIFF directory.
 * @property {number} id
 * @property {number} type
 * @property {number} count
 * @property {Buffer} value
 */

/** @returns {TiffField} */
export function ascii(id, value) {
  const bytes = Buffer.from(`${value}\0`, 'ascii');
  return { id, type: 2, count: bytes.length, value: bytes };
}

/** @returns {TiffField} */
function short(id, value) {
  const bytes = Buffer.alloc(2);
  bytes.writeUInt16LE(value);
  return { id, type: 3, count: 1, value: bytes };
}

/**
 * An angle in whole degrees, minutes and seconds, as GPSLatitude (2) and GPSLongitude (4) give it.
 * @returns {TiffField}
 */
export function degrees(id, degrees, minutes, seconds) {
  const bytes = Buffer.alloc(24);
  [degrees, minutes, seconds].forEach((part, index) => {
    bytes.writeUInt32LE(part, index * 8);
    bytes.writeUInt32LE(1, index * 8 + 4);
  });
  return { id, type: 5, count: 3, value: bytes };
}

/**
 * The Canon metadata boxes each have their own TIFF header and directory.
 * @param {...TiffField} fields
 * @returns {Buffer}
 */
export function tiff(...fields) {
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

/**
 * @typedef {object} Jpeg
 * @property {Buffer} bytes
 * @property {number} width
 * @property {number} height
 */

/**
 * A white JPEG of `width` x `height`.
 * @returns {Jpeg}
 */
export function makeJpeg(width, height) {
  const pixels = Buffer.alloc(width * height * 4, 255);
  return { bytes: Buffer.from(jpegJs.encode({ data: pixels, width, height }, 80).data), width, height };
}

/**
 * @param {'THMB' | 'PRVW'} type
 * @param {Jpeg} image
 * @returns {Buffer}
 */
function embeddedJpeg(type, image) {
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

function uint32(value) {
  const bytes = Buffer.alloc(4);
  bytes.writeUInt32BE(value);
  return bytes;
}

/**
 * Track 1 of a CR3 photo, of one sample at `offset`, as large as the photo: a sample entry CRAW, whose 82 bytes of
 * fields give the size, with a box of the image's coding, JPEG, or HEVC as in a photo taken with HDR PQ.
 * @param {Jpeg} image
 * @param {string} coding
 * @param {number} offset
 * @returns {Buffer}
 */
function imageTrack(image, coding, offset) {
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

/**
 * @typedef {object} Cr3Options
 * @property {Jpeg} [small] THMB, in moov.
 * @property {Jpeg} [large] PRVW, in a UUID box after moov.
 * @property {Jpeg} [full] The JPEG of track 1, in mdat, as large as the photo.
 * @property {'JPEG' | 'HEVC'} [fullCoding] The coding of track 1: JPEG, or HEVC, whose image the app does not decode.
 * @property {Buffer | null} [gps] The GPS directory, of S 34°56' W 12°34' by default.
 * @property {number} [orientation] The photo's orientation, as EXIF gives it: 6 by default, of a camera turned
 *   clockwise, whose JPEGs lie as its sensor does.
 * @property {string} [majorBrand]
 * @property {string} [codec]
 */

/**
 * Builds the parts that carry EXIF and embedded JPEGs, without a camera file or its sensor image.
 * @param {Cr3Options} [options]
 * @returns {Buffer}
 */
export function makeCr3Fixture({ small, large, full, fullCoding = 'JPEG',
  gps = tiff(ascii(1, 'S'), degrees(2, 34, 56, 0), ascii(3, 'W'), degrees(4, 12, 34, 0)), orientation = 6,
  majorBrand = 'crx ', codec = 'CanonCR3' } = {}) {
  const metadata = [
    box('CNCV', Buffer.from(`${codec}_001/00.10.00/00.00.00`, 'ascii')),
    box('CMT1', tiff(ascii(0x010f, 'Canon'), short(0x0112, orientation))),
    box('CMT2', tiff(ascii(0x9003, captureTime), short(0xa002, 6000), short(0xa003, 4000))),
  ];
  if (gps) metadata.push(box('CMT4', gps));
  if (small) metadata.push(embeddedJpeg('THMB', small));
  const fileType = box('ftyp', Buffer.from(majorBrand, 'ascii'), Buffer.from([0, 0, 0, 1]), Buffer.from(`${majorBrand}isom`, 'ascii'));
  const preview = large ? [box('uuid', previewUuid, Buffer.from([0, 0, 0, 0, 0, 0, 0, 1]), embeddedJpeg('PRVW', large))] : [];
  const movie = offset => box('moov', box('uuid', metadataUuid, ...metadata), ...full ? [imageTrack(full, fullCoding, offset)] : []);
  // The track's sample starts after mdat's header, which comes after moov, whose size does not depend on the offset.
  const sampleOffset = fileType.length + movie(0).length + preview.reduce((size, part) => size + part.length, 0) + 8;
  return Buffer.concat([fileType, movie(sampleOffset), ...preview, ...full ? [box('mdat', full.bytes)] : []]);
}
