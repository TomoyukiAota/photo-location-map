import { BrowserWindow, dialog } from 'electron';
import { t } from '../../src-shared/i18n/i18n.js';

/** Tells the user that Photo Data Viewer could not load and resolves once the dialog closes. */
export async function tellNotLoaded(window: BrowserWindow): Promise<void> {
  await dialog.showMessageBox(window, {
    type: 'error',
    // Without a title, which macOS does not show: the message says what happened.
    message: t('viewData.loadFailed'),
    buttons: [t('common.ok')],
    noLink: true,
  });
}
