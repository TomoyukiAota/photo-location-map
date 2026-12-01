import { FailureReason, FailureReasons } from '../../src-shared/analytics/failure-reasons.js';

export { maxRecordedReasons } from '../../src-shared/analytics/failure-reasons.js';

export type ThumbnailFailureReason = FailureReason;

/**
 * Why the thumbnails of one generation could not be made, so that it can be recorded as "Thumbnail Generation Failed",
 * and of which files, for the log. A count of the files that failed could not explain the error reports from 1.12.1,
 * which showed nearly every HEIF file of a folder failing on some machines.
 */
export class ThumbnailFailures extends FailureReasons {
  /** The files whose thumbnails could not be made, in the order that they failed. Logged, never recorded. */
  public readonly filePaths: string[] = [];

  constructor() {
    super('Thumbnail Generation', 'Thumbnail Generation Failed');
  }

  /** Adds why the thumbnail of `filePath` could not be made, as add() does, and the file. */
  public addFile(filePath: string, status: string, error?: unknown): void {
    this.filePaths.push(filePath);
    this.add(status, error);
  }
}
