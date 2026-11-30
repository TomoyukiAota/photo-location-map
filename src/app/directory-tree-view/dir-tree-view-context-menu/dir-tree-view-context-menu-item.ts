import { Injector } from '@angular/core';
import { Analytics } from '../../../../src-shared/analytics/analytics';
import {
  selectNextShortcut,
  selectPreviousShortcut,
  Shortcut,
  showNextShortcut,
  showPreviousShortcut,
} from '../../../../src-shared/shortcut/shortcut';
import {
  ChosenWith,
  menuShortcutOf,
  MoreOptionsMenuItem,
} from '../../photo-info-viewer/more-options-menu/more-options-menu.component';
import { Photo } from '../../shared/model/photo.model';
import { openContainingFolder, openWithAssociatedApp } from '../../shared/open-with-os';
import { PhotoDataService } from '../../shared/service/photo-data.service';
import { PhotoRevealService } from '../../shared/service/photo-reveal.service';
import { SelectPreviousNextService } from '../../shared/service/select-previous-next.service';
import { ShowPreviousNextService } from '../../shared/service/show-previous-next.service';
import { DirTreeViewContextMenuData as ContextMenuData } from './dir-tree-view-context-menu-data';
import { dirTreeViewContextMenuLogger as contextMenuLogger } from './dir-tree-view-context-menu-logger';

/**
 * The items of the menu of the list of folders, for the file or folder that it is opened on, with the services of the
 * application from `injector`, and the shortcuts as `platform` (process.platform) shows them.
 * TL;DR: A photo's row has the submenus Show and Select of a photo's More Options menu, with the same items and texts
 * (MoreOptionsMenuComponent); a folder's row has Select Only This of its own.
 * Details:
 * - Show has In Map for a photo with a location, and Photo Taken Before and After for every photo, which show the photo
 *   taken before or after it (ShowPreviousNextService). Select, for a photo with a location, has Only This, and Photo
 *   Taken Before and After, which select it (SelectPreviousNextService). Where no photo was taken before or after,
 *   the item is shown and cannot be chosen.
 * - Their shortcuts are shown beside them, and choose them for the menu's photo while the menu is open
 *   (TakesShortcutsDirective), as in a photo's More Options menu.
 * - A folder's Select Only This stays an item of the menu: a submenu would hold it alone. Japanese names what it
 *   selects, "このフォルダーのみを選択", as the photo's Select submenu has "このファイルのみ".
 * - The menu of a row kept at the top of the tree, whose own row is out of sight (DirTreeViewStickyRowsComponent), has
 *   Scroll to Here first.
 */
export function dirTreeViewContextMenuItemsOf(data: ContextMenuData, injector: Injector, platform: string): MoreOptionsMenuItem[] {
  const items: MoreOptionsMenuItem[] = [];
  if (data.scrollToHere)
    items.push({ textKey: 'directoryTree.contextMenu.scrollToHere', choose: () => data.scrollToHere() });
  const { node } = data;
  const photo = node.type === 'file' ? injector.get(PhotoDataService).getPhoto(node.path) : null;
  if (photo) {
    items.push({ textKey: 'photoInfo.menu.show', submenu: { name: 'show', items: showItemsOf(photo, injector, platform) } });
    if (node.isSelectable)
      items.push({ textKey: 'photoInfo.menu.selection', submenu: { name: 'selection', items: selectionItemsOf(photo, injector, platform) } });
  } else if (node.type === 'directory' && node.isSelectable) {
    items.push({ textKey: 'directoryTree.contextMenu.selectOnlyThisFolder', choose: () => selectOnlyThis(node.path) });
  }
  items.push({ textKey: 'directoryTree.contextMenu.open', choose: () => open(node.path) });
  items.push({ textKey: 'directoryTree.contextMenu.openFolder', choose: () => openFolder(node.path) });
  return items;
}

function showItemsOf(photo: Photo, injector: Injector, platform: string): MoreOptionsMenuItem[] {
  const service = injector.get(ShowPreviousNextService);
  const show = (photoPath: string) => service.show(photoPath);
  return [
    ...(photo.hasGpsInfo ? [{ textKey: 'photoInfo.menu.revealInMap', choose: () => revealInMap(photo, injector) } as const] : []),
    neighborItem('photoInfo.menu.showPrevious', 'Show Photo Taken Before', showPreviousShortcut, photo, service.previousOf(photo.path), show, platform),
    neighborItem('photoInfo.menu.showNext', 'Show Photo Taken After', showNextShortcut, photo, service.nextOf(photo.path), show, platform),
  ];
}

function selectionItemsOf(photo: Photo, injector: Injector, platform: string): MoreOptionsMenuItem[] {
  const service = injector.get(SelectPreviousNextService);
  const select = (photoPath: string) => service.select(photoPath);
  return [
    { textKey: 'photoInfo.menu.selectOnlyThis', choose: () => selectOnlyThis(photo.path) },
    neighborItem('photoInfo.menu.selectPrevious', 'Select Photo Taken Before', selectPreviousShortcut, photo, service.previousOf(photo.path), select, platform),
    neighborItem('photoInfo.menu.selectNext', 'Select Photo Taken After', selectNextShortcut, photo, service.nextOf(photo.path), select, platform),
  ];
}

/**
 * An item that goes to the photo taken just before or just after the menu's photo, `neighbor`, which `goTo` shows or
 * selects; one that cannot be chosen where there is none. `name` is the item's name in the log and the analytics.
 */
function neighborItem(textKey: MoreOptionsMenuItem['textKey'], name: string, shortcut: Shortcut, photo: Photo,
                      neighbor: string | null, goTo: (photoPath: string) => void, platform: string): MoreOptionsMenuItem {
  return {
    textKey,
    disabled: neighbor === null,
    shortcut: menuShortcutOf(shortcut, platform),
    choose: (chosenWith: ChosenWith) => {
      if (neighbor === null)
        return;
      const pressed = chosenWith === 'shortcut' ? 'Pressed Shortcut of ' : '';
      contextMenuLogger.info(`${pressed}${name} for "${photo.path}", which goes to "${neighbor}"`);
      Analytics.trackEvent('Directory Tree View', `[Tree View] [Ctx Menu] ${pressed}${name}`);
      goTo(neighbor);
    },
  };
}

function open(path: string) {
  contextMenuLogger.info(`Open "${path}"`);
  Analytics.trackEvent('Directory Tree View', `[Tree View] [Ctx Menu] Open`);
  openWithAssociatedApp(path);
}

function openFolder(path: string) {
  contextMenuLogger.info(`Open the containing folder of "${path}"`);
  Analytics.trackEvent('Directory Tree View', `[Tree View] [Ctx Menu] Open Folder`);
  openContainingFolder(path);
}

function revealInMap(photo: Photo, injector: Injector) {
  contextMenuLogger.info(`Show in Map for "${photo.path}"`);
  Analytics.trackEvent('Directory Tree View', `[Tree View] [Ctx Menu] Show in Map`);
  injector.get(PhotoRevealService).revealInMap(photo);
}

function selectOnlyThis(path: string) {
  contextMenuLogger.info(`Select Only This for "${path}"`);
  Analytics.trackEvent('Directory Tree View', `[Tree View] [Ctx Menu] Select Only This`);
  window.plmInternalRenderer.photoSelection.selectOnlyThis(path);
}
