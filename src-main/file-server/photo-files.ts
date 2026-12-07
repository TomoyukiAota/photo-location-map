import * as path from 'path';
import { Readable } from 'stream';
import { FilenameExtension } from '../../src-shared/filename-extension/filename-extension.js';
import { appPageOrigin, devServerPageOrigin, exifThumbnailOrientationOf, photoFilePathOf } from '../../src-shared/main-window-schemes.js';
import { plmThumbnailCacheDir } from '../../src-shared/thumbnail/cache/thumbnail-cache-util.js';
import { exifThumbnailJpeg } from '../exif/read-exif.js';
import { userChosenFolderPaths } from '../ipc/user-chosen-folders.js';
import { LiveReload } from '../live-reload.js';
import { openShowableIn, type ShowableFile } from './showable-file.js';

// TL;DR: The main window's page gets the user's photos and their thumbnails from plm-file:, which answers only for the
// files of the folders that the user opened and for the thumbnails that the app made.
// Details: The page showed them from their file: URLs, which a page of plm-app: may load only with the window's
// webSecurity off; with it off, the page could load any file of the computer. With webSecurity on, a file: URL does
// not load at all ("Not allowed to load local resource"), and this scheme is the page's one way to a file, which the
// main process answers as the other requests of the page about files are (src-main/ipc/user-chosen-folders.ts). A
// file is checked by its real path, and read through a handle of the file that was checked (showable-file.ts).

/** The origin of the main window's page: the app's own, or ng serve's in live reload (file-server.ts). */
export function mainWindowPageOrigin(): string {
  return LiveReload.enabled ? devServerPageOrigin : appPageOrigin;
}

/** A file that the page may show, open: one in a folder that the user opened, or a thumbnail of the app's. */
export function openShowable(filePath: string): Promise<ShowableFile | undefined> {
  return openShowableIn(filePath, [...userChosenFolderPaths(), plmThumbnailCacheDir]);
}

/**
 * The file that a request of the page for a photo or a thumbnail stands for (photoFileUrl), if the page may show it:
 * a file, by its absolute path; or the thumbnail in the photo's EXIF data, turned, for an address of
 * exifThumbnailUrl; otherwise 404, which does not tell whether such a file is there. Only to be read.
 */
export async function respondToPhotoFileRequest(request: Request, openFile = openShowable, pageOrigin = appPageOrigin): Promise<Response> {
  if (request.method !== 'GET')
    return new Response(null, { status: 405 });

  const requestedPath = photoFilePathOf(request.url);
  if (!requestedPath || !path.isAbsolute(requestedPath))
    return notFound();
  const file = await openFile(requestedPath);
  if (!file)
    return notFound();
  const exifThumbnailOrientation = exifThumbnailOrientationOf(request.url);
  if (exifThumbnailOrientation !== undefined) {
    const jpeg = await exifThumbnailJpeg(file, exifThumbnailOrientation).finally(() => file.handle.close());
    if (!jpeg)
      return notFound();
    return new Response(new Uint8Array(jpeg), { headers: { 'Content-Type': 'image/jpeg', 'Access-Control-Allow-Origin': pageOrigin } });
  }
  // TL;DR: The file is sent from its handle, with the headers that Chromium gave it when the main process had it read
  // by its file: URL with net.fetch, which read it by its path.
  // Details: The page asks for JPEG and PNG files only: the photos that it shows itself, and the thumbnails that the
  // app made, which are JPEG. The stream closes the handle at its end, or when the page no longer reads it.
  const answer = new Response(Readable.toWeb(file.handle.createReadStream()) as ReadableStream<Uint8Array>, {
    headers: { 'Content-Type': contentTypeOf(file.path), 'Last-Modified': file.stats.mtime.toUTCString() },
  });
  // TL;DR: The app's page may read the pixels of what it shows, which the search for faces looks at
  // (src/app/face-search/), and no other origin may.
  // Details: The page is of another origin, plm-app://app, or ng serve's in live reload, so an image of plm-file: that
  // it draws makes its canvas unreadable, unless the image is requested with CORS (crossorigin) and its answer allows
  // the page's origin, for which the scheme is CORS-enabled (src-main/privileged-schemes-setup.ts). Only the page's
  // origin is allowed, as the main process knows it, never as a request says: for any other, the file stays
  // unreadable, as before.
  answer.headers.set('Access-Control-Allow-Origin', pageOrigin);
  return answer;
}

/**
 * The type of a file of plm-file: by its extension, as Chromium gives it for a JPEG, PNG, WebP or AVIF file, and binary
 * otherwise.
 */
function contentTypeOf(filePath: string): string {
  const extension = path.extname(filePath).toLowerCase();
  if (FilenameExtension.isJpeg(extension))
    return 'image/jpeg';
  if (FilenameExtension.isPng(extension))
    return 'image/png';
  if (FilenameExtension.isWebp(extension))
    return 'image/webp';
  return FilenameExtension.isAvif(extension) ? 'image/avif' : 'application/octet-stream';
}

function notFound(): Response {
  return new Response(null, { status: 404 });
}
