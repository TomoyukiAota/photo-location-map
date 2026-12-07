import { inject, Service, signal, untracked } from '@angular/core';
import { bridge } from '../../../src-shared/bridge/plm-bridge';
import { ThumbnailSizeService } from '../shared/thumbnail-size/thumbnail-size.service';
import { photoInfoViewerLogger as logger } from './photo-info-viewer-logger';
import { logged } from '../../../src-shared/log/logged-line';

/** How long after a check the next one asks about the thumbnails that are still being made. */
export const thumbnailCheckIntervalMs = 1000;

/**
 * The thumbnails that the main process makes of the photos that the page cannot show as they are, the HEIF photos:
 * where the file of each is, once the attempt to make it has finished.
 * TL;DR: One request asks the main process about all the awaited thumbnails together, at once for the first and then
 * every second while any is still being made. What is known of a thumbnail stays known until another folder is
 * opened.
 * Details: The main process checks its cache for the answer (src-main/thumbnail-generation/thumbnail-state.ts).
 * Before the viewer was a component, each element that showed such a photo asked for itself, every second from a
 * second after it was made, so a thumbnail that was in the cache already was shown a second late, and a folder of
 * such photos expanded in the tree sent a request per photo every second. A component that is made again, as a row
 * of the tree is when its folder is expanded again, finds the thumbnail here without asking.
 */
@Service()
export class GeneratedThumbnailService {
  private readonly thumbnailSizeService = inject(ThumbnailSizeService);
  /**
   * The thumbnail's file by the photo's path, for the photos whose attempt has finished, with the size that it was
   * attempted at, the longer side that the settings chose when it was asked about.
   */
  private readonly filePaths = signal<ReadonlyMap<string, { readonly filePath: string, readonly longerSide: number }>>(new Map());
  /** The photos whose attempt has finished without a thumbnail in the cache. */
  private readonly failed = signal<ReadonlySet<string>>(new Set());
  private readonly awaitedPhotoPaths = new Set<string>();
  private timer: ReturnType<typeof setTimeout> | undefined;
  private isChecking = false;
  /** Counts the folders opened, so that an answer about the photos of the previous folder is dropped. */
  private folderNumber = 0;

  /**
   * The file of the photo's thumbnail, or undefined until the attempt to make it has finished, which watch() waits
   * for. The file is not there when the attempt failed.
   */
  public filePathOf(photoPath: string): string | undefined {
    return this.filePaths().get(photoPath)?.filePath;
  }

  /** The longer side that the photo's thumbnail was made at, with filePathOf. */
  public longerSideOf(photoPath: string): number | undefined {
    return this.filePaths().get(photoPath)?.longerSide;
  }

  /** Whether the attempt to make the photo's thumbnail has finished without one. */
  public hasFailed(photoPath: string): boolean {
    return this.failed().has(photoPath);
  }

  /**
   * Takes the photo's thumbnail that the cache has, which a look-up found as a place showed the photo
   * (HeifThumbnailService.watch()), without asking about it again: the place shows it after one request rather than two.
   */
  public take(photoPath: string, thumbnail: { readonly filePath: string, readonly longerSide: number }): void {
    this.awaitedPhotoPaths.delete(photoPath);
    this.filePaths.update(filePaths => new Map(filePaths).set(photoPath, { filePath: thumbnail.filePath, longerSide: thumbnail.longerSide }));
  }

  /** Asks the main process about the photo's thumbnail until the attempt to make it has finished. */
  public watch(photoPath: string): void {
    // Not a dependency of the effect that calls this: it would run again for every thumbnail that is finished.
    if (untracked(this.filePaths).has(photoPath) || this.awaitedPhotoPaths.has(photoPath))
      return;

    this.awaitedPhotoPaths.add(photoPath);
    // The photos that are shown in the same turn, as the rows of a folder that is expanded, are asked about together.
    if (this.timer === undefined && !this.isChecking)
      this.checkAfter(0);
  }

  /** Forgets every thumbnail, for the photos of another folder. */
  public reset(): void {
    this.stopWaiting();
    this.filePaths.set(new Map());
    this.failed.set(new Set());
  }

  /**
   * Stops asking about the thumbnails that are still being made, which the main process may no longer make, as after
   * new settings of their quality or size (HeifThumbnailService); what is known of the others is kept.
   */
  public stopWaiting(): void {
    this.folderNumber++;
    clearTimeout(this.timer);
    this.timer = undefined;
    this.awaitedPhotoPaths.clear();
  }

  private checkAfter(delayMs: number): void {
    this.timer = setTimeout(() => {
      this.timer = undefined;
      void this.check();
    }, delayMs);
  }

  /** One request about every awaited thumbnail. A check that takes longer than the interval is not overlapped. */
  private async check(): Promise<void> {
    const folderNumber = this.folderNumber;
    const photoPaths = [...this.awaitedPhotoPaths];
    if (photoPaths.length === 0)
      return;

    this.isChecking = true;
    try {
      const longerSide = untracked(this.thumbnailSizeService.longerSide);
      const states = await bridge().thumbnails.state(photoPaths, longerSide);
      if (folderNumber !== this.folderNumber)
        return;

      const finished = photoPaths.flatMap((photoPath, index) =>
        states[index]?.attemptFinished ? [[photoPath, { filePath: states[index].thumbnailFilePath, longerSide }] as const] : []);
      if (finished.length === 0)
        return;

      for (const [photoPath] of finished)
        this.awaitedPhotoPaths.delete(photoPath);
      const failed = photoPaths.filter((_photoPath, index) => states[index]?.attemptFinished && !states[index].cacheAvailable);
      if (failed.length > 0)
        this.failed.update(paths => new Set([...paths, ...failed]));
      this.filePaths.update(filePaths => new Map([...filePaths, ...finished]));
    } catch (error) {
      logger.error(logged`Failed to check the thumbnails of ${photoPaths.length} photos.`, error);
    } finally {
      this.isChecking = false;
      // Photos of a folder that was opened during the check have waited for it to end.
      if (this.awaitedPhotoPaths.size > 0 && this.timer === undefined)
        this.checkAfter(folderNumber === this.folderNumber ? thumbnailCheckIntervalMs : 0);
    }
  }
}
