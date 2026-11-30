# A cache of the photos' metadata: status

Investigated on 2026-11-30, for issue #543.

## What was asked

Issue #543, opened in October 2023 on v1.9.0 (Windows 11): a folder of 271,070 files on a USB drive took about 6 hours
to read each time it was opened, then the application seemed to hang, so the map never showed. It asked for a cache
of the photos' metadata, so that the folder opens faster the next time. The question was how much such a cache is
needed with the application as it is now, and what to do.

## How it was measured

- The production build of `main` (fff0d305), launched headless and offline on a new profile, as
  `test/performance/` does, and a folder opened with Open Folder, the picker stubbed in the main process. The times are
  the application's own marks (`open-folder:*`); CPU profiles of the page were mapped back to the sources through
  `dist/*.map`; the main process's file operations were counted by wrapping `fs.promises.open`.
- A synthetic library: APFS clones of `test/test-resources/actual-photos/Kobe/IMG_4676.JPG` (4.5 MB, with 12.5 KB of
  EXIF data and a thumbnail of 160 × 120, 10 KB), each with its own `DateTimeOriginal` and GPS position written in
  place, 200 to a folder, nested so that one folder holds 20,000 photos, its parent 50,000, and so on to 271,070.
- An Apple M5 with 32 GB and an SSD, with other work on the computer. The files were in the OS's cache or close to
  it. The paths were about 190 characters long, more than most users' are.

## What a photo costs

- **Listing**, in the worker thread: directory-tree stats each entry twice (`statSync` and `lstatSync`) and reads each
  folder: 545,036 stats and 1,448 `readdir`s for 271,070 photos, 8 to 14 s. The tree is 94 MB as JSON.
- **EXIF**, in the main process: two opens, two `fstat`s and two reads of the first 64 KB of each photo, one for
  exifr's parse and one for its thumbnail, 10 photos at a time, with the 4 threads of libuv. For a disk this is one
  read of the first 64 KB of each photo, as the second comes from the OS's cache.

## Results

From `open-folder:start`:

| Photos | Listing | EXIF | EXIF read to open complete | Of which the Live Photos count | Markers shown | Peak RSS, main / page | Page's JS heap |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 20,000 | 0.9 s | 10.8 s | 8.7 s | 8.0 s | 21 s | 0.7 / 0.7 GB | 119 MB |
| 50,000 | 2.5 s | 29.4 s | 41.0 s | about 40 s | 75 s | 0.8 / 0.7 GB | 261 MB |
| 100,000 | 4.4 s | 50.6 s | 124 s | 122 s | 181 s | 1.2 / 1.1 GB | 501 MB |
| 271,070 | 13.8 s | 150 s | 1,045 s | 1,040 s | 1,217 s | 2.6 / 2.3 GB | 1,324 MB |

RSS leaves out what macOS compressed: with 271,070 photos, the physical footprint reached 3.2 GB in the main process
and 2.9 GB in the page.

## The hang

The hang of #543 was still there. Just before a folder's opening completes, `DirTreeObjectRecorder` counts its Live
Photos for analytics, and looked for each photo's movie with `Array.includes` among all the paths: a time in
proportion to the square of the photos. Meanwhile the page answered nothing, and the loading dialog said that it was
generating the map. It took 2 minutes for 100,000 photos and 17 minutes for 271,070 here; with paths of about 45
characters, counted alone, 1.1 s for 13,294 photos (the folder of the owner's comment on #543), 48 s for 100,000 and
418 s for 271,070. It has been so since 2019; v1.9.0 also made three viewers of every photo at that point
(`PhotoInfoViewerContent.generateCache`), which has gone since.

The count now looks the paths up in a Set: 0.5 s for 271,070 photos. With it, 271,070 photos open here in about
3 minutes: 14 s of listing, 150 s of EXIF, and 14 s after it, of which the map's markers and their clusters take
4.8 s.

A new analytics event, `Opened Folder: Files to Read`, gives the number of photos to read, those of the formats that
the application reads, before they are read: the other counts were sent once they were read, so a folder whose
opening was given up left no number of photos.

## Where the rest of the time goes

- **EXIF on an SSD** is bound by the CPU: 0.5 ms a photo here. With 100,000 photos, 28.7 s of the 50.6 s went to
  making a `Blob` and an object URL of every photo's EXIF thumbnail in the page. Chromium keeps those blobs in the
  browser process, the main process: most of its 3.2 GB with 271,070 photos, about 11 KB a photo.
- **The map**: about 1 s for 100,000 photos and 4.8 s for 271,070. Each marker's label is made at once, about 8 DOM
  nodes a photo: 2.17 million with 271,070.
- **The thumbnail cache, on a reopening at High quality**, once every thumbnail is made: each photo's check is four
  synchronous file operations in the main process, about 90 µs here, 24 s for 271,070.
- **Thumbnails made in the background at High quality**, the default: every JPEG photo with a thumbnail of 160 × 120
  in its EXIF data is read whole. For 271,070 photos of 4.5 MB that is 1.2 TB of reads and 16 GB of thumbnails in
  `~/.PlmCache`.

## On a hard disk

Not measured on one. A photo costs one read of its first 64 KB, so on a hard disk, about one seek. Inside the
application, with each photo's first read delayed by 8 ms and served one at a time, as by a disk with one actuator,
20,000 photos took 193.5 s to read: 9.7 ms each, the 8 ms and the timer's overshoot. The application keeps such a disk
busy, and the time is the number of photos times a seek.

- On a disk of 5,400 to 7,200 rpm with the photos written in the order of their folders, a short seek and the wait for
  the platter: 5 to 8 ms a photo. Scattered: 12 to 18 ms.
- For 271,070 photos: about 20 to 80 minutes, every time the folder is opened. The 17 GB read take 3 minutes over
  USB 3.
- Reading less than 64 KB would not help: the time is the seek's. Only a cache can leave the photos unread.

## A cache

A prototype of an index with a file for each folder of photos, of the name, size and modification time of each and
the EXIF fields that the application uses, read and matched the 271,070 photos of the listing in 0.3 s. It takes
36 MB as rows of values (132 bytes a photo), or 11 MB compressed with gzip; the thumbnails of the same photos take
about 450 times that much at High quality.

The design that was proposed:

- **An index in the application's own cache**, one file for each folder of photos, in a folder apart from the
  thumbnail cache, so that each can be measured and deleted on its own.
- **A photo is found in the index by its name, size, modification time and ctime**, which the listing's stat has
  already: no file is read to check it. The OS sets the ctime on every write, and ordinary tools cannot set it back, so
  it catches a tool that rewrites a photo and restores its modification time (exiftool `-P`), as Git's index does.
  FAT32 and exFAT have no such time, and a photo rewritten there in place, at the same size, with its time restored, is
  not seen until the cache is deleted.
- **No hash of the content**: SHA-256 takes 0.05 ms for the first 64 KB and 2.9 ms for a whole photo of 4.6 MB here,
  but only once the file is read, which is what the cache is for. The first 64 KB cost a seek a photo, as reading the
  EXIF does; the whole photos, 1.2 TB for 271,070.
- **The EXIF thumbnails read when they are shown**, not when the folder opens: otherwise every photo is still read
  when the folder opens, cache or not. This also takes most of the main process's memory away.
- **The Cache tab of the Settings dialog** shows the cache's size and deletes it, without a restart, as the map's
  cache is deleted; Delete All Caches deletes it too. Deleting it is also the way to correct what it holds.
- Not proposed: a hidden file in each folder of photos, as #543 suggested, which writes into the user's folders, and
  an event for another program with a command to load its data.

The owner chose to build it, and to keep it if measurements showed that it pays off: first the EXIF thumbnails read
when shown, then the index with its section of the Cache tab, each measured on an SSD and on the simulated disk.

## What was built

Three pull requests:

1. **#891**: the Live Photos count in a Set, and `Opened Folder: Files to Read`.
2. **#892**: the EXIF thumbnails read when they are shown. The main process gives the page a thumbnail's size as shown,
   or that it is cut short (`ExifThumbnailRead` in `src-shared/exif/exif-read-result.ts`), and the page shows the
   thumbnail from `plm-file:`, at an address with the photo's orientation and modification time (`exifThumbnailUrl`),
   which the main process answers by reading the thumbnail again.
3. **#893**: the photo data cache (`src-main/exif/photo-data-cache.ts`), as proposed: a gzipped JSON file for each folder of
   photos, named by a hash of the folder's path, in `Photo Data Cache` of the app's user data; a photo found by its
   name, size, modification time and ctime, from a stat taken before it is read; not kept, a photo changed in the last
   3 s, one that could not be read, one whose thumbnail could not be extracted, and one whose EXIF thumbnail comes with
   its bytes. The page asks for the photos of a folder in requests of up to 200, two at once, instead of a request for
   each photo, and marks the last request of each folder: the main process reads the folder's file at the first and
   writes it once after the last, leaving out the photos not asked for. The Cache tab shows its size and deletes it,
   and Delete All Caches deletes it too. `Opened Folder: Files from Cache` tells how many photos came from it.

## Measurements of what was built

The production builds, headless, at Fast quality, so that no thumbnail was made in the background, on the same Apple
M5, with other work on the computer (a load average of 10 to 18). Each folder was opened twice in one launch: the
second time is the next time.

The EXIF thumbnails read when shown (#892), against `main` with #891, three times each, interleaved:

| 100,000 photos, median of 3 | Before | After |
| --- | ---: | ---: |
| Reading the EXIF data | 45.5 s | 22.7 s |
| The whole opening | 48.8 s | 26.1 s |
| Physical footprint of the main process afterwards | 2,078 MB | 175 MB |
| The page's JS heap | 497 MB | 529 MB |

The photo data cache, against #892 alone. On the simulated disk, each photo's first read waited its turn for 8 ms, and
the disk was cold again for the second opening, as for a large folder on a USB disk:

| Opening | Without the cache | With the cache |
| --- | ---: | ---: |
| 20,000 photos on the simulated disk, first | 190.6 s | 180.8 s |
| 20,000 photos on the simulated disk, again | 191.3 s | 1.2 s |
| 100,000 photos on the SSD, first (two runs) | 29.6 s, 27.8 s | 26.4 s, 25.5 s |
| 100,000 photos on the SSD, again (two runs) | 27.0 s, 29.5 s | 5.3 s, 4.2 s |
| 271,070 photos on the SSD, first | | 74.7 s |
| 271,070 photos on the SSD, again | | 23.6 s |

- The second opening read no photo: every one came from the cache.
- 20,000 photos in one folder, which the main process reads and writes once for its 100 requests: 4.4 s, and again
  2.9 s. Written again for each request, as the first version of the cache did, it would have taken a time in
  proportion to the square of the photos, as a review found.
- Of the 23.6 s for 271,070 photos, the listing took 13.7 s and the cache 8.5 s: on a hard disk, the listing's stats
  are what is left, minutes by estimate.
- The cache of the 271,070 photos took 8.0 MB in 1,356 files, 29 bytes a photo. The synthetic photos differ in their
  dates and positions only, and compress better than most: 40 to 50 bytes a photo by the prototype, 11 to 14 MB.

## Analytics to look at

The category is `Opened Folder Info`, but for the last row's. Mixpanel names an event by its action; the numbers are
in the label.

| Action | Label | Sent | Tells |
| --- | --- | --- | --- |
| `Opened Folder: Files to Read` | `Files to Read: <n>` | before the photos are read | how many photos, of the formats that the application reads, every folder that started to be read had |
| `Opened Folder: Files with EXIF` | `Files with EXIF: <n>` | once the photos are read | how many of them had EXIF data, in the folders that were read |
| `Opened Folder: Files from Cache` | `Files from Cache: <n>` | once the photos are read | how many of them came from the photo data cache, unread |
| `Opened Folder: Performance` | `Performance (Success): HH:mm:ss.SSS` | when the opening completes | how long it took |
| `Opened Folder` | none | when an opening starts | with no `Performance` after it, an opening given up |
| `Window Unresponsive: Main Window`, `Window Responsive Again: Main Window` | `After: <n> s` for the second | when the page stops answering, and answers again | how long it hung (since v1.13.0) |
