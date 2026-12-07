# High-quality thumbnails in large folders: status

Investigated, proposed, chosen and changed on 2026-12-01.

## What was asked

A study of folders of up to 271,070 photos for issue #543 (`docs/tasks/20261130_metadata-cache/STATUS.md`) found
that, at High quality, the default, the application made a thumbnail of nearly every photo of a folder in the
background once the folder was opened, reading each photo whole. The owner asked how High quality thumbnails should
behave in large folders: what this costs today and what each way to change it would, with a recommendation, and then
for the chosen way to be built.

## How thumbnails were made

- **JPEG, PNG, CR3 and TIFF photos** (`JpegPngThumbnailService`): a thumbnail is made of each photo without an EXIF
  thumbnail that a place may show, and at High quality of each one whose EXIF thumbnail is smaller than the chosen size:
  a camera's or a phone's is 160 x 120 in most JPEGs, so nearly every JPEG. Before the tree showed the folder, the main
  process looked up every such photo in the cache. The photos that a place showed were made first, the rows near the
  view and the popups; one second after the tree was shown, the folder's others, one at a time, so that the next
  opening had them all.
- **HEIF photos** (`ThumbnailGenerationService`, `HeifThumbnailService`): where the page decodes HEVC, it made the
  thumbnail of each photo shown, kept for the session; where it does not (some Windows computers, Linux), the main
  process made the thumbnail of every HEIF photo of the folder from its opening, in (physical cores − 1) utility
  processes, 0.6 to 2 s each, and the Open Folder button could not be pressed until all were done.

## What it cost

The production build of `main` (1b28d896), headless, offline, on a new profile, a folder opened with Open Folder, the
picker stubbed in the main process. The photos were APFS clones of `test/test-resources/actual-photos/Kobe/IMG_4676.JPG`
(4.5 MB, 12 megapixels, an EXIF thumbnail of 160 x 120), each with its own date and position written in place, 200 to a
folder, as the study of #543 made them: 20,000 and 100,000 photos. An Apple M5 with 32 GB and an SSD, **busy with other
work throughout (load average 7 to 29)**. The main process's whole-file reads, the thumbnails written, its synchronous
file operations and each process's CPU time were counted from inside the app.

The background, at 400 pixels, sampled for 3 minutes after a folder of 20,000 photos opened:

| | |
| --- | --- |
| Thumbnails made | 29.4 a second |
| Read | 4.6 MB a photo, its whole file: 134 MB a second |
| Written | 54 KB a thumbnail, and its log: 60 KB a photo on the disk |
| CPU | the page 1.19 cores, the main process 0.13, the GPU process 0.03, until all were made |
| The page's long tasks | none but the opening's |

At that rate:

| Photos | Until all are made | Read | Cache at 400 px | Cache at 2,000 px |
| ---: | ---: | ---: | ---: | ---: |
| 2,000 | 1.1 min | 9 GB | 0.12 GB | about 2 GB |
| 20,000 | 11 min | 92 GB | 1.2 GB | about 21 GB |
| 100,000 | 57 min | 460 GB | 6 GB | about 105 GB |
| 271,070 | 2.6 h | 1.25 TB | 16 GB | about 280 GB |

- At 2,000 pixels, the largest size that the settings offer, a thumbnail is about 1 MB: the size of the same photo
  scaled by `sips` at quality 92, times 0.8, the ratio of the app's encoder to it at 400.
- A computer that decodes a JPEG in twice the time takes about twice as long.
- On a hard disk over USB 3, not measured: reading 4.6 MB at 100 to 130 MB/s takes 35 to 46 ms, with a seek of 8 to
  15 ms, so 17 to 22 photos a second at most, 3.5 to 4.5 hours for 271,070, with the disk busy all along and the reads
  of the photos shown waiting behind it.

Opening a folder again, from the click to the loading dialog's closing. The look-ups of the cache came after the
photos' data were read, in brackets, and held up the dialog:

| | Time | Of which after the photos' data |
| --- | ---: | ---: |
| 20,000 photos, 170 of them made | 1.27 s | 20,503 synchronous file operations |
| 100,000 photos, every thumbnail in the cache, opened in a new launch | 22.7 s, 35.1 s | 12.1 s, 23.9 s |
| The same, opened again (the photos' data from the photo data cache) | 15.8 s | 12.5 s |

A photo in the cache cost four synchronous file operations in the main process (the log's existence, the log, the
photo's stat, the thumbnail's existence): 400,000 for 100,000 photos, 11.2 to 22.2 s of the main process's time, 112 to
222 µs a photo, which doubled with the load. For 271,070 photos, the study of #543 measured 24 s for the look-ups alone
on a quieter computer.

## A prototype

To see what the photos shown would lose, a build that neither looked up the folder's photos when it opened nor made
any in the background, but looked up and made only the photos that a place asked for (one look-up a photo), was
measured against `main`. The tree's last day folder, which the background reached last, was expanded, and the rows in
view timed until each showed its made thumbnail:

| | The EXIF thumbnail | The made thumbnail |
| --- | ---: | ---: |
| Not made yet: `main`, with the background at work | 33 ms | 89 to 122 ms |
| Not made yet: the prototype | 29 ms | 92 to 142 ms |
| A jump to the folder's 100th row: `main` | 13 ms | 63 to 113 ms |
| A jump to the folder's 100th row: the prototype | 17 ms | 65 to 99 ms |
| In the cache: `main`, looked up when the folder opened | – | 16 to 26 ms |
| In the cache: the prototype, looked up when shown | – | 29 to 56 ms |

The photos shown were made as soon without the background: it made only photos that no place had shown yet. The
prototype opened the 100,000 photos with their thumbnails in the cache in 13.1 s in a new launch and 2.7 s again, against
22.7 to 35.1 s and 15.8 s.

## The options

1. **The thumbnails of the photos that a place shows only** (recommended), at any size of folder, looked up in the cache
   as they are shown. Nothing is read or written for the photos that nobody looks at, and the opening no longer depends
   on the number of photos. A photo looked at for the first time shows its EXIF thumbnail for about 0.1 s before its
   own, where the background would have made it already; one without an EXIF thumbnail shows the image that says that
   it is being made, from 0.5 s.
2. The whole folder up to a number of photos (10,000, say), as before, and above it the photos shown only. Two ways to
   explain, a limit without a good reason (a thumbnail is 54 KB at 400 pixels and about 1 MB at 2,000), a text for it
   in every language, and the look-ups of the whole folder at each opening below the limit.
3. The whole folder, with a limit on the cache's size. The reads stay; at the limit, the background deletes as it makes.
4. A question when a large folder opens. A dialog at the opening, which most users could not answer better than option 1.

## What the owner chose

Option 1, for the JPEG, PNG, CR3 and TIFF photos and for the HEIF photos that the main process makes; the texts of the
Settings dialog unchanged. "Prefer thumbnail quality" says "Thumbnails are always generated from the photo files.",
which stays true.

## What was built

- **`JpegPngThumbnailService`**: `prepare()` takes the folder's photos whose thumbnails the app makes, and asks nothing
  of the cache. A place that shows a photo asks for it (`watch()`); the photos asked for in one turn that have not been
  looked up are looked up together, in one request, and those not in the cache are made, the nearest first, a later
  turn's first, two at a time, as before. Each photo has a phase: not looked up, being looked up, waiting, being made,
  settled. The background (`startFolder()`) is gone.
- **`ThumbnailGenerationService`**: no generation of the folder's HEIF photos at its opening or at new settings
  (`setFolder()`, `applyThumbnailSettings()`). Where the page cannot decode HEVC, each HEIF photo shown is made by the
  main process as before for a photo that the page could not make (`generate()`). The request sends only the photos to
  make, no longer every HEIF path of the folder, which the main process logged at each request, and the main process
  makes the last request's photos first (`putFirst()`), so that the rows in view after a scroll do not wait behind
  those that it passed.
- **The status bar of the generation** no longer says how many photos of the folder need thumbnails, as it made only
  those of the whole folder: `thumbnailGeneration.generationRequired` is removed from every language.
- **`test/performance/lib/scenarios.mjs`**: the open-folder scenario waits for the HEIC thumbnails only once a
  generation started, as none starts for the photos of its collapsed folders now.

## Measured after the change

The production build of the change (on `main` at cb10504e), measured as above, the load average 5 to 15:

| | `main` | The change |
| --- | ---: | ---: |
| Thumbnails made in the 68 s after the click that opened a folder of 20,000 photos | 1,874 | 22, those of the rows near the view |
| Synchronous file operations of the cache while 20,000 photos open | 20,000 | 0 |
| The rows in view after a day folder is expanded, not made yet: EXIF thumbnail, made thumbnail | 33 ms, 89 to 122 ms | 51 ms, 101 to 134 ms |
| The same, after a jump to its 100th row | 13 ms, 63 to 113 ms | 16 ms, 80 to 130 ms |
| The same rows once the folder is opened again, from the cache | 16 to 26 ms | 30 to 55 ms, without their EXIF thumbnails in between |
| 100,000 photos with every thumbnail in the cache, opened in a new launch | 22.7 s, 35.1 s | 8.6 s |
| The same, opened again | 15.8 s | 2.3 s |

The rows' times follow the load of the computer as much as the change; the photos are made as soon as before. A row
of a folder opened again waits for its look-up, a request of the main process for the rows of its turn, before it
shows its thumbnail from the cache: 10 to 30 ms more, which no EXIF thumbnail showed in.

`test/performance/tree-rows.mjs`, 2,000 photos, 3 trials each, medians, `main` at cb10504e against the change:

| | open | rows again | checkbox | Undo | scroll, mean / longest frame | heap | nodes | listeners | page's process | heap after rows again |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `main` | 577 ms | 182 ms | 21 ms | 22 ms | 16.7 / 19 ms | 46.7 MB | 57,051 | 8,505 | 341 MB | 47.3 MB |
| the change | 587 ms | 194 ms | 23 ms | 31 ms | 16.7 / 19 ms | 46.5 MB | 57,048 | 8,505 | 360 MB | 47.0 MB |

The rows and their viewers cost what they did: the same nodes, listeners and heap. Undo took 9 ms more in each trial,
which is probably the thumbnails of the hundred rows that the trial scrolls past, made right after the scroll on both
lanes; `main` had made them in the background before the scroll, which comes about 10 s after the folder opened.

## Checked

- `npm run test:unit:all`, `lint:ng` and `lint:main`.
- The e2e cases of thumbnails, popups, the cache and the status bar of the generation (34 cases), against the production
  build on macOS, headless; the case of the status bar that offers the fast thumbnails 4 times more. That case needed
  the generation to go on while the Settings dialog is used: the tree now scrolls down meanwhile, as the main process
  makes the thumbnails of the rows that come near the view only.

## Not checked

- Windows and Linux, and a hard disk.
- A computer where the page cannot decode HEVC, but through the e2e cases that turn it off.

## The status bar of the generation, removed (2026-12-01)

Once the change was merged, the owner saw that the status bar of the generation of HEIF thumbnails, under the map,
had little left to do, as the thumbnails of the photos shown only are made, and asked for it to be removed, with the
list of the files whose thumbnails could not be made kept in the log. It showed where the page cannot decode HEVC, and
on any computer for a HEIF file that the page could not decode, as one cut short:

| What it did | Now |
| --- | --- |
| How many of the thumbnails were made, from a poll of the cache every 5 s | Each place shows its photo's small thumbnail while its own is made, or the image that says that one is being made (`GeneratedThumbnailService` asks the main process every second for the photos that it waits for) |
| Offered "Prefer app performance" while thumbnails of high quality were made | The Thumbnails tab of the Settings dialog only |
| Listed in a dialog the files whose thumbnails could not be made, with buttons that opened them and their folders | Each such photo shows the image that says that it has no thumbnail, and the main process logs the files of each generation together, at its end (`logFilesWithoutThumbnail` in `src-main/thumbnail-generation/thumbnail-generation.ts`), besides each file's line with its reason, as before; "Thumbnail Generation Failed" still records the reasons, without paths |
| Open Folder could not be clicked, nor a folder dropped, while thumbnails were made ("Cannot open a folder when generating thumbnails.") | Both can, as the thumbnails of the photos shown are made in seconds; opening another folder drops the thumbnails that wait to be made, as before |
| "Thumbnail Generation Started", "Finished" and the counts of the folder's HEIF files, in analytics | Not sent: the page no longer follows a generation to its end |

The texts of the status bar and the dialog (`thumbnailGeneration`) and the Open Folder button's
(`sidebar.cannotOpenWhileGeneratingThumbnails`) are removed from every language, and `ng-table-virtual-scroll`, which
only the dialog's table used, from the dependencies. The Settings dialog can still be opened on a tab of its choosing
(`SettingsDialogService.open()`), which only the status bar did.

## The HEIF photos looked up in the cache as they are shown (2026-12-07)

The JPEG, PNG, CR3 and TIFF photos had been looked up in the cache as places showed them since #927, but every HEIF
photo of a folder was still looked up when it was opened, before the tree was shown. The owner asked how much that
cost, then for it to be changed.

Measured as above, on 100,000 APFS clones of `test/e2e/fixtures/demo.heic` (12 megapixels), 200 to a folder, at High
quality, on the Apple M5 (load average 4 to 9). The cache was empty, as it is where the page decodes HEVC, or held every
photo's thumbnail, as it does on a computer where the page cannot decode HEVC, whose cache the versions before #927
filled with every HEIF photo of the folders opened.

| 100,000 HEIF photos | `main` (845d7163) | The change |
| --- | ---: | ---: |
| Every thumbnail in the cache, opened in a new launch | 24.7 s (10.7 s of look-ups) | 11.3 s |
| The same, opened again | 13.3 s (10.1 s of look-ups) | 2.4 s |
| The rows in view after a day folder is expanded, from the cache; after a jump to its 100th row | 82 ms; 29 ms | 58 ms; 31 ms |
| No thumbnail in the cache, opened in a new launch | 12.1 s (0.13 s of look-ups) | 14.1 s |
| The same, opened again | 3.1 s (0.12 s of look-ups) | 2.6 s |

- A photo whose thumbnail is not in the cache costs one synchronous file operation, 1.2 µs: 0.1 s for 100,000, within
  the noise of the openings. A photo whose thumbnail is there costs four, about 0.1 ms: 10 s for 100,000 at each
  opening, which the change takes away.
- A row that shows a HEIF photo asks the cache about it first, with the rows of its turn in one request, and takes the
  thumbnail that the answer names (`GeneratedThumbnailService.take()`): its thumbnail from the cache came as soon as
  before. A first version had `GeneratedThumbnailService` ask about it again, a second request, which a unit test of
  the viewer, whose main process answers in 200 ms, found.
- The openings without a thumbnail in the cache follow the load of the computer, which was 5 to 9.

`ThumbnailGenerationService.cachedThumbnailOf()` answers a photo's look-up, the photos asked about in one turn together,
and `HeifThumbnailService.watch()` shows the thumbnail of the cache, or makes it, once it is answered. At Fast, a thumbnail
that the main process was asked to make since the folder was opened is not taken, as before: Fast shows the small
thumbnail that the photo holds, rather than one of high quality made in this session.
