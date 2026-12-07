# Narrow the selection down to photos with faces: status

Proposed, chosen and implemented on 2026-11-21.

## What was asked

The owner asked for a way to narrow the selection down to the photos in which faces are found, with no further
description, and for a proposal to choose from before any implementation. Faces are personal data, so whatever looks
for them has to stay on the computer.

## How the selection worked

- Only photos with a location can be selected. Every change of the selection goes through
  `SelectedPhotoService.setSelectedPhotos()` and `PhotoSelectionHistoryService`, which the Selection menu's Undo and
  Redo step through. Select Only This, Photo Taken Before and After, and Select Photos within Zoom select through
  `DirectoryTreeViewSelectionService.select()`.
- The chart's zoom does not change the selection: it pins the selected photos within it on the map.
- exifr 7.1.3 reads 9 tags of each photo in the main process, without XMP or maker notes, and the EXIF thumbnail,
  160 by 120 pixels in the iPhone JPEGs of the repository. HEIF photos have no EXIF thumbnail; the app makes one of
  400 pixels, cached in `~/.PlmCache`.

## Where faces can come from, measured

On an Apple M5, with Electron 45.3.2 (Chromium 156, Node.js 24.22). The photos: 70 freely licensed photos of
Wikimedia Commons (CC0, CC BY, CC BY-SA) and the 4 of `test/test-resources/actual-photos/`, sorted by eye into 32
with faces (12 large, 8 medium, 12 small, as on a stage or in a march), 39 without (among them 12 dogs and cats, an
eye's close-up, tattoos and a person seen from behind) and 3 with only tiny or hidden faces, left out of the counts.
They are listed in `evidence/labeled-photos.json`. No photo of the owner's was used.

### Metadata

- exifr reads the face regions of the Metadata Working Group (`mwg-rs:Regions` with `Type` Face, as Lightroom,
  digiKam, Picasa and ExifTool write them, as elements or as attributes) and Microsoft's People tags
  (`MP:RegionInfo`) from a JPEG file's XMP: 0.01 to 0.04 ms more per photo. It does not read a HEIF file's XMP, which
  is an item of its own (`mime`, `application/rdf+xml`); it reads its Exif item only.
- Cameras record the faces that their focus found in their maker notes (FacesDetected of Canon, Nikon, Sony,
  Fujifilm, Olympus, Panasonic, Pentax and others, by ExifTool's tables). exifr does not parse maker notes: each
  maker would need a parser of its own. Not used.
- ExifTool's documentation says that iPhones write face regions with Apple's extensions. This could not be checked
  on freely licensed files: Wikimedia Commons limited the downloads of original files (HTTP 429, a wait of 122 s),
  and its metadata API leaves XMP regions out. No evidence was found that Android phones write any.
- Few photos carry regions, so metadata alone would take most photos for photos without faces. It is used as a face
  found without looking.

### Detectors in the app

Photos with faces found, of 32, and photos without faces in which one was found, of 39, by the size of the image
looked at: 160 pixels is the EXIF thumbnail, 400 the HEIF thumbnail, 800 a photo decoded for the search.

| Detector | 160 px | 400 px | 800 px | One image |
| --- | --- | --- | --- | --- |
| Chromium's FaceDetector, macOS's Vision | 19, 0 | 25, 0 | 30, 0 | 3 to 5 ms |
| Chromium's FaceDetector, fast mode (Core Image) | 4, 0 | 13, 2 | 13, 2 | 3 to 7 ms |
| YuNet, score 0.8 and above | 26, 3 | 31, 2 | 31, 2 | 20 to 23 ms |
| MediaPipe's BlazeFace, short range, 0.5 and above | 15, 6 | 14, 5 | 15, 5 | 3 to 28 ms |

- YuNet's 2 were a dog's face and a chest tattoo of a statue's face. The face that both YuNet and Vision missed was
  behind a mask and sunglasses, under a rainbow umbrella. At 0.9, OpenCV's threshold in its samples, YuNet found 18
  of the 32: the faces of people farther away scored from 0.8 to 0.9.
- MediaPipe's BlazeFace is made for faces close to the camera and missed most faces of groups.
- Chromium's FaceDetector is not in Electron 45 by default: `webPreferences.enableBlinkFeatures: 'FaceDetector'`
  gives it, which item 10 of Electron's security checklist says not to do. Chromium runs macOS's Vision with it,
  Windows' `Windows.Media.FaceAnalysis.FaceDetector`, which could not be measured here, and nothing on Linux, whose
  provider is a stub ("Platform not supported for Face Detection Service").
- A native module of each OS's detector would be the same detectors, built for each OS and architecture. Not used.

### Speed and memory

- Decoding the repository's photos of 8 to 12 megapixels took 20 to 40 ms each, as long to any size: Chromium
  decodes a JPEG whole, then scales it.
- Reading, decoding at 800 pixels and looking at a photo took 42 ms with Vision (7 minutes for 10,000 photos), 18 ms
  with 4 photos at a time (3 minutes); with YuNet, 60 ms (10 minutes) and 39 ms (6.4 minutes).
- With 4 photos at a time, the page's process grew to 286 MB with Vision and 487 MB with YuNet, from 81 MB. Looking
  at photos did not grow the main process; Vision ran in it, which Electron does without a process of its own, with
  its event loop late by 6 ms at most.
- Blobs from `fetch()` stayed in the main process until the page collected its garbage: 2.2 GB after decoding 900
  photos. Decoded through img elements, the main process stayed at 161 MB.
- YuNet on the page's thread made one task of a second of 50 photos; in a worker, none.

## What was chosen

Of the options proposed (metadata only; Chromium's FaceDetector; YuNet on ONNX Runtime Web; a menu item, a filter of
the map, or marks in the tree), the owner chose the recommended one: the Selection menu's **Narrow Down to Photos with
Faces**, with YuNet, and the face regions of JPEG files' metadata, the results kept in memory only. YuNet finds faces
in the same photos on every OS, Linux too, and the tests check that on the three OSes of CI.

## What was built

- **The item** (`src-main/menu/selection-menu.ts`): after Photo Taken Before and After, enabled while a photo is
  selected. A click is tracked as the other items' are, and nothing else: nothing about the faces or how many photos
  have them is sent anywhere, the analytics included.
- **The search** (`src/app/face-search/face-search.service.ts`): it looks at the selected photos that it has not
  seen in the opened folder, then selects those with faces through `DirectoryTreeViewSelectionService.select()`, one
  step of the history. When none has a face, the selection stays and a dialog says so; a photo that cannot be looked
  at is deselected and counted. What it found is kept in memory until another folder opens, so a second time is at
  once. Cancel leaves the selection as it was.
- **The images** (`face-search-image.ts`): a JPEG or PNG file itself, decoded through an img element to 640 pixels at
  most; a HEIF file's thumbnail that the app makes, which the search waits for; a TIFF file's EXIF thumbnail.
- **The detector** (`face-detector.service.ts`, `face-detection.worker.ts`, `yunet.ts`): YuNet in a worker of the
  page, with ONNX Runtime Web 1.31.1 (`onnxruntime-web`, MIT) and its WebAssembly, which `angular.json` copies to
  `assets/face-search/`, next to the model (`src/assets/face-search/README.md`, MIT). A face is a score of 0.8 or
  more.
- **The metadata** (`src-main/face-search/face-regions.ts`): the face regions of JPEG files' XMP, read by exifr in the
  main process when the item is chosen, 100 photos a request, for the folders that the user opened.
- **What the page may do**: its Content Security Policy now lets it compile WebAssembly (`'wasm-unsafe-eval'`), start
  the workers of its build (`worker-src 'self'`) and fetch its own files (`connect-src 'self'`). `plm-file:` allows CORS
  for the page's origin, `plm-app://app`, or ng serve's in live reload, so that the page may read the pixels of the
  photos that it shows.
- **The dialog** (`face-search-dialog/`): the progress, on the progress bar of the dialog of a folder that opens, and
  Cancel; then what came of the search. Its texts are in the 42 languages.

## Checked

- Unit tests of the search, the dialog and YuNet's scores; Electron-Mocha tests of the metadata's regions, the
  policy and `plm-file:`'s CORS.
- The e2e case "Narrow Down to Photos with Faces keeps selected the photos in which faces are found, as a step that
  Undo takes back", with two photos of NASA (`test/e2e/fixtures/faces/`), a JPEG with a face region in its XMP, and a
  HEIF photo.
- `test/layout/app-in-every-language.mjs` goes through the dialog while it looks and when it found none.

## Left for later

- Keeping the results on disk, only whether each photo has a face, deletable from the Settings dialog as the
  thumbnail cache is (on the Thumbnails tab, where the Cache tab went in November 2026), so that a folder opened again
  is not looked at again; and the item in the tree's menu of a folder.
- Looking at the photos of a folder once it opens, for those who turn it on in the settings.
- The face regions of HEIF files, which exifr does not read.
- OpenCV Zoo has published `face_detection_yunet_2026may.onnx`, the same model with an input of any size, which was
  not measured.

## The dialog keeps its height (2026-11-21)

The owner saw the dialog grow and shrink while it searched a folder of HEIF photos: the line that says the search
waits for thumbnails went for a moment each time a thumbnail was made, before the search waited for the next one, and
the dialog, centered in the window, moved by a line up and down. The progress and the messages after it were of
different heights too.

- The dialog's states, the progress and its three messages, are laid out on top of one another in one cell of a grid,
  and the one that applies is shown (`face-search-dialog.component.scss`): the dialog is as tall as the tallest of them
  in its language, whatever it shows. A fixed height would cut the texts of a language with longer ones.
- The line about thumbnails keeps its room while it is not shown, and stays shown until no photo has waited for a
  second, so that it no longer flashes. The lines with a number keep the room of the largest number that they show,
  the number of the selected photos.
- Sampled every 30 ms while the search looked at 6 new HEIF photos and 2 JPEG files: one height in 99 samples, and the
  line about thumbnails shown once, without going.

## The progress bar of a folder that opens, and two lines fewer (2026-11-22)

The owner asked for the progress bar of the dialog of a folder that opens, with more room between the bar and the
dialog's edge, and for two of the dialog's lines to go.

- The bar shows the dots after its progress (`mode="buffer"`), and is laid out as in that dialog: 90% of the dialog's
  width, in its middle, with its top edge 34px below the dialog's, where it was 16px below it.
- The line that said that the search waited for the thumbnails of HEIF files is gone, with what kept it from flashing:
  the status bar of the thumbnails says how their generation goes, and the number of the photos looked at goes on
  as each thumbnail is made.
- The line that said that the faces are looked for on this computer only, and that nothing about them is sent, is
  gone. The search itself is the same: nothing about the faces leaves the computer.

## TIFF photos in the thumbnails that the app makes (2026-12-01)

The search looked at a TIFF photo in its EXIF thumbnail only, as Chromium decodes no TIFF. Most TIFF files hold none,
as those that Photos, Lightroom and the cameras of drones write, so they were deselected as photos that could not be
looked at. Since the app makes the thumbnails of TIFF photos (`docs/tasks/20261201_tiff-thumbnails/STATUS.md`), the
search looks at a TIFF photo in that thumbnail, as at a HEIF photo in the one that the app makes of it
(`face-search-image.ts`).

- A JPEG or PNG photo is looked at in its whole file, decoded through an img element, turned as its EXIF data say, and
  scaled down to 640 pixels on its longer side, the detector's input. A TIFF photo is looked at in the thumbnail that
  `JpegPngThumbnailService` makes of a JPEG that the main process reads of the file or makes of its image, turned as
  the file's orientation says: of the size that the settings choose at High quality, 400 pixels by default, and of
  400 at Fast. In the test of 71 photos above, YuNet found faces in the same photos in images of 400 pixels as in
  images of 800. A photo whose thumbnail is in the cache, as one that a place showed, is looked at in it, without its
  file being decoded again.
- The search asks for a TIFF photo's thumbnail when one of its two lanes comes to the photo, as a place that shows the
  photo asks for it, and waits for it: two are made for the search at a time, not those of every selected TIFF photo
  at once. They are kept in the cache, from which the folder tree shows them.
- Where the app makes no thumbnail, as at Fast of a TIFF file that holds one, which a place shows as it is, or where
  none could be made, the search looks at the thumbnail in the EXIF data, as before: Photoshop's, of 160 pixels.
- The search asks again for a thumbnail each time it looks whether it is made. The services forget the thumbnails when
  the settings of their quality or size are saved, and the places that show a photo ask for its thumbnail again, but
  nothing asked again for a photo that no place shows: a HEIF photo waited until Cancel then.
- It looks every 25 ms, where it looked every 250 ms. A TIFF photo's thumbnail in the cache is there once the app has
  looked it up, a few milliseconds after the search asks for it, but each photo waited a whole interval. On an Apple
  M5 that ran other work too, the search of 60 TIFF photos of 640x511 took 7.4 to 8.4 s at 250 ms, whether their
  thumbnails were in the cache or were made. At 25 ms, it took 1.5 to 2.2 s with them in the cache and 2.4 to 3.2 s
  with them to make, against 1.3 to 2.2 s for 60 JPEG photos of the same image in the same runs. A look reads the
  thumbnail's state and asks for it again, which costs next to nothing.
- YuNet finds the faces of the astronauts of the end-to-end case on their side and upside down too: 0.77 to 0.86,
  against 0.93 to 0.94 upright, in images of 160 to 640 pixels, measured in Node.js with the app's model and ONNX
  Runtime Web. So that case does not tell whether a TIFF photo is turned; the case of the thumbnails of TIFF photos
  does ("a TIFF photo shows a thumbnail that the app makes of its image").

## CR3 photos in the JPEG that their cameras wrote (2026-12-01)

The search took every Canon CR3 photo for one that it could not look at: the app reads no EXIF thumbnail of a CR3 file
(`readCr3Exif()` gives none), and Chromium decodes no CR3 file. So CR3 photos were deselected and counted among the
photos that could not be looked at. Now the search looks at a CR3 photo in a JPEG that its camera wrote in the file
(`face-search-image.ts`).

- **What it looks at**: the JPEG of 1620x1080 (PRVW), which a place shows at High quality where the app makes no
  thumbnail, or THMB, 160x120, where PRVW cannot be used. The main process reads it with the photo's orientation
  (`readCr3Preview()` in `src-main/cr3/cr3-preview.ts`) when one of the search's two lanes comes to the photo, at
  either quality. The page decodes it, turned as the orientation says, down to 640 pixels on its longer side, the
  detector's input, as it decodes a JPEG photo's file. Of a photo taken with HDR PQ, PRVW is HEVC, of which the main
  process makes a JPEG of SDR: 0.72 s a photo on a busy Apple M5 (`docs/tasks/20261130_cr3-thumbnails/STATUS.md`).
- **Not the thumbnail that the app makes, as of a TIFF photo**:
  - At High quality, the thumbnail is of the size that the settings choose, 400 pixels by default, which the detector
    enlarges, and PRVW gives the 640 that a JPEG photo gives. At 1,700 to 2,000 pixels, the thumbnail is made of the
    JPEG as large as the photo, of 0.73 to 8.1 MB, more than the search needs.
  - At Fast, the app makes none: a place shows THMB, 160x120, with black bars above and below a photo of 3:2. In the
    test of 71 photos above, YuNet found faces in 26 of the 32 with faces in images of 160 pixels, against 31 in
    images of 400.
  - PRVW is in the file: the search waits for no thumbnail, does not look every 25 ms whether one is made, and makes
    none in the queue that the places that show photos use. And it looks at the same image whatever the settings.
- **From its bytes, not through an object URL**: an object URL holds a Blob, whose data stay in the main process until
  the page collects the Blob, as with the 2.2 GB above. The page decodes the bytes with `ImageDecoder`, which takes
  them, as it decodes a photo's bytes for its thumbnail: `decodeImageBitmap()` and `makeThumbnailJpeg()` share their
  decoding in `src/app/jpeg-png-thumbnail/jpeg-png-image-decoding.ts`.
- **Measured** with a production build, on an Apple M5 that ran other work too, 5 runs each: 60 JPEG photos of
  640x511 took 1.22 to 1.39 s; 60 CR3 files with the same image as their camera's JPEG, 1.26 to 1.32 s; 60 copies of
  `test/e2e/fixtures/IMG_0028-without-sensor-data.CR3`, whose PRVW is 155 KB, 1.27 to 1.32 s. The detector, about
  20 ms an image, takes most of it.
- **Tested**: the unit tests of the search; in Electron-Mocha's renderer, the decoding of the PRVW of
  `IMG_0028-without-sensor-data.CR3` to 640x427, and of a JPEG turned by orientation 6; and the end-to-end case, which
  has a CR3 file of the crew's, made from the photo of NASA, in which faces are found, and that CR3 photo of a lake as
  a photo without one: its best score is 0.48, measured in Node.js with the app's model.
- **The tests' CR3 files** are made by `test/test-util/cr3-fixture.mjs`, which was `cr3-fixture.ts`: in JavaScript, as
  the other makers of the tests' files are, so that the end-to-end tests import it as the Electron-Mocha tests do. It
  makes its JPEGs with jpeg-js, as Electron's `nativeImage`, which it used, is not in Node.js, which runs the
  end-to-end tests.
