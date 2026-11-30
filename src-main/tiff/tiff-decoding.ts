import { inflateRawSync, inflateSync } from 'node:zlib';
import UTIF from 'utif2';
import type { TiffImage } from './tiff-file.js';

// TL;DR: Decodes an image of a TIFF file (tiff-file.ts) to RGBA of at most `longerSide` pixels on its longer side, a
// strip or a tile at a time, each added to a box filter as it comes: the memory is one strip or tile and the thumbnail,
// whatever the size of the image. It runs in a utility process (tiff-thumbnail-worker.ts).
// Details:
// - Deflate is node:zlib's, native; LZW, PackBits and JPEG are UTIF2's, which Jimp depends on too. Only those of its
//   functions are taken, not UTIF.decode() and toRGBA8(): they take the whole file and the whole image, 2 GB for a
//   GeoTIFF of 305 megapixels, and toRGBA8() throws for CMYK outside a page, as it reads `window`.
// - On an Apple M5 with other work running (load average 30): 0.2 to 0.8 s of CPU for 12 megapixels, LZW 0.56 and
//   JPEG 0.8; 0.1 to 0.2 s for a band of a drone's camera; 4.4 s for 305 megapixels of Deflate in tiles; 100 to 260 MB
//   for the process, against 1 to 2 GB to decode the image whole (docs/tasks/20261201_tiff-thumbnails/STATUS.md).
// - A band of more than 8 bits, as a drone's camera of heat or of light out of sight writes, holds its values in a
//   narrow range, 7,647 to 7,907 of 65,535 in a photo of a field, which shows as one grey. It is stretched from its
//   1st to its 99th percentile, as the owner chose. A photo of RGB in 16 bits, as Lightroom exports, is not.

/** UTIF2's codecs that the decoder takes, which its type declarations leave out (utif2 4.1.0). */
interface UtifCodecs {
  /** Writes the decoded bytes into `target` from `targetOffset`, ignoring what would not fit. */
  _decodeLZW(data: Uint8Array, offset: number, length: number, target: Uint8Array, targetOffset: number, initialBits: number): number;
  /** Takes `offset` and `targetOffset` in the buffers of `data` and `target`, not in the arrays themselves. */
  _decodePackBits(data: Uint8Array, offset: number, length: number, target: Uint8Array, targetOffset: number): number;
  /** Writes RGB, 3 bytes for each pixel of the JPEG's frame, a grey one as well. */
  _decodeNewJPEG(image: Record<string, unknown>, data: Uint8Array, offset: number, length: number, target: Uint8Array, targetOffset: number): void;
}
const codecs = (UTIF as unknown as { decode: UtifCodecs }).decode;

/** Reads `length` bytes of the file from `offset`, all of them, or rejects. */
export type ReadPart = (offset: number, length: number) => Promise<Uint8Array>;

/** An image decoded and scaled down, as RGBA. */
export interface DecodedTiffImage {
  readonly width: number;
  readonly height: number;
  readonly rgba: Uint8Array;
}

/**
 * The most bytes of a strip or a tile decompressed whole, which a broken file could claim more of. A strip without
 * compression is read a part at a time instead, as a file may hold its whole image in one, of any size.
 */
const maxBlockBytes = 256 * 1024 * 1024;
/** How much of a strip without compression is read at a time. */
const uncompressedChunkBytes = 8 * 1024 * 1024;

/** Sums of the pixels that fall in each pixel of the scaled-down image, by channel. */
class BoxFilter {
  public readonly outWidth: number;
  public readonly outHeight: number;
  public readonly sums: Float64Array;
  /** For each column of the image, where its pixel of the scaled-down image is in a row of the sums. */
  public readonly columnAt: Int32Array;
  /** For each row of the image, where its row of the scaled-down image starts in the sums. */
  public readonly rowAt: Int32Array;
  private readonly columnCounts: Uint32Array;
  private readonly rowCounts: Uint32Array;

  public constructor(width: number, height: number, public readonly channels: number, longerSide: number) {
    const scale = Math.min(1, longerSide / Math.max(width, height));
    this.outWidth = Math.max(1, Math.round(width * scale));
    this.outHeight = Math.max(1, Math.round(height * scale));
    this.sums = new Float64Array(this.outWidth * this.outHeight * channels);
    this.columnAt = new Int32Array(width);
    this.columnCounts = new Uint32Array(this.outWidth);
    for (let x = 0; x < width; x++) {
      const column = Math.min(this.outWidth - 1, Math.floor(x * this.outWidth / width));
      this.columnAt[x] = column * channels;
      this.columnCounts[column]++;
    }
    this.rowAt = new Int32Array(height);
    this.rowCounts = new Uint32Array(this.outHeight);
    for (let y = 0; y < height; y++) {
      const row = Math.min(this.outHeight - 1, Math.floor(y * this.outHeight / height));
      this.rowAt[y] = row * this.outWidth * channels;
      this.rowCounts[row]++;
    }
  }

  /** The average of each channel of each pixel of the scaled-down image. */
  public averages(): Float64Array {
    const averages = new Float64Array(this.sums.length);
    for (let row = 0; row < this.outHeight; row++)
      for (let column = 0; column < this.outWidth; column++) {
        const count = this.rowCounts[row] * this.columnCounts[column] || 1;
        const at = (row * this.outWidth + column) * this.channels;
        for (let channel = 0; channel < this.channels; channel++)
          averages[at + channel] = this.sums[at + channel] / count;
      }
    return averages;
  }
}

/** How the samples of a pixel become the channels of the box filter. */
type Coding = 'rgb' | 'grey' | 'palette' | 'cmyk' | 'plane';

/** The geometry of the image's strips or tiles, decompressed. */
interface Blocks {
  readonly across: number;
  readonly down: number;
  readonly planes: number;
  /** The samples of a pixel in a block: 1 in a plane of its own, 3 for JPEG, which comes out as RGB. */
  readonly samples: number;
  readonly bits: number;
  readonly rowBytes: number;
  readonly bytes: number;
}

/** Whether the image's strips have no compression, which are read a part at a time. */
const isInUncompressedStrips = (image: TiffImage) => image.compression === 1 && !image.tiled;

function blocksOf(image: TiffImage): Blocks {
  const { width, height, blockWidth, blockHeight, planar, compression, samplesPerPixel, bitsPerSample } = image;
  const samples = planar === 2 ? 1 : compression === 7 ? 3 : samplesPerPixel;
  const bits = compression === 7 ? 8 : bitsPerSample;
  const rowBytes = Math.ceil(blockWidth * samples * bits / 8);
  const blocks = {
    across: image.tiled ? Math.ceil(width / blockWidth) : 1, down: Math.ceil(height / blockHeight),
    planes: planar === 2 ? samplesPerPixel : 1, samples, bits, rowBytes, bytes: rowBytes * blockHeight,
  };
  const largestRead = isInUncompressedStrips(image) ? rowBytes : blocks.bytes;
  if (largestRead > maxBlockBytes || blocks.across * blocks.down * blocks.planes > image.offsets.length)
    throw new Error(`The image's strips or tiles are not as its directory says (${blocks.bytes} bytes each).`);
  return blocks;
}

/** Decompresses a strip or a tile into `block`, which has a buffer of its own; zeros where the data end early. */
function decompress(image: TiffImage, data: Uint8Array, block: Uint8Array): void {
  block.fill(0);
  switch (image.compression) {
    case 1:
      block.set(data.subarray(0, block.length));
      return;
    case 8: case 32946: {
      const options = { maxOutputLength: Math.max(2 * block.length, 1024) };
      let inflated: Buffer;
      try {
        inflated = inflateSync(data, options);
      } catch {
        inflated = inflateRawSync(data, options);
      }
      block.set(inflated.subarray(0, block.length));
      return;
    }
    case 5:
      codecs._decodeLZW(data, 0, data.length, block, 0, 8);
      return;
    case 32773:
      codecs._decodePackBits(data, data.byteOffset, data.length, block, block.byteOffset);
      return;
    case 7:
      codecs._decodeNewJPEG({ t347: image.jpegTables, t262: [image.photometric], t259: [7], t258: [8, 8, 8] },
        data, 0, data.length, block, 0);
      return;
  }
  throw new Error(`Compression ${image.compression} is not decoded.`);
}

/** Turns the 16-bit samples of a big-endian file into this computer's order, little-endian, in place. */
function swapBytes(block: Uint8Array): void {
  for (let at = 0; at + 1 < block.length; at += 2) {
    const first = block[at];
    block[at] = block[at + 1];
    block[at + 1] = first;
  }
}

/** Undoes horizontal differencing (Predictor 2) of the rows of a block, in place. */
function undoPredictor(block: Uint8Array, blocks: Blocks, blockWidth: number, rows: number): void {
  const step = blocks.samples;
  if (blocks.bits === 16) {
    const samples = new Uint16Array(block.buffer, block.byteOffset, block.length >> 1);
    const perRow = blocks.rowBytes >> 1;
    for (let row = 0; row < rows; row++)
      for (let at = row * perRow + step, end = row * perRow + blockWidth * step; at < end; at++)
        samples[at] = samples[at] + samples[at - step];
  } else {
    for (let row = 0; row < rows; row++)
      for (let at = row * blocks.rowBytes + step, end = row * blocks.rowBytes + blockWidth * step; at < end; at++)
        block[at] = block[at] + block[at - step];
  }
}

/** Reads `count` samples of `bits` bits of a row of a block, from its byte `rowStart`, into `values`, as numbers. */
function readSamples(block: Uint8Array, block16: Uint16Array, rowStart: number, count: number, bits: number,
                     signed: boolean, values: Float64Array): void {
  switch (bits) {
    case 8:
      for (let index = 0; index < count; index++) {
        const value = block[rowStart + index];
        values[index] = signed && value >= 128 ? value - 256 : value;
      }
      return;
    case 16: {
      const start = rowStart >> 1;
      for (let index = 0; index < count; index++) {
        const value = block16[start + index];
        values[index] = signed && value >= 32768 ? value - 65536 : value;
      }
      return;
    }
    case 12:
      for (let index = 0; index < count; index++) {
        const bit = index * 12, at = rowStart + (bit >> 3);
        const value = (bit & 7) === 0 ? (block[at] << 4) | (block[at + 1] >> 4) : ((block[at] & 15) << 8) | block[at + 1];
        values[index] = signed && value >= 2048 ? value - 4096 : value;
      }
      return;
    default: // 1, 2 and 4 bits, the first in the highest bits of a byte.
      for (let index = 0; index < count; index++) {
        const bit = index * bits;
        values[index] = (block[rowStart + (bit >> 3)] >> (8 - bits - (bit & 7))) & ((1 << bits) - 1);
      }
  }
}

/**
 * The image of a TIFF file decoded to RGBA of at most `longerSide` pixels on its longer side, its pixels as the file
 * stores them, not turned as its orientation says; rejects for one that tiff-file.ts's isDecodable() does not take,
 * or whose data are broken.
 */
export async function decodeTiffImage(read: ReadPart, image: TiffImage, littleEndian: boolean, longerSide: number): Promise<DecodedTiffImage> {
  const { width, height, blockWidth, blockHeight, photometric, compression, samplesPerPixel } = image;
  const blocks = blocksOf(image);
  const coding: Coding = compression === 7 ? (photometric === 1 ? 'grey' : 'rgb')
    : photometric === 2 ? (image.planar === 2 ? 'plane' : 'rgb') : photometric === 3 ? 'palette' : photometric === 5 ? 'cmyk' : 'grey';
  const channels = coding === 'grey' ? 1 : 3;
  const box = new BoxFilter(width, height, channels, longerSide);
  const { sums, columnAt, rowAt } = box;
  const maxValue = 2 ** blocks.bits - 1;
  const signed = image.sampleFormat === 2;
  const whiteIsZero = photometric === 0;
  const colorMap = image.colorMap;
  // A strip without compression is read into a buffer of one part of it (isInUncompressedStrips).
  const chunkRows = Math.max(1, Math.floor(uncompressedChunkBytes / blocks.rowBytes));
  const block = new Uint8Array(isInUncompressedStrips(image) ? Math.min(blocks.bytes, chunkRows * blocks.rowBytes) : blocks.bytes);
  const block16 = new Uint16Array(block.buffer, 0, block.length >> 1);
  const values = new Float64Array(blockWidth * blocks.samples);
  /** Adds `columns` pixels of a row of the block, from its byte `rowStart`, as row `y` of the image from column `x0`. */
  const addRow = (rowStart: number, y: number, x0: number, columns: number, plane: number) => {
    const row = rowAt[y], step = blocks.samples;
    if (blocks.bits === 8 && !signed && (coding === 'rgb' || (coding === 'grey' && !whiteIsZero))) {
      // The most common: 8-bit RGB or grey, added as they are.
      for (let x = 0, at = rowStart; x < columns; x++, at += step) {
        const sum = row + columnAt[x0 + x];
        sums[sum] += block[at];
        if (channels === 3) {
          sums[sum + 1] += block[at + 1];
          sums[sum + 2] += block[at + 2];
        }
      }
      return;
    }
    readSamples(block, block16, rowStart, columns * step, blocks.bits, signed, values);
    for (let x = 0, at = 0; x < columns; x++, at += step) {
      const sum = row + columnAt[x0 + x];
      switch (coding) {
        case 'grey':
          sums[sum] += whiteIsZero ? maxValue - values[at] : values[at];
          break;
        case 'rgb':
          sums[sum] += values[at] * 255 / maxValue;
          sums[sum + 1] += values[at + 1] * 255 / maxValue;
          sums[sum + 2] += values[at + 2] * 255 / maxValue;
          break;
        case 'plane':
          if (plane < 3)
            sums[sum + plane] += values[at] * 255 / maxValue;
          break;
        case 'palette': {
          const index = values[at], entries = 1 << blocks.bits;
          sums[sum] += colorMap[index] / 257;
          sums[sum + 1] += colorMap[entries + index] / 257;
          sums[sum + 2] += colorMap[2 * entries + index] / 257;
          break;
        }
        case 'cmyk': {
          // Without the ink's profile: the colors are near, a little more of cyan in a blue sky.
          const black = 1 - values[at + 3] / maxValue;
          sums[sum] += (1 - values[at] / maxValue) * black * 255;
          sums[sum + 1] += (1 - values[at + 1] / maxValue) * black * 255;
          sums[sum + 2] += (1 - values[at + 2] / maxValue) * black * 255;
          break;
        }
      }
    }
  };

  for (let blockRow = 0; blockRow < blocks.down; blockRow++) {
    const y0 = blockRow * blockHeight;
    const rows = Math.min(blockHeight, height - y0);
    for (let plane = 0; plane < blocks.planes; plane++)
      for (let blockColumn = 0; blockColumn < blocks.across; blockColumn++) {
        const index = (plane * blocks.down + blockRow) * blocks.across + blockColumn;
        const x0 = blockColumn * blockWidth, columns = Math.min(blockWidth, width - x0);
        if (isInUncompressedStrips(image)) {
          // A part at a time, within the bytes that the strip is said to have: zeros past them, as of a strip that the
          // file leaves out (a size of 0), rather than what the file holds after it.
          const stripBytes = image.byteCounts[index];
          for (let done = 0; done < rows; done += chunkRows) {
            const count = Math.min(chunkRows, rows - done);
            const start = done * blocks.rowBytes;
            const length = Math.max(0, Math.min(count * blocks.rowBytes, stripBytes - start));
            block.fill(0);
            if (length > 0)
              block.set(await read(image.offsets[index] + start, length));
            if (blocks.bits === 16 && !littleEndian)
              swapBytes(block.subarray(0, count * blocks.rowBytes));
            for (let row = 0; row < count; row++)
              addRow(row * blocks.rowBytes, y0 + done + row, x0, columns, plane);
          }
          continue;
        }
        if (image.byteCounts[index] > 2 * maxBlockBytes)
          throw new Error(`A strip or a tile says that it has ${image.byteCounts[index]} bytes.`);
        // GDAL leaves out a tile of nothing but zeros, as of the edge of a map, with an offset and a size of 0.
        if (image.byteCounts[index] === 0)
          block.fill(0);
        else
          decompress(image, await read(image.offsets[index], image.byteCounts[index]), block);
        if (blocks.bits === 16 && !littleEndian && compression !== 7)
          swapBytes(block);
        if (image.predictor === 2)
          undoPredictor(block, blocks, blockWidth, rows);
        for (let row = 0; row < rows; row++)
          addRow(row * blocks.rowBytes, y0 + row, x0, columns, plane);
      }
  }
  return { width: box.outWidth, height: box.outHeight, rgba: toRgba(box, coding, maxValue, blocks.bits, signed) };
}

/**
 * The 1st and the 99th percentile of the averages of a band, as its values are spread; the values are integers of
 * `bits` bits, or of a signed range of as many.
 */
function stretchRange(averages: Float64Array, bits: number, signed: boolean): [number, number] {
  const offset = signed ? 2 ** (bits - 1) : 0;
  const histogram = new Uint32Array(2 ** bits);
  for (const value of averages)
    histogram[Math.min(histogram.length - 1, Math.max(0, Math.round(value + offset)))]++;
  const percentile = (fraction: number) => {
    const target = fraction * averages.length;
    let seen = 0;
    for (let value = 0; value < histogram.length; value++) {
      seen += histogram[value];
      if (seen > target)
        return value - offset;
    }
    return histogram.length - 1 - offset;
  };
  const low = percentile(0.01), high = percentile(0.99);
  return [low, high > low ? high : low + 1];
}

function toRgba(box: BoxFilter, coding: Coding, maxValue: number, bits: number, signed: boolean): Uint8Array {
  const averages = box.averages();
  const pixels = box.outWidth * box.outHeight;
  const rgba = new Uint8Array(pixels * 4);
  if (coding === 'grey') {
    const [low, high] = bits > 8 ? stretchRange(averages, bits, signed) : [signed ? -128 : 0, signed ? 127 : maxValue];
    const scale = 255 / (high - low);
    for (let pixel = 0; pixel < pixels; pixel++) {
      const grey = Math.max(0, Math.min(255, Math.round((averages[pixel] - low) * scale)));
      rgba[pixel * 4] = rgba[pixel * 4 + 1] = rgba[pixel * 4 + 2] = grey;
      rgba[pixel * 4 + 3] = 255;
    }
    return rgba;
  }
  for (let pixel = 0; pixel < pixels; pixel++) {
    rgba[pixel * 4] = Math.round(averages[pixel * 3]);
    rgba[pixel * 4 + 1] = Math.round(averages[pixel * 3 + 1]);
    rgba[pixel * 4 + 2] = Math.round(averages[pixel * 3 + 2]);
    rgba[pixel * 4 + 3] = 255;
  }
  return rgba;
}
