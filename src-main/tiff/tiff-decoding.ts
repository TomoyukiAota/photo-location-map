import { inflateRawSync, inflateSync } from 'node:zlib';
import UTIF from 'utif2';
import type { SrgbConversion } from './icc-conversion.js';
import { blocksOf, isInUncompressedStrips, maxBlockBytes, type TiffBlocks, type TiffImage } from './tiff-file.js';

// TL;DR: Decodes an image of a TIFF file (tiff-file.ts) to RGBA of at most `longerSide` pixels on its longer side, a
// strip or a tile at a time, each added to a box filter as it comes: the memory is one strip or tile and the thumbnail,
// whatever the size of the image. It runs in a utility process (tiff-thumbnail-worker.ts), which gives the conversion of
// the file's ICC profile where it is of CMYK or grey (icc-conversion.ts).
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

/** How much of a strip without compression is read at a time. */
const uncompressedChunkBytes = 8 * 1024 * 1024;
/**
 * How many pixels of a row are read into numbers at a time, other than of 8-bit RGB and grey, which are added as they
 * are: so that the numbers of a strip millions of pixels wide do not take gigabytes. A multiple of 8, so that each part
 * starts at a byte, whatever the bits of a sample.
 */
const segmentColumns = 65_536;

/**
 * Sums of the pixels that fall in each pixel of the scaled-down image, by channel: column x of the image falls in
 * column floor(x × outWidth / width) of the scaled-down image, and its rows likewise. Its memory is that of the
 * scaled-down image, whatever the size of the image: a table of the image's rows would take 200 MB for one of
 * 1 × 50,000,000 pixels.
 */
class BoxFilter {
  public readonly outWidth: number;
  public readonly outHeight: number;
  public readonly sums: Float64Array;
  private readonly columnCounts: Uint32Array;
  private readonly rowCounts: Uint32Array;

  public constructor(private readonly width: number, private readonly height: number, public readonly channels: number,
                     longerSide: number) {
    const scale = Math.min(1, longerSide / Math.max(width, height));
    this.outWidth = Math.max(1, Math.round(width * scale));
    this.outHeight = Math.max(1, Math.round(height * scale));
    this.sums = new Float64Array(this.outWidth * this.outHeight * channels);
    this.columnCounts = countsOf(width, this.outWidth);
    this.rowCounts = countsOf(height, this.outHeight);
  }

  /** Where row `y` of the image is added in the sums: the start of its row of the scaled-down image. */
  public rowStart(y: number): number {
    return Math.floor(y * this.outHeight / this.height) * this.outWidth * this.channels;
  }

  /** The column of the scaled-down image that column `x` of the image falls in. */
  public columnOf(x: number): number {
    return Math.floor(x * this.outWidth / this.width);
  }

  /** The first column of the image past those that fall in `column` of the scaled-down image. */
  public columnEnd(column: number): number {
    return firstOf(column + 1, this.width, this.outWidth);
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

/**
 * The first of `size` pixels along a side that falls in pixel `index` of the `outSize` of the scaled-down image: the
 * smallest p with floor(p × outSize / size) ≥ index. Exact, as the products stay below 2^53: an image has at most
 * 500 million pixels, and a thumbnail at most 2,000 on a side.
 */
const firstOf = (index: number, size: number, outSize: number) => Math.ceil(index * size / outSize);

/** How many of `size` pixels along a side fall in each of the `outSize` pixels of the scaled-down image: one or more. */
function countsOf(size: number, outSize: number): Uint32Array {
  const counts = new Uint32Array(outSize);
  for (let index = 0; index < outSize; index++)
    counts[index] = firstOf(index + 1, size, outSize) - firstOf(index, size, outSize);
  return counts;
}

/**
 * How the samples of a pixel become the channels of the box filter. CMYK's become RGB without the ink's profile; or,
 * where the file's profile is applied, are added as they are, 4 inks, which toRgba converts through it.
 * TL;DR: Through the profile, the inks are averaged and each pixel of the thumbnail converted, as converting each pixel
 * of the image would take about 1.6 s for 12 megapixels (icc-conversion.ts).
 * Details: Without the profile, each pixel of the image is converted, then the colors averaged, as before profiles were
 * applied: a pixel of cyan and one of black make a dark cyan, (0, 128, 128), where their inks averaged would make
 * (64, 128, 128).
 */
type Coding = 'rgb' | 'grey' | 'palette' | 'cmyk' | 'inks' | 'plane';

function codingOf({ compression, photometric, planar }: TiffImage): Coding {
  if (compression === 7)
    return photometric === 1 ? 'grey' : 'rgb';
  return photometric === 2 ? (planar === 2 ? 'plane' : 'rgb') : photometric === 3 ? 'palette' : photometric === 5 ? 'cmyk' : 'grey';
}

/**
 * The colors of an ICC profile that describes the samples that the decoding gives of the image, as its header names
 * them: 'RGB ' of RGB, a palette and JPEG; 'CMYK'; 'GRAY' of grey of 8 bits or fewer, unsigned. None of a band of more
 * bits, or signed, whose values are stretched (stretchRange) or moved, and no longer the file's.
 */
export function profileColorSpaceOf(image: TiffImage): 'RGB ' | 'CMYK' | 'GRAY' | undefined {
  switch (codingOf(image)) {
    case 'rgb': case 'plane': case 'palette': return 'RGB ';
    case 'cmyk': return 'CMYK';
    default: return image.bitsPerSample <= 8 && image.sampleFormat !== 2 ? 'GRAY' : undefined;
  }
}

/** Each byte with its bits in the other order. */
const reversedBits = Uint8Array.from({ length: 256 }, (_, byte) => {
  let reversed = 0;
  for (let bit = 0; bit < 8; bit++)
    if (byte & (1 << bit))
      reversed |= 0x80 >> bit;
  return reversed;
});

/**
 * A copy of `data` with the bits of each byte in the other order: of the strips or tiles of an image of FillOrder 2,
 * which have them from the lowest, turned before anything else, compressed or not, as libtiff does.
 */
function withBitsReversed(data: Uint8Array): Uint8Array {
  const reversed = new Uint8Array(data.length);
  for (let at = 0; at < data.length; at++)
    reversed[at] = reversedBits[data[at]];
  return reversed;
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
function undoPredictor(block: Uint8Array, blocks: TiffBlocks, blockWidth: number, rows: number): void {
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
    default: { // 1, 2 and 4 bits, the first in the highest bits of a byte.
      const half = 1 << (bits - 1);
      for (let index = 0; index < count; index++) {
        const bit = index * bits;
        const value = (block[rowStart + (bit >> 3)] >> (8 - bits - (bit & 7))) & ((1 << bits) - 1);
        values[index] = signed && value >= half ? value - 2 * half : value;
      }
    }
  }
}

/**
 * The image of a TIFF file decoded to RGBA of at most `longerSide` pixels on its longer side, its pixels as the file
 * stores them, not turned as its orientation says; rejects for one that tiff-file.ts's isDecodable() does not take,
 * or whose data are broken. Of CMYK and grey, in the colors of `conversion` where it is of theirs
 * (profileColorSpaceOf), of the file's ICC profile; otherwise CMYK's inks without the ink's profile, a little more of
 * cyan in a blue sky than other apps show, and grey as it is. RGB as it is, whose profile the page applies.
 */
export async function decodeTiffImage(read: ReadPart, image: TiffImage, littleEndian: boolean, longerSide: number,
                                      conversion?: SrgbConversion): Promise<DecodedTiffImage> {
  const { width, height, blockWidth, blockHeight, photometric, compression } = image;
  const blocks = blocksOf(image);
  if (!blocks)
    throw new Error(`The image's strips or tiles are not as its directory says, or one is larger than ${maxBlockBytes} bytes.`);
  // The conversion of the file's profile, where it is of the image's colors.
  const applied = conversion?.colorSpace === profileColorSpaceOf(image) ? conversion : undefined;
  const coding: Coding = codingOf(image) === 'cmyk' && applied ? 'inks' : codingOf(image);
  const channels = coding === 'grey' ? 1 : coding === 'inks' ? 4 : 3;
  const box = new BoxFilter(width, height, channels, longerSide);
  const { sums } = box;
  const maxValue = 2 ** blocks.bits - 1;
  const signed = image.sampleFormat === 2;
  const whiteIsZero = photometric === 0;
  const colorMap = image.colorMap;
  // A strip without compression is read into a buffer of one part of it (isInUncompressedStrips).
  const chunkRows = Math.max(1, Math.floor(uncompressedChunkBytes / blocks.rowBytes));
  const block = new Uint8Array(isInUncompressedStrips(image) ? Math.min(blocks.bytes, chunkRows * blocks.rowBytes) : blocks.bytes);
  const block16 = new Uint16Array(block.buffer, 0, block.length >> 1);
  const values = new Float64Array(Math.min(blockWidth, segmentColumns) * blocks.samples);
  /** Adds `columns` pixels of a row of the block, from its byte `rowStart`, as row `y` of the image from column `x0`. */
  const addRow = (rowStart: number, y: number, x0: number, columns: number, plane: number) => {
    const step = blocks.samples, end = x0 + columns;
    // The column of the scaled-down image that the pixel falls in, where it is in the sums, and the column of the image
    // that falls in the next one.
    let column = box.columnOf(x0), sum = box.rowStart(y) + column * channels, next = box.columnEnd(column);
    if (blocks.bits === 8 && !signed && (coding === 'rgb' || (coding === 'grey' && !whiteIsZero))) {
      // The most common: 8-bit RGB or grey, added as they are.
      for (let x = x0, at = rowStart; x < end; x++, at += step) {
        if (x >= next) {
          next = box.columnEnd(++column);
          sum += channels;
        }
        sums[sum] += block[at];
        if (channels === 3) {
          sums[sum + 1] += block[at + 1];
          sums[sum + 2] += block[at + 2];
        }
      }
      return;
    }
    for (let start = x0; start < end; start += segmentColumns) {
      const count = Math.min(segmentColumns, end - start);
      readSamples(block, block16, rowStart + (start - x0) * step * blocks.bits / 8, count * step, blocks.bits, signed, values);
      for (let x = start, at = 0; x < start + count; x++, at += step) {
        if (x >= next) {
          next = box.columnEnd(++column);
          sum += channels;
        }
        switch (coding) {
          case 'grey':
            // A signed sample is turned within its range: -1 - v is ~v.
            sums[sum] += whiteIsZero ? (signed ? -1 - values[at] : maxValue - values[at]) : values[at];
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
          case 'inks':
            // The inks, from 0 for none to 255, which toRgba converts through the profile.
            sums[sum] += values[at] * 255 / maxValue;
            sums[sum + 1] += values[at + 1] * 255 / maxValue;
            sums[sum + 2] += values[at + 2] * 255 / maxValue;
            sums[sum + 3] += values[at + 3] * 255 / maxValue;
            break;
        }
      }
    }
  };

  /** Reads bytes of a strip or a tile, with the bits of each from the highest. */
  const readBlock = async (offset: number, length: number) => {
    const data = await read(offset, length);
    return image.fillOrder === 2 ? withBitsReversed(data) : data;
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
              block.set(await readBlock(image.offsets[index] + start, length));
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
          decompress(image, await readBlock(image.offsets[index], image.byteCounts[index]), block);
        if (blocks.bits === 16 && !littleEndian && compression !== 7)
          swapBytes(block);
        if (image.predictor === 2)
          undoPredictor(block, blocks, blockWidth, rows);
        for (let row = 0; row < rows; row++)
          addRow(row * blocks.rowBytes, y0 + row, x0, columns, plane);
      }
  }
  return { width: box.outWidth, height: box.outHeight, rgba: toRgba(box, coding, maxValue, blocks.bits, signed, applied) };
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

/** The averages of the box filter as RGBA: of CMYK's inks and grey through `conversion` where it is given, of the file's ICC profile. */
function toRgba(box: BoxFilter, coding: Coding, maxValue: number, bits: number, signed: boolean, conversion?: SrgbConversion): Uint8Array {
  const averages = box.averages();
  const pixels = box.outWidth * box.outHeight;
  const rgba = new Uint8Array(pixels * 4);
  const rgb = new Float64Array(3);
  if (coding === 'grey') {
    const [low, high] = bits > 8 ? stretchRange(averages, bits, signed)
      : signed ? [-(2 ** (bits - 1)), 2 ** (bits - 1) - 1] : [0, maxValue];
    const scale = 255 / (high - low);
    // Of each grey, the color of the profile, by threes.
    const colors = new Uint8Array(256 * 3);
    for (let grey = 0; grey < 256; grey++) {
      if (conversion)
        conversion.convert([grey / 255], rgb);
      colors.set(conversion ? [...rgb].map(value => Math.round(value * 255)) : [grey, grey, grey], grey * 3);
    }
    for (let pixel = 0; pixel < pixels; pixel++) {
      const grey = Math.max(0, Math.min(255, Math.round((averages[pixel] - low) * scale)));
      rgba.set(colors.subarray(grey * 3, grey * 3 + 3), pixel * 4);
      rgba[pixel * 4 + 3] = 255;
    }
    return rgba;
  }
  if (coding === 'inks') {
    const inks = new Float64Array(4);
    for (let pixel = 0; pixel < pixels; pixel++) {
      for (let ink = 0; ink < 4; ink++)
        inks[ink] = averages[pixel * 4 + ink] / 255;
      conversion.convert(inks, rgb);
      for (let channel = 0; channel < 3; channel++)
        rgba[pixel * 4 + channel] = Math.round(rgb[channel] * 255);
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
