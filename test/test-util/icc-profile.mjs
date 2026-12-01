// ICC profiles made for the tests of the colors of TIFF photos (src-main/tiff/), so that none has to be committed:
// profiles of RGB, grey and CMYK whose colors differ from sRGB's so far that a test sees whether they were applied, and
// whose colors a test knows. Their PCS is D50's, as ICC's is: the colorants of RGB are adapted to it, as those of
// sRGB's profile.

/** The colorants of sRGB, adapted to D50, as sRGB's profile has them: X, Y and Z of red, green and blue. */
export const srgbColorants = { red: [0.4361, 0.2225, 0.0139], green: [0.3851, 0.7169, 0.0971], blue: [0.1431, 0.0606, 0.7141] };

const d50 = [0.9642, 1, 0.8249];

/** L*, a* and b* of D50 of an sRGB color of 8 bits, through sRGB's colorants. */
export function labOfSrgb(rgb) {
  const linear = rgb.map(value => value / 255).map(value => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);
  const xyz = [0, 1, 2].map(axis => linear[0] * srgbColorants.red[axis] + linear[1] * srgbColorants.green[axis] + linear[2] * srgbColorants.blue[axis]);
  const f = t => t > (6 / 29) ** 3 ? Math.cbrt(t) : t / (3 * (6 / 29) ** 2) + 4 / 29;
  const [fx, fy, fz] = xyz.map((value, axis) => f(value / d50[axis]));
  return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
}

/** A tag's data padded to 4 bytes. */
const padded = bytes => Buffer.concat([bytes, Buffer.alloc((4 - bytes.length % 4) % 4)]);
const uint32 = value => { const bytes = Buffer.alloc(4); bytes.writeUInt32BE(value); return bytes; };

/** XYZType: X, Y and Z as s15Fixed16Number. */
function xyzTag([x, y, z]) {
  const bytes = Buffer.alloc(20);
  bytes.write('XYZ ', 0, 'latin1');
  [x, y, z].forEach((value, index) => bytes.writeInt32BE(Math.round(value * 65536), 8 + index * 4));
  return bytes;
}

/** curveType of one value, a gamma as u8Fixed8Number; of none, the identity. */
function gammaTag(gamma) {
  const bytes = Buffer.alloc(gamma === undefined ? 12 : 14);
  bytes.write('curv', 0, 'latin1');
  if (gamma !== undefined) {
    bytes.writeUInt32BE(1, 8);
    bytes.writeUInt16BE(Math.round(gamma * 256), 12);
  }
  return padded(bytes);
}

/** textDescriptionType of `text`, in ASCII, without its Unicode and ScriptCode versions. */
function descriptionTag(text) {
  const ascii = Buffer.from(`${text}\0`, 'latin1');
  return padded(Buffer.concat([Buffer.from('desc\0\0\0\0', 'latin1'), uint32(ascii.length), ascii, Buffer.alloc(4 + 4 + 2 + 1 + 67)]));
}

/** The 16 corners of a grid of 2 points on each side of CMYK, the first ink varying the least: their colors by `labOf`. */
const cornerLabs = labOf => Array.from({ length: 16 }, (_, corner) => labOf((corner >> 3) & 1, (corner >> 2) & 1, (corner >> 1) & 1, corner & 1));

/**
 * A table of CMYK to Lab of `type`, with 2 points of the grid on each side, at `labOf(c, m, y, k)` of none (0) or all
 * (1) of each ink, and linear curves around it, in the encoding of Lab of its type: lut8Type (mft1) of 8 bits;
 * lut16Type (mft2) of version 2's 16 bits, L* of 100 at 0xFF00, a* and b* of 0 at 0x8000; lutAToBType (mAB) of
 * version 4's, L* of 100 at 0xFFFF, a* and b* of 0 at 0x8080.
 */
function cmykToLabTag(labOf, type) {
  const labs = cornerLabs(labOf);
  if (type === 'mAB ') {
    const curves = count => Buffer.concat(Array.from({ length: count }, () => gammaTag()));
    const grid = Buffer.alloc(20 + 16 * 3 * 2);
    grid.fill(2, 0, 4);
    grid[16] = 2;
    labs.forEach(([lightness, a, b], corner) => [lightness / 100, (a + 128) / 255, (b + 128) / 255]
      .forEach((value, channel) => grid.writeUInt16BE(Math.round(value * 65535), 20 + (corner * 3 + channel) * 2)));
    const header = Buffer.alloc(32);
    header.write('mAB ', 0, 'latin1');
    header[8] = 4;
    header[9] = 3;
    // The B curves, then the grid, then the A curves; no M curves nor matrix.
    const bCurves = curves(3), aCurves = curves(4);
    header.writeUInt32BE(32, 12);
    header.writeUInt32BE(32 + bCurves.length, 24);
    header.writeUInt32BE(32 + bCurves.length + grid.length, 28);
    return padded(Buffer.concat([header, bCurves, grid, aCurves]));
  }
  const sixteen = type === 'mft2';
  const header = Buffer.alloc(sixteen ? 52 : 48);
  header.write(type, 0, 'latin1');
  header[8] = 4;
  header[9] = 3;
  header[10] = 2;
  // The identity matrix, of no use where the input is not XYZ.
  [0, 4, 8].forEach(index => header.writeInt32BE(65536, 12 + index * 4));
  if (sixteen) {
    header.writeUInt16BE(2, 48);
    header.writeUInt16BE(2, 50);
  }
  const linear = channels => Buffer.concat(Array.from({ length: channels }, () =>
    sixteen ? Buffer.from([0x00, 0x00, 0xff, 0xff]) : Buffer.from(Array.from({ length: 256 }, (_, index) => index))));
  const grid = Buffer.alloc(16 * 3 * (sixteen ? 2 : 1));
  labs.forEach(([lightness, a, b], corner) => {
    if (sixteen)
      [lightness / 100 * 0xff00, (a + 128) * 256, (b + 128) * 256].forEach((value, channel) => grid.writeUInt16BE(Math.round(value), (corner * 3 + channel) * 2));
    else
      [lightness / 100 * 255, a + 128, b + 128].forEach((value, channel) => { grid[corner * 3 + channel] = Math.round(value); });
  });
  return padded(Buffer.concat([header, linear(4), grid, linear(3)]));
}

/** A profile of `version` of `deviceClass`, `colorSpace` and `pcs`, with `tags` by their signatures. */
function profile(version, deviceClass, colorSpace, pcs, tags) {
  const entries = Object.entries({ desc: descriptionTag(`Photo Location Map test ${colorSpace.trim()}`), wtpt: xyzTag(d50), ...tags });
  const header = Buffer.alloc(128);
  header.writeUInt32BE(version, 8);
  header.write(deviceClass, 12, 'latin1');
  header.write(colorSpace, 16, 'latin1');
  header.write(pcs, 20, 'latin1');
  [2026, 12, 1, 0, 0, 0].forEach((value, index) => header.writeUInt16BE(value, 24 + index * 2));
  header.write('acsp', 36, 'latin1');
  d50.forEach((value, index) => header.writeInt32BE(Math.round(value * 65536), 68 + index * 4));
  const table = Buffer.alloc(4 + entries.length * 12);
  table.writeUInt32BE(entries.length);
  let offset = 128 + table.length;
  entries.forEach(([signature, bytes], index) => {
    table.write(signature.padEnd(4), 4 + index * 12, 'latin1');
    table.writeUInt32BE(offset, 8 + index * 12);
    table.writeUInt32BE(bytes.length, 12 + index * 12);
    offset += bytes.length;
  });
  header.writeUInt32BE(offset, 0);
  return Buffer.concat([header, table, ...entries.map(([, bytes]) => bytes)]);
}

/**
 * A profile of RGB of the colorants given, X, Y and Z of each, and of a gamma: sRGB's colorants with red and green
 * swapped show a red pixel green.
 * @param {{ red: number[], green: number[], blue: number[] }} colorants
 * @param {number} [gamma]
 */
export function rgbIccProfile(colorants, gamma = 2.2) {
  return profile(0x02100000, 'mntr', 'RGB ', 'XYZ ', {
    rXYZ: xyzTag(colorants.red), gXYZ: xyzTag(colorants.green), bXYZ: xyzTag(colorants.blue),
    rTRC: gammaTag(gamma), gTRC: gammaTag(gamma), bTRC: gammaTag(gamma),
  });
}

/**
 * A profile of grey of a gamma, to Y of XYZ, or to L* of Lab (as 1 for 100): of 1 to XYZ, a grey of 128 is half as
 * light as white, which sRGB shows as 188.
 * @param {number} gamma
 * @param {'XYZ ' | 'Lab '} [pcs]
 */
export function greyIccProfile(gamma, pcs = 'XYZ ') {
  return profile(0x02100000, 'mntr', 'GRAY', pcs, { kTRC: gammaTag(gamma) });
}

/** The colors that each ink makes alone in the profile of cmykIccProfile(labOfInks), as sRGB of 8 bits. */
export const inkColors = { c: [220, 40, 40], m: [40, 60, 220], y: [40, 200, 60], k: [60, 60, 60] };

/**
 * For cmykIccProfile: no ink white, each ink alone the color of inkColors, of none of its own so that a test sees that
 * the profile was applied, and two inks or more black.
 */
export function labOfInks(c, m, y, k) {
  const inks = c + m + y + k;
  return inks === 0 ? [100, 0, 0] : inks > 1 ? [0, 0, 0] : labOfSrgb(c ? inkColors.c : m ? inkColors.m : y ? inkColors.y : inkColors.k);
}

/**
 * A profile of CMYK whose inks, alone or together, make the colors that `labOf` gives, L*, a* and b*, of each
 * combination of none (0) or all (1) of each ink, as a printer's profile says of its inks; with a table of `type`,
 * lut16Type by default, as most profiles of CMYK have, of version 2, or lutAToBType, of version 4.
 * @param {(c: number, m: number, y: number, k: number) => number[]} labOf
 * @param {'mft1' | 'mft2' | 'mAB '} [type]
 */
export function cmykIccProfile(labOf, type = 'mft2') {
  const table = cmykToLabTag(labOf, type);
  return profile(type === 'mAB ' ? 0x04300000 : 0x02100000, 'prtr', 'CMYK', 'Lab ', { A2B0: table, A2B1: table, A2B2: table });
}
