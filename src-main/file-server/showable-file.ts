import { constants, type BigIntStats } from 'node:fs';
import { lstat, open, realpath, type FileHandle } from 'node:fs/promises';
import * as path from 'node:path';

// TL;DR: A file that the page asks for is given to it only through a handle of the file whose real path was checked:
// the main process checks the real path, opens the file by it, checks that what it opened is the file at that path,
// and reads it through the handle alone.
// Details:
// - The real path has the links of the path followed, so that a link in a folder that the user opened to a file or a
//   folder elsewhere does not take the page there; the paths are compared case and all (isWithinRealFolder()).
// - Opened by its path after the check, the file could be another one: a program that replaced the file, or a folder
//   on its way, with a link between the two had the main process read what the link led to, anywhere, for the page.
// - macOS opens the file only where no part of its real path is a link (O_NOFOLLOW_ANY), so that nothing comes
//   between the check and the open. Windows has no such flag in Node.js, nor Linux but for the last part of the path
//   (O_NOFOLLOW). After the open, the file's real path is taken again, which must be the same, then the file at that
//   path, without following a link at its end, must be the one opened, by its device and inode, compared as BigInts,
//   as Windows gives inodes past 2^53 (src-main/tiff/tiff-file.ts). A link would have to be put in place for the
//   open, taken away for the second real path and put back for the comparison, all within microseconds. These checks
//   run on macOS too, where they find nothing.
// - Opened without blocking (O_NONBLOCK), so that a named pipe, whose open would wait for a program to write in it,
//   is refused as what is not a file. The flag changes nothing for a file.
// - A file that a program replaces with another in those microseconds, as an editor saves one, is refused too, as
//   that cannot be told from a swap.

/** O_NOFOLLOW_ANY of macOS (sys/fcntl.h, macOS 11 and later), which Node.js does not name: no part of the path may be a link. */
const macOsNoFollowAny = 0x20000000;

/** How a file that the page may be given is opened: to read, without waiting, and with no link in its path where the system can refuse one. */
const openFlags = constants.O_RDONLY | (constants.O_NONBLOCK ?? 0)
  | (process.platform === 'darwin' ? macOsNoFollowAny : constants.O_NOFOLLOW ?? 0);

/** A file that the page may be given, open to be read. */
export interface ShowableFile {
  /** The file: what is read of it is read through this, never again by its path. */
  readonly handle: FileHandle;
  /**
   * Its real path, which is in a folder that the page may read: for its name, its extension and the log, and for a
   * process that opens it again and checks that it is the file of the handle, as the decoder of TIFF images does.
   */
  readonly path: string;
  /** Its stats as it was opened, read through the handle. */
  readonly stats: BigIntStats;
}

/**
 * The file at `filePath`, open to be read, if it is a file whose real path is in one of `folders`, whose links are
 * followed too; otherwise undefined, as for a file that is not there. The caller closes its handle.
 */
export async function openShowableIn(filePath: string, folders: readonly string[]): Promise<ShowableFile | undefined> {
  const realFile = await showablePathIn(filePath, folders);
  if (!realFile)
    return undefined;
  const handle = await open(realFile, openFlags).catch(() => undefined);
  if (!handle)
    return undefined;
  try {
    const stats = await handle.stat({ bigint: true });
    if (stats.isFile() && await realPath(realFile) === realFile && isSameFile(stats, await lstat(realFile, { bigint: true })))
      return { handle, path: realFile, stats };
  } catch {
    // The file was gone after the open.
  }
  await handle.close();
  return undefined;
}

/**
 * What `read` gives of the file at `filePath`, opened as openShowableIn() opens it, and closed once `read` has ended;
 * undefined where openShowableIn() gives no file.
 */
export async function readShowableIn<T>(filePath: string, folders: readonly string[], read: (file: ShowableFile) => Promise<T>):
    Promise<T | undefined> {
  const file = await openShowableIn(filePath, folders);
  if (!file)
    return undefined;
  try {
    return await read(file);
  } finally {
    await file.handle.close();
  }
}

/**
 * The real path of the file at `filePath`, with its links followed, if it is in one of `folders`, whose links are
 * followed too; otherwise undefined.
 */
async function showablePathIn(filePath: string, folders: readonly string[]): Promise<string | undefined> {
  const realFile = await realPath(filePath);
  if (!realFile)
    return undefined;
  for (const folder of folders) {
    const realFolder = await realPath(folder);
    if (realFolder && isWithinRealFolder(realFile, realFolder))
      return realFile;
  }
  return undefined;
}

/**
 * Whether the real path `realFile` is the real path `realFolder`, or is in it, by their case as the file system has it.
 * TL;DR: Compared as they are, case and all.
 * Details: A real path has the case of the file system, so that a path written in another case on a file system that
 * ignores case comes to the same, and two folders whose names differ in case only, on one that does not, stay two.
 */
export function isWithinRealFolder(realFile: string, realFolder: string): boolean {
  const prefix = realFolder.endsWith(path.sep) ? realFolder : realFolder + path.sep;
  return realFile === realFolder || realFile.startsWith(prefix);
}

/** Whether two stats, read with `{ bigint: true }`, are of one file: on the same device, with the same inode. */
function isSameFile(a: BigIntStats, b: BigIntStats): boolean {
  return a.dev === b.dev && a.ino === b.ino;
}

function realPath(filePath: string): Promise<string | undefined> {
  return realpath(filePath).catch(() => undefined);
}
