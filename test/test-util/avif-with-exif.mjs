// An AVIF photo whose EXIF data are an item of their own, as a camera or an app writes them: an image of one color,
// which Chromium decodes, put together here, so that no such file has to be committed.

/**
 * The AV1 data of an image of 64 x 48 pixels of the color #3366cc: a sequence header and a frame, as FFmpeg 9.0.1
 * encoded the image with SVT-AV1 in 8-bit YUV 4:2:0.
 */
const av1Image = Buffer.from('0a0b02000005557fbc6af900403216100097801040820000100028d2b8f24a5519a61058c0', 'hex');
/** Its configuration (the av1C box): the main profile, level 2.0, 8 bits, 4:2:0. */
const av1Configuration = Buffer.from('81000c00', 'hex');
const width = 64;
const height = 48;

const u16 = value => { const bytes = Buffer.alloc(2); bytes.writeUInt16BE(value); return bytes; };
const u32 = value => { const bytes = Buffer.alloc(4); bytes.writeUInt32BE(value); return bytes; };
const text = value => Buffer.from(value, 'latin1');

/** A box of ISO BMFF: its size, its type and its contents. */
function box(type, ...contents) {
  const body = Buffer.concat(contents);
  return Buffer.concat([u32(8 + body.length), text(type), body]);
}

/** A full box: a box whose contents start with its version and its flags, of 24 bits. */
function fullBox(type, version, ...contents) {
  return box(type, Buffer.from([version, 0, 0, 0]), ...contents);
}

/**
 * An AVIF of 64 x 48 pixels of #3366cc, whose Exif item holds `tiff`: the TIFF structure of EXIF data, as a JPEG's APP1
 * segment holds it after "Exif\0\0" (exifSegmentOf in src-shared/jpeg/jpeg-segments.ts). As the HEIF specification has
 * the item's data: the offset of the TIFF header, of 4 bytes, then "Exif\0\0" and the TIFF structure. The image is item
 * 1, the primary one, and the EXIF data item 2, which describes it (cdsc); both are in mdat, the image first.
 */
export function avifWithExif(tiff) {
  const exif = Buffer.concat([u32(6), text('Exif\0\0'), Buffer.from(tiff)]);
  const ftyp = box('ftyp', text('avif'), u32(0), text('avifmif1miafMA1B'));
  const meta = (imageOffset, exifOffset) => fullBox('meta', 0,
    fullBox('hdlr', 0, u32(0), text('pict'), Buffer.alloc(12), text('\0')),
    fullBox('pitm', 0, u16(1)),
    // Offsets and lengths of 4 bytes, no base offset, and items of one extent each.
    fullBox('iloc', 0, Buffer.from([0x44, 0x00]), u16(2),
      u16(1), u16(0), u16(1), u32(imageOffset), u32(av1Image.length),
      u16(2), u16(0), u16(1), u32(exifOffset), u32(exif.length)),
    fullBox('iinf', 0, u16(2),
      fullBox('infe', 2, u16(1), u16(0), text('av01'), text('\0')),
      fullBox('infe', 2, u16(2), u16(0), text('Exif'), text('\0'))),
    fullBox('iref', 0, box('cdsc', u16(2), u16(1), u16(1))),
    box('iprp',
      box('ipco',
        fullBox('ispe', 0, u32(width), u32(height)),
        fullBox('pixi', 0, Buffer.from([3, 8, 8, 8])),
        box('av1C', av1Configuration),
        box('colr', text('nclx'), u16(2), u16(2), u16(2), Buffer.from([0]))),
      // Item 1 has the properties 1, 2, 3 and 4, of which av1C is essential.
      fullBox('ipma', 0, u32(1), u16(1), Buffer.from([4, 0x01, 0x02, 0x83, 0x04]))));
  // The offsets do not change the size of meta, whose fields have a size of their own.
  const imageOffset = ftyp.length + meta(0, 0).length + 8;
  const exifOffset = imageOffset + av1Image.length;
  return Buffer.concat([ftyp, meta(imageOffset, exifOffset), box('mdat', av1Image, exif)]);
}
