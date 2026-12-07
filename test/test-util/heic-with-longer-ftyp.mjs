// A HEIC whose first box, ftyp, lists more brands than the test fixtures' do, as an iPhone 17 writes its photos: 52
// bytes, 9 compatible brands, where exifr 7.1.3 took only a box of at most 50 (docs/tasks/20261201_exif-library/STATUS.md).
// Made from a HEIC of the test fixtures, so that no such file has to be committed.

/** The compatible brands of an iPhone 17's HEIC with iOS 26, as the author of exifr's issue 138 reported them: a box of 52 bytes. */
export const iPhone17CompatibleBrands = ['mif1', 'MiHB', 'MiHA', 'heix', 'MiHE', 'MiPr', 'heic', 'miaf', 'tmap'];

/**
 * `sourceHeic` with its ftyp box replaced by one of major brand heic and `compatibleBrands`, and the file offsets of its
 * iloc box moved by as much as the box grew, so that its items are where they were: those of construction method 0,
 * placed by their offsets in the file. An item in the idat box of meta (method 1) is placed from the start of that box,
 * which moves with it. Throws for a file without an iloc box.
 */
export function heicWithLongerFtyp(sourceHeic, compatibleBrands = iPhone17CompatibleBrands) {
  const source = Buffer.from(sourceHeic);
  if (source.toString('latin1', 4, 8) !== 'ftyp')
    throw new Error('The file does not start with an ftyp box.');
  const ftyp = Buffer.alloc(16 + 4 * compatibleBrands.length);
  ftyp.writeUInt32BE(ftyp.length, 0);
  ftyp.write('ftypheic', 4, 'latin1');
  compatibleBrands.forEach((brand, index) => ftyp.write(brand, 16 + 4 * index, 'latin1'));
  const heic = Buffer.concat([ftyp, source.subarray(source.readUInt32BE(0))]);
  moveIlocOffsets(heic, ftyp.length - source.readUInt32BE(0));
  return heic;
}

/**
 * The boxes from `start` to `end` of `bytes`: a box's size is in its first 4 bytes, or in 8 bytes after its type where
 * those say 1, as of mdat; 0 is the rest of the file.
 */
export function boxesOf(bytes, start, end) {
  const boxes = [];
  for (let offset = start; offset + 8 <= end;) {
    let size = bytes.readUInt32BE(offset), header = 8;
    if (size === 1) {
      size = Number(bytes.readBigUInt64BE(offset + 8));
      header = 16;
    } else if (size === 0) {
      size = end - offset;
    }
    if (size < header || offset + size > end)
      throw new Error('A box that is not within its parent.');
    boxes.push({ type: bytes.toString('latin1', offset + 4, offset + 8), body: offset + header, end: offset + size });
    offset += size;
  }
  return boxes;
}

/** Adds `delta` to every file offset of the iloc box of the meta box of `heic`, in place. */
function moveIlocOffsets(heic, delta) {
  const meta = boxesOf(heic, 0, heic.length).find(box => box.type === 'meta');
  // meta is a full box: 4 bytes of version and flags before its boxes.
  const iloc = meta && boxesOf(heic, meta.body + 4, meta.end).find(box => box.type === 'iloc');
  if (!iloc)
    throw new Error('The HEIC has no iloc box.');
  let at = iloc.body;
  const version = heic[at];
  at += 4;
  const offsetSize = heic[at] >> 4, lengthSize = heic[at] & 15, baseOffsetSize = heic[at + 1] >> 4;
  const indexSize = version >= 1 ? heic[at + 1] & 15 : 0;
  at += 2;
  const moveNumber = size => {
    if (size === 4) heic.writeUInt32BE(heic.readUInt32BE(at) + delta, at);
    else if (size === 8) heic.writeBigUInt64BE(heic.readBigUInt64BE(at) + BigInt(delta), at);
    else throw new Error(`An offset of ${size} bytes, which this helper does not move.`);
  };
  const itemCount = version < 2 ? heic.readUInt16BE(at) : heic.readUInt32BE(at);
  at += version < 2 ? 2 : 4;
  for (let item = 0; item < itemCount; item++) {
    at += version < 2 ? 2 : 4; // item_ID
    let inFile = true;
    if (version >= 1) {
      inFile = (heic.readUInt16BE(at) & 15) === 0; // construction_method
      at += 2;
    }
    at += 2; // data_reference_index
    if (inFile && baseOffsetSize > 0)
      moveNumber(baseOffsetSize);
    at += baseOffsetSize;
    const extentCount = heic.readUInt16BE(at);
    at += 2;
    for (let extent = 0; extent < extentCount; extent++) {
      at += indexSize;
      if (inFile && baseOffsetSize === 0)
        moveNumber(offsetSize);
      at += offsetSize + lengthSize;
    }
  }
}
