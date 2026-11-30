import { ipcMain } from 'electron';
import { IpcConstants } from '../../src-shared/ipc/ipc-constants.js';
import { Logger } from '../../src-shared/log/logger.js';
import { assertFromMainWindow } from '../ipc/ipc-sender.js';
import { isInUserChosenFolder } from '../ipc/user-chosen-folders.js';
import { deletePhotoDataCache, photoDataCacheSize, readPhotos } from './photo-data-cache.js';
import { readExif } from './read-exif.js';

/** The most photos that one request reads, so that the main process answers others between two of a large folder. */
export const maxPhotosPerRequest = 500;

// The photos of a folder that the user opened (src/app/shared/exif-fetcher/), from the cache of what was read of them
// where they have not changed since.
ipcMain.handle(IpcConstants.Exif.ReadPhotos, (event, filePaths: unknown) => {
  assertFromMainWindow(event, 'Reading EXIF');
  if (!Array.isArray(filePaths) || filePaths.length > maxPhotosPerRequest || !filePaths.every(isInUserChosenFolder))
    throw new Error(`Reading EXIF needs the paths of at most ${maxPhotosPerRequest} files in a folder that the user opened.`);
  return readPhotos(filePaths, readExif);
});

// The Cache tab of the Settings dialog (src/app/settings-dialog/cache-tab/).
ipcMain.handle(IpcConstants.PhotoDataCache.Size, event => {
  assertFromMainWindow(event, 'Measuring the photo data cache');
  return photoDataCacheSize();
});

ipcMain.handle(IpcConstants.PhotoDataCache.Delete, async event => {
  assertFromMainWindow(event, 'Deleting the photo data cache');
  await deletePhotoDataCache();
  Logger.info('The photo data cache is deleted.');
});
