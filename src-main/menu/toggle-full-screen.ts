import { MenuItemConstructorOptions, systemPreferences } from 'electron';
import { t } from '../../src-shared/i18n/i18n.js';

// TL;DR: On macOS, View > Toggle Full Screen is an item of the app's own, with Ctrl+Cmd+F, rather than Electron's
// togglefullscreen role, and AppKit is told not to add a full-screen item of its own. With the role, the View menu
// showed the item twice, with Globe+F and with Ctrl+Cmd+F. Globe+F no longer toggles full screen in the app;
// Ctrl+Cmd+F and the window's green button do.
// Details:
// - When the menu is set, AppKit looks for an item whose action names full screen, such as the role's
//   toggleFullScreenMode:. On a Mac with the Globe key shortcuts, an item with Ctrl+Cmd+F gets Globe+F, and a hidden
//   copy of it, inserted after it, keeps Ctrl+Cmd+F as a key that works while hidden
//   (-[NSApplication _addFullScreenMenuItemIfNeeded]): a native app, such as TextEdit, shows one item, which both keys
//   choose. But before a menu opens, and when a key is pressed, Electron sets each item's visibility from the item of
//   its model that the NSMenuItem's tag points to, and the copy has the item's tag: the copy is shown. Electron removes
//   the hidden copies when a menu opens, after that, when none is hidden (menuNeedsUpdate: and menuWillOpen: of
//   shell/browser/ui/cocoa/electron_menu_controller.mm in Electron 45.3.2). electron/electron#50531 reports it, and was
//   closed without a fix.
// - Seen on macOS 27.2.1 with Electron 45.3.2, by reading the NSMenu in the main process, and by matching the keys
//   against it with the actions recorded rather than sent: with the role, both items were shown, each choosing the
//   role's action for one key; with this item, one item, which Ctrl+Cmd+F chooses and Globe+F does not.
// - An item whose action does not name full screen is not copied. When AppKit finds no such item, it adds its own,
//   "Enter Full Screen" with Globe+F, at the end of the menu that has its word for View as its title, unless the user
//   default NSFullScreenMenuItemEverywhere is false. Registered here, as Electron itself did at every launch until
//   electron/electron#49074 (January 2026); a registered default yields to one that the user has set.
// - Rejected:
//   - The role with AppKit's Globe key shortcuts turned off for the app (the user default
//     NSApplicationEnableGlobeShortcuts, which AppKit reads but does not document): one item with Ctrl+Cmd+F too, but it
//     turns off every Globe key shortcut that AppKit gives the app's menus.
//   - No item of the app's own, so that AppKit adds its own: AppKit's has Globe+F alone, its title is in the language
//     that AppKit runs in, and AppKit adds it only when the View menu's title is AppKit's word for View in that
//     language, which the app's language need not be.
//   - Hiding the copy: Electron gives no access to the NSMenu.
// Go back to the role when Electron keeps AppKit's copy hidden: on each upgrade of Electron, look at those two methods,
// or at the View menu of the app built with the role on a Mac with the Globe key shortcuts.

/** View > Toggle Full Screen: Electron's togglefullscreen role, but an item of the app's own on macOS (see above). */
export function toggleFullScreenMenuItemTemplate(platform: NodeJS.Platform = process.platform): MenuItemConstructorOptions {
  const label = t('menu.view.toggleFullScreen');
  if (platform !== 'darwin')
    return { role: 'togglefullscreen', label };
  // What the role does on Windows and Linux, with the role's key on macOS.
  return {
    label,
    accelerator: 'Control+Command+F',
    click: (_item, window) => window?.setFullScreen(!window.isFullScreen()),
  };
}

/** What registering AppKit's user defaults needs: Electron's systemPreferences. */
export interface UserDefaultsRegistry {
  registerDefaults(defaults: Record<string, string | boolean | number>): void;
}

/** On macOS, keeps AppKit from adding a full-screen item of its own to the View menu (see above). Before the menu is set. */
export function keepAppKitFullScreenItemOut(platform: NodeJS.Platform = process.platform,
                                            registry: UserDefaultsRegistry = systemPreferences): void {
  if (platform === 'darwin')
    registry.registerDefaults({ NSFullScreenMenuItemEverywhere: false });
}
