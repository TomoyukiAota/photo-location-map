import { orientedJpeg } from '../../../src-shared/jpeg/oriented-jpeg.js';

// TL;DR: Makes the thumbnail of a JPEG, PNG, WebP or AVIF photo in the page from the bytes of its file: WebCodecs'
// ImageDecoder decodes them, Chromium's own decoder, to a smaller size where it can, and the page encodes a JPEG of the
// size that the settings choose, 400 to 2,000 pixels (src-shared/user-settings/thumbnail-size.ts).
// Details:
// - From the bytes, not from an img element or a Blob of the file. An image that the page loads stays in its memory
//   cache for the rest of the session, as an img element's did, which made the page hold 8.7 GB of 2,000 photos, and
//   a Blob stays in the main process until the page collects it (src/app/face-search/face-search-image.ts).
//   ImageDecoder keeps nothing once it is closed.
// - A JPEG is decoded at an eighth, a quarter, three eighths... of its size, the smallest that its decoder can make
//   that is still at least the thumbnail's size: measured on an Apple M5, a photo of 12 megapixels in 24 ms and one of
//   48 in 75 at 400 pixels, against 37 and 147 ms for the whole image. A PNG has no such decoding: one of 12
//   megapixels took 103 ms. A larger size takes little more, as decoding takes most of the time: 57, 69 and 84 ms for
//   12 megapixels at 400, 600 and 800 pixels on a busy computer (docs/tasks/20261123_thumbnail-size/STATUS.md).
// - The frame is turned as the photo's EXIF orientation says (VideoFrame.rotation and flip), which drawImage applies,
//   as an img element shows the photo.
// - The frame is in the colors of the photo's ICC profile, which ImageDecoder applies (its colorSpaceConversion left at
//   "default"), and drawImage converts them to the canvas's sRGB, as an img element shows the photo. The JPEG of a TIFF
//   photo carries its file's profile of RGB so, as ProPhoto RGB or Display P3 (src-main/tiff/icc-profile.ts).
// - ImageDecoder exists only in a secure context, as the app's page is (src-main/privileged-schemes-setup.ts).

/**
 * The size that the decoder is asked for: twice the thumbnail's, on each side.
 * TL;DR: Chromium takes the size that it is asked for as a limit of the bytes decoded, and decodes at the largest
 * eighth of the photo's size that keeps within it, which can be smaller than the size asked for.
 * Details: Asked for 400x400, it decoded a photo of 2000x1500 at 250x188 and one of 3000x2250 at 375x282, both
 * smaller than a thumbnail of 400 pixels; asked for twice that, at 750x563 for both, and a photo of 12 megapixels at
 * 504x378 for either. With twice the size, the decoded image is at least the thumbnail's size on its longer side,
 * whatever the photo's size and shape.
 */
function desiredSizeOf(longerSide: number): number {
  return longerSide * 2;
}
/** The quality of the thumbnails' JPEGs, as those of HEIF photos. */
const jpegQuality = 0.92;
/** How long a decoding may take before it is taken as failed, which no photo took in practice. */
const decodingTimeoutMs = 10_000;

/** Whether `bytes` hold the text `text` of ASCII at `offset`. */
function hasTextAt(bytes: Uint8Array, offset: number, text: string): boolean {
  return bytes.length >= offset + text.length
    && [...text].every((character, index) => bytes[offset + index] === character.charCodeAt(0));
}

/** The types of the images that the page makes thumbnails of from their files. */
export type DecodedImageType = 'image/jpeg' | 'image/png' | 'image/webp' | 'image/avif';

/**
 * Whether `bytes` start with the ftyp box of an AVIF, an image or a sequence: by its major brand, or by one of its
 * compatible brands, as libavif tells one, which an AVIF of the major brand mif1 lists.
 */
function isAvif(bytes: Uint8Array): boolean {
  if (!hasTextAt(bytes, 4, 'ftyp'))
    return false;
  const isAvifBrand = (offset: number) => hasTextAt(bytes, offset, 'avif') || hasTextAt(bytes, offset, 'avis');
  if (isAvifBrand(8))
    return true;
  // The box's size, then its type, major brand and minor version, of 4 bytes each, then its compatible brands.
  const end = Math.min(((bytes[0] << 24) | (bytes[1] << 16) | (bytes[2] << 8) | bytes[3]) >>> 0, bytes.length);
  for (let offset = 16; offset + 4 <= end; offset += 4) {
    if (isAvifBrand(offset))
      return true;
  }
  return false;
}

/**
 * The type of the image that `bytes` hold, by their first bytes, as Chromium tells an image's format, so that a file
 * whose name gives another format is decoded too; by its name when they say none: a JPEG; a PNG; a WebP, in a RIFF
 * container; or an AVIF, an image or a sequence, whose ftyp box comes first (isAvif).
 */
export function imageTypeOf(bytes: Uint8Array, filePath: string): DecodedImageType {
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff)
    return 'image/jpeg';
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47)
    return 'image/png';
  if (hasTextAt(bytes, 0, 'RIFF') && hasTextAt(bytes, 8, 'WEBP'))
    return 'image/webp';
  if (isAvif(bytes))
    return 'image/avif';
  if (/\.png$/i.test(filePath))
    return 'image/png';
  if (/\.webp$/i.test(filePath))
    return 'image/webp';
  return /\.avif$/i.test(filePath) ? 'image/avif' : 'image/jpeg';
}

/** Whether the page has the decoder, as Chromium's page of a secure context has. */
export function pageHasImageDecoder(): boolean {
  return typeof ImageDecoder !== 'undefined';
}

/**
 * The bytes to make the thumbnail of a CR3 or a TIFF photo from, for makeThumbnailJpeg: a JPEG that the main process
 * read of the file, or made of it (src-main/cr3/cr3-preview.ts, src-main/tiff/tiff-thumbnail.ts), with an APP1 segment
 * of the photo's orientation; null for one that the page does not decode (orientedJpeg).
 * TL;DR: ImageDecoder turns the frame as the segment says, as it does that of a JPEG photo.
 * Details: A CR3 camera's JPEGs hold no EXIF data, and their pixels lie as the sensor's do: the photo's orientation is
 * in the CR3 file's own metadata. A TIFF file's orientation is in its first directory, and its JPEGs, those that it
 * holds and those that the main process makes of its images, lie as its pixels do. The JPEG's other segments are kept,
 * as the ICC profile that the JPEG made of a TIFF photo's image carries. The bytes are in a buffer of their own, which
 * the decoder then takes rather than a copy.
 */
export function orientedJpegToDecode({ bytes, orientation }: { bytes: Uint8Array, orientation: number }): Uint8Array | null {
  const oriented = orientedJpeg(bytes, orientation);
  if (!oriented)
    return null;
  const joined = new Uint8Array(oriented.parts.reduce((length, part) => length + part.length, 0));
  let offset = 0;
  for (const part of oriented.parts) {
    joined.set(part, offset);
    offset += part.length;
  }
  return joined;
}

/**
 * The photo whose file holds `bytes`, drawn on a canvas at most `longerSide` pixels on its longer side, turned as the
 * photo is shown.
 * What a PNG leaves transparent is white, as the page is around the thumbnail: a JPEG has no transparency, and shows
 * a transparent pixel black. Rejects when the photo cannot be decoded, as one whose file is cut short.
 * TL;DR: The decoder takes the bytes' buffer, rather than a copy of it, where the bytes are the whole of it, as those
 * that the main process sends are: they are empty afterwards.
 * Details: Copied, each photo's bytes stayed in the page until it collected its garbage, which it did later than it
 * made thumbnails: the page went up to 1.39 GB while it made those of 2,000 photos of 12 megapixels, 4.5 MB each,
 * against 903 MB while it showed the photos themselves. Taken, they go with the decoder.
 */
async function drawnPhoto(bytes: Uint8Array, filePath: string, longerSide: number): Promise<OffscreenCanvas> {
  const type = imageTypeOf(bytes, filePath);
  const isWholeBuffer = bytes.buffer instanceof ArrayBuffer && bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength;
  const desiredSize = desiredSizeOf(longerSide);
  const decoder = new ImageDecoder({ data: bytes, type, desiredWidth: desiredSize, desiredHeight: desiredSize,
    transfer: isWholeBuffer ? [bytes.buffer as ArrayBuffer] : [] });
  let frame: VideoFrame | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const decoded = await Promise.race([
      decoder.decode(),
      new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('The decoding took too long.')), decodingTimeoutMs); }),
    ]);
    frame = decoded.image;
    const scale = Math.min(1, longerSide / Math.max(frame.displayWidth, frame.displayHeight));
    const width = Math.max(1, Math.round(frame.displayWidth * scale));
    const height = Math.max(1, Math.round(frame.displayHeight * scale));
    const canvas = new OffscreenCanvas(width, height);
    const context = canvas.getContext('2d');
    context.fillStyle = '#ffffff';
    context.fillRect(0, 0, width, height);
    context.imageSmoothingQuality = 'high';
    context.drawImage(frame, 0, 0, width, height);
    return canvas;
  } finally {
    clearTimeout(timer);
    frame?.close();
    decoder.close();
  }
}

/**
 * A JPEG of the photo whose file holds `bytes`, at most `longerSide` pixels on its longer side, turned as the photo is
 * shown, for its thumbnail. Takes the bytes' buffer, and rejects when the photo cannot be decoded (drawnPhoto).
 */
export async function makeThumbnailJpeg(bytes: Uint8Array, filePath: string, longerSide: number): Promise<Blob> {
  return (await drawnPhoto(bytes, filePath, longerSide)).convertToBlob({ type: 'image/jpeg', quality: jpegQuality });
}

/**
 * An image of the photo whose file holds `bytes`, at most `longerSide` pixels on its longer side, turned as the photo
 * is shown, as its thumbnail is drawn: for the search for faces, which looks at a CR3 photo in a JPEG that its camera
 * wrote in it (src/app/face-search/face-search-image.ts). Takes the bytes' buffer, and rejects when the photo cannot
 * be decoded (drawnPhoto).
 */
export async function decodeImageBitmap(bytes: Uint8Array, filePath: string, longerSide: number): Promise<ImageBitmap> {
  return (await drawnPhoto(bytes, filePath, longerSide)).transferToImageBitmap();
}
