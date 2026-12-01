# Reading only the file whose real path was checked: status

Changed on 2026-12-01.

## What was asked

The main process checked that a file that the page asked for was in a folder that the user opened by its real path,
with its links followed (`showablePathIn()`), then opened the file by that path. A program that replaced the file, or
a folder on its way, with a link between the two had the main process read what the link led to, anywhere, and give
it to the page. The automated review of pull request #904 pointed it out for the thumbnails of TIFF photos; #904
closed it in the utility process that decodes them, and left the rest for one change across the app
(`docs/tasks/20261201_tiff-thumbnails/STATUS.md`, "Left for later"). The owner asked for that change.

## What reads a file for the page after the check

Each of these now opens the file with `openShowableIn()` or `readShowableIn()` (`src-main/file-server/showable-file.ts`)
and reads it through the handle alone.

| Where | Before | Now |
| --- | --- | --- |
| The page's photos and the app's thumbnails (`plm-file:`, `src-main/file-server/photo-files.ts`) | `net.fetch` of the real path's `file:` URL, which Chromium opened by the path | streamed from the handle, with the headers that Chromium gave (below) |
| The EXIF thumbnail of a photo (`plm-file:`, `exifThumbnailJpeg()`) | exifr, or the TIFF reader, opened the real path | exifr's reader takes the handle (`electron-util/managed-exifr.js`), as the TIFF reader does |
| The preview of a Canon CR3 photo, and its JPEG for a thumbnail (`src-main/cr3/cr3-ipc-setup.ts`) | opened the real path | read through the handle |
| The JPEG of a TIFF photo for its thumbnail (`src-main/tiff/tiff-ipc-setup.ts`) | opened the real path; the utility process opened it again, and decoded it only where its device, inode, size and time were those that the main process had read | read through the handle; the utility process still opens the path, and decodes it only where it is the file of the handle, so that it decodes the file that was checked |
| A CR3 photo in Photo Data Viewer (`src-main/photo-data-viewer/cr3-photo-for-viewer.ts`) | opened the real path | read through the handle |

## How the file is opened

- The real path is checked as before, then the file is opened by it to read, without blocking (`O_NONBLOCK`).
- On macOS, with `O_NOFOLLOW_ANY` (macOS 11 and later; the app needs 13), which refuses a link anywhere in the path:
  nothing can come between the check and the open. Node.js does not name the flag, so its value, `0x20000000` of
  `sys/fcntl.h`, is written in the code.
- On Linux, with `O_NOFOLLOW`, which refuses a link at the end of the path only; on Windows, Node.js has neither.
- After the open, on every system: what was opened must be a file; the real path, taken again, must be the same; and
  the file at that path, without following a link at its end (`lstat`), must be the one opened, by its device and
  inode, compared as BigInts. A link on the way would have to be put in place for the open, taken away for the second
  real path and put back for the comparison, all within microseconds.
- A named pipe, which the open of a CR3 or TIFF file would have waited on until a program wrote in it, is now opened
  at once, and refused as what is not a file.

## The headers of plm-file:

The page asks `plm-file:` for JPEG and PNG files only: the photos that it shows itself, and the thumbnails that the app
made. Chromium (Electron 45.3.2, on macOS) gave a `file:` URL of such a file `Content-Type` `image/jpeg` for `.jpg`,
`.jpeg`, `.jpe` and `.jfif`, `image/png` for `.png`, and `Last-Modified`, and nothing else. The answer from the handle
has the same two, and `application/octet-stream` for any other extension, for which Chromium took the type from the
system (`image/x-canon-cr3` for `.cr3` on macOS) or from the bytes. `Access-Control-Allow-Origin` is the page's, as
before. The status of each answer is as before, but for a file that the main process cannot open, as one that it may
not read, whose request failed with the error of `net.fetch` and now gets 404, as a file that is not shown.

## Tested

- `test/src-main/file-server/showable-file.spec.em.main.ts` does each swap where it could come, by running it right
  before the open or the `lstat`: the file replaced with a link to a file elsewhere, a folder on the way replaced with
  a link (a junction on Windows) to a folder elsewhere, and the file replaced with another after the open. Each is
  refused. On a Mac, they were refused also with the compiled helper given only `O_NOFOLLOW`, as on Linux, and no
  flag at all, as on Windows; with the checks after the open removed too, the three tests failed.
- `test/src-main/file-server/photo-files.spec.em.main.ts` replaces the photo with a link to another file right after
  the open: the photo, and its EXIF thumbnail, are still the ones answered.
- CI runs both on macOS, Windows and Linux.
- The ten e2e cases that show photos and thumbnails from `plm-file:` passed against the production build on a Mac:
  those of the thumbnails of JPEG, CR3 (with HDR PQ too), TIFF and HEIF photos, of EXIF thumbnails that the page
  cannot decode or that lie on their side, of the Thumbnails tab, of the search for faces, which reads the photos'
  pixels, and of the page showing the photos of an opened folder and no other file.

## Measured

The photos of a folder are read as before (their EXIF data is not read through the helper, see below): the helper is
on the way of the thumbnails that the rows and the markers in view show, from `plm-file:`.
`test/performance/tree-rows.mjs`, which opens a folder of 2,000 copies of a JPEG with an EXIF thumbnail, measured the
production build of `main` before the change (1b28d896) against this one, 5 trials each, in turns, on an Apple M5
that other sessions were using too. The medians:

| Build | `openMs` | `rowsAgainMs` | `checkboxMs` | `undoMs` | `scrollFrameMs` | `scrollLongestFrameMs` | `heapMb` | `nodes` | `processMb` |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| before | 590 | 195 | 22 | 22 | 16.7 | 19 | 46.7 | 57,051 | 381 |
| this | 584 | 184 | 24 | 23 | 16.7 | 19 | 46.7 | 57,051 | 390 |

Each trial's rows in view showed their thumbnails, decoded, in both builds. The slowest trials, 845 and 4,527 ms of
the build before and 757 ms of this one, came at random. The launches were made with `CFFIXED_USER_HOME` set to a
folder of their own: macOS kept prompting the development Electron of every worktree to reopen its windows, which
held each launch before Electron's `ready` until it was killed, and a folder of its own has no such history.

## Not changed: the places that check the path as it is written

Reading the EXIF data of the photos of an opened folder, the images of HEIF photos, a JPEG or PNG photo for its
thumbnail, the face regions of a photo and the other photos of Photo Data Viewer, and opening a file with the OS,
check only that the path, as written, is in a folder that the user opened (`isInUserChosenFolder()`), and follow its
links, as the folder's tree does. That was decided in `docs/tasks/20261106_remove-electron-remote/STATUS.md`
(question 6): a link in an opened folder to a photo elsewhere gives the page that photo, as before. With no real path
checked, they have no check for a swap to come after.
