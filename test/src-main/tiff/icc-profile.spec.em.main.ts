import assert from 'assert';
import jpegJs from 'jpeg-js';
import { iccColorSpaceOf, iccProfileSegments, maxIccProfileBytes, withIccProfile } from '../../../src-main/tiff/icc-profile.js';
import { cmykIccProfile, greyIccProfile, rgbIccProfile, srgbColorants } from '../../test-util/icc-profile.mjs';
import { jpegOfColor } from '../../test-util/tiff-file.mjs';

/** The segments of a JPEG before its scan, as their markers' codes and contents. */
function segmentsOf(jpeg: Uint8Array): { code: number, content: Buffer }[] {
  const bytes = Buffer.from(jpeg);
  const segments: { code: number, content: Buffer }[] = [];
  for (let at = 2; bytes[at + 1] !== 0xda; at += 2 + bytes.readUInt16BE(at + 2))
    segments.push({ code: bytes[at + 1], content: bytes.subarray(at + 4, at + 2 + bytes.readUInt16BE(at + 2)) });
  return segments;
}

describe('The ICC profile in the JPEG of a TIFF photo\'s thumbnail (in main process)', () => {
  it('splits a profile into APP2 segments of "ICC_PROFILE", numbered from 1 with their count, of at most 65,519 bytes of it each', () => {
    const profile = Buffer.from(Array.from({ length: 150_000 }, (_, index) => index % 251));
    const segments = iccProfileSegments(profile);
    assert.deepStrictEqual(segments.map(segment => segment.length - 18), [65_519, 65_519, 18_962]);
    segments.forEach((segment, index) => {
      const bytes = Buffer.from(segment);
      assert.deepStrictEqual([bytes[0], bytes[1], bytes.readUInt16BE(2)], [0xff, 0xe2, segment.length - 2]);
      assert.strictEqual(bytes.toString('latin1', 4, 16), 'ICC_PROFILE\0');
      assert.deepStrictEqual([bytes[16], bytes[17]], [index + 1, 3]);
    });
    assert.deepStrictEqual(Buffer.concat(segments.map(segment => segment.subarray(18))), profile);
  });

  it('holds a profile of up to 255 segments, and throws for a larger one, which a JPEG cannot hold', () => {
    assert.strictEqual(iccProfileSegments(new Uint8Array(maxIccProfileBytes)).length, 255);
    assert.throws(() => iccProfileSegments(new Uint8Array(maxIccProfileBytes + 1)), /does not fit/);
  });

  it('adds the profile after the APP0 segment that JFIF has first, as jpeg-js writes it, which decodes as before', () => {
    const jpeg = jpegOfColor(32, 16, [200, 30, 30]);
    const profile = rgbIccProfile(srgbColorants);
    const withProfile = withIccProfile(jpeg, profile);
    assert.deepStrictEqual(segmentsOf(withProfile).map(({ code }) => code), [0xe0, 0xe2, ...segmentsOf(jpeg).slice(1).map(({ code }) => code)]);
    assert.deepStrictEqual(segmentsOf(withProfile)[1].content.subarray(14), profile);
    assert.deepStrictEqual(jpegJs.decode(withProfile).data, jpegJs.decode(jpeg).data);

    // Right after SOI where it has no APP0.
    const withoutApp0 = Buffer.concat([jpeg.subarray(0, 2), jpeg.subarray(4 + jpeg.readUInt16BE(4))]);
    assert.deepStrictEqual(segmentsOf(withIccProfile(withoutApp0, profile)).map(({ code }) => code)[0], 0xe2);
  });

  it('tells the colors of a profile by its header, and none of what is not one', () => {
    assert.strictEqual(iccColorSpaceOf(rgbIccProfile(srgbColorants)), 'RGB ');
    assert.strictEqual(iccColorSpaceOf(greyIccProfile(2.2)), 'GRAY');
    const cmyk = cmykIccProfile(() => [50, 0, 0]);
    assert.strictEqual(iccColorSpaceOf(cmyk), 'CMYK');

    const withoutSignature = Buffer.from(cmyk);
    withoutSignature.write('xxxx', 36, 'latin1');
    assert.strictEqual(iccColorSpaceOf(withoutSignature), undefined);
    // Cut short of the size that its header says.
    assert.strictEqual(iccColorSpaceOf(cmyk.subarray(0, cmyk.length - 1)), undefined);
    assert.strictEqual(iccColorSpaceOf(cmyk.subarray(0, 100)), undefined);
    // Its bytes in a part of a larger buffer, as the file's are read.
    const inLarger = Buffer.concat([Buffer.alloc(7), cmyk]);
    assert.strictEqual(iccColorSpaceOf(inLarger.subarray(7)), 'CMYK');
  });
});
