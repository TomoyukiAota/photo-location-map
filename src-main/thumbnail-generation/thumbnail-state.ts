import * as fs from 'fs';
import type { ThumbnailState } from '../../src-shared/bridge/plm-bridge.js';
import { Logger } from '../../src-shared/log/logger.js';
import { getThumbnailFilePath, getThumbnailLogFilePath, longerSideInThumbnailGenerationLog } from '../../src-shared/thumbnail/cache/thumbnail-cache-util.js';
import { logged } from '../../src-shared/log/logged-line.js';

// TL;DR: Where the thumbnail of each photo is, which the main window's page asks: of the HEIF files when it opens a
// folder, of the JPEG, PNG, CR3 and TIFF files whose thumbnails it makes as places show them, a turn's together
// (src/app/jpeg-png-thumbnail/), and of the files that the main process makes while it makes them. The checks of
// thumbnail-cache-util.ts, which the renderer made itself until the main window was isolated, now made here for it.
// Details: Synchronous, as they were in the renderer: a file that was never attempted costs one check of its log,
// the others four small reads, about 0.1 to 0.2 ms on an Apple M5. Made asynchronous at first, the checks of the
// large folder of the measurements took 34 ms more before the first open completed (series rer-2-C1), as each read
// waited for the thread pool. The page asked about every JPEG and PNG photo of a folder when it opened it too, which
// took 12 to 24 s for 100,000 photos with their thumbnails in the cache, while the loading dialog stayed
// (docs/tasks/20261201_high-quality-thumbnails/STATUS.md). A file that cannot be checked, such as one deleted since the
// folder was opened, is reported as having no thumbnail, rather than failing the files with it. A thumbnail is asked
// about at a size, the longer side that the settings choose (src-shared/user-settings/thumbnail-size.ts): one of
// another size counts as not attempted, so that it is made again, at the size asked for, in the same file.

/** Where a file's thumbnail and the log of its generation are: in the cache, or elsewhere for tests. */
export interface ThumbnailCachePaths {
  thumbnailFilePath(srcFilePath: string): string;
  logFilePath(srcFilePath: string): string;
}

const cachePaths: ThumbnailCachePaths = {
  thumbnailFilePath: srcFilePath => getThumbnailFilePath(srcFilePath).thumbnailFilePath,
  logFilePath: getThumbnailLogFilePath,
};

export function thumbnailStates(srcFilePaths: string[], longerSide: number, paths: ThumbnailCachePaths = cachePaths): ThumbnailState[] {
  return srcFilePaths.map(srcFilePath => thumbnailState(srcFilePath, longerSide, paths));
}

/**
 * Whether the thumbnail of `srcFilePath` was tried for the file as it is, at `longerSide`, and is cached; neither if
 * that cannot be read.
 */
function thumbnailState(srcFilePath: string, longerSide: number, paths: ThumbnailCachePaths): ThumbnailState {
  const thumbnailFilePath = paths.thumbnailFilePath(srcFilePath);
  try {
    const attemptFinished = logFileMatches(srcFilePath, longerSide, paths.logFilePath(srcFilePath));
    return { attemptFinished, cacheAvailable: attemptFinished && fs.existsSync(thumbnailFilePath), thumbnailFilePath };
  } catch (error) {
    Logger.warn(logged`Failed to check the thumbnail of "${srcFilePath}". error: ${error}`, error);
    return { attemptFinished: false, cacheAvailable: false, thumbnailFilePath };
  }
}

/**
 * Whether the log says that the thumbnail was attempted for the file as it is now, at `longerSide`:
 * lastModifiedMatchBetweenSrcFileAndThumbnailGenerationLogFile of thumbnail-cache-util.ts, at another log's path, and of
 * the size.
 */
function logFileMatches(srcFilePath: string, longerSide: number, logFilePath: string): boolean {
  if (!fs.existsSync(logFilePath))
    return false;

  let fileContentStr: string;
  try {
    fileContentStr = fs.readFileSync(logFilePath, 'utf8');
  } catch (error) {
    Logger.warn(logged`Failed to read the log file "${logFilePath}" which is the thumbnail generation result for "${srcFilePath}". error: ${error}`, error);
    return false;
  }

  let fileContentObj: { LastModified?: unknown, LongerSide?: unknown };
  try {
    fileContentObj = JSON.parse(fileContentStr);
  } catch (error) {
    Logger.warn(logged`Failed to parse the content of the log file "${logFilePath}" as JSON format. The log file is for thumbnail generation result of "${srcFilePath}". error: ${error}`, error);
    return false;
  }

  const lastModifiedFromLogFile = fileContentObj?.LastModified;
  if (!lastModifiedFromLogFile)
    return false;

  if (longerSideInThumbnailGenerationLog(fileContentObj) !== longerSide)
    return false;

  const lastModifiedFromSrcFile = fs.statSync(srcFilePath).mtime.toISOString();
  return lastModifiedFromLogFile === lastModifiedFromSrcFile;
}
