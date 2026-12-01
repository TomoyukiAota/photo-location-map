# The location of GeoTIFFs: status

Investigated and implemented on 2026-12-01.

## What was asked

A GeoTIFF, such as a drone's orthomosaic or a GIS's export, was in the folder tree but not on the map: it has no GPS
data of EXIF, which exifr reads, and its place is in its tags of GeoTIFF, which the app did not read
(`docs/tasks/20261201_tiff-thumbnails/STATUS.md`, "Left for later"). The task was to read those tags with the app's own
reader of TIFF files, within its limits on how much it reads, to work out the centre of the image in latitude and
longitude, and to give it as the photo's location where the EXIF data have none; to find out which coordinate systems
real files use; and to ask the owner before taking on a library of projections.

## Which coordinate systems real files use

OpenAerialMap's catalogue (`api.openaerialmap.org/meta`) gives the coordinate system of each image's file, as WKT. On
2026-12-01, of its 21,424 images:

| Coordinate system | Drones (11,281) | Satellites (4,091) | Aircraft (6,033) |
| --- | --- | --- | --- |
| UTM of WGS 84 | 66.5% | 40.2% | 29.5% |
| Latitude and longitude of WGS 84 | 15.0% | 53.3% | 10.0% |
| Web Mercator | 10.9% | 3.6% | 0.7% |
| Another Transverse Mercator of GRS 1980 or WGS 84, as TWD97 / TM2, JGD2011 / Japan Plane Rectangular CS VI, NZTM | 2.7% | 1.0% | 1.7% |
| UTM of another datum of GRS 1980, as SIRGAS 2000, NAD83(CSRS), ETRS89 | 2.4% | 1.0% | 5.2% |
| Lambert's conformal conic, as the State Plane of the US and Lambert-93 | 1.3% | 0.4% | 52.6% |
| Transverse Mercator of an older datum | 0.6% | 0.4% | 0.2% |
| Others | 0.4% | 0.2% | 0.1% |
| **Placed by the app now, by their coordinate systems** | **94.4%** | **97.9%** | **45.2%** |

The aircraft's Lambert's conformal conic are mostly the aerial photos of a few counties of the US, in their State
Plane, in US survey feet.

The tools that make orthomosaics write what the table shows by default: Pix4D, WGS 84 / UTM, of the zone of the photos'
location, unless its GCPs are in another
([Pix4D](https://support.pix4d.com/hc/en-us/articles/360000252583-Georeferencing-of-datasets-outputs-and-annotations-PIX4Dcloud));
OpenDroneMap, WGS 84 / UTM, as its users report; DroneDeploy, EPSG:4326 by its API's default, with Web Mercator among
its choices ([DroneDeploy](https://help.dronedeploy.com/hc/en-us/articles/1500004963722-Export-API)). Metashape and DJI
Terra write the coordinate system chosen for the project or the export, by name or EPSG code.

## How the files hold them

GDAL 3.9.3 (through rasterio 1.4.3) wrote a GeoTIFF of each coordinate system, which showed what a reader meets:

- A coordinate system of EPSG is named by its code alone, ProjectedCSTypeGeoKey or GeographicTypeGeoKey, with its name
  in a citation and its units, not its parameters: a reader needs the code's parameters.
- One of its own has its parameters: ProjCoordTransGeoKey and the keys of the projection, in the units of the file,
  the false easting and northing in feet for one in feet, and its ellipsoid. A Transverse Mercator with UTM's
  parameters is written as ProjectionGeoKey 16001 to 16160 (UTM zone 1N to 60S).
- Web Mercator made from a PROJ string is written as Esri writes it: a model type of the file's own (32767), Mercator
  of WGS 84's ellipsoid, and Esri's description, "WGS_1984_Web_Mercator_Auxiliary_Sphere", in PCSCitationGeoKey. Read
  as Mercator of the ellipsoid, it would be placed up to 21 km north or south of its place: 20 km at 35°.
- PixelIsPoint moves the tiepoint to the centre of the first pixel.
- 8 of the 18 orthomosaics of OpenAerialMap read below were BigTIFF, of which exifr reads nothing.

## What was done

- `src-main/tiff/tiff-file.ts`: `tiffGeoLocation()` reads the size of the first page's image and its tags of GeoTIFF:
  of ModelTiepoint, the first tiepoint, and at most 256 GeoKeys, 256 values of GeoDoubleParams and 16 KB of
  GeoAsciiParams, of entries that may say that they have more, within the limits of the reader on the values of a
  file's directories.
- `src-main/tiff/geotiff-location.ts`: the centre of the image, by ModelTransformation, or else ModelPixelScale and the
  tiepoint, of PixelIsArea or PixelIsPoint, in latitude and longitude of WGS 84, from: latitude and longitude; UTM, by
  the EPSG codes of its zones of WGS 84 and of the datums that agree with it within a few metres (NAD83 and its
  realizations, ETRS89, SIRGAS 2000, GDA94's and GDA2020's MGA, JGD2000, JGD2011), as EPSG lists them in PROJ 9.3's
  database; UTM by ProjectionGeoKey; a Transverse Mercator whose parameters the GeoKeys give; and Web Mercator, by its
  code, on a sphere, or named so in a citation. A datum that the file defines itself is taken where its ellipsoid is
  WGS 84's or GRS 1980's, without a shift to WGS 84 that is not zero.
- `readExif()` gives the centre as the photo's location where exifr gave none that the page puts on the map
  (`withGeoTiffLocation` in `src-main/exif/read-exif.ts`). `readerVersion` of the photo data cache is 4, and
  `test/src-main/exif/read-exif-pinned.spec.em.main.ts` pins a GeoTIFF in UTM.
- `test/test-util/tiff-file.mjs` writes tags of GeoTIFF (`geoTiff`, `geoTiffAsGdalWrites()`), of DOUBLEs, which it did
  not write before.

### Checked against PROJ and GDAL

Measured with pyproj 3.6.1 (PROJ 9.3.0) and rasterio 1.4.3 (GDAL 3.9.3), which are not in the repository:

- 2,278 places projected by PROJ: 6 in each zone of each UTM grid of the table, up to 3.5° from its central meridian;
  50 up to 25° from it; 300 in Transverse Mercators of random parameters, in metres, feet and US survey feet; and 200
  in Web Mercator. The app's place was within 0.13 mm of PROJ's for each: 0.00 mm of WGS 84's, and 0.12 mm of GRS 1980's,
  whose ellipsoid the app takes as WGS 84's.
- 30 GeoTIFFs that GDAL wrote: the 19 in a coordinate system that the app reads were placed within 0.1 mm of GDAL's
  centre, transformed by PROJ, in either kind of pixel, turned by ModelTransformation, with a vertical datum, and in
  BigTIFF; the 11 others got no location (NAD27, OSGB36, Tokyo, WGS 72, a datum of Bessel's ellipsoid with a shift,
  Lambert-93, NAD83 / California zone 5, World Mercator, and the national grids JGD2011 / Japan Plane Rectangular CS
  IX, TWD97 / TM2 and NZTM).
- 18 orthomosaics of drones on OpenAerialMap, their first 512 KB in a sparse file of their size: the 13 in a
  coordinate system that the app reads were placed within 1.2 m of the centre of the box that the catalogue gives,
  among them a Transverse Mercator of WGS 84 whose origin is at the South Pole; the 5 others got no location (TWD97 /
  TM2 zone 121, JGD2011 / Japan Plane Rectangular CS VI, and Namibia's Schwarzeck datum).

### Why without a library of projections

The formulas are short and match PROJ, and a library alone would not be enough: a GeoTIFF names its coordinate system
by an EPSG code, without its parameters, so that a library of projections, such as proj4js, needs a table of EPSG's
definitions too. The formulas place 94% of the drones' images above. A library with such a table would add Lambert's
conformal conic, the national grids by code, and the shifts of the older datums, of the 6% left.

## Left for later

- The national grids of Transverse Mercator, named by their EPSG codes without their parameters: Japan's Plane
  Rectangular CS (JGD2011, EPSG:6669 to 6687, and JGD2000, 2443 to 2461), on which Japan's public surveys are made,
  Taiwan's TWD97 / TM2 (3826), New Zealand's NZTM (2193) and others: each a row of parameters for the Transverse
  Mercator of `geotiff-location.ts`, 2.7% of the drones' images.
- Lambert's conformal conic, of the State Plane of the US and of France's Lambert-93: formulas of its own, 1.3% of the
  drones' images and 52.6% of the aircraft's.
- The older datums, as NAD27, ED50, OSGB36 and Tokyo: a shift of datum, which the GeoKeys give only for a datum of the
  file's own.
- An image placed by ground control points alone, several tiepoints without ModelPixelScale, as of Sentinel-1.
- The GPS data of a BigTIFF's EXIF data, which exifr does not read.
