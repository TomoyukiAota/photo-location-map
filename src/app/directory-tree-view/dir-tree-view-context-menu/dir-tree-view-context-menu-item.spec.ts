import { Injector } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Analytics } from '../../../../src-shared/analytics/analytics';
import { tIn } from '../../../../src-shared/i18n/i18n';
import { LanguageCode } from '../../../../src-shared/i18n/languages';
import {
  selectNextShortcut,
  selectPreviousShortcut,
  shortcutText,
  showNextShortcut,
  showPreviousShortcut,
} from '../../../../src-shared/shortcut/shortcut';
import { MoreOptionsMenuItem } from '../../photo-info-viewer/more-options-menu/more-options-menu.component';
import { LatLng } from '../../shared/model/lat-lng.model';
import { Photo } from '../../shared/model/photo.model';
import { PhotoDataService } from '../../shared/service/photo-data.service';
import { PhotoRevealService } from '../../shared/service/photo-reveal.service';
import { SelectPreviousNextService } from '../../shared/service/select-previous-next.service';
import { ShowPreviousNextService } from '../../shared/service/show-previous-next.service';
import { NestedNode } from '../directory-tree-view.model';
import { DirTreeViewContextMenuData } from './dir-tree-view-context-menu-data';
import { dirTreeViewContextMenuItemsOf } from './dir-tree-view-context-menu-item';

describe('dirTreeViewContextMenuItemsOf', () => {
  // The unit tests run with the platform that they run on (test/angular/bridge-double.ts).
  const platform = process.platform;
  const withLocation = Object.assign(new Photo(), { name: 'IMG_0002.JPG', path: '/photos/IMG_0002.JPG', exif: { gpsInfo: { latLng: new LatLng(34.68, 135.19) } } });
  const withoutLocation = Object.assign(new Photo(), { name: 'drawing.png', path: '/photos/drawing.png', exif: {} });
  // The photos taken just before and after each: three that Show goes through, and two of them that Select does.
  const shown: Record<string, [string | null, string | null]> = {
    '/photos/IMG_0001.JPG': [null, '/photos/drawing.png'],
    '/photos/drawing.png': ['/photos/IMG_0001.JPG', '/photos/IMG_0002.JPG'],
    '/photos/IMG_0002.JPG': ['/photos/drawing.png', null],
  };
  const selected: Record<string, [string | null, string | null]> = {
    '/photos/IMG_0001.JPG': [null, '/photos/IMG_0002.JPG'],
    '/photos/IMG_0002.JPG': ['/photos/IMG_0001.JPG', null],
  };
  const show = vi.fn();
  const select = vi.fn();

  beforeEach(() => {
    show.mockReset();
    select.mockReset();
    TestBed.overrideProvider(ShowPreviousNextService, { useValue: {
      previousOf: (path: string) => shown[path]?.[0] ?? null, nextOf: (path: string) => shown[path]?.[1] ?? null, show,
    } });
    TestBed.overrideProvider(SelectPreviousNextService, { useValue: {
      previousOf: (path: string) => selected[path]?.[0] ?? null, nextOf: (path: string) => selected[path]?.[1] ?? null, select,
    } });
    TestBed.overrideProvider(PhotoDataService, { useValue: {
      getPhoto: (path: string) => [withLocation, withoutLocation].find(photo => photo.path === path) ?? null,
    } });
  });

  /** The menu's items, for a file or folder at `path` (a photo with a location, or without, or neither). */
  function itemsOf(type: NestedNode['type'], path: string, isSelectable: boolean, scrollToHere?: () => void): MoreOptionsMenuItem[] {
    const data: DirTreeViewContextMenuData = { node: { type, path, isSelectable } as NestedNode, scrollToHere };
    return dirTreeViewContextMenuItemsOf(data, TestBed.inject(Injector), platform);
  }
  const textsOf = (items: readonly MoreOptionsMenuItem[], language: LanguageCode = 'en') => items.map(item => tIn(language, item.textKey));
  const submenuOf = (items: readonly MoreOptionsMenuItem[], name: 'show' | 'selection') =>
    items.find(item => item.submenu?.name === name).submenu.items;
  /** An item's text, whether it can be chosen, and the shortcut that it shows. */
  const stateOf = (items: readonly MoreOptionsMenuItem[]) =>
    items.map(item => [tIn('en', item.textKey), !item.disabled, item.shortcut?.text ?? null]);

  it('has the submenus Show and Select of a photo\'s menu for a photo with a location, with their shortcuts, and items that cannot be chosen at the ends', () => {
    const items = itemsOf('file', withLocation.path, true);

    expect(textsOf(items)).toEqual(['Show', 'Select', 'Open', 'Open Folder']);
    expect(textsOf(items, 'ja')).toEqual(['表示', '選択', '開く', 'フォルダーを開く']);
    expect(stateOf(submenuOf(items, 'show'))).toEqual([
      ['In Map', true, null],
      ['Photo Taken Before', true, shortcutText(showPreviousShortcut, platform)],
      ['Photo Taken After', false, shortcutText(showNextShortcut, platform)],
    ]);
    expect(stateOf(submenuOf(items, 'selection'))).toEqual([
      ['Only This', true, null],
      ['Photo Taken Before', true, shortcutText(selectPreviousShortcut, platform)],
      ['Photo Taken After', false, shortcutText(selectNextShortcut, platform)],
    ]);
  });

  it('has Show without In Map for a photo without a location, and neither submenu for a file that is not a photo', () => {
    const items = itemsOf('file', withoutLocation.path, false);

    expect(textsOf(items)).toEqual(['Show', 'Open', 'Open Folder']);
    expect(stateOf(submenuOf(items, 'show'))).toEqual([
      ['Photo Taken Before', true, shortcutText(showPreviousShortcut, platform)],
      ['Photo Taken After', true, shortcutText(showNextShortcut, platform)],
    ]);
    expect(textsOf(itemsOf('file', '/photos/IMG_0001.MOV', false))).toEqual(['Open', 'Open Folder']);
  });

  it('has Select Only This of its own for a folder, which names the folder in a language that does', () => {
    expect(textsOf(itemsOf('directory', '/photos', true))).toEqual(['Select Only This', 'Open', 'Open Folder']);
    expect(textsOf(itemsOf('directory', '/photos', true), 'ja')).toEqual(['このフォルダーのみを選択', '開く', 'フォルダーを開く']);
    expect(textsOf(itemsOf('directory', '/photos', false))).toEqual(['Open', 'Open Folder']);
  });

  it('does what the items of the submenus say, for the menu\'s photo, and tells the analytics how each was chosen', () => {
    const revealInMap = vi.spyOn(TestBed.inject(PhotoRevealService), 'revealInMap').mockImplementation(() => undefined);
    const trackEvent = vi.spyOn(Analytics, 'trackEvent');
    try {
      const items = itemsOf('file', withLocation.path, true);
      const [inMap, showBefore] = submenuOf(items, 'show');
      const [, selectBefore, selectAfter] = submenuOf(items, 'selection');

      inMap.choose('click');
      showBefore.choose('shortcut');
      selectBefore.choose('click');
      // Cannot be chosen: nothing comes after the last photo.
      selectAfter.choose('shortcut');

      expect(revealInMap).toHaveBeenCalledExactlyOnceWith(withLocation);
      expect(show.mock.calls).toEqual([['/photos/drawing.png']]);
      expect(select.mock.calls).toEqual([['/photos/IMG_0001.JPG']]);
      expect(trackEvent.mock.calls).toEqual([
        ['Directory Tree View', '[Tree View] [Ctx Menu] Show in Map'],
        ['Directory Tree View', '[Tree View] [Ctx Menu] Pressed Shortcut of Show Photo Taken Before'],
        ['Directory Tree View', '[Tree View] [Ctx Menu] Select Photo Taken Before'],
      ]);
    } finally {
      trackEvent.mockRestore();
    }
  });

  it('has Scroll to Here first in the menu of a row kept at the top of the tree, and nowhere else', () => {
    const scrollToHere = vi.fn();
    const items = itemsOf('directory', '/photos', true, scrollToHere);

    expect(textsOf(items)).toEqual(['Scroll to Here', 'Select Only This', 'Open', 'Open Folder']);
    expect(textsOf(items, 'ja')).toEqual(['このフォルダーまでスクロール', 'このフォルダーのみを選択', '開く', 'フォルダーを開く']);
    expect(textsOf(itemsOf('directory', '/photos', true))).not.toContain('Scroll to Here');
    items[0].choose('click');
    expect(scrollToHere).toHaveBeenCalledTimes(1);
  });
});
