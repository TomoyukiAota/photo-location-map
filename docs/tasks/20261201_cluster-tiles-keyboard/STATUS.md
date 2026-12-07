# The tiles of a cluster's popup with the keyboard and screen readers: status

Investigated and proposed on 2026-12-01, changed on 2026-12-07.

## What was asked

The tiles of a cluster's popup could be chosen with a pointer only: a tile was a generic element, with neither a name
nor the focus (`docs/tasks/20261201_thumbnails-for-screen-readers/STATUS.md`, "Left"). The task: find how a keyboard
user gets into the popup and from tile to tile, what each tile should say to a screen reader, how the chosen one is
told, and what becomes of Show Photo Taken Before and After, at a cost per tile that a cluster of thousands of photos
can bear; then propose.

## What there was

Read from Chromium's own accessibility tree, through CDP's `Accessibility.getFullAXTree` and `getPartialAXTree`, in a
production build of `main` at f68db2ae run headless, Electron 45.3.2 (Chromium 156). No screen reader itself was run:
this tree is what they read.

| Where | What there was |
| --- | --- |
| A cluster on the map | A button that Tab reaches, named by its number of photos ("3"). **Enter and Space did nothing.** The map listened to `clusterclick` only; Leaflet.markercluster fires a key on a cluster as `clusterkeypress`, which its own listener takes only while `spiderfyOnMaxZoom` or `zoomToBoundsOnClick` is on, and both are off. The keyboard reached a cluster's popup only through Show in Map of a row's More Options, or Show Photo Taken Before and After. |
| The popup opening | It did not take the focus, from a click or from Show in Map. |
| The order of Tab | The map keeps the photos of the popup open on a pane of their own (`PhotosOfOpenPopup`), which `createPane()` adds after the popup pane: **Tab from the cluster under the popup went past the popup**, to the map's controls. Shift+Tab went into the popup from its end. |
| A tile | Neither a name, nor the focus, nor a role. A screen reader read an image (named by its photo's file name since 2026-12-01), then the date and the time; which tile was chosen, only the background told. |
| A tile's rotate button | Shown only while the pointer is over the thumbnail (`visibility: hidden`), so out of the keyboard's reach. |
| Escape in the popup | Nothing: Leaflet's keyboard handler, which closes the popup with Escape, works only while the map's own element has the focus. |
| Show Photo Taken Before and After | They chose the next photo's tile in the popup, and nothing told a screen reader. |

A single photo's popup is skipped by Tab in the same way, as its marker goes to the same pane; that is left as it was
(below).

## What was chosen

The owner chose option A, with the defaults proposed: the focus goes to the chosen tile when a click opens the popup
too, as the picker of overlapping photos gives it to its first photo, and the list box is named by the picker's
heading, "Choose a photo", so that there is no text to translate.

| Option | A screen reader | The keyboard | Per tile |
| --- | --- | --- | --- |
| **A, chosen: a list box** | listbox "Choose a photo", option "Kobe 2.JPG 2017-12-16 Sat 20:11:22", selected | One stop of Tab, at the chosen tile; the arrows, Home and End go from tile to tile and choose | Three bindings; no element, no listener |
| B: the picker's way, a button over each tile, whose viewer is inert | button "Kobe 2.JPG 2017-12-16 Sat 20:11:22", with `aria-pressed` or `aria-current` for the chosen one | **A stop of Tab for each tile**: 2,000 of them before the buttons beside the tiles, for 2,000 photos. The tile's rotate button no longer works, as in the picker | Two elements and two bindings |
| C: as it was, with the file name as the alt of a tile's image | An image "Kobe 2.JPG" and the date and time | None: tiles cannot be chosen | None |

Not chosen either:

- CDK's list box, which the list of languages has: `CdkOption` adds a directive, two listeners and five bindings to
  each tile, and its key manager goes in one direction only, where the tiles are in rows of three.
- `aria-activedescendant`: the same bindings, with an `id` for each tile in place of `tabindex`, and the focus ring and
  the scroll to the tile to make anew.
- `role="grid"`, which needs an element for each row, and whose row and column numbers say nothing of a photo;
  `radiogroup` and `tablist`, whose Up and Down do not go by rows, and a tab for each of thousands of photos.

## How

- **The tiles' pane** is a list box (`role="listbox"`), named "Choose a photo" (`map.chooseOverlappingPhoto`), with
  one listener for the keys (`PhotoClusterViewerComponent`).
- **Each tile** is an option: `aria-selected` for the chosen one, `tabindex` 0 on the chosen one and -1 on the others,
  so that the tiles are one stop of Tab, and an `aria-label` of the photo's name, or its path where another photo of
  the cluster has the same name (as the picker tells them apart), and its shooting time as the tile shows it. The names
  are made once for the photos, in a `computed` map, rather than at each check of each tile.
- **What a tile holds** is hidden from screen readers (`aria-hidden` in `photo-info-viewer.component.html`): Chromium
  keeps the content of an option in its tree, as an image without a name and the date and time under the option. The
  small button that turns a tile's thumbnail stays for the pointer, out of the order of Tab (`tabindex="-1"`): `inert`,
  as the picker's viewer has, would have made it unusable. The image of a photo in a tile has `alt=""`, as in a row and
  a popup.
- **The keys** (`onTilesKeydown()`): Left and Right go to the tile before and after, as the tiles are laid out, the
  other way round from right to left (`dir="rtl"`); Up and Down go by a row of three, Down to the last tile where the
  row below is shorter; Home and End to the first and the last; at the edges, nothing. The tile that the focus comes
  to is chosen, as a click chooses it. A key with Alt, Ctrl or Cmd is left to the page and the menus: Electron gives
  the View menu's Cmd+Left and Cmd+Right only a key that the page leaves.
- **The map** (`LeafletMapComponent`): Enter on a cluster does what a click does, through `clusterkeypress`; after a
  zoom from Enter, the map's element takes the focus, as Leaflet.markercluster gives it, since the cluster is gone. A
  popup opened from a click or Enter gives the focus to its chosen tile. Escape in the popup closes it, without going on
  to the window, where the map's full screen takes Escape, and gives the focus to the cluster once its photos are back
  among the others (`PhotosOfOpenPopup.giveBack()`), whose element is then another.
- **Show Photo Taken Before and After**: a reveal takes the focus along when it was on the map's photos when the reveal
  was asked for (a tile or a button of a popup, a marker, a cluster, or the map itself, not a control): to the chosen
  tile of a cluster's popup, or to the photo's marker, as the picker gives it to the marker of the photo chosen. A step
  to a photo without a location, which closes the popup, gives the focus to the map's element if the popup had it.
  Within a cluster's popup, the arrows go the way of the View menu's items, which go on past the cluster's photos.
- **The focus ring** of a tile is an outline inside it, as the picker's buttons have, which takes no room.

What Chromium's tree has, in production builds of `main` at 845d7163 and of the change:

| Where | `main` | The change |
| --- | --- | --- |
| The tiles | a generic element, without a name | listbox "Choose a photo" |
| A tile | [image "Kobe 1.JPG"] "2017-12-16 Sat" "20:11:22" | option "Kobe 1.JPG 2017-12-16 Sat 20:11:22", selected |
| A tile of a photo without a thumbnail | [image "No thumbnail available"] "2024-04-01 Mon" "09:31:00" | option "Scan 2.tif 2024-04-01 Mon 09:31:00" |
| A tile under the pointer | [image "Kobe 1.JPG"] [button "Rotate Thumbnail"] "2017-12-16 Sat" "20:11:22" | the option alone |
| Enter on a cluster | nothing | the popup, with the focus on its chosen tile, or a zoom, with the focus on the map |

## Costs

`test/performance/cluster-tiles.mjs`, which this change adds, with 2,000 copies of a JPEG taken at one place:
production builds of `main` at 845d7163 and of the change on it, launched in turn, with a load average of 4 to 6.

| 2,000 tiles, medians of 5 | Open the popup | Choose by a click | Choose by Right | The popup's heap | Nodes | Listeners |
| --- | --- | --- | --- | --- | --- | --- |
| `main` | 204 ms | 22.1 ms | – | 9.60 MB | 30,051 | 6,027 |
| The change | 201 ms | 15.1 ms | 14.5 ms | 10.12 MB | 30,051 | 6,029 |

- The times are within the spread of the trials: 175 to 228 ms to open the popup in `main`, 191 to 209 in the change;
  16 to 25 ms for a click, and 15 to 23.
- The heap is 0.52 MB more for 2,000 tiles, 273 bytes a tile, about 5% of what a tile costs (5.0 KB): the tiles'
  names, made once for the photos, and the three bindings. The nodes are the same, and the listeners two more for the
  popup, in every trial.
- The prototype of 2026-12-01, on `main` at f68db2ae, gave the same: 273 bytes a tile, no node, two listeners for the
  popup. Option B gave 283 bytes and two nodes a tile.

`test/performance/tree-rows.mjs`, as for every change to the viewer, with 2,000 rows: its template changes in the
block of a tile only, which a row does not make. With a copy of the change's build beside that of `main`, to tell
where a build lies from the change, and a load average of 4 to 6:

| 2,000 rows, medians of 5 | Open | Rows again | Checkbox | Undo | Heap | Nodes | Listeners |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `main` | 625 ms | 196 ms | 24 ms | 32 ms | 46.1 MB | 57,010 | 8,501 |
| The change | 628 ms | 188 ms | 24 ms | 28 ms | 46.1 MB | 57,010 | 8,501 |
| The change, copied beside `main` | 620 ms | 195 ms | 29 ms | 33 ms | 46.1 MB | 57,010 | 8,501 |

- A first series of three trials had the change open the folder 130 ms slower than `main` (744 against 616 ms), as the
  load of the computer rose from 4 to 7.5. The series above has no difference: opening a folder, mostly reading the
  photos, follows the load rather than the change.
- The nodes and the listeners were the same in all 21 launches of the two series, and the heap in all but two, of
  `main` and of the copy, which had 0.4 and 0.3 MB more. The longest frame while the sidebar scrolls was one frame or
  two in every build (18 or 33 ms), whose medians went either way in the two series.

## Checked

- `npm run test:unit:all`: 958 tests of `test:unit:ng`, 597 of `test:unit:em:main` (2 pending) and 137 of
  `test:unit:em:renderer` pass. `npm run lint:ng` passes.
- e2e, against the development build and against the production build: the 11 cases about clusters, tiles, popups,
  the picker of overlapping photos, Show Photo Taken Before and After and the map's full screen pass, among them the
  new one, which also passed 6 times in a row against the development build.
- Chromium's tree, in the production build of the change: the table in "How". No screen reader itself was run.

## Left

- **A single photo's popup** is still skipped by Tab from its marker, as the marker goes to the pane after the popup
  pane, and Escape there still does nothing while a button of the popup has the focus. The same handling as a cluster's
  popup would fit it: the focus into the popup when it opens, and back to the marker with Escape.
- **Leaflet's close button of a popup** is named "Close popup" in every language: Leaflet's own `aria-label`, which
  `common.close` could replace. Done on 2026-12-07: it is named "Close" in the application's language
  (`nameCloseButtonOfPopups()` in `LeafletMapComponent`).
- **The six buttons of the region tools (Leaflet-Geoman)** have no name: their tooltips are translated, but on the
  element around each button. Done on 2026-12-07: each button is named by its tooltip (`configureLeafletGeoman()`).
- A cluster is named by its number alone ("3"), and a photo's pin by its shooting time alone, as their labels show.
  "3 photos" would be a new text, with its plural forms, in each language.
- PageUp and PageDown, which could go through the tiles of a large cluster a view at a time.
