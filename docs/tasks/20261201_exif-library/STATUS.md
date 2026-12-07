# A library to read the photos' metadata in place of exifr: status

Investigated, proposed and chosen on 2026-12-01. Done in pull requests #940, #947 and #954 ("The steps", at the end),
and followed by #962, #964 and #965 ("After the steps").

## What was asked

The app reads each photo's metadata with exifr 7.1.3 in the main process: the date, the location, the orientation, the
size, the camera's make and the thumbnail in its EXIF data. exifr has had no release since August 2021, and the app had
built pieces around its gaps. The owner asked whether a better library exists, and whether to keep exifr, switch, or
combine them.

## What the app read with exifr

| Where | What |
| --- | --- |
| `src-main/exif/read-exif.ts`, `exifr-options.ts` | The fields that a folder's photos are read for (`pick`: DateTimeOriginal, ExifImageWidth/Height, GPSLatitude/Longitude with their Refs, Orientation, Make), the size of a JPEG's frame through exifr's file, and the EXIF thumbnail, through a second open of the file |
| `electron-util/managed-exifr.js` | The wrapper that closes the file handles that exifr leaves open, which reaches into exifr's reader (`fh`, `size`, `close()`, `available()`, `getUint8Array()`) |
| `src-main/cr3/cr3-metadata.ts`, `cr3-preview.ts` | The TIFF blocks of a CR3, under a first directory made for exifr, and the orientation of a CR3's JPEG |
| `src-main/face-search/face-regions.ts` | The face regions of a JPEG's XMP |

The formats are JPEG, TIFF, PNG, HEIF and CR3 (`FilenameExtension.isSupportedByPlm`). The date is used as its clock
says, without OffsetTimeOriginal.

What was built around exifr's gaps:

| Gap | What the app does | Record |
| --- | --- | --- |
| File handles left open on errors (exifr's issue 111) | `managed-exifr.js` | `../20261105_deprecation-warnings/EXIFR.md` |
| A TIFF file's thumbnail looked for in its first 64 KB only | The app's own TIFF reader (`src-main/tiff/`) | `../20261201_tiff-thumbnails/STATUS.md` |
| No date or make of a TIFF file whose values come right before their directories, as MicaSense's cameras write them; nothing of a BigTIFF file (exifr's issue 136) | `withTiffExifTexts` in `read-exif.ts`; the app's own reader since the second step ("The steps") | pull request #913 |
| No CR3 | The app's own container reader | `../20261130_cr3-thumbnails/STATUS.md` |
| No XMP of a HEIF file | The face search looks at the pixels of HEIF photos | `../20261121_face-search/STATUS.md` |
| An empty GPS value given as the text "NaNNaN" | The page leaves such a location out | `src/app/shared/model/lat-lng.model.ts` |

## What the survey found wrong with exifr

- **An iPhone 17's HEIC photos have no date and no location.** exifr takes a file for HEIF only where its first box,
  ftyp, is at most 50 bytes long (its issue 138), and an iPhone 17 with iOS 26 writes 52, with 9 compatible brands; an
  iPhone 15 Pro with iOS 18 wrote 44, as the author of the issue measured them. exifr threw "Unknown file format", and
  the photo was not on the map nor on the chart. Shown with `demo.heic` given such a box
  (`test/test-util/heic-with-longer-ftyp.mjs`). Fixed by the first pull request ("The steps").
- **With Node.js 26, exifr reads no file by its path.** It calls `fh.stat(path)`, which Node 26 rejects with a
  TypeError, and `readExif()` failed for every photo. Electron 46, in alpha now, has Node 26.13. exifr reads a file
  through a handle that it is given, as `managed-exifr.js` gives one for the thumbnail.
- **The face regions of a JPEG whose XMP segment starts in the last 37 bytes before 64 KiB are missed** (exifr's issue
  141, of November 2026): exifr gives only its errors, and the search looks at the photo's pixels instead.

## How the candidates were compared

- **Files**: 172. The repository's photos of `test/src-main/exif/read-exif-pinned.spec.em.main.ts` and an empty file;
  21 made with `test/test-util/` (the pinned test's, and HEIC with a box of 52 bytes, JPEGs with XMP at 64 KiB, a
  BigTIFF file, EXIF in PNG, WebP and AVIF); and the public test files of exifr (62), of ExifReader (15) and of
  ExifTool (61, of many formats, with their pixels taken out), which were not added to the repository. ExifTool was the
  reference. The fields were compared one by one: the date as its clock says, the location within 1e-6 degrees, the
  orientation, the size, the make, and the EXIF thumbnail by its SHA-256.
- **A large folder**: 10,000 APFS clones of the repository's test photos (70% JPEG, 24% HEIC of which a third with the
  box of 52 bytes, 3% CR3, 3% TIFF), 200 to a folder, read 10 at a time as the main process reads them, once on new
  clones that the OS had not cached and once more.
- **Damaged and crafted files**: 1,208. Bytes changed at random, lengths and offsets set to extremes, files cut short,
  directories that loop, counts of 2^31, a meta box of 4 GB, a PNG chunk of 2 GB, with 5 s for each file.
- Electron 45.3.2's Node 24.22.2 on an Apple M5, with other work on the computer (a load average of 5 to 15).

## Results

| | The app (exifr 7.1.3 with its own TIFF and CR3 readers) | **ExifReader 4.57.0** | The app's own reader, prototyped | ExifTool 13.64 (exiftool-vendored, 4 processes) | sharp 0.35.6 | exiv2-wasm 0.5.13 | ExifTool in WebAssembly |
| --- | --- | --- | --- | --- | --- | --- | --- |
| The app's formats | all | all but CR3 and BigTIFF; TIFF read whole | JPEG, HEIF, PNG | all | no CR3, no EXIF thumbnail | most | all |
| Against the app, on 172 files | — | the same values wherever both read a file; reads the iPhone 17 HEIC, WebP, AVIF and PNG's EXIF thumbnail too | one date missed | adds dates of XMP and IPTC | one JPEG date fewer, no TIFF | one JPEG and two TIFF dates fewer | as ExifTool |
| A photo, first and again | 0.117, 0.092 ms | 0.133, 0.139 ms | 0.068, 0.046 ms | 6.6, 6.1 ms | 0.71, 0.76 ms | 1.06, 0.80 ms | about 380 ms |
| Read of a photo, files opened | 117 KB, 1.9 | 126 KB, 1 | 64 KB, 1 | another process | native | the whole file | the whole file |
| Damaged files: crashes, hangs | 0, 0 | 0, 0 | 0, 0 | 0, 0 | 0, 0 | not run | not run |
| Files left open | 0 (exifr alone: 478 of the 1,208) | 0 | 0 | — | 0 | — | — |
| Size | 1.4 MB | 2.2 MB with @xmldom/xmldom 0.45 MB | — | 22 MB with the system's Perl on macOS and Linux, 34 MB on Windows | 18 MB of libvips for each OS and processor | 4.9 MB | 50 MB |
| Native code | none | none | none | a Perl process | yes | none | none |
| License | MIT | MPL-2.0 | — | ExifTool: Perl's terms | Apache-2.0, libvips LGPL-3.0 | Exiv2: GPL-2.0-or-later | Apache-2.0, ExifTool |
| Maintenance | no release since 2021-08-05 | 30 releases in the six months to 2026-11-28, one author | — | releases every few weeks | very active | 2025-08-29, 29 downloads a week | 2025-12-05 |

- For 271,070 photos, as the folder of issue #543, the reading alone would take 25 to 32 s with exifr, 36 to 38 s with
  ExifReader, and 27 to 30 minutes with ExifTool. On a hard disk, a photo's seek of 5 to 18 ms is most of its time
  with either JavaScript reader.
- ExifReader reads the bytes of a JPEG up to its frame header at once: 0.3 to 4.7 MB for 9 of the 172 files, of large
  ICC profiles, FLIR's data or extended XMP, and of a HEIF file whose meta box comes after its pixels. exifr and the
  app's own code read the headers of the segments only. A phone's JPEG or HEIC takes one read of 128 KiB.
- Every reader gave values out of any range from some damaged files, such as a latitude above 90° or an orientation of
  15617: the app checks them where it uses them.

## What the owner chose (2026-12-01)

1. The iPhone 17's HEIC photos are read at once, with exifr's parser of HEIC registered again.
2. exifr is replaced: ExifReader reads JPEG, HEIF and PNG files, and the app's own readers TIFF and CR3 files, the TIFF
   reader reading the location, the orientation and the size too. The app's own reader alone was the second choice:
   the fastest, but the most code to keep.
3. Before the next release, when the photo data cache, which has not been released, can be read again at no cost to
   users: `readerVersion` is bumped with the replacement.
4. The replacement before Electron 46, so that the wrapper needs no change for Node 26.
5. WebP and AVIF, which ExifReader reads, are a decision of their own after the replacement.
6. No ExifTool: 6 ms a photo, a Perl process, and 22 to 34 MB.

## The steps

1. Done in pull request #940: exifr's parser of HEIC registered again in `electron-util/managed-exifr.js`, for an
   ftyp box of any length, and a test of the box of 52 bytes in `test/src-main/exif/read-exif.spec.em.main.ts`. A photo
   that could not be read is not kept in the photo data cache (`isKept()` in `src-main/exif/photo-data-cache.ts`), so
   each such photo is read again, and `readerVersion` is unchanged.
2. Done in pull request #947: the app's TIFF reader (`tiffExif()` in `src-main/tiff/tiff-file.ts`) reads the
   fields that `readExif()` gives of TIFF files, and of the TIFF blocks of CR3 files (`tiffExifOfBlocks()`), and the
   orientation of a CR3's JPEG, without exifr. What it gives is what exifr gave wherever exifr read the fields: of the
   320 TIFF and CR3 files of the survey, 300 of them damaged, `readExif()` gave the same of 312, and more of the other 8,
   a BigTIFF file's location and orientation among them. It also reads what exifr gave as empty: the date and the make
   of MicaSense's bands, everything of a BigTIFF file, and the location of a file whose directories come after its first
   64 KB with a GPS directory but no EXIF directory. `readerVersion` is 5. Photo Data Viewer still shows every tag of a
   CR3 photo as exifr reads it (`readCr3MetadataForViewer()`).
3. Done in pull request #954: ExifReader 4.57.0 reads JPEG, HEIF and PNG files (`src-main/exif/photo-tags.ts`),
   the face regions of a JPEG's XMP and the tags of a CR3 that Photo Data Viewer shows; exifr, `managed-exifr.js` and
   `exifr-options.ts` are removed, and `readerVersion` is 6.
   - The first 128 KiB of a file are read through one handle, and more only where ExifReader's `metadataRange` says
     that the metadata go on, at most 4 reads and 64 MB, the whole file for a HEIF file whose meta box comes after its
     image. ExifReader's own `length: 'auto'` reads by the path, and throws for a file without metadata, which exifr
     gave as empty.
   - A JPEG's thumbnail comes with its EXIF data, rather than from a second open of the file, and its frame from the same
     handle. HEIF and PNG files get no EXIF thumbnail, as with exifr.
   - The pinned results are as they were. Of the 906 files of the survey, 586 of them damaged, `readExif()` gave the
     same of 733. Of the other 173: a JPEG whose EXIF data are an empty GPS directory, which exifr gave the location
     "NaNNaN", has none of the fields; a thumbnail that exifr threw for, or gave cut short or empty, is none, without an
     error, which the photo data cache keeps; a location of 0/0 and a value that ExifReader cannot read
     (`<faulty value>`) are left out; ExifReader read the fields of 3 damaged JPEGs of which exifr lost them; and of 6
     HEIC files whose major brand was damaged, which exifr took by their compatible brands, ExifReader reads nothing.
   - The face search finds the regions of an XMP segment that starts within the last 37 bytes before 64 KiB, which
     exifr lost (exifr's issue 141).
   - Photo Data Viewer shows the tags of a CR3 photo by ExifReader's names and descriptions, with DateTimeOriginal as a
     Date and the latitude and the longitude, as exifr gave them, by which it shows the photo's date and place.

## After the steps

On 2026-12-07, the owner asked for three of the items that were left for later, and chose to support WebP and AVIF
photos.

- The renderer's names of exifr, in pull request #962: `src/app/shared/exif-fetcher/fetch-exif-of-photos.ts`,
  `fetchExifOfPhoto`, and the log's `[EXIF]`.
- The EXIF thumbnails of PNG and HEIF photos, in pull request #964. A PNG photo shows its EXIF thumbnail as a JPEG
  photo does. A HEIF photo shows it only until the thumbnail item that it holds is decoded, which is larger as a rule
  (320 pixels or more in an iPhone's photo, where a camera's EXIF thumbnail is 160 in most photos) and takes a few
  milliseconds, and as it is where no thumbnail could be made. An EXIF thumbnail that the page turns on a canvas no
  longer takes the photo's EXIF data with it where it cannot be turned. `readerVersion` is 8, past the 7 that main had
  taken for GeoTIFFs in national grids (#968).
- WebP and AVIF photos, in pull request #965, read and shown as JPEG and PNG photos are: Chromium decodes both,
  ExifReader reads their EXIF data, the page makes their thumbnails, and the face search looks at the photos
  themselves. A WebP file's EXIF chunk, which comes after its image, is read up to the end that its RIFF header gives.
  The page tells an AVIF by the major brand of its ftyp box or one of its compatible brands, as libavif does.

## Left for later

- The XMP of HEIF files for the face search, which ExifReader gives.
- The memory that a HEIF file whose meta box comes after its image takes: it is read whole, up to 64 MB
  (`maxMetadataBytes` in `src-main/exif/photo-tags.ts`), into one buffer, and a folder's photos are read 10 at a time
  (`concurrency` in `src-main/exif/photo-data-cache.ts`), so a folder of such large files can take a few hundred MB
  while it is read. Such files are rare, as a phone's HEIC has its meta box before its image, and this was left as it
  is. It would need ExifReader to be given the meta box and the EXIF item alone, read through the handle, rather than
  the whole file.
- What pull request #965 left as it was, for the owner to decide:
  - The Thumbnails tab says that thumbnails are made of "JPEG/PNG/TIFF files" without a large enough EXIF thumbnail,
    which is true of WebP and AVIF files too. Naming them changes the text in all 43 languages and the screenshots of
    the end-to-end suite.
  - The website and the READMEs for Vector list JPEG and HEIF only, as they did before PNG, TIFF and CR3 were added.
  - Photo Data Viewer reads a photo's EXIF data with its own exifr, which reads no WebP file: it shows a WebP photo
    without them.
  - The analytics of an opened folder count its WebP photos, and not its AVIF photos.

Not checked: Windows, Linux and a hard disk; a HEIC file of an iPhone 17 itself, rather than `demo.heic` given its box.
