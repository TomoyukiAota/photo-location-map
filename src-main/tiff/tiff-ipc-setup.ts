import { extname } from 'node:path';
import { ipcMain } from 'electron';
import { FilenameExtension } from '../../src-shared/filename-extension/filename-extension.js';
import { IpcConstants } from '../../src-shared/ipc/ipc-constants.js';
import { isThumbnailSize } from '../../src-shared/user-settings/thumbnail-size.js';
import { showablePathIn } from '../file-server/photo-files.js';
import { assertFromMainWindow } from '../ipc/ipc-sender.js';
import { isInUserChosenFolder, userChosenFolderPaths } from '../ipc/user-chosen-folders.js';
import { readTiffJpegForThumbnail } from './tiff-thumbnail.js';

ipcMain.handle(IpcConstants.Tiff.JpegForThumbnail, async (event, filePath: unknown, longerSide: unknown) => {
  assertFromMainWindow(event, 'Reading the JPEG of a TIFF photo for its thumbnail');
  if (!isInUserChosenFolder(filePath) || !FilenameExtension.isTiff(extname(filePath).toLowerCase()) || !isThumbnailSize(longerSide)) {
    throw new Error('Reading the JPEG of a TIFF photo for its thumbnail requires a TIFF file in a folder that the user '
      + 'opened and the size of a thumbnail that the settings can choose.');
  }
  const allowedPath = await showablePathIn(filePath, userChosenFolderPaths());
  return allowedPath ? readTiffJpegForThumbnail(allowedPath, longerSide) : null;
});
