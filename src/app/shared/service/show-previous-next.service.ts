import { computed, DestroyRef, effect, inject, Service, signal } from '@angular/core';
import { bridge } from '../../../../src-shared/bridge/plm-bridge';
import { IpcParams } from '../../../../src-shared/ipc/ipc-params';
import { logged } from '../../../../src-shared/log/logged-line';
import { Logger } from '../../../../src-shared/log/logger';
import { DirectoryTreeViewDataService } from '../../directory-tree-view/directory-tree-view-data.service';
import { NestedNode } from '../../directory-tree-view/directory-tree-view.model';
import { Photo } from '../model/photo.model';
import { PhotoDataService } from './photo-data.service';
import { PhotoRevealService } from './photo-reveal.service';
import { neighborIn, ShootingOrder, shootingOrderOf } from './shooting-order';

type MenuState = IpcParams.ShowPreviousNext.UpdateMenus;

/** The files of the tree that are photos, which the tree shows with their viewers, in the folders all the way down. */
function photoFiles(nodes: readonly NestedNode[], photoOf: (path: string) => Photo | null): NestedNode[] {
  return nodes.flatMap(node => node.type === 'file'
    ? (photoOf(node.path) ? [node] : [])
    : photoFiles(node.children, photoOf));
}

/**
 * Show Photo Taken Before and Show Photo Taken After, in the Show submenu of a photo's menu (MoreOptionsMenuComponent):
 * they show the photo taken just before or just after a photo, in the sidebar and on the map at once, without changing
 * the selection.
 * TL;DR: The photos are every photo of the opened folder, with a location or without, in the order in which Select
 * Previous and Select Next go through those with a location (shootingOrderOf()): the sidebar has a row for every photo,
 * and a step goes to the next row that has a photo, by the date taken.
 * Details:
 * - The sidebar scrolls to the photo's row and lights it for a moment, as for a step of Select Previous or Select Next:
 *   only when it does not show all of the row. While the map is in full screen, which hides the sidebar, the tree shows
 *   the last row asked for once the sidebar is shown again, and the map stays in full screen, so that a person can go
 *   through the photos there.
 * - The map opens the photo's popup as a click on its marker does, when it shows the photo: one that is selected and
 *   that the chart lets through. For any other photo, such as one without a location, it closes the popup open, so
 *   that it does not show another photo than the sidebar does. Only a change of the selection or of the chart would put
 *   that photo on the map, which this leaves as they are (PhotoRevealService.revealInMapWithoutPinning()).
 * - The View menu has them too (src-main/menu/show-previous-next-menu.ts), for the photo of the popup open on the map,
 *   which the map tells this of, and for the photo that this has shown last where the map has no popup for it, until a
 *   popup opens: a person who goes through the photos with the menu's shortcut goes on past a photo without a location.
 *   They are disabled otherwise, as once the person has closed the popup.
 */
@Service()
export class ShowPreviousNextService {
  private readonly directoryTreeViewDataService = inject(DirectoryTreeViewDataService);
  private readonly photoDataService = inject(PhotoDataService);
  private readonly photoRevealService = inject(PhotoRevealService);

  private readonly order = computed<ShootingOrder>(() => {
    const photoOf = (path: string) => this.photoDataService.getPhoto(path);
    return shootingOrderOf(photoFiles(this.directoryTreeViewDataService.tree(), photoOf), photoOf);
  });

  /** The path of the photo that the View menu's items start from (see the class's comment), or null. */
  private readonly current = signal<string | null>(null);

  /** Which of the View menu's items apply. */
  private readonly menuState = computed<MenuState>(() => {
    const photoPath = this.current();
    return {
      isShowPreviousMenuEnabled: photoPath !== null && this.previousOf(photoPath) !== null,
      isShowNextMenuEnabled: photoPath !== null && this.nextOf(photoPath) !== null,
    };
  }, {
    equal: (a, b) => a.isShowPreviousMenuEnabled === b.isShowPreviousMenuEnabled && a.isShowNextMenuEnabled === b.isShowNextMenuEnabled,
  });

  constructor() {
    // From the start, which disables the items again when the page is loaded again, until a popup shows a photo.
    effect(() => {
      const menuState = this.menuState();
      bridge().menus.updateShowPreviousNext(menuState)
        .catch(error => Logger.error('Failed to update the Show Photo Taken Before and After menus.', error));
    });
    const plm = bridge();
    const unsubscribes = [
      plm.events.onShowPrevious(() => this.showNeighborOfCurrent('Show Photo Taken Before', photoPath => this.previousOf(photoPath))),
      plm.events.onShowNext(() => this.showNeighborOfCurrent('Show Photo Taken After', photoPath => this.nextOf(photoPath))),
    ];
    inject(DestroyRef).onDestroy(() => unsubscribes.forEach(unsubscribe => unsubscribe()));
  }

  /** The path of the photo taken just before the one at `photoPath`; null for the first, and for one not in the order. */
  public previousOf(photoPath: string): string | null {
    return neighborIn(this.order(), photoPath, -1);
  }

  /** The path of the photo taken just after the one at `photoPath`; null for the last, and for one not in the order. */
  public nextOf(photoPath: string): string | null {
    return neighborIn(this.order(), photoPath, 1);
  }

  /** Shows the photo at `photoPath`, a neighbor that previousOf() or nextOf() gave, in the sidebar and on the map. */
  public show(photoPath: string): void {
    const photo = this.photoDataService.getPhoto(photoPath);
    if (!photo) {
      Logger.warn(logged`Cannot show ${photoPath}, which is not a photo of the opened folder.`);
      return;
    }
    this.current.set(photoPath);
    this.photoRevealService.revealInSidebar(photo, { scroll: 'whenNotFullyShown' });
    this.photoRevealService.revealInMapWithoutPinning(photo);
  }

  /**
   * A popup of the map shows the photo, as one that has opened, or a cluster's popup whose tile of it is chosen: the
   * View menu's items start from it (LeafletMapComponent, PhotoClusterViewerComponent).
   */
  public popupShows(photo: Photo): void {
    this.current.set(photo.path);
  }

  /** The popup that showed the photo has closed: the View menu's items no longer start from it. */
  public popupClosed(photo: Photo): void {
    // Unless this has shown another photo since, which closes the popup when the map has no popup for that photo.
    if (this.current() === photo.path)
      this.current.set(null);
  }

  /** The View menu's items: nothing when they do not apply, as when the popup closed meanwhile. */
  private showNeighborOfCurrent(item: string, neighborOf: (photoPath: string) => string | null): void {
    const photoPath = this.current();
    const neighbor = photoPath === null ? null : neighborOf(photoPath);
    if (neighbor === null) {
      Logger.info(`"${item}" of the View menu does not apply, and shows nothing.`);
      return;
    }
    Logger.info(`"${item}" of the View menu shows ${neighbor}, from ${photoPath}.`);
    this.show(neighbor);
  }
}
