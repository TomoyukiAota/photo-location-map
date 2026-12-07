import { computed, effect, inject, Service, signal } from '@angular/core';
import { MatDialog, MatDialogRef } from '@angular/material/dialog';
import chunk from 'lodash-es/chunk.js';
import { bridge } from '../../../src-shared/bridge/plm-bridge';
import { FilenameExtension } from '../../../src-shared/filename-extension/filename-extension';
import { createPrependedLogger } from '../../../src-shared/log/create-prepended-logger';
import { madeThumbnailUrl } from '../../../src-shared/main-window-schemes';
import { DirectoryTreeViewDataService } from '../directory-tree-view/directory-tree-view-data.service';
import { DirectoryTreeViewSelectionService } from '../directory-tree-view/directory-tree-view-selection.service';
import { HeifThumbnailService } from '../heif-thumbnail/heif-thumbnail.service';
import { JpegPngThumbnailService, JpegPngThumbnailState } from '../jpeg-png-thumbnail/jpeg-png-thumbnail.service';
import { Photo } from '../shared/model/photo.model';
import { SelectedPhotoService } from '../shared/service/selected-photo.service';
import { FaceDetectorError, FaceDetectorService } from './face-detector.service';
import { FaceSearchDialogComponent, FaceSearchDialogData, FaceSearchDialogState } from './face-search-dialog/face-search-dialog.component';
import { FaceSearchImageDecoder, faceSearchImageKindOf, faceSearchImageUrlOf } from './face-search-image';
import { faceScoreThreshold } from './yunet';

const logger = createPrependedLogger('[Face Search]');

/** What the search found in a photo: a face, no face, or nothing, as when its image could not be decoded. */
type Outcome = 'face' | 'noFace' | 'failed';
/** What is kept of a photo that was looked at: whether it has a face. */
type Found = Exclude<Outcome, 'failed'>;

/** A search that runs, which the dialog's Cancel, or another folder, ends. */
interface Search {
  canceled: boolean;
}

/** The most photos that the main process reads the metadata of at a time (src-main/face-search/face-regions-ipc-setup.ts). */
const maxFaceRegionPathsPerRequest = 100;
/**
 * How often a photo that waits for the thumbnail that the app makes of it looks again whether it is there (whenMade).
 * TL;DR: Often, as a look costs next to nothing, and each photo that waits for its thumbnail waits one interval at
 * least: a TIFF photo's thumbnail in the cache is there only once the app has looked it up, a few milliseconds after
 * the search asks for it.
 * Details: On an Apple M5 that ran other work too, the search of 60 TIFF photos of 640x511 took 7.4 to 8.4 s at 250 ms,
 * whether their thumbnails were in the cache or were made. At 25 ms, it took 1.5 to 2.2 s with them in the cache and
 * 2.4 to 3.2 s with them to make, against 1.3 to 2.2 s for 60 JPEG photos of the same image in the same runs.
 */
const thumbnailWaitIntervalMs = 25;
/**
 * The state of a TIFF photo whose thumbnail the app does not make (JpegPngThumbnailService.watch), as of one of which
 * none could be made: it shows its EXIF thumbnail, or none.
 */
const notMade: JpegPngThumbnailState = { kind: 'photoItself' };

/**
 * The Selection menu's Narrow Down to Photos with Faces: the selected photos in which a face is found stay selected,
 * and the others are deselected, as one step of the selection's history, which Undo takes back.
 * TL;DR: The photos are looked at when the item is chosen, on this computer, in a worker of the page, and what is
 * found is kept in memory while the folder is open: it is not saved, sent, or recorded for analytics.
 * Details:
 * - A photo whose metadata marks a face (src-main/face-search/face-regions.ts) has one without being looked at. The
 *   others are looked at by YuNet (face-detector.service.ts), in an image of 640 pixels at most (face-search-image.ts).
 *   A photo is decoded while the detector looks at the one before, two at a time.
 * - The photos are those selected when the item is chosen. A HEIF or TIFF photo waits for the thumbnail that the app
 *   makes of it (HeifThumbnailService, JpegPngThumbnailService), of the quality and the size that the settings choose;
 *   they come last. Each is asked for when the search comes to it, as a place asks for the photo that it shows, so that
 *   two are made for the search at a time, not those of every selected photo at once. A CR3 photo is looked at in the
 *   JPEG of 1620 x 1080 that its camera wrote in it, at either quality, which the main process reads when the search
 *   comes to it, two at a time too. A photo whose image cannot be decoded is not taken for one with a face: the dialog
 *   says how many such photos were deselected, and the next search looks at them again, as what kept them from being
 *   looked at may have passed.
 * - When no selected photo has a face, the selection stays, so that the map is not left empty, and the dialog says
 *   so. Cancel leaves the selection as it was; what was found until then is kept.
 * - The log says how many photos were looked at and how long it took, never which photos have faces, and an error of
 *   the detector is recorded by its message alone: the faces are personal data. The selection that results is in the
 *   log, as after any change of the selection (SelectedPhotoService), which stays on this computer.
 */
@Service()
export class FaceSearchService {
  private readonly dialog = inject(MatDialog);
  private readonly faceDetector = inject(FaceDetectorService);
  private readonly heifThumbnailService = inject(HeifThumbnailService);
  private readonly imageDecoder = inject(FaceSearchImageDecoder);
  private readonly jpegPngThumbnailService = inject(JpegPngThumbnailService);
  private readonly selectedPhotoService = inject(SelectedPhotoService);
  private readonly selectionService = inject(DirectoryTreeViewSelectionService);

  /** What was found in each photo of the opened folder that has been looked at, by the photo's path. */
  private readonly outcomes = new Map<string, Found>();
  /** Counts the folders opened, so that what is found in a photo of the previous folder is not kept. */
  private folderNumber = 0;
  private search: Search | undefined;
  private dialogRef: MatDialogRef<FaceSearchDialogComponent> | undefined;

  private readonly dialogStateValue = signal<FaceSearchDialogState>({ kind: 'searching', done: 0, total: 0 });
  /** What the dialog shows. */
  public readonly dialogState = this.dialogStateValue.asReadonly();
  /** How many photos are selected for the search, whose room the dialog's lines with a number keep. */
  private readonly photoCount = signal(0);

  /** Whether the menu's item applies: while any photo is selected. */
  private readonly isMenuEnabled = computed(() => this.selectedPhotoService.selectedPhotos().length > 0);

  constructor() {
    // From the start, which disables the item again when the page is loaded again, until a photo is selected.
    effect(() => {
      const isEnabled = this.isMenuEnabled();
      bridge().menus.updateNarrowDownToPhotosWithFaces({ isEnabled })
        .catch(error => logger.error('Failed to update the Narrow Down to Photos with Faces menu.', error));
    });
    // The photos of another folder have not been looked at, and a search of the previous folder ends.
    inject(DirectoryTreeViewDataService).dataReplaced.subscribe(() => {
      this.folderNumber++;
      this.outcomes.clear();
      this.cancel();
    });
  }

  /** The menu's item: narrows the selection down to the selected photos with faces, looking at those not yet seen. */
  public async narrowDownSelectedPhotos(): Promise<void> {
    if (this.search) {
      logger.info('A search for faces runs already; the item is ignored.');
      return;
    }
    const selected = this.selectedPhotoService.getSelectedPhotos();
    if (selected.length === 0)
      return;

    this.photoCount.set(selected.length);
    const search: Search = { canceled: false };
    this.search = search;
    try {
      let notLookedAt: ReadonlySet<string> = new Set();
      const notSeen = selected.filter(photo => !this.outcomes.has(photo.path));
      if (notSeen.length > 0) {
        this.showDialog({ kind: 'searching', done: 0, total: notSeen.length });
        const notLookedAtNow = await this.lookAt(notSeen, search);
        if (notLookedAtNow === undefined) {
          this.closeDialog();
          return;
        }
        notLookedAt = notLookedAtNow;
      }
      this.narrowDown(selected, notLookedAt);
    } catch (error) {
      // The detector's model, or a request to the main process, fails a search as a whole (lookAt).
      logger.error('Faces could not be looked for, as the face detector or the main process failed.', error);
      this.showDialog({ kind: 'failed' });
    } finally {
      this.search = undefined;
    }
  }

  /** The dialog's Cancel: the search ends, and the selection stays as it was. */
  public cancel(): void {
    if (this.search)
      this.search.canceled = true;
  }

  /** Selects the photos with faces among `selected`, where the search could not look at those of `notLookedAt`. */
  private narrowDown(selected: readonly Photo[], notLookedAtPaths: ReadonlySet<string>): void {
    const withFaces = selected.filter(photo => this.outcomes.get(photo.path) === 'face');
    const notLookedAt = selected.filter(photo => notLookedAtPaths.has(photo.path)).length;
    logger.info(`Faces were found in ${withFaces.length} of the ${selected.length} selected photos; ${notLookedAt} could not be looked at.`);
    if (withFaces.length === 0) {
      this.showDialog({ kind: 'noFacesFound' });
      return;
    }
    this.selectionService.select(withFaces.map(photo => photo.path));
    if (notLookedAt > 0)
      this.showDialog({ kind: 'notLookedAt', count: notLookedAt });
    else
      this.closeDialog();
  }

  /**
   * Looks at the photos, keeping what is found, and gives those that it could not look at; undefined when the search
   * was canceled. Throws when the detector fails.
   * TL;DR: Two photos at a time; the first failure stops both, and the search ends once both have stopped.
   * Details: Whether a photo has a face is kept, also when it is found after Cancel, as it is true of the photo; not
   * after another folder opened, as the photo of the same path there may be another (folderNumber). A photo that could
   * not be looked at is not kept: the next search looks at it again.
   */
  private async lookAt(photos: readonly Photo[], search: Search): Promise<ReadonlySet<string> | undefined> {
    const startMs = performance.now();
    const folderNumber = this.folderNumber;
    let done = 0;
    const report = () => this.dialogStateValue.set({ kind: 'searching', done, total: photos.length });

    // The faces that the metadata marks, of the JPEG files, whose XMP the main process reads.
    for (const batch of chunk(photos.filter(photo => FilenameExtension.isJpeg(photo.filenameExtension)), maxFaceRegionPathsPerRequest)) {
      const haveRegions = await bridge().faceRegions.have(batch.map(photo => photo.path));
      if (search.canceled || folderNumber !== this.folderNumber)
        return undefined;
      batch.forEach((photo, index) => {
        if (haveRegions[index]) {
          this.outcomes.set(photo.path, 'face');
          done++;
        }
      });
      report();
    }

    // The others, the HEIF and TIFF photos last, as their thumbnails may still be being made.
    const toDetect = photos.filter(photo => !this.outcomes.has(photo.path));
    const waitsForThumbnail = (photo: Photo) => {
      const kind = faceSearchImageKindOf(photo);
      return kind === 'heifThumbnail' || kind === 'tiffThumbnail';
    };
    const queue = [...toDetect.filter(photo => !waitsForThumbnail(photo)), ...toDetect.filter(waitsForThumbnail)];
    let next = 0;
    let failure: unknown;
    const notLookedAt = new Set<string>();
    const lookAtTheNext = async () => {
      try {
        while (next < queue.length && !search.canceled) {
          const photo = queue[next++];
          const outcome = await this.outcomeOf(photo, search);
          if (outcome === undefined || folderNumber !== this.folderNumber)
            return; // The search ended before the photo was looked at, or another folder opened meanwhile.
          if (outcome === 'failed')
            notLookedAt.add(photo.path);
          else
            this.outcomes.set(photo.path, outcome);
          done++;
          report();
        }
      } catch (error) {
        // The first failure ends the search, as Cancel does, so that the other photo's work stops too.
        failure ??= error;
        search.canceled = true;
      }
    };
    await Promise.all([lookAtTheNext(), lookAtTheNext()]);
    if (failure !== undefined)
      throw failure;
    if (search.canceled)
      return undefined;
    logger.info(`Looked for faces in ${photos.length} photos in ${Math.round(performance.now() - startMs)} ms.`);
    return notLookedAt;
  }

  /**
   * What is found in the photo: a face, none, or nothing when its image cannot be decoded or looked at. Undefined when
   * the search ends before the photo is looked at: while it waits for its thumbnail, or is decoded. Throws when the
   * detector's model fails.
   */
  private async outcomeOf(photo: Photo, search: Search): Promise<Outcome | undefined> {
    const kind = faceSearchImageKindOf(photo);
    let url: string | undefined;
    if (kind === 'none') {
      return 'failed';
    } else if (kind === 'heifThumbnail' || kind === 'tiffThumbnail') {
      const thumbnailUrl = kind === 'heifThumbnail' ? await this.heifThumbnailOf(photo, search)
        : await this.tiffThumbnailOf(photo, search);
      if (thumbnailUrl === undefined)
        return undefined;
      if (thumbnailUrl === null)
        return 'failed'; // No thumbnail could be made, and the page has no other image of the photo.
      url = thumbnailUrl;
    } else if (kind !== 'cr3Jpeg') {
      url = faceSearchImageUrlOf(photo, kind);
    }

    let image: ImageBitmap | null;
    try {
      // The JPEG of a CR3 photo's camera has no address: it is read now, and decoded from its bytes.
      image = kind === 'cr3Jpeg' ? await this.imageDecoder.decodeCr3Jpeg(photo.path) : await this.imageDecoder.decode(url);
    } catch {
      return 'failed'; // As a file that was removed, or a thumbnail that could not be made.
    }
    if (image === null)
      return 'failed'; // A CR3 photo that holds no JPEG that the page decodes.
    if (search.canceled) {
      image.close();
      return undefined;
    }
    try {
      return await this.faceDetector.score(image) >= faceScoreThreshold ? 'face' : 'noFace';
    } catch (error) {
      if (error instanceof FaceDetectorError && error.stage === 'image')
        return 'failed';
      throw error;
    }
  }

  /**
   * The state of the thumbnail that the app makes of a photo, which `look` asks for and gives, once it is no longer
   * pending; undefined when the search is canceled meanwhile.
   * TL;DR: `look` asks for the thumbnail each time, which the services do nothing for where it is made or being made.
   * Details: The services forget the thumbnails when the settings of their quality or size are saved, and make again
   * those that are asked for. The places that show a photo ask for it again at once, but nothing would ask for a photo
   * that no place shows, which the search would wait for until it is canceled.
   */
  private async whenMade<State extends { readonly kind: string }>(look: () => State, search: Search)
    : Promise<Exclude<State, { readonly kind: 'pending' }> | undefined> {
    for (;;) {
      if (search.canceled)
        return undefined;
      const state = look();
      if (state.kind !== 'pending')
        return state as Exclude<State, { readonly kind: 'pending' }>;
      await new Promise(resolve => setTimeout(resolve, thumbnailWaitIntervalMs));
    }
  }

  /**
   * The address of the thumbnail that the app makes of a HEIF photo, once it is made: of the quality that the settings
   * choose (HeifThumbnailService), or the cache's file, which is not there when the main process could not make it.
   * Null when none could be made at all, and undefined when the search is canceled meanwhile.
   */
  private async heifThumbnailOf(photo: Photo, search: Search): Promise<string | null | undefined> {
    const state = await this.whenMade(() => {
      this.heifThumbnailService.watch(photo.path);
      return this.heifThumbnailService.stateOf(photo.path);
    }, search);
    if (state === undefined)
      return undefined;
    if (state.kind === 'failed')
      return null;
    return state.kind === 'decoded' ? state.url : madeThumbnailUrl(state.filePath, state.longerSide);
  }

  /**
   * The address of the thumbnail that the app makes of a TIFF photo (JpegPngThumbnailService), once it is made: in the
   * cache, or an object URL where the cache could not keep it. Where the app makes none, as in fast of a photo with an
   * EXIF thumbnail that a place may show, or none could be made, that of its EXIF thumbnail, which a place shows then,
   * and null where it has none. Undefined when the search is canceled meanwhile.
   */
  private async tiffThumbnailOf(photo: Photo, search: Search): Promise<string | null | undefined> {
    const thumbnails = this.jpegPngThumbnailService;
    const state = await this.whenMade(() => thumbnails.watch(photo.path) ? thumbnails.stateOf(photo.path) : notMade, search);
    if (state === undefined)
      return undefined;
    if (state.kind === 'cached')
      return madeThumbnailUrl(state.filePath, state.longerSide);
    if (state.kind === 'decoded')
      return state.url;
    return photo.exif?.thumbnail?.url ?? null;
  }

  private showDialog(state: FaceSearchDialogState): void {
    this.dialogStateValue.set(state);
    if (this.dialogRef)
      return;
    this.dialogRef = this.dialog.open<FaceSearchDialogComponent, FaceSearchDialogData>(FaceSearchDialogComponent, {
      data: { state: this.dialogState, photoCount: this.photoCount.asReadonly(), cancel: () => this.cancel() },
      width: '480px',
      // At least its height in English; taller for texts that take more lines in another language.
      minHeight: '150px',
      panelClass: 'custom-dialog-container',
      disableClose: true,
      autoFocus: false,
      restoreFocus: false,
    });
    this.dialogRef.afterClosed().subscribe(() => this.dialogRef = undefined);
  }

  private closeDialog(): void {
    this.dialogRef?.close();
  }
}
