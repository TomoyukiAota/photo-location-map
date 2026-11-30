import PQueue from 'p-queue';
import { FilenameExtension } from '../../../../src-shared/filename-extension/filename-extension.js';
import { Logger } from '../../../../src-shared/log/logger.js';
import { perfMark } from '../../../../src-shared/perf/perf-mark.js';
import { exifPerfStats, exifSummaryLine, resetExifPerfStats } from './exif-perf-stats.js';
import { exifReadFailures } from './exif-read-failures.js';
import { Exif } from '../model/exif.model.js';
import { LoadingFolderProgress } from '../loading-folder-progress.js';
import { fetchExifUsingExifr } from './using-exifr/fetch-exif-using-exifr.js';

export class PathExifPair {
  constructor(public readonly path: string,
              public readonly exif: Exif) {
  }
}

/** How many photos are read at once. */
const concurrency = 10;

export class ExifFetcher {
  private static readonly queue = new PQueue({ concurrency });
  private static readonly pathExifPairPromiseFuncs: (() => Promise<PathExifPair>)[] = [];

  public static async generatePathExifPairs(directoryTreeObject: DirectoryTree): Promise<PathExifPair[]> {
    Logger.debug(`ExifFetcher.generatePathExifPairs function: Started with `, directoryTreeObject);
    this.pathExifPairPromiseFuncs.length = 0;
    this.queue.clear();
    resetExifPerfStats();
    exifReadFailures.clear();

    Logger.debug(`ExifFetcher.generatePathExifPairs function: Before calling updatePathExifPairPromiseFuncs`);
    this.updatePathExifPairPromiseFuncs(directoryTreeObject);
    Logger.debug(`ExifFetcher.generatePathExifPairs function: After calling updatePathExifPairPromiseFuncs`, this.pathExifPairPromiseFuncs);
    LoadingFolderProgress.setNumberOfAllFilesToLoad(this.pathExifPairPromiseFuncs.length);

    Logger.debug(`ExifFetcher.generatePathExifPairs function: Before awaiting all PathExifPair promises.`);
    const startMs = performance.now();
    const pathExifPairs = await this.queue.addAll(this.pathExifPairPromiseFuncs);
    perfMark('exif:all-done', { ...exifPerfStats });
    exifReadFailures.record();
    Logger.info(exifSummaryLine(performance.now() - startMs, concurrency));
    Logger.debug(`ExifFetcher.generatePathExifPairs function: After awaiting all PathExifPair promises and gotten pathExifPairs`, pathExifPairs);

    return pathExifPairs;
  }

  private static updatePathExifPairPromiseFuncs(directoryTreeElement: DirectoryTree) {
    this.addPathExifPairPromiseFuncIfAppropriate(directoryTreeElement);
    if (directoryTreeElement.children) {
      directoryTreeElement.children.forEach(child => this.updatePathExifPairPromiseFuncs(child));
    }
  }

  private static addPathExifPairPromiseFuncIfAppropriate(directoryTreeElement: DirectoryTree) {
    const isDirectory = directoryTreeElement.type === 'directory';
    if (isDirectory)
      return;

    const isSupportedByPlm = FilenameExtension.isSupportedByPlm(directoryTreeElement.extension);
    if (!isSupportedByPlm)
      return;

    this.addPathExifPairPromiseFunc(directoryTreeElement.path, modifiedMsOf(directoryTreeElement));
  }

  private static addPathExifPairPromiseFunc(filePath: string, modifiedMs: number) {
    const pathExifPairPromiseFunc = () => {
      // The main process reads EXIF with exifr (src-main/exif/).
      const pathExifPairPromise = fetchExifUsingExifr(filePath, modifiedMs)
        .then(exif => new PathExifPair(filePath, exif))
        .finally(() => LoadingFolderProgress.incrementNumberOfLoadedFiles());
      return pathExifPairPromise;
    };

    this.pathExifPairPromiseFuncs.push(pathExifPairPromiseFunc);
  }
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
