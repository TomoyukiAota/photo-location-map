import assert from 'assert';
import { srgbConversionOf } from '../../../src-main/tiff/icc-conversion.js';
import { cmykIccProfile, greyIccProfile, inkColors, labOfInks, rgbIccProfile, srgbColorants } from '../../test-util/icc-profile.mjs';

/** The color of `samples`, each from 0 to 1, through the profile, as sRGB of 8 bits. */
function converted(profile: Uint8Array, samples: number[]): number[] {
  const rgb = new Float64Array(3);
  srgbConversionOf(profile).convert(samples, rgb);
  return [...rgb].map(value => Math.round(value * 255));
}

function assertNear(actual: number[], expected: number[], tolerance: number, what: string) {
  assert(actual.every((value, index) => Math.abs(value - expected[index]) <= tolerance), `${what}: ${actual} against ${expected}`);
}

/** The grey of sRGB of L* of D50, of 8 bits. */
function greyOfLightness(lightness: number): number {
  const fy = (lightness + 16) / 116;
  const y = fy > 6 / 29 ? fy ** 3 : 3 * (6 / 29) ** 2 * (fy - 4 / 29);
  return Math.round(255 * (y <= 0.0031308 ? 12.92 * y : 1.055 * y ** (1 / 2.4) - 0.055));
}

describe('Converting the colors of CMYK and grey to sRGB through an ICC profile (in main process)', () => {
  it('converts CMYK through a table of lut8, lut16 or lutAToB, of version 2 or 4, to the colors that it gives the inks', () => {
    for (const type of ['mft1', 'mft2', 'mAB '] as const) {
      const profile = cmykIccProfile(labOfInks, type);
      // A lut8 holds Lab in 8 bits.
      const tolerance = type === 'mft1' ? 2 : 1;
      assertNear(converted(profile, [0, 0, 0, 0]), [255, 255, 255], tolerance, `${type}: no ink`);
      assertNear(converted(profile, [1, 0, 0, 0]), inkColors.c, tolerance, `${type}: C`);
      assertNear(converted(profile, [0, 1, 0, 0]), inkColors.m, tolerance, `${type}: M`);
      assertNear(converted(profile, [0, 0, 1, 0]), inkColors.y, tolerance, `${type}: Y`);
      assertNear(converted(profile, [0, 0, 0, 1]), inkColors.k, tolerance, `${type}: K`);
      assertNear(converted(profile, [1, 1, 0, 0]), [0, 0, 0], tolerance, `${type}: C and M`);
      assertNear(converted(profile, [0, 0, 1, 1]), [0, 0, 0], tolerance, `${type}: Y and K`);
    }
  });

  it('interpolates between the points of the grid, along each ink', () => {
    // Each ink takes a quarter of L* away.
    const profile = cmykIccProfile((c, m, y, k) => [100 - 25 * (c + m + y + k), 0, 0]);
    for (const [inks, lightness] of [[[0, 0, 0, 0.5], 87.5], [[0.5, 0.5, 0.5, 0.5], 50], [[1, 0, 0.25, 0.75], 50], [[0.2, 0.4, 0.6, 0.8], 50]] as const)
      assertNear(converted(profile, [...inks]), Array(3).fill(greyOfLightness(lightness)), 1, `${inks}`);
  });

  it('converts grey through its curve, to Y of XYZ or to L* of Lab', () => {
    // Half as light as white, which sRGB writes as 188.
    assertNear(converted(greyIccProfile(1), [0.5]), [188, 188, 188], 1, 'linear');
    assertNear(converted(greyIccProfile(2.2), [0.5]), [129, 129, 129], 1, 'gamma 2.2');
    assertNear(converted(greyIccProfile(1, 'Lab '), [0.5]), Array(3).fill(greyOfLightness(50)), 1, 'L*');
    assertNear(converted(greyIccProfile(1.8), [0]), [0, 0, 0], 0, 'black');
    assertNear(converted(greyIccProfile(1.8), [1]), [255, 255, 255], 1, 'white');
  });

  it('converts nothing of RGB, whose profile the page applies, nor of a profile that it cannot read', () => {
    assert.strictEqual(srgbConversionOf(rgbIccProfile(srgbColorants)), undefined);
    const profile = cmykIccProfile(labOfInks);
    // Where each tag's entry in the table of tags is, and where its data are.
    const entries = new Map(Array.from({ length: profile.readUInt32BE(128) }, (_, index) =>
      [profile.toString('latin1', 132 + 12 * index, 136 + 12 * index), 132 + 12 * index]));
    const dataAt = (signature: string) => profile.readUInt32BE(entries.get(signature) + 4);
    const changed = (change: (copy: Buffer) => void) => {
      const copy = Buffer.from(profile);
      change(copy);
      return copy;
    };
    for (const [what, broken] of [
      ['a table of another type', changed(copy => copy.write('mBA ', dataAt('A2B0'), 'latin1'))],
      ['a table of 3 inputs', changed(copy => { copy[dataAt('A2B0') + 8] = 3; })],
      ['a PCS of neither XYZ nor Lab', changed(copy => copy.write('RGB ', 20, 'latin1'))],
      ['a table past the end', profile.subarray(0, dataAt('A2B0') + 60)],
      // Its data are all there, but its tag says that it has fewer, as skcms takes them.
      ['a table larger than its tag', changed(copy => copy.writeUInt32BE(60, entries.get('A2B0') + 8))],
      ['a header only', profile.subarray(0, 100)],
    ] as const)
      assert.strictEqual(srgbConversionOf(broken), undefined, what);
    // A tag that it does not read, broken, is of no matter.
    assert.notStrictEqual(srgbConversionOf(changed(copy => copy.writeUInt32BE(0xffff_fff0, entries.get('desc') + 4))), undefined, 'a broken description');
  });
});
