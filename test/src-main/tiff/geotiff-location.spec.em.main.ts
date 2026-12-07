import assert from 'assert';
import { geoTiffLocation, type GeoLocation, type GeoTiffTags } from '../../../src-main/tiff/geotiff-location.js';
import { geoKeyDirectoryOf, geoTiffAsGdalWrites, type GeoTiffSpec } from '../../test-util/tiff-file.mjs';

// The places of the test photos (test/test-resources/actual-photos/), and where PROJ 9.3 projects them, through pyproj
// 3.6.1, in the coordinate systems that GDAL 3.9.3 wrote of them (docs/tasks/20261201_geotiff-location/STATUS.md).
const kobe = { latitude: 34.688075, longitude: 135.195861 };
const goldCoast = { latitude: -28.006441666666667, longitude: 153.42967222222222 };
const applePark = { latitude: 37.33255833333334, longitude: -122.00566111111111 };
const unga = { latitude: 35.91480277777778, longitude: 139.91087222222222 };

/** GeoKeys of a Transverse Mercator that the file defines itself, of GRS 1980, as GDAL writes `+ellps=GRS80`. */
const grs80Keys: GeoTiffSpec['keys'] = [
  [1024, 1], [1025, 1], [1026, 'unknown'], [2048, 32767],
  [2049, 'GCS Name = unknown|Datum = Unknown based on GRS 1980 ellipsoid|Primem = Greenwich|'], [2050, 32767], [2054, 9102],
  [2056, 7019], [2057, [6378137]], [2059, [298.257222101]], [2061, [0]], [3072, 32767],
];

/** Esri's description of Web Mercator, which GDAL writes in PCSCitationGeoKey too. */
const esriWebMercator = 'ESRI PE String = PROJCS["WGS_1984_Web_Mercator_Auxiliary_Sphere",GEOGCS["GCS_WGS_1984",'
  + 'DATUM["D_WGS_1984",SPHEROID["WGS_1984",6378137.0,298.257223563]],PRIMEM["Greenwich",0.0],'
  + 'UNIT["Degree",0.0174532925199433]],PROJECTION["Mercator_Auxiliary_Sphere"],PARAMETER["False_Easting",0.0],'
  + 'PARAMETER["False_Northing",0.0],PARAMETER["Central_Meridian",0.0],PARAMETER["Standard_Parallel_1",0.0],'
  + 'PARAMETER["Auxiliary_Sphere_Type",0.0],UNIT["Meter",1.0]]';

/** The tags of an image of 4,000 × 3,000 pixels of `pixelSize`, as a drone's orthomosaic, whose centre is at `x`, `y`. */
function imageAt(x: number, y: number, keys: GeoTiffSpec['keys'], pixelSize = 0.05): GeoTiffTags {
  return {
    width: 4000, height: 3000, pixelScale: [pixelSize, pixelSize, 0], tiepoint: [0, 0, 0, x - 2000 * pixelSize, y + 1500 * pixelSize, 0],
    ...geoKeyDirectoryOf(keys),
  };
}

/** The tags that geoTiffAsGdalWrites() makes, of an image of 4,000 × 3,000 pixels of 5 cm whose centre is at `x`, `y`. */
function asGdalWritesAt(x: number, y: number, epsg: number, citation: string, geographic = false): GeoTiffTags {
  const pixelSize = geographic ? 0.0000005 : 0.05;
  const { pixelScale, tiepoints, keys } = geoTiffAsGdalWrites({ epsg, citation, geographic, x: x - 2000 * pixelSize, y: y + 1500 * pixelSize, pixelSize });
  return { width: 4000, height: 3000, pixelScale, tiepoint: tiepoints, ...geoKeyDirectoryOf(keys) };
}

/** Asserts that `location` is `expected`, within 1e-8 degrees, about 1 mm. */
function assertAt(location: GeoLocation | undefined, expected: GeoLocation, message?: string): void {
  assert(location, message ?? 'There is no location.');
  assert(Math.abs(location.latitude - expected.latitude) < 1e-8 && Math.abs(location.longitude - expected.longitude) < 1e-8,
    `${message ?? ''} ${JSON.stringify(location)} is not ${JSON.stringify(expected)}.`);
}

describe('Where a GeoTIFF is, by its tags of GeoTIFF (in main process)', () => {
  it('places an image in UTM of WGS 84 at its centre, north and south of the equator', () => {
    assertAt(geoTiffLocation(asGdalWritesAt(517940.2109702531, 3838470.1080686646, 32653, 'WGS 84 / UTM zone 53N')), kobe);
    assertAt(geoTiffLocation(asGdalWritesAt(542244.1674840113, 6902009.67228534, 32756, 'WGS 84 / UTM zone 56S')), goldCoast);
  });

  it('places an image in latitude and longitude, of WGS 84 and of a datum that agrees with it', () => {
    assertAt(geoTiffLocation(asGdalWritesAt(kobe.longitude, kobe.latitude, 4326, 'WGS 84', true)), kobe);
    assertAt(geoTiffLocation(asGdalWritesAt(unga.longitude, unga.latitude, 6668, 'JGD2011', true)), unga);
    // Of the datum of a national grid, and of a datum that the file defines itself, of CGCS2000's ellipsoid.
    assertAt(geoTiffLocation(asGdalWritesAt(121.5645, 25.034, 3824, 'TWD97', true)), { latitude: 25.034, longitude: 121.5645 });
    const ofCgcs2000 = imageAt(114.0579, 22.5431, [[1024, 2], [2048, 32767], [2050, 32767], [2054, 9102], [2056, 1024]], 1e-6);
    assertAt(geoTiffLocation(ofCgcs2000), { latitude: 22.5431, longitude: 114.0579 });
    // A longitude written from 0 to 360, as a GIS may.
    assertAt(geoTiffLocation(asGdalWritesAt(360 + applePark.longitude, applePark.latitude, 4326, 'WGS 84', true)), applePark);
    // In radians, which the GeoKeys say.
    const inRadians = imageAt(unga.longitude * Math.PI / 180, unga.latitude * Math.PI / 180, [[1024, 2], [2048, 4326], [2054, 9101]], 1e-8);
    assertAt(geoTiffLocation(inRadians), unga);
  });

  it('places an image in UTM of the datums that agree with WGS 84 within a few metres, by their EPSG codes', () => {
    assertAt(geoTiffLocation(asGdalWritesAt(542244.1674841641, 6902009.672375936, 7856, 'GDA2020 / MGA zone 56')), goldCoast, 'GDA2020');
    assertAt(geoTiffLocation(asGdalWritesAt(588086.7473619715, 4132228.743935086, 26910, 'NAD83 / UTM zone 10N')), applePark, 'NAD83');
    assertAt(geoTiffLocation(asGdalWritesAt(401732.16756731615, 3975046.7971626744, 6691, 'JGD2011 / UTM zone 54N')), unga, 'JGD2011');
    assertAt(geoTiffLocation(asGdalWritesAt(362705.634104228, 5762926.812790221, 25833, 'ETRS89 / UTM zone 33N')),
      { latitude: 52, longitude: 13 }, 'ETRS89');
    assertAt(geoTiffLocation(asGdalWritesAt(683476.5090749968, 7460687.308290513, 31983, 'SIRGAS 2000 / UTM zone 23S')),
      { latitude: -22.9519, longitude: -43.2105 }, 'SIRGAS 2000');
  });

  it('places an image in a national grid of Transverse Mercator by its EPSG code alone, whose parameters are not in the file', () => {
    // Japan's Plane Rectangular CS, of JGD2011 and of JGD2000, whose zones' origins do not follow each other.
    assertAt(geoTiffLocation(asGdalWritesAt(6998.004975854255, -9449.60844821748, 6677, 'JGD2011 / Japan Plane Rectangular CS IX')), unga, 'IX');
    assertAt(geoTiffLocation(asGdalWritesAt(79029.35933060909, -145200.91201166803, 2447, 'JGD2000 / Japan Plane Rectangular CS V')), kobe, 'V');
    // Zones whose central meridians follow each other, of false eastings that follow each other too, or that begin with
    // the zone's number.
    const taipei = { latitude: 25.034, longitude: 121.5645 }, shenzhen = { latitude: 22.5431, longitude: 114.0579 };
    assertAt(geoTiffLocation(asGdalWritesAt(306965.5326095872, 2769662.2236887086, 3826, 'TWD97 / TM2 zone 121')), taipei, 'TWD97');
    assertAt(geoTiffLocation(asGdalWritesAt(505955.84617369174, 2493941.2457406837, 4547, 'CGCS2000 / 3-degree Gauss-Kruger CM 114E')),
      shenzhen, 'CGCS2000 CM 114E');
    assertAt(geoTiffLocation(asGdalWritesAt(38505955.84617369, 2493941.2457406837, 4526, 'CGCS2000 / 3-degree Gauss-Kruger zone 38')),
      shenzhen, 'CGCS2000 zone 38');
    assertAt(geoTiffLocation(asGdalWritesAt(7500833.512392671, 5788456.486539315, 2178, 'ETRF2000-PL / CS2000/21')),
      { latitude: 52.2297, longitude: 21.0122 }, 'CS2000/21');
    // Of an origin away from the equator, or a false northing.
    assertAt(geoTiffLocation(asGdalWritesAt(1748735.5530602792, 5427916.478887198, 2193, 'NZGD2000 / New Zealand Transverse Mercator 2000')),
      { latitude: -41.2865, longitude: 174.7762 }, 'NZTM');
    assertAt(geoTiffLocation(asGdalWritesAt(1000599.9862806695, 1012694.7222278307, 3116, 'MAGNA-SIRGAS / Colombia Bogota zone')),
      { latitude: 4.711, longitude: -74.0721 }, 'Bogota zone');
    assertAt(geoTiffLocation(asGdalWritesAt(198056.36673702704, 551885.0305887164, 5186, 'KGD2002 / Central Belt 2010')),
      { latitude: 37.5665, longitude: 126.978 }, 'Central Belt 2010');
  });

  it('places an image in Transverse Mercator whose parameters the GeoKeys give, in metres or in feet, as GDAL writes them', () => {
    // Japan's Plane Rectangular CS IX, of a datum of GRS 1980 that the file defines itself.
    const ix = imageAt(6998.004975854255, -9449.60844821748, [...grs80Keys, [3074, 32767], [3075, 1], [3076, 9001], [3080, [139.833333333333]],
      [3081, [36]], [3082, [0]], [3083, [0]], [3092, [0.9999]]]);
    assertAt(geoTiffLocation(ix), unga);
    // In US survey feet, of which the false easting and northing are given too.
    const inFeet = imageAt(520187.1002165209, 1002963.0755182734, [...grs80Keys, [3059, 1], [3074, 32767], [3075, 1], [3076, 9003],
      [3080, [-85.6666666666667]], [3081, [37.5]], [3082, [328083.333333333]], [3083, [820208.333333333]], [3092, [0.999966667]]], 0.2);
    assertAt(geoTiffLocation(inFeet), { latitude: 38, longitude: -85 });
    // UTM by ProjectionGeoKey, as GDAL writes a Transverse Mercator whose parameters are UTM's.
    assertAt(geoTiffLocation(imageAt(401732.16756731615, 3975046.7971626744, [...grs80Keys, [3074, 16054], [3076, 9001]])), unga);
  });

  it('places an image in Web Mercator, by its EPSG code, or as GDAL and Esri write it, or on a sphere as GDAL wrote Google\'s', () => {
    const [x, y] = [-13581608.06878559, 4485563.060943195];
    assertAt(geoTiffLocation(asGdalWritesAt(x, y, 3857, 'WGS 84 / Pseudo-Mercator')), applePark);
    // GDAL writes a model type that the file defines itself, and the projection's parameters.
    const mercator: GeoTiffSpec['keys'] = [[1024, 32767], [1025, 1], [3072, 32767], [3074, 32767], [3075, 7], [3076, 9001],
      [3080, [0]], [3081, [0]], [3082, [0]], [3083, [0]], [3092, [1]]];
    const asEsri = imageAt(x, y, [...mercator, [1026, 'WGS 84 / Pseudo-Mercator'], [2048, 4326], [2049, 'WGS 84'], [2054, 9102],
      [2057, [6378137]], [2059, [298.257223563]], [3073, esriWebMercator]]);
    assertAt(geoTiffLocation(asEsri), applePark);
    const onSphere = imageAt(x, y, [...mercator, [2048, 32767], [2050, 32767], [2056, 32767], [2057, [6378137]], [2058, [6378137]]]);
    assertAt(geoTiffLocation(onSphere), applePark);
  });

  it('takes the centre of the pixels, of PixelIsArea or PixelIsPoint, and of an image turned by ModelTransformation', () => {
    const [x, y] = [517940.2109702531, 3838470.1080686646];
    const area = asGdalWritesAt(x, y, 32653, 'WGS 84 / UTM zone 53N');
    // GDAL writes the tiepoint of PixelIsPoint at the centre of the first pixel, half a pixel from its corner.
    const [i, j, k, cornerX, cornerY, z] = area.tiepoint;
    const point = { ...area, tiepoint: [i, j, k, cornerX + 0.025, cornerY - 0.025, z],
      keyDirectory: area.keyDirectory.map((value, index) => area.keyDirectory[index - 3] === 1025 ? 2 : value) };
    assert.notDeepStrictEqual(point.keyDirectory, area.keyDirectory);
    assertAt(geoTiffLocation(point), kobe);
    // Turned by 30 degrees, of pixels of 5 cm.
    const [cos, sin] = [0.05 * Math.cos(Math.PI / 6), 0.05 * Math.sin(Math.PI / 6)];
    const turned = { width: 4000, height: 3000, keyDirectory: area.keyDirectory, asciiParams: area.asciiParams,
      transformation: [cos, sin, 0, x - 2000 * cos - 1500 * sin, sin, -cos, 0, y - 2000 * sin + 1500 * cos, 0, 0, 0, 0, 0, 0, 0, 1] };
    assertAt(geoTiffLocation(turned), kobe);
  });

  it('gives a longitude within -180 to 180 next to the antimeridian', () => {
    // UTM zone 1S, of which the central meridian is 177°W, west of the antimeridian.
    assertAt(geoTiffLocation(asGdalWritesAt(159233.76057521458, 8117660.681860423, 32701, 'WGS 84 / UTM zone 1S')),
      { latitude: -17, longitude: 179.8 });
  });

  it('gives no location in an older datum, tens to hundreds of metres from WGS 84, nor in a projection or a grid that is not read', () => {
    const projected = (epsg: number, citation: string) => asGdalWritesAt(500000, 4000000, epsg, citation);
    for (const [epsg, citation] of [[26711, 'NAD27 / UTM zone 11N'], [27700, 'OSGB36 / British National Grid'],
      [30169, 'Tokyo / Japan Plane Rectangular CS IX'], [3828, 'TWD67 / TM2 zone 121'], [2154, 'RGF93 v1 / Lambert-93'],
      [3395, 'WGS 84 / World Mercator'], [2965, 'NAD83 / Indiana East (ftUS)'], [2053, 'Hartebeesthoek94 / Lo29']] as const)
      assert.strictEqual(geoTiffLocation(projected(epsg, citation)), undefined, citation);
    assert.strictEqual(geoTiffLocation(asGdalWritesAt(139.7, 35.7, 4301, 'Tokyo', true)), undefined, 'Tokyo');
    // A datum that the file defines itself, of Bessel's ellipsoid, with its shift to WGS 84, as GDAL writes one.
    const bessel: GeoTiffSpec['keys'] = [[1024, 2], [2048, 32767], [2050, 32767], [2054, 9102], [2056, 32767],
      [2057, [6377397.155]], [2059, [299.1528128]], [2062, [-146.414, 507.337, 680.507]]];
    assert.strictEqual(geoTiffLocation(imageAt(139.7, 35.7, bessel, 1e-6)), undefined, 'Bessel');
    // A datum of GRS 1980's ellipsoid, with a shift to WGS 84 that is not zero.
    const shifted = geoTiffLocation(imageAt(139.7, 35.7, [[1024, 2], [2048, 32767], [2056, 7019], [2062, [-48, 55, 52]]], 1e-6));
    assert.strictEqual(shifted, undefined, 'shifted');
    // Mercator that is not Web Mercator, and Lambert's conformal conic, of WGS 84.
    for (const method of [7, 8])
      assert.strictEqual(geoTiffLocation(imageAt(500000, 4000000, [[1024, 1], [2048, 4326], [3072, 32767], [3075, method]])), undefined, `method ${method}`);
    // Another prime meridian than Greenwich's: Paris.
    assert.strictEqual(geoTiffLocation(imageAt(2.3, 48.8, [[1024, 2], [2048, 32767], [2051, 8903], [2056, 7019]], 1e-6)), undefined, 'Paris');
    // Geocentric coordinates.
    assert.strictEqual(geoTiffLocation(imageAt(-3954843, 3354935, [[1024, 3], [2048, 4326]])), undefined, 'geocentric');
  });

  it('gives no location where the tags do not place the image, or place it off the Earth', () => {
    const utm = asGdalWritesAt(517940.2109702531, 3838470.1080686646, 32653, 'WGS 84 / UTM zone 53N');
    assertAt(geoTiffLocation(utm), kobe);
    // Without ModelPixelScale, as of ground control points, a tiepoint for each.
    assert.strictEqual(geoTiffLocation({ ...utm, pixelScale: undefined }), undefined, 'without a pixel scale');
    assert.strictEqual(geoTiffLocation({ ...utm, tiepoint: undefined }), undefined, 'without a tiepoint');
    // A key directory of another version than 1.
    assert.strictEqual(geoTiffLocation({ ...utm, keyDirectory: [2, ...utm.keyDirectory.slice(1)] }), undefined, 'version');
    // A unit of length that is not read: the US survey chain.
    const inChains = { ...utm, keyDirectory: utm.keyDirectory.map((value, index) => utm.keyDirectory[index - 3] === 3076 ? 9033 : value) };
    assert.notDeepStrictEqual(inChains.keyDirectory, utm.keyDirectory);
    assert.strictEqual(geoTiffLocation(inChains), undefined, 'units');
    // Beyond a pole.
    assert.strictEqual(geoTiffLocation(asGdalWritesAt(139.7, 95, 4326, 'WGS 84', true)), undefined, 'beyond a pole');
    assert.strictEqual(geoTiffLocation({ ...utm, width: 0 }), undefined, 'empty');
  });

  it('reads a key directory as it is, leaving out the keys whose values are not where they say', () => {
    const keys = geoKeyDirectoryOf([[1024, 2], [2048, 32767], [2054, 9102], [2056, 7019]]);
    const tags = { width: 2, height: 2, pixelScale: [0.5, 0.5, 0], tiepoint: [0, 0, 0, 139, 36, 0], ...keys };
    assertAt(geoTiffLocation(tags), { latitude: 35.5, longitude: 139.5 });
    // A directory that says that it has more keys than it holds is read for those that it holds.
    assertAt(geoTiffLocation({ ...tags, keyDirectory: [1, 1, 0, 1000, ...keys.keyDirectory.slice(4)] }), { latitude: 35.5, longitude: 139.5 });
    // Of a datum defined by its ellipsoid, whose semi-major axis is past the end of GeoDoubleParams.
    const past = geoKeyDirectoryOf([[1024, 2], [2048, 32767], [2057, [6378137]], [2059, [298.257222101]]]);
    assertAt(geoTiffLocation({ ...tags, ...past }), { latitude: 35.5, longitude: 139.5 });
    assert.strictEqual(geoTiffLocation({ ...tags, ...past, doubleParams: past.doubleParams.slice(0, 1) }), undefined);
  });
});
