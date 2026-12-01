import assert from 'assert';
import type { BaseWindow, KeyboardEvent, MenuItem } from 'electron';
import { t } from '../../../src-shared/i18n/i18n.js';
import { keepAppKitFullScreenItemOut, toggleFullScreenMenuItemTemplate } from '../../../src-main/menu/toggle-full-screen.js';

/** A window that records the calls to its full screen, which it enters and leaves at once. */
class WindowDouble {
  public readonly calls: boolean[] = [];
  public fullScreen = false;
  public isFullScreen(): boolean { return this.fullScreen; }
  public setFullScreen(flag: boolean): void {
    this.calls.push(flag);
    this.fullScreen = flag;
  }
}

describe('View > Toggle Full Screen', () => {
  for (const platform of ['win32', 'linux'] as const) {
    it(`is Electron's togglefullscreen role on ${platform}`, () => {
      assert.deepStrictEqual(toggleFullScreenMenuItemTemplate(platform), { role: 'togglefullscreen', label: t('menu.view.toggleFullScreen') });
    });
  }

  it('is an item of the app\'s own on macOS, whose action AppKit does not copy, with the role\'s key', () => {
    const item = toggleFullScreenMenuItemTemplate('darwin');
    assert.strictEqual(item.role, undefined);
    assert.deepStrictEqual([item.label, item.accelerator], [t('menu.view.toggleFullScreen'), 'Control+Command+F']);
  });

  it('puts the focused window in full screen and takes it out on macOS, as the role does elsewhere', () => {
    const click = toggleFullScreenMenuItemTemplate('darwin').click!;
    const window = new WindowDouble();
    const clickWith = (focused: WindowDouble | undefined) => click({} as MenuItem, focused as unknown as BaseWindow | undefined, {} as KeyboardEvent);

    clickWith(window);
    clickWith(window);
    assert.deepStrictEqual(window.calls, [true, false]);
    // No window has the focus: nothing to do.
    clickWith(undefined);
    assert.deepStrictEqual(window.calls, [true, false]);
  });

  it('keeps AppKit from adding its own full-screen item on macOS only', () => {
    for (const [platform, expected] of [['darwin', [{ NSFullScreenMenuItemEverywhere: false }]], ['win32', []], ['linux', []]] as const) {
      const registered: Record<string, string | boolean | number>[] = [];
      keepAppKitFullScreenItemOut(platform, { registerDefaults: defaults => registered.push(defaults) });
      assert.deepStrictEqual(registered, expected, platform);
    }
  });
});
