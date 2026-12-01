import { inject, Service, signal, untracked, WritableSignal } from '@angular/core';
import type { ThumbnailState } from '../../../src-shared/bridge/plm-bridge';
import { FilenameExtension } from '../../../src-shared/filename-extension/filename-extension';
import { createPrependedLogger } from '../../../src-shared/log/create-prepended-logger';
import { logged } from '../../../src-shared/log/logged-line';
import { isFilePathTooLongOnWindows } from '../../../src-shared/max-file-path-length-on-windows/max-file-path-length-on-windows';
import { ThumbnailQuality } from '../../../src-shared/user-settings/thumbnail-quality';
import { UndecodableThumbnailService } from '../photo-info-viewer/undecodable-thumbnail.service';
import { isExifThumbnailOnItsSide } from '../shared/exif-thumbnail-on-its-side';
import { Photo } from '../shared/model/photo.model';
import { ThumbnailSizeService } from '../shared/thumbnail-size/thumbnail-size.service';
import { JpegPngImageSource } from './jpeg-png-image-source';

const logger = createPrependedLogger('[JPEG/PNG Thumbnail]');

/**
 * What a photo whose thumbnail the app makes in the page shows as its thumbnail (needsMadeThumbnail): a JPEG, PNG or
 * TIFF photo, or a CR3 photo at High quality.
 */
export type JpegPngThumbnailState =
  /** Not made yet: it waits to be made, or is being made. */
  | { readonly kind: 'pending' }
  /** Made, and in the cache, at `longerSide`, which its address says (madeThumbnailUrl). */
  | { readonly kind: 'cached', readonly filePath: string, readonly longerSide: number }
  /** Made, but not in the cache, which could not be written: an object URL of the JPEG, kept for the folder. */
  | { readonly kind: 'decoded', readonly url: string }
  /**
   * The photo itself, as every such photo without an EXIF thumbnail showed before, or the EXIF thumbnail of one that
   * has one that a place may show (hasUsableExifThumbnail): the page cannot make a thumbnail, the file could not be
   * decoded, or the thumbnail's path would be too long for Windows. For a CR3 photo, which the page cannot show, the
   * JPEG that the camera wrote in it, as it is (Cr3PreviewService). For a TIFF photo, which the page cannot show
   * either, its EXIF thumbnail where it has one that the page decodes, or the image that says that there is none.
   */
  | { readonly kind: 'photoItself' };

const pending: JpegPngThumbnailState = { kind: 'pending' };
const photoItself: JpegPngThumbnailState = { kind: 'photoItself' };

/** How many thumbnails are made at a time: two keep the decoder busy while the next photo is read. */
const lanes = 2;
/** How many photos one request asks the main process about, so that it answers other requests between them. */
const photosPerStateRequest = 1000;

/**
 * Where a photo whose thumbnail the folder makes is: not looked up in the cache yet, as no place has shown it; being
 * looked up; waiting to be made; being made; or settled, showing what it will show until the folder or the settings
 * change: its thumbnail from the cache or just made, or the photo itself.
 */
type Phase = 'notLookedUp' | 'lookingUp' | 'waiting' | 'making' | 'settled';

/**
 * Whether a JPEG or PNG photo has a thumbnail in its EXIF data that a place may show for it: one that the page
 * decodes, as far as `undecodable` knows, and that does not lie on its side against the photo
 * (isExifThumbnailOnItsSide). The app makes the thumbnail of a photo that has none, at either quality.
 */
export function hasUsableExifThumbnail(photo: Photo, undecodable: UndecodableThumbnailService): boolean {
  const exifThumbnail = photo.exif?.thumbnail;
  return !!exifThumbnail && !undecodable.isUndecodable(exifThumbnail) && !isExifThumbnailOnItsSide(photo.exif);
}

/**
 * Whether the app makes the photo's thumbnail, of `longerSide` pixels at `quality`: a JPEG, PNG or TIFF file without
 * an EXIF thumbnail that a place may show (hasUsableExifThumbnail), and at High quality one whose EXIF thumbnail is
 * smaller than that, which a place would show stretched (src-shared/user-settings/thumbnail-quality.ts). A camera's is
 * 160 x 120 in most photos, and Photoshop's in a TIFF file 160 pixels on its longer side. A CR3 photo at High quality
 * too, from the JPEG that the camera wrote in it: at Fast, it shows the camera's small JPEG as it is
 * (Cr3PreviewService).
 */
export function needsMadeThumbnail(photo: Photo, quality: ThumbnailQuality, longerSide: number,
                                   undecodable: UndecodableThumbnailService): boolean {
  if (FilenameExtension.isCr3(photo.filenameExtension))
    return quality === 'high';
  if (!FilenameExtension.isDisplayableInBrowser(photo.filenameExtension) && !FilenameExtension.isTiff(photo.filenameExtension))
    return false;
  if (!hasUsableExifThumbnail(photo, undecodable))
    return true;
  const { width, height } = photo.exif.thumbnail.dimensions ?? { width: 0, height: 0 };
  return quality === 'high' && Math.max(width, height) < longerSide;
}

/**
 * What a photo shows as the cache answered for its thumbnail: the thumbnail of the cache, at `longerSide`, or the photo
 * itself, where none can be made; null where it is to be made.
 */
function shownFromCache({ cacheAvailable, attemptFinished, thumbnailFilePath }: ThumbnailState,
                        longerSide: number): JpegPngThumbnailState | null {
  if (isFilePathTooLongOnWindows(thumbnailFilePath) || (!cacheAvailable && attemptFinished))
    return photoItself;
  return cacheAvailable ? { kind: 'cached', filePath: thumbnailFilePath, longerSide } : null;
}

/** Whether the decoder refused the file's data, which would be refused again until the file changes. */
function isRefusedData(error: unknown): boolean {
  return error instanceof DOMException && (error.name === 'EncodingError' || error.name === 'NotSupportedError');
}

/**
 * The thumbnails that the app makes of the opened folder's JPEG, PNG and TIFF photos (needsMadeThumbnail): of those that
 * have none in their EXIF data that a place may show (hasUsableExifThumbnail), and at High quality of those whose EXIF
 * thumbnail is smaller than the chosen size; made in the page, kept in the cache, and shown from it. At High quality,
 * those of its CR3 photos too, from the JPEG that the camera wrote in each, as large as the size or larger where it
 * has one (src-main/cr3/cr3-preview.ts). A TIFF photo's from a JPEG that the main process reads of the file or makes of
 * one of its images, as Chromium decodes no TIFF: the smallest image as large as the size, a reduced copy where the
 * file holds one, the same at either quality (src-main/tiff/tiff-file.ts).
 * TL;DR: Only those of the photos that a place shows, as it shows them: each is looked up in the cache, and made where
 * the cache has none, the last asked for first, at the size that the settings chose when the folder was opened, or
 * when the settings were saved since (applySettings). The folder's other photos are neither looked up nor made.
 * Details:
 * - The folder's other photos were made too, one at a time after those shown, so that the next opening had them all,
 *   and every opening looked up every photo in the cache before the tree showed them. That read every photo whole,
 *   4.6 MB for 12 megapixels: for 271,070 photos, 1.25 TB in 2.6 hours on an Apple M5, with 16 GB written to the
 *   cache, and a CPU core busy all along. The look-ups were four synchronous file operations a photo in the main
 *   process, 12 to 24 s for 100,000 photos, while the loading dialog stayed. The photos that a place shows were made
 *   before the others anyway, and as soon without them, so the owner chose to make those only
 *   (docs/tasks/20261201_high-quality-thumbnails/STATUS.md). A photo shown for the first time shows its EXIF
 *   thumbnail, stretched, for about 0.1 s before its own is made, where it has one.
 * - Each photo shown loaded its whole file into the page, which kept it for the rest of the session: 8.7 GB for a
 *   folder of 2,000 photos of 12 megapixels, which Chromium kept in a file of its own, and in memory where it could
 *   not write that file, as on a full disk (docs/tasks/20261121_full-file-thumbnails/STATUS.md). A thumbnail of the
 *   cache is 50 to 70 KB.
 * - The main process reads the photo, and the page decodes it to a JPEG of the chosen size, 400 pixels by default
 *   (jpeg-png-image-decoding.ts): 25 ms for 12 megapixels on an Apple M5, 75 ms for 48. The main process keeps the
 *   JPEG in the cache, beside the thumbnails of HEIF photos, with the time that the photo had when it was read and the
 *   size (src-main/thumbnail-generation/jpeg-png-thumbnail-files.ts).
 * - A place asks for its photo once it comes near the view: a row of the tree or a tile of a cluster's popup by its
 *   NearViewDirective, a marker's popup at once. The photos asked for in one turn that have not been looked up are
 *   looked up together, in one request, which the main process answers in a few milliseconds; a photo in the cache is
 *   shown from it. The others are made nearest first, as a row tells how far it was from the window's middle, then in
 *   the order that they asked: the rows in view before those that a jump brought near above them, the first tiles of
 *   a popup first. Those of a later turn are made before them, as a scroll brings them nearer. A photo asked for and
 *   then scrolled past is still made, after those asked for since.
 * - Each photo has a signal of its own, so that a thumbnail made renders only the places of its photo.
 * - A photo whose thumbnail cannot be made shows itself, as before, or its EXIF thumbnail where it has one that a place
 *   may show; the cache says so for one whose file the decoder refused, so that it is not tried again until the file
 *   or the size changes.
 * - A photo whose EXIF thumbnail lies on its side against the photo (isExifThumbnailOnItsSide) is taken when the
 *   folder opens, at either quality, as one without an EXIF thumbnail is: its EXIF data say so already.
 * - A photo whose EXIF thumbnail the page turns out not to decode once a place shows it (UndecodableThumbnailService) is
 *   taken when a place asks for it then. The folder did not take it when it was opened, at Fast, which makes no
 *   thumbnail of a photo with an EXIF thumbnail, or at High quality where that thumbnail was as large as the size
 *   (takeLate()).
 */
@Service()
export class JpegPngThumbnailService {
  private readonly source = inject(JpegPngImageSource);
  private readonly thumbnailSizeService = inject(ThumbnailSizeService);
  private readonly undecodable = inject(UndecodableThumbnailService);

  private states = new Map<string, WritableSignal<JpegPngThumbnailState>>();
  /**
   * Changes when the photos' states are made anew, for another folder or new settings, so that the places that read
   * a photo's state read its new one: each photo's signal is a new one then.
   */
  private readonly epoch = signal(0);
  /** The folder's photos by their paths, which the thumbnails are made of again for new settings. */
  private photosByPath: ReadonlyMap<string, Photo> = new Map();
  /**
   * Where each photo whose thumbnail the folder makes is: those that prepare() took, and those taken since, as a place
   * asked for them (takeLate()). A photo that is not here is not made.
   */
  private readonly phases = new Map<string, Phase>();
  /** The quality and the size that the folder's thumbnails are made at, which the settings had when they were asked. */
  private madeAt: { readonly quality: ThumbnailQuality, readonly longerSide: number } = { quality: 'high', longerSide: 400 };
  /** The photos that the places asked for in this turn, in the order that they asked, with how near each was. */
  private readonly askedInThisTurn: { photoPath: string, distance: number }[] = [];
  /** The photos that the places asked for, taken from the end: each turn's put on in reverse. */
  private readonly asked: string[] = [];
  private busyLanes = 0;
  /** Counts the folders and settings, so that what was being looked up or made for the previous ones changes nothing. */
  private generation = 0;
  private readonly objectUrls = new Set<string>();

  /** The photo's thumbnail now. */
  public stateOf(photoPath: string): JpegPngThumbnailState {
    this.epoch();
    return this.signalOf(photoPath)();
  }

  /**
   * Takes the folder's photos whose thumbnails the app makes, at the quality and the size that the settings choose, for
   * the places that show them to ask for (watch()). Nothing is looked up in the cache or made until they do. Where the
   * page cannot make thumbnails, those photos show themselves, or their EXIF thumbnails.
   */
  public prepare(photos: readonly Photo[]): void {
    this.photosByPath = new Map(photos.map(photo => [photo.path, photo]));
    const quality = untracked(this.thumbnailSizeService.quality);
    const longerSide = untracked(this.thumbnailSizeService.longerSide);
    this.madeAt = { quality, longerSide };
    const photoPaths = untracked(() => photos.filter(photo => this.needsMade(photo))).map(photo => photo.path);
    if (photoPaths.length === 0)
      return;
    if (!this.source.canMake()) {
      logger.warn('The page has no ImageDecoder, so the JPEG, PNG, CR3 and TIFF photos whose thumbnails the app makes show themselves, their EXIF thumbnails or the JPEGs of their cameras.');
      photoPaths.forEach(photoPath => this.settle(photoPath, photoItself));
      return;
    }
    photoPaths.forEach(photoPath => this.phases.set(photoPath, 'notLookedUp'));
    logger.info(`${photoPaths.length} JPEG, PNG, CR3 and TIFF photos have their thumbnails made at ${longerSide} pixels (${quality}), `
      + 'each once a place shows it, from the cache where it has the thumbnail.');
  }

  /**
   * Makes the folder's thumbnails again for the settings as they were saved, as when the size changed: the places that
   * show the photos ask for them again, as each photo's state is a new one, and those in the cache at the new size are
   * shown from it, the others made.
   */
  public applySettings(): void {
    const photos = [...this.photosByPath.values()];
    this.reset();
    this.prepare(photos);
  }

  /**
   * Shows the photo's thumbnail from the cache, or makes it there where the cache has none, as a place shows it: before
   * those asked for in the same turn that are farther than `distance` from what is shown, in pixels, and before those
   * of earlier turns. Nothing for a photo whose thumbnail is shown, being looked up or being made. A photo of the
   * folder that was not taken when it was opened is taken now where its thumbnail is to be made (takeLate()).
   * Whether the folder makes the photo's thumbnail, which stateOf() then gives: false for one whose thumbnail it does
   * not make, as one with an EXIF thumbnail that a place may show at Fast (needsMadeThumbnail), whose state stays
   * pending, as nothing makes it.
   */
  public watch(photoPath: string, distance = 0): boolean {
    const phase = this.phases.get(photoPath) ?? this.takeLate(photoPath);
    if (phase === undefined)
      return false;
    if (phase === 'notLookedUp' || phase === 'waiting') {
      this.askedInThisTurn.push({ photoPath, distance });
      if (this.askedInThisTurn.length === 1)
        queueMicrotask(() => this.takeAskedInThisTurn());
    }
    return true;
  }

  /** Forgets every thumbnail, for another folder or new settings: those being looked up or made are dropped once done. */
  public reset(): void {
    this.generation++;
    this.states = new Map();
    this.photosByPath = new Map();
    this.epoch.update(epoch => epoch + 1);
    this.phases.clear();
    this.askedInThisTurn.length = 0;
    this.asked.length = 0;
    for (const url of this.objectUrls)
      URL.revokeObjectURL(url);
    this.objectUrls.clear();
  }

  /** Whether the app makes the photo's thumbnail at the quality and the size that the folder's are made at. */
  private needsMade(photo: Photo): boolean {
    return needsMadeThumbnail(photo, this.madeAt.quality, this.madeAt.longerSide, this.undecodable);
  }

  /**
   * Takes a photo of the folder that a place asks for, though prepare() did not take it, where its thumbnail is to be
   * made now: one whose EXIF thumbnail the page turned out not to decode (UndecodableThumbnailService). Its phase, or
   * undefined where it is not taken.
   * TL;DR: Otherwise such a photo showed itself, the whole file, at Fast, which makes no thumbnail of a photo with an
   * EXIF thumbnail, and at High quality where its EXIF thumbnail was as large as the size.
   * Details: The page finds such a thumbnail only once a place shows it, by its img element's error: nothing decodes
   * the EXIF thumbnails while a folder opens (createThumbnail() in
   * src/app/shared/exif-fetcher/using-exifr/fetch-exif-using-exifr.ts). A photo of another folder is not taken: the rows
   * of the previous one are shown until the tree of the next is, and could ask for their photos meanwhile. A photo that
   * the folder does not make comes here whenever a place asks for it, for a look-up of its path and of whether it needs
   * a made thumbnail, as watch() is called in the effect of each viewer of a photo whose thumbnail the app makes.
   */
  private takeLate(photoPath: string): Phase | undefined {
    const photo = this.photosByPath.get(photoPath);
    if (!photo || !untracked(() => this.needsMade(photo)))
      return undefined;
    if (!this.source.canMake()) {
      this.settle(photoPath, photoItself);
      return 'settled';
    }
    this.phases.set(photoPath, 'notLookedUp');
    return 'notLookedUp';
  }

  private signalOf(photoPath: string): WritableSignal<JpegPngThumbnailState> {
    if (!this.states.has(photoPath))
      this.states.set(photoPath, signal(pending));
    return this.states.get(photoPath);
  }

  /** Shows `state` for the photo from now on, until the folder or the settings change. */
  private settle(photoPath: string, state: JpegPngThumbnailState): void {
    this.phases.set(photoPath, 'settled');
    this.signalOf(photoPath).set(state);
  }

  /**
   * Looks up the photos asked for in this turn that have not been looked up, in one request, and then has those to be
   * made made, the nearest first, before those of earlier turns. Those waiting to be made already wait for the look-up
   * too, a few milliseconds, so that the turn's photos keep their order.
   */
  private takeAskedInThisTurn(): void {
    // The nearest first, and those as near in the order that they asked, as sort() keeps it.
    const asked = this.askedInThisTurn.splice(0).sort((a, b) => a.distance - b.distance).map(({ photoPath }) => photoPath);
    const toLookUp = [...new Set(asked.filter(photoPath => this.phases.get(photoPath) === 'notLookedUp'))];
    if (toLookUp.length === 0) {
      this.ask(asked);
      return;
    }
    const generation = this.generation;
    toLookUp.forEach(photoPath => this.phases.set(photoPath, 'lookingUp'));
    void this.lookUp(toLookUp, generation).then(() => {
      if (generation === this.generation)
        this.ask(asked);
    });
  }

  /** Puts the photos on the photos asked for, the first of them on top, and makes the next ones. */
  private ask(photoPaths: readonly string[]): void {
    for (let index = photoPaths.length - 1; index >= 0; index--)
      this.asked.push(photoPaths[index]);
    this.makeNext();
  }

  /**
   * Shows the photos whose thumbnails the cache has at the size, or that could not be made before, and has the others
   * wait to be made. Never rejects: a photo that cannot be looked up shows itself, or its EXIF thumbnail.
   */
  private async lookUp(photoPaths: string[], generation: number): Promise<void> {
    const { longerSide } = this.madeAt;
    const states: ThumbnailState[] = [];
    try {
      for (let start = 0; start < photoPaths.length; start += photosPerStateRequest)
        states.push(...await this.source.states(photoPaths.slice(start, start + photosPerStateRequest), longerSide));
    } catch (error) {
      logger.error(logged`Failed to check the thumbnail cache for ${photoPaths.length} JPEG, PNG, CR3 and TIFF photos, which show themselves.`, error);
      if (generation === this.generation)
        photoPaths.forEach(photoPath => this.settle(photoPath, photoItself));
      return;
    }
    if (generation !== this.generation)
      return;
    photoPaths.forEach((photoPath, index) => {
      const shown = shownFromCache(states[index], longerSide);
      if (shown)
        this.settle(photoPath, shown);
      else
        this.phases.set(photoPath, 'waiting');
    });
  }

  private nextAsked(): string | undefined {
    while (this.asked.length > 0) {
      const photoPath = this.asked.pop();
      if (this.phases.get(photoPath) === 'waiting')
        return photoPath;
    }
    return undefined;
  }

  private makeNext(): void {
    while (this.busyLanes < lanes) {
      const photoPath = this.nextAsked();
      if (photoPath === undefined)
        return;
      this.phases.set(photoPath, 'making');
      this.busyLanes++;
      const generation = this.generation;
      void this.make(photoPath, generation).finally(() => {
        this.busyLanes--;
        this.makeNext();
      });
    }
  }

  /**
   * Makes the photo's thumbnail, keeps it in the cache and shows it, unless another folder is opened meanwhile: from the
   * whole file of a JPEG or PNG photo, from the JPEG that the camera wrote in a CR3 photo, which the main process
   * chose for the size (src-main/cr3/cr3-preview.ts), and from the JPEG that the main process read of a TIFF photo or
   * made of one of its images (src-main/tiff/tiff-thumbnail.ts).
   */
  private async make(photoPath: string, generation: number): Promise<void> {
    const { longerSide } = this.madeAt;
    const show = (state: JpegPngThumbnailState) => {
      if (generation === this.generation)
        this.settle(photoPath, state);
    };
    try {
      const extension = this.photosByPath.get(photoPath)?.filenameExtension ?? '';
      const photo = FilenameExtension.isCr3(extension) ? await this.source.readCr3Jpeg(photoPath, longerSide)
        : FilenameExtension.isTiff(extension) ? await this.source.readTiffJpeg(photoPath, longerSide)
        : await this.source.readPhoto(photoPath);
      if (generation !== this.generation)
        return;
      if (!photo) {
        show(photoItself);
        return;
      }

      let jpeg: Blob;
      try {
        jpeg = await this.source.makeThumbnail(photo.bytes, photoPath, longerSide);
      } catch (error) {
        logger.warn(logged`The thumbnail of "${photoPath}" could not be made, so the photo itself, or its EXIF thumbnail, is shown: ${error}`);
        if (isRefusedData(error))
          await this.source.save(photoPath, photo.lastModified, null, longerSide);
        show(photoItself);
        return;
      }

      const bytes = new Uint8Array(await jpeg.arrayBuffer());
      if (generation !== this.generation)
        return;
      try {
        show({ kind: 'cached', filePath: await this.source.save(photoPath, photo.lastModified, bytes, longerSide), longerSide });
      } catch (error) {
        logger.warn(logged`The thumbnail of "${photoPath}" could not be kept in the cache, so it is shown until another folder is opened: ${error}`);
        if (generation === this.generation) {
          const url = URL.createObjectURL(jpeg);
          this.objectUrls.add(url);
          show({ kind: 'decoded', url });
        }
      }
    } catch (error) {
      logger.error(logged`Failed to make the thumbnail of "${photoPath}", so the photo itself, or its EXIF thumbnail, is shown.`, error);
      show(photoItself);
    }
  }
}
