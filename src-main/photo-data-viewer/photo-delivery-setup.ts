import { app, ipcMain, protocol } from 'electron';
import { IpcConstants } from '../../src-shared/ipc/ipc-constants.js';
import { isFromPhotoDataViewerWindow } from '../ipc/ipc-sender.js';
import { photoFor, photoScheme, respondToPhotoRequest } from './photo-delivery.js';

// The photo of Photo Data Viewer's window (photo-delivery.ts), whose scheme src-main/privileged-schemes-setup.ts
// registers with its privileges.

// The window's top frame, which stays on the viewer's origin (photo-delivery.ts, keepOnViewerPages), as the main
// window's stays on the app's page (src-main/ipc/ipc-sender.ts).
ipcMain.handle(IpcConstants.PhotoDataViewer.Photo, (event, options: unknown) => {
  if (!isFromPhotoDataViewerWindow(event))
    throw new Error('Only the page of Photo Data Viewer in its window has a photo.');
  const acceptCr3 = typeof options === 'object' && options !== null && 'acceptCr3' in options && options.acceptCr3 === true;
  return photoFor(event.sender, undefined, acceptCr3);
});

app.whenReady().then(() => protocol.handle(photoScheme, respondToPhotoRequest));
