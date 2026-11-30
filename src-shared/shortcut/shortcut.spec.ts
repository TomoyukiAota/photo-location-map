import {
  acceleratorOf,
  ariaKeyShortcutsOf,
  isShortcut,
  isWithCmdOrCtrl,
  PressedKey,
  selectNextShortcut,
  selectPreviousShortcut,
  shortcutText,
  showNextShortcut,
  showPreviousShortcut,
} from './shortcut.js';

/** A key pressed with the modifiers given, and no others. */
function pressed(key: string, modifiers: Partial<Omit<PressedKey, 'key'>> = {}): PressedKey {
  return { key, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, ...modifiers };
}

describe('Shortcut', () => {
  it('gives Electron Show Photo Taken Before and After as CmdOrCtrl with the arrows, and Select\'s with Shift too', () => {
    expect(acceleratorOf(showPreviousShortcut)).toBe('CmdOrCtrl+Left');
    expect(acceleratorOf(showNextShortcut)).toBe('CmdOrCtrl+Right');
    expect(acceleratorOf(selectPreviousShortcut)).toBe('CmdOrCtrl+Shift+Left');
    expect(acceleratorOf(selectNextShortcut)).toBe('CmdOrCtrl+Shift+Right');
  });

  it('is shown with ⌘ and ⇧ on macOS, and with the names of Ctrl and Shift on Windows and Linux', () => {
    expect(shortcutText(showPreviousShortcut, 'darwin')).toBe('⌘←');
    expect(shortcutText(showNextShortcut, 'darwin')).toBe('⌘→');
    expect(shortcutText(selectPreviousShortcut, 'darwin')).toBe('⇧⌘←');
    expect(shortcutText(selectNextShortcut, 'darwin')).toBe('⇧⌘→');
    for (const platform of ['win32', 'linux']) {
      expect(shortcutText(showPreviousShortcut, platform)).toBe('Ctrl+←');
      expect(shortcutText(showNextShortcut, platform)).toBe('Ctrl+→');
      expect(shortcutText(selectPreviousShortcut, platform)).toBe('Ctrl+Shift+←');
      expect(shortcutText(selectNextShortcut, platform)).toBe('Ctrl+Shift+→');
    }
  });

  it('is told to a screen reader by the keys\' names', () => {
    expect(ariaKeyShortcutsOf(showNextShortcut, 'darwin')).toBe('Meta+ArrowRight');
    expect(ariaKeyShortcutsOf(showNextShortcut, 'win32')).toBe('Control+ArrowRight');
    expect(ariaKeyShortcutsOf(selectNextShortcut, 'darwin')).toBe('Meta+Shift+ArrowRight');
    expect(ariaKeyShortcutsOf(selectNextShortcut, 'win32')).toBe('Control+Shift+ArrowRight');
  });

  it('is pressed with Cmd on macOS, and with Ctrl on Windows and Linux, with Shift where it has Shift, and no other modifier', () => {
    expect(isShortcut(pressed('ArrowRight', { metaKey: true }), showNextShortcut, 'darwin')).toBe(true);
    expect(isShortcut(pressed('ArrowRight', { ctrlKey: true }), showNextShortcut, 'darwin')).toBe(false);
    expect(isShortcut(pressed('ArrowRight', { metaKey: true, shiftKey: true }), showNextShortcut, 'darwin')).toBe(false);
    expect(isShortcut(pressed('ArrowRight', { metaKey: true, ctrlKey: true }), showNextShortcut, 'darwin')).toBe(false);
    expect(isShortcut(pressed('ArrowRight'), showNextShortcut, 'darwin')).toBe(false);
    expect(isShortcut(pressed('ArrowLeft', { metaKey: true }), showNextShortcut, 'darwin')).toBe(false);
    expect(isShortcut(pressed('ArrowRight', { metaKey: true, shiftKey: true }), selectNextShortcut, 'darwin')).toBe(true);
    expect(isShortcut(pressed('ArrowRight', { metaKey: true }), selectNextShortcut, 'darwin')).toBe(false);
    expect(isShortcut(pressed('ArrowRight', { metaKey: true, shiftKey: true, altKey: true }), selectNextShortcut, 'darwin')).toBe(false);
    for (const platform of ['win32', 'linux']) {
      expect(isShortcut(pressed('ArrowLeft', { ctrlKey: true }), showPreviousShortcut, platform)).toBe(true);
      expect(isShortcut(pressed('ArrowLeft', { metaKey: true }), showPreviousShortcut, platform)).toBe(false);
      expect(isShortcut(pressed('ArrowLeft', { ctrlKey: true, altKey: true }), showPreviousShortcut, platform)).toBe(false);
      expect(isShortcut(pressed('ArrowLeft', { ctrlKey: true, shiftKey: true }), selectPreviousShortcut, platform)).toBe(true);
      expect(isShortcut(pressed('ArrowLeft', { ctrlKey: true }), selectPreviousShortcut, platform)).toBe(false);
    }
  });

  it('tells a key pressed with Cmd or Ctrl, whatever the key and the other modifiers, from the modifiers pressed first', () => {
    expect(isWithCmdOrCtrl(pressed('z', { metaKey: true }), 'darwin')).toBe(true);
    expect(isWithCmdOrCtrl(pressed('f', { metaKey: true, ctrlKey: true }), 'darwin')).toBe(true);
    expect(isWithCmdOrCtrl(pressed('z', { ctrlKey: true }), 'darwin')).toBe(false);
    expect(isWithCmdOrCtrl(pressed('Meta', { metaKey: true }), 'darwin')).toBe(false);
    expect(isWithCmdOrCtrl(pressed('Shift', { metaKey: true, shiftKey: true }), 'darwin')).toBe(false);
    expect(isWithCmdOrCtrl(pressed('y', { ctrlKey: true }), 'win32')).toBe(true);
    expect(isWithCmdOrCtrl(pressed('I', { ctrlKey: true, shiftKey: true }), 'linux')).toBe(true);
    expect(isWithCmdOrCtrl(pressed('Control', { ctrlKey: true }), 'win32')).toBe(false);
    expect(isWithCmdOrCtrl(pressed('ArrowRight'), 'win32')).toBe(false);
  });
});
