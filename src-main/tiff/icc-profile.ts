// TL;DR: The ICC profile of RGB of a TIFF file in the JPEG of its thumbnail, as APP2 segments, which the page's decoder,
// Chromium's, applies to the JPEG's colors: so that the thumbnail of a photo exported in ProPhoto RGB or Adobe RGB, or
// in Display P3 as Photos exports an iPhone's, shows its colors as Preview does (tiff-thumbnail-worker.ts).
// Details:
// - A JPEG holds a profile in APP2 segments that each start with "ICC_PROFILE", a NUL, the segment's number from 1 and
//   their count, then a part of the profile, as libjpeg reads and writes them. 255 such segments hold 16.7 MB.
// - Chromium takes a profile only of the colors of the JPEG's components: of RGB for three, as jpeg-js writes, of grey
//   or RGB for one, of CMYK for four, and leaves out any other, as it does one that it cannot read
//   (jpeg_image_decoder.cc). One of CMYK or grey is applied in the utility process instead (icc-conversion.ts).
// - Of a chart of 32 colors exported by ColorSync in Adobe RGB and in ProPhoto RGB, the page showed the colors within
//   2 and 25 of 255 of ColorSync's, 0.6 and 2.2 on average, against 26 and 43 on average without the profile
//   (docs/tasks/20261201_tiff-color-profiles/STATUS.md).

const identifier = 'ICC_PROFILE\0';
/** The most bytes of a profile in one segment: 65,535 that its length counts, less the length's 2, and 14 of the identifier and the numbers. */
const bytesPerSegment = 65_535 - 2 - identifier.length - 2;
/** The most bytes of a profile that a JPEG holds: in 255 segments, the most that their numbers count. */
export const maxIccProfileBytes = 255 * bytesPerSegment;

/** The size of a profile's header, which its tags follow. */
const headerBytes = 128;

/**
 * The colors of the samples that the ICC profile describes, its data color space, as its header names it: 'RGB ', 'GRAY'
 * or 'CMYK', and others; undefined for what is not a profile, without the signature of one ("acsp"), or whose header says
 * that it is larger than its bytes.
 */
export function iccColorSpaceOf(profile: Uint8Array): string | undefined {
  if (profile.length < headerBytes + 4)
    return undefined;
  const view = new DataView(profile.buffer, profile.byteOffset, profile.byteLength);
  const text = (at: number) => String.fromCharCode(...profile.subarray(at, at + 4));
  const size = view.getUint32(0);
  return text(36) === 'acsp' && size >= headerBytes + 4 && size <= profile.length ? text(16) : undefined;
}

/** The APP2 segments of the profile, each with its marker; throws for one of more than maxIccProfileBytes. */
export function iccProfileSegments(profile: Uint8Array): Uint8Array[] {
  const count = Math.ceil(profile.length / bytesPerSegment);
  if (count === 0 || count > 255)
    throw new Error(`An ICC profile of ${profile.length} bytes does not fit in the APP2 segments of a JPEG.`);
  return Array.from({ length: count }, (_, index) => {
    const part = profile.subarray(index * bytesPerSegment, (index + 1) * bytesPerSegment);
    const segment = new Uint8Array(4 + identifier.length + 2 + part.length);
    const length = segment.length - 2;
    segment.set([0xff, 0xe2, length >> 8, length & 0xff]);
    segment.set(Array.from(identifier, character => character.charCodeAt(0)), 4);
    segment.set([index + 1, count], 4 + identifier.length);
    segment.set(part, 4 + identifier.length + 2);
    return segment;
  });
}

/**
 * The JPEG with the profile in APP2 segments right after its SOI, or after its APP0 segment of JFIF where it starts with
 * one, which JFIF has first, as jpeg-js writes it.
 */
export function withIccProfile(jpeg: Uint8Array, profile: Uint8Array): Uint8Array {
  const at = jpeg[2] === 0xff && jpeg[3] === 0xe0 ? 4 + ((jpeg[4] << 8) | jpeg[5]) : 2;
  const segments = iccProfileSegments(profile);
  const joined = new Uint8Array(jpeg.length + segments.reduce((length, segment) => length + segment.length, 0));
  joined.set(jpeg.subarray(0, at));
  let offset = at;
  for (const segment of segments) {
    joined.set(segment, offset);
    offset += segment.length;
  }
  joined.set(jpeg.subarray(at), offset);
  return joined;
}
