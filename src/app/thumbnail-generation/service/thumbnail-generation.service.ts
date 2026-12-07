import { inject, Service, untracked } from '@angular/core';
import { bridge, ThumbnailState } from '../../../../src-shared/bridge/plm-bridge';
import { logged } from '../../../../src-shared/log/logged-line';
import { thumbnailGenerationLogger as logger } from '../../../../src-shared/thumbnail/generation/thumbnail-generation-logger';
import { ThumbnailSizeService } from '../../shared/thumbnail-size/thumbnail-size.service';

/** How many photos one request asks the main process about, so that it answers other requests between them. */
const photosPerStateRequest = 1000;

/** A photo's thumbnail in the cache: its file, at the longer side that the settings chose when it was asked about. */
export interface CachedThumbnail {
  readonly filePath: string;
  readonly longerSide: number;
}

/**
 * The thumbnails of HEIF photos that the main process makes (src-main/thumbnail-generation/), with libheif in its
 * utility processes, and caches; and whether the cache has a photo's, which a place that shows it asks.
 * TL;DR: Those of the photos that a place shows that the page could not make itself, one by one
 * (src/app/heif-thumbnail/): where the page cannot decode HEVC, every HEIF photo shown at High quality. Each place
 * shows its photo's thumbnail once it is made (GeneratedThumbnailService); nothing else says how far they are. The
 * cache is asked about a photo as a place shows it (cachedThumbnailOf()).
 * Details:
 * - The page decodes a photo's images with WebCodecs where the platform decodes HEVC: 20 to 35 ms for a thumbnail of
 *   high quality, 4 ms for the small thumbnail that the photo holds, against 0.6 to 2 seconds for the main process to
 *   make one. Where it cannot, the main process makes the high-quality thumbnail of each photo shown, while the page
 *   shows the photo's small thumbnail, which libheif decodes for it in a few milliseconds.
 * - Where the page cannot decode HEVC, the main process made the thumbnail of every HEIF photo of the folder at High
 *   quality, from its opening, and the Open Folder button could not be pressed until it was done: minutes for 2,000
 *   photos, and some 18 hours for 271,070 even with the nine processes of an Apple M5. The owner chose to make those
 *   of the photos shown only, as for the other photos (docs/tasks/20261201_high-quality-thumbnails/STATUS.md).
 * - A status bar under the map showed how many of the thumbnails were made, offered the fast thumbnails while they
 *   were, and listed in a dialog the files whose thumbnails could not be made; no folder could be opened or dropped
 *   until they were made. The thumbnails of the photos shown take seconds, and their places say what the status bar
 *   said: the photo's small thumbnail while its own is made, the image that says that one is being made, or the one
 *   that says that none could be made. The owner had the status bar removed, and the files whose thumbnails could not
 *   be made are in the log (src-main/thumbnail-generation/thumbnail-generation.ts).
 * - Every HEIF photo of a folder was looked up in the cache when it was opened, before its tree was shown: one
 *   synchronous file operation a photo in the main process where the cache has none, 0.1 s for 100,000, and four where
 *   it has one, about 10 s for 100,000 photos at each opening, on a computer where the page cannot decode HEVC, whose
 *   cache the previous versions filled with every HEIF photo of the folders opened. The owner chose to look up those
 *   that a place shows only, as the JPEG and PNG photos are (src/app/jpeg-png-thumbnail/).
 */
@Service()
export class ThumbnailGenerationService {
  private readonly thumbnailSizeService = inject(ThumbnailSizeService);

  /** The files that the main process was asked to make since the folder was opened or the settings changed. */
  private readonly filesToGenerate = new Set<string>();
  /** The files that the main process was asked to make since the folder was opened, whatever the settings. */
  private readonly filesMadeInFolder = new Set<string>();
  /** The files asked for one by one in this turn, which are asked for together. */
  private readonly filesAskedFor = new Set<string>();
  /** The files asked about in this turn, with what waits for each answer, which are asked about together. */
  private readonly lookUpsOfTurn = new Map<string, ((thumbnail: CachedThumbnail | null) => void)[]>();

  /**
   * Takes a newly opened folder: the previous folder's thumbnails that wait to be made are dropped, and nothing is
   * asked of the cache until a place shows a photo (cachedThumbnailOf()).
   */
  public async setFolder(): Promise<void> {
    // The thumbnails of the previous folder that wait to be made are not made before this folder's.
    await this.dropWaiting();
    this.filesMadeInFolder.clear();
  }

  /**
   * The thumbnail of `filePath` in the cache, at the size that the settings choose, which a place then shows
   * (HeifThumbnailService.watch()); null where the cache has none. The files asked about in one turn are asked about
   * together, in one request.
   * TL;DR: At Fast, whose size is 400, not a thumbnail that the main process was asked to make since the folder was
   * opened: Fast shows the small thumbnail that the photo holds, rather than one of high quality made in this session.
   * Details: A photo whose thumbnail is in the cache shows it, and waits for it until the cache has it at the size asked
   * for (GeneratedThumbnailService). Asked when the folder opened, at Fast a photo counted as cached only if it was in
   * the cache then and at 400 since, as one made in this session at High would replace the small thumbnail that Fast
   * shows (the e2e case of Fast chosen while the main process makes thumbnails). Never rejects: a file that cannot be
   * asked about has no thumbnail in the cache.
   */
  public cachedThumbnailOf(filePath: string): Promise<CachedThumbnail | null> {
    return new Promise(resolve => {
      const waiting = this.lookUpsOfTurn.get(filePath);
      if (waiting) {
        waiting.push(resolve);
        return;
      }
      this.lookUpsOfTurn.set(filePath, [resolve]);
      if (this.lookUpsOfTurn.size === 1)
        queueMicrotask(() => void this.lookUpTurn());
    });
  }

  /** Whether the main process makes the thumbnail of `filePath`, or has made it, in this folder. */
  public isMade(filePath: string): boolean {
    return this.filesToGenerate.has(filePath);
  }

  /**
   * Has the main process make the thumbnail of a photo that a place shows, which the page could not make: one whose
   * image the page cannot decode, or read. The photos asked for in one turn are asked for together, and made before
   * those of earlier turns that wait (src-main/thumbnail-generation/thumbnail-generation.ts).
   */
  public generate(filePath: string): void {
    if (this.isMade(filePath) || this.filesAskedFor.has(filePath))
      return;
    this.filesAskedFor.add(filePath);
    if (this.filesAskedFor.size === 1)
      queueMicrotask(() => this.generateFilesAskedFor());
  }

  /**
   * Follows new settings of the thumbnails' quality and size (ThumbnailSizeService): the thumbnails that wait to be
   * made are dropped, as they are of the previous settings. The places that show the photos then ask for theirs again
   * (HeifThumbnailService.applyThumbnailSettings), and the cache is asked about them at the new size
   * (cachedThumbnailOf()).
   */
  public async applyThumbnailSettings(): Promise<void> {
    await this.dropWaiting();
  }

  /** Asks the main process about the files asked about in this turn, a thousand at a time, and answers each. */
  private async lookUpTurn(): Promise<void> {
    const asked = new Map(this.lookUpsOfTurn);
    this.lookUpsOfTurn.clear();
    const filePaths = [...asked.keys()];
    const isFast = untracked(this.thumbnailSizeService.quality) === 'fast';
    const longerSide = untracked(this.thumbnailSizeService.longerSide);
    for (let start = 0; start < filePaths.length; start += photosPerStateRequest) {
      const chunk = filePaths.slice(start, start + photosPerStateRequest);
      let states: ThumbnailState[];
      try {
        states = await bridge().thumbnails.state(chunk, longerSide);
      } catch (error) {
        logger.error(logged`Failed to check the thumbnail cache for ${chunk.length} HEIF files, which are made again.`, error);
        states = [];
      }
      chunk.forEach((filePath, index) => {
        const state = states[index];
        const thumbnail = state?.cacheAvailable === true && !(isFast && this.filesMadeInFolder.has(filePath))
          ? { filePath: state.thumbnailFilePath, longerSide } : null;
        asked.get(filePath).forEach(resolve => resolve(thumbnail));
      });
    }
  }

  /**
   * Drops the thumbnails asked for in this turn, which are not asked for, and has the main process drop those that
   * wait to be made, those that it was asked for since the folder was opened or the settings changed: those being made
   * are finished. Nothing is asked of the main process where none was asked for.
   * TL;DR: Those of this turn are dropped before anything is awaited.
   * Details: Their request is sent by a microtask (generate()), which an await would let send them: the previous
   * folder's photos, or those of the previous settings, would then be made, and counted as made in this folder.
   */
  private async dropWaiting(): Promise<void> {
    this.filesAskedFor.clear();
    if (this.filesToGenerate.size === 0)
      return;
    this.filesToGenerate.clear();
    logger.info('The thumbnails that wait to be made are dropped.');
    await bridge().thumbnails.cancel().catch(error => logger.error('Failed to drop the thumbnails that wait to be made.', error));
  }

  private generateFilesAskedFor(): void {
    const filePaths = [...this.filesAskedFor].filter(filePath => !this.isMade(filePath));
    this.filesAskedFor.clear();
    if (filePaths.length === 0)
      return;
    logger.info(`The page could not make the thumbnails of ${filePaths.length} HEIF files, which the main process makes.`);
    filePaths.forEach(filePath => {
      this.filesToGenerate.add(filePath);
      this.filesMadeInFolder.add(filePath);
    });
    bridge().thumbnails.generate(filePaths, untracked(this.thumbnailSizeService.longerSide))
      .catch(error => logger.error(`Failed to request thumbnail generation.`, error));
  }
}
