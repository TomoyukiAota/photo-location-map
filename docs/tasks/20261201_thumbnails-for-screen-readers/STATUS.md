# What a photo's thumbnail tells a screen reader: status

Investigated, proposed and changed on 2026-12-01.

## What was asked

The img of a photo's thumbnail in `PhotoInfoViewerComponent` had no alt, so a screen reader got an image without a
name in every row of the folder tree, every tile of a cluster's popup and every popup of the map. Only the images that
stand in for a thumbnail had one (`docs/tasks/20261201_generating-thumbnail-indicator/STATUS.md`,
`docs/tasks/20261201_no-thumbnail-indicator/STATUS.md`). The task: find what screen readers get, and propose what each
place should say, without an element, a binding or an object more for each viewer.

## What screen readers got

Read from Chromium's own accessibility tree (CDP's `Accessibility.getFullAXTree`), in a production build of `main` at
6a15e704 run headless, Electron 45.3.2 (Chromium 156):

| Place | Read |
| --- | --- |
| A row of the folder tree | treeitem "Apple Park.JPG 2019-03-16 Sat 17:29:58 Rotate Thumbnail Open File More Options", with an image without a name in it |
| A popup of the map | an image without a name, then "Apple Park.JPG", the shooting time and the buttons |
| A tile of a cluster's popup | an image without a name, then the date and the time: the photo's name nowhere |
| The picker of overlapping photos | its viewers are `inert`, so out of the tree: only its buttons, as "Kobe 1.JPG 2017-12-16 20:11:22" |

- A screen reader says "image" or "unlabeled image" for such an image, and some read a name from its address: here the
  whole path in one escaped part, as `plm-file://local/%2FUsers%2F…%2FApple%20Park.JPG.plm.jpg?size=400`.
- A row takes its name from its content, to which an image without a name adds nothing.
- Playwright's `ariaSnapshot()` listed the picker's inert viewers, which Chromium leaves out: it works the tree out
  itself. The e2e checks below read Chromium's tree.

## Why alt="" alone was not enough

Synthetic img elements in the application's page, in Chromium's tree:

| img | Chromium's tree |
| --- | --- |
| No alt | image "" |
| `alt=""`, no listener | left out (emptyAlt) |
| `alt=""`, a listener for clicks on the img | image "" |
| `alt=""`, a listener on an element around it only | left out (emptyAlt) |
| `aria-hidden="true"` or `role="presentation"`, with a listener | left out |

The img of a thumbnail had the listener that opens the file; in a tile, one that did nothing, as the tile's listener
chooses the tile.

## What was chosen

The owner chose option A:

| Option | A row and a popup | A tile |
| --- | --- | --- |
| A (chosen) | Nothing: the photo's name is beside the thumbnail, and the Open File button does what its click does | The photo's file name, which the tile shows nowhere |
| B | The file name: a row's name says it twice, "Apple Park.JPG Apple Park.JPG 2019-03-16 …" (tried in the application) | The file name |
| C | Nothing | Nothing: the date and the time only, the same for every photo of a burst |
| D | "Thumbnail of …": a new text in the 42 languages, made for each viewer at each check, and said twice in a row as in B | The same |

The images that stand in for a thumbnail keep their alt, and so does the explanation that is shown in place of a
thumbnail whose path is too long for Windows.

## How

- In a row and a popup, the listener of the click moved from the img to the box around it
  (`.photo-info-viewer-thumbnail-container`), and the img of a photo has `alt=""`. `onThumbnailClick()` opens nothing
  for a click on the box itself, on the room around the image or on the text under an image that stands in for a
  thumbnail (the box's `::after`), as before.
- In a tile, the img has no listener, and its alt is the photo's file name, unless it says what stands in for the
  thumbnail.
- No element, binding, listener or object more for a viewer: a row has the same listeners, one of them moved, and a
  tile one fewer; the alt is the binding that there was.
- Not chosen: `aria-hidden="true"` on the img of a row and a popup, with the text of an image that stands in for a
  thumbnail read from `::after` instead. It reads the same otherwise, but a screen reader would no longer hear in a row
  or a popup the explanation for a path too long for Windows, which tells what to do, and it would have changed how the
  two indicators of 2026-12-01 are read.
- A thumbnail of a photo that does not load, and that `onThumbnailError()` leaves as it is, as one that the app made
  and whose file in the cache cannot be read, shows nothing rather than the browser's sign of a broken image, as an img
  with `alt=""` does.

Read in the build of the change, made as a prototype before the owner chose:

| Place | Before | After |
| --- | --- | --- |
| A row | the row's name, then … [image] … | the same name, without the image |
| A row of a photo without a thumbnail | [image "No thumbnail available"] | the same |
| A popup | [image] "Apple Park.JPG" … | "Apple Park.JPG" … |
| A tile | [image] "2017-12-16 Sat" "20:11:22" | [image "Kobe 1.JPG"] "2017-12-16 Sat" "20:11:22" |
| A tile of a photo without a thumbnail | [image "No thumbnail available"] … | the same |

Clicks were the same before and after, with the main process recording the commands that would open a file, as the
e2e suite's `recordOpenCommands()` does: the image of a row opens the photo, the room around it in its box nothing,
the image that says that there is no thumbnail the photo, the text under it nothing, a tile's image chooses the tile,
and the image beside the tiles opens the photo.

## Costs

`test/performance/tree-rows.mjs`, 2,000 copies of a JPEG that has an EXIF thumbnail, production builds of `main` at
6a15e704 and of the change on it, launched in turn. The last series had a copy of `main` built where the change was
built, to tell where a build lies from the change, with a load average of about 7:

| 2,000 rows, medians of 5 | Open | Rows again | Checkbox | Undo | Heap | Nodes | Listeners |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `main` | 598 ms | 198 ms | 20 ms | 30 ms | 46.5 MB | 57,048 | 8,505 |
| `main`, built where the change was | 647 ms | 214 ms | 24 ms | 28 ms | 46.5 MB | 57,048 | 8,505 |
| The change | 616 ms | 197 ms | 23 ms | 27 ms | 46.5 MB | 57,048 | 8,505 |

- The nodes, the listeners and the heap were the same in all 46 launches of the five series.
- In two earlier series, the change made the rows again 20 to 50 ms slower; its Checkbox and Undo were slower there
  too, which the change does not touch, and in the last series the two builds of `main` differed by more than the
  change did: the load of the computer, from 5 to 50, and where a build lay.

## Checked

- `npm run test:unit:all`: 949 tests of `test:unit:ng`, 570 of `test:unit:em:main` and 137 of `test:unit:em:renderer`
  pass. `npm run lint:ng` passes.
- e2e, against the development build: "a photo's information, in the tree and in a popup of the map…", "a cluster of
  photos taken at one place…" and "a photo of which the app can show no thumbnail…" pass, with what Chromium's tree has
  read by `accessibilityOf()`. The first two fail against a build of `main`, where the image of a row and that of a
  tile have no name. With them, the 34 cases whose names have thumbnail, popup, cluster, tile, HEIF, HEIC, CR3, rotate,
  TIFF or face in them pass against the development build.

## Left

- The tiles of a cluster's popup cannot be reached or chosen with the keyboard: a tile is a generic element, with
  neither a name nor the focus. The picker of overlapping photos has a button for each photo, with its name and time,
  over an inert viewer. With such a button, a tile's image would be left out as well. Done on 2026-12-07
  (`docs/tasks/20261201_cluster-tiles-keyboard/STATUS.md`): the tiles are a list box, each named by its photo's name
  and shooting time, and what a tile holds, its image among it, is hidden from screen readers, with the image's alt
  empty as in a row and a popup.
- A row's name ends with "Rotate Thumbnail Open File More Options", as its buttons are only transparent until the
  pointer is over the row, and each row starts with a disabled button without a name: the room that lines the checkbox
  up with a folder's expand button.
