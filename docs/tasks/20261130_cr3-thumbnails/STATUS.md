# Thumbnails of Canon CR3 photos, made from the JPEGs of their cameras: status

Investigated and proposed on 2026-11-30. The owner chose the design the same day, and it was implemented then: see
"What the owner chose" and "What was built", at the end.

## What was asked

- Whether the app should develop the sensor data of a CR3 photo for its thumbnail, and how the setting "Prefer
  thumbnail quality" and its text should treat CR3 photos.
- How to have a real CR3 file in the repository for the tests, given its size.

## What the app did before

| Setting | A CR3 photo showed | A JPEG photo shows |
| --- | --- | --- |
| Prefer app performance (Fast) | THMB, the camera's JPEG of 160x120, as it is (PRVW where THMB cannot be used) | the thumbnail in its EXIF data |
| Prefer thumbnail quality (High) | PRVW, the camera's JPEG of 1620x1080, as it is (THMB where PRVW cannot be used) | a thumbnail made at the size chosen, kept in the cache |

At High quality, nothing was made or kept in the cache for a CR3 photo, and the size of the thumbnails had no effect: at
1,700 to 2,000 pixels, PRVW was shown stretched. The text of the setting, "Thumbnails are always generated from the
photo files", did not hold for CR3 photos.

## What a CR3 file holds

The 110 CR3 files of [raw.pixls.us](https://raw.pixls.us/) on 2026-11-30, of 29 models from 2018 to 2025. Of each,
only the first 256 KB and the first bytes of track 1's sample were read, with HTTP range requests.

| Image | Where | HDR PQ off: 104 files | HDR PQ on: 6 files, of an EOS R8 (4) and an EOS R5 Mark II (2) |
| --- | --- | --- | --- |
| THMB | in moov | JPEG, 160x120, 7 to 22 KB | HEVC, 320x214, 29 to 47 KB |
| PRVW | a UUID box after moov | JPEG, 1620x1080 (1440x1080 of a PowerShot SX70 HS), 0.19 to 1.1 MB, median 0.44 MB | HEVC, 1620x1080, 0.42 to 0.81 MB |
| Track 1 | the first sample of mdat | JPEG as large as the photo, 3408x2272 to 8192x5464, 0.73 to 8.1 MB, median 2.6 MB | HEVC of 10 bits, as large as the photo, 6.1 to 10.6 MB |

- The camera developed all three JPEGs from the sensor data, with its picture style, Auto Lighting Optimizer and
  corrections of the lens, as its screen showed the photo.
- **Nothing guarantees a JPEG.** Canon publishes no specification of CR3: its layout is known from
  [lclevy/canon_cr3](https://github.com/lclevy/canon_cr3), ExifTool and LibRaw. The files whose MakerNotes say
  `HDR-PQ: On`, and only those, held no JPEG: their CNCV box says `CanonCR3_003`, the others `CanonCR3_001`. LibRaw
  recognizes such previews too, by the CISZ box at their start.
- The app's code of the time, run on the first 2 MB of the R8's and the R5 Mark II's files, read their metadata, but
  found no preview that the page decodes, at either quality.

## Developing the sensor data (not chosen)

- **Library.** LibRaw is the only library in use that develops CR3 files, C-RAW included; dcraw does not read them.
  The operating systems' own decoders do not help everywhere: Windows needs an extension from its store, and Linux has
  none.
- **License.** LGPL-2.1 or CDDL-1.0, as the user chooses; under LGPL, a library that the user can replace.
- **Package.** A native build for each operating system and processor, about 1 to 2 MB each: `dcraw_emu`, linked with
  LibRaw statically, is 1.2 MB on arm64. A C++ build would join CI, and the run of the Intel macOS CI would be needed
  for each change of it (AGENTS.md). `libraw-wasm` 1.6.0 on npm, a WebAssembly build, is 2.1 MB unpacked.
- **Time.** LibRaw 0.22.3, `dcraw_emu -w` with and without `-h`, one photo at a time, on an Apple M5 busy with other
  work (load average 10 to 16):

  | Photo | At half its size | Whole |
  | --- | --- | --- |
  | EOS R6, crop of 7.7 megapixels | 0.19 to 0.43 s, 35 to 39 MB of memory | 0.6 to 0.8 s, 86 to 90 MB |
  | PowerShot G5 X Mark II, 20 megapixels | 0.41 to 0.46 s, 89 MB | 1.5 to 1.7 s, 213 MB |
  | EOS Rebel T8i, 24 megapixels (`IMG_0028.CR3`) | 0.56 to 0.64 s, 99 MB | 1.8 to 2.4 s, 244 MB |

  2,000 photos of 24 megapixels would take about 20 minutes of a core, 2 to 3 minutes in 9 processes.
- **Look.** LibRaw applies neither the picture style nor the corrections of the lens: the PowerShot G5 X Mark II's
  photo came out darker, with darker corners, than the camera's JPEG, and the EOS Rebel T8i's about the same. A
  thumbnail of at most 2,000 pixels gains no detail from the sensor data either, as track 1 is as large as the photo.
- It would show a thumbnail only of the photos whose camera wrote no JPEG, those taken with HDR PQ, which their HEVC
  previews give more cheaply ("The photos taken with HDR PQ").

## Making the thumbnails from the camera's JPEGs (chosen)

With the steps that the app takes for a JPEG photo (ImageDecoder asked for twice the size, an OffscreenCanvas, JPEG at
0.92; `src/app/jpeg-png-thumbnail/jpeg-png-image-decoding.ts`), in a hidden window of Electron 45, median of 7:

| The camera's JPEG | 400 pixels | 1,600 pixels | 2,000 pixels |
| --- | --- | --- | --- |
| PRVW of the EOS Rebel T8i, 1620x1080 | 6.5 ms | 18.9 ms | – |
| PRVW of the PowerShot G5 X Mark II, 1620x1080 | 10.9 ms | 26.4 ms | – |
| Track 1 of the EOS Rebel T8i, 6000x4000, 1.15 MB | 27.3 ms | 97.3 ms | 125.2 ms |
| Track 1 of the PowerShot G5 X Mark II, 5472x3648, 2.84 MB | 39.4 ms | 116.3 ms | 191.2 ms |
| Track 1 of the EOS R6, 3408x2272, 0.73 MB | 17.1 ms | 45.7 ms | 50.1 ms |

## The file for the tests

| Candidate | Size | Of the repository (49.0 MB) |
| --- | --- | --- |
| The original `IMG_0028.CR3` | 22.6 MB | +46% |
| The original without its sensor data | 1.4 MB | +2.9% |
| The metadata, THMB and PRVW alone, without track 1 | 168 KB | +0.34% |
| An EOS R6 file of raw.pixls.us, in the public domain | 5.3 MB | +11% |

The original is a photo that its author licensed under CC BY-SA 4.0, with a location and a shooting time. Without its
sensor data, it still has what the app reads, track 1 included, which the thumbnails of 1,700 to 2,000 pixels are made
from.

## What the owner chose (2026-11-30)

- At High quality, the thumbnail of a CR3 photo is made as that of a JPEG photo is, at the size chosen, and kept in the
  cache: from the smallest of the camera's JPEGs that is at least that large, PRVW up to its own longer side, 1,620
  pixels from most cameras and 1,440 from a PowerShot SX70 HS, and track 1 above that. Fast is as it was.
- The text of the setting said so: "For RAW files, they are generated from the JPEG that the camera recorded in the
  file." The text of the cache listed RAW files among those whose thumbnails are made, when thumbnail quality is
  preferred, as a review of the pull request pointed out that Fast makes none of them. Both were taken out the next
  day ("The settings' texts").
- The file for the tests is the original without its sensor data, of 1.4 MB, not the original.
- The photos taken with HDR PQ are for later. The owner asked for them the same day ("The photos taken with HDR PQ").

## What was built

- `readCr3Container(handle, { fullSizeJpeg: true })` (`src-main/cr3/cr3-container.ts`) finds the JPEG of track 1, from
  the boxes of moov's first track: for the thumbnails only, as the folder's photos are read for their metadata without
  it.
- `readCr3JpegForThumbnail` (`src-main/cr3/cr3-preview.ts`) reads the JPEG for a size, with the photo's orientation and
  the file's time, and the page gets it through `cr3.jpegForThumbnail` of the bridge.
- `JpegPngThumbnailService` makes the thumbnails of CR3 photos at High quality (`needsMadeThumbnail`), the camera's
  JPEG given the photo's orientation (`cr3JpegToDecode`), and keeps them in the cache, beside those of JPEG photos.
- `PhotoInfoViewerComponent` shows that thumbnail at High quality. At Fast, and at High quality where no thumbnail can
  be made, as where its path in the cache would be too long for Windows, it shows the camera's JPEG as it is, as it
  did before.
- `test/e2e/fixtures/IMG_0028-without-sensor-data.CR3`, with its author, source, license and changes in that folder's
  README, and `script/test-fixtures/make-cr3-fixture.js`, which makes it again from the original.
- Tests: the reading of the real file and of synthetic ones (`test/src-main/exif/read-cr3.spec.em.main.ts`), the
  thumbnails made from the real file in a page (`jpeg-png-image-decoding.spec.em.renderer.ts`), the services and the
  component, and an end-to-end case at both qualities and at 400 and 2,000 pixels.

## The photos taken with HDR PQ (2026-11-30, the same day)

At first left for later, as their camera wrote no JPEG: the owner then asked that they show thumbnails too.

- **What they hold.** THMB and PRVW of version 1, in place of the JPEGs, hold the boxes of an HEVC image, as a HEIF file
  has them: CISZ, the size of the coded picture (320x320 for 320x214, 1664x1080 for 1620x1080); hvcC, Main 4:2:2 10 of
  the range extensions; colr, nclx of BT.2020 and PQ, full range; pixi, 10 bits; and IMGD, the size of what follows,
  then the picture as length-prefixed NAL units. Track 1 is HEVC as large as the photo, of 6 to 11 MB.
- **Decoding.** libheif, of heic-decode, in the process that decodes HEIF photos' thumbnail items
  (`src-main/heif/embedded-thumbnail-decoder.ts`), decodes them from a HEIF file of one image made of these boxes, with
  their colr, on every operating system the same: the page's VideoDecoder would depend on each system and its graphics
  hardware for this profile, and convert the colors of PQ in its own way. On an Apple M5 busy with other work, PRVW
  took 0.55 s to a JPEG of 400 pixels and 0.72 s to one of 1,620 (`decodeToJpeg`), most of it decoding.
- **Colors.** libheif gives the values that PQ codes, in BT.2020, which an ordinary screen shows grey and pale. They are
  converted (`src-main/heif/pq-to-sdr.ts`): PQ's brightness, in nits, relative to a white of 203 nits (ITU-R BT.2408),
  the primaries of BT.2020 to those of BT.709, what is above 75% of the white rolled off to the picture's brightest
  pixel, and sRGB's curve. The EOS R8's preview so converted looked as macOS's development of its sensor data (`sips`)
  did, in brightness and in colors; its brightest pixel was 128 nits, and the EOS R5 Mark II's 672.
- **Sizes.** A thumbnail is made from PRVW at most 1,620 pixels on its longer side: track 1 is not decoded. Fast shows
  THMB, 320x214.
- **The setting's text** said that the thumbnails of RAW files are generated from the image, rather than the JPEG, that
  the camera recorded in the file, until it was taken out ("The settings' texts").
- **The file for the tests**, `EOS-R5-Mark-II-HDR-PQ-without-sensor-data.CR3`, of 0.6 MB, is a photo of raw.pixls.us,
  in the public domain, without its sensor data, its track 1 and its timed metadata, which repeat the lens's serial
  number (`test/e2e/fixtures/README.md`).

## The settings' texts (2026-12-01)

The owner asked that the settings not mention RAW files, so as not to suggest that the app supports them in general.
The description of High quality on the Thumbnails tab (`settings.thumbnails.highQualityDescription`) and the text of
the thumbnail cache (`settings.cache.generationRequired`) are back to their texts before the CR3 thumbnails, in every
language, and so are the references of the tab's screenshots (`settings-thumbnails.png` and
`settings-thumbnails-cache.png`, in `test/e2e/snapshots/` and `snapshots-ci/macos-26-arm64/`). The thumbnails are made
as above.

## Left for later

- At Fast, a CR3 photo of 3:2 shows THMB with black bars above and below, as the EXIF thumbnails of Canon's JPEG photos
  do.
