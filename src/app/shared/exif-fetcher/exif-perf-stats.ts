/**
 * Sums of how long the steps of reading EXIF took while a folder was loaded, which ExifFetcher records as the detail of
 * the `plm:exif:all-done` mark (src-shared/perf/perf-mark.ts). Photos are read in requests of a folder's photos, two
 * requests at once, and the main process reads ten photos of a request at once (ExifFetcher, and
 * src-main/exif/photo-data-cache.ts), so the sums add up overlapping times: they say where the time goes, not how long
 * the folder took.
 */
export interface ExifPerfStats {
  /** Files whose EXIF was read. */
  files: number;
  /** Of them, those that the main process took from the cache of what it read of them before, without reading them. */
  fromCache: number;
  /**
   * The sum of the times to parse EXIF in the main process. Until stage A (@electron/remote), each was a call of the
   * renderer and was timed there, with its IPC; from stage A on, the main process times it, without IPC.
   */
  parseMs: number;
  /** The sum of the times to extract the embedded thumbnail, timed as `parseMs` is. */
  thumbnailMs: number;
  /**
   * From stage A on: the sum of the times of the renderer's requests for both, with their IPC, which compares with
   * stage 0's `parseMs` + `thumbnailMs`, one request per photo until the cache of what was read of the photos, one for
   * photos of a folder since. Zero before.
   */
  readMs: number;
  /** The sum of the times to rotate the thumbnails and make the Exif objects, in the renderer. */
  rotateMs: number;
  /** The longest time for one file, from the start of its request to its Exif object. */
  maxFileMs: number;
}

export const exifPerfStats: ExifPerfStats = { files: 0, fromCache: 0, parseMs: 0, thumbnailMs: 0, readMs: 0, rotateMs: 0, maxFileMs: 0 };

/**
 * The file that took `maxFileMs`, which the log's summary names (exifSummaryLine). It is kept apart from
 * exifPerfStats, which the mark records, as it is a path of the user's.
 */
let slowestFilePath = '';

/** Starts the sums again, for the next folder. */
export function resetExifPerfStats(): void {
  Object.assign(exifPerfStats, { files: 0, fromCache: 0, parseMs: 0, thumbnailMs: 0, readMs: 0, rotateMs: 0, maxFileMs: 0 });
  slowestFilePath = '';
}

/** Counts a file whose EXIF was read, which took `fileMs` from the start of its request to its Exif object. */
export function addExifFileTime(filePath: string, fileMs: number): void {
  exifPerfStats.files++;
  if (fileMs > exifPerfStats.maxFileMs) {
    exifPerfStats.maxFileMs = fileMs;
    slowestFilePath = filePath;
  }
}

/**
 * TL;DR: The log's line for the photos of a folder, once they are read, in place of two lines per photo.
 * Details: Each photo used to log "[using exifr] Fetched EXIF of <path>" and "[using exifr] Created Exif class
 * instance of <path>": for 10,000 photos, 20,000 lines and 6.4 MB of the log. While such a folder opened, they took
 * 18-19% of the main process's CPU, as each line of the renderer, and its console message too, crosses IPC to be
 * written there, and the folder took as long without them (measured on macOS, November 2026). Their objects went to
 * the console only, so the file had the paths alone. A photo that cannot be read still logs a line of its own
 * (using-exifr/fetch-exif-using-exifr.ts).
 */
export function exifSummaryLine(elapsedMs: number, concurrency: number): string {
  const ms = (value: number) => `${Math.round(value)} ms`;
  const { files, fromCache, readMs, parseMs, thumbnailMs, rotateMs, maxFileMs } = exifPerfStats;
  const summary = `[using exifr] Read the EXIF of ${files} files in ${ms(elapsedMs)}, ${fromCache} of them from the cache, `
    + `${concurrency} requests at a time.`;
  if (files === 0)
    return summary;
  return `${summary} Sums of their times: reading ${ms(readMs)} (of which parsing ${ms(parseMs)} and thumbnails `
    + `${ms(thumbnailMs)} in the main process), rotating ${ms(rotateMs)}. The slowest file took ${ms(maxFileMs)}: `
    + `"${slowestFilePath}"`;
}
