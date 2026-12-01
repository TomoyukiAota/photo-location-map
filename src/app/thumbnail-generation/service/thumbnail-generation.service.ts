import { inject, Service, untracked } from '@angular/core';
import { bridge, ThumbnailState } from '../../../../src-shared/bridge/plm-bridge';
import { convertToFlattenedDirTree } from '../../../../src-shared/dir-tree/dir-tree-util';
import { FilenameExtension } from '../../../../src-shared/filename-extension/filename-extension';
import { thumbnailGenerationLogger as logger } from '../../../../src-shared/thumbnail/generation/thumbnail-generation-logger';
import { ThumbnailSizeService } from '../../shared/thumbnail-size/thumbnail-size.service';

/** The HEIF files of a folder, and whether each has its thumbnail in the cache, as the main process checked them. */
export interface ThumbnailCacheCheck {
  readonly allHeifFilePaths: string[];
  readonly states: ThumbnailState[];
}

/**
 * The thumbnails of HEIF photos that the main process makes (src-main/thumbnail-generation/), with libheif in its
 * utility processes, and caches.
 * TL;DR: Those of the photos that a place shows that the page could not make itself, one by one
 * (src/app/heif-thumbnail/): where the page cannot decode HEVC, every HEIF photo shown at High quality. Each place
 * shows its photo's thumbnail once it is made (GeneratedThumbnailService); nothing else says how far they are.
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
 */
@Service()
export class ThumbnailGenerationService {
  private readonly thumbnailSizeService = inject(ThumbnailSizeService);

  private allHeifFilePaths: string[] = [];
  /** The folder's HEIF files whose thumbnail was in the cache when it was opened. */
  private cachedFilePaths = new Set<string>();
  /** The files that the main process was asked to make since the folder was opened or the settings changed. */
  private readonly filesToGenerate = new Set<string>();
  /** The files asked for one by one in this turn, which are asked for together. */
  private readonly filesAskedFor = new Set<string>();

  /**
   * Has the main process check which HEIF files of a folder have their thumbnail in the cache
   * (src-main/thumbnail-generation/thumbnail-state.ts), for setFolder.
   */
  public async checkThumbnailCache(dirTreeObj: DirectoryTree): Promise<ThumbnailCacheCheck> {
    const allHeifFilePaths = convertToFlattenedDirTree(dirTreeObj)
      .filter(element => FilenameExtension.isHeif(element.extension))
      .map(element => element.path);
    return { allHeifFilePaths, states: await this.thumbnailStates(allHeifFilePaths) };
  }

  /**
   * Takes the HEIF files of a newly opened folder, and which of them have their thumbnails in the cache, which a place
   * then shows (isCached). The previous folder's thumbnails that wait to be made are dropped.
   */
  public async setFolder(check: ThumbnailCacheCheck): Promise<void> {
    // The thumbnails of the previous folder that wait to be made are not made before this folder's.
    await this.dropWaiting();
    this.allHeifFilePaths = check.allHeifFilePaths;
    this.cachedFilePaths = new Set(this.allHeifFilePaths.filter((_filePath, index) => check.states[index].cacheAvailable));
  }

  /** Whether the thumbnail of `filePath` was in the cache when its folder was opened. */
  public isCached(filePath: string): boolean {
    return this.cachedFilePaths.has(filePath);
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
   * made are dropped, as they are of the previous settings, and those in the cache are looked up again at the new size.
   * The places that show the photos then ask for theirs again (HeifThumbnailService.applyThumbnailSettings).
   * TL;DR: At Fast, whose size is 400, a photo counts as cached only if it did when the folder was opened and its
   * thumbnail is in the cache at 400.
   * Details: A photo whose thumbnail is in the cache shows it (HeifThumbnailService.watch), and waits for it until the
   * cache has it at the size asked for (GeneratedThumbnailService). With the set of the previous size, one cached at
   * 800 pixels waited for ever at Fast, as nothing makes it at 400 then. One that the main process made in this
   * session at High is not taken either: Fast shows the small thumbnail that the photo holds, rather than the one
   * that the main process no longer makes (the e2e case of Fast chosen while the main process makes thumbnails).
   */
  public async applyThumbnailSettings(): Promise<void> {
    await this.dropWaiting();
    const states = await this.thumbnailStates(this.allHeifFilePaths);
    const cached = new Set(this.allHeifFilePaths.filter((_filePath, index) => states[index].cacheAvailable));
    this.cachedFilePaths = untracked(this.thumbnailSizeService.quality) === 'fast'
      ? new Set([...this.cachedFilePaths].filter(filePath => cached.has(filePath)))
      : cached;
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
    filePaths.forEach(filePath => this.filesToGenerate.add(filePath));
    bridge().thumbnails.generate(filePaths, untracked(this.thumbnailSizeService.longerSide))
      .catch(error => logger.error(`Failed to request thumbnail generation.`, error));
  }

  /**
   * Where the thumbnail of each file is, at the size that the settings choose; none to ask about for a folder without
   * HEIF files.
   */
  private thumbnailStates(filePaths: string[]): Promise<ThumbnailState[]> {
    return filePaths.length === 0 ? Promise.resolve([])
      : bridge().thumbnails.state(filePaths, untracked(this.thumbnailSizeService.longerSide));
  }
}
