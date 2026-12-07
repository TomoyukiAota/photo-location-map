import { afterRenderEffect, Component, computed, ElementRef, inject, input, linkedSignal, untracked, viewChild, viewChildren } from '@angular/core';
import { t } from '../../../src-shared/i18n/i18n';
import { compareNames } from '../directory-tree-view/dir-tree-view-sort/dir-tree-view-sort-comparison';
import { PhotoInfoViewerComponent } from '../photo-info-viewer/photo-info-viewer.component';
import { NearViewDirective } from '../shared/near-view/near-view.directive';
import { Photo } from '../shared/model/photo.model';
import { comparePaths } from '../shared/service/shooting-order';
import { ShowPreviousNextService } from '../shared/service/show-previous-next.service';

/**
 * The photos in the order of their shooting times, then those without one by their names.
 * TL;DR: Photos taken at the same time, as those of a burst, are by name, then by path, as Show Photo Taken Before and
 * After go through them (shootingOrderOf()), so that a step goes from one tile to the next.
 * Details: A photo without a shooting time comes last here, whereas that order puts it at its file's modified time,
 * which a photo does not know.
 */
export function sortByShootingTime(photos: readonly Photo[]): Photo[] {
  const dateAvailablePhotos = photos.filter(photo => !!photo?.exif?.dateTimeOriginal?.moment);
  const dateUnavailablePhotos = photos.filter(photo => !photo?.exif?.dateTimeOriginal?.moment);
  dateAvailablePhotos.sort((a, b) => a.exif.dateTimeOriginal.moment.diff(b.exif.dateTimeOriginal.moment)
    || compareNames(a.name, b.name) || comparePaths(a.path, b.path));
  dateUnavailablePhotos.sort((a, b) => a?.name?.localeCompare?.(b?.name));
  return [...dateAvailablePhotos, ...dateUnavailablePhotos];
}

/** The tiles in a row, as the styles lay them out (photo-cluster-viewer.component.scss). */
const tilesPerRow = 3;

/**
 * The texts of the viewer. The name of the tiles' list box is the heading of the picker of overlapping photos, which
 * offers the photos of one place to choose from too: no text more to translate. Read once, as the language does not
 * change while the application runs (src-shared/i18n/i18n.ts).
 */
const viewerTexts = {
  tiles: t('map.chooseOverlappingPhoto'),
} as const;

/**
 * What a screen reader says of the tile of each photo, which shows no name: the photo's name, or its path where another
 * photo of the cluster has the same name, as the picker of overlapping photos tells them apart, and the shooting time,
 * as the tile shows it.
 */
function tileNamesOf(photos: readonly Photo[]): ReadonlyMap<Photo, string> {
  const names = new Set<string>();
  const repeatedNames = new Set<string>();
  for (const photo of photos) {
    if (names.has(photo.name))
      repeatedNames.add(photo.name);
    names.add(photo.name);
  }
  return new Map(photos.map(photo => {
    const name = repeatedNames.has(photo.name) ? photo.path : photo.name;
    const dateTime = photo.exif?.dateTimeOriginal?.toDateTimeString({ dayOfWeek: true });
    return [photo, dateTime ? `${name} ${dateTime}` : name];
  }));
}

/**
 * The photos of a cluster of the map that cannot be split, as they were taken at one place: a tile for each photo,
 * and the information of the photo whose tile is chosen, the first one at first, or the one that the map reveals.
 * The map makes this component for the cluster's popup (src/app/map/leaflet-map/leaflet-content.service.ts), and
 * keeps it for the popup to show again.
 * TL;DR: The tiles are a list box, which the keyboard reaches with Tab and goes through with the arrows, and whose
 * options a screen reader hears by their photos' names and shooting times, the chosen one as selected.
 * Details:
 * - Each tile is an option whose name is its photo's (tileNamesOf()). What the tile holds, the thumbnail and the date and
 *   time, is hidden from screen readers (photo-info-viewer.component.html): Chromium keeps the content of an option in
 *   its accessibility tree, as an image and texts under the option.
 * - Only the chosen tile is in the order of Tab (tabindex 0, the others -1), so that a cluster of thousands of photos is
 *   one stop of Tab, as a list box of the WAI-ARIA Authoring Practices is; the arrows go from tile to tile, and choose
 *   the tile that they come to (onTilesKeydown()).
 * - A tile costs three bindings more, and no element or listener: the names are made once for the photos, and the keys
 *   have one listener for all the tiles. CDK's list box, which the list of languages has, would add a directive with two
 *   listeners to each tile, and its keys go in one direction only, where the tiles are laid out in rows
 *   (docs/tasks/20261201_cluster-tiles-keyboard/STATUS.md).
 * - The map gives the focus to the chosen tile when the popup opens from a click or Enter on the cluster, and Escape
 *   closes the popup (dismiss), as in the picker of overlapping photos.
 */
@Component({
  selector: 'app-photo-cluster-viewer',
  template: `
    <div #tiles class="photo-cluster-viewer-left-pane"
         role="listbox"
         [attr.aria-label]="texts.tiles"
         (keydown)="onTilesKeydown($event)">
      @for (photo of sortedPhotos(); track photo.path) {
        <!-- appNearView: a tile has its photo's thumbnail made once it comes near what the tiles show. -->
        <app-photo-info-viewer #tile
                               appNearView
                               class="photo-cluster-viewer-tile"
                               place="leaflet-map-tile"
                               role="option"
                               [class.selected-tile]="photo === selectedPhoto()"
                               [attr.aria-selected]="photo === selectedPhoto()"
                               [attr.tabindex]="photo === selectedPhoto() ? 0 : -1"
                               [attr.aria-label]="tileNames().get(photo)"
                               [photo]="photo"
                               (click)="choose(photo)" />
      }
    </div>
    <div class="photo-cluster-viewer-right-pane">
      <!--
        A component of its own for each photo: one that went on to show another photo would turn its thumbnail from
        how far the previous photo's was turned, and show the previous image until the next one is loaded.
      -->
      @for (photo of [selectedPhoto()]; track photo?.path) {
        <app-photo-info-viewer place="leaflet-map-popup" [photo]="photo" />
      }
    </div>
  `,
  styleUrl: './photo-cluster-viewer.component.scss',
  imports: [PhotoInfoViewerComponent, NearViewDirective],
  host: {
    'class': 'photo-cluster-viewer-root',
    '(keydown.escape)': 'onEscape($event)',
  },
})
export class PhotoClusterViewerComponent {
  public readonly photos = input.required<readonly Photo[]>();
  /** The photo whose tile is chosen when the viewer gets its photos, as the map gives for a photo that it reveals. */
  public readonly chosenPhoto = input<Photo | null>(null);
  /**
   * Closes the popup, for Escape, which the map gives: Leaflet closes a popup with Escape only while the map's own
   * element has the focus, not one of the popup's.
   */
  public readonly dismiss = input<() => void>(() => undefined);

  protected readonly texts = viewerTexts;
  protected readonly sortedPhotos = computed(() => sortByShootingTime(this.photos()));
  /** The photo whose tile is chosen: the one given, or the first one, whenever the viewer gets its photos. */
  protected readonly selectedPhoto = linkedSignal(() => {
    const sortedPhotos = this.sortedPhotos();
    const chosenPhotoPath = this.chosenPhoto()?.path;
    return sortedPhotos.find(photo => photo.path === chosenPhotoPath) ?? sortedPhotos[0];
  });
  /** The photo whose tile is chosen, which the popup shows beside the tiles. */
  public readonly shownPhoto = computed(() => this.selectedPhoto());
  /** The name of each tile for a screen reader, made once for the photos rather than at each check of each tile. */
  protected readonly tileNames = computed(() => tileNamesOf(this.sortedPhotos()));
  private readonly showPreviousNextService = inject(ShowPreviousNextService);
  private readonly tiles = viewChild.required<ElementRef<HTMLElement>>('tiles');
  private readonly tileElements = viewChildren('tile', { read: ElementRef });

  /** Chooses the photo's tile, which the View menu's Show Photo Taken Before and After then start from. */
  protected choose(photo: Photo): void {
    this.selectedPhoto.set(photo);
    this.showPreviousNextService.popupShows(photo);
  }

  /** Gives the focus to the chosen tile: when the popup opens from a click or Enter, or the map reveals a photo. */
  public focusChosenTile(): void {
    this.focusTile(this.sortedPhotos().indexOf(this.selectedPhoto()));
  }

  /**
   * The keys of the tiles' list box, whose choice follows the focus, as the WAI-ARIA Authoring Practices allow where
   * choosing does no more than show: the tile that the focus comes to is chosen, as a click chooses it.
   * TL;DR: Left and Right go to the tile before and after, as the tiles are laid out, the other way round from right to
   * left; Up and Down to the tile above and below; Home and End to the first and the last tile. A key with Alt, Ctrl or
   * Cmd is left to the page and to the menus.
   * Details:
   * - The tiles are in the order of Show Photo Taken Before and After (sortByShootingTime()): from left to right, Right
   *   goes the way of Show Photo Taken After, within the popup. Cmd+Left and Cmd+Right, Ctrl+Left and Ctrl+Right on
   *   Windows and Linux, are those items of the View menu, which Electron gives a key only when the page leaves it
   *   unhandled (src-main/menu/selection-menu.ts); they go on past the cluster's photos.
   * - Down goes to the last tile where the row below is shorter, as the file managers do; at the edges, a key leaves
   *   the focus where it is, without going round.
   */
  protected onTilesKeydown(event: KeyboardEvent): void {
    if (event.altKey || event.ctrlKey || event.metaKey)
      return;
    const photos = this.sortedPhotos();
    const index = photos.indexOf(this.selectedPhoto());
    const last = photos.length - 1;
    const rightToLeft = getComputedStyle(this.tiles().nativeElement).direction === 'rtl';
    let next: number;
    switch (event.key) {
      case 'ArrowRight':
        next = Math.min(Math.max(index + (rightToLeft ? -1 : 1), 0), last);
        break;
      case 'ArrowLeft':
        next = Math.min(Math.max(index + (rightToLeft ? 1 : -1), 0), last);
        break;
      case 'ArrowDown':
        next = Math.floor(index / tilesPerRow) < Math.floor(last / tilesPerRow) ? Math.min(index + tilesPerRow, last) : index;
        break;
      case 'ArrowUp':
        next = index >= tilesPerRow ? index - tilesPerRow : index;
        break;
      case 'Home':
        next = 0;
        break;
      case 'End':
        next = last;
        break;
      default:
        return;
    }
    // Neither the tiles nor the map scroll with the key.
    event.preventDefault();
    if (next === index)
      return;
    this.choose(photos[next]);
    this.focusTile(next);
  }

  /** Escape closes the popup, and only that: not the map's full screen too, which takes Escape from the window. */
  protected onEscape(event: Event): void {
    event.stopPropagation();
    this.dismiss()();
  }

  /**
   * Gives the focus to the tile, with the tiles scrolled as far as needed to show it.
   * TL;DR: Scrolled here, rather than by focus(), as the picker of overlapping photos does.
   * Details: focus() scrolls every box around the element as far as it takes to show it, which can be the map's own
   * element too: Leaflet hides what is past its edges, which a script can still scroll, and the map would move.
   */
  private focusTile(index: number): void {
    const tile: HTMLElement | undefined = this.tileElements()[index]?.nativeElement;
    if (!tile)
      return;
    tile.focus({ preventScroll: true });
    const tiles = this.tiles().nativeElement;
    const tileTop = tile.getBoundingClientRect().top - tiles.getBoundingClientRect().top + tiles.scrollTop;
    if (tileTop < tiles.scrollTop)
      tiles.scrollTop = tileTop;
    else if (tileTop + tile.offsetHeight > tiles.scrollTop + tiles.clientHeight)
      tiles.scrollTop = tileTop + tile.offsetHeight - tiles.clientHeight;
  }

  constructor() {
    // The map gives the viewer its photos again when the cluster's popup is opened again: the viewer then starts
    // over, with the tiles scrolled back to their top, or to the middle of the tile that is chosen, when it is
    // further down than the tiles show. The scroll is an object of its own each time, as the write phase runs only
    // when what the read phase gives it changes.
    afterRenderEffect({
      earlyRead: () => {
        this.photos();
        this.chosenPhoto();
        const index = this.sortedPhotos().indexOf(untracked(this.selectedPhoto));
        const tile: HTMLElement | undefined = this.tileElements()[index]?.nativeElement;
        const tiles = this.tiles().nativeElement;
        if (!tile || index === 0)
          return { scrollTop: 0 };
        const tileTop = tile.getBoundingClientRect().top - tiles.getBoundingClientRect().top + tiles.scrollTop;
        const tileBottom = tileTop + tile.offsetHeight;
        return { scrollTop: tileBottom <= tiles.clientHeight ? 0 : tileTop - (tiles.clientHeight - tile.offsetHeight) / 2 };
      },
      write: scroll => {
        this.tiles().nativeElement.scrollTop = scroll().scrollTop;
      },
    });
  }
}
