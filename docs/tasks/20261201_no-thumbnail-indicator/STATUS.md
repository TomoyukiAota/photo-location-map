# The image that says that a photo has no thumbnail: status

Investigated, proposed and changed on 2026-12-01.

## What was asked

A photo of which the app can show no thumbnail showed an image of the English words "No Thumbnail Available" in its
place: a PNG of 743 x 82 pixels, shrunk to 80% of the thumbnail's box, so 160 x 18 in a row of the tree and about 6
pixels high for its letters in a tile of a cluster's popup, with no `alt` for screen readers, and turned by the Rotate
button like a photo. The owner asked for an icon or an illustration in its place that says on its own that there is
no thumbnail, clearly apart from the image that says that a thumbnail is being made, with its text from the app's
translations and a description for screen readers, the same in the folder tree, the map's popups and the tiles of a
cluster's popup.

Another session proposed, at the same time, the image that says that a thumbnail is being made. The two sessions agreed
on one style for both (below). The owner chose that session's option B, a still picture with an hourglass, and this
one to go with it.

## Where it was shown, and where a broken image was

`PhotoInfoViewerComponent.thumbnail()` gave the image of English words for:

| Photo | When |
| --- | --- |
| TIFF | Without an EXIF thumbnail that the page can show: none in the file; one that exifr cannot extract (`extract-failed`, the file's directories past its first 64 KB, as `test/test-util/tiff-with-directories-after-pixels.mjs` makes them); one cut short (`thumbnail-cut-short`); one that the canvas cannot turn (`rotate-failed`); one that Chromium cannot decode (`UndecodableThumbnailService`); or no EXIF data at all |
| CR3 | At Fast, or at High quality where the app cannot make the thumbnail, when the JPEG that the camera wrote in it is missing, cannot be read or cannot be decoded (`Cr3PreviewService`) |

Two photos of which the app can show no thumbnail either showed the browser's sign of a broken image, 16 x 16 pixels,
seen in the app:

- A JPEG or PNG photo without an EXIF thumbnail that a place may show, whose own image the page could not decode
  either, as an empty or damaged file: `JpegPngThumbnailService` left it to show itself (`photoItself`), whose image
  failed to load, and `onThumbnailError()` looked at the EXIF thumbnail's errors only.
- A HEIF photo that holds no small thumbnail, whose image neither the page nor the main process could decode, as a file
  cut short: `HeifThumbnailService.stateOf()` gave the address of the cache's file, which the main process could not
  write.

## What it is now

| | |
| --- | --- |
| Glyph | Material Symbols Outlined "hide_image", weight 400 (Apache License 2.0), in #6e6e6e, as SVG in the app (`IconDataUrl.noThumbnail`): the icon font of `index.html` comes from Google Fonts, which an offline app does not have |
| Size | The indicator is 30% of the box, from 36 to 96 pixels, and 44 in a tile; the glyph is 84% of it: 50 x 50 in the default box of 200, 37 x 37 in a tile |
| Text | "No thumbnail available" under the glyph, 12 pixels (11 in a tile), #555, in 90% of the box, broken as `balanced-lines` breaks a text. The img's `alt` is the same text, for screen readers; the text that the box shows is not read again |
| Motion | None. Shown at once |
| Rotation, shadow | Neither: the Rotate button turns nothing, and the glyph has no shadow under the pointer. A click still opens the file, as on a thumbnail |
| Right to left | The glyph is not mirrored, as it points nowhere; the text is centered |
| Backgrounds | 3:1 for the glyph and 4.5:1 for the text, or more, on white (5.10 / 7.46), a row under the pointer (4.28 / 6.25), a chosen tile (4.07 / 5.95) and a revealed row (4.24 / 6.20). The app has no dark theme |
| The two broken images | Show the same image: `UndecodableThumbnailService` keeps the JPEG and PNG photos shown as themselves that the page could not decode, by their `Photo`, so that the folder opened again tries a mended file again; `HeifThumbnailService.stateOf()` gives `failed`. A path too long for Windows keeps its text that says why |
| Why there is none | Not shown. The reasons are few (the file holds none that the app can show; the app could not read its image), the user can do the same for each (click to open the file in another app), and the log has most of them |

Nothing of it is in the template: the img shows the glyph, and the box's `::after` shows the text from
`--plm-no-thumbnail-text`, which `AppComponent` sets once from `t()` on the application's root element, as a CSS string
(`src/app/shared/css-string.ts`). So a viewer, of which there is one for every photo of the tree, has no element,
binding, listener or object more, and a box that shows a thumbnail has no style more: `--plm-indicator` is set on a box
that shows the image only.

The text is in all 42 languages, in each language's word for a thumbnail, as its Rotate Thumbnail and its Thumbnails tab
have it. All of them fit in every box: a page made of the component's compiled styles, with the DOM of its template, of
120 boxes (each language in a tile of 100 pixels and a box of 200, and the longest at 150 and in the smallest popup, of
100) has no text below its box. Galician, the longest, takes three lines in a tile. A text too long for its box shrinks
the indicator's row, and the glyph with it, rather than leave the box: a text of six lines in a tile shrank the glyph
from 37 to 21 pixels and stayed in the box. `test/layout/app-in-every-language.mjs` measures the texts of the DOM, which
`::after` is not.

## Shared with the image that says that a thumbnail is being made

| | Being made (option B) | No thumbnail |
| --- | --- | --- |
| Glyph | One SVG: Material Symbols "image" in the middle 84% of a square, and an indigo (#3f51b5) "hourglass_empty" on a white disc in its lower right corner; the img is the indicator's square | "hide_image"; the img is 84% of the indicator |
| Shared | #6e6e6e; the photo's glyph at the same size and place; no card, no shadow, no rotation, not mirrored; a click opens the file | |
| Text | "Generating thumbnail..." (`photoInfo.generatingThumbnail`, `--plm-generating-thumbnail-text`) | "No thumbnail available" (`photoInfo.noThumbnail`, `--plm-no-thumbnail-text`) |
| Shared | The box's `::after`, from `AppComponent`; 12 pixels (11 in a tile), #555, 90% of the box; the img's `alt` is the same text; the box a grid of the indicator's row, which gives way to a long text, and the text's | |
| Timing | Shown after 500 ms, faded in over 0.3 s; no other motion, which cost every waiting row of a large folder | At once |

This change gives the styles to the image of no thumbnail only, with selectors that leave out the image of a thumbnail
being made, which looks as it did. The change for that image widens them to both.

## Costs

`test/performance/tree-rows.mjs`, 2,000 rows, 3 trials of each build in turn, production builds of `main` at 1fb22e3c
and of this change on it. The folder of TIFF files was opened by a copy of the script that takes another photo than
its JPEG; each of its rows shows the image of no thumbnail once it is near the view. Other work kept the computer busy
(load average 21 to 52), so the times spread widely between trials of the same build.

| 2,000 rows (medians) | Open | Rows again | Checkbox | Undo | Heap | Nodes | Listeners |
| --- | --- | --- | --- | --- | --- | --- | --- |
| JPEG, `main` | 882 ms | 255 ms | 57 ms | 55 ms | 46.7 MB | 57,051 | 8,505 |
| JPEG, this change | 686 ms | 278 ms | 59 ms | 57 ms | 46.6 MB | 57,051 | 8,505 |
| TIFF, `main` | 1,072 ms | 268 ms | 42 ms | 44 ms | 45.9 MB | 57,051 | 8,505 |
| TIFF, this change | 1,279 ms | 377 ms | 41 ms | 53 ms | 45.9 MB | 57,062 | 8,505 |

- The nodes, the listeners and the heap are the same. The 11 nodes more of the TIFF folder are the `::after` of the
  rows near the view, which Chromium counts as nodes; the heap after the rows were made again three times is the same,
  47.2 and 46.0 MB.
- A folder of photos with thumbnails costs nothing more: its times are within the spread of its trials.
- A folder where every row shows the image of no thumbnail costs nothing more either. Three trials while the computer
  was busier (load average 21 to 31) gave rows again of 268 ms against 377 ms, but five trials of the final build
  (13 to 26) gave the same median, 353 ms, with `main`'s trials from 225 to 357 ms and this change's from 340 to 389 ms;
  open 1,440 ms against 1,553 ms, from 1,285 to 1,755 ms and from 1,401 to 2,077 ms.

## Checked

- `npm run test:unit:all`: 925 tests of `test:unit:ng`, 489 of `test:unit:em:main` and 135 of
  `test:unit:em:renderer` pass; `npm run lint:ng` and `npm run lint:main` pass.
- The new unit tests of the two broken images, the alt and the text's custom property fail without the change.
- The new e2e case, "a photo of which the app can show no thumbnail says so in a glyph and a translated text…",
  passes, and fails against a build of `main`, where the photos have no glyph, no alt and no text. With it, the 34
  cases whose names have thumbnail, popup, cluster, tile, HEIF, HEIC, CR3, face, rotate or TIFF in them pass against
  the development build, which fails a case that logs NG0100.
- The texts of the 42 languages fit their boxes, as above, on a page of the component's compiled styles.
