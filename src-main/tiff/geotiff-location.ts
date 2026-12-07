// TL;DR: Where a GeoTIFF is: the centre of its image in latitude and longitude, from its tags of GeoTIFF, which
// readExif() gives as the location of a TIFF photo whose EXIF data have none (src-main/exif/read-exif.ts).
// Details:
// - A GeoTIFF, such as a drone's orthomosaic or a GIS's export, has no GPS data: where its pixels are is in its tags of
//   GeoTIFF (OGC GeoTIFF 1.1), in the coordinate system that its GeoKeys name, as an EPSG code or by its parameters.
// - The coordinate systems read are those of 97% of the images of drones that OpenAerialMap had on 2026-12-07: of
//   11,280, two thirds were in UTM of WGS 84, 15% in latitude and longitude of WGS 84, 11% in Web Mercator, and 5% in
//   another Transverse Mercator, UTM of another datum or a national grid, as Taiwan's TM2 and Japan's Plane Rectangular
//   CS (docs/tasks/20261201_geotiff-location/STATUS.md). So: latitude and longitude; UTM, by the EPSG codes of its
//   zones (utmGrids); a national grid of Transverse Mercator, by the EPSG codes of its zones, whose parameters are
//   EPSG's, not in the file (nationalGrids); another Transverse Mercator, by its parameters in the GeoKeys; and Web
//   Mercator.
// - Of WGS 84, and of the datums that agree with it within a few metres, which the map shows at the same place: NAD83,
//   ETRS89, SIRGAS 2000, GDA94, GDA2020, JGD2000, JGD2011 and those of the national grids (nearWgs84). An older datum,
//   as NAD27, ED50, OSGB36 or Tokyo, is tens to hundreds of metres away, which a shift of datum would correct: such a
//   GeoTIFF has no location, as it had none before, rather than one in the wrong place.
// - Not read: another projection, such as Lambert's conformal conic of the State Plane of the US and of France; the
//   grids of Transverse Mercator that nationalGrids leaves out, such as the State Plane's; and an image placed by ground
//   control points alone, a tiepoint for each.
// - The formulas, rather than a library of projections such as proj4js with EPSG's definitions: Transverse Mercator by
//   Krüger's series to the sixth order of n (C. F. F. Karney, "Transverse Mercator with an accuracy of a few
//   nanometers", J. Geodesy 85, 2011), within 0.13 mm of PROJ 9.3 up to 25° from the central meridian, the most
//   measured; and Web Mercator on a sphere of WGS 84's semi-major axis, as EPSG:3857 has it.

/** GeoTIFF's tags of a TIFF file's first page, and the size of its image, as the file holds them (tiffGeoLocation in tiff-file.ts). */
export interface GeoTiffTags {
  readonly width: number;
  readonly height: number;
  /** ModelPixelScale: the size of a pixel in X, Y and Z of the model's coordinates. */
  readonly pixelScale?: readonly number[];
  /**
   * ModelTiepoint: I, J and K of a point of the image, then X, Y and Z of the model; only the first tiepoint, which
   * places the image with ModelPixelScale. Several tiepoints without it are ground control points, not read here.
   */
  readonly tiepoint?: readonly number[];
  /** ModelTransformation: the matrix of 4 × 4 from the image to the model, row by row. */
  readonly transformation?: readonly number[];
  /** GeoKeyDirectory: a header of 4 SHORTs, then 4 for each key. */
  readonly keyDirectory: readonly number[];
  readonly doubleParams?: readonly number[];
  /** GeoAsciiParams, a byte for each character, as the keys give where their texts are by bytes. */
  readonly asciiParams?: string;
}

/** A place on WGS 84, in degrees. */
export interface GeoLocation {
  readonly latitude: number;
  readonly longitude: number;
}

const geoKey = {
  modelType: 1024, rasterType: 1025, citation: 1026,
  geodeticCrs: 2048, geodeticDatum: 2050, primeMeridian: 2051, angularUnits: 2054, angularUnitSize: 2055, ellipsoid: 2056,
  semiMajorAxis: 2057, semiMinorAxis: 2058, inverseFlattening: 2059, primeMeridianLongitude: 2061, toWgs84: 2062,
  projectedCrs: 3072, projectedCitation: 3073, projection: 3074, projectionMethod: 3075, linearUnits: 3076, linearUnitSize: 3077,
  naturalOriginLongitude: 3080, naturalOriginLatitude: 3081, falseEasting: 3082, falseNorthing: 3083,
  falseOriginLongitude: 3084, falseOriginLatitude: 3085, falseOriginEasting: 3086, falseOriginNorthing: 3087,
  centerLongitude: 3088, centerLatitude: 3089, centerEasting: 3090, centerNorthing: 3091,
  scaleAtNaturalOrigin: 3092, scaleAtCenter: 3093,
} as const;

/** The value of a GeoKey that says that the file defines it itself, by other keys. */
const userDefined = 32767;
const geoKeyDirectoryTag = 34735, geoDoubleParamsTag = 34736, geoAsciiParamsTag = 34737;

/** GTModelTypeGeoKey's projected and geographic coordinate systems, and GTRasterTypeGeoKey's PixelIsPoint. */
const projectedModel = 1, geographicModel = 2, pixelIsPoint = 2;
/** ProjCoordTransGeoKey's methods. */
const transverseMercatorMethod = 1, mercatorMethod = 7;

/**
 * The geodetic coordinate systems of EPSG, and their datums, of WGS 84 and of the datums that agree with it within a
 * few metres, which the map shows at the same place: WGS 84, NAD83 and its realizations (CSRS, HARN, NSRS2007, 2011),
 * ETRS89, SIRGAS 2000, GDA94, GDA2020, JGD2000 and JGD2011; and those of the national grids (nationalGrids): TWD97,
 * NZGD2000, TUREF, MOLDREF99, MAGNA-SIRGAS and MAGNA-SIRGAS 2018, ETRF2000-PL, SWEREF99, LKS-92, CGCS2000, DGN95
 * and KGD2002, each a realization of ITRF or of ETRS89, from which PROJ 9.3 transforms to WGS 84 without a shift. Each
 * has the ellipsoid of WGS 84 or of GRS 1980, whose semi-minor axes differ by 0.1 mm, or CGCS2000's, which is GRS
 * 1980's by its numbers.
 */
const nearWgs84 = {
  geodeticCrs: new Set([4326, 4269, 4617, 4152, 4759, 6318, 4258, 4674, 4283, 7844, 4612, 6668,
    3824, 4167, 5252, 4023, 4686, 20046, 9702, 4619, 4661, 4490, 4755, 4737]),
  datums: new Set([6326, 6269, 6140, 6152, 6759, 1116, 6258, 6674, 6283, 1168, 6612, 1128,
    1026, 6167, 1057, 1032, 6686, 1329, 1305, 6619, 6661, 1043, 6755, 6737]),
  /** EPSG's ellipsoids WGS 84, GRS 1980 and CGCS2000. */
  ellipsoids: new Set([7030, 7019, 1024]),
};

/**
 * The UTM grids of EPSG, of the datums of nearWgs84, by their codes: a run of codes for zones that follow each other,
 * the first code, the last, the zone of the first, and whether it is the southern hemisphere's, whose false northing is
 * 10,000,000 m. As EPSG lists them in PROJ 9.3's database (docs/tasks/20261201_geotiff-location/STATUS.md).
 */
const utmGrids: readonly (readonly [first: number, last: number, firstZone: number, south: boolean])[] = [
  [32601, 32660, 1, false], [32701, 32760, 1, true], // WGS 84
  [26901, 26923, 1, false], [3372, 3373, 59, false], // NAD83
  [2955, 2957, 11, false], [2958, 2962, 17, false], [3154, 3157, 7, false], [3158, 3160, 14, false], [3761, 3761, 22, false], // NAD83(CSRS)
  [3740, 3749, 10, false], [3750, 3751, 4, false], // NAD83(HARN)
  [3708, 3726, 1, false], [3706, 3707, 59, false], // NAD83(NSRS2007)
  [6330, 6348, 1, false], [6328, 6329, 59, false], // NAD83(2011)
  [25828, 25838, 28, false], // ETRS89, of which zone 38N (25838) is deprecated
  [31965, 31976, 11, false], [6210, 6211, 23, false], [31977, 31985, 17, true], [5396, 5396, 26, true], // SIRGAS 2000
  [28348, 28358, 48, true], [6736, 6737, 46, true], [6738, 6738, 59, true], // GDA94's MGA
  [7846, 7859, 46, true], // GDA2020's MGA
  [3097, 3101, 51, false], [6688, 6692, 51, false], // JGD2000, JGD2011
];

/**
 * Japan's Plane Rectangular CS I to XIX, on which Japan's public surveys are made: the latitude and the longitude of
 * each zone's origin, in degrees and minutes, of a scale of 0.9999, without a false easting or northing. EPSG's codes
 * of the zones follow each other, from those of japanPlaneRectangularCodes.
 */
const japanPlaneRectangularOrigins: readonly (readonly [latitude: number, longitude: number])[] = [
  [33, 129 + 30 / 60], [33, 131], [36, 132 + 10 / 60], [33, 133 + 30 / 60], [36, 134 + 20 / 60], [36, 136],
  [36, 137 + 10 / 60], [36, 138 + 30 / 60], [36, 139 + 50 / 60], [40, 140 + 50 / 60], [44, 140 + 15 / 60],
  [44, 142 + 15 / 60], [44, 144 + 15 / 60], [26, 142], [26, 127 + 30 / 60], [26, 124], [26, 131], [20, 136], [26, 154],
];
/** EPSG's codes of Japan's Plane Rectangular CS I of JGD2011 and of JGD2000. */
const japanPlaneRectangularCodes = [6669, 2443];

/**
 * The national grids of Transverse Mercator of EPSG, of the datums of nearWgs84, which a file names by their codes
 * alone, without their parameters, besides Japan's (japanPlaneRectangularOrigins): a run of codes for zones that
 * follow each other, the first code, the last, the latitude of the first zone's origin and its central meridian, in
 * degrees, its scale, its false easting and northing, in metres, and how far the central meridian, in degrees, and the
 * false easting, in metres, move from a zone to the next. As EPSG lists them in PROJ 9.3's database.
 * Which grids: Japan's, and those that OpenAerialMap's images of drones were in on 2026-12-07, 2.3% of them, each with
 * all of its zones, also under EPSG's other codes for the same zones, of the zone's number before the false easting or
 * of the axes in the other order. Left out (docs/tasks/20261201_geotiff-location/STATUS.md):
 * - the grids of a state, a county or a province rather than of a country, as the State Planes of the US, Canada's MTM
 *   and New Zealand's meridional circuits: 790 codes of Transverse Mercator of NAD83 and its realizations alone. The
 *   State Planes of more than half of the states are of Lambert's conformal conic, which is not read either, so that
 *   they are better taken on with it;
 * - the other national grids of these datums, of no drone's image there, as Norway's NTM, China's zones of 6° and
 *   Korea's Unified CS: each would be a row to check and to keep;
 * - South Africa's, which are south-orientated, of coordinates that grow westwards and southwards: another method.
 */
const nationalGrids: readonly (readonly [first: number, last: number, latitude: number, longitude: number, scale: number,
  falseEasting: number, falseNorthing: number, longitudeStep?: number, eastingStep?: number])[] = [
  [3825, 3826, 0, 119, 0.9999, 250_000, 0, 2], // TWD97 / TM2 zone 119 and 121, of Taiwan
  [2193, 2193, 0, 173, 0.9996, 1_600_000, 10_000_000], // NZGD2000 / New Zealand Transverse Mercator 2000
  [5253, 5259, 0, 27, 1, 500_000, 0, 3], // TUREF / TM27 to TM45, of Turkey
  [5269, 5275, 0, 27, 1, 9_500_000, 0, 3, 1_000_000], // TUREF / 3-degree Gauss-Kruger zone 9 to 15: the same zones
  [4026, 4026, 0, 28.4, 0.99994, 200_000, -5_000_000], // MOLDREF99 / Moldova TM
  // MAGNA-SIRGAS / Colombia Far West, West, Bogota, East Central and East zone, whose origin is Bogotá's observatory.
  [3114, 3118, 4 + 35 / 60 + 46.3215 / 3600, -(80 + 4 / 60 + 39.0285 / 3600), 1, 1_000_000, 1_000_000, 3],
  [9377, 9377, 4, -73, 0.9992, 5_000_000, 2_000_000], // MAGNA-SIRGAS 2018 / Origen-Nacional, of Colombia
  [3067, 3067, 0, 27, 0.9996, 500_000, 0], // ETRS89 / TM35FIN(E,N), of Finland
  [5048, 5048, 0, 27, 0.9996, 500_000, 0], // ETRS89 / TM35FIN(N,E): the same grid
  [3126, 3138, 0, 19, 1, 500_000, 0, 1], // ETRS89 / ETRS-GK19FIN to GK31FIN, of Finland
  [3873, 3885, 0, 19, 1, 19_500_000, 0, 1, 1_000_000], // ETRS89 / GK19FIN to GK31FIN: the same zones
  [3763, 3763, 39 + 40 / 60 + 5.73 / 3600, -(8 + 7 / 60 + 59.19 / 3600), 1, 0, 0], // ETRS89 / Portugal TM06
  [2176, 2179, 0, 15, 0.999923, 5_500_000, 0, 3, 1_000_000], // ETRF2000-PL / CS2000/15 to /24, of Poland
  [3006, 3006, 0, 15, 0.9996, 500_000, 0], // SWEREF99 TM, of Sweden
  [3059, 3059, 0, 24, 0.9996, 500_000, -6_000_000], // LKS-92 / Latvia TM
  [5316, 5316, 0, -7, 0.999997, 200_000, -6_000_000], // ETRS89 / Faroe TM
  [4534, 4554, 0, 75, 1, 500_000, 0, 3], // CGCS2000 / 3-degree Gauss-Kruger CM 75E to 135E, of China
  [4513, 4533, 0, 75, 1, 25_500_000, 0, 3, 1_000_000], // CGCS2000 / 3-degree Gauss-Kruger zone 25 to 45: the same zones
  [23830, 23845, 0, 94.5, 0.9999, 200_000, 1_500_000, 3], // DGN95 / Indonesia TM-3 zone 46.2 to 54.1
  [5185, 5188, 38, 125, 1, 200_000, 600_000, 2], // KGD2002 / West, Central, East and East Sea Belt 2010, of Korea
];

/** EPSG's codes of Web Mercator: WGS 84 / Pseudo-Mercator, and the deprecated Popular Visualisation CRS / Mercator. */
const webMercatorCodes = new Set([3857, 3785]);
/** EPSG's conversions UTM zone 1N to 60N, and 1S to 60S, which ProjectionGeoKey may name. */
const utmNorthConversions = 16000, utmSouthConversions = 16100;

/** The units of length of EPSG, in metres: metre, foot, US survey foot. */
const linearUnits: Readonly<Record<number, number>> = { 9001: 1, 9002: 0.3048, 9003: 1200 / 3937 };
/** The units of angle of EPSG, in degrees: radian, degree, arc-minute, arc-second, grad, gon, and degree again. */
const angularUnits: Readonly<Record<number, number>> = { 9101: 180 / Math.PI, 9102: 1, 9103: 1 / 60, 9104: 1 / 3600, 9105: 0.9, 9106: 0.9, 9122: 1 };
/** EPSG's Greenwich, the prime meridian of every datum of nearWgs84. */
const greenwich = 8901;

/** A text that names Web Mercator, as GDAL writes it in GTCitationGeoKey, and Esri in PCSCitationGeoKey. */
const webMercatorCitation = /pseudo[-_ ]?mercator|web[-_ ]?mercator|auxiliary[-_ ]?sphere|popular[-_ ]?visuali[sz]ation/i;

type GeoKeyValue = number | readonly number[] | string;

/**
 * The GeoKeys of `tags`, by their IDs: a SHORT, as a number; DOUBLEs of GeoDoubleParams, as a number for one of them,
 * or else an array; a text of GeoAsciiParams, without the '|' that ends it. A key whose values are not where it says is
 * left out. Undefined where the directory's header is not that of GeoTIFF 1.x.
 */
function geoKeysOf(tags: GeoTiffTags): Map<number, GeoKeyValue> | undefined {
  const directory = tags.keyDirectory;
  if (directory.length < 4 || directory[0] !== 1)
    return undefined;
  const keys = new Map<number, GeoKeyValue>();
  const count = Math.min(directory[3], Math.floor((directory.length - 4) / 4));
  for (let index = 0; index < count; index++) {
    const [id, location, valueCount, valueOffset] = directory.slice(4 + 4 * index, 8 + 4 * index);
    if (location === 0) {
      keys.set(id, valueOffset);
    } else if (location === geoDoubleParamsTag) {
      const values = tags.doubleParams?.slice(valueOffset, valueOffset + valueCount);
      if (values?.length === valueCount && valueCount > 0)
        keys.set(id, valueCount === 1 ? values[0] : values);
    } else if (location === geoAsciiParamsTag) {
      const text = tags.asciiParams?.slice(valueOffset, valueOffset + valueCount);
      if (text?.length === valueCount)
        keys.set(id, text.replace(/[|\0]+$/, ''));
    } else if (location === geoKeyDirectoryTag) {
      const values = directory.slice(valueOffset, valueOffset + valueCount);
      if (values.length === valueCount && valueCount > 0)
        keys.set(id, valueCount === 1 ? values[0] : values);
    }
  }
  return keys;
}

const numberOf = (keys: Map<number, GeoKeyValue>, id: number): number | undefined => {
  const value = keys.get(id);
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
};

const textOf = (keys: Map<number, GeoKeyValue>, id: number): string => {
  const value = keys.get(id);
  return typeof value === 'string' ? value : '';
};

/** Whether `value` is defined and not user-defined, as an EPSG code that a key gives. */
const isCode = (value: number | undefined): value is number => value !== undefined && value !== userDefined;

/**
 * Whether the datum of the coordinate system is WGS 84, or agrees with it within a few metres (nearWgs84): by its EPSG
 * code, or by its datum's, or, for a datum that the file defines itself, as GDAL writes one of `+ellps=GRS80`, by its
 * ellipsoid, of WGS 84 or GRS 1980, without a shift to WGS 84 (TOWGS84) that is not zero.
 */
function isNearWgs84(keys: Map<number, GeoKeyValue>): boolean {
  const crs = numberOf(keys, geoKey.geodeticCrs);
  if (isCode(crs))
    return nearWgs84.geodeticCrs.has(crs);
  const datum = numberOf(keys, geoKey.geodeticDatum);
  if (isCode(datum))
    return nearWgs84.datums.has(datum);
  const shift = keys.get(geoKey.toWgs84);
  if (shift !== undefined && [shift].flat().some(value => value !== 0))
    return false;
  const ellipsoid = numberOf(keys, geoKey.ellipsoid);
  if (isCode(ellipsoid))
    return nearWgs84.ellipsoids.has(ellipsoid);
  // WGS 84's semi-major axis, and its flattening or GRS 1980's, by the inverse flattening or by the semi-minor axis.
  const semiMajor = numberOf(keys, geoKey.semiMajorAxis), semiMinor = numberOf(keys, geoKey.semiMinorAxis);
  const inverseFlattening = numberOf(keys, geoKey.inverseFlattening);
  return semiMajor !== undefined && Math.abs(semiMajor - 6_378_137) < 0.001
    && (inverseFlattening !== undefined ? Math.abs(inverseFlattening - 298.25722) < 0.00001
      : semiMinor !== undefined && Math.abs(semiMinor - 6_356_752.3142) < 0.001);
}

/** Whether the prime meridian is Greenwich, as the datums of nearWgs84 have it. */
function hasGreenwichMeridian(keys: Map<number, GeoKeyValue>): boolean {
  const meridian = numberOf(keys, geoKey.primeMeridian);
  return (!isCode(meridian) || meridian === greenwich) && !numberOf(keys, geoKey.primeMeridianLongitude);
}

/** The size of the unit of length, in metres: by its EPSG code, or by its size; a metre where none is given. */
function metresOf(keys: Map<number, GeoKeyValue>): number | undefined {
  const unit = numberOf(keys, geoKey.linearUnits);
  const size = unit === undefined ? 1 : unit === userDefined ? numberOf(keys, geoKey.linearUnitSize) : linearUnits[unit];
  return size !== undefined && size > 0 ? size : undefined;
}

/** The size of the unit of angle, in degrees: by its EPSG code, or by its size, in radians; a degree where none is given. */
function degreesOf(keys: Map<number, GeoKeyValue>): number | undefined {
  const unit = numberOf(keys, geoKey.angularUnits);
  const size = unit === undefined ? 1 : unit === userDefined ? (numberOf(keys, geoKey.angularUnitSize) ?? 0) * 180 / Math.PI : angularUnits[unit];
  return size !== undefined && size > 0 ? size : undefined;
}

/** How a point of the model's coordinates becomes a place, in degrees, whose longitude may be beyond -180 to 180. */
type ToPlace = (x: number, y: number) => GeoLocation;
const toDegrees = (radians: number) => radians * 180 / Math.PI;

/** WGS 84's ellipsoid, for every datum of nearWgs84: GRS 1980's differs by 0.1 mm in its semi-minor axis. */
const semiMajorAxis = 6_378_137;
const flattening = 1 / 298.257223563;
const eccentricity = Math.sqrt(flattening * (2 - flattening));
/** The third flattening, of which Krüger's series are written. */
const n = flattening / (2 - flattening);
/** The rectifying radius: a meridian's length is 2π of it. */
const rectifyingRadius = semiMajorAxis / (1 + n) * (1 + n ** 2 / 4 + n ** 4 / 64 + n ** 6 / 256);
/** Krüger's series (Karney 2011, eqs. 35, 36 and 11): from the conformal sphere to the projection, back, and from the conformal latitude to the latitude. */
const alpha = [
  n / 2 - 2 / 3 * n ** 2 + 5 / 16 * n ** 3 + 41 / 180 * n ** 4 - 127 / 288 * n ** 5 + 7891 / 37800 * n ** 6,
  13 / 48 * n ** 2 - 3 / 5 * n ** 3 + 557 / 1440 * n ** 4 + 281 / 630 * n ** 5 - 1983433 / 1935360 * n ** 6,
  61 / 240 * n ** 3 - 103 / 140 * n ** 4 + 15061 / 26880 * n ** 5 + 167603 / 181440 * n ** 6,
  49561 / 161280 * n ** 4 - 179 / 168 * n ** 5 + 6601661 / 7257600 * n ** 6,
  34729 / 80640 * n ** 5 - 3418889 / 1995840 * n ** 6,
  212378941 / 319334400 * n ** 6,
];
const beta = [
  n / 2 - 2 / 3 * n ** 2 + 37 / 96 * n ** 3 - 1 / 360 * n ** 4 - 81 / 512 * n ** 5 + 96199 / 604800 * n ** 6,
  1 / 48 * n ** 2 + 1 / 15 * n ** 3 - 437 / 1440 * n ** 4 + 46 / 105 * n ** 5 - 1118711 / 3870720 * n ** 6,
  17 / 480 * n ** 3 - 37 / 840 * n ** 4 - 209 / 4480 * n ** 5 + 5569 / 90720 * n ** 6,
  4397 / 161280 * n ** 4 - 11 / 504 * n ** 5 - 830251 / 7257600 * n ** 6,
  4583 / 161280 * n ** 5 - 108847 / 3991680 * n ** 6,
  20648693 / 638668800 * n ** 6,
];
const delta = [
  2 * n - 2 / 3 * n ** 2 - 2 * n ** 3 + 116 / 45 * n ** 4 + 26 / 45 * n ** 5 - 2854 / 675 * n ** 6,
  7 / 3 * n ** 2 - 8 / 5 * n ** 3 - 227 / 45 * n ** 4 + 2704 / 315 * n ** 5 + 2323 / 945 * n ** 6,
  56 / 15 * n ** 3 - 136 / 35 * n ** 4 - 1262 / 105 * n ** 5 + 73814 / 2835 * n ** 6,
  4279 / 630 * n ** 4 - 332 / 35 * n ** 5 - 399572 / 14175 * n ** 6,
  4174 / 315 * n ** 5 - 144838 / 6237 * n ** 6,
  601676 / 22275 * n ** 6,
];

/** The northing on the central meridian at `latitude`, in radians, in units of the rectifying radius. */
function meridianNorthingOf(latitude: number): number {
  const conformal = Math.atan(Math.sinh(Math.asinh(Math.tan(latitude)) - eccentricity * Math.atanh(eccentricity * Math.sin(latitude))));
  return conformal + alpha.reduce((sum, coefficient, index) => sum + coefficient * Math.sin(2 * (index + 1) * conformal), 0);
}

/** Parameters of Transverse Mercator, in metres and radians. */
interface TransverseMercator {
  readonly centralMeridian: number;
  readonly originLatitude: number;
  readonly scale: number;
  readonly falseEasting: number;
  readonly falseNorthing: number;
}

/** The inverse of Transverse Mercator, of easting `x` and northing `y` in metres, by Krüger's series. */
function fromTransverseMercator(projection: TransverseMercator): ToPlace {
  const { centralMeridian, originLatitude, scale, falseEasting, falseNorthing } = projection;
  const originNorthing = meridianNorthingOf(originLatitude);
  return (x, y) => {
    const xi = (y - falseNorthing) / (scale * rectifyingRadius) + originNorthing;
    const eta = (x - falseEasting) / (scale * rectifyingRadius);
    let xiOnSphere = xi, etaOnSphere = eta;
    beta.forEach((coefficient, index) => {
      const j = 2 * (index + 1);
      xiOnSphere -= coefficient * Math.sin(j * xi) * Math.cosh(j * eta);
      etaOnSphere -= coefficient * Math.cos(j * xi) * Math.sinh(j * eta);
    });
    const conformal = Math.asin(Math.sin(xiOnSphere) / Math.cosh(etaOnSphere));
    const latitude = conformal + delta.reduce((sum, coefficient, index) => sum + coefficient * Math.sin(2 * (index + 1) * conformal), 0);
    return { latitude: toDegrees(latitude), longitude: toDegrees(centralMeridian + Math.atan2(Math.sinh(etaOnSphere), Math.cos(xiOnSphere))) };
  };
}

/** UTM's zone `zone` of the northern or southern hemisphere. */
const utm = (zone: number, south: boolean): TransverseMercator => ({
  centralMeridian: (6 * zone - 183) * Math.PI / 180, originLatitude: 0, scale: 0.9996, falseEasting: 500_000,
  falseNorthing: south ? 10_000_000 : 0,
});

/** Transverse Mercator of its origin at `latitude` and `longitude`, in degrees. */
const transverseMercator = (latitude: number, longitude: number, scale: number, falseEasting: number, falseNorthing: number): TransverseMercator => ({
  originLatitude: latitude * Math.PI / 180, centralMeridian: longitude * Math.PI / 180, scale, falseEasting, falseNorthing,
});

/** The zone of a national grid by its EPSG code (nationalGrids, japanPlaneRectangularOrigins); undefined for another code. */
function nationalGridOf(code: number): TransverseMercator | undefined {
  for (const first of japanPlaneRectangularCodes) {
    const origin = japanPlaneRectangularOrigins[code - first];
    if (origin)
      return transverseMercator(...origin, 0.9999, 0, 0);
  }
  const grid = nationalGrids.find(([first, last]) => code >= first && code <= last);
  if (!grid)
    return undefined;
  const [first, , latitude, longitude, scale, falseEasting, falseNorthing, longitudeStep = 0, eastingStep = 0] = grid;
  const zone = code - first;
  return transverseMercator(latitude, longitude + zone * longitudeStep, scale, falseEasting + zone * eastingStep, falseNorthing);
}

/**
 * The inverse of Web Mercator, of easting `x` and northing `y` in metres, on a sphere of WGS 84's semi-major axis, of
 * the central meridian `centralMeridian` in radians.
 */
const fromWebMercator = (centralMeridian = 0, falseEasting = 0, falseNorthing = 0): ToPlace => (x, y) => ({
  longitude: toDegrees(centralMeridian + (x - falseEasting) / semiMajorAxis),
  latitude: toDegrees(Math.atan(Math.sinh((y - falseNorthing) / semiMajorAxis))),
});

/** The first of the keys `ids` that has a number, in `unit`; `fallback` where none has. */
function parameterOf(keys: Map<number, GeoKeyValue>, ids: readonly number[], unit: number, fallback: number): number {
  for (const id of ids) {
    const value = numberOf(keys, id);
    if (value !== undefined)
      return value * unit;
  }
  return fallback;
}

/**
 * Transverse Mercator by its parameters in the GeoKeys, in the units of length and angle of the coordinate system,
 * with the keys in which libgeotiff also looks for them where the first is not there.
 */
function transverseMercatorOfKeys(keys: Map<number, GeoKeyValue>, metres: number, radians: number): TransverseMercator {
  return {
    centralMeridian: parameterOf(keys, [geoKey.naturalOriginLongitude, geoKey.falseOriginLongitude, geoKey.centerLongitude], radians, 0),
    originLatitude: parameterOf(keys, [geoKey.naturalOriginLatitude, geoKey.falseOriginLatitude, geoKey.centerLatitude], radians, 0),
    scale: parameterOf(keys, [geoKey.scaleAtNaturalOrigin, geoKey.scaleAtCenter], 1, 1),
    falseEasting: parameterOf(keys, [geoKey.falseEasting, geoKey.falseOriginEasting, geoKey.centerEasting], metres, 0),
    falseNorthing: parameterOf(keys, [geoKey.falseNorthing, geoKey.falseOriginNorthing, geoKey.centerNorthing], metres, 0),
  };
}

/**
 * Whether a projection of Mercator that the file defines itself is Web Mercator: on a sphere of WGS 84's semi-major
 * axis, as GDAL wrote Google's 900913, or named so in a citation, as GDAL and Esri write it of WGS 84's ellipsoid,
 * which EPSG:3857 projects as a sphere.
 */
function isWebMercator(keys: Map<number, GeoKeyValue>): boolean {
  const semiMajor = numberOf(keys, geoKey.semiMajorAxis), semiMinor = numberOf(keys, geoKey.semiMinorAxis);
  const onSphere = semiMajor === semiMajorAxis && (semiMinor === semiMajorAxis || numberOf(keys, geoKey.inverseFlattening) === 0);
  return onSphere || webMercatorCitation.test(`${textOf(keys, geoKey.citation)} ${textOf(keys, geoKey.projectedCitation)}`);
}

/**
 * How the model's coordinates of a projected coordinate system, in metres, become a place; undefined for one that is
 * not read here. `metres` is the size of its unit of length, in which the GeoKeys give the false easting and northing.
 */
function projectedToPlace(keys: Map<number, GeoKeyValue>, metres: number): ToPlace | undefined {
  const code = numberOf(keys, geoKey.projectedCrs);
  if (isCode(code)) {
    if (webMercatorCodes.has(code))
      return fromWebMercator();
    const grid = utmGrids.find(([first, last]) => code >= first && code <= last);
    const projection = grid ? utm(grid[2] + code - grid[0], grid[3]) : nationalGridOf(code);
    return projection && fromTransverseMercator(projection);
  }
  const degrees = degreesOf(keys);
  if (degrees === undefined)
    return undefined;
  const radians = degrees * Math.PI / 180;
  const method = numberOf(keys, geoKey.projectionMethod);
  const projection = numberOf(keys, geoKey.projection);
  // Web Mercator is of WGS 84 whatever the datum that the file gives, as EPSG:3857 projects WGS 84's places on a sphere.
  if (method === mercatorMethod && !isCode(projection))
    return isWebMercator(keys) ? fromWebMercator(parameterOf(keys, [geoKey.naturalOriginLongitude], radians, 0),
      parameterOf(keys, [geoKey.falseEasting], metres, 0), parameterOf(keys, [geoKey.falseNorthing], metres, 0)) : undefined;
  if (!isNearWgs84(keys) || !hasGreenwichMeridian(keys))
    return undefined;
  if (isCode(projection)) {
    const north = projection - utmNorthConversions, south = projection - utmSouthConversions;
    return north >= 1 && north <= 60 ? fromTransverseMercator(utm(north, false))
      : south >= 1 && south <= 60 ? fromTransverseMercator(utm(south, true)) : undefined;
  }
  return method === transverseMercatorMethod ? fromTransverseMercator(transverseMercatorOfKeys(keys, metres, radians)) : undefined;
}

/** The centre of the image, in the model's coordinates: as ModelTransformation says, or else ModelPixelScale and a tiepoint. */
function centreOf(tags: GeoTiffTags, pointPixels: boolean): { x: number, y: number } | undefined {
  // The pixels of PixelIsArea cover the image from 0 to its size, and those of PixelIsPoint are at 0 to its size - 1.
  const column = pointPixels ? (tags.width - 1) / 2 : tags.width / 2, row = pointPixels ? (tags.height - 1) / 2 : tags.height / 2;
  const matrix = tags.transformation;
  if (matrix?.length === 16)
    return { x: matrix[0] * column + matrix[1] * row + matrix[3], y: matrix[4] * column + matrix[5] * row + matrix[7] };
  const [scaleX, scaleY] = tags.pixelScale ?? [];
  const [i, j, , x, y] = tags.tiepoint ?? [];
  if (scaleX === undefined || scaleY === undefined || y === undefined)
    return undefined;
  return { x: x + (column - i) * scaleX, y: y - (row - j) * scaleY };
}

/**
 * The centre of a GeoTIFF's image in latitude and longitude of WGS 84, by its tags of GeoTIFF; undefined where they do
 * not place it, or place it in a coordinate system that is not read here.
 */
export function geoTiffLocation(tags: GeoTiffTags): GeoLocation | undefined {
  const keys = geoKeysOf(tags);
  if (!keys || tags.width <= 0 || tags.height <= 0)
    return undefined;
  const centre = centreOf(tags, numberOf(keys, geoKey.rasterType) === pixelIsPoint);
  if (!centre || !Number.isFinite(centre.x) || !Number.isFinite(centre.y))
    return undefined;
  const model = numberOf(keys, geoKey.modelType);
  // GDAL writes a projected coordinate system of Esri's, as Web Mercator, of a model type that the file defines itself.
  const projected = model === projectedModel || (!isCode(model)
    && [geoKey.projectedCrs, geoKey.projection, geoKey.projectionMethod].some(id => keys.has(id)));
  let place: GeoLocation | undefined;
  if (projected) {
    const metres = metresOf(keys);
    if (metres !== undefined)
      place = projectedToPlace(keys, metres)?.(centre.x * metres, centre.y * metres);
  } else if (model === geographicModel || (!isCode(model) && keys.has(geoKey.geodeticCrs))) {
    const degrees = degreesOf(keys);
    if (degrees !== undefined && isNearWgs84(keys) && hasGreenwichMeridian(keys))
      place = { longitude: centre.x * degrees, latitude: centre.y * degrees };
  }
  if (!place)
    return undefined;
  const { latitude } = place;
  // From -180 to 180, as a zone next to the antimeridian, or a longitude written from 0 to 360, may give beyond it.
  const longitude = Math.abs(place.longitude) <= 180 ? place.longitude : (place.longitude % 360 + 540) % 360 - 180;
  return Number.isFinite(latitude) && Number.isFinite(longitude) && Math.abs(latitude) <= 90 ? { latitude, longitude } : undefined;
}
