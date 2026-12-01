# The colors of a TIFF photo's ICC profile in its thumbnail: status

Changed on 2026-12-01.

## What was asked

Since #904, the app decodes a TIFF photo's image itself, in a utility process, to a JPEG from which the page makes the
thumbnail (`docs/tasks/20261201_tiff-thumbnails/STATUS.md`). The file's ICC profile (InterColorProfile, tag 34675) was
not applied, so a photo exported in ProPhoto RGB or Adobe RGB showed greyer than it is, and one in CMYK more cyan. The
owner asked that the thumbnails of TIFF files with ProPhoto RGB, Adobe RGB and CMYK profiles show the colors that
Preview shows.

## What the thumbnails showed, against Preview

A chart of 32 colors (primaries, skin, sky, foliage and greys), matched by ColorSync from sRGB into each profile and
written by ImageIO as a TIFF file; its thumbnail as the page makes it, against the TIFF file drawn by ColorSync into
sRGB, as Preview shows it. The most and the mean difference of a channel, of 255:

| The TIFF file's profile | Before | Now |
| --- | --- | --- |
| sRGB | 1 / 0.5 | 1 / 0.5 |
| Adobe RGB (1998) | 144 / 25.6 | 2 / 0.6 |
| ProPhoto RGB (ROMM RGB), 8 bits | 167 / 43.0 | 25 / 2.2 |
| ProPhoto RGB, 16 bits | 169 / 43.8 | 27 / 2.2 |
| Display P3, as Photos exports an iPhone's photo | 114 / 23.5 | 3 / 0.8 |
| Generic CMYK Profile | 111 / 44.3 | 4 / 2.2 |
| Generic Gray Gamma 2.2 | 0 / 0 | 0 / 0 |

ProPhoto's most is its cyan, on the edge of sRGB's gamut: the JPEG's YCbCr, rounded, moves its red in ProPhoto RGB by
one of 255 (169 for 168), which moves sRGB's red from 2 to 27, at any quality of the JPEG. Its other 31 colors came
within 7.

Photos of the test resources at 400 pixels, against ColorSync's drawing of the whole photo at that size: the mean
difference of each channel, red, green and blue, which shows a shift of the colors apart from the resampling, in which
the app's box filter and ColorSync differ:

| Photo | Before | Now |
| --- | --- | --- |
| `Apple Park` exported by Photos, in Display P3 | +5.0 / −0.9 / +0.4 | 0.0 / −0.3 / −0.1 |
| `Kobe` in ProPhoto RGB, 16 bits | −1.5 / −6.3 / −7.0 | +1.1 / +1.8 / +1.1 |
| `Kobe` in Adobe RGB | +7.8 / +4.7 / +4.9 | +0.2 / +0.3 / +0.5 |
| `Unga` in Generic CMYK Profile | −6.9 / +10.2 / +36.8 | −1.6 / 0.0 / +0.5 |
| `Kobe` in Generic CMYK Profile | −6.7 / −0.2 / +4.2 | −1.8 / −0.6 / 0.0 |
| `Kobe` in Generic Gray Profile (gamma 1.8) | −7.2 each | +1.1 each |

## How Chromium applies a JPEG's profile

The page makes the thumbnail with ImageDecoder and a canvas (`src/app/jpeg-png-thumbnail/jpeg-png-image-decoding.ts`).
Measured in Electron 45.3.2's page, with JPEGs of the chart as ImageIO writes them, each with its profile:

- RGB: applied, as ColorSync does: Adobe RGB within 2 of ColorSync, ProPhoto RGB within 10, Display P3 within 4.
  ImageDecoder tags the frame with the profile's colors, and drawImage converts them to the canvas's sRGB.
  `orientedJpeg()` keeps every segment but the JPEG's own EXIF ones, so the page keeps the profile when it adds the
  photo's orientation.
- CMYK, in a JPEG of four components with Adobe's APP14 segment: applied roughly. Black showed 49 of 255 against
  ColorSync's 15, and the colors 5.3 from ColorSync's on average. A profile whose 16 corners each had an L* of their
  own showed why: every patch with K came out at the corner of C, M and Y full without K, so Chromium folds K into C, M
  and Y before it applies the profile.
- Grey: applied to a JPEG of one component only. In a JPEG of three, as jpeg-js writes, a profile of grey is left out,
  as is one of CMYK.

## What was done

- The main process finds where the first page's profile is (`readTiffStructure()` in `src-main/tiff/tiff-file.ts`),
  without reading it, as it reads the directories of every TIFF file of a folder; up to 16.7 MB, as 255 APP2
  segments hold. The utility process reads it, with the image, from the file that it checks is the one whose
  directories were read (`decodeToJpeg()` in `src-main/tiff/tiff-thumbnail-worker.ts`). The first page's profile is
  that of its reduced copies too, whose directories have none. An entry of the profile whose count or offset is past
  what a number holds, as of a broken BigTIFF file, leaves out the profile, not the file's thumbnail.
- A profile of RGB: the JPEG carries it in APP2 segments, and the page's decoder applies it
  (`src-main/tiff/icc-profile.ts`). It describes RGB, a palette and JPEG's YCbCr, as the decoding gives them.
- A profile of CMYK or of grey: the utility process converts the colors to sRGB through it
  (`src-main/tiff/icc-conversion.ts`), through its AToB0 table (lut8, lut16 or lutAToB, of ICC's versions 2 and 4)
  or a grey's grayTRC, read within the size of its tag as skcms reads it, to the PCS and then to sRGB, as ColorSync
  does. CMYK's inks are averaged by the box filter, and each pixel of the thumbnail converted: about 130 ns a pixel on
  an Apple M5 with other work running, 16 ms for a thumbnail of 400 pixels and 0.4 s for one of 2,000, where
  converting each pixel of the image would take 1.6 s for 12 megapixels. Grey goes through a table of 256. CMYK
  without a profile is shown as before: each pixel of the image converted without the ink's profile, then the colors
  averaged.
- A profile of other colors than the image's is left out, as Chromium leaves it out, as is one that is not a profile,
  or that the conversion cannot read. So is a profile of grey for a band of more than 8 bits, or signed, whose values
  are stretched (`profileColorSpaceOf()` in `src-main/tiff/tiff-decoding.ts`).
- A JPEG that the file holds, which the page shows as it is (Photoshop's thumbnail, or EXIF's in an IFD1), is not
  changed.

Considered, and left out:

- A JPEG of CMYK, of four components with Adobe's APP14 segment and the profile, for Chromium to apply: written and
  measured, it came out as ImageIO's JPEG of CMYK did (49 for black, 5.3 on average), as Chromium folds K. jpeg-js
  writes no such JPEG, so it would have needed an encoder of its own as well.
- A library of color management (Little CMS, as native code or WebAssembly): a dependency for what a few hundred lines
  of JavaScript do for the tables of the profiles of CMYK and grey.

## Tested

- `test/src-main/tiff/icc-profile.spec.em.main.ts`: the APP2 segments, their limit, and the colors in a profile's
  header.
- `test/src-main/tiff/icc-conversion.spec.em.main.ts`: CMYK through tables of each type, the interpolation between
  the points of a table, grey to XYZ and to Lab, and the profiles that are not converted.
- `test/src-main/tiff/tiff-file.spec.em.main.ts`, `tiff-decoding.spec.em.main.ts` and `tiff-thumbnail.spec.em.main.ts`:
  where the profile is, and those that are not taken; CMYK and grey decoded through a profile; the JPEG of each kind
  through the utility process, with a reduced copy, and Photoshop's thumbnail as it is.
- `test/src/app/jpeg-png-thumbnail/jpeg-png-image-decoding.spec.em.renderer.ts`: the page shows a TIFF file's red in
  green through a profile of RGB with red and green swapped, turned or not, and CMYK in the colors of its profile.
- The profiles of the tests are made by `test/test-util/icc-profile.mjs`, so that none is committed.
- By hand, the chart and the photos above, through the app's code and the page's decoding in Electron.

## Left for later

- The thumbnails that the cache keeps from before were made without the profile, and are shown until their photo
  changes or the cache is deleted (the Cache tab of the Settings dialog). TIFF thumbnails are not in a release yet,
  1.13.0 being the latest, so only those made by a development build are.
- The JPEG of an image of old-style JPEG (compression 6), which the page shows as it is, does not carry the file's
  profile. No photo with a location was seen to have one.
