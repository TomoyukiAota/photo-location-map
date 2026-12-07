# What a photo's row of the folder tree tells a screen reader: status

Investigated and proposed on 2026-12-01, changed on 2026-12-07.

## What was asked

A row of the folder tree is a treeitem that takes its name from what it holds. Every photo's row near the view ended
its name with the names of its buttons, which are only transparent until the pointer is over the row, and started with
a disabled button without a name: the room that lines the checkbox up with a folder's expand button. The task: what a
photo's row should say to screen readers, how its buttons stay reachable by the keyboard and screen readers if they
leave the row's name, and whether that room can be left out, without an element, a binding or an object more for each
row.

## What screen readers got

Read from Chromium's own accessibility tree (CDP's `Accessibility.getFullAXTree`), in a production build of `main` at
f68db2ae run headless, Electron 45.3.2 (Chromium 156). Screen readers themselves were not run.

| What | Read |
| --- | --- |
| The arrow keys move to a row | treeitem "Apple Park.JPG 2019-03-16 Sat 17:29:58 Rotate Thumbnail Open File Live Photos More Options", level 2 |
| Reading mode goes through the row | [button, disabled, no name] [checkbox "Apple Park.JPG", checked] "Apple Park.JPG" … "2019-03-16 Sat 17:29:58" [button "Rotate Thumbnail"] [button "Open File"] [button "Live Photos"] [button "More Options"] |
| A row far from the view, which has made neither its checkbox nor its buttons | "Photo 0040.JPG 2017-12-16 Sat 20:11:22": its name changed once it came near |
| Tab from a row | the checkbox, then each of its buttons, then the next row's checkbox |

## How the buttons could leave the row's name

Copies of a real row, changed before they were put in the page, so that Chromium computed their names afresh:

| Change | The buttons' names in the row's name | The buttons |
| --- | --- | --- |
| `aria-hidden="true"` on their column | stay | out of reading mode, still reached with Tab |
| `inert` on their column | leave | no longer clickable |
| Each button named by its own `title`, its icon's alt empty | stay | as before |
| `role="list"` on their column | stay | as before |
| `role="group"`, `toolbar` or `menubar` on their column | leave | as before |
| `aria-labelledby` on the row, to the name and the shooting time | leave | as before; ids and bindings for each row |

Leaving the buttons out of the tree and of the Tab order was not an option either: Rotate Thumbnail, Live Photos and
More Options' Google and View Data are on the buttons only. The row's context menu has Show, Select, Open and Open
Folder, and macOS has no key that opens it.

## What changed

The owner chose the recommendation:

- The column of the buttons, in a row of the tree and in a popup of the map, has `role="group"`. Chromium leaves what is
  in a group out of the name that it gives a treeitem from its content, so a row says "Apple Park.JPG 2019-03-16 Sat
  17:29:58", and a photo without a thumbnail "Empty.JPG No thumbnail available". The buttons stay in the tree, in the
  same Tab order, and clickable. `group` rather than `toolbar`: a toolbar is read as such and, in the ARIA Authoring
  Practices, moves between its buttons with the arrow keys, which these do not.
- The room before a photo's checkbox is an empty span of the same 48 pixels, which Chromium leaves out of its tree,
  rather than a disabled `mat-icon-button`. A row near the view has three elements and a component fewer.
- That Chromium leaves a group's content out of a name from content is Chromium's own: the recursion of accname 1.2
  can be read to take it in. The e2e cases read the rows' names from Chromium's tree (`accessibilityOf()`), so that an
  upgrade of Electron that changes it fails them.

| Place | Before | After |
| --- | --- | --- |
| The arrow keys move to a photo's row | "Apple Park.JPG 2019-03-16 Sat 17:29:58 Rotate Thumbnail Open File Live Photos More Options" | "Apple Park.JPG 2019-03-16 Sat 17:29:58" |
| A row of a photo without a thumbnail | "Empty.JPG No thumbnail available Rotate Thumbnail Open File More Options" | "Empty.JPG No thumbnail available" |
| Reading mode in a row | [button] [checkbox] … [4 buttons] | [checkbox] … [group] [4 buttons] |
| A row far from the view, then near it | its name changed | the same name |
| Tab, Shift+Tab, Enter, Space, the context menu | | the same |

## Costs

`test/performance/tree-rows.mjs`, 2,000 copies of a JPEG that has an EXIF thumbnail, production builds launched in
turn, 5 trials each. First the prototype on `main` at f68db2ae, with a copy of `main` built where the prototype was,
to tell where a build lies from the change, at a load average of 3 to 6; then the change on `main` at 845d7163, both
built in the same place, at 4 to 9.

| 2,000 rows, medians of 5 | Open | Rows again | Checkbox | Undo | Scrolling, mean frame | Heap | Nodes | Listeners |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `main` at f68db2ae | 618 ms | 195 ms | 28 ms | 33 ms | 16.7 ms | 46.1 MB | 57,010 | 8,501 |
| A copy of it | 600 ms | 199 ms | 22 ms | 33 ms | 16.7 ms | 46.0 MB | 57,010 | 8,501 |
| The prototype on it | 593 ms | 195 ms | 25 ms | 31 ms | 16.7 ms | 46.0 MB | 56,970 | 8,501 |
| `main` at 845d7163 | 731 ms | 197 ms | 23 ms | 28 ms | 16.7 ms | 46.1 MB | 57,010 | 8,501 |
| The change on it | 625 ms | 193 ms | 25 ms | 31 ms | 16.7 ms | 46.0 MB | 56,970 | 8,501 |

- The times differ less than the two builds of `main` at f68db2ae do; the time to open varied most, from 599 to 946 ms
  in the trials of `main` at 845d7163.
- 40 nodes fewer once the folder is open, and more as rows come near the view: each row near it has a span in place
  of a button and the three spans in it. `role="group"` is a static attribute: no binding, no listener.
- The rows are laid out as before, to a tenth of a pixel, in English and Arabic: a folder's expand button is 48 pixels
  wide in this theme, and a photo's checkbox starts where a folder's does at the same level.

## Left

Proposed as a task of its own, "Propose a keyboard model for the folder tree":

- Moving to a row with the arrow keys does not say whether its photo is checked, which is shown on the map: the
  checkbox is in the row, and the row has no state of its own. `aria-checked` on the treeitem gives Chromium the row's
  state; bound in the tree's template, it measured no time more with 2,000 and 10,000 photos and about 0.3 KB of heap
  for each row, but the tree's template would read the selection again
  (`docs/tasks/20261119_checkbox-checks-changed-rows/STATUS.md`).
- Enter and Space on a row do nothing: nothing takes the CDK node's `activation`.
- Tab goes through every row's checkbox and buttons, as each row is made when the focus scrolls it near: 161 presses
  to leave a folder of 40 photos at a person's pace. The tree of the ARIA Authoring Practices is one stop of Tab.
- A folder's expand button has no name, as its icon is `aria-hidden`; the treeitem has the folder's expanded state, and
  the arrow keys expand it.
- A photo without a location says nothing of it: its grey box in place of the checkbox is out of the tree.
- On macOS, no key opens a row's context menu: Shift+F10 does not, and Mac keyboards have no context menu key.
