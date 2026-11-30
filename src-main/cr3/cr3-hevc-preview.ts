import { codedSizeOf, hevcConfigurationOf } from '../heif/hevc-configuration.js';

// TL;DR: The previews of a Canon CR3 photo taken with HDR PQ, which are HEVC rather than JPEG, as JPEGs of SDR: decoded
// by libheif in the process that decodes the thumbnails of HEIF photos, with the same WebAssembly on every operating
// system, and converted to the colors of an ordinary screen (src-main/heif/pq-to-sdr.ts).
// Details:
// - THMB and PRVW of version 1 hold, in place of a JPEG, boxes as a HEIF file's image has them: CISZ, the size of the
//   coded picture; hvcC, its configuration (Main 4:2:2 10 of the range extensions, from the EOS R8 and the R5 Mark II);
//   colr, its colors (nclx: BT.2020, PQ); pixi, its bits; and IMGD, the size of what follows and then the picture as
//   length-prefixed NAL units, as HEIF has them (https://github.com/lclevy/canon_cr3, "HDR").
// - Not the page's VideoDecoder, which decodes HEVC with the operating system's decoder where it has one, as HEIF
//   photos' thumbnails are: whether it decodes this profile would depend on each operating system and its graphics
//   hardware, and each would convert the colors of PQ in its own way.
// - Track 1 of such a photo is HEVC as large as the photo, of 6 to 11 MB, which is not decoded: a thumbnail of 1,700
//   to 2,000 pixels is made from PRVW, at 1,620.

/** The transfer characteristics of PQ and the colour primaries of BT.2020, in colr's nclx (ITU-T H.273). */
const pqTransfer = 16;
const bt2020Primaries = 9;

/**
 * The most pixels that a preview's coded picture is decoded at: as many as the JPEG of a preview may have
 * (maxPreviewPixels in cr3-preview.ts), which take 64 MB in RGBA. PRVW is coded at 1664x1088, 1.8 megapixels.
 * TL;DR: Checked before the picture is decoded, as libheif decodes the whole coded picture, of the size that its
 * sequence parameter set gives, whatever the size of the image in it.
 * Details:
 * - A corrupt or crafted file could give 16384x16384, a gigabyte in RGBA, and as much again in pqToSdr.
 * - The size checked is that of the coded picture (codedSizeOf), not the one that hevcConfigurationOf gives, which
 *   the conformance window crops: a file could crop such a picture to the size of a preview, and the decoder would
 *   still allocate all of it.
 */
const maxCodedPixels = 16_000_000;

/** The boxes of a CR3 preview of HEVC, each from the start of its content, by their types. */
function boxesOf(payload: Buffer): Map<string, Buffer> {
  const boxes = new Map<string, Buffer>();
  for (let offset = 0; offset + 8 <= payload.length;) {
    const size = payload.readUInt32BE(offset);
    if (size < 8 || offset + size > payload.length)
      throw new Error('A box of a CR3 preview of HEVC does not fit in it.');
    const type = payload.toString('latin1', offset + 4, offset + 8);
    if (!boxes.has(type))
      boxes.set(type, payload.subarray(offset + 8, offset + size));
    offset += size;
  }
  return boxes;
}

/**
 * A JPEG of SDR of the HEVC picture that `payload`, a THMB or PRVW box's content after its header, holds, of
 * `width` x `height`, at most `longerSide` pixels on its longer side where it is given; rejects for one that is not
 * of PQ and BT.2020, as Canon's cameras code them with HDR PQ, one coded at more than `maxPixels`, which a test gives
 * lower, or one that cannot be decoded.
 */
export async function cr3HevcPreviewToJpeg(payload: Buffer, width: number, height: number, longerSide?: number,
                                           maxPixels = maxCodedPixels): Promise<Uint8Array> {
  const boxes = boxesOf(payload);
  const hvcC = boxes.get('hvcC');
  const colr = boxes.get('colr');
  const pictureData = boxes.get('IMGD');
  if (!hvcC || !colr || !pictureData || pictureData.length <= 4)
    throw new Error('A CR3 preview of HEVC lacks its configuration, its colors or its picture.');
  if (colr.toString('latin1', 0, 4) !== 'nclx' || colr.length < 11 || colr.readUInt16BE(4) !== bt2020Primaries
    || colr.readUInt16BE(6) !== pqTransfer)
    throw new Error('A CR3 preview of HEVC is not of PQ and BT.2020.');
  const hevc = hevcConfigurationOf(Buffer.from(hvcC));
  if (width > hevc.codedWidth || height > hevc.codedHeight)
    throw new Error('A CR3 preview of HEVC is larger than its decoded picture.');
  // Each side is at most 2^32 - 2, as ue(v) gives it, so their product is far within a number's range.
  const coded = codedSizeOf(hvcC);
  if (coded.width * coded.height > maxPixels)
    throw new Error(`A CR3 preview of HEVC is coded at ${coded.width}x${coded.height}, larger than a preview.`);
  // Imported here, at the first photo taken with HDR PQ: the decoder starts utility processes, which only the main
  // process can, and the tests of a page read the JPEGs of other CR3 photos with this module's.
  const { decodeEmbeddedThumbnailToJpeg } = await import('../heif/embedded-thumbnail-decoder.js');
  // IMGD's first four bytes are the size of what follows; the picture's NAL units come after them.
  return decodeEmbeddedThumbnailToJpeg(
    { kind: 'hevc', hevc, data: new Uint8Array(pictureData.subarray(4)), crop: { x: 0, y: 0, width, height }, rotation: 0 },
    { colr: new Uint8Array(colr), ...longerSide && { longerSide } });
}
