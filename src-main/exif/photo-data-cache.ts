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
// - Not kept: a photo that could not be read, nor one whose thumbnail could not be extracted, which may be the next
//   time, and one whose EXIF thumbnail the page turns on a canvas, which comes with its bytes (ExifThumbnailRead in
//   src-shared/exif/exif-read-result.ts).
// - A file for each folder of photos, named by a hash of the folder's path, so that a folder's photos are found with a
//   read, and the paths of the cache stay short on Windows. The page asks for a folder's photos in several requests
//   (src/app/shared/exif-fetcher/exif-fetcher.ts): the folder's file is read at the first of them and written, through
//   a temporary file, after the last, which the page marks, so that a folder of many photos is not read and written
//   again for each request, which took a time in proportion to the square of its photos. The photos not asked for by
//   then are no longer in the folder, and are left out.
// - Apart from the thumbnail cache, so that each is measured and deleted on its own.

const logger = createPrependedLogger('[Photo Data Cache]');

/** Bumped when the format of the cache's files changes. */
const formatVersion = 1;

/**
 * Bumped when what readExif() gives of a photo changes, as when it reads another field of the EXIF data, so that every
 * photo is read again: the cache would give a photo that has not changed on disk as it was read before, until the user
 * deleted the cache. The code that makes what readExif() gives says so where it is, and
 * test/src-main/exif/read-exif-pinned.spec.em.main.ts, which pins what it gives of the test photos with this, fails
 * when it changes. The test does not bump this, but what its failure prints to pin passes only once this is the
 * number printed with it.
 */
export const readerVersion = 3;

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

/** A folder whose photos are being read: what its file is to hold, from its first request to its last. */
interface FolderState {
  readonly photos: Record<string, CachedPhoto>;
  /** The names of the photos asked for in the folder's requests so far. */
  readonly asked: Set<string>;
  changed: boolean;
  /** The deletions of the cache when the folder's file was read: a deletion since leaves the state unwritten. */
  readonly deletionsBefore: number;
}

/** The folders whose photos are being read, whose last request has not come, in the order in which they came. */
const folderStates = new Map<string, FolderState>();

/**
 * The most folders kept between their requests: the oldest is written, without leaving out the photos not asked for,
 * when a page that asked for some photos of a folder never asks for its last, as when another folder is opened.
 */
const maxFolderStates = 64;

/** How readPhotos() reads, and where the cache is. */
export interface ReadPhotosOptions {
  /**
   * Whether this request is the last of its folder, after which every photo of the folder has been asked for, so that
   * the folder's file is written, without the photos not asked for.
   */
  readonly lastOfFolder?: boolean;
  readonly cacheDir?: string;
  readonly now?: () => number;
}

/**
 * What was read of the photos at `filePaths`: from the cache, for each photo that has not changed since it was read;
 * read with `read`, at most 10 at a time, for the others, which are then kept. Never rejects for a photo: `read` gives
 * a failure as a result.
 */
export async function readPhotos(filePaths: readonly string[], read: (filePath: string) => Promise<ExifReadResult>,
                                 { lastOfFolder = true, cacheDir = photoDataCacheDir(), now = () => Date.now() }: ReadPhotosOptions = {}): Promise<PhotosRead> {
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
    fromCache += await oneAtATime(folder, () => readFolder(folder, indexes.map(index => filePaths[index]), read, lastOfFolder, cacheDir, now)
      .then(({ folderResults, hits }) => {
        indexes.forEach((index, k) => { results[index] = folderResults[k]; });
        return hits;
      }));
  }
  return { results, fromCache };
}

/** The photos at `filePaths`, all in `folder`, from the cache or read, with how many came from the cache. */
async function readFolder(folder: string, filePaths: readonly string[], read: (filePath: string) => Promise<ExifReadResult>,
                          lastOfFolder: boolean, cacheDir: string, now: () => number): Promise<{ folderResults: ExifReadResult[], hits: number }> {
  const state = await folderStateOf(folder, cacheDir);
  const photos = state.photos;
  const stats = await Promise.all(filePaths.map(filePath => fs.promises.stat(filePath).catch(() => null)));
  const folderResults: ExifReadResult[] = new Array(filePaths.length);
  const misses: number[] = [];
  let hits = 0;
  filePaths.forEach((filePath, k) => {
    const name = path.basename(filePath);
    state.asked.add(name);
    const stat = stats[k];
    const cached = photos[name];
    if (stat && cached && cached.size === stat.size && cached.mtimeMs === stat.mtimeMs && cached.ctimeMs === stat.ctimeMs) {
      folderResults[k] = cached.result;
      hits++;
    } else {
      misses.push(k);
    }
  });

  await eachAtMost(concurrency, misses, async k => {
    const name = path.basename(filePaths[k]);
    const stat = stats[k];
    const result = await read(filePaths[k]);
    folderResults[k] = result;
    if (stat && isKept(result) && now() - Math.max(stat.mtimeMs, stat.ctimeMs) >= recentlyChangedMs) {
      photos[name] = { size: stat.size, mtimeMs: stat.mtimeMs, ctimeMs: stat.ctimeMs, result: withoutTimes(result) };
      state.changed = true;
    } else if (photos[name]) {
      delete photos[name];
      state.changed = true;
    }
  });

  if (lastOfFolder) {
    folderStates.delete(folder);
    // The page asks for every photo of a folder: one that it did not ask for is no longer there.
    for (const name of Object.keys(photos)) {
      if (!state.asked.has(name)) {
        delete photos[name];
        state.changed = true;
      }
    }
    if (state.changed)
      await writeFolderFile(cacheDir, folder, photos, state.deletionsBefore);
  }
  return { folderResults, hits };
}

/**
 * The state of `folder` between its requests: kept from a request before, or read from its file at its first request,
 * or anew after a deletion of the cache.
 */
async function folderStateOf(folder: string, cacheDir: string): Promise<FolderState> {
  const kept = folderStates.get(folder);
  if (kept && kept.deletionsBefore === deletions)
    return kept;
  const deletionsBefore = deletions;
  const file = await folderFileOf(cacheDir, folder);
  const state: FolderState = { photos: { ...file.photos }, asked: new Set(), changed: false, deletionsBefore };
  folderStates.delete(folder);
  folderStates.set(folder, state);
  if (folderStates.size > maxFolderStates) {
    const [oldestFolder, oldest] = folderStates.entries().next().value as [string, FolderState];
    folderStates.delete(oldestFolder);
    if (oldest.changed)
      await writeFolderFile(cacheDir, oldestFolder, oldest.photos, oldest.deletionsBefore);
  }
  return state;
}

/**
 * Whether what was read of a photo is kept: not a failure, nor a thumbnail that could not be extracted, which may be
 * extracted the next time, and not an EXIF thumbnail that comes with its bytes.
 */
function isKept(result: ExifReadResult): boolean {
  return result.parse === 'empty' || (result.parse === 'ok' && !result.thumbnailError && result.thumbnail?.kind !== 'other');
}

/** What was read, without how long it took, which is 0 for a photo from the cache. */
function withoutTimes(result: ExifReadResult): ExifReadResult {
  return result.parse === 'ok' ? { ...result, parseMs: 0, thumbnailMs: 0 } : result;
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
