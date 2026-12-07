// A WebP photo whose EXIF chunk holds EXIF data, as an app that keeps a photo's EXIF data when it writes the photo as
// WebP leaves them: a lossless image of one color, which Chromium decodes, written here, so that no such file has to
// be committed.

/** The bits of a lossless image, from the least significant bit of each byte, as the decoder reads them. */
class BitWriter {
  bytes = [];
  current = 0;
  filled = 0;

  write(value, bits) {
    for (let bit = 0; bit < bits; bit++) {
      this.current |= ((value >> bit) & 1) << this.filled;
      if (++this.filled === 8) {
        this.bytes.push(this.current);
        this.current = 0;
        this.filled = 0;
      }
    }
  }

  end() {
    if (this.filled > 0)
      this.bytes.push(this.current);
    return Buffer.from(this.bytes);
  }
}

/**
 * The prefix code of one symbol, which the decoder reads with no bits for each pixel: a simple code of one symbol, of
 * 1 bit where it is 0 or 1, and of 8 otherwise (RFC 9649, "Simple Code Length Code").
 */
function writeCodeOfOneSymbol(writer, symbol) {
  writer.write(1, 1); // A simple code,
  writer.write(0, 1); // of one symbol,
  const eightBits = symbol > 1 ? 1 : 0;
  writer.write(eightBits, 1);
  writer.write(symbol, eightBits ? 8 : 1);
}

/** A chunk of a RIFF file: its type, its size of 4 bytes, little-endian, and its data, padded to an even length. */
function chunk(type, data) {
  const header = Buffer.alloc(8);
  header.write(type, 0, 'latin1');
  header.writeUInt32LE(data.length, 4);
  return Buffer.concat([header, data, Buffer.alloc(data.length % 2)]);
}

/**
 * The VP8L bitstream of an image of `width` x `height` pixels of the color `[red, green, blue]`, without alpha: no
 * transform, no color cache and one group of prefix codes, each of one symbol, so that the pixels take no bits at all.
 */
function losslessOfColor(width, height, [red, green, blue]) {
  const writer = new BitWriter();
  writer.write(0x2f, 8); // The signature.
  writer.write(width - 1, 14);
  writer.write(height - 1, 14);
  writer.write(0, 1); // No alpha is used,
  writer.write(0, 3); // and the version is 0.
  writer.write(0, 1); // No transform,
  writer.write(0, 1); // no color cache,
  writer.write(0, 1); // and no meta prefix codes.
  // The codes of green, red, blue, alpha and the distance, in this order.
  for (const symbol of [green, red, blue, 255, 0])
    writeCodeOfOneSymbol(writer, symbol);
  return writer.end();
}

/**
 * A WebP of `width` x `height` pixels of `color`, in the extended format, whose EXIF chunk holds `tiff`: the TIFF
 * structure of EXIF data, as a JPEG's APP1 segment holds it after "Exif\0\0" (exifSegmentOf in
 * src-shared/jpeg/jpeg-segments.ts). The chunk comes after the image, as the WebP specification has it, and after
 * `padding` bytes of a chunk that readers do not know, which puts it as far into the file as a large image would.
 */
export function webpWithExif(tiff, { width = 64, height = 48, color = [0x33, 0x66, 0xcc], padding = 0 } = {}) {
  const extended = Buffer.alloc(10);
  extended[0] = 0x08; // Its flags: EXIF data.
  extended.writeUIntLE(width - 1, 4, 3);
  extended.writeUIntLE(height - 1, 7, 3);
  const chunks = Buffer.concat([
    chunk('VP8X', extended),
    chunk('VP8L', losslessOfColor(width, height, color)),
    ...padding > 0 ? [chunk('PADD', Buffer.alloc(padding))] : [],
    chunk('EXIF', Buffer.from(tiff)),
  ]);
  const header = Buffer.alloc(12);
  header.write('RIFF', 0, 'latin1');
  header.writeUInt32LE(4 + chunks.length, 4);
  header.write('WEBP', 8, 'latin1');
  return Buffer.concat([header, chunks]);
}
