import { extname } from 'node:path';
import { ipcMain } from 'electron';
import { FilenameExtension } from '../../src-shared/filename-extension/filename-extension.js';
import { IpcConstants } from '../../src-shared/ipc/ipc-constants.js';
import { isThumbnailSize } from '../../src-shared/user-settings/thumbnail-size.js';
import { showablePathIn } from '../file-server/photo-files.js';
import { assertFromMainWindow } from '../ipc/ipc-sender.js';
import { isInUserChosenFolder, userChosenFolderPaths } from '../ipc/user-chosen-folders.js';
import { readCr3JpegForThumbnail, readCr3Preview } from './cr3-preview.js';

ipcMain.handle(IpcConstants.Cr3.Preview, async (event, filePath: unknown, preferLarge: unknown) => {
  assertFromMainWindow(event, 'Reading a Canon CR3 preview');
  if (!isInUserChosenFolder(filePath) || !FilenameExtension.isCr3(extname(filePath).toLowerCase())
    || typeof preferLarge !== 'boolean') {
    throw new Error('Reading a Canon CR3 preview requires a CR3 file in a folder that the user opened and a preview size.');
  }
  const allowedPath = await showablePathIn(filePath, userChosenFolderPaths());
  return allowedPath ? readCr3Preview(allowedPath, preferLarge) : null;
});

ipcMain.handle(IpcConstants.Cr3.JpegForThumbnail, async (event, filePath: unknown, longerSide: unknown) => {
  assertFromMainWindow(event, 'Reading the JPEG of a Canon CR3 photo for its thumbnail');
  if (!isInUserChosenFolder(filePath) || !FilenameExtension.isCr3(extname(filePath).toLowerCase()) || !isThumbnailSize(longerSide)) {
    throw new Error('Reading the JPEG of a Canon CR3 photo for its thumbnail requires a CR3 file in a folder that the user '
      + 'opened and the size of a thumbnail that the settings can choose.');
  }
  const allowedPath = await showablePathIn(filePath, userChosenFolderPaths());
  return allowedPath ? readCr3JpegForThumbnail(allowedPath, longerSide) : null;
});
