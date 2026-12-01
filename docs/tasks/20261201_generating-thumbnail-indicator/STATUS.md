# The indicator of a thumbnail that is being made: status

Investigated, chosen and implemented on 2026-12-01.

## What was asked

The owner asked to replace the image with the English words "Generating Thumbnail", which a row of the folder tree, a
popup of the map and a tile of a cluster's popup show while a photo's thumbnail is made, by an icon or illustration
that says so at a glance, even to someone who cannot read the text beside it; with that text in the application's
languages, and a description for screen readers. The image of "No thumbnail available" is replaced in a change of its
own, in the same style.

## What was shown

- `IconDataUrl.generatingThumbnail`: a white square of 1080 × 1080 with the two words in black, in Lato, which is not
  installed, so that another font drew each letter at its fixed place. At 80% of the box, the white square showed on a
  row under the pointer and on the selected tile. Not translated, and without an alt: screen readers got nothing.
- It showed once a thumbnail had been waited for 500 ms (`generatingThumbnailDelayMs`), then flickered every 3 s.
- `PhotoInfoViewerComponent.thumbnail()` gives it, for:

  | Photo | While | How long, usually |
  | --- | --- | --- |
  | HEIF | its own small thumbnail is not decoded yet, or it has none | 100–220 ms where the page decodes HEVC, so never shown; 0.6–2 s for each one that the main process makes, and longer for those behind them |
  | JPEG, PNG | the app makes the thumbnail of one without a usable EXIF thumbnail | 25–108 ms each, about 31 a second in a large folder: shown after a jump far down the tree, and in a large cluster's tiles |
  | CR3 | the app makes its thumbnail at High quality, or reads the camera's JPEG at Fast | 6–190 ms |

  Times from `docs/tasks/20261121_heif-thumbnails/STATUS.md`, `20261121_full-file-thumbnails/STATUS.md` and
  `20261130_cr3-thumbnails/STATUS.md`.

## What was chosen

- A picture: Material Symbols Outlined (Apache License 2.0), "image" in the grey of `IconDataUrl.search`, `#6e6e6e`, with
  "hourglass_empty" in the theme's primary colour on a round badge at its corner, in one SVG. Not Material Icons' font,
  which the page downloads (`src/index.html`) and which is missing offline.
- Under it, the text `photoInfo.generatingThumbnail`, "Generating thumbnail...", in `#555555`. The img has the same
  text as its alt; the text under it is the box's `::after`, with an empty alternative (`/ ""`), so that a screen reader
  reads it once. In Chromium's accessibility tree, the text of `::after` is a node of its own without `/ ""`, and none
  with it.
- The picture is 30% of the box, from 36 to 96 pixels, and 44 in a tile; the text is 12 pixels, 11 in a tile, on as
  many lines as its language needs in 90% of the box. The picture's row gives way to a longer text, so that the text
  never leaves the box: the picture shrinks, with the hourglass drawn in it.
- It shows after 500 ms, as before, and fades in in 0.3 s. Then nothing moves.
- Nothing of it is in the template: the img changes its src and alt, and the text comes from a custom property that
  AppComponent sets once from `t()`. A viewer has no element, binding or object more for it.
- It turns neither with the rotate button nor for a language written from right to left, as the picture of an object.
- On white, a row under the pointer (`#ebebeb`), the selected tile and that tile under the pointer, and the amber of a
  revealed row, the picture has a contrast of 3.18:1 or more, the hourglass 4.28:1, the text 4.65:1 (WCAG: 3:1 for
  graphics, 4.5:1 for text). `#888888`, the grey of the loading screen, has less than 3:1 on all of them but white.
- The text of every language was written in the words that it has for thumbnails and for generating them
  (`thumbnailGeneration.generating`), with its "...". All 42 fit, uncut and inside the box, in a tile and in a row's box
  of 200 pixels: 1 or 2 lines in a tile, 1 in a row. A text of 5 to 6 lines in a tile fits too, with the picture
  shrunk. Checked by rendering the component's compiled styles in headless Chromium, as
  `test/layout/app-in-every-language.mjs` measures the texts of the DOM, not that of `::after`.

## Why nothing moves

A row of the tree keeps its thumbnail's image once it has come near the view, and a tile of a cluster's popup has its
image wherever it is, so many images may wait at once: after a scroll through a large folder of HEIF photos, every row
passed. Each animation of each image costs the page's main thread.

Measured on 2,000 rows of the tree with the component's compiled styles, in Electron 45.3.2 in a window that is not
shown (`show: false`, `backgroundThrottling: false`), with 20, 200 or 2,000 of them waiting and the view in their
middle: the page's main-thread work for 3 s (`TaskDuration` of the Performance domain), in ms per second, median of 3.
Other work ran on the computer meanwhile, so the values are approximate; headless Chromium gave the same order.

| Rows waiting | Nothing moves | The flicker before | A ring that turns, in 12 steps | A ring that turns smoothly | The same, in the SVG | An hourglass that turns over | A picture that fades in and out |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 20 | 13 | 82 | 73 | 231–247 | 138 | 153 | 89 |
| 200 | 15 | 120 | | 452 | 268 | | |
| 2,000 | 20 | 665 | 967, 29 frames a second | 931–965, 20 frames a second | 791 | 941, 31 frames a second | 987, 41 frames a second |

Motion costs in proportion to the images that wait, the flicker before as much as any; an image that does not move
costs nothing. `will-change: transform` made the ring cost more (338 at 20 rows). A ring that stands still, as the
setting that reduces motion would leave it, looks stuck; an hourglass says that the thumbnail is waited for without
moving, and it is what everyone sees, whatever their setting.

The options shown to the owner, besides the one chosen: the photo's picture in a ring that turns; a grey area with
light moving across it, which repaints each frame and says little once still; the picture fading in and out as before,
which, still, looks like "no thumbnail".

## Measured in the application

`test/performance/tree-rows.mjs` with 2,000 copies of a JPEG that has an EXIF thumbnail, which shows no indicator:
what the change costs every row, against the build of `main` before it. Medians of 3 trials, production builds:

| Build | openMs | rowsAgainMs | checkboxMs | undoMs | scrollFrameMs | scrollLongestFrameMs | heapMb | nodes | listeners | processMb |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Before | 1,665 | 406 | 51 | 40 | 17.9 | 50 | 46.5 | 57,051 | 8,505 | 318 |
| After | 1,348 | 327 | 56 | 46 | 16.8 | 34 | 46.6 | 57,051 | 8,505 | 315 |

The same nodes and listeners; the times differ by less than they did between the trials of one build.

In the application, with a folder of 20 HEIF photos whose thumbnails the main process makes (the page decoding no
HEVC, `PLM_TEST_HEVC_IN_PAGE=off`), in English, Japanese and Arabic: the indicator showed in the rows of the tree and
in every tile of the cluster's popup, with its text, 60 × 60 pixels in a box of 200, uncut and inside its box, its alt
the text of the language, and the text of `::after` with its empty alternative.

## Done since

What was left when this was merged, and is done:

- "No thumbnail available" has the same treatment, since #908: the same picture crossed out, still, with its text, and
  one set of rules for the box of both (`docs/tasks/20261201_no-thumbnail-indicator/STATUS.md`).
- A HEIF photo whose thumbnail cannot be made, without a small thumbnail of its own, showed a broken image after it
  was waited for, as `HeifThumbnailService.stateOf()` gave the path of a thumbnail that was never written. Since #908,
  it gives `failed`, and the viewer shows "No thumbnail available".
- `test/layout/app-in-every-language.mjs` measured the texts of the DOM, not the text of `::after`. Since #921, it
  measures the texts under both indicators in every language.

## Changed the same day: after 1 s, faded in over 1 s, and every thumbnail faded in

Later on 2026-12-01, the owner changed two things:

- The picture and its text start to show once the thumbnail has been waited for 1 s, and fade in over 1 s more, so
  that they are fully shown 2 s after the wait began (`generating-thumbnail-fade-in` in the component's style, which
  alone holds the wait now).
- Every thumbnail that comes in their place fades in over 0.3 s, whether or not they had started to show, as a HEIF
  photo's small thumbnail does a few frames after its row is shown. Until then, one that came before they showed was
  shown at once, from when that fade took 2 s (`docs/tasks/20261121_heif-thumbnails/STATUS.md`).

Shown at once, as before: a thumbnail that a viewer has from the first, as another viewer of the same photo has; the
one of high quality that replaces a small one, without a cross-fade, as the owner chose; and the picture of no
thumbnail. What is above was decided and measured with 500 ms and 0.3 s, and is left as it was.

The picture's fade is its one motion, once for each, and it now lasts 1 s rather than 0.3 s. Measured as above, in
Electron 45.3.2 with 2,000 rows, with the component's compiled styles of `main` before the change and after it, and of
the change without the fade: the main thread's work more than without the fade, over the 3 s after the rows started
to wait, or over the scroll and the 2.2 s after it; and the frames a second while the fades ran. Medians of 5, on a
computer that other work kept busy.

| Rows that start to wait | After 0.5 s, over 0.3 s | After 1 s, over 1 s |
| --- | --- | --- |
| 20 at once | +34 ms, 60 frames a second | +107 ms, 60 |
| 200 at once | +149 ms, 60 | +354 ms, 60 |
| 500 at once | +272 ms, 60 | +770 ms, 60 |
| 2,000 at once | +674 ms, 47 for 0.3 s | +1,471 ms, 34 for 1 s |
| 110, as the tree scrolls by 100 pixels a frame | +31 ms, 60 | +518 ms, 60 |
| 515, as it scrolls by 500 pixels a frame | +269 ms, 60 | +924 ms, 60 |

The work grows with the length of the fade, two to three times. Frames drop only where 2,000 start to wait at the same
moment, as in the popup of a cluster of that many photos taken at one place whose thumbnails are being made: to 34 a
second for the second of the fade, from 47 for 0.3 s. A scroll makes its rows wait a few at a time, and keeps 60.

The thumbnails' fade costs little. Measured in the same way, with the change's styles, the thumbnails coming 200 ms
after their rows started to wait (150 ms in a scroll), before the picture shows, either faded in or shown at once:

| Thumbnails that come in the picture's place | Shown at once | Faded in over 0.3 s |
| --- | --- | --- |
| 20 at once, as in a folder just opened | 60 frames a second | +41 ms, 60 |
| 200 or 500 at once | 60, or 57 for the frames that put 500 in | no more work, within the spread of the trials; the same frames |
| 2,000 at once | a frame of 100 to 200 ms that puts them in, then 60 | +117 ms; that frame 180 to 220 ms, then 56 for 0.7 s |
| One by one, as the tree scrolls by 100 or 500 pixels a frame | 60 | no more work, within the spread; 60 |
