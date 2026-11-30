import { app, ipcMain, Menu, MenuItemConstructorOptions } from 'electron';
import { Analytics } from '../../src-shared/analytics/analytics.js';
import { t } from '../../src-shared/i18n/i18n.js';
import { IpcConstants } from '../../src-shared/ipc/ipc-constants.js';
import { IpcParams } from '../../src-shared/ipc/ipc-params.js';
import { Logger } from '../../src-shared/log/logger.js';
import { acceleratorOf, showNextShortcut, showPreviousShortcut } from '../../src-shared/shortcut/shortcut.js';
import { mainWindow } from '../electron-main.js';
import { assertFromMainWindow } from '../ipc/ipc-sender.js';
import { MenuId } from './menu-id.js';

/**
 * The last key pressed in a window of the application, as the window got it before its page (before-input-event): the
 * View menu's items tell by it whether their key had Shift (choseSelectionItem()).
 */
let lastKeyDown: { readonly key: string, readonly shift: boolean, readonly at: number } | null = null;

app.on('browser-window-created', (_event, window) => {
  window.webContents.on('before-input-event', (_inputEvent, input) => {
    if (input.type === 'keyDown')
      lastKeyDown = { key: input.key, shift: input.shift, at: Date.now() };
  });
});

/**
 * Chooses the Selection menu's item of the same arrow in place of the View menu's item that its key, with Shift, has
 * chosen: true when it has.
 * TL;DR: On macOS, Shift+Cmd+Left chose View > Show Photo Taken Before, whose key is Cmd+Left, rather than Selection >
 * Photo Taken Before, whose key it is: the View menu comes before the Selection menu in the menu bar.
 * Details:
 * - Seen in the e2e case "Select Previous and Select Next go through…" on macOS, with the key that it gives through CDP
 *   with its native key code: Shift+Cmd+Left chose the View menu's item, also while that item was disabled, and never
 *   the Selection menu's. Cmd+Left chose the View menu's item too, also while it was disabled.
 * - The item's click had no modifier in its event, which Electron reads from NSApp's current event. before-input-event
 *   had the key with Shift and Cmd, 6 ms before the click, and its key up after it.
 * - Not known: whether a key that a person presses goes the same way, as only the test's key was tried. Where macOS
 *   tells the two keys apart, the View menu's item never gets Shift+Cmd+Left, and this does nothing.
 * - Rejected: other keys, which the owner chose; taking the keys in the page, which a text field keeps for itself, and
 *   which the page would then have to tell from the rest, as MapFullScreenService does for Esc; and registerAccelerator,
 *   which Electron has on Windows and Linux only.
 */
function choseSelectionItem(event: Electron.KeyboardEvent, key: string, selectionItemId: string): boolean {
  const shiftHeld = event?.triggeredByAccelerator && lastKeyDown?.key === key && lastKeyDown.shift
    && Date.now() - lastKeyDown.at < 1000;
  if (!shiftHeld)
    return false;
  const selectionItem = Menu.getApplicationMenu()?.getMenuItemById(selectionItemId);
  Logger.info(`[Main Window Menu] The key with Shift of "${selectionItemId}" chose the View menu's item, which leaves it to that item.`);
  if (selectionItem?.enabled)
    selectionItem.click();
  return true;
}

/** Whether the View menu's item applies, as macOS gave the key of a disabled item to it (see choseSelectionItem()). */
const isEnabled = (id: string) => Menu.getApplicationMenu()?.getMenuItemById(id)?.enabled ?? false;

const handleShowPreviousClicked = (event: Electron.KeyboardEvent) => {
  if (choseSelectionItem(event, 'ArrowLeft', MenuId.Selection.SelectPrevious) || !isEnabled(MenuId.View.ShowPrevious))
    return;
  Logger.info(`[Main Window Menu] Clicked "View -> Show Photo Taken Before".`);
  Analytics.trackEvent('Main Window Menu', 'Clicked "View -> Show Photo Taken Before"');
  mainWindow?.webContents.send(IpcConstants.ShowPreviousNext.ShowPrevious);
};

const handleShowNextClicked = (event: Electron.KeyboardEvent) => {
  if (choseSelectionItem(event, 'ArrowRight', MenuId.Selection.SelectNext) || !isEnabled(MenuId.View.ShowNext))
    return;
  Logger.info(`[Main Window Menu] Clicked "View -> Show Photo Taken After".`);
  Analytics.trackEvent('Main Window Menu', 'Clicked "View -> Show Photo Taken After"');
  mainWindow?.webContents.send(IpcConstants.ShowPreviousNext.ShowNext);
};

/**
 * The View menu's Show Photo Taken Before and Show Photo Taken After: the photo taken just before or just after the
 * photo of the popup open on the map, shown in the sidebar and on the map, without changing the selection, as in a
 * photo's Show submenu. The renderer enables them while a popup shows a photo, or right after they have shown a photo
 * that the map has no popup for (src/app/shared/service/show-previous-next.service.ts).
 * TL;DR: Cmd+Left and Cmd+Right on macOS, Ctrl+Left and Ctrl+Right on Windows and Linux: the arrows of Select Photo
 * Taken Before and After without Shift, which shows without selecting (src-main/menu/selection-menu.ts says why
 * these keys, and how a text field keeps them).
 * Details: In the View menu, as they change what the window shows and not the selection, which a person can go through
 * the photos on the map with, in full screen too, from a click on a pin.
 */
export const showPreviousNextMenuItemTemplates: MenuItemConstructorOptions[] = [
  {
    label: t('menu.view.showPrevious'),
    id: MenuId.View.ShowPrevious,
    enabled: false,
    accelerator: acceleratorOf(showPreviousShortcut),
    click: (_item, _window, event) => handleShowPreviousClicked(event),
  },
  {
    label: t('menu.view.showNext'),
    id: MenuId.View.ShowNext,
    enabled: false,
    accelerator: acceleratorOf(showNextShortcut),
    click: (_item, _window, event) => handleShowNextClicked(event),
  },
];

/** The renderer enables the View menu's Show Photo Taken Before and After that apply. */
export function configureIpcForShowPreviousNextMenu(menu: Electron.Menu) {
  ipcMain.handle(IpcConstants.ShowPreviousNext.UpdateMenus, (event, ipcParams: IpcParams.ShowPreviousNext.UpdateMenus) => {
    Logger.debug(`[IPC Main Received] ${IpcConstants.ShowPreviousNext.UpdateMenus}`);
    assertFromMainWindow(event, 'Updating the View menu');
    if (typeof ipcParams?.isShowPreviousMenuEnabled !== 'boolean' || typeof ipcParams?.isShowNextMenuEnabled !== 'boolean')
      throw new Error('Updating the View menu needs whether Show Photo Taken Before and After are enabled.');
    menu.getMenuItemById(MenuId.View.ShowPrevious).enabled = ipcParams.isShowPreviousMenuEnabled;
    menu.getMenuItemById(MenuId.View.ShowNext).enabled = ipcParams.isShowNextMenuEnabled;
  });
}
