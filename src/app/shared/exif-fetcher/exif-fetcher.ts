import PQueue from 'p-queue';
import { Analytics } from '../../../../src-shared/analytics/analytics.js';
import { FilenameExtension } from '../../../../src-shared/filename-extension/filename-extension.js';
import { Logger } from '../../../../src-shared/log/logger.js';
import { perfMark } from '../../../../src-shared/perf/perf-mark.js';
import { exifPerfStats, exifSummaryLine, resetExifPerfStats } from './exif-perf-stats.js';
import { exifReadFailures } from './exif-read-failures.js';
import { Exif } from '../model/exif.model.js';
import { LoadingFolderProgress } from '../loading-folder-progress.js';
import { fetchExifOfPhotos, PhotoToRead } from './using-exifr/fetch-exif-using-exifr.js';

export class PathExifPair {
  constructor(public readonly path: string,
              public readonly exif: Exif) {
  }
}

/**
 * How many requests of photos are made at once: the main process reads the photos of one while the page makes the
 * Exif objects of the one before.
 */
const concurrency = 2;

/**
 * The most photos of a request, all of one folder, which the main process reads ten at a time, or takes from its cache
 * (src-main/exif/photo-data-cache.ts). Each one that ends moves the loading dialog's count on.
 */
export const photosPerRequest = 200;

export class ExifFetcher {
  private static readonly queue = new PQueue({ concurrency });

  public static async generatePathExifPairs(directoryTreeObject: DirectoryTree): Promise<PathExifPair[]> {
    Logger.debug(`ExifFetcher.generatePathExifPairs function: Started with `, directoryTreeObject);
    this.queue.clear();
    resetExifPerfStats();
    exifReadFailures.clear();

    const photos: PhotoToRead[] = [];
    this.collectPhotos(directoryTreeObject, photos);
    LoadingFolderProgress.setNumberOfAllFilesToLoad(photos.length);

    const startMs = performance.now();
    const pairsOfRequests = await this.queue.addAll(requestsOf(photos).map(request => async () => {
      const exifs = await fetchExifOfPhotos(request.photos, request.lastOfFolder);
      LoadingFolderProgress.incrementNumberOfLoadedFiles(request.photos.length);
      return request.photos.map((photo, k) => new PathExifPair(photo.path, exifs[k]));
    }));
    const pathExifPairs = pairsOfRequests.flat();
    perfMark('exif:all-done', { ...exifPerfStats });
    exifReadFailures.record();
    Logger.info(exifSummaryLine(performance.now() - startMs, concurrency));
    // How many of the photos the main process took from the cache of what it read of them before, unread
    // (src-main/exif/photo-data-cache.ts): what the cache saves, against "Opened Folder: Files to Read".
    Analytics.trackEvent('Opened Folder Info', 'Opened Folder: Files from Cache', `Files from Cache: ${exifPerfStats.fromCache}`);
    Logger.debug(`ExifFetcher.generatePathExifPairs function: After awaiting all PathExifPair promises and gotten pathExifPairs`, pathExifPairs);

    return pathExifPairs;
  }

  /** The photos of the tree that the app reads, in the tree's order, into `photos`. */
  private static collectPhotos(directoryTreeElement: DirectoryTree, photos: PhotoToRead[]): void {
    if (directoryTreeElement.type !== 'directory' && FilenameExtension.isSupportedByPlm(directoryTreeElement.extension))
      photos.push({ path: directoryTreeElement.path, modifiedMs: modifiedMsOf(directoryTreeElement) });
    directoryTreeElement.children?.forEach(child => this.collectPhotos(child, photos));
  }
}

/** A request of photos of one folder, and whether it is the last of the folder, after which all of them are asked for. */
export interface PhotosRequest {
  readonly photos: PhotoToRead[];
  readonly lastOfFolder: boolean;
}

/**
 * The requests of `photos`: those of each folder together, in the order in which the folders come, at most
 * photosPerRequest in one, the last of a folder marked, so that the main process reads the folder's file of its cache
 * at the first and writes it after the last (src-main/exif/photo-data-cache.ts).
 */
export function requestsOf(photos: readonly PhotoToRead[]): PhotosRequest[] {
  const byFolder = new Map<string, PhotoToRead[]>();
  for (const photo of photos) {
    const folder = folderOf(photo.path);
    const ofFolder = byFolder.get(folder);
    if (ofFolder)
      ofFolder.push(photo);
    else
      byFolder.set(folder, [photo]);
  }
  const requests: PhotosRequest[] = [];
  for (const ofFolder of byFolder.values()) {
    for (let start = 0; start < ofFolder.length; start += photosPerRequest)
      requests.push({ photos: ofFolder.slice(start, start + photosPerRequest), lastOfFolder: start + photosPerRequest >= ofFolder.length });
  }
  return requests;
}

/** The folder of the file at `filePath`, as the path writes it, with either separator. */
function folderOf(filePath: string): string {
  return filePath.slice(0, Math.max(filePath.lastIndexOf('/'), filePath.lastIndexOf('\\')));
}

/**
 * The modification time of a file of the tree, in milliseconds, which the main process gave each item when it listed
 * the folder (src-main/directory-tree/folder-tree.ts); 0 where it has none.
 */
function modifiedMsOf(directoryTreeElement: DirectoryTree): number {
  const modified: Date | string | undefined = directoryTreeElement['fsStats']?.mtime;
  const ms = modified === undefined ? NaN : new Date(modified).getTime();
  return Number.isFinite(ms) ? ms : 0;
}
