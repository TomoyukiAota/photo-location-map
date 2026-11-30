import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import logger from '../util/logger.js';

// TL;DR: Makes test/e2e/fixtures/IMG_0028-without-sensor-data.CR3, a Canon CR3 photo of 1.4 MB, from the original of
// 22.6 MB (test/e2e/fixtures/README.md): the original without its sensor data, and with the serial numbers of the
// camera's body replaced with zeros. Everything else is as the camera wrote it: the metadata with its GPS location,
// the three JPEGs that the app shows (src-main/cr3/), the XMP data and the timed metadata.
// Details:
// - A CR3 file is an ISO base media file (https://github.com/lclevy/canon_cr3): ftyp, moov, a UUID box of XMP data,
//   a UUID box with the preview of 1620 x 1080, and mdat, which holds the samples of moov's four tracks. Track 1 is a
//   JPEG as large as the photo, tracks 2 and 3 are the sensor data, small and full, and track 4 is Canon's timed
//   metadata (CTMD).
// - The copy has tracks 1 and 4 alone, in moov and in mdat. The offsets that the file gives of its boxes are moved by
//   as much as moov and mdat shrank: those of the samples (co64), and those of the boxes after moov, which Canon's
//   CTBO box lists.
// - The serial numbers are the values of EXIF's BodySerialNumber and LensSerialNumber, in the CMT2 box, and of Canon's
//   InternalSerialNumber, in CMT3: found by their tags, and not written here, as this repository is public. That of
//   the lens is zeros in the original.
// - The copy is the same, byte for byte, each time: its SHA-256 is checked, which the README gives too.
// Usage: node script/test-fixtures/make-cr3-fixture.js <the original IMG_0028.CR3> [<the copy>]

const usage = 'Usage: node script/test-fixtures/make-cr3-fixture.js <the original IMG_0028.CR3> [<the copy>]';
const originalSha256 = '95d64f6f0fdf3425710b2676fcf4e501d6cc15684c5874e546e357fb380d4877';
const defaultCopyPath = path.join(import.meta.dirname, '../../test/e2e/fixtures/IMG_0028-without-sensor-data.CR3');
const copySha256 = 'ff0b3c0d9d4ccbb882e227a9034f660f44f6f264efb63343f235ad3f13967c71';
const canonMetadataUuid = '85c0b687820f11e08111f4ce462b6a48';
/** The tags of the serial numbers, by the box of Canon's metadata whose TIFF holds them. */
const serialNumberTags = [['CMT2', 0xa431], ['CMT2', 0xa435], ['CMT3', 0x0096]];

/** The boxes of `bytes` from `start` to `end`: the type of each, where it starts, where its content starts and its end. */
function boxesIn(bytes, start, end) {
  const boxes = [];
  for (let offset = start; offset < end;) {
    const type = bytes.toString('latin1', offset + 4, offset + 8);
    let size = bytes.readUInt32BE(offset);
    let header = 8;
    if (size === 1) {
      size = Number(bytes.readBigUInt64BE(offset + 8));
      header = 16;
    }
    if (size < header || offset + size > end)
      throw new Error(`The box ${type} at ${offset} does not fit in its container.`);
    boxes.push({ type, start: offset, content: offset + header, end: offset + size });
    offset += size;
  }
  return boxes;
}

function onlyBox(boxes, type) {
  const found = boxes.filter(box => box.type === type);
  if (found.length !== 1)
    throw new Error(`Expected one ${type} box, found ${found.length}.`);
  return found[0];
}

/** The box at the end of `types`, a path of boxes from `parent`. */
function boxAt(bytes, parent, ...types) {
  return types.reduce((box, type) => onlyBox(boxesIn(bytes, box.content, box.end), type), parent);
}

/** A track's one sample, from its stsz and co64 boxes, and whether it holds sensor data: a CRAW entry with CMP1. */
function trackOf(bytes, trak) {
  const table = boxAt(bytes, trak, 'mdia', 'minf', 'stbl');
  const tableBoxes = boxesIn(bytes, table.content, table.end);
  const sizes = onlyBox(tableBoxes, 'stsz');
  const offsets = onlyBox(tableBoxes, 'co64');
  if (bytes.readUInt32BE(sizes.content + 8) !== 1 || bytes.readUInt32BE(offsets.content + 4) !== 1)
    throw new Error('Expected one sample in one chunk in each track, as in a still photo.');
  const descriptions = onlyBox(tableBoxes, 'stsd');
  const [entry] = boxesIn(bytes, descriptions.content + 8, descriptions.end);
  // A CRAW entry has 82 bytes of fields before its boxes (src-main/cr3/cr3-container.ts).
  const isSensorData = entry.type === 'CRAW' && boxesIn(bytes, entry.content + 82, entry.end).some(box => box.type === 'CMP1');
  return {
    trak,
    isSensorData,
    sampleOffset: Number(bytes.readBigUInt64BE(offsets.content + 8)),
    sampleSize: bytes.readUInt32BE(sizes.content + 4) || bytes.readUInt32BE(sizes.content + 12),
    /** Where the offset of the sample is, from the start of the track. */
    offsetInTrak: offsets.content + 8 - trak.start,
  };
}

/**
 * Where the ASCII values of `tag` are in the first IFD of the TIFF from `start` to `end`, as each of Canon's CMT boxes
 * holds one: the Exif IFD in CMT2 and the MakerNotes in CMT3. Each with its count, the NUL at its end included.
 */
function asciiValuesOf(bytes, start, end, tag) {
  const order = bytes.toString('latin1', start, start + 2);
  if (order !== 'II' && order !== 'MM')
    throw new Error(`Expected a TIFF at ${start}.`);
  const uint16 = offset => order === 'II' ? bytes.readUInt16LE(offset) : bytes.readUInt16BE(offset);
  const uint32 = offset => order === 'II' ? bytes.readUInt32LE(offset) : bytes.readUInt32BE(offset);
  const directory = start + uint32(start + 4);
  const values = [];
  for (let index = 0; index < uint16(directory); index++) {
    const entry = directory + 2 + index * 12;
    if (uint16(entry) !== tag)
      continue;
    const count = uint32(entry + 4);
    const offset = count <= 4 ? entry + 8 : start + uint32(entry + 8);
    if (uint16(entry + 2) !== 2 || offset + count > end)
      throw new Error(`The tag 0x${tag.toString(16)} at ${entry} is not an ASCII value within its TIFF.`);
    values.push({ offset, count });
  }
  return values;
}

function box64(type, ...parts) {
  const header = Buffer.alloc(16);
  header.writeUInt32BE(1);
  header.write(type, 4, 'latin1');
  header.writeBigUInt64BE(BigInt(16 + parts.reduce((size, part) => size + part.length, 0)), 8);
  return Buffer.concat([header, ...parts]);
}

function box(type, ...parts) {
  const header = Buffer.alloc(8);
  header.writeUInt32BE(8 + parts.reduce((size, part) => size + part.length, 0));
  header.write(type, 4, 'latin1');
  return Buffer.concat([header, ...parts]);
}

function sha256Of(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

function makeCopy(original) {
  const [fileType, movie, xmp, preview, media, ...rest] = boxesIn(original, 0, original.length);
  if (fileType?.type !== 'ftyp' || movie?.type !== 'moov' || xmp?.type !== 'uuid' || preview?.type !== 'uuid'
    || media?.type !== 'mdat' || rest.length > 0)
    throw new Error('Expected the boxes ftyp, moov, uuid, uuid and mdat, as in IMG_0028.CR3.');

  const movieBoxes = boxesIn(original, movie.content, movie.end);
  const canon = movieBoxes.find(child => child.type === 'uuid' && original.toString('hex', child.content, child.content + 16) === canonMetadataUuid);
  if (!canon)
    throw new Error('The moov box holds no Canon metadata.');
  const tracks = movieBoxes.filter(child => child.type === 'trak').map(trak => trackOf(original, trak));
  if (tracks.filter(track => track.isSensorData).length !== 2)
    throw new Error('Expected two tracks of sensor data.');
  const kept = tracks.filter(track => !track.isSensorData);

  // moov as it was, without the tracks of the sensor data, and where each box kept starts in it.
  const keptBoxes = movieBoxes.filter(child => !tracks.some(track => track.isSensorData && track.trak.start === child.start));
  const startInCopy = new Map();
  let nextStart = 8;
  for (const child of keptBoxes) {
    startInCopy.set(child.start, nextStart);
    nextStart += child.end - child.start;
  }
  const movieCopy = box('moov', ...keptBoxes.map(child => Buffer.from(original.subarray(child.start, child.end))));
  const xmpStart = fileType.end + movieCopy.length;
  const previewStart = xmpStart + (xmp.end - xmp.start);
  const mediaStart = previewStart + (preview.end - preview.start);
  const media64Header = 16;

  // The samples of the tracks kept, one after another, and where each now is.
  let sampleOffset = mediaStart + media64Header;
  const samples = kept.map(track => {
    const at = sampleOffset;
    sampleOffset += track.sampleSize;
    return { track, at, bytes: original.subarray(track.sampleOffset, track.sampleOffset + track.sampleSize) };
  });
  const mediaCopy = box64('mdat', ...samples.map(sample => sample.bytes));

  // The new offsets of the samples, in the tracks' co64 boxes.
  for (const sample of samples)
    movieCopy.writeBigUInt64BE(BigInt(sample.at), startInCopy.get(sample.track.trak.start) + sample.track.offsetInTrak);

  // The offsets and sizes of the boxes after moov, in CTBO: 1 for the XMP data, 2 for the preview and 3 for mdat.
  const canonStart = startInCopy.get(canon.start);
  const canonCopy = { content: canonStart + (canon.content - canon.start), end: canonStart + (canon.end - canon.start) };
  const tableOfBoxes = onlyBox(boxesIn(movieCopy, canonCopy.content + 16, canonCopy.end), 'CTBO');
  const entries = movieCopy.readUInt32BE(tableOfBoxes.content);
  const moved = new Map([
    [1, [xmp, xmpStart, xmp.end - xmp.start]],
    [2, [preview, previewStart, preview.end - preview.start]],
    [3, [media, mediaStart, mediaCopy.length]],
  ]);
  for (let index = 0; index < entries; index++) {
    const entry = tableOfBoxes.content + 4 + index * 20;
    const move = moved.get(movieCopy.readUInt32BE(entry));
    if (!move)
      continue;
    const [was, offset, size] = move;
    if (Number(movieCopy.readBigUInt64BE(entry + 4)) !== was.start || Number(movieCopy.readBigUInt64BE(entry + 12)) !== was.end - was.start)
      throw new Error(`The entry ${index + 1} of CTBO does not give the box that it is expected to.`);
    movieCopy.writeBigUInt64BE(BigInt(offset), entry + 4);
    movieCopy.writeBigUInt64BE(BigInt(size), entry + 12);
  }

  // Each character of the serial numbers as a zero, where their tags say that they are.
  const canonBoxes = boxesIn(movieCopy, canonCopy.content + 16, canonCopy.end);
  for (const [type, tag] of serialNumberTags) {
    const tiff = onlyBox(canonBoxes, type);
    const values = asciiValuesOf(movieCopy, tiff.content, tiff.end, tag);
    if (values.length !== 1)
      throw new Error(`Expected the tag 0x${tag.toString(16)} once in ${type}, found ${values.length}.`);
    const { offset, count } = values[0];
    for (let at = offset; at < offset + count; at++) {
      if (movieCopy[at] !== 0)
        movieCopy[at] = '0'.charCodeAt(0);
    }
  }

  return Buffer.concat([
    original.subarray(fileType.start, fileType.end),
    movieCopy,
    original.subarray(xmp.start, xmp.end),
    original.subarray(preview.start, preview.end),
    mediaCopy,
  ]);
}

const [originalPath, copyPath = defaultCopyPath, ...rest] = process.argv.slice(2);
if (!originalPath || rest.length > 0) {
  logger.error(usage);
  process.exit(2);
}
const original = readFileSync(originalPath);
if (sha256Of(original) !== originalSha256) {
  logger.error(`${originalPath} is not the original IMG_0028.CR3, whose SHA-256 is ${originalSha256}.`);
  process.exit(1);
}
const copy = makeCopy(original);
if (sha256Of(copy) !== copySha256) {
  logger.error(`The copy's SHA-256 is ${sha256Of(copy)}, not ${copySha256} as before: it was not written.`);
  process.exit(1);
}
writeFileSync(copyPath, copy);
logger.info(`Wrote ${copyPath}: ${copy.length} bytes, SHA-256 ${copySha256}.`);
