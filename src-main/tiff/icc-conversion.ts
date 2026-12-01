// TL;DR: Converts colors of CMYK and of grey to sRGB through an ICC profile, as ColorSync does, for the thumbnail of a
// TIFF photo whose file holds one (tiff-thumbnail-worker.ts). Chromium applies a profile of RGB that the JPEG of the
// thumbnail carries as ColorSync does (icc-profile.ts), but one of CMYK only roughly, and one of grey only to a JPEG of
// one component, which jpeg-js does not write.
// Details:
// - Through the profile's AToB0 table, of the perceptual intent, as skcms takes it, or its AToB1 or AToB2 where it has
//   none: of the types lut8, lut16 and lutAToB, of ICC's versions 2 and 4. A profile of grey without one, through its
//   grayTRC. Then from the PCS, XYZ or Lab of D50, to sRGB, whose colorants adapted to D50 are those of sRGB's profile,
//   clipped to it.
// - Chromium folds K into C, M and Y before it applies a profile of CMYK, as if a color had no K: of a chart of 32
//   colors in Generic CMYK Profile, black showed 49 of 255 against ColorSync's 15, and the colors 5.3 from ColorSync's
//   on average. Converted here, they came within 4 of ColorSync's, 2.2 on average
//   (docs/tasks/20261201_tiff-color-profiles/STATUS.md).

/** What a profile converts to sRGB, with the conversion. */
export interface SrgbConversion {
  /** The colors of the samples that it converts, the profile's data color space: 'GRAY' or 'CMYK'. */
  readonly colorSpace: 'GRAY' | 'CMYK';
  /** Writes the color of `samples`, each from 0 to 1, as sRGB into `rgb`, each from 0 to 1. Of CMYK, 1 is full ink. */
  convert(samples: ArrayLike<number>, rgb: Float64Array): void;
}

type Curve = (value: number) => number;

const clamp = (value: number) => value < 0 ? 0 : value > 1 ? 1 : value;
const identity: Curve = value => value;
const signatureAt = (view: DataView, at: number) =>
  String.fromCharCode(view.getUint8(at), view.getUint8(at + 1), view.getUint8(at + 2), view.getUint8(at + 3));
const s15Fixed16At = (view: DataView, at: number) => view.getInt32(at) / 65536;
/** Whether `count` values of `bytes` each from `at` are in the profile, before they are allocated. */
const fits = (view: DataView, at: number, count: number, bytes: number) => at >= 0 && at + count * bytes <= view.byteLength;

/** A table of values from 0 to 1 at even steps, as a curve: linear between them. */
function tableCurve(values: Float32Array): Curve {
  const last = values.length - 1;
  return value => {
    const position = clamp(value) * last;
    const index = Math.min(last - 1, Math.floor(position));
    return values[index] + (values[index + 1] - values[index]) * (position - index);
  };
}

/** `count` values of 8 or 16 bits from `at`, from 0 to 1; throws a RangeError where they are past the end of the profile. */
function valuesAt(view: DataView, at: number, count: number, sixteen: boolean): Float32Array {
  if (!fits(view, at, count, sixteen ? 2 : 1))
    throw new RangeError('The values are past the end of the profile.');
  const values = new Float32Array(count);
  for (let index = 0; index < count; index++)
    values[index] = sixteen ? view.getUint16(at + 2 * index) / 65535 : view.getUint8(at + index) / 255;
  return values;
}

/** The curve of curveType or parametricCurveType at `at`, and its size; undefined for another type. */
function curveAt(view: DataView, at: number): { readonly curve: Curve, readonly size: number } | undefined {
  const type = signatureAt(view, at);
  if (type === 'curv') {
    const count = view.getUint32(at + 8);
    const size = 12 + 2 * count;
    if (count === 0)
      return { curve: identity, size };
    if (count === 1) {
      const gamma = view.getUint16(at + 12) / 256;
      return { curve: value => clamp(value) ** gamma, size };
    }
    return { curve: tableCurve(valuesAt(view, at + 12, count, true)), size };
  }
  if (type === 'para') {
    const kind = view.getUint16(at + 8);
    const parameterCounts = [1, 3, 4, 5, 7];
    if (kind >= parameterCounts.length)
      return undefined;
    const [g, a, b, c, d, e, f] = Array.from({ length: parameterCounts[kind] }, (_, index) => s15Fixed16At(view, at + 12 + 4 * index));
    const power = (base: number) => base > 0 ? base ** g : 0;
    const functions: Curve[] = [
      x => power(x),
      x => x >= -b / a ? power(a * x + b) : 0,
      x => x >= -b / a ? power(a * x + b) + c : c,
      x => x >= d ? power(a * x + b) : c * x,
      x => x >= d ? power(a * x + b) + e : c * x + f,
    ];
    return { curve: value => clamp(functions[kind](clamp(value))), size: 12 + 4 * parameterCounts[kind] };
  }
  return undefined;
}

/** `count` curves one after another from `at`, each from a multiple of 4 bytes; undefined where one is of another type. */
function curvesAt(view: DataView, at: number, count: number): Curve[] | undefined {
  const curves: Curve[] = [];
  for (let index = 0, position = at; index < count; index++) {
    const parsed = curveAt(view, position);
    if (!parsed)
      return undefined;
    curves.push(parsed.curve);
    position += (parsed.size + 3) & ~3;
  }
  return curves;
}

/** How the output of a table, from 0 to 1, encodes the PCS. */
type PcsEncoding = 'lab8' | 'lab16Legacy' | 'lab16' | 'xyz16';

/**
 * A table from the device's colors to the PCS: curves of each input, a grid of `points` on each side, interpolated,
 * curves of each output, and of lutAToB a matrix and curves after them.
 */
interface Lut {
  readonly inputCurves: Curve[];
  readonly points: number[];
  /** The grid's outputs, 3 for each point, from 0 to 1, the last input varying the most. */
  readonly grid: Float32Array;
  readonly outputCurves: Curve[];
  /** Of lutAToB, its matrix of 3 × 3 and its 3 offsets. */
  readonly matrix?: number[];
  readonly bCurves?: Curve[];
  readonly encoding: PcsEncoding;
}

/** A table of lut8Type (mft1) or lut16Type (mft2) at `at`; undefined where it is not of `inputs` and 3 outputs. */
function mftAt(view: DataView, at: number, inputs: number, pcs: string): Lut | undefined {
  const sixteen = signatureAt(view, at) === 'mft2';
  const points = view.getUint8(at + 10);
  if (view.getUint8(at + 8) !== inputs || view.getUint8(at + 9) !== 3 || points < 2 || (!sixteen && pcs !== 'Lab '))
    return undefined;
  // Its matrix applies only to an input of XYZ.
  const inputEntries = sixteen ? view.getUint16(at + 48) : 256;
  const outputEntries = sixteen ? view.getUint16(at + 50) : 256;
  if (inputEntries < 2 || outputEntries < 2)
    return undefined;
  const bytes = sixteen ? 2 : 1;
  let offset = at + (sixteen ? 52 : 48);
  const take = (count: number) => {
    const values = valuesAt(view, offset, count, sixteen);
    offset += count * bytes;
    return values;
  };
  const inputCurves = Array.from({ length: inputs }, () => tableCurve(take(inputEntries)));
  const grid = take(points ** inputs * 3);
  const outputCurves = Array.from({ length: 3 }, () => tableCurve(take(outputEntries)));
  return { inputCurves, points: Array(inputs).fill(points), grid, outputCurves,
    encoding: pcs === 'XYZ ' ? 'xyz16' : sixteen ? 'lab16Legacy' : 'lab8' };
}

/** A table of lutAToBType (mAB) at `at`, of version 4; undefined where it is not of `inputs` and 3 outputs, with a grid. */
function mabAt(view: DataView, at: number, inputs: number, pcs: string): Lut | undefined {
  if (view.getUint8(at + 8) !== inputs || view.getUint8(at + 9) !== 3)
    return undefined;
  const [bAt, matrixAt, mAt, gridAt, aAt] = [12, 16, 20, 24, 28].map(field => view.getUint32(at + field));
  if (!bAt || !gridAt)
    return undefined;
  const bCurves = curvesAt(view, at + bAt, 3);
  const mCurves = mAt ? curvesAt(view, at + mAt, 3) : [identity, identity, identity];
  const aCurves = aAt ? curvesAt(view, at + aAt, inputs) : Array(inputs).fill(identity);
  if (!bCurves || !mCurves || !aCurves)
    return undefined;
  const matrix = matrixAt ? Array.from({ length: 12 }, (_, index) => s15Fixed16At(view, at + matrixAt + 4 * index)) : undefined;
  const points = Array.from({ length: inputs }, (_, index) => view.getUint8(at + gridAt + index));
  const precision = view.getUint8(at + gridAt + 16);
  if (points.some(count => count < 2) || (precision !== 1 && precision !== 2))
    return undefined;
  const grid = valuesAt(view, at + gridAt + 20, points.reduce((product, count) => product * count, 3), precision === 2);
  return { inputCurves: aCurves, points, grid, outputCurves: mCurves, matrix, bCurves, encoding: pcs === 'XYZ ' ? 'xyz16' : 'lab16' };
}

/** The colorants of sRGB adapted to D50, as sRGB's profile has them, by rows of X, Y and Z: linear sRGB to XYZ. */
const srgbToXyz = [[0.4361, 0.3851, 0.1431], [0.2225, 0.7169, 0.0606], [0.0139, 0.0971, 0.7141]];
/** XYZ of D50 to linear sRGB, by rows of red, green and blue: the inverse of srgbToXyz. */
const xyzToSrgb = (() => {
  const [[a, b, c], [d, e, f], [g, h, i]] = srgbToXyz;
  const determinant = a * (e * i - f * h) - b * (d * i - f * g) + c * (d * h - e * g);
  return Float64Array.from([e * i - f * h, c * h - b * i, b * f - c * e, f * g - d * i, a * i - c * g, c * d - a * f, d * h - e * g, b * g - a * h, a * e - b * d],
    value => value / determinant);
})();
const d50 = [0.9642, 1, 0.8249];

/** Of Lab's function f, its inverse. */
const labInverse = (t: number) => t > 6 / 29 ? t * t * t : 3 * (6 / 29) ** 2 * (t - 4 / 29);

/** sRGB's curve: of a linear value from 0 to 1, the value that sRGB writes. */
const srgbEncoded = (linear: number) => linear <= 0.0031308 ? 12.92 * linear : 1.055 * linear ** (1 / 2.4) - 0.055;

/** Writes the color of X, Y and Z of D50, white's Y being 1, as sRGB from 0 to 1 into `rgb`. */
function xyzToSrgbInto(x: number, y: number, z: number, rgb: Float64Array): void {
  rgb[0] = srgbEncoded(clamp(xyzToSrgb[0] * x + xyzToSrgb[1] * y + xyzToSrgb[2] * z));
  rgb[1] = srgbEncoded(clamp(xyzToSrgb[3] * x + xyzToSrgb[4] * y + xyzToSrgb[5] * z));
  rgb[2] = srgbEncoded(clamp(xyzToSrgb[6] * x + xyzToSrgb[7] * y + xyzToSrgb[8] * z));
}

/** Writes the color of L*, a* and b* of D50 as sRGB from 0 to 1 into `rgb`. */
function labToSrgbInto(lightness: number, a: number, b: number, rgb: Float64Array): void {
  const fy = (lightness + 16) / 116;
  xyzToSrgbInto(labInverse(fy + a / 500) * d50[0], labInverse(fy) * d50[1], labInverse(fy - b / 200) * d50[2], rgb);
}

/** Writes the color of the PCS, as `encoding` gives it from 0 to 1, as sRGB from 0 to 1 into `rgb`. */
function pcsToSrgb(pcs: ArrayLike<number>, encoding: PcsEncoding, rgb: Float64Array): void {
  // XYZ as u1Fixed15Number, of 1 at 0x8000. L* of 100 at 0xFF00 in the encoding of 16 bits of version 2, and at the
  // highest value in the others; a* and b* of 0 at 0x8000, 0x8080 and 0x80.
  if (encoding === 'xyz16')
    xyzToSrgbInto(pcs[0] * 65535 / 32768, pcs[1] * 65535 / 32768, pcs[2] * 65535 / 32768, rgb);
  else if (encoding === 'lab16Legacy')
    labToSrgbInto(pcs[0] * 65535 / 65280 * 100, pcs[1] * 65535 / 256 - 128, pcs[2] * 65535 / 256 - 128, rgb);
  else
    labToSrgbInto(pcs[0] * 100, pcs[1] * 255 - 128, pcs[2] * 255 - 128, rgb);
}

/**
 * The conversion through a table: its curves, its grid interpolated between the points around the color, and the rest.
 * TL;DR: Between n + 1 of the 2^n corners of the grid's cell around the color, 5 of CMYK's 16: from the cell's first
 * corner along the inputs, the one whose fraction across the cell is the largest first (simplex interpolation, of which
 * the tetrahedral interpolation of 3 inputs is one), exact at the grid's points and along its edges, as interpolating
 * between all the corners is.
 * Details: A pixel of CMYK takes about 130 ns on an Apple M5 with other work running: 16 ms for a thumbnail of 400
 * pixels, 0.4 s for one of 2,000, whose pixels are the averages of the image's (tiff-decoding.ts).
 */
function lutConversion(lut: Lut, colorSpace: 'GRAY' | 'CMYK'): SrgbConversion {
  const { grid, points } = lut;
  const inputs = points.length;
  // Of each input, how far apart its points are in the grid: the last varies the most.
  const strides = Int32Array.from(points, (_, index) => points.slice(index + 1).reduce((product, count) => product * count, 3));
  const fractions = new Float64Array(inputs);
  // The inputs, by their fractions, the largest first.
  const order = new Int32Array(inputs);
  const out = new Float64Array(3);
  return {
    colorSpace,
    convert: (samples, rgb) => {
      let at = 0;
      for (let index = 0; index < inputs; index++) {
        const position = lut.inputCurves[index](clamp(samples[index])) * (points[index] - 1);
        const base = Math.min(points[index] - 2, Math.floor(position));
        fractions[index] = position - base;
        at += base * strides[index];
        // Into its place among those before it.
        let place = index;
        for (; place > 0 && fractions[order[place - 1]] < fractions[index]; place--)
          order[place] = order[place - 1];
        order[place] = index;
      }
      // The cell's first corner, then the next along each input in turn, each weighed by how far the color is past it.
      let previous = 1, first = 0, second = 0, third = 0;
      for (let step = 0; step <= inputs; step++) {
        const fraction = step < inputs ? fractions[order[step]] : 0;
        const weight = previous - fraction;
        first += weight * grid[at];
        second += weight * grid[at + 1];
        third += weight * grid[at + 2];
        if (step < inputs)
          at += strides[order[step]];
        previous = fraction;
      }
      out[0] = lut.outputCurves[0](first);
      out[1] = lut.outputCurves[1](second);
      out[2] = lut.outputCurves[2](third);
      if (lut.matrix) {
        const [m00, m01, m02, m10, m11, m12, m20, m21, m22, o0, o1, o2] = lut.matrix;
        const [a, b, c] = out;
        out[0] = clamp(m00 * a + m01 * b + m02 * c + o0);
        out[1] = clamp(m10 * a + m11 * b + m12 * c + o1);
        out[2] = clamp(m20 * a + m21 * b + m22 * c + o2);
      }
      if (lut.bCurves)
        for (let channel = 0; channel < 3; channel++)
          out[channel] = lut.bCurves[channel](out[channel]);
      pcsToSrgb(out, lut.encoding, rgb);
    },
  };
}

/**
 * The conversion of the colors of an ICC profile of CMYK or of grey to sRGB; undefined for a profile of other colors, or
 * that it cannot read: whose PCS is neither XYZ nor Lab, or whose table, or curve of grey, is of a type that it does
 * not take, or larger than its tag, or past the end of the profile.
 */
export function srgbConversionOf(profile: Uint8Array): SrgbConversion | undefined {
  const view = new DataView(profile.buffer, profile.byteOffset, profile.byteLength);
  try {
    const colorSpace = signatureAt(view, 16);
    const pcs = signatureAt(view, 20);
    if ((colorSpace !== 'CMYK' && colorSpace !== 'GRAY') || (pcs !== 'XYZ ' && pcs !== 'Lab '))
      return undefined;
    const tags = new Map<string, { readonly offset: number, readonly size: number }>();
    for (let index = 0, count = view.getUint32(128); index < count && fits(view, 132 + index * 12, 1, 12); index++) {
      const entry = 132 + index * 12;
      tags.set(signatureAt(view, entry), { offset: view.getUint32(entry + 4), size: view.getUint32(entry + 8) });
    }
    /**
     * A tag's data, as its offset and size give them, which its reading keeps within, as skcms does: a RangeError past
     * them. Undefined for a tag past the end of the profile.
     */
    const dataOf = (signature: string) => {
      const tag = tags.get(signature);
      return tag && fits(view, tag.offset, tag.size, 1) ? new DataView(view.buffer, view.byteOffset + tag.offset, tag.size) : undefined;
    };
    // The offsets of lutAToB's parts are from the start of its tag.
    const inputs = colorSpace === 'CMYK' ? 4 : 1;
    const tableSignature = ['A2B0', 'A2B1', 'A2B2'].find(signature => tags.has(signature));
    if (tableSignature) {
      const table = dataOf(tableSignature);
      const type = table && signatureAt(table, 0);
      const lut = type === 'mft1' || type === 'mft2' ? mftAt(table, 0, inputs, pcs) : type === 'mAB ' ? mabAt(table, 0, inputs, pcs) : undefined;
      return lut && lutConversion(lut, colorSpace);
    }
    // Grey through its grayTRC: to Y of D50's grey of XYZ, or to L* of Lab.
    const trcData = colorSpace === 'GRAY' ? dataOf('kTRC') : undefined;
    const trc = trcData && curveAt(trcData, 0)?.curve;
    if (!trc)
      return undefined;
    return {
      colorSpace,
      convert: (samples, rgb) => {
        const value = trc(clamp(samples[0]));
        if (pcs === 'XYZ ')
          xyzToSrgbInto(d50[0] * value, value, d50[2] * value, rgb);
        else
          labToSrgbInto(value * 100, 0, 0, rgb);
      },
    };
  } catch (error) {
    if (error instanceof RangeError)
      return undefined;
    throw error;
  }
}
