// A HEIC whose EXIF data hold a thumbnail, as a camera's may, where an iPhone's hold none: the HEIC of the test
// fixtures, with its Exif item's data replaced. Made here, so that no such file has to be committed.
import { boxesOf } from './heic-with-longer-ftyp.mjs';

/** The ID of the item of type Exif in the iinf box of `meta`, a box of `heic` as boxesOf() gives it. */
function exifItemIdOf(heic, meta) {
  // meta, iinf and infe are full boxes: 4 bytes of version and flags before their content.
  const iinf = boxesOf(heic, meta.body + 4, meta.end).find(box => box.type === 'iinf');
  if (!iinf)
    throw new Error('The HEIC has no iinf box.');
  const entriesStart = iinf.body + 4 + (heic[iinf.body] === 0 ? 2 : 4);
  for (const infe of boxesOf(heic, entriesStart, iinf.end).filter(box => box.type === 'infe')) {
    const version = heic[infe.body];
    if (version < 2)
      continue;
    const id = version === 2 ? heic.readUInt16BE(infe.body + 4) : heic.readUInt32BE(infe.body + 4);
    // After the ID: item_protection_index, of 2 bytes, then item_type.
    const typeAt = infe.body + 4 + (version === 2 ? 2 : 4) + 2;
    if (heic.toString('latin1', typeAt, typeAt + 4) === 'Exif')
      return id;
  }
  throw new Error('The HEIC has no Exif item.');
}

/** Writes `value` as a number of `size` bytes at `at` of `bytes`. */
function writeNumber(bytes, at, size, value) {
  if (size === 4) bytes.writeUInt32BE(value, at);
  else if (size === 8) bytes.writeBigUInt64BE(BigInt(value), at);
  else throw new Error(`A number of ${size} bytes, which this helper does not write.`);
}

/**
 * `sourceHeic` with the data of its Exif item replaced by `tiff`, the TIFF structure of EXIF data, as a JPEG's APP1
 * segment holds it after "Exif\0\0" (exifSegmentOf in src-shared/jpeg/jpeg-segments.ts). The item's data are added in
 * an mdat box of their own at the end of the file, after the image, where its iloc box then places them: as the HEIF
 * specification has them, the offset of the TIFF header, of 4 bytes, then "Exif\0\0" and the TIFF structure. Throws for
 * an Exif item that is not one extent of the file itself.
 */
export function heicWithExif(sourceHeic, tiff) {
  const heic = Buffer.from(sourceHeic);
  const data = Buffer.concat([Buffer.from([0, 0, 0, 6]), Buffer.from('Exif\0\0', 'latin1'), Buffer.from(tiff)]);
  const meta = boxesOf(heic, 0, heic.length).find(box => box.type === 'meta');
  if (!meta)
    throw new Error('The HEIC has no meta box.');
  const exifId = exifItemIdOf(heic, meta);
  const iloc = boxesOf(heic, meta.body + 4, meta.end).find(box => box.type === 'iloc');
  if (!iloc)
    throw new Error('The HEIC has no iloc box.');
  let at = iloc.body;
  const version = heic[at];
  at += 4;
  const offsetSize = heic[at] >> 4, lengthSize = heic[at] & 15, baseOffsetSize = heic[at + 1] >> 4;
  const indexSize = version >= 1 ? heic[at + 1] & 15 : 0;
  at += 2;
  const itemCount = version < 2 ? heic.readUInt16BE(at) : heic.readUInt32BE(at);
  at += version < 2 ? 2 : 4;
  for (let item = 0; item < itemCount; item++) {
    const id = version < 2 ? heic.readUInt16BE(at) : heic.readUInt32BE(at);
    at += version < 2 ? 2 : 4;
    let inFile = true;
    if (version >= 1) {
      inFile = (heic.readUInt16BE(at) & 15) === 0; // construction_method
      at += 2;
    }
    at += 2; // data_reference_index
    const baseOffset = baseOffsetSize === 0 ? 0 : Number(baseOffsetSize === 4 ? heic.readUInt32BE(at) : heic.readBigUInt64BE(at));
    at += baseOffsetSize;
    const extentCount = heic.readUInt16BE(at);
    at += 2;
    if (id === exifId) {
      if (!inFile || extentCount !== 1)
        throw new Error('The Exif item is not one extent of the file itself.');
      at += indexSize;
      // After the 8 bytes of the box's size and type, as a file has no bytes outside a box.
      const mdat = Buffer.alloc(8);
      mdat.writeUInt32BE(8 + data.length, 0);
      mdat.write('mdat', 4, 'latin1');
      writeNumber(heic, at, offsetSize, heic.length + mdat.length - baseOffset);
      writeNumber(heic, at + offsetSize, lengthSize, data.length);
      return Buffer.concat([heic, mdat, data]);
    }
    at += extentCount * (indexSize + offsetSize + lengthSize);
  }
  throw new Error('The iloc box does not place the Exif item.');
}
