# HEIC regression fixture

`demo.heic` is the public regression fixture from
[Photo Data Viewer](https://github.com/TomoyukiAota/photo-data-viewer/tree/3facd83ffbf2ae8c110d461481ff9223d3f8f47c/tests/e2e/fixtures).
It was generated with macOS `sips -s format heic` from the repository author's
existing public demo JPEG, sourced from revision
`2ba9ef57fd580cdabc4b26102098064e0b3c8505` of
[photo-data-viewer-resources](https://github.com/TomoyukiAota/photo-data-viewer-resources).
No private photos are used. The zero-byte HEIF files in the older directory-tree
fixtures test extension detection only; they are not decoder inputs.

`demo-with-thumbnail.heic` is the same photo, as macOS's ImageIO writes it with
the thumbnail item that an iPhone writes (`kCGImageDestinationEmbedThumbnail`):
`demo.heic` decoded and written again at half its size, 2016x1512 in a grid of
12 tiles of 512x512, quality 0.6, with its metadata and orientation, and a
thumbnail item of 320x240 turned as the photo is. `sips` writes no thumbnail
item, so `demo.heic` stands for a HEIF photo without one
(`src/app/heif-thumbnail/`). The Swift program that wrote it is
`docs/tasks/20261121_heif-thumbnails/make-heic.swift`.

`uniform-tiles.heic` is an image of one grey, 200 of 255, 1100x700, as ImageIO
writes it: in a grid of 3x2 tiles of 512x512, quality 0.6, without a thumbnail
item. Its tiles go on past the image, and at 400 pixels their edges fall
within pixels of a thumbnail, so a line between them, or what they hold past
the image, shows as pixels of another grey
(`test/src/app/heif-thumbnail/heif-image-decoding.spec.em.renderer.ts`). The
same Swift program wrote it from a PNG of that grey:
`swift make-heic.swift uniform.png uniform-tiles.heic 1 0.6 0`.

# Canon CR3 fixtures

`IMG_0028-without-sensor-data.CR3` is a photo of a Canon EOS Rebel T8i (EOS
850D), as the camera wrote it, without its sensor data. It holds what the app
reads of a CR3 photo (`src-main/cr3/`): the metadata, with a location and a
shooting time, and the three JPEGs that the camera wrote in the file, of
160x120, 1620x1080 and 6000x4000.

| | |
| --- | --- |
| Author | Len Philpot |
| Source | `IMG_0028.CR3` of the first post of [Sunrise over a cypress lake](https://discuss.pixls.us/t/sunrise-over-a-cypress-lake/40151), a Play Raw of discuss.pixls.us, posted on 2023-10-28 |
| License | [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/), as the author licensed the file in that post. The copy is under the same license, not the MIT License of this repository. |
| Changes | The sensor data, tracks 2 and 3 of the file, 21.2 MB of its 22.6 MB, were taken out, and the serial numbers of the camera's body replaced with zeros. The JPEGs, the metadata with the location, the XMP data and the timed metadata are as the camera wrote them. |

The copy keeps the author's notice in the EXIF data, "Copyright Len Philpot,
All Rights Reserved", as the license asks that it be kept.

The original, too large for this repository, is kept as it is in
[`cr3/IMG_0028.CR3` of photo-location-map-test-resources](https://github.com/TomoyukiAota/photo-location-map-test-resources/blob/main/cr3/IMG_0028.CR3),
in case the post above goes away.

`script/test-fixtures/make-cr3-fixture.js` makes the copy again from the
original, whose SHA-256 is
`95d64f6f0fdf3425710b2676fcf4e501d6cc15684c5874e546e357fb380d4877`, and tells
how it does:

```sh
node script/test-fixtures/make-cr3-fixture.js <path of IMG_0028.CR3>
```

The copy's SHA-256 is
`ff0b3c0d9d4ccbb882e227a9034f660f44f6f264efb63343f235ad3f13967c71`.

`EOS-R5-Mark-II-HDR-PQ-without-sensor-data.CR3` is a photo of a Canon EOS R5
Mark II taken with HDR PQ, as the camera wrote it, without its sensor data. Its
camera wrote HEVC of PQ in place of the JPEGs, of 320x214 and 1620x1080, which
the app decodes and shows in the colors of SDR (`src-main/cr3/cr3-hevc-preview.ts`).

| | |
| --- | --- |
| Source | `CRAW.CR3` of the EOS R5 Mark II on [raw.pixls.us](https://raw.pixls.us/), dated 2025-05-13, whose SHA-256 is `b3c08a5c7a97299dfd58896a12b939e7b43ec78682761812524825e6e5d087be` |
| License | [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/), as raw.pixls.us gives it: in the public domain. |
| Changes | The sensor data, tracks 2 and 3, track 1, HEVC as large as the photo, which the app does not decode, and track 4, the timed metadata, which repeat the lens's serial number, were taken out, 27.0 MB of the 27.5 MB, with the box of zeros before mdat. The serial numbers of the camera's body and of the lens were replaced with zeros in the metadata. The previews, the rest of the metadata and the XMP data are as the camera wrote them. |

The same script makes it again from the original, and checks its SHA-256,
`65b5fb01b9670a44dc628630da9ef3d8d446c1bc9efa15e4a94222b1e807cd5e`.

# Face fixtures

`faces/` holds two photos with faces, for the search for faces of the
Selection menu's Narrow Down to Photos with Faces (`src/app/face-search/`).
Both are photographs of NASA, in the public domain as works of the United
States government, as Wikimedia Commons hosts them:

| File | Source |
| --- | --- |
| `faces/astronaut-portrait.jpg` | [Commander Eileen Collins - GPN-2000-001177.jpg](https://commons.wikimedia.org/wiki/File:Commander_Eileen_Collins_-_GPN-2000-001177.jpg), NASA, public domain. One large face. |
| `faces/astronaut-crew.jpg` | [STS-114 crew.jpg](https://commons.wikimedia.org/wiki/File:STS-114_crew.jpg), NASA, public domain. Seven faces, smaller. |

Each was scaled from the Commons rendering of 960 pixels to 640 at its longer
side, and its metadata replaced with ExifTool: a location at the Johnson Space
Center and a date taken, made up for the tests, so that the application can
select them (only photos with a location can be). YuNet, the detector, scores
their faces 0.93 and 0.94, and the repository's own photos in
`test/test-resources/actual-photos/` at most 0.38, against the threshold of 0.8.
