import { computed, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import type { PhotoFileForThumbnail, ThumbnailState } from '../../../src-shared/bridge/plm-bridge';
import { Logger } from '../../../src-shared/log/logger';
import { ThumbnailQuality } from '../../../src-shared/user-settings/thumbnail-quality';
import { UndecodableThumbnailService } from '../photo-info-viewer/undecodable-thumbnail.service';
import { Dimensions } from '../shared/model/dimensions.model';
import { Exif } from '../shared/model/exif.model';
import { Photo } from '../shared/model/photo.model';
import { Thumbnail } from '../shared/model/thumbnail.model';
import { ThumbnailSizeService } from '../shared/thumbnail-size/thumbnail-size.service';
import { JpegPngImageSource } from './jpeg-png-image-source';
import { hasUsableExifThumbnail, JpegPngThumbnailService, needsMadeThumbnail } from './jpeg-png-thumbnail.service';

/** A promise with its resolve, for a step that a test lets finish when it chooses. */
function held<T>() {
  let resolve: (value: T) => void;
  const promise = new Promise<T>(r => { resolve = r; });
  return { promise, resolve: (value: T) => resolve(value) };
}

/** A photo at a path, with the EXIF data given. */
function photoAt(path: string, exif?: Exif): Photo {
  const name = path.slice(path.lastIndexOf('/') + 1);
  return Object.assign(new Photo(), { name, path, filenameExtension: name.slice(name.lastIndexOf('.')).toLowerCase(), exif });
}

/**
 * EXIF data with a thumbnail of `width` x `height`, as a camera writes one of 160 x 120, at the object URL given: each
 * photo's thumbnail has one of its own (UndecodableThumbnailService).
 */
function exifWithThumbnail(width: number, height: number, objectUrl = 'blob:exif'): Exif {
  return { thumbnail: new Thumbnail(objectUrl, new Dimensions(width, height)) } as Exif;
}

/**
 * EXIF data whose thumbnail of `width` x `height` lies on its side against the photo, of 2448 x 3264 (portrait), as
 * Windows Photo Viewer left test/test-resources/actual-photos/Unga/IMG_2581.JPG when it turned its pixels
 * (isExifThumbnailOnItsSide).
 */
function exifWithThumbnailOnItsSide(width = 160, height = 120): Exif {
  return { ...exifWithThumbnail(width, height), imageDimensions: new Dimensions(2448, 3264) } as Exif;
}

const lastModified = '2026-11-23T01:02:03.000Z';
const cachePathOf = (photoPath: string) => `/cache${photoPath}.plm.jpg`;

describe('JpegPngThumbnailService', () => {
  let service: JpegPngThumbnailService;
  /** What the main process says of each photo's thumbnail in the cache, by the photo's path; none for the others. */
  let cacheStates: Map<string, Partial<ThumbnailState>>;
  /** What the main process waits for before it answers about the cache; nothing unless a test says otherwise. */
  let cacheAnswered: Promise<void>;
  /** The photos of each request to the cache, in the order of the requests. */
  let lookedUp: string[][];
  /** The order in which the photos are read to be made, and what the reading gives, by the photo's path. */
  let read: string[];
  let reading: Map<string, Promise<PhotoFileForThumbnail | null>>;
  /** The CR3 photos whose camera's JPEG is read to be made, with the size that it is read for, and what that gives. */
  let readCr3: [string, number][];
  let readingCr3: Map<string, Promise<PhotoFileForThumbnail | null>>;
  /** The TIFF photos whose JPEG is read or made to be made, with the size, and what that gives. */
  let readTiff: [string, number][];
  let readingTiff: Map<string, Promise<PhotoFileForThumbnail | null>>;
  /** What the decoder makes of each photo; a thumbnail unless a test says otherwise. */
  let decoding: Map<string, () => Promise<Blob>>;
  /** What is kept in the cache, as the main process was asked: the photo, its time and whether it has a thumbnail. */
  let saved: [string, string, boolean][];
  let saveFails: boolean;
  let canMake: boolean;
  /** The settings, and the sizes that the cache was asked about, that thumbnails were made at and kept at. */
  let quality: ReturnType<typeof signal<ThumbnailQuality>>;
  let size: ReturnType<typeof signal<number>>;
  let sizesAsked: number[];
  let sizesMade: number[];
  let sizesSaved: number[];

  beforeEach(() => {
    vi.useFakeTimers();
    cacheStates = new Map();
    cacheAnswered = Promise.resolve();
    lookedUp = [];
    read = [];
    reading = new Map();
    readCr3 = [];
    readingCr3 = new Map();
    readTiff = [];
    readingTiff = new Map();
    decoding = new Map();
    saved = [];
    saveFails = false;
    canMake = true;
    quality = signal<ThumbnailQuality>('high');
    size = signal(400);
    sizesAsked = [];
    sizesMade = [];
    sizesSaved = [];
    let urls = 0;
    vi.spyOn(URL, 'createObjectURL').mockImplementation(() => `blob:test/${++urls}`);
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    TestBed.configureTestingModule({
      providers: [{
        provide: JpegPngImageSource,
        useValue: {
          canMake: () => canMake,
          states: async (photoPaths: string[], longerSide: number) => {
            sizesAsked.push(longerSide);
            lookedUp.push(photoPaths);
            await cacheAnswered;
            return photoPaths.map((photoPath): ThumbnailState => ({
              attemptFinished: false, cacheAvailable: false, thumbnailFilePath: cachePathOf(photoPath), ...cacheStates.get(photoPath) }));
          },
          readPhoto: (photoPath: string) => {
            read.push(photoPath);
            return reading.get(photoPath) ?? Promise.resolve({ bytes: new Uint8Array([1, 2, 3]), lastModified });
          },
          readCr3Jpeg: (photoPath: string, longerSide: number) => {
            readCr3.push([photoPath, longerSide]);
            return readingCr3.get(photoPath) ?? Promise.resolve({ bytes: new Uint8Array([4, 5, 6]), lastModified });
          },
          readTiffJpeg: (photoPath: string, longerSide: number) => {
            readTiff.push([photoPath, longerSide]);
            return readingTiff.get(photoPath) ?? Promise.resolve({ bytes: new Uint8Array([7, 8, 9]), lastModified });
          },
          makeThumbnail: (_bytes: Uint8Array, photoPath: string, longerSide: number) => {
            sizesMade.push(longerSide);
            return decoding.get(photoPath)?.() ?? Promise.resolve(new Blob(['jpeg']));
          },
          save: async (photoPath: string, time: string, jpeg: Uint8Array | null, longerSide: number) => {
            saved.push([photoPath, time, jpeg !== null]);
            sizesSaved.push(longerSide);
            if (saveFails)
              throw new Error('The disk is full.');
            return cachePathOf(photoPath);
          },
        },
      }, {
        provide: ThumbnailSizeService,
        useValue: { quality, longerSide: computed(() => quality() === 'high' ? size() : 400) },
      }],
    });
    service = TestBed.inject(JpegPngThumbnailService);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  /** Lets what was started finish, the timers included. */
  const pass = (milliseconds = 0) => vi.advanceTimersByTimeAsync(milliseconds);

  it('makes the thumbnails of the JPEG, PNG and TIFF photos without one in their EXIF data, and at High quality of those whose EXIF thumbnail is smaller than the size', () => {
    const undecodable = TestBed.inject(UndecodableThumbnailService);
    for (const quality of ['high', 'fast'] as const) {
      expect(needsMadeThumbnail(photoAt('/photos/a.jpg'), quality, 400, undecodable)).toBe(true);
      expect(needsMadeThumbnail(photoAt('/photos/b.PNG'), quality, 400, undecodable)).toBe(true);
      expect(needsMadeThumbnail(photoAt('/photos/c.jpeg', {} as Exif), quality, 400, undecodable)).toBe(true);
      expect(needsMadeThumbnail(photoAt('/photos/e.heic'), quality, 400, undecodable)).toBe(false);
      expect(needsMadeThumbnail(photoAt('/photos/h.TIFF'), quality, 400, undecodable)).toBe(true);
    }
    // A camera's EXIF thumbnail is smaller than any size, which High quality does not show stretched, nor Photoshop's
    // in a TIFF file.
    for (const photo of [photoAt('/photos/d.jpg', exifWithThumbnail(160, 120)), photoAt('/photos/f.tif', exifWithThumbnail(160, 120))]) {
      expect(needsMadeThumbnail(photo, 'high', 400, undecodable)).toBe(true);
      expect(needsMadeThumbnail(photo, 'fast', 400, undecodable)).toBe(false);
    }
    // One as large as the size, on its longer side, is shown as it is, whichever side that is.
    expect(needsMadeThumbnail(photoAt('/photos/g.jpg', exifWithThumbnail(512, 384)), 'high', 500, undecodable)).toBe(false);
    expect(needsMadeThumbnail(photoAt('/photos/g.jpg', exifWithThumbnail(384, 512)), 'high', 500, undecodable)).toBe(false);
    expect(needsMadeThumbnail(photoAt('/photos/g.jpg', exifWithThumbnail(512, 384)), 'high', 600, undecodable)).toBe(true);
  });

  it('makes the thumbnail of a JPEG, PNG or TIFF photo whose EXIF thumbnail the page cannot decode at either quality, as of one without an EXIF thumbnail', () => {
    const undecodable = TestBed.inject(UndecodableThumbnailService);
    const camera = photoAt('/photos/d.jpg', exifWithThumbnail(160, 120));
    const large = photoAt('/photos/g.png', exifWithThumbnail(512, 384));
    const scan = photoAt('/photos/f.tif', exifWithThumbnail(160, 120));
    [camera, large, scan].forEach(photo => undecodable.add(photo.exif.thumbnail));

    for (const quality of ['high', 'fast'] as const) {
      expect(needsMadeThumbnail(camera, quality, 400, undecodable)).toBe(true);
      expect(needsMadeThumbnail(large, quality, 400, undecodable)).toBe(true);
      expect(needsMadeThumbnail(scan, quality, 400, undecodable)).toBe(true);
    }
  });

  it('makes the thumbnail of a JPEG, PNG or TIFF photo whose EXIF thumbnail lies on its side against the photo at either quality, as of one without an EXIF thumbnail', () => {
    const undecodable = TestBed.inject(UndecodableThumbnailService);
    const turned = photoAt('/photos/turned.jpg', exifWithThumbnailOnItsSide());
    const large = photoAt('/photos/turned.png', exifWithThumbnailOnItsSide(512, 384));
    const scan = photoAt('/photos/turned.tif', exifWithThumbnailOnItsSide());
    // A camera's portrait photo, whose orientation turns its thumbnail as it turns the photo.
    const portrait = photoAt('/photos/portrait.jpg', { ...exifWithThumbnail(120, 160), imageDimensions: new Dimensions(3024, 4032) } as Exif);

    for (const quality of ['high', 'fast'] as const) {
      expect(needsMadeThumbnail(turned, quality, 400, undecodable)).toBe(true);
      expect(needsMadeThumbnail(large, quality, 400, undecodable)).toBe(true);
      expect(needsMadeThumbnail(scan, quality, 400, undecodable)).toBe(true);
    }
    expect(needsMadeThumbnail(portrait, 'high', 400, undecodable)).toBe(true);
    expect(needsMadeThumbnail(portrait, 'fast', 400, undecodable)).toBe(false);
    expect([turned, large, scan, portrait].map(photo => hasUsableExifThumbnail(photo, undecodable))).toEqual([false, false, false, true]);
  });

  it('makes the thumbnail of a JPEG photo whose EXIF thumbnail lies on its side at Fast too, at 400 pixels, as a place shows it', async () => {
    quality.set('fast');
    const turned = photoAt('/photos/turned.jpg', exifWithThumbnailOnItsSide());
    const camera = photoAt('/photos/camera.jpg', exifWithThumbnail(160, 120));
    service.prepare([turned, camera]);
    expect(service.stateOf(turned.path)).toEqual({ kind: 'pending' });

    // Taken when the folder was opened, and made once a place asks for it.
    service.watch(turned.path);
    await pass();
    expect(lookedUp).toEqual([[turned.path]]);
    expect(read).toEqual([turned.path]);
    expect(sizesMade).toEqual([400]);
    expect(service.stateOf(turned.path)).toEqual({ kind: 'cached', filePath: '/cache/photos/turned.jpg.plm.jpg', longerSide: 400 });
  });

  it('makes the thumbnail of a CR3 photo at High quality only, from the JPEG of its camera that the main process reads for the size', async () => {
    const undecodable = TestBed.inject(UndecodableThumbnailService);
    const photo = photoAt('/photos/IMG_0028.CR3');
    for (const longerSide of [400, 2000])
      expect(needsMadeThumbnail(photo, 'high', longerSide, undecodable)).toBe(true);
    expect(needsMadeThumbnail(photo, 'fast', 400, undecodable)).toBe(false);

    size.set(2000);
    service.prepare([photo]);
    service.watch(photo.path);
    await pass();
    expect(readCr3).toEqual([[photo.path, 2000]]);
    expect(read).toEqual([]);
    expect(sizesMade).toEqual([2000]);
    expect(saved).toEqual([[photo.path, lastModified, true]]);
    expect(service.stateOf(photo.path)).toEqual({ kind: 'cached', filePath: '/cache/photos/IMG_0028.CR3.plm.jpg', longerSide: 2000 });

    // At Fast, the photo shows the camera's small JPEG as it is (Cr3PreviewService).
    service.reset();
    readCr3 = [];
    quality.set('fast');
    service.prepare([photo]);
    service.watch(photo.path);
    await pass();
    expect(readCr3).toEqual([]);
  });

  it('makes the thumbnail of a TIFF photo at either quality from the JPEG that the main process reads or makes for the size', async () => {
    const photo = photoAt('/photos/band.tif');
    size.set(2000);
    service.prepare([photo]);
    service.watch(photo.path);
    await pass();
    expect(readTiff).toEqual([[photo.path, 2000]]);
    expect(read).toEqual([]);
    expect(sizesMade).toEqual([2000]);
    expect(saved).toEqual([[photo.path, lastModified, true]]);
    expect(service.stateOf(photo.path)).toEqual({ kind: 'cached', filePath: '/cache/photos/band.tif.plm.jpg', longerSide: 2000 });

    // At Fast, at 400 pixels, as at High quality at 400, so that the cache's thumbnail serves both
    // (sourceForThumbnail in src-main/tiff/tiff-file.ts).
    service.reset();
    readTiff = [];
    quality.set('fast');
    service.prepare([photo]);
    service.watch(photo.path);
    await pass();
    expect(readTiff).toEqual([[photo.path, 400]]);
  });

  it('shows a TIFF photo whose thumbnail cannot be made as one that the page cannot make, and keeps nothing of it', async () => {
    const photo = photoAt('/photos/float.tif');
    readingTiff.set(photo.path, Promise.resolve(null));
    service.prepare([photo]);
    service.watch(photo.path);
    await pass();
    expect(service.stateOf(photo.path)).toEqual({ kind: 'photoItself' });
    expect(sizesMade).toEqual([]);
    expect(saved).toEqual([]);
  });

  it('says whether it makes the thumbnail of a photo asked for: not of one whose EXIF thumbnail a place shows, nor of another folder\'s', async () => {
    // At Fast, a place shows the thumbnail that a TIFF file holds as Photoshop writes one, and the app makes none.
    quality.set('fast');
    const [scan, photoshop] = [photoAt('/photos/scan.tif'), photoAt('/photos/photoshop.tif', exifWithThumbnail(160, 120))];
    service.prepare([scan, photoshop]);

    expect(service.watch(scan.path)).toBe(true);
    // While it is looked up, and once it is made.
    expect(service.watch(scan.path)).toBe(true);
    await pass();
    expect(service.stateOf(scan.path)).toEqual({ kind: 'cached', filePath: '/cache/photos/scan.tif.plm.jpg', longerSide: 400 });
    expect(service.watch(scan.path)).toBe(true);
    expect(service.watch(photoshop.path)).toBe(false);
    expect(service.watch('/elsewhere/scan.tif')).toBe(false);
    await pass();
    expect(readTiff).toEqual([[scan.path, 400]]);

    // Where the page cannot make thumbnails, it shows what it shows of one that could not be made.
    service.reset();
    canMake = false;
    service.prepare([scan]);
    expect(service.watch(scan.path)).toBe(true);
    expect(service.stateOf(scan.path)).toEqual({ kind: 'photoItself' });
  });

  it('shows a CR3 photo without a JPEG that the page decodes as it is, as one taken with HDR PQ, and keeps nothing of it', async () => {
    const photo = photoAt('/photos/HDR-PQ.CR3');
    readingCr3.set(photo.path, Promise.resolve(null));
    service.prepare([photo]);
    service.watch(photo.path);
    await pass();
    expect(service.stateOf(photo.path)).toEqual({ kind: 'photoItself' });
    expect(sizesMade).toEqual([]);
    expect(saved).toEqual([]);
  });

  it('makes the thumbnail of a JPEG photo whose EXIF thumbnail is smaller than the size, at High quality only', async () => {
    const photo = photoAt('/photos/camera.jpg', exifWithThumbnail(160, 120));
    service.prepare([photo]);
    service.watch(photo.path);
    await pass();
    expect(service.stateOf(photo.path)).toEqual({ kind: 'cached', filePath: '/cache/photos/camera.jpg.plm.jpg', longerSide: 400 });

    service.reset();
    read = [];
    quality.set('fast');
    service.prepare([photo]);
    service.watch(photo.path);
    await pass();
    expect(read).toEqual([]);
  });

  it('asks the cache about the thumbnails at the size that the settings choose, and makes and keeps them at it', async () => {
    size.set(800);
    service.prepare([photoAt('/photos/a.jpg')]);
    service.watch('/photos/a.jpg');
    await pass();

    expect(sizesAsked).toEqual([800]);
    expect(sizesMade).toEqual([800]);
    expect(sizesSaved).toEqual([800]);
  });

  it('makes the folder\'s thumbnails again at new settings, and the places that read a photo\'s state read its new one', async () => {
    const photo = photoAt('/photos/a.jpg');
    cacheStates.set(photo.path, { attemptFinished: true, cacheAvailable: true });
    service.prepare([photo]);
    const shown = computed(() => service.stateOf(photo.path).kind);
    service.watch(photo.path);
    await pass();
    expect(shown()).toBe('cached');

    // At the new size, the cache has none.
    size.set(600);
    cacheStates.clear();
    service.applySettings();
    expect(shown()).toBe('pending');
    expect(sizesAsked).toEqual([400]);

    // The places that show the photo ask for it again, as its state is a new one.
    service.watch(photo.path);
    await pass();
    expect(sizesAsked).toEqual([400, 600]);
    expect(read).toEqual([photo.path]);
    expect(sizesMade).toEqual([600]);
    expect(shown()).toBe('cached');
  });

  it('shows the thumbnail of the cache of a photo that has one, and makes none', async () => {
    cacheStates.set('/photos/a.jpg', { attemptFinished: true, cacheAvailable: true });
    service.prepare([photoAt('/photos/a.jpg')]);
    // Not looked up until a place shows it.
    expect(service.stateOf('/photos/a.jpg')).toEqual({ kind: 'pending' });
    expect(lookedUp).toEqual([]);

    service.watch('/photos/a.jpg');
    await pass();
    expect(service.stateOf('/photos/a.jpg')).toEqual({ kind: 'cached', filePath: '/cache/photos/a.jpg.plm.jpg', longerSide: 400 });
    expect(read).toEqual([]);
  });

  it('looks up the photos asked for in a turn in one request, each once however many places show it, and no other photo of the folder', async () => {
    const paths = ['/a.jpg', '/b.jpg', '/c.jpg', '/d.jpg'];
    cacheStates.set('/a.jpg', { attemptFinished: true, cacheAvailable: true });
    service.prepare(paths.map(path => photoAt(path)));

    // A row and a popup of the same photo.
    ['/a.jpg', '/b.jpg', '/a.jpg'].forEach(path => service.watch(path));
    await pass();
    expect(lookedUp).toEqual([['/a.jpg', '/b.jpg']]);
    expect(read).toEqual(['/b.jpg']);

    // Asked for again, once shown from the cache or made.
    ['/a.jpg', '/b.jpg', '/c.jpg'].forEach(path => service.watch(path));
    await pass();
    expect(lookedUp).toEqual([['/a.jpg', '/b.jpg'], ['/c.jpg']]);
    expect(read).toEqual(['/b.jpg', '/c.jpg']);
  });

  it('makes a photo asked for while it is looked up once, as the look-up answers', async () => {
    const answered = held<void>();
    cacheAnswered = answered.promise;
    service.prepare([photoAt('/a.jpg')]);
    service.watch('/a.jpg');
    await pass();
    service.watch('/a.jpg');
    await pass();
    expect(read).toEqual([]);

    answered.resolve();
    await pass();
    expect(lookedUp).toEqual([['/a.jpg']]);
    expect(read).toEqual(['/a.jpg']);
  });

  it('shows the photos that the cache could not be asked about as themselves', async () => {
    service.prepare([photoAt('/a.jpg'), photoAt('/b.jpg')]);
    cacheAnswered = Promise.reject(new Error('The main process did not answer.'));
    cacheAnswered.catch(() => {});
    const error = vi.spyOn(Logger, 'error').mockImplementation(() => {});
    service.watch('/a.jpg');
    service.watch('/b.jpg');
    await pass();
    expect(['/a.jpg', '/b.jpg'].map(path => service.stateOf(path))).toEqual([{ kind: 'photoItself' }, { kind: 'photoItself' }]);
    expect(read).toEqual([]);
    expect(error).toHaveBeenCalledOnce();
  });

  it('makes a photo\'s thumbnail as a place asks for it, keeps it in the cache with the time of the photo that was read, and shows it from there', async () => {
    service.prepare([photoAt('/photos/a.jpg')]);
    expect(service.stateOf('/photos/a.jpg')).toEqual({ kind: 'pending' });

    service.watch('/photos/a.jpg');
    await pass();

    expect(read).toEqual(['/photos/a.jpg']);
    expect(saved).toEqual([['/photos/a.jpg', lastModified, true]]);
    expect(service.stateOf('/photos/a.jpg')).toEqual({ kind: 'cached', filePath: '/cache/photos/a.jpg.plm.jpg', longerSide: 400 });
  });

  it('makes the photos that the places ask for in a turn in their order, a later turn\'s first, two at a time', async () => {
    const paths = ['/a.jpg', '/b.jpg', '/c.jpg', '/d.jpg', '/e.jpg', '/f.jpg'];
    const files = new Map(paths.map(path => [path, held<PhotoFileForThumbnail | null>()]));
    files.forEach((file, path) => reading.set(path, file.promise));
    service.prepare(paths.map(path => photoAt(path)));

    // The rows of a folder expanded, the first first.
    ['/a.jpg', '/b.jpg', '/c.jpg'].forEach(path => service.watch(path));
    await pass();
    expect(read).toEqual(['/a.jpg', '/b.jpg']);

    // Rows that a scroll brought near, in a later turn, before the third of the first turn.
    ['/d.jpg', '/e.jpg'].forEach(path => service.watch(path));
    await pass();
    files.get('/a.jpg').resolve({ bytes: new Uint8Array([1]), lastModified });
    await pass();
    expect(read).toEqual(['/a.jpg', '/b.jpg', '/d.jpg']);
    files.get('/b.jpg').resolve({ bytes: new Uint8Array([1]), lastModified });
    await pass();
    expect(read).toEqual(['/a.jpg', '/b.jpg', '/d.jpg', '/e.jpg']);
    files.get('/d.jpg').resolve({ bytes: new Uint8Array([1]), lastModified });
    await pass();
    expect(read).toEqual(['/a.jpg', '/b.jpg', '/d.jpg', '/e.jpg', '/c.jpg']);
    // A photo asked for again, or made already, is not made again; one that no place asks for is not made.
    service.watch('/a.jpg');
    service.watch('/e.jpg');
    await pass(60_000);
    expect(read).toHaveLength(5);
    expect(lookedUp).toEqual([['/a.jpg', '/b.jpg', '/c.jpg'], ['/d.jpg', '/e.jpg']]);
  });

  it('makes the photos asked for in a turn nearest first, then in the order that they asked', async () => {
    const paths = ['/above-2.jpg', '/above-1.jpg', '/in-view-1.jpg', '/in-view-2.jpg', '/below-1.jpg'];
    // The first is read at once, as a lane is free: held, so that the others wait, and are taken by their order.
    const first = held<PhotoFileForThumbnail | null>();
    reading.set('/in-view-1.jpg', first.promise);
    service.prepare(paths.map(path => photoAt(path)));

    // Rows that a jump brought near, in their order in the tree, each with how far it was from the window's middle.
    service.watch('/above-2.jpg', 900);
    service.watch('/above-1.jpg', 600);
    service.watch('/in-view-1.jpg', 50);
    service.watch('/in-view-2.jpg', 50);
    service.watch('/below-1.jpg', 500);
    await pass();
    first.resolve({ bytes: new Uint8Array([1]), lastModified });
    await pass();

    expect(read).toEqual(['/in-view-1.jpg', '/in-view-2.jpg', '/below-1.jpg', '/above-1.jpg', '/above-2.jpg']);
  });

  it('looks up and makes no photo of the folder that no place shows, however long the folder stays open', async () => {
    const paths = ['/a.png', '/b.png', '/c.png'];
    service.prepare(paths.map(path => photoAt(path)));
    await pass(60_000);
    expect(lookedUp).toEqual([]);
    expect(read).toEqual([]);

    service.watch('/c.png');
    await pass(60_000);
    expect(lookedUp).toEqual([['/c.png']]);
    expect(read).toEqual(['/c.png']);
    expect(paths.map(path => service.stateOf(path).kind)).toEqual(['pending', 'pending', 'cached']);
  });

  it('shows the photo itself for a photo whose file the decoder refuses, and keeps that in the cache, so that it is not tried again', async () => {
    decoding.set('/photos/cut-short.jpg', () => Promise.reject(new DOMException('Failed to decode frame at index 0', 'EncodingError')));
    decoding.set('/photos/slow.jpg', () => Promise.reject(new Error('The decoding took too long.')));
    service.prepare([photoAt('/photos/cut-short.jpg'), photoAt('/photos/slow.jpg')]);

    service.watch('/photos/cut-short.jpg');
    service.watch('/photos/slow.jpg');
    await pass();

    expect(service.stateOf('/photos/cut-short.jpg')).toEqual({ kind: 'photoItself' });
    expect(service.stateOf('/photos/slow.jpg')).toEqual({ kind: 'photoItself' });
    // A decoding that took too long may not next time.
    expect(saved).toEqual([['/photos/cut-short.jpg', lastModified, false]]);
  });

  it('shows the photo itself for a photo whose attempt failed before, without trying again', async () => {
    cacheStates.set('/photos/a.jpg', { attemptFinished: true, cacheAvailable: false });
    service.prepare([photoAt('/photos/a.jpg')]);

    service.watch('/photos/a.jpg');
    await pass();
    expect(service.stateOf('/photos/a.jpg')).toEqual({ kind: 'photoItself' });
    expect(read).toEqual([]);
  });

  it('shows the photo itself for a photo that cannot be read, and where the page has no decoder', async () => {
    reading.set('/photos/gone.jpg', Promise.resolve(null));
    service.prepare([photoAt('/photos/gone.jpg')]);
    service.watch('/photos/gone.jpg');
    await pass();
    expect(service.stateOf('/photos/gone.jpg')).toEqual({ kind: 'photoItself' });

    service.reset();
    canMake = false;
    service.prepare([photoAt('/photos/a.jpg')]);
    expect(service.stateOf('/photos/a.jpg')).toEqual({ kind: 'photoItself' });
    service.watch('/photos/a.jpg');
    await pass();
    expect(lookedUp).toEqual([['/photos/gone.jpg']]);
  });

  it('shows the thumbnail that was made until another folder opens, when the cache cannot be written', async () => {
    saveFails = true;
    service.prepare([photoAt('/photos/a.jpg')]);
    service.watch('/photos/a.jpg');
    await pass();

    expect(service.stateOf('/photos/a.jpg')).toEqual({ kind: 'decoded', url: 'blob:test/1' });
    service.reset();
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:test/1');
  });

  describe('of a photo that the folder did not take, whose EXIF thumbnail the page then could not decode', () => {
    let undecodable: UndecodableThumbnailService;
    /** A camera's JPEG, whose EXIF thumbnail Fast shows as it is: the folder does not take it to make its thumbnail. */
    const cameraPhoto = (path = '/photos/camera.jpg', objectUrl = `blob:exif-of-${path}`) =>
      photoAt(path, exifWithThumbnail(160, 120, objectUrl));

    beforeEach(() => {
      quality.set('fast');
      undecodable = TestBed.inject(UndecodableThumbnailService);
    });

    it('is made as a place asks for it, kept in the cache and shown from there, as one without an EXIF thumbnail is', async () => {
      const photo = cameraPhoto();
      service.prepare([photo]);
      // Not while its EXIF thumbnail is one to show.
      service.watch(photo.path);
      await pass();
      expect(sizesAsked).toEqual([]);
      expect(read).toEqual([]);

      undecodable.add(photo.exif.thumbnail);
      service.watch(photo.path);
      expect(service.stateOf(photo.path)).toEqual({ kind: 'pending' });
      await pass();

      expect(sizesAsked).toEqual([400]);
      expect(read).toEqual([photo.path]);
      expect(saved).toEqual([[photo.path, lastModified, true]]);
      expect(service.stateOf(photo.path)).toEqual({ kind: 'cached', filePath: '/cache/photos/camera.jpg.plm.jpg', longerSide: 400 });
    });

    it('is made at High quality too, where its EXIF thumbnail was as large as the size', async () => {
      quality.set('high');
      const photo = photoAt('/photos/large.jpg', exifWithThumbnail(512, 384, 'blob:exif-of-large'));
      service.prepare([photo]);
      undecodable.add(photo.exif.thumbnail);
      service.watch(photo.path);
      await pass();

      expect(read).toEqual([photo.path]);
      expect(service.stateOf(photo.path)).toEqual({ kind: 'cached', filePath: '/cache/photos/large.jpg.plm.jpg', longerSide: 400 });
    });

    it('shows the thumbnail of the cache, or the photo itself where none can be made, asking the cache once for the turn', async () => {
      const cached = cameraPhoto('/photos/cached.jpg');
      const refused = cameraPhoto('/photos/refused.jpg');
      cacheStates.set(cached.path, { attemptFinished: true, cacheAvailable: true });
      cacheStates.set(refused.path, { attemptFinished: true, cacheAvailable: false });
      service.prepare([cached, refused]);
      for (const photo of [cached, refused]) {
        undecodable.add(photo.exif.thumbnail);
        // Asked for by a row and by a popup.
        service.watch(photo.path);
        service.watch(photo.path);
      }
      await pass();

      expect(lookedUp).toEqual([[cached.path, refused.path]]);
      expect(service.stateOf(cached.path)).toEqual({ kind: 'cached', filePath: '/cache/photos/cached.jpg.plm.jpg', longerSide: 400 });
      expect(service.stateOf(refused.path)).toEqual({ kind: 'photoItself' });
      expect(read).toEqual([]);
    });

    it('is made before the photos asked for in earlier turns, as a photo that the folder took is', async () => {
      const photo = cameraPhoto();
      const files = new Map(['/photos/a.jpg', '/photos/b.jpg', photo.path].map(path => [path, held<PhotoFileForThumbnail | null>()]));
      files.forEach((file, path) => reading.set(path, file.promise));
      service.prepare([photoAt('/photos/a.jpg'), photoAt('/photos/b.jpg'), photoAt('/photos/c.jpg'), photo]);
      ['/photos/a.jpg', '/photos/b.jpg', '/photos/c.jpg'].forEach(path => service.watch(path));
      await pass();
      expect(read).toEqual(['/photos/a.jpg', '/photos/b.jpg']);

      undecodable.add(photo.exif.thumbnail);
      service.watch(photo.path);
      await pass();
      files.get('/photos/a.jpg').resolve({ bytes: new Uint8Array([1]), lastModified });
      await pass();
      expect(read).toEqual(['/photos/a.jpg', '/photos/b.jpg', photo.path]);
      files.get('/photos/b.jpg').resolve({ bytes: new Uint8Array([1]), lastModified });
      await pass();
      expect(read).toEqual(['/photos/a.jpg', '/photos/b.jpg', photo.path, '/photos/c.jpg']);
    });

    it('is taken by the folder itself once the settings are applied again', async () => {
      const photo = cameraPhoto();
      service.prepare([photo]);
      undecodable.add(photo.exif.thumbnail);

      service.applySettings();
      expect(service.stateOf(photo.path)).toEqual({ kind: 'pending' });
      await pass(60_000);
      expect(read).toEqual([]);
      service.watch(photo.path);
      await pass();
      expect(read).toEqual([photo.path]);
    });

    it('is not taken for a photo of another folder, nor for one whose EXIF thumbnail the page decodes, as that of the folder at the same path', async () => {
      // Rows of the previous folder, shown until the next one's tree is, one of them of a photo that the next folder has
      // too, with an EXIF thumbnail of its own, as the folder's EXIF data are read again.
      const previous = [cameraPhoto('/photos/camera.jpg', 'blob:previous-1'), cameraPhoto('/old/photo.jpg', 'blob:previous-2')];
      previous.forEach(photo => undecodable.add(photo.exif.thumbnail));
      service.prepare([cameraPhoto('/photos/camera.jpg', 'blob:next-1')]);
      previous.forEach(photo => service.watch(photo.path));
      await pass();

      expect(sizesAsked).toEqual([]);
      expect(read).toEqual([]);
    });

    it('drops the answer of the cache that comes after another folder opens', async () => {
      const answered = held<void>();
      const photo = cameraPhoto('/old/camera.jpg');
      service.prepare([photo]);
      cacheAnswered = answered.promise;
      undecodable.add(photo.exif.thumbnail);
      service.watch(photo.path);

      service.reset();
      service.prepare([cameraPhoto('/new/b.jpg')]);
      answered.resolve();
      await pass();

      expect(read).toEqual([]);
      expect(service.stateOf(photo.path)).toEqual({ kind: 'pending' });
    });
  });

  it('drops what was being made for the previous folder, and changes nothing of the next one with it', async () => {
    const file = held<PhotoFileForThumbnail | null>();
    reading.set('/old/a.jpg', file.promise);
    service.prepare([photoAt('/old/a.jpg')]);
    service.watch('/old/a.jpg');
    await pass();

    service.reset();
    service.prepare([photoAt('/new/b.jpg')]);
    file.resolve({ bytes: new Uint8Array([1]), lastModified });
    await pass();

    // The previous folder's photo is neither kept nor shown.
    expect(saved).toEqual([]);
    expect(service.stateOf('/old/a.jpg')).toEqual({ kind: 'pending' });
    expect(read).toEqual(['/old/a.jpg']);
  });
});
