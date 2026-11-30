import { computed, effect, inject, Service } from '@angular/core';
import { bridge } from '../../../../src-shared/bridge/plm-bridge';
import { IpcParams } from '../../../../src-shared/ipc/ipc-params';
import { Logger } from '../../../../src-shared/log/logger';
import { DirectoryTreeViewDataService } from '../../directory-tree-view/directory-tree-view-data.service';
import { DirectoryTreeViewSelectionService } from '../../directory-tree-view/directory-tree-view-selection.service';
import { NestedNode } from '../../directory-tree-view/directory-tree-view.model';
import { PhotoDataService } from './photo-data.service';
import { PhotoRevealService } from './photo-reveal.service';
import { SelectedPhotoService } from './selected-photo.service';
import { neighborIn, ShootingOrder, shootingOrderOf } from './shooting-order';

type MenuState = IpcParams.PhotoSelection.UpdateSelectPreviousNextMenus;

/** The files that can be selected in the tree, those of photos with location data, in the folders all the way down. */
function selectableFiles(nodes: readonly NestedNode[]): NestedNode[] {
  return nodes.flatMap(node => node.type === 'file'
    ? (node.isSelectable ? [node] : [])
    : selectableFiles(node.children));
}

/**
 * Select Previous and Select Next: they select only the photo taken just before or just after a photo, as Select
 * Only This does for the photo itself, in a photo's menu (MoreOptionsMenuComponent) and, for the one selected photo,
 * in the Selection menu (src-main/menu/selection-menu.ts). Both menus show them as "Photo Taken Before" and "Photo
 * Taken After", which say by what order they go: "Select Previous" told a person neither that nor what it selects.
 * TL;DR: The photos are those that can be selected, which have location data, in the folder tree's order "By Date
 * Taken", ascending, over the whole opened folder (shootingOrderOf()). There is no photo before the first or after the
 * last.
 * Details: The order is made from the tree that the folder opened with, once it is needed, and kept until another
 * folder opens. The selected photo's row of the tree is shown, as Show in Sidebar shows a row, but the sidebar scrolls
 * to it only when it does not show all of it: a step to the next row moves the sidebar only when the row would be out
 * of sight. Show Photo Taken Before and After go through every photo in the same order, without selecting them
 * (ShowPreviousNextService).
 */
@Service()
export class SelectPreviousNextService {
  private readonly directoryTreeViewDataService = inject(DirectoryTreeViewDataService);
  private readonly directoryTreeViewSelectionService = inject(DirectoryTreeViewSelectionService);
  private readonly photoDataService = inject(PhotoDataService);
  private readonly photoRevealService = inject(PhotoRevealService);
  private readonly selectedPhotoService = inject(SelectedPhotoService);

  private readonly order = computed<ShootingOrder>(() => shootingOrderOf(
    selectableFiles(this.directoryTreeViewDataService.tree()), path => this.photoDataService.getPhoto(path)));

  /** The path of the one selected photo, which the Selection menu's items act on; null when none or several are. */
  private readonly onlySelectedPhotoPath = computed<string | null>(() => {
    const selectedPhotos = this.selectedPhotoService.selectedPhotos();
    return selectedPhotos.length === 1 ? selectedPhotos[0].path : null;
  });

  /** Which of the Selection menu's items apply. The order is made only once a single photo is selected. */
  private readonly menuState = computed<MenuState>(() => {
    const photoPath = this.onlySelectedPhotoPath();
    return {
      isSelectPreviousMenuEnabled: photoPath !== null && this.previousOf(photoPath) !== null,
      isSelectNextMenuEnabled: photoPath !== null && this.nextOf(photoPath) !== null,
    };
  }, {
    equal: (a, b) => a.isSelectPreviousMenuEnabled === b.isSelectPreviousMenuEnabled
      && a.isSelectNextMenuEnabled === b.isSelectNextMenuEnabled,
  });

  constructor() {
    // From the start, which disables the items again when the page is loaded again, until a single photo is selected.
    effect(() => {
      const menuState = this.menuState();
      bridge().menus.updateSelectPreviousNext(menuState)
        .catch(error => Logger.error('Failed to update the Select Previous and Select Next menus.', error));
    });
  }

  /** The path of the photo taken just before the one at `photoPath`; null for the first, and for one not in the order. */
  public previousOf(photoPath: string): string | null {
    return this.neighborOf(photoPath, -1);
  }

  /** The path of the photo taken just after the one at `photoPath`; null for the last, and for one not in the order. */
  public nextOf(photoPath: string): string | null {
    return this.neighborOf(photoPath, 1);
  }

  /**
   * Selects only the photo at `photoPath`, a neighbor that previousOf() or nextOf() gave, as Select Only This does,
   * and shows its row of the folder tree, highlighted for a moment.
   */
  public select(photoPath: string): void {
    this.directoryTreeViewSelectionService.select([photoPath]);
    const photo = this.photoDataService.getPhoto(photoPath);
    if (photo)
      this.photoRevealService.revealInSidebar(photo, { scroll: 'whenNotFullyShown' });
  }

  /**
   * The Selection menu's Photo Taken Before: nothing when it does not apply, as when the selection changed meanwhile.
   */
  public selectPreviousOfSelectedPhoto(): void {
    this.selectNeighborOfSelectedPhoto('Photo Taken Before', photoPath => this.previousOf(photoPath));
  }

  /**
   * The Selection menu's Photo Taken After: nothing when it does not apply, as when the selection changed meanwhile.
   */
  public selectNextOfSelectedPhoto(): void {
    this.selectNeighborOfSelectedPhoto('Photo Taken After', photoPath => this.nextOf(photoPath));
  }

  private selectNeighborOfSelectedPhoto(item: string, neighborOf: (photoPath: string) => string | null): void {
    const photoPath = this.onlySelectedPhotoPath();
    const neighbor = photoPath === null ? null : neighborOf(photoPath);
    if (neighbor === null) {
      Logger.info(`"${item}" of the Selection menu does not apply to the selection, which stays as it is.`);
      return;
    }
    Logger.info(`"${item}" of the Selection menu selects ${neighbor}, from ${photoPath}.`);
    this.select(neighbor);
  }

  private neighborOf(photoPath: string, offset: -1 | 1): string | null {
    return neighborIn(this.order(), photoPath, offset);
  }
}
