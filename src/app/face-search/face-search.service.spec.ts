import { TestBed } from '@angular/core/testing';
import { MatDialog } from '@angular/material/dialog';
import { Subject } from 'rxjs';
import { Logger } from '../../../src-shared/log/logger';
import { madeThumbnailUrl, photoFileUrl } from '../../../src-shared/main-window-schemes';
import { DirectoryTreeViewDataService } from '../directory-tree-view/directory-tree-view-data.service';
import { DirectoryTreeViewSelectionService } from '../directory-tree-view/directory-tree-view-selection.service';
import { HeifThumbnailService } from '../heif-thumbnail/heif-thumbnail.service';
import { JpegPngThumbnailService } from '../jpeg-png-thumbnail/jpeg-png-thumbnail.service';
import { Photo } from '../shared/model/photo.model';
import { Thumbnail } from '../shared/model/thumbnail.model';
import { Dimensions } from '../shared/model/dimensions.model';
import { SelectedPhotoService } from '../shared/service/selected-photo.service';
import { FaceDetectorError, FaceDetectorService } from './face-detector.service';
import { FaceSearchImageDecoder } from './face-search-image';
import { FaceSearchService } from './face-search.service';
import type { Mock } from 'vitest';

/** An image that the fake decoder gives: the address that it was decoded from. */
interface FakeImage { readonly url: string }

describe('FaceSearchService', () => {
  const dataReplaced = new Subject<unknown>();
  let service: FaceSearchService;
  let select: ReturnType<typeof vi.spyOn>;
  let updateMenu: ReturnType<typeof vi.spyOn>;
  let haveRegions: ReturnType<typeof vi.spyOn>;
  let open: Mock<() => unknown>;
  let close: Mock<() => void>;
  let score: Mock<(image: FakeImage) => Promise<number>>;
  /** The face score of each image, by the address that it is decoded from. An image without one cannot be looked at. */
  let scores: Map<string, number>;
  /** The addresses that cannot be decoded. */
  let undecodable: Set<string>;
  /** The addresses whose decoding waits until the promise of each resolves. */
  let decodingHeld: Map<string, Promise<void>>;
  /** The photos whose metadata marks a face. */
  let regions: Set<string>;
  /** The thumbnail of each HEIF or TIFF photo in the cache, by the photo's path, once the app has made it. */
  let thumbnails: Map<string, string>;
  /** The HEIF or TIFF photos of which no thumbnail could be made, as of a file cut short. */
  let failedThumbnails: Set<string>;
  /** The TIFF photos whose thumbnails the app does not make, as one that holds a thumbnail at Fast. */
  let notMade: Set<string>;
  /** Asks the app for the thumbnail of a HEIF photo, and of a TIFF photo, as a place that shows it does. */
  let watchHeif: Mock<(path: string) => void>;
  let watchTiff: Mock<(path: string) => boolean>;
  /** The photos whose thumbnails `watch` was asked for, each once, in the order that they were first asked for. */
  const askedFor = (watch: Mock) => [...new Set(watch.mock.calls.map(([path]) => path))];
  /** Reads and decodes the JPEG that the camera wrote in a CR3 photo, which gives the image of `cr3Jpeg`. */
  let decodeCr3Jpeg: Mock<(path: string) => Promise<FakeImage | null>>;
  /** What the fake decoder gives as the address of the JPEG of a CR3 photo's camera, which has none. */
  const cr3Jpeg = (path: string) => `cr3-jpeg:${path}`;
  /** The CR3 photos that hold no JPEG that the page decodes. */
  let withoutCr3Jpeg: Set<string>;

  /** A photo with a location, of the file's extension, with an EXIF thumbnail when `exifThumbnail` is given. */
  function photo(path: string, exifThumbnail?: string): Photo {
    const extension = path.slice(path.lastIndexOf('.')).toLowerCase();
    return Object.assign(new Photo(), {
      name: path.slice(path.lastIndexOf('/') + 1), path, filenameExtension: extension,
      exif: { gpsInfo: {}, thumbnail: exifThumbnail ? new Thumbnail(exifThumbnail, new Dimensions(160, 120)) : undefined },
    });
  }

  const selectPhotos = (photos: Photo[]) => TestBed.inject(SelectedPhotoService).setSelectedPhotos(photos);
  const state = () => service.dialogState();

  beforeEach(() => {
    scores = new Map();
    undecodable = new Set();
    decodingHeld = new Map();
    regions = new Set();
    thumbnails = new Map();
    failedThumbnails = new Set();
    notMade = new Set();
    watchHeif = vi.fn();
    watchTiff = vi.fn((path: string) => !notMade.has(path));
    withoutCr3Jpeg = new Set();
    decodeCr3Jpeg = vi.fn(async (path: string) => {
      const url = cr3Jpeg(path);
      await decodingHeld.get(url);
      if (undecodable.has(url))
        throw new Error('The image cannot be decoded.');
      return withoutCr3Jpeg.has(path) ? null : { url, close: () => {} };
    });
    close = vi.fn();
    // A dialog that says it has closed once it is closed, as MatDialog's does.
    open = vi.fn(() => {
      const closed = new Subject<void>();
      return { close: () => { close(); closed.next(); closed.complete(); }, afterClosed: () => closed.asObservable() };
    });
    score = vi.fn(async (image: FakeImage) => {
      const value = scores.get(image.url);
      if (value === undefined)
        throw new FaceDetectorError('No such image.', 'image');
      return value;
    });
    TestBed.configureTestingModule({
      providers: [
        { provide: MatDialog, useValue: { open } },
        { provide: DirectoryTreeViewDataService, useValue: { dataReplaced } },
        { provide: FaceDetectorService, useValue: { score } },
        {
          provide: FaceSearchImageDecoder,
          useValue: {
            decode: async (url: string) => {
              await decodingHeld.get(url);
              if (undecodable.has(url))
                throw new Error('The image cannot be decoded.');
              return { url, close: () => {} };
            },
            decodeCr3Jpeg,
          },
        },
        {
          provide: HeifThumbnailService,
          useValue: {
            watch: watchHeif,
            stateOf: (path: string) => failedThumbnails.has(path) ? { kind: 'failed' }
              : thumbnails.has(path) ? { kind: 'generated', filePath: thumbnails.get(path), longerSide: 400 }
              : { kind: 'pending', provisionalUrl: null },
          },
        },
        {
          // Of a photo whose thumbnail it does not make, the state stays pending, which the search does not read.
          provide: JpegPngThumbnailService,
          useValue: {
            watch: watchTiff,
            stateOf: (path: string) => failedThumbnails.has(path) ? { kind: 'photoItself' }
              : thumbnails.has(path) ? { kind: 'cached', filePath: thumbnails.get(path), longerSide: 400 }
              : { kind: 'pending' },
          },
        },
      ],
    });
    select = vi.spyOn(TestBed.inject(DirectoryTreeViewSelectionService), 'select');
    updateMenu = vi.spyOn(window.plm.menus, 'updateNarrowDownToPhotosWithFaces');
    haveRegions = vi.spyOn(window.plm.faceRegions, 'have').mockImplementation(async paths => paths.map(path => regions.has(path)));
    service = TestBed.inject(FaceSearchService);
  });

  afterEach(() => vi.restoreAllMocks());

  it('keeps selected the photos in which a face is found, as one step that Undo takes back, and closes its dialog', async () => {
    const [a, b, c] = [photo('/trip/a.jpg'), photo('/trip/b.jpg'), photo('/trip/c.png')];
    scores.set(photoFileUrl(a.path), 0.93).set(photoFileUrl(b.path), 0.38).set(photoFileUrl(c.path), 0.8);
    selectPhotos([a, b, c]);

    await service.narrowDownSelectedPhotos();

    expect(select).toHaveBeenCalledTimes(1);
    expect(select).toHaveBeenCalledWith([a.path, c.path]);
    expect(open).toHaveBeenCalledTimes(1);
    expect(close).toHaveBeenCalledTimes(1);
    expect(state()).toEqual({ kind: 'searching', done: 3, total: 3 });
  });

  it('gives its dialog the number of the selected photos, whose room its lines keep', async () => {
    const [a, b] = [photo('/trip/a.jpg'), photo('/trip/b.jpg')];
    scores.set(photoFileUrl(a.path), 0.9).set(photoFileUrl(b.path), 0.1);
    selectPhotos([a, b]);

    await service.narrowDownSelectedPhotos();

    const [[, config]] = open.mock.calls as unknown as [[unknown, { data: { photoCount: () => number } }]];
    expect(config.data.photoCount()).toBe(2);
  });

  it('takes a photo whose metadata marks a face as having one, without looking at it, for JPEG files only', async () => {
    const [tagged, other, heif] = [photo('/trip/tagged.JPG'), photo('/trip/other.jpg'), photo('/trip/c.heic')];
    regions.add(tagged.path).add(heif.path);
    scores.set(photoFileUrl(other.path), 0.1);
    thumbnails.set(heif.path, '/cache/c.heic.plm.jpg');
    scores.set(madeThumbnailUrl('/cache/c.heic.plm.jpg', 400), 0.2);
    selectPhotos([tagged, other, heif]);

    await service.narrowDownSelectedPhotos();

    expect(haveRegions).toHaveBeenCalledWith([tagged.path, other.path]);
    expect(score.mock.calls.map(([image]) => image.url)).toEqual([photoFileUrl(other.path), madeThumbnailUrl('/cache/c.heic.plm.jpg', 400)]);
    expect(select).toHaveBeenCalledWith([tagged.path]);
  });

  it('asks about the metadata of 100 photos at a time', async () => {
    const photos = Array.from({ length: 250 }, (_, index) => photo(`/trip/${index}.jpg`));
    photos.forEach(each => regions.add(each.path));
    selectPhotos(photos);

    await service.narrowDownSelectedPhotos();

    expect(haveRegions.mock.calls.map(([paths]) => paths.length)).toEqual([100, 100, 50]);
    expect(score).not.toHaveBeenCalled();
    expect(select).toHaveBeenCalledWith(photos.map(each => each.path));
  });

  it('keeps what it found while the folder is open, and looks again once another folder is opened', async () => {
    const [a, b] = [photo('/trip/a.jpg'), photo('/trip/b.jpg')];
    scores.set(photoFileUrl(a.path), 0.9).set(photoFileUrl(b.path), 0.1);
    selectPhotos([a, b]);
    await service.narrowDownSelectedPhotos();
    expect(score).toHaveBeenCalledTimes(2);

    // Undo selects both again; the search knows them, so it narrows down at once, without a dialog.
    selectPhotos([a, b]);
    await service.narrowDownSelectedPhotos();
    expect(score).toHaveBeenCalledTimes(2);
    expect(open).toHaveBeenCalledTimes(1);
    expect(select).toHaveBeenLastCalledWith([a.path]);

    dataReplaced.next([]);
    await service.narrowDownSelectedPhotos();
    expect(score).toHaveBeenCalledTimes(4);
  });

  it('leaves the selection as it is when no selected photo has a face, and says so', async () => {
    const [a, b] = [photo('/trip/a.jpg'), photo('/trip/b.jpg')];
    scores.set(photoFileUrl(a.path), 0.1).set(photoFileUrl(b.path), 0.79);
    selectPhotos([a, b]);

    await service.narrowDownSelectedPhotos();

    expect(select).not.toHaveBeenCalled();
    expect(state()).toEqual({ kind: 'noFacesFound' });
    expect(close).not.toHaveBeenCalled();
  });

  it('deselects a photo that it could not look at, says how many, and looks at it again the next time', async () => {
    const [a, broken, unreadable] = [photo('/trip/a.jpg'), photo('/trip/broken.jpg'), photo('/trip/unreadable.jpg')];
    scores.set(photoFileUrl(a.path), 0.9).set(photoFileUrl(broken.path), 0.9);
    undecodable.add(photoFileUrl(broken.path));
    selectPhotos([a, broken, unreadable]);

    await service.narrowDownSelectedPhotos();

    expect(select).toHaveBeenCalledWith([a.path]);
    expect(state()).toEqual({ kind: 'notLookedAt', count: 2 });

    // What kept a photo from being looked at may pass: the file was being written, say.
    undecodable.clear();
    await service.narrowDownSelectedPhotos();
    expect(score.mock.calls.map(([image]) => image.url)).toEqual([
      photoFileUrl(a.path), photoFileUrl(unreadable.path), photoFileUrl(broken.path), photoFileUrl(unreadable.path)]);
    expect(select).toHaveBeenLastCalledWith([a.path, broken.path]);
    expect(state()).toEqual({ kind: 'notLookedAt', count: 1 });
  });

  it('waits for the thumbnail that the app makes of a TIFF photo without an EXIF thumbnail, and looks at it once it is made', async () => {
    const [jpeg, tiff] = [photo('/trip/a.jpg'), photo('/trip/b.TIF')];
    scores.set(photoFileUrl(jpeg.path), 0.1).set(madeThumbnailUrl('/cache/b.TIF.plm.jpg', 400), 0.9);
    selectPhotos([tiff, jpeg]);

    const searching = service.narrowDownSelectedPhotos();
    await vi.waitFor(() => expect(state()).toEqual({ kind: 'searching', done: 1, total: 2 }));
    expect(score).toHaveBeenCalledTimes(1);
    thumbnails.set(tiff.path, '/cache/b.TIF.plm.jpg');
    await searching;

    expect(score.mock.calls.map(([image]) => image.url)).toEqual([photoFileUrl(jpeg.path), madeThumbnailUrl('/cache/b.TIF.plm.jpg', 400)]);
    expect(watchTiff).toHaveBeenCalledWith(tiff.path);
    expect(select).toHaveBeenCalledWith([tiff.path]);
  });

  it('looks at the EXIF thumbnail of a TIFF photo of which the app makes no thumbnail, or could make none, and cannot look at one without', async () => {
    // At Fast, the app makes no thumbnail of a TIFF photo that holds one, as Photoshop writes one: a place shows it.
    const [photoshop, failed, without] = [photo('/trip/a.tif', 'blob:plm-app://app/a'), photo('/trip/b.tif', 'blob:plm-app://app/b'),
      photo('/trip/c.tiff')];
    notMade.add(photoshop.path);
    failedThumbnails.add(failed.path).add(without.path);
    scores.set('blob:plm-app://app/a', 0.95).set('blob:plm-app://app/b', 0.9);
    selectPhotos([photoshop, failed, without]);

    await service.narrowDownSelectedPhotos();

    expect(score.mock.calls.map(([image]) => image.url).sort()).toEqual(['blob:plm-app://app/a', 'blob:plm-app://app/b']);
    expect(select).toHaveBeenCalledWith([photoshop.path, failed.path]);
    expect(state()).toEqual({ kind: 'notLookedAt', count: 1 });
  });

  it('asks for the thumbnails of the TIFF photos as it comes to them, two at a time, not for those of every selected photo at once', async () => {
    const tiffs = ['a', 'b', 'c', 'd', 'e'].map(name => photo(`/trip/${name}.tif`));
    tiffs.forEach(each => scores.set(madeThumbnailUrl(`/cache${each.path}.plm.jpg`, 400), 0.1));
    selectPhotos(tiffs);

    const searching = service.narrowDownSelectedPhotos();
    await vi.waitFor(() => expect(askedFor(watchTiff)).toEqual([tiffs[0].path, tiffs[1].path]));
    // Whatever time the first two take to be made.
    await new Promise(resolve => setTimeout(resolve, 300));
    expect(askedFor(watchTiff)).toEqual([tiffs[0].path, tiffs[1].path]);
    thumbnails.set(tiffs[1].path, `/cache${tiffs[1].path}.plm.jpg`);
    await vi.waitFor(() => expect(askedFor(watchTiff)).toEqual([tiffs[0].path, tiffs[1].path, tiffs[2].path]));
    tiffs.forEach(each => thumbnails.set(each.path, `/cache${each.path}.plm.jpg`));
    await searching;

    expect(askedFor(watchTiff)).toEqual(tiffs.map(each => each.path));
    expect(score).toHaveBeenCalledTimes(5);
  });

  it('asks again for a thumbnail that it waits for, as the app forgets the thumbnails when their settings are saved', async () => {
    // The places that show a photo ask for its thumbnail again then; nothing else asks for a photo that none shows.
    const [heif, tiff] = [photo('/trip/a.HEIC'), photo('/trip/b.tif')];
    scores.set(madeThumbnailUrl('/cache/a.HEIC.plm.jpg', 400), 0.9).set(madeThumbnailUrl('/cache/b.tif.plm.jpg', 400), 0.9);
    selectPhotos([heif, tiff]);

    const searching = service.narrowDownSelectedPhotos();
    await vi.waitFor(() => {
      expect(watchHeif.mock.calls.filter(([path]) => path === heif.path).length).toBeGreaterThan(1);
      expect(watchTiff.mock.calls.filter(([path]) => path === tiff.path).length).toBeGreaterThan(1);
    });
    thumbnails.set(heif.path, '/cache/a.HEIC.plm.jpg').set(tiff.path, '/cache/b.tif.plm.jpg');
    await searching;

    expect(select).toHaveBeenCalledWith([heif.path, tiff.path]);
  });

  it('stops waiting for a thumbnail at Cancel, and no longer asks for it', async () => {
    const tiff = photo('/trip/b.tif');
    selectPhotos([tiff]);

    const searching = service.narrowDownSelectedPhotos();
    await vi.waitFor(() => expect(watchTiff).toHaveBeenCalled());
    service.cancel();
    await searching;
    const asked = watchTiff.mock.calls.length;
    await new Promise(resolve => setTimeout(resolve, 300));

    expect(watchTiff).toHaveBeenCalledTimes(asked);
    expect(score).not.toHaveBeenCalled();
    expect(select).not.toHaveBeenCalled();
    expect(close).toHaveBeenCalledTimes(1);
  });

  it('looks at a CR3 photo in the JPEG that its camera wrote in it, in its turn, without asking for a thumbnail of it', async () => {
    const [cr3, jpeg, other] = [photo('/trip/a.CR3'), photo('/trip/b.jpg'), photo('/trip/c.cr3')];
    scores.set(cr3Jpeg(cr3.path), 0.9).set(photoFileUrl(jpeg.path), 0.1).set(cr3Jpeg(other.path), 0.2);
    selectPhotos([cr3, jpeg, other]);

    await service.narrowDownSelectedPhotos();

    // In the order of the selection, as the JPEG is there to be read: not after the photos that wait for thumbnails.
    expect(score.mock.calls.map(([image]) => image.url)).toEqual([cr3Jpeg(cr3.path), photoFileUrl(jpeg.path), cr3Jpeg(other.path)]);
    expect(decodeCr3Jpeg.mock.calls).toEqual([[cr3.path], [other.path]]);
    // The same JPEG at either quality, whatever thumbnail the app makes of the photo.
    expect(watchTiff).not.toHaveBeenCalled();
    expect(watchHeif).not.toHaveBeenCalled();
    expect(select).toHaveBeenCalledWith([cr3.path]);
    expect(close).toHaveBeenCalledTimes(1);
  });

  it('cannot look at a CR3 photo without a JPEG of its camera that the page decodes, and looks at it again the next time', async () => {
    const [jpeg, withoutJpeg, broken] = [photo('/trip/a.jpg'), photo('/trip/b.CR3'), photo('/trip/c.CR3')];
    scores.set(photoFileUrl(jpeg.path), 0.9).set(cr3Jpeg(withoutJpeg.path), 0.9).set(cr3Jpeg(broken.path), 0.1);
    withoutCr3Jpeg.add(withoutJpeg.path);
    undecodable.add(cr3Jpeg(broken.path));
    selectPhotos([jpeg, withoutJpeg, broken]);

    await service.narrowDownSelectedPhotos();

    expect(score.mock.calls.map(([image]) => image.url)).toEqual([photoFileUrl(jpeg.path)]);
    expect(select).toHaveBeenCalledWith([jpeg.path]);
    expect(state()).toEqual({ kind: 'notLookedAt', count: 2 });

    // The file was being copied, say.
    withoutCr3Jpeg.clear();
    undecodable.clear();
    await service.narrowDownSelectedPhotos();
    expect(decodeCr3Jpeg).toHaveBeenCalledTimes(4);
    expect(select).toHaveBeenLastCalledWith([jpeg.path, withoutJpeg.path]);
    expect(close).toHaveBeenCalledTimes(1);
  });

  it('reads the JPEGs of the CR3 photos as it comes to them, two at a time, not those of every selected photo at once', async () => {
    const cr3s = ['a', 'b', 'c', 'd', 'e'].map(name => photo(`/trip/${name}.CR3`));
    const releases = new Map<string, () => void>();
    cr3s.forEach(each => {
      scores.set(cr3Jpeg(each.path), 0.1);
      decodingHeld.set(cr3Jpeg(each.path), new Promise<void>(resolve => releases.set(each.path, resolve)));
    });
    selectPhotos(cr3s);

    const searching = service.narrowDownSelectedPhotos();
    await vi.waitFor(() => expect(decodeCr3Jpeg).toHaveBeenCalledTimes(2));
    // However long the first two take to be read.
    await new Promise(resolve => setTimeout(resolve, 100));
    expect(decodeCr3Jpeg.mock.calls).toEqual([[cr3s[0].path], [cr3s[1].path]]);
    releases.get(cr3s[1].path)();
    await vi.waitFor(() => expect(decodeCr3Jpeg).toHaveBeenCalledTimes(3));
    expect(decodeCr3Jpeg).toHaveBeenLastCalledWith(cr3s[2].path);
    releases.forEach(release => release());
    await searching;

    expect(decodeCr3Jpeg.mock.calls.map(([path]) => path)).toEqual(cr3s.map(each => each.path));
    expect(score).toHaveBeenCalledTimes(5);
  });

  it('waits for the thumbnail that the app makes of a HEIF photo, and looks at it once it is made', async () => {
    const [jpeg, heif] = [photo('/trip/a.jpg'), photo('/trip/b.HEIC')];
    scores.set(photoFileUrl(jpeg.path), 0.1).set(madeThumbnailUrl('/cache/b.HEIC.plm.jpg', 400), 0.9);
    selectPhotos([heif, jpeg]);

    const searching = service.narrowDownSelectedPhotos();
    await vi.waitFor(() => expect(state()).toEqual({ kind: 'searching', done: 1, total: 2 }));
    expect(score).toHaveBeenCalledTimes(1);
    thumbnails.set(heif.path, '/cache/b.HEIC.plm.jpg');
    await searching;

    expect(score).toHaveBeenCalledTimes(2);
    expect(watchHeif).toHaveBeenCalledWith(heif.path);
    expect(select).toHaveBeenCalledWith([heif.path]);
  });

  it('cannot look at a HEIF photo of which no thumbnail could be made, without decoding anything for it', async () => {
    const [jpeg, heif] = [photo('/trip/a.jpg'), photo('/trip/cut-short.HEIC')];
    scores.set(photoFileUrl(jpeg.path), 0.9);
    failedThumbnails.add(heif.path);
    selectPhotos([heif, jpeg]);

    await service.narrowDownSelectedPhotos();

    expect(score.mock.calls.map(([image]) => image.url)).toEqual([photoFileUrl(jpeg.path)]);
    expect(select).toHaveBeenCalledWith([jpeg.path]);
    expect(state()).toEqual({ kind: 'notLookedAt', count: 1 });
  });

  it('leaves the selection as it is when canceled, and keeps what it found until then', async () => {
    const [a, b] = [photo('/trip/a.jpg'), photo('/trip/b.jpg')];
    scores.set(photoFileUrl(a.path), 0.9).set(photoFileUrl(b.path), 0.9);
    let release: () => void;
    const held = new Promise<void>(resolve => release = resolve);
    score.mockImplementationOnce(async () => { await held; return 0.9; });
    selectPhotos([a, b]);

    const searching = service.narrowDownSelectedPhotos();
    await vi.waitFor(() => expect(score).toHaveBeenCalledTimes(2));
    service.cancel();
    release();
    await searching;

    expect(select).not.toHaveBeenCalled();
    expect(close).toHaveBeenCalledTimes(1);
    // The photos looked at before the search ended are not looked at again.
    await service.narrowDownSelectedPhotos();
    expect(score).toHaveBeenCalledTimes(2);
    expect(select).toHaveBeenCalledWith([a.path, b.path]);
  });

  it('does not keep what it found in a photo of a folder that is no longer open', async () => {
    const a = photo('/trip/a.jpg');
    scores.set(photoFileUrl(a.path), 0.9);
    let release: () => void;
    const held = new Promise<void>(resolve => release = resolve);
    score.mockImplementationOnce(async () => { await held; return 0.9; });
    selectPhotos([a]);

    const searching = service.narrowDownSelectedPhotos();
    await vi.waitFor(() => expect(score).toHaveBeenCalledTimes(1));
    // A folder of the same path opens while the photo is looked at: its photo may be another one.
    dataReplaced.next([]);
    release();
    await searching;
    expect(select).not.toHaveBeenCalled();

    await service.narrowDownSelectedPhotos();
    expect(score).toHaveBeenCalledTimes(2);
    expect(select).toHaveBeenCalledWith([a.path]);
  });

  it('stops looking at the other photo when the detector fails, and keeps saying that faces could not be looked for', async () => {
    const [a, b] = [photo('/trip/a.jpg'), photo('/trip/b.jpg')];
    scores.set(photoFileUrl(b.path), 0.9);
    let release: () => void;
    decodingHeld.set(photoFileUrl(b.path), new Promise<void>(resolve => release = resolve));
    score.mockRejectedValueOnce(new FaceDetectorError('TypeError: Failed to fetch', 'model'));
    selectPhotos([a, b]);

    const searching = service.narrowDownSelectedPhotos();
    await vi.waitFor(() => expect(score).toHaveBeenCalledTimes(1));
    // The search ends once the photo that is still decoded has stopped too: its end changes nothing that the dialog says.
    release();
    await searching;
    expect(score).toHaveBeenCalledTimes(1);
    expect(state()).toEqual({ kind: 'failed' });
    expect(select).not.toHaveBeenCalled();

    // The next search looks at both photos, as nothing was kept of them.
    decodingHeld.clear();
    scores.set(photoFileUrl(a.path), 0.1);
    await service.narrowDownSelectedPhotos();
    expect(score).toHaveBeenCalledTimes(3);
    expect(select).toHaveBeenCalledWith([b.path]);
  });

  it('keeps nothing of a photo whose decoding failed after the search had failed, and looks at it the next time', async () => {
    const [a, b] = [photo('/trip/a.jpg'), photo('/trip/b.jpg')];
    scores.set(photoFileUrl(a.path), 0.1).set(photoFileUrl(b.path), 0.9);
    let failDecoding: () => void;
    decodingHeld.set(photoFileUrl(b.path), new Promise<void>((_, reject) => failDecoding = () => reject(new Error('Busy.'))));
    score.mockRejectedValueOnce(new FaceDetectorError('TypeError: Failed to fetch', 'model'));
    selectPhotos([a, b]);

    const searching = service.narrowDownSelectedPhotos();
    await vi.waitFor(() => expect(score).toHaveBeenCalledTimes(1));
    failDecoding();
    await searching;
    expect(state()).toEqual({ kind: 'failed' });

    decodingHeld.clear();
    await service.narrowDownSelectedPhotos();
    expect(score).toHaveBeenCalledTimes(3);
    expect(select).toHaveBeenCalledWith([b.path]);
    expect(state()).toEqual({ kind: 'searching', done: 2, total: 2 });
  });

  it('ignores the item while a search runs', async () => {
    const a = photo('/trip/a.jpg');
    scores.set(photoFileUrl(a.path), 0.9);
    selectPhotos([a]);

    await Promise.all([service.narrowDownSelectedPhotos(), service.narrowDownSelectedPhotos()]);

    expect(score).toHaveBeenCalledTimes(1);
    expect(select).toHaveBeenCalledTimes(1);
  });

  it('says that faces could not be looked for when the detector fails, and records the error without any photo', async () => {
    const error = vi.spyOn(Logger, 'error');
    const a = photo('/trip/a.jpg');
    score.mockRejectedValue(new FaceDetectorError('TypeError: Failed to fetch', 'model'));
    selectPhotos([a]);

    await service.narrowDownSelectedPhotos();

    expect(select).not.toHaveBeenCalled();
    expect(state()).toEqual({ kind: 'failed' });
    expect(error).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(error.mock.calls[0], (key, value) => value instanceof Error ? value.message : value)).not.toContain('/trip/');
  });

  it('enables the menu\'s item while a photo is selected', () => {
    TestBed.tick();
    expect(updateMenu).toHaveBeenLastCalledWith({ isEnabled: false });
    selectPhotos([photo('/trip/a.jpg')]);
    TestBed.tick();
    expect(updateMenu).toHaveBeenLastCalledWith({ isEnabled: true });
    selectPhotos([]);
    TestBed.tick();
    expect(updateMenu).toHaveBeenLastCalledWith({ isEnabled: false });
  });
});
