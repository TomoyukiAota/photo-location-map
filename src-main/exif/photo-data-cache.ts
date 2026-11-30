import { app } from 'electron';
import { createHash, randomUUID } from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { promisify } from 'util';
import { gunzip, gzip } from 'zlib';
import type { ExifReadResult, PhotosRead } from '../../src-shared/exif/exif-read-result.js';
import { createPrependedLogger } from '../../src-shared/log/create-prepended-logger.js';
import { logged } from '../../src-shared/log/logged-line.js';

// TL;DR: What the main process read of each photo, kept for the next time its folder opens, in a file for each folder
// of photos, in the app's own data: a photo that has not changed since, by its size, modification time and ctime, is
// not read again.
// Details:
// - Reading a photo costs a seek on a hard disk, about 5 to 18 ms, so a folder of 271,070 photos took by estimate 20
//   to 80 minutes to read every time it was opened; on an Apple M5 with an SSD, 150 s
//   (docs/tasks/20261130_metadata-cache/STATUS.md). From the cache, the photos of a folder are a file to read.
// - A photo is known by its name in its folder, its size, its modification time and its ctime, which a stat gives
//   without reading the file. The OS sets the ctime on every write, and ordinary tools cannot set it back, so a photo
//   rewritten with its modification time restored, as exiftool -P does, is read again, as Git's index does. FAT32 and
//   exFAT have no such time: a photo rewritten there at the same size, with its time restored, is not seen until the
//   cache is deleted, from the Cache tab of the Settings dialog. No hash of a photo's content is taken, which would
//   read the photo, as the cache is there not to.
// - The stat is taken before the photo is read, so that a photo changed while it is read is read again the next time;
//   and a photo changed in the last few seconds is not kept, as its next change may come within the precision of its
//   times (2 s on FAT32).
// - Not kept: a photo that could not be read, which may be read the next time, and one whose EXIF thumbnail the page
//   turns on a canvas, which comes with its bytes (ExifThumbnailRead in src-shared/exif/exif-read-result.ts).
// - A file for each folder of photos, named by a hash of the folder's path, so that a folder's photos are found with a
//   read, and the paths of the cache stay short on Windows. A folder's file is written anew, through a temporary file,
//   when one of its photos was read; the photos that are no longer there are left out then.
// - Apart from the thumbnail cache, so that each is measured and deleted on its own.

const logger = createPrependedLogger('[Photo Data Cache]');

/** Bumped when the format of the cache's files changes. */
const formatVersion = 1;

/**
 * Bumped when what readExif() gives of a photo changes, as when it reads another field of the EXIF data, so that every
 * photo is read again.
 */
export const readerVersion = 1;

/** How recently changed a photo is not kept, in milliseconds: more than the 2 s precision of FAT32's times. */
const recentlyChangedMs = 3000;

/** How many photos of a folder are read at once, as the page read them before (src/app/shared/exif-fetcher/). */
const concurrency = 10;

/** What the cache keeps of a photo: what it was when it was read, and what was read. */
interface CachedPhoto {
  readonly size: number;
  readonly mtimeMs: number;
  readonly ctimeMs: number;
  readonly result: ExifReadResult;
}

/** The file of a folder of photos. */
interface FolderFile {
  readonly format: number;
  readonly reader: number;
  readonly folder: string;
  readonly photos: Record<string, CachedPhoto>;
}

/** The cache's folder: in the app's own data, a folder of the test profile in the tests that set one. */
export function photoDataCacheDir(): string {
  return path.join(app.getPath('userData'), 'Photo Data Cache');
}

/** Counts the deletions of the cache, so that a file written for a folder before one is not written after it. */
let deletions = 0;
/** The work on each folder's file, one at a time. */
const folderWork = new Map<string, Promise<unknown>>();

/**
 * What was read of the photos at `filePaths`: from the cache, for each photo that has not changed since it was read;
 * read with `read`, at most 10 at a time, for the others, which are then kept. Never rejects for a photo: `read` gives
 * a failure as a result.
 */
export async function readPhotos(filePaths: readonly string[], read: (filePath: string) => Promise<ExifReadResult>,
                                 cacheDir = photoDataCacheDir(), now = () => Date.now()): Promise<PhotosRead> {
  const results: ExifReadResult[] = new Array(filePaths.length);
  let fromCache = 0;
  const byFolder = new Map<string, number[]>();
  filePaths.forEach((filePath, index) => {
    const folder = path.dirname(filePath);
    const indexes = byFolder.get(folder);
    if (indexes)
      indexes.push(index);
    else
      byFolder.set(folder, [index]);
  });
  for (const [folder, indexes] of byFolder) {
    fromCache += await oneAtATime(folder, () => readFolder(folder, indexes.map(index => filePaths[index]), read, cacheDir, now)
      .then(({ folderResults, hits }) => {
        indexes.forEach((index, k) => { results[index] = folderResults[k]; });
        return hits;
      }));
  }
  return { results, fromCache };
}

/** The photos at `filePaths`, all in `folder`, from the cache or read, with how many came from the cache. */
async function readFolder(folder: string, filePaths: readonly string[], read: (filePath: string) => Promise<ExifReadResult>,
                          cacheDir: string, now: () => number): Promise<{ folderResults: ExifReadResult[], hits: number }> {
  const deletionsBefore = deletions;
  const file = await folderFileOf(cacheDir, folder);
  const photos = { ...file.photos };
  const stats = await Promise.all(filePaths.map(filePath => fs.promises.stat(filePath).catch(() => null)));
  const folderResults: ExifReadResult[] = new Array(filePaths.length);
  const misses: number[] = [];
  let hits = 0;
  filePaths.forEach((filePath, k) => {
    const stat = stats[k];
    const cached = photos[path.basename(filePath)];
    if (stat && cached && cached.size === stat.size && cached.mtimeMs === stat.mtimeMs && cached.ctimeMs === stat.ctimeMs) {
      folderResults[k] = cached.result;
      hits++;
    } else {
      misses.push(k);
    }
  });
  if (misses.length === 0)
    return { folderResults, hits };

  let changed = false;
  await eachAtMost(concurrency, misses, async k => {
    const name = path.basename(filePaths[k]);
    const stat = stats[k];
    const result = await read(filePaths[k]);
    folderResults[k] = result;
    if (stat && isKept(result) && now() - Math.max(stat.mtimeMs, stat.ctimeMs) >= recentlyChangedMs) {
      photos[name] = { size: stat.size, mtimeMs: stat.mtimeMs, ctimeMs: stat.ctimeMs, result: withoutTimes(result) };
      changed = true;
    } else if (photos[name]) {
      delete photos[name];
      changed = true;
    }
  });
  if (changed)
    await writeFolderFile(cacheDir, folder, await withoutGonePhotos(folder, photos, filePaths), deletionsBefore);
  return { folderResults, hits };
}

/** Whether what was read of a photo is kept: not a failure, and not an EXIF thumbnail that comes with its bytes. */
function isKept(result: ExifReadResult): boolean {
  return result.parse === 'empty' || (result.parse === 'ok' && result.thumbnail?.kind !== 'other');
}

/** What was read, without how long it took, which is 0 for a photo from the cache. */
function withoutTimes(result: ExifReadResult): ExifReadResult {
  return result.parse === 'ok' ? { ...result, parseMs: 0, thumbnailMs: 0 } : result;
}

/** The photos of `photos` that are still in `folder`: those just read, and those of other requests whose files are there. */
async function withoutGonePhotos(folder: string, photos: Record<string, CachedPhoto>,
                                 filePaths: readonly string[]): Promise<Record<string, CachedPhoto>> {
  const asked = new Set(filePaths.map(filePath => path.basename(filePath)));
  const others = Object.keys(photos).filter(name => !asked.has(name));
  const there = await Promise.all(others.map(name => fs.promises.stat(path.join(folder, name)).then(() => true, () => false)));
  const kept = { ...photos };
  others.forEach((name, k) => { if (!there[k]) delete kept[name]; });
  return kept;
}

/** The path of the cache's file of `folder`. */
function folderFilePath(cacheDir: string, folder: string): string {
  return path.join(cacheDir, `${createHash('sha256').update(folder).digest('hex').slice(0, 32)}.json.gz`);
}

/** The cache's file of `folder`, or an empty one where there is none, or one of another format or reader. */
async function folderFileOf(cacheDir: string, folder: string): Promise<FolderFile> {
  const empty: FolderFile = { format: formatVersion, reader: readerVersion, folder, photos: {} };
  let compressed: Buffer;
  try {
    compressed = await fs.promises.readFile(folderFilePath(cacheDir, folder));
  } catch {
    return empty;
  }
  try {
    const file: FolderFile = JSON.parse((await promisify(gunzip)(compressed)).toString('utf8'), revive);
    return file.format === formatVersion && file.reader === readerVersion && file.folder === folder && file.photos ? file : empty;
  } catch (error) {
    logger.warn(logged`A file of the cache could not be read, so its photos are read again: ${error}`);
    return empty;
  }
}

/** Writes the cache's file of `folder`, through a temporary file, unless the cache was deleted since `deletionsBefore`. */
async function writeFolderFile(cacheDir: string, folder: string, photos: Record<string, CachedPhoto>, deletionsBefore: number): Promise<void> {
  const file: FolderFile = { format: formatVersion, reader: readerVersion, folder, photos };
  const target = folderFilePath(cacheDir, folder);
  const temporary = `${target}.${randomUUID()}.tmp`;
  try {
    await fs.promises.mkdir(cacheDir, { recursive: true });
    await fs.promises.writeFile(temporary, await promisify(gzip)(JSON.stringify(file, replace)));
    if (deletions !== deletionsBefore)
      return;
    await fs.promises.rename(temporary, target);
  } catch (error) {
    logger.warn(logged`A file of the cache could not be written, so its photos are read again the next time: ${error}`);
  } finally {
    await fs.promises.rm(temporary, { force: true }).catch(() => {});
  }
}

/** A Date as JSON keeps it: its time, or "invalid", which JSON.stringify would give as null. */
function replace(this: Record<string, unknown>, key: string, value: unknown): unknown {
  const raw = this[key];
  return raw instanceof Date ? { $date: Number.isNaN(raw.getTime()) ? 'invalid' : raw.getTime() } : value;
}

/** A Date that replace() kept, as a Date again. */
function revive(_key: string, value: unknown): unknown {
  if (value && typeof value === 'object' && '$date' in value) {
    const time = (value as { $date: number | 'invalid' }).$date;
    return new Date(time === 'invalid' ? NaN : time);
  }
  return value;
}

/** Runs `work` for `key` once the work for it that started before has ended. */
function oneAtATime<T>(key: string, work: () => Promise<T>): Promise<T> {
  const previous = folderWork.get(key) ?? Promise.resolve();
  const next = previous.catch(() => {}).then(work);
  folderWork.set(key, next);
  void next.finally(() => { if (folderWork.get(key) === next) folderWork.delete(key); }).catch(() => {});
  return next;
}

/** Runs `work` for each of `items`, at most `limit` at a time. */
async function eachAtMost<T>(limit: number, items: readonly T[], work: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  const lane = async () => {
    while (next < items.length)
      await work(items[next++]);
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, lane));
}

/** The size of the cache's files, in bytes. */
export async function photoDataCacheSize(cacheDir = photoDataCacheDir()): Promise<number> {
  const entries = await fs.promises.readdir(cacheDir, { withFileTypes: true }).catch(() => []);
  const sizes = await Promise.all(entries.filter(entry => entry.isFile())
    .map(entry => fs.promises.stat(path.join(cacheDir, entry.name)).then(stat => stat.size, () => 0)));
  return sizes.reduce((sum, size) => sum + size, 0);
}

/** Deletes what the cache holds, not its folder, which a file manager can have open; a file being written is not kept. */
export async function deletePhotoDataCache(cacheDir = photoDataCacheDir()): Promise<void> {
  deletions++;
  const entries = await fs.promises.readdir(cacheDir).catch(() => []);
  await Promise.all(entries.map(entry => fs.promises.rm(path.join(cacheDir, entry), { recursive: true, force: true })));
}
