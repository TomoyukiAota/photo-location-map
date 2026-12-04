import { BrowserWindow, dialog } from 'electron';
import { t } from '../../src-shared/i18n/i18n.js';

/**
 * Tells the user, in a dialog of Photo Data Viewer's `window`, that the page at `url` could not be loaded, and resolves
 * once the user has closed the dialog. Its last line has the page's site, as a network can refuse that one alone, and
 * Chromium's code of the error, both the same in every language.
 */
export async function tellNotLoaded(window: BrowserWindow, url: string, errorCode: string): Promise<void> {
  await dialog.showMessageBox(window, {
    type: 'error',
    // Without a title, which macOS does not show: the message says what happened.
    message: t('viewData.loadFailed'),
    detail: `${t('viewData.checkConnection')}\n\n${new URL(url).host}: ${errorCode}`,
    buttons: [t('common.ok')],
    noLink: true,
  });
}
