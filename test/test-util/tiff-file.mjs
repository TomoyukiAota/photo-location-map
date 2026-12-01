// TIFF files made for the tests of TIFF photos (src-main/tiff/), so that none has to be committed: every layout that
// the app decodes, as cameras of drones, photo apps, scanners and GIS write them. The directories come after the
// pixels, as libtiff and ImageIO write them, past the first 64 KB of a file of any size; each directory's values that
// do not fit in it come right after it, or right before it, as MicaSense's cameras write them (valuesBeforeDirectories).
import { deflateSync } from 'node:zlib';
import jpegJs from 'jpeg-js';
import { writeDegreesMinutesSeconds } from './jpeg-with-location-and-date.mjs';

/**
 * @typedef {object} TiffImageSpec An image of the file.
 * @property {number} width
 * @property {number} height
 * @property {(x: number, y: number) => number[]} samples The samples of the pixel at x, y: as many as samplesPerPixel.
 * @property {number} [bitsPerSample] 8 by default: 1, 2, 4, 8, 12 or 16.
 * @property {number} [samplesPerPixel] 3 by default.
 * @property {number} [photometric] 2 (RGB) for 3 samples or more by default, 1 (black is zero) otherwise.
 * @property {'none' | 'lzw' | 'deflate' | 'packbits' | 'jpeg'} [compression] 'none' by default. JPEG is of 8-bit RGB,
 *   with each strip or tile a JPEG of its own, its tables in it, and photometric 6 (YCbCr) by default.
 * @property {boolean} [predictor] Horizontal differencing, for 8 and 16 bits.
 * @property {boolean} [planar] Each sample in a plane of its own.
 * @property {number} [tile] The side of square tiles; strips otherwise.
 * @property {number} [rowsPerStrip] As many as the image's by default.
 * @property {number} [subfileType] NewSubfileType: 1 for a reduced copy.
 * @property {number} [sampleFormat] 2 for signed integers.
 * @property {number[]} [colorMap] For photometric 3, 3 × 2^bitsPerSample values of 16 bits.
 * @property {Uint8Array} [jpegInterchange] A JPEG that the image's directory points to with JPEGInterchangeFormat.
 * @property {boolean} [withoutStrips] Its directory leaves out where its strips or tiles are, as one that describes no
 *   image does, as EXIF's IFD1, or a broken one.
 * @property {number} [fillOrder] FillOrder: 2 for the bits of each byte of its strips or tiles from the lowest, as some
 *   fax software writes them, compressed or not.
 * @property {TiffImageSpec[]} [subIfds] Of a page after the first, images that its SubIFDs point to.
 */

/**
 * @typedef {object} GeoTiffSpec GeoTIFF's tags of the first page, which place its image.
 * @property {number[]} [pixelScale] ModelPixelScale: the size of a pixel in X, Y and Z.
 * @property {number[]} [tiepoints] ModelTiepoint: I, J, K, X, Y and Z of each tiepoint.
 * @property {number[]} [transformation] ModelTransformation: the 16 values of its matrix, row by row.
 * @property {[number, number | string | number[]][]} keys The GeoKeys, by their IDs: a number is a SHORT in the key
 *   directory, a text goes in GeoAsciiParams, and numbers in GeoDoubleParams, as [6378137] does for one of them.
 */

const types = { BYTE: 1, ASCII: 2, SHORT: 3, LONG: 4, RATIONAL: 5, UNDEFINED: 7, DOUBLE: 12, LONG8: 16 };
const typeSizes = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 7: 1, 12: 8, 16: 8 };

/** The codes of TIFF's LZW, as libtiff writes them: 9 to 12 bits, a code wider once the next entry needs it. */
export function lzwEncode(bytes) {
  const out = [];
  let buffer = 0, bufferBits = 0, width = 9;
  const put = code => {
    buffer = (buffer << width) | code;
    bufferBits += width;
    while (bufferBits >= 8) {
      out.push((buffer >>> (bufferBits - 8)) & 0xff);
      bufferBits -= 8;
    }
    buffer &= (1 << bufferBits) - 1;
  };
  const clear = 256, end = 257;
  let table = new Map(), next = 258;
  /** A new entry; the next code is wider once the entries reach its width, and the table starts again at 4094. */
  const added = () => {
    next++;
    if (next === 4094) {
      put(clear);
      table = new Map();
      next = 258;
      width = 9;
    } else if (next > (1 << width) - 1) {
      width++;
    }
  };
  put(clear);
  if (bytes.length === 0) {
    put(end);
  } else {
    let prefix = bytes[0];
    for (let index = 1; index < bytes.length; index++) {
      const key = prefix * 256 + bytes[index];
      const code = table.get(key);
      if (code !== undefined) {
        prefix = code;
        continue;
      }
      put(prefix);
      table.set(key, next);
      added();
      prefix = bytes[index];
    }
    put(prefix);
    added();
    put(end);
  }
  if (bufferBits > 0)
    out.push((buffer << (8 - bufferBits)) & 0xff);
  return Buffer.from(out);
}

/** PackBits: runs of a byte, and literal bytes between them. */
export function packBits(bytes) {
  const out = [];
  let index = 0;
  while (index < bytes.length) {
    let run = 1;
    while (index + run < bytes.length && run < 128 && bytes[index + run] === bytes[index]) run++;
    if (run >= 3) {
      out.push(257 - run, bytes[index]);
      index += run;
      continue;
    }
    const start = index;
    while (index < bytes.length && index - start < 128
      && !(index + 2 < bytes.length && bytes[index] === bytes[index + 1] && bytes[index] === bytes[index + 2])) index++;
    out.push(index - start - 1, ...bytes.subarray(start, index));
  }
  return Buffer.from(out);
}

/** The bytes of `values`, samples of `bits` bits each, in the order of the file. */
function packSamples(values, bits, littleEndian) {
  if (bits === 8)
    return Buffer.from(values.map(value => value & 0xff));
  if (bits === 16) {
    const bytes = Buffer.alloc(values.length * 2);
    values.forEach((value, index) => littleEndian ? bytes.writeUInt16LE(value & 0xffff, index * 2) : bytes.writeUInt16BE(value & 0xffff, index * 2));
    return bytes;
  }
  // 1, 2, 4 and 12 bits, the first in the highest bits.
  const bytes = Buffer.alloc(Math.ceil(values.length * bits / 8));
  values.forEach((value, index) => {
    for (let bit = 0; bit < bits; bit++) {
      if ((value >> (bits - 1 - bit)) & 1) {
        const at = index * bits + bit;
        bytes[at >> 3] |= 0x80 >> (at & 7);
      }
    }
  });
  return bytes;
}

/** The strips or tiles of an image, compressed, in the order of the file: by plane, then row, then column. */
function blocksOf(image, littleEndian) {
  const { width, height, bitsPerSample: bits, samplesPerPixel: samples, compression, predictor, planar } = image;
  const blockWidth = image.tile ?? width;
  const blockHeight = image.tile ?? image.rowsPerStrip ?? height;
  const across = Math.ceil(width / blockWidth), down = Math.ceil(height / blockHeight);
  const planes = planar ? samples : 1, perPixel = planar ? 1 : samples;
  const blocks = [];
  for (let plane = 0; plane < planes; plane++)
    for (let blockRow = 0; blockRow < down; blockRow++)
      for (let blockColumn = 0; blockColumn < across; blockColumn++) {
        // A strip is as many rows as are left; a tile is whole, past the edge of the image too.
        const rows = image.tile ? blockHeight : Math.min(blockHeight, height - blockRow * blockHeight);
        if (compression === 'jpeg') {
          const rgba = Buffer.alloc(blockWidth * rows * 4);
          for (let y = 0; y < rows; y++)
            for (let x = 0; x < blockWidth; x++) {
              const pixel = image.samples(Math.min(width - 1, blockColumn * blockWidth + x), Math.min(height - 1, blockRow * blockHeight + y));
              rgba.set([pixel[0], pixel[1], pixel[2], 255], (y * blockWidth + x) * 4);
            }
          blocks.push(Buffer.from(jpegJs.encode({ data: rgba, width: blockWidth, height: rows }, 90).data));
          continue;
        }
        const rowBytes = [];
        for (let y = 0; y < rows; y++) {
          const values = [];
          for (let x = 0; x < blockWidth; x++) {
            const pixel = image.samples(Math.min(width - 1, blockColumn * blockWidth + x), Math.min(height - 1, blockRow * blockHeight + y));
            if (planar) values.push(pixel[plane]);
            else values.push(...pixel);
          }
          if (predictor) {
            const mask = bits === 16 ? 0xffff : 0xff;
            for (let index = values.length - 1; index >= perPixel; index--) values[index] = (values[index] - values[index - perPixel]) & mask;
          }
          rowBytes.push(packSamples(values, bits, littleEndian));
        }
        // PackBits packs each row on its own, as TIFF has it; the others the whole strip or tile.
        const raw = Buffer.concat(rowBytes);
        blocks.push(compression === 'deflate' ? deflateSync(raw) : compression === 'lzw' ? lzwEncode(raw)
          : compression === 'packbits' ? Buffer.concat(rowBytes.map(packBits)) : raw);
      }
  // FillOrder 2 turns the bits of each byte of what is written, as libtiff does.
  return { blocks: image.fillOrder === 2 ? blocks.map(withBitsReversed) : blocks, blockWidth, blockHeight };
}

/** A copy of `bytes` with the bits of each byte in the other order. */
function withBitsReversed(bytes) {
  return Buffer.from(bytes.map(byte => {
    let reversed = 0;
    for (let bit = 0; bit < 8; bit++) if (byte & (1 << bit)) reversed |= 0x80 >> bit;
    return reversed;
  }));
}

const compressionCodes = { none: 1, lzw: 5, jpeg: 7, deflate: 8, packbits: 32773 };

/** An image's spec with its defaults. */
function withDefaults(spec) {
  const samplesPerPixel = spec.samplesPerPixel ?? 3;
  const compression = spec.compression ?? 'none';
  return {
    bitsPerSample: 8, rowsPerStrip: undefined, subfileType: 0, sampleFormat: 1, predictor: false, planar: false, ...spec,
    samplesPerPixel, compression,
    photometric: spec.photometric ?? (compression === 'jpeg' ? 6 : samplesPerPixel >= 3 ? 2 : 1),
  };
}

/**
 * A TIFF file of `pages`, the first page and the others after it, and of `subIfds`, images that the first page's
 * SubIFDs point to, with what the first page's directory says of the photo: its orientation, the camera's make, the
 * date and the place where it was taken (EXIF's DateTimeOriginal and GPS), Photoshop's thumbnail (image resource 1036),
 * its ICC profile, and a thumbnail as EXIF puts one in the IFD1 of a TIFF file, a directory of compression 6 that points
 * to a JPEG and describes no strips.
 * @param {object} file
 * @param {TiffImageSpec[]} file.pages
 * @param {TiffImageSpec[]} [file.subIfds]
 * @param {boolean} [file.littleEndian] true by default; big-endian ("MM") as ImageIO writes.
 * @param {boolean} [file.bigTiff]
 * @param {boolean} [file.valuesBeforeDirectories] Each directory's values that do not fit in it right before it, rather
 *   than right after it, as MicaSense's cameras write them, whose directories come in the order written here too: the
 *   EXIF directory, the GPS directory, then the first page's, after the pixels.
 * @param {number} [file.orientation]
 * @param {string} [file.make] Make, the camera's maker.
 * @param {string} [file.dateTime] As EXIF writes it, "YYYY:MM:DD HH:MM:SS".
 * @param {{ latitude: number, longitude: number }} [file.location]
 * @param {Uint8Array} [file.photoshopThumbnail] A JPEG.
 * @param {Uint8Array} [file.exifThumbnail] A JPEG.
 * @param {Uint8Array} [file.iccProfile] The first page's ICC profile (InterColorProfile), as test-util/icc-profile.mjs
 *   makes one.
 * @param {GeoTiffSpec} [file.geoTiff] GeoTIFF's tags, which place the first page's image, as geoTiffAsGdalWrites()
 *   makes them.
 * @returns {Buffer}
 */
export function tiffFile(file) {
  const littleEndian = file.littleEndian ?? true, big = !!file.bigTiff;
  // Words start at an even offset in TIFF, and at a multiple of 8 in BigTIFF.
  const alignment = big ? 8 : 2;
  const chunks = [];
  let position = 0;
  const pad = () => {
    while (position % alignment) { chunks.push(Buffer.alloc(1)); position++; }
  };
  const append = bytes => {
    pad();
    const at = position;
    chunks.push(Buffer.from(bytes));
    position += bytes.length;
    return at;
  };
  const header = Buffer.alloc(big ? 16 : 8);
  header.write(littleEndian ? 'II' : 'MM', 0, 'latin1');
  const u16 = (buffer, value, at) => littleEndian ? buffer.writeUInt16LE(value, at) : buffer.writeUInt16BE(value, at);
  const u32 = (buffer, value, at) => littleEndian ? buffer.writeUInt32LE(value, at) : buffer.writeUInt32BE(value, at);
  const u64 = (buffer, value, at) => littleEndian ? buffer.writeBigUInt64LE(BigInt(value), at) : buffer.writeBigUInt64BE(BigInt(value), at);
  u16(header, big ? 43 : 42, 2);
  if (big) u16(header, 8, 4);
  append(header);

  const pages = file.pages.map(withDefaults), subIfds = (file.subIfds ?? []).map(withDefaults);
  const pixelsOf = image => {
    if (image.withoutStrips) return null;
    const { blocks, blockWidth, blockHeight } = blocksOf(image, littleEndian);
    return { offsets: blocks.map(block => append(block)), counts: blocks.map(block => block.length), blockWidth, blockHeight };
  };
  const pagePixels = pages.map(pixelsOf), subPixels = subIfds.map(pixelsOf);
  const pageSubs = pages.map((image, index) => index > 0 ? (image.subIfds ?? []).map(withDefaults) : []);
  const pageSubPixels = pageSubs.map(subs => subs.map(pixelsOf));
  const jpegAtOf = image => image.jpegInterchange && append(image.jpegInterchange);
  const pageJpegsAt = pages.map(jpegAtOf), subJpegsAt = subIfds.map(jpegAtOf), pageSubJpegsAt = pageSubs.map(subs => subs.map(jpegAtOf));
  const photoshop = file.photoshopThumbnail && photoshopResources(file.photoshopThumbnail);
  const exifThumbnailAt = file.exifThumbnail && append(file.exifThumbnail);

  /**
   * Writes a directory of `entries`, after what is written, with its values that do not fit in it: right after it, or
   * right before it (file.valuesBeforeDirectories).
   */
  const writeDirectory = entries => {
    entries.sort((a, b) => a.tag - b.tag);
    const countBytes = big ? 8 : 2, entryBytes = big ? 20 : 12, inline = big ? 8 : 4, nextBytes = big ? 8 : 4;
    const size = countBytes + entries.length * entryBytes + nextBytes;
    const encoded = entries.map(entry => {
      const count = entry.type === types.ASCII ? entry.value.length + 1 : entry.values.length;
      const bytes = Buffer.alloc(Math.max(1, count * typeSizes[entry.type]));
      if (entry.type === types.ASCII) bytes.write(entry.value, 0, 'latin1');
      else entry.values.forEach((value, k) => {
        if (entry.type === types.SHORT) u16(bytes, value, k * 2);
        else if (entry.type === types.LONG) u32(bytes, value, k * 4);
        else if (entry.type === types.LONG8) u64(bytes, value, k * 8);
        else if (entry.type === types.DOUBLE) littleEndian ? bytes.writeDoubleLE(value, k * 8) : bytes.writeDoubleBE(value, k * 8);
        else if (entry.type === types.RATIONAL) { u32(bytes, value[0], k * 8); u32(bytes, value[1], k * 8 + 4); }
        else bytes[k] = value;
      });
      return { entry, count, bytes, fits: count * typeSizes[entry.type] <= inline };
    });
    /** Where each value that does not fit in the directory is. */
    const valuesAt = new Map();
    if (file.valuesBeforeDirectories)
      for (const value of encoded.filter(value => !value.fits)) valuesAt.set(value, append(value.bytes));
    pad();
    const start = position;
    const after = file.valuesBeforeDirectories ? [] : encoded.filter(value => !value.fits);
    let nextValueAt = start + size;
    for (const value of after) {
      nextValueAt += (alignment - nextValueAt % alignment) % alignment;
      valuesAt.set(value, nextValueAt);
      nextValueAt += value.bytes.length;
    }
    const directory = Buffer.alloc(size);
    if (big) u64(directory, entries.length, 0); else u16(directory, entries.length, 0);
    encoded.forEach((value, index) => {
      const { entry, count, bytes, fits } = value;
      const at = countBytes + index * entryBytes;
      u16(directory, entry.tag, at);
      u16(directory, entry.type, at + 2);
      if (big) u64(directory, count, at + 4); else u32(directory, count, at + 4);
      const field = at + 4 + (big ? 8 : 4);
      if (fits) bytes.copy(directory, field, 0, count * typeSizes[entry.type]);
      else if (big) u64(directory, valuesAt.get(value), field);
      else u32(directory, valuesAt.get(value), field);
    });
    chunks.push(directory);
    position += size;
    for (const value of after) {
      while (position < valuesAt.get(value)) { chunks.push(Buffer.alloc(1)); position++; }
      chunks.push(value.bytes);
      position += value.bytes.length;
    }
    return { start, nextAt: start + countBytes + entries.length * entryBytes };
  };
  const offsetType = big ? types.LONG8 : types.LONG;
  const imageEntries = (image, pixels) => {
    const entries = [
      { tag: 254, type: types.LONG, values: [image.subfileType] },
      { tag: 256, type: types.LONG, values: [image.width] },
      { tag: 257, type: types.LONG, values: [image.height] },
      { tag: 258, type: types.SHORT, values: Array(image.samplesPerPixel).fill(image.bitsPerSample) },
      { tag: 259, type: types.SHORT, values: [compressionCodes[image.compression]] },
      { tag: 262, type: types.SHORT, values: [image.photometric] },
      { tag: 277, type: types.SHORT, values: [image.samplesPerPixel] },
      { tag: 284, type: types.SHORT, values: [image.planar ? 2 : 1] },
    ];
    if (image.predictor) entries.push({ tag: 317, type: types.SHORT, values: [2] });
    if (image.sampleFormat !== 1) entries.push({ tag: 339, type: types.SHORT, values: Array(image.samplesPerPixel).fill(image.sampleFormat) });
    if (image.colorMap) entries.push({ tag: 320, type: types.SHORT, values: image.colorMap });
    if (image.fillOrder) entries.push({ tag: 266, type: types.SHORT, values: [image.fillOrder] });
    if (!pixels) return entries;
    if (image.tile) {
      entries.push({ tag: 322, type: types.LONG, values: [pixels.blockWidth] }, { tag: 323, type: types.LONG, values: [pixels.blockHeight] },
        { tag: 324, type: offsetType, values: pixels.offsets }, { tag: 325, type: offsetType, values: pixels.counts });
    } else {
      entries.push({ tag: 273, type: offsetType, values: pixels.offsets }, { tag: 278, type: types.LONG, values: [pixels.blockHeight] },
        { tag: 279, type: offsetType, values: pixels.counts });
    }
    return entries;
  };

  /** The entries of the JPEG that the image's directory points to, written at `at`. */
  const jpegEntries = (image, at) => image.jpegInterchange ? [
    { tag: 513, type: types.LONG, values: [at] }, { tag: 514, type: types.LONG, values: [image.jpegInterchange.length] },
  ] : [];
  const subStarts = subIfds.map((image, index) => writeDirectory([...imageEntries(image, subPixels[index]), ...jpegEntries(image, subJpegsAt[index])]).start);
  const pageSubStarts = pageSubs.map((subs, page) => subs.map((image, index) =>
    writeDirectory([...imageEntries(image, pageSubPixels[page][index]), ...jpegEntries(image, pageSubJpegsAt[page][index])]).start));
  const firstExtras = [];
  if (file.orientation) firstExtras.push({ tag: 274, type: types.SHORT, values: [file.orientation] });
  if (file.make) firstExtras.push({ tag: 0x010f, type: types.ASCII, value: file.make });
  if (photoshop) firstExtras.push({ tag: 34377, type: types.UNDEFINED, values: [...photoshop] });
  if (file.iccProfile) firstExtras.push({ tag: 34675, type: types.UNDEFINED, values: [...file.iccProfile] });
  if (subStarts.length) firstExtras.push({ tag: 330, type: offsetType, values: subStarts });
  if (file.dateTime) {
    const exif = writeDirectory([{ tag: 0x9003, type: types.ASCII, value: file.dateTime }]);
    firstExtras.push({ tag: 0x8769, type: offsetType, values: [exif.start] });
  }
  if (file.location) {
    const { latitude, longitude } = file.location;
    const rationals = value => {
      const bytes = Buffer.alloc(24);
      writeDegreesMinutesSeconds(bytes, 0, Math.abs(value));
      return [0, 1, 2].map(k => [bytes.readUInt32LE(k * 8), bytes.readUInt32LE(k * 8 + 4)]);
    };
    const gps = writeDirectory([
      { tag: 1, type: types.ASCII, value: latitude >= 0 ? 'N' : 'S' },
      { tag: 2, type: types.RATIONAL, values: rationals(latitude) },
      { tag: 3, type: types.ASCII, value: longitude >= 0 ? 'E' : 'W' },
      { tag: 4, type: types.RATIONAL, values: rationals(longitude) },
    ]);
    firstExtras.push({ tag: 0x8825, type: offsetType, values: [gps.start] });
  }
  if (file.geoTiff) firstExtras.push(...geoTiffEntries(file.geoTiff));
  const pageSubEntries = index => pageSubStarts[index].length ? [{ tag: 330, type: offsetType, values: pageSubStarts[index] }] : [];
  const directories = pages.map((image, index) => writeDirectory([...imageEntries(image, pagePixels[index]), ...jpegEntries(image, pageJpegsAt[index]),
    ...pageSubEntries(index), ...(index === 0 ? firstExtras : [])]));
  if (file.exifThumbnail) {
    directories.push(writeDirectory([
      { tag: 259, type: types.SHORT, values: [6] },
      { tag: 513, type: types.LONG, values: [exifThumbnailAt] },
      { tag: 514, type: types.LONG, values: [file.exifThumbnail.length] },
    ]));
  }

  const bytes = Buffer.concat(chunks);
  const link = (at, value) => big ? u64(bytes, value, at) : u32(bytes, value, at);
  link(big ? 8 : 4, directories[0].start);
  directories.forEach((directory, index) => link(directory.nextAt, index + 1 < directories.length ? directories[index + 1].start : 0));
  return bytes;
}

/**
 * GeoTIFF's key directory of `keys`, in ascending order of their IDs, with their values in GeoDoubleParams and
 * GeoAsciiParams, a text ended by '|' as GDAL writes it: the values of the tags 34735, 34736 and 34737.
 * @param {GeoTiffSpec['keys']} keys
 * @returns {{ keyDirectory: number[], doubleParams: number[], asciiParams: string }}
 */
export function geoKeyDirectoryOf(keys) {
  const keyDirectory = [1, 1, 0, keys.length], doubleParams = [];
  let asciiParams = '';
  for (const [id, value] of [...keys].sort((a, b) => a[0] - b[0])) {
    if (typeof value === 'number') {
      keyDirectory.push(id, 0, 1, value);
    } else if (typeof value === 'string') {
      keyDirectory.push(id, 34737, value.length + 1, asciiParams.length);
      asciiParams += `${value}|`;
    } else {
      keyDirectory.push(id, 34736, value.length, doubleParams.length);
      doubleParams.push(...value);
    }
  }
  return { keyDirectory, doubleParams, asciiParams };
}

/**
 * The entries of GeoTIFF's tags of `geoTiff`.
 * @param {GeoTiffSpec} geoTiff
 */
function geoTiffEntries(geoTiff) {
  const { keyDirectory, doubleParams, asciiParams } = geoKeyDirectoryOf(geoTiff.keys);
  const entries = [{ tag: 34735, type: types.SHORT, values: keyDirectory }];
  if (geoTiff.pixelScale) entries.push({ tag: 33550, type: types.DOUBLE, values: geoTiff.pixelScale });
  if (geoTiff.tiepoints) entries.push({ tag: 33922, type: types.DOUBLE, values: geoTiff.tiepoints });
  if (geoTiff.transformation) entries.push({ tag: 34264, type: types.DOUBLE, values: geoTiff.transformation });
  if (doubleParams.length) entries.push({ tag: 34736, type: types.DOUBLE, values: doubleParams });
  if (asciiParams) entries.push({ tag: 34737, type: types.ASCII, value: asciiParams });
  return entries;
}

/**
 * GeoTIFF's tags of an image as GDAL 3.9 writes them for EPSG's coordinate system `epsg`: projected, as UTM, unless
 * `geographic`, in degrees, with the semi-major axis and the inverse flattening of WGS 84; the image's upper-left corner
 * at `x`, `y` of it, and its pixels `pixelSize` of it wide and high, of PixelIsArea.
 * @param {object} spec
 * @param {number} spec.epsg
 * @param {boolean} [spec.geographic]
 * @param {number} spec.x
 * @param {number} spec.y
 * @param {number} spec.pixelSize
 * @param {string} [spec.citation] The name of the coordinate system, as "WGS 84 / UTM zone 53N".
 * @returns {GeoTiffSpec}
 */
export function geoTiffAsGdalWrites({ epsg, geographic = false, x, y, pixelSize, citation = 'WGS 84' }) {
  const keys = geographic
    ? [[1024, 2], [1025, 1], [2048, epsg], [2049, citation], [2054, 9102], [2057, [6378137]], [2059, [298.257223563]]]
    : [[1024, 1], [1025, 1], [1026, citation], [2049, citation.split(' / ')[0]], [2054, 9102], [3072, epsg], [3076, 9001]];
  return { pixelScale: [pixelSize, pixelSize, 0], tiepoints: [0, 0, 0, x, y, 0], keys };
}

/** Photoshop's image resources, as tag 34377 holds them: one of no use here, then its thumbnail, resource 1036. */
function photoshopResources(jpeg) {
  const resource = (id, data) => {
    const head = Buffer.alloc(12);
    head.write('8BIM', 0, 'latin1');
    head.writeUInt16BE(id, 4);
    // An empty name, a Pascal string padded to an even length, then the size of the data.
    head.writeUInt32BE(data.length, 8);
    return Buffer.concat([head, data, Buffer.alloc(data.length & 1)]);
  };
  // Format 1 (JFIF), the size, the bytes of a row of 24 bits padded to 4, their total, the JPEG's size, 24 bits, 1 plane.
  const { width, height } = jpegFrameSizeOf(jpeg);
  const rowBytes = Math.ceil(width * 24 / 32) * 4;
  const header = Buffer.alloc(28);
  header.writeUInt32BE(1, 0);
  header.writeUInt32BE(width, 4);
  header.writeUInt32BE(height, 8);
  header.writeUInt32BE(rowBytes, 12);
  header.writeUInt32BE(rowBytes * height, 16);
  header.writeUInt32BE(jpeg.length, 20);
  header.writeUInt16BE(24, 24);
  header.writeUInt16BE(1, 26);
  return Buffer.concat([resource(1005, Buffer.alloc(16)), resource(1036, Buffer.concat([header, Buffer.from(jpeg)]))]);
}

/** The size in a JPEG's start of frame. */
function jpegFrameSizeOf(jpeg) {
  const bytes = Buffer.from(jpeg);
  for (let at = 2; at + 9 < bytes.length; at += 2 + bytes.readUInt16BE(at + 2)) {
    if (bytes[at + 1] >= 0xc0 && bytes[at + 1] <= 0xc2)
      return { height: bytes.readUInt16BE(at + 5), width: bytes.readUInt16BE(at + 7) };
  }
  throw new Error('The JPEG has no start of frame.');
}

/**
 * An image as a band of a multispectral camera of a drone, smaller than MicaSense's of 1280 × 960: grey of 16 bits, of
 * 150 KB, so that the directories after it are past the first 64 KB of the file, which exifr reads first.
 * @returns {TiffImageSpec}
 */
export function multispectralBand() {
  return { width: 320, height: 240, samplesPerPixel: 1, bitsPerSample: 16, rowsPerStrip: 24, samples: (x, y) => [(x * 97 + y * 31) & 0xffff] };
}

/** A JPEG of `width` × `height` of one color, as a thumbnail that a TIFF file holds. */
export function jpegOfColor(width, height, [red, green, blue]) {
  const rgba = Buffer.alloc(width * height * 4);
  for (let index = 0; index < width * height; index++) rgba.set([red, green, blue, 255], index * 4);
  return Buffer.from(jpegJs.encode({ data: rgba, width, height }, 90).data);
}

/**
 * The image of a JPEG, as jpeg-js decodes it, for a TIFF file of a photo: its width, its height and its pixels' RGB.
 * @returns {TiffImageSpec}
 */
export function imageOfJpeg(jpeg) {
  const { width, height, data } = jpegJs.decode(jpeg, { useTArray: true });
  return { width, height, samples: (x, y) => [...data.subarray(4 * (y * width + x), 4 * (y * width + x) + 3)] };
}
