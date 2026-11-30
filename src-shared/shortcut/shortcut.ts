import { t } from '../i18n/i18n.js';

/**
 * A shortcut of the application: a key with Cmd on macOS, and with Ctrl on Windows and Linux, the modifier that
 * Electron's accelerators name CmdOrCtrl, and with Shift for some.
 * TL;DR: The application menu has the shortcuts of its items, and a photo's menu, which has some of the same items,
 * shows their shortcuts and takes them while it is open: each is written once here, for both.
 * Details: The Selection menu (src-main/menu/selection-menu.ts) gives Electron the accelerators, and says why these
 * keys. A photo's menu (src/app/photo-info-viewer/more-options-menu/) shows a shortcut as the menus of macOS show it,
 * ⌘← and ⇧⌘←, and as Windows and Linux write one, Ctrl+← and Ctrl+Shift+←, with the arrow of the key's cap.
 */
export interface Shortcut {
  /** The key, as Electron's accelerators name it: `Left`. */
  readonly acceleratorKey: string;
  /** The key, as KeyboardEvent.key names it: `ArrowLeft`. */
  readonly key: string;
  /** The key, as its cap and the menus of macOS show it: `←`. */
  readonly symbol: string;
  /** Whether Shift is pressed with the key, as for the items that select a photo. */
  readonly shift?: boolean;
}

/** What a key event says of the key that is pressed and of the modifiers held with it, as KeyboardEvent does. */
export interface PressedKey {
  readonly key: string;
  readonly metaKey: boolean;
  readonly ctrlKey: boolean;
  readonly altKey: boolean;
  readonly shiftKey: boolean;
}

/**
 * Show Photo Taken Before: the arrow towards the photos taken earlier, as the chart lays the time out. It shows the
 * photo, without selecting it.
 */
export const showPreviousShortcut: Shortcut = { acceleratorKey: 'Left', key: 'ArrowLeft', symbol: '←' };

/** Show Photo Taken After: the arrow towards the photos taken later. */
export const showNextShortcut: Shortcut = { acceleratorKey: 'Right', key: 'ArrowRight', symbol: '→' };

/**
 * Select Photo Taken Before: the arrow of Show Photo Taken Before, with Shift, which selects, as Shift with an arrow
 * extends what is selected in a text field and in the file managers.
 */
export const selectPreviousShortcut: Shortcut = { ...showPreviousShortcut, shift: true };

/** Select Photo Taken After: the arrow of Show Photo Taken After, with Shift. */
export const selectNextShortcut: Shortcut = { ...showNextShortcut, shift: true };

const modifierKeys: readonly string[] = ['Meta', 'Control', 'Alt', 'Shift'];

/** The shortcut as Electron's menus take it: `CmdOrCtrl+Left`, `CmdOrCtrl+Shift+Left`. */
export function acceleratorOf(shortcut: Shortcut): string {
  return `CmdOrCtrl+${shortcut.shift ? 'Shift+' : ''}${shortcut.acceleratorKey}`;
}

/**
 * The shortcut as a menu shows it beside its item on `platform` (process.platform): `⌘←` and `⇧⌘←` on macOS, in the
 * order in which its menus show the modifiers, and `Ctrl+←` and `Ctrl+Shift+←` on Windows and Linux, with the keys as
 * the keyboards of the application's language name them (`Strg+Umschalt+←` in German).
 */
export function shortcutText(shortcut: Shortcut, platform: string): string {
  if (platform === 'darwin')
    return `${shortcut.shift ? '⇧' : ''}⌘${shortcut.symbol}`;
  return `${t('common.ctrlKey')}+${shortcut.shift ? `${t('common.shiftKey')}+` : ''}${shortcut.symbol}`;
}

/**
 * The shortcut for the attribute aria-keyshortcuts of its item, which a screen reader tells of, as it would read the
 * shown text as symbols: `Meta+ArrowLeft` on macOS, `Control+ArrowLeft` on Windows and Linux, with `Shift+` before the
 * key for a shortcut with Shift.
 */
export function ariaKeyShortcutsOf(shortcut: Shortcut, platform: string): string {
  return `${platform === 'darwin' ? 'Meta' : 'Control'}+${shortcut.shift ? 'Shift+' : ''}${shortcut.key}`;
}

/**
 * Whether the key pressed is the shortcut on `platform`: its key with Cmd on macOS, or with Ctrl on Windows and Linux,
 * with Shift for a shortcut that has it and without for one that does not, and no other modifier, as Electron matches
 * an accelerator.
 */
export function isShortcut(pressed: PressedKey, shortcut: Shortcut, platform: string): boolean {
  const mac = platform === 'darwin';
  return pressed.key === shortcut.key && pressed.metaKey === mac && pressed.ctrlKey === !mac
    && !pressed.altKey && pressed.shiftKey === !!shortcut.shift;
}

/**
 * Whether a key is pressed with Cmd on macOS, or with Ctrl on Windows and Linux: a shortcut of the application, or one
 * that may be, whatever its key and the other modifiers. Not Cmd or Ctrl itself, nor another modifier, pressed first.
 */
export function isWithCmdOrCtrl(pressed: PressedKey, platform: string): boolean {
  return (platform === 'darwin' ? pressed.metaKey : pressed.ctrlKey) && !modifierKeys.includes(pressed.key);
}
