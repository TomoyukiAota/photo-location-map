# Thumbnails of TIFF photos: status

Investigated, proposed, chosen and implemented on 2026-12-01.

## What was asked

A TIFF photo showed the thumbnail in its EXIF data where the page could decode one, and "No thumbnail available"
otherwise: the app made no thumbnail of a TIFF file itself. The owner asked for an investigation and a proposal, and,
shown the measurements below, chose all four of its recommendations:

1. The app reads a TIFF file's directories itself, chooses the smallest image that is as large as the thumbnail, and
   decodes it a strip or a tile at a time in a utility process, with node:zlib and UTIF2's codecs.
2. A band of 16 or 12 bits, as a drone's camera writes, is stretched from its 1st to its 99th percentile.
3. An image without a reduced copy is decoded up to 500 megapixels; a larger one shows that it has no thumbnail.
4. At Fast, a small image that the file holds is shown as it is, as a CR3 photo's camera JPEG is: a JPEG that the file
   holds as its thumbnail, as Photoshop writes one. A thumbnail that the app makes is made of the same image at either
   quality, the smallest as large as the size, as the cache knows a thumbnail by its photo and its size only: one made
   at Fast of a smaller reduced copy would have been shown at High quality too.

## How a TIFF photo was shown

exifr 7.1.3 read its date, location and orientation well. Its thumbnail it looked for only as a JPEG that the second
directory points to (JPEGInterchangeFormat), and only in the first 64 KB of the file. libtiff, ImageIO (Photos,
Preview, sips) and the cameras of drones write the directories after the pixels, so it threw "RangeError: Offset is
outside the bounds of the DataView" for nearly every TIFF file, which the page counted as `extract-failed`. For a file
whose second directory is an image rather than a JPEG, it gave the file's first 64 KB as the thumbnail, which the page
failed to turn on a canvas (`rotate-failed`). Of the 25 TIFF files below, none showed a thumbnail. Chromium decodes no
TIFF, so the page could not show the file itself either.

## Who has TIFF files with a location, and what they hold

| Source | What they are | A reduced image | The location |
| --- | --- | --- | --- |
| Photos, Preview, sips (macOS's ImageIO) | Big-endian; 8-bit RGB, grey or CMYK; none, LZW with the predictor, PackBits or JPEG; the directories after the pixels; EXIF, GPS and Orientation as the photo had them (6 for an iPhone's portrait); 16-bit from Photos | None, even with `kCGImageDestinationEmbedThumbnail` | EXIF GPS |
| Lightroom Classic's export | 8 or 16 bits; none, LZW or ZIP (LZW not at 16 bits) | Not checked | EXIF GPS, unless removed |
| Photoshop | 8-bit RGB in the two files looked at; LZW, ZIP and JPEG can be chosen | A JPEG of 160 pixels in its image resources (1036) | EXIF GPS where the photo had it |
| Cameras of heat of drones (DJI Zenmuse XT2, FLIR Vue Pro) | 640x512 grey, 16 bits, no compression, one strip; values in a narrow range, 7,647 to 7,907 of 65,535 in a photo of a field | None | EXIF GPS |
| Multispectral cameras of drones (MicaSense RedEdge-M and Altum-PT, Parrot Sequoia, DJI Mavic 3M) | 1280x960 to 4112x3008 grey, 16 bits, 12 for Altum-PT's panchromatic band; a file for each band, no compression | None | EXIF GPS |
| GIS (GDAL's GeoTIFF and COG, orthomosaics of ODM, Pix4D, Metashape) | Hundreds of megapixels to gigapixels, tiles, Deflate, LZW or JPEG (YCbCr), BigTIFF above 4 GB | Overviews, which a COG has | GeoKeys, not EXIF GPS: in the tree only, not on the map |

TIFF-based RAW files (DNG, NEF, ARW and the like) are not photos of the app: `filename-extension.ts` does not list
them. Reading them would be another task.

## The ways measured

25 files: 6 written by ImageIO and 6 by a script like `test/test-util/tiff-file.mjs`, from
`test/test-resources/actual-photos/Apple Park/IMG_5769.JPG`, the file of
`test/test-util/tiff-with-directories-after-pixels.mjs`, 3 of 110 and 305 megapixels, and 8 TIFF files of cameras with
a location: the test fixtures of exifr (DJI, FLIR, Parrot, Photoshop) and MicaSense's samples, which were measured and
not added to the repository. An Apple M5 with other work running, load average 27 to 80, one process per thumbnail as
the app's, with Electron 45.3.2's Node; the times are the median of 5 runs, the ways taking turns, as wall time / CPU
time / the most memory of the process.

| File | UTIF2 on the whole image, as Jimp does | **This task's reader, as prototyped** | sharp (libvips) |
| --- | --- | --- | --- |
| 12 MP LZW (ImageIO) | 876 / 649 ms / 218 MB | 728 / 556 ms / 114 MB | 364 / 299 ms / 99 MB |
| 12 MP, no compression, 36 MB | 373 / 389 / 256 | 302 / 191 / 137 | 250 / 188 / 100 |
| 12 MP 16-bit ZIP (as Lightroom) | 1,010 / 959 / 323 | 484 / 484 / 201 | 249 / 220 / 120 |
| 12 MP JPEG in tiles (as GIS) | 1,192 / 984 / 224 | 870 / 801 / 133 | 97 / 85 / 98 |
| 12 MP CMYK LZW | throws | 570 / 666 / 125 | 381 / 372 / 102 |
| 12 MP with a reduced page of 504x378 | 323 / 396 / 257 | 35 / 82 / 102 | 84 / 81 / 98 |
| 12 MP 12-bit (Altum-PT) | 103 / 138 / 155 | 126 / 165 / 122 | cannot read |
| 640x512 16-bit (XT2) | 49 / 81 / 99 | 49 / 86 / 100 | 13 / 13 / 81 |
| 305 MP tiles of Deflate, with overviews | 16,228 / 9,366 / 1,118 | 56 / 106 / 97 | 953 / 919 / 208 |
| 305 MP tiles of Deflate, without | 11,608 / 9,397 / 2,029 | 4,819 / 4,372 / 206 | 1,798 / 938 / 184 |
| 110 MP, no compression, 329 MB | 9,939 / 2,624 / 1,324 | 873 / 884 / 252 | 197 / 190 / 139 |

- The prototype read all 25 files, with the pictures as ImageIO shows them. Reading the directories and choosing the
  image takes 0.05 to 0.22 ms. Of its 4.8 s on 305 megapixels, inflating takes 1.5 s, and the rest is JavaScript.
- The code of `src-main/tiff/` read the 8 files of cameras and 2 that ImageIO wrote, in Electron's main process with
  its utility process: 0.25 s for 12 megapixels without compression, 0.5 s with LZW, 20 to 300 ms for a band of a
  drone's camera, the first including the start of the process.
- UTIF2 on the whole file, as Jimp's `@jimp/js-tiff` does, decodes every page of the file, throws for CMYK outside a
  page as its `toRGBA8()` reads `window`, has no conversion of 12 bits, and takes memory in proportion to the image.
- geotiff.js 3.0.5 reads the offsets of the strips of a big-endian file in the wrong order, and fails for every file
  that ImageIO writes; 2.1.3 reads them, in 1 to 3 s for 12 megapixels and 30 to 35 s for 305. Neither reads SubIFDs.
- sharp 0.35.6 (libvips 8.18.8) is 1 to 9 times as fast, but is native, adds about 19 MB of LGPL libraries for each OS
  and architecture, both for the universal app of macOS, does not read a 12-bit band, and does not use the overviews.
- Quick Look, through `nativeImage.createThumbnailFromPath`, takes 20 to 430 ms, but returns a square of 400x400 cut
  from the middle of the photo, leaves a band of heat one grey, and has no counterpart on Linux.
  `nativeImage.createFromPath` reads no TIFF.
- image-js's `tiff` throws for an orientation other than 1.

## What was done

- `src-main/tiff/`: the reader of the directories (`tiff-file.ts`), the decoding (`tiff-decoding.ts`), its utility
  process (`tiff-thumbnail-worker.ts`, `tiff-thumbnail-decoder.ts`), and the JPEG for the page
  (`tiff-thumbnail.ts`, `tiff-ipc-setup.ts`).
- The page makes a TIFF photo's thumbnail as a JPEG photo's (`JpegPngThumbnailService`), from that JPEG, and keeps it
  in the cache; where none can be made, it shows the file's EXIF thumbnail, or "No thumbnail available".
- `readExif()` reads a TIFF file's thumbnail with the reader, not with exifr: Photoshop's, and a JPEG that a directory
  points to as EXIF puts one. `readerVersion` of the photo data cache is 2.
- `utif2` is a dependency of the app itself, at 4.1.0, which Jimp brought already: the codecs that the decoding takes
  are not UTIF2's declared API.
- Against broken or crafted files: of an image, only as many offsets of strips or tiles as its size needs are read, and
  at most 32 MB of the values of a file's directories together, which several directories may share; a JPEG of the
  file up to 64 MB; a strip without compression within the bytes that it is said to have; the decoding's memory is
  that of the thumbnail and of one strip or tile, whatever the sides of the image; an image of a strip or a tile larger
  than the decoding holds is left out of the choice, as one over 500 megapixels is; and the utility process decodes
  only the file whose directories the main process read, by its device and inode, at the same size and time, and
  gives no thumbnail of a file that changed while it was decoded.
- The decoding takes FillOrder 2, whose bits of each byte come from the lowest, as libtiff does, and signed grey of
  every depth within its range, where white is zero too.
- After #904, the Thumbnails tab of the Settings dialog says that TIFF files need their thumbnails made too, as the
  owner chose: `settings.cache.generationRequired` lists them with JPEG/PNG, in every language, as the app makes a
  TIFF photo's thumbnail by the same rule (`needsMadeThumbnail`), at High quality where its thumbnail is smaller than
  the size, as Photoshop's of 160 pixels is.
- A row of the folder tree costs no more: `test/performance/tree-rows.mjs` with 2,000 photos, medians of 3 trials, the
  build of `main` against this one's: the folder opened in 1,446 and 1,260 ms, its rows made again in 367 and 328 ms,
  a checkbox in 48 and 47 ms, Undo in 48 and 43 ms; 16.7 ms a frame while scrolling, 57,051 nodes, 8,505 listeners
  and a heap of 46.7 MB in both.
- The e2e case of the image that says that a photo has no thumbnail, which came from `main` at the same time, had two
  TIFF files without compression, of which the app now makes thumbnails: their image is in JPEG 2000 now, which it
  does not decode (`tiffWithDirectoriesAfterPixels()` takes the compression).

## Left for later

- The colors of a TIFF file's ICC profile are not applied: a photo exported in ProPhoto RGB shows a little greyer, and
  CMYK a little more cyan. The page's ImageDecoder could apply the profile if the JPEG carried it. Done since: the JPEG
  carries a profile of RGB, and the utility process applies one of CMYK or grey, which Chromium applies only roughly or
  not at all (`docs/tasks/20261201_tiff-color-profiles/STATUS.md`).
- exifr reads the location of MicaSense's TIFF files, but not their DateTimeOriginal, which exiftool reads. Done
  since: the app reads it, and their Make, itself where exifr leaves them out (`withTiffExifTexts` in
  `src-main/exif/read-exif.ts`).
- exifr reads nothing of a BigTIFF file's EXIF data. The app reads its DateTimeOriginal and Make itself, as of
  MicaSense's files, but not its location: BigTIFF is for files above 4 GB, as of GIS, whose location is in GeoKeys.
  Done since: the app reads a GeoTIFF's location from its GeoKeys, of a BigTIFF too, but still not the GPS data of a
  BigTIFF's EXIF data (`docs/tasks/20261201_geotiff-location/STATUS.md`).
- The search for faces looks at a TIFF photo's EXIF thumbnail only, not at the thumbnail that the app now makes. Done
  since: it waits for that thumbnail, as for a HEIF photo's (`docs/tasks/20261121_face-search/STATUS.md`, "TIFF photos
  in the thumbnails that the app makes").
- A GeoTIFF's location is in its GeoKeys, which the app does not read, so it is not on the map. Done since: the app
  places the centre of its image, in latitude and longitude, UTM, another Transverse Mercator or Web Mercator, of WGS
  84 or a datum that agrees with it (`tiffGeoLocation` in `src-main/tiff/tiff-file.ts`,
  `docs/tasks/20261201_geotiff-location/STATUS.md`).
- The main process checks the real path of a photo (`showablePathIn()`), then opens the file by that path, as it does
  for the page's photos (`plm-file:`) and for CR3 files: a file that another program replaces with a link in between is
  read. Opening the file first and comparing it with the real path would close that for all of them at once. Done
  since: each of them reads through a handle of the file whose real path was checked (`openShowableIn()` in
  `src-main/file-server/showable-file.ts`, `docs/tasks/20261201_checked-file-handles/STATUS.md`).
