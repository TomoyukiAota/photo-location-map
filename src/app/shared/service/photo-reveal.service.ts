import { inject, Service } from '@angular/core';
import { Subject } from 'rxjs';
import { DateTimeTakenChartConfigService } from '../../date-time-taken-chart/config/date-time-taken-chart-config.service';
import { DirectoryTreeViewSelectionService } from '../../directory-tree-view/directory-tree-view-selection.service';
import { Photo } from '../model/photo.model';
import { PinnedPhotoService } from './pinned-photo.service';
import { SelectedPhotoService } from './selected-photo.service';

/**
 * When the sidebar scrolls to a photo's row: always, to have the row in its middle, or only when it does not show all
 * of the row, as for a step of Select Previous or Select Next from a row to the next.
 */
export type SidebarRevealScroll = 'always' | 'whenNotFullyShown';

/** A request to show a photo's row of the folder tree, highlighted for a moment (DirectoryTreeViewComponent). */
export interface SidebarRevealRequest {
  readonly photo: Photo;
  readonly scroll: SidebarRevealScroll;
}

/**
 * How the map goes to a photo's popup: to have it in the middle of the map, as Show in Map does, or as a click on the
 * photo's marker opens it, which leaves the map where it is when the marker is in view and not in a cluster, as for a
 * step of Show Photo Taken Before or After from a photo to the next.
 */
export type MapRevealMove = 'toMiddle' | 'asClick';

/** A request to show a photo's marker with its popup open (LeafletMapComponent). */
export interface MapRevealRequest {
  readonly photo: Photo;
  readonly move: MapRevealMove;
}

/**
 * Shows a photo in the other part of the window: on the map, for its row of the folder tree ("Show in Map"), and in
 * the folder tree, for its popup on the map ("Show in Sidebar") and for the photo that Select Previous or Select Next
 * selects; and in both, for the photo that Show Photo Taken Before or After goes to (ShowPreviousNextService). The map
 * and the tree each handle their requests, which are events, as the requests of the selection are: each is handled
 * when it is made, and both exist from the start, so that no request is missed.
 * TL;DR: The item names "Show in Map" and "Show in Sidebar", once "Reveal in Map" and "Reveal in Sidebar", are the
 * user's; reveal is what the code calls showing a photo where it is, in the tree and on the map.
 * Details: The analytics and the log name the items as they are shown, as for Select Previous and Select Next.
 */
@Service()
export class PhotoRevealService {
  private readonly chartConfigService = inject(DateTimeTakenChartConfigService);
  private readonly directoryTreeViewSelectionService = inject(DirectoryTreeViewSelectionService);
  private readonly pinnedPhotoService = inject(PinnedPhotoService);
  private readonly selectedPhotoService = inject(SelectedPhotoService);

  /**
   * Requests to show a photo's marker, with its popup open, as a click on the marker does. The photo is pinned by
   * then, and the map shows it once it has rendered the pinned photos (LeafletMapComponent).
   */
  public readonly revealInMapRequested = new Subject<MapRevealRequest>();

  /**
   * Requests to close the popup open on the map, and to forget a photo that the map was to reveal: for a photo that the
   * map does not show, which Show Photo Taken Before or After goes to (revealInMapWithoutPinning()).
   */
  public readonly mapPopupCloseRequested = new Subject<void>();

  /** Requests to show a photo's row of the folder tree, highlighted for a moment (DirectoryTreeViewComponent). */
  public readonly revealInSidebarRequested = new Subject<SidebarRevealRequest>();

  /**
   * Shows the photo on the map, with its popup open. A photo that the map does not show is put on the map first:
   * - one that is not selected is selected too, keeping the others, as a click on its checkbox would, so that Undo
   *   in the Selection menu takes it off again;
   * - one that is selected but left out by the chart, by its zoom or by its menu's checkbox for the photos without a
   *   shooting time, is shown by resetting the chart's zoom, as its Reset Zoom button does.
   */
  public revealInMap(photo: Photo): void {
    const isPinned = this.pinnedPhotoService.pinnedPhotos().some(pinned => pinned.path === photo.path);
    if (!isPinned) {
      const isSelected = this.selectedPhotoService.selectedPhotos().some(selected => selected.path === photo.path);
      if (isSelected)
        this.chartConfigService.resetZoomFromOutside();
      else
        this.directoryTreeViewSelectionService.add(photo.path);
    }
    this.revealInMapRequested.next({ photo, move: 'toMiddle' });
  }

  /**
   * Shows the photo on the map as the map is: with its popup open, as a click on its marker opens it, when the map
   * shows the photo; with no popup open when it does not, as for a photo without a location, one that is not selected,
   * and one that the chart leaves out. Neither the selection nor the chart changes, unlike revealInMap().
   */
  public revealInMapWithoutPinning(photo: Photo): void {
    if (this.pinnedPhotoService.pinnedPhotos().some(pinned => pinned.path === photo.path))
      this.revealInMapRequested.next({ photo, move: 'asClick' });
    else
      this.mapPopupCloseRequested.next();
  }

  /**
   * Shows the photo's row of the folder tree, without changing the selection: the sidebar scrolls to have the row in
   * its middle, unless `scroll` is 'whenNotFullyShown' and the sidebar shows all of the row.
   */
  public revealInSidebar(photo: Photo, { scroll = 'always' }: { scroll?: SidebarRevealScroll } = {}): void {
    this.revealInSidebarRequested.next({ photo, scroll });
  }
}
