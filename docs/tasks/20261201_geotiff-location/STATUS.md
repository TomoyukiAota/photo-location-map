# The location of GeoTIFFs: status

Investigated and implemented on 2026-12-01; the national grids of Transverse Mercator on 2026-12-07 (see
"[The national grids of Transverse Mercator](#the-national-grids-of-transverse-mercator)").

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
| **Placed by the app on 2026-12-01, by their coordinate systems** | **94.4%** | **97.9%** | **45.2%** |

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
definitions too. The formulas place 94% of the drones' images above, and 97% with the table of the national grids
that came next (below). A library with EPSG's table would add Lambert's conformal conic, the other grids by code, and
the shifts of the older datums, of the 3% left.

## The national grids of Transverse Mercator

Implemented on 2026-12-07.

### What was asked

GDAL names a coordinate system of EPSG by its code alone, so that a GeoTIFF in a national grid, such as
`JGD2011 / Japan Plane Rectangular CS IX` (EPSG:6677), had no location: the app did not have the parameters of the
code. The task was to give the app those of the grids whose datums agree with WGS 84 within a few metres: Japan's Plane
Rectangular CS of JGD2011 and JGD2000, on which Japan's public surveys are made, then the others that OpenAerialMap's
catalogue shows in use, and to decide where the list stops.

### Which grids the drones' images are in

On 2026-12-07, OpenAerialMap had 21,391 images, 11,280 of them of drones. The drones' images in a grid of Transverse
Mercator by an EPSG code, other than UTM, that the app did not read:

| Grid | Drones' images | Read now |
| --- | --- | --- |
| TWD97 / TM2 zone 121 and 119, of Taiwan | 167 | yes |
| The State Planes of the US, in US survey feet, of NAD83 and its realizations | 34 | no |
| MOLDREF99 / Moldova TM | 24 | yes |
| TUREF / TM27 and TM30, of Turkey | 15 | yes |
| JGD2011 and JGD2000 / Japan Plane Rectangular CS II, VI, VII, VIII, IX and XV | 14 | yes |
| MAGNA-SIRGAS / Colombia West zone and Bogota zone, and MAGNA-SIRGAS 2018 / Origen-Nacional | 13 | yes |
| CGCS2000 / 3-degree Gauss-Kruger CM 114E, of China | 5 | yes |
| ETRS89 / TM35FIN(E,N) and ETRS-GK24FIN, of Finland | 5 | yes |
| ETRS89 / Portugal TM06 | 3 | yes |
| Hartebeesthoek94 / Lo29, of South Africa | 3 | no |
| NZGD2000 / New Zealand Transverse Mercator 2000 | 2 | yes |
| ETRF2000-PL / CS2000, of Poland; SWEREF99 TM, of Sweden; DGN95 / Indonesia TM-3 | 2 each | yes |
| LKS-92 / Latvia TM; ETRS89 / Faroe TM; KGD2002 / Central Belt 2010, of Korea | 1 each | yes |
| NZGD2000 / Timaru 2000, a meridional circuit; NAD83(CSRS98) / MTM zone 8, of Canada | 1 each | no |

Besides these, 6 were in UTM of a datum that `utmGrids` does not have: JAD2001, Mexico ITRF2008 and SIRGAS-Chile 2002.

### Where the list stops

`src-main/tiff/geotiff-location.ts` reads, by their codes (`japanPlaneRectangularOrigins` and `nationalGrids`):

- Japan's Plane Rectangular CS I to XIX, of JGD2011 (EPSG:6669 to 6687) and of JGD2000 (2443 to 2461);
- each of the other national grids that the table above says it reads, with all of its zones, also under EPSG's
  other codes for the same zones: with the zone's number before the false easting (CGCS2000 / 3-degree Gauss-Kruger
  zone 25 to 45, TUREF / 3-degree Gauss-Kruger zone 9 to 15, ETRS89 / GK19FIN to GK31FIN), or with the axes in the
  other order (ETRS89 / TM35FIN(N,E)).

That is 160 codes, of 257 of the drones' images, 2.3%. EPSG has about 1,000 other grids of Transverse Mercator of
these datums, besides UTM. Left out:

- The grids of a state, a county or a province rather than of a country: the State Planes of the US, Canada's MTM and
  New Zealand's meridional circuits, 36 of the drones' images. NAD83 and its realizations alone have 790 codes of
  Transverse Mercator other than UTM: each State Plane's zone in metres and in feet for each realization, and the grids
  of counties, as Wisconsin's and Indiana's. The State Planes of more than half of the states are of Lambert's
  conformal conic, which the app does not read either, and which 72 more of the drones' images were in: the State
  Planes are better taken on together, Transverse Mercator and Lambert's conformal conic.
- The other grids of these datums, of no drone's image, as Norway's NTM, China's zones of 6°, Korea's Unified CS and
  Australia's local grids: about 170 codes, each a row to check and to keep, for files that were not seen.
- South Africa's grids, of 3 images, which are south-orientated, of coordinates that grow westwards and southwards:
  EPSG's method 9808, which the app does not have.

The datums of the grids read are added to `nearWgs84`, so that the app reads latitude and longitude of them too, and a
Transverse Mercator that the file defines itself on them: TWD97, NZGD2000, TUREF, MOLDREF99, MAGNA-SIRGAS and
MAGNA-SIRGAS 2018, ETRF2000-PL, SWEREF99, LKS-92, CGCS2000, DGN95 and KGD2002. Each is a realization of ITRF, or of
ETRS89, from which PROJ 9.3 transforms to WGS 84 without a shift: by EPSG's transformation of each, of an accuracy of
1 m, and for CGCS2000, of which EPSG has none, by PROJ's ballpark. CGCS2000 is ITRF97 at 2000.0, as WGS 84 is a
later ITRF, so that the two are apart by how far the plate has moved since, about a metre. CGCS2000's own ellipsoid,
EPSG:1024, has GRS 1980's numbers, and is read as such where a datum of the file's own names it.

### What was done

- `src-main/tiff/geotiff-location.ts`: the national grids above, by their codes (`nationalGridOf()`), through the same
  Transverse Mercator as UTM, and their datums in `nearWgs84`.
- `readerVersion` of the photo data cache is 7, and `test/src-main/exif/read-exif-pinned.spec.em.main.ts` pins a
  GeoTIFF in JGD2011 / Japan Plane Rectangular CS IX, as GDAL writes it.
- `test/src-main/tiff/geotiff-location.spec.em.main.ts` places images in Japan's grids of either datum, and in those
  of Taiwan, China (of the zone's number before the false easting too), Poland, New Zealand, Colombia and Korea, at
  places projected by PROJ; and gives none in the grids that are left out or of an older datum, as Tokyo's Plane
  Rectangular CS and TWD67's TM2.

### Checked against PROJ and OpenAerialMap's files

Measured with pyproj 3.6.1 (PROJ 9.3.0), which is not in the repository:

- Each of the 160 codes is Transverse Mercator (EPSG's method 9807), in metres, of a datum of `nearWgs84`, in PROJ's
  database. 8 places in each zone's area of use, up to 8° from its central meridian, 1,280 in all, projected by PROJ
  from the grid's own geodetic coordinate system, were placed within 0.13 mm of PROJ's: 0.12 mm of GRS 1980's
  ellipsoid, which the app takes as WGS 84's. The app before this gave none of them a location. The 2,278 places of
  2026-12-01 above are placed as they were.
- 47 GeoTIFFs of OpenAerialMap in 29 of the codes, of drones but 3 of aircraft, their first 512 KB in a sparse file of
  their size, as above: each names its grid by ProjectedCSTypeGeoKey alone, in metres, as GDAL writes it, and was placed
  within 0.6 m of the centre of the box that the catalogue gives of it.

### What the app places now

Of OpenAerialMap's images on 2026-12-07, the app places by their coordinate systems 97.2% of the drones' (from 94.9%
before the national grids), 98.8% of the satellites' (from 98.1%) and 46.7% of the aircraft's (from 45.3%). These count
a coordinate system with a height by its horizontal part, which the count of 2026-12-01 in the first table did not.

## Left for later

- The State Planes of the US, of Transverse Mercator and of Lambert's conformal conic, and France's Lambert-93:
  Lambert's conformal conic needs formulas of its own, and the State Planes a table of their zones by code. 1.3% of the
  drones' images are in Lambert's conformal conic, and 52.7% of the aircraft's; 0.3% of the drones' in the State
  Planes' Transverse Mercator.
- The other grids of Transverse Mercator that were left out (above), as Canada's MTM and New Zealand's meridional
  circuits: each a row of `nationalGrids`, when a file shows one in use. South Africa's need the south-orientated
  method too.
- UTM of the datums that `utmGrids` does not have, as JAD2001, Mexico ITRF2008 and SIRGAS-Chile 2002: rows of
  `utmGrids`, and their datums in `nearWgs84`, of 6 of the drones' images.
- The older datums, as NAD27, ED50, OSGB36 and Tokyo: a shift of datum, which the GeoKeys give only for a datum of the
  file's own.
- An image placed by ground control points alone, several tiepoints without ModelPixelScale, as of Sentinel-1.
- The GPS data of a BigTIFF's EXIF data, which exifr does not read. Done since: the app reads a TIFF file's EXIF data
  with its own reader, of a BigTIFF too, its location among them (pull request #947,
  `docs/tasks/20261201_exif-library/STATUS.md`).
