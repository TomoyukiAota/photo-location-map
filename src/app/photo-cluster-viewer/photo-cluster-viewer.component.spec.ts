import { ComponentFixture, TestBed } from '@angular/core/testing';
import { DateTimeOriginal } from '../shared/model/date-time-original';
import { Photo } from '../shared/model/photo.model';
import { NearViewService } from '../shared/near-view/near-view.service';
import { OpenedDirectory } from '../shared/opened-directory';
import { ThumbnailRotationService } from '../photo-info-viewer/thumbnail-rotation.service';
import { PhotoClusterViewerComponent, sortByShootingTime } from './photo-cluster-viewer.component';

/** A JPEG photo of this name, taken at the hour given of one day, or at an unknown time. */
function photo(name: string, hour?: number): Photo {
  const exif = hour === undefined ? {} : { dateTimeOriginal: new DateTimeOriginal(new Date(2019, 2, 16, hour, 0, 0)) };
  return Object.assign(new Photo(), { name, path: `/photos/${name}`, filenameExtension: '.jpg', exif });
}

describe('sortByShootingTime', () => {
  it('puts the photos in the order of their shooting times, then those without one by their names', () => {
    const photos = [photo('d.jpg'), photo('late.jpg', 20), photo('b.jpg'), photo('early.jpg', 8), photo('noon.jpg', 12)];

    expect(sortByShootingTime(photos).map(each => each.name)).toEqual(['early.jpg', 'noon.jpg', 'late.jpg', 'b.jpg', 'd.jpg']);
    // The photos that it was given stay in their order.
    expect(photos.map(each => each.name)).toEqual(['d.jpg', 'late.jpg', 'b.jpg', 'early.jpg', 'noon.jpg']);
  });

  it('puts the photos taken at the same time by their names, then by their paths, as Show Photo Taken After goes through them', () => {
    const inFolder = (folder: string, name: string) => Object.assign(photo(name, 9), { path: `/photos/${folder}/${name}` });
    const photos = [inFolder('b', 'IMG_0002.JPG'), inFolder('a', 'img_0003.jpg'), inFolder('a', 'IMG_0002.JPG'), inFolder('a', 'IMG_0001.JPG')];

    expect(sortByShootingTime(photos).map(each => each.path)).toEqual([
      '/photos/a/IMG_0001.JPG', '/photos/a/IMG_0002.JPG', '/photos/b/IMG_0002.JPG', '/photos/a/img_0003.jpg',
    ]);
  });
});

describe('PhotoClusterViewerComponent', () => {
  let fixture: ComponentFixture<PhotoClusterViewerComponent>;
  let element: HTMLElement;
  let livePhotos: ReturnType<typeof vi.spyOn>;

  const tiles = () => Array.from(element.querySelectorAll<HTMLElement>('.photo-cluster-viewer-left-pane > .photo-cluster-viewer-tile'));
  const selectedTiles = () => tiles().filter(tile => tile.classList.contains('selected-tile'));
  const timeOf = (tile: HTMLElement) => tile.querySelector('.photo-info-viewer-date-time-taken > div:last-child').textContent;
  const shownPhoto = () => element.querySelector<HTMLElement>('.photo-cluster-viewer-right-pane > app-photo-info-viewer');
  const shownName = () => shownPhoto().querySelector('.photo-info-viewer-name').textContent;

  beforeEach(async () => {
    // The opened folder is a stand-in here (test/angular/directory-double.ts), which knows of no Live Photos.
    livePhotos = vi.spyOn(OpenedDirectory, 'getLivePhotosFilePathIfAvailable').mockReturnValue({ livePhotosAvailable: false, livePhotosFilePath: '' });
    // Each tile is near what the tiles show as soon as it is made: jsdom has no IntersectionObserver.
    TestBed.configureTestingModule({
      providers: [{
        provide: NearViewService,
        useValue: { watch: (_element: Element, whenNear: (distanceFromMiddle: number) => void) => { whenNear(0); return () => undefined; } },
      }],
    });
    fixture = TestBed.createComponent(PhotoClusterViewerComponent);
    fixture.componentRef.setInput('photos', [photo('late.jpg', 20), photo('early.jpg', 8), photo('noon.jpg', 12)]);
    element = fixture.nativeElement;
    await fixture.whenStable();
  });

  afterEach(() => livePhotos.mockRestore());

  it('shows a tile for each photo in the order of their shooting times, with the first one chosen and shown beside them', () => {
    expect(element.classList.contains('photo-cluster-viewer-root')).toBe(true);
    expect(tiles().map(timeOf)).toEqual(['08:00:00', '12:00:00', '20:00:00']);
    expect(tiles().map(tile => tile.getAttribute('data-place'))).toEqual(['leaflet-map-tile', 'leaflet-map-tile', 'leaflet-map-tile']);
    expect(selectedTiles()).toEqual([tiles()[0]]);
    expect(shownPhoto().getAttribute('data-place')).toBe('leaflet-map-popup');
    expect(shownName()).toBe('early.jpg');
  });

  it('chooses the tile that is clicked, and shows its photo in a component of its own', async () => {
    const shownFirst = shownPhoto();

    tiles()[2].querySelector<HTMLElement>('.photo-info-viewer-thumbnail').click();
    await fixture.whenStable();

    expect(selectedTiles()).toEqual([tiles()[2]]);
    expect(shownName()).toBe('late.jpg');
    // Not the component of the first photo with another photo: its thumbnail would turn from the first one's angle.
    expect(shownPhoto()).not.toBe(shownFirst);
    expect(element.querySelectorAll('.photo-cluster-viewer-right-pane > app-photo-info-viewer')).toHaveLength(1);
  });

  it('turns a tile\'s thumbnail with the tile\'s small button, without choosing the tile, and apart from the photo shown beside', async () => {
    tiles()[1].querySelector<HTMLElement>('.photo-info-viewer-rotate-button-in-thumbnail-container').click();
    await fixture.whenStable();

    expect(tiles()[1].querySelector<HTMLElement>('.photo-info-viewer-thumbnail').style.transform).toBe('rotate(90deg)');
    expect(selectedTiles()).toEqual([tiles()[0]]);
    const rotations = TestBed.inject(ThumbnailRotationService);
    expect(rotations.degreesOf('leaflet-map-tile', '/photos/noon.jpg')).toBe(90);
    expect(rotations.degreesOf('leaflet-map-popup', '/photos/noon.jpg')).toBe(0);
  });

  it('starts over when it is given its photos again, as when its popup is opened again: the first tile, at the top', async () => {
    tiles()[1].click();
    await fixture.whenStable();
    expect(shownName()).toBe('noon.jpg');
    const tilesBefore = tiles();
    const pane = element.querySelector('.photo-cluster-viewer-left-pane');
    pane.scrollTop = 120;

    fixture.componentRef.setInput('photos', [photo('late.jpg', 20), photo('early.jpg', 8), photo('noon.jpg', 12)]);
    await fixture.whenStable();

    expect(selectedTiles()).toEqual([tiles()[0]]);
    expect(shownName()).toBe('early.jpg');
    expect(pane.scrollTop).toBe(0);
    // The tiles of the same photos are the same elements.
    expect(tiles()).toEqual(tilesBefore);
  });

  describe('for the keyboard and screen readers', () => {
    const pane = () => element.querySelector<HTMLElement>('.photo-cluster-viewer-left-pane');
    const shownTime = () => shownPhoto().querySelector('.photo-info-viewer-date-time-taken').textContent;
    /** Presses `key` on what has the focus, and gives the event, which tells whether the viewer took the key. */
    const press = async (key: string, modifiers: KeyboardEventInit = {}) => {
      const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...modifiers });
      document.activeElement.dispatchEvent(event);
      await fixture.whenStable();
      return event;
    };
    /** Seven photos, taken at 1 o'clock to 7, whose tiles are in three rows: three, three and one. */
    const showSevenPhotos = async () => {
      fixture.componentRef.setInput('photos', [1, 2, 3, 4, 5, 6, 7].map(hour => photo(`${hour}.jpg`, hour)));
      await fixture.whenStable();
      fixture.componentInstance.focusChosenTile();
    };
    const focusedTile = () => tiles().indexOf(document.activeElement as HTMLElement);
    const chosenTile = () => tiles().indexOf(selectedTiles()[0]);

    it('is a list box of the photos, each named by its photo\'s name and shooting time, with the chosen one selected and alone in the order of Tab', () => {
      expect(pane().getAttribute('role')).toBe('listbox');
      expect(pane().getAttribute('aria-label')).toBe('Choose a photo');
      expect(tiles().map(tile => tile.getAttribute('role'))).toEqual(['option', 'option', 'option']);
      expect(tiles().map(tile => tile.getAttribute('aria-label'))).toEqual([
        'early.jpg 2019-03-16 Sat 08:00:00', 'noon.jpg 2019-03-16 Sat 12:00:00', 'late.jpg 2019-03-16 Sat 20:00:00',
      ]);
      expect(tiles().map(tile => tile.getAttribute('aria-selected'))).toEqual(['true', 'false', 'false']);
      expect(tiles().map(tile => tile.getAttribute('tabindex'))).toEqual(['0', '-1', '-1']);
      // What a tile holds is hidden, as the tile's name says it, and its small button is not in the order of Tab.
      expect(tiles().map(tile => tile.querySelector(':scope > div').getAttribute('aria-hidden'))).toEqual(['true', 'true', 'true']);
      expect(tiles()[0].querySelector('.photo-info-viewer-rotate-button-in-thumbnail-container').getAttribute('tabindex')).toBe('-1');
    });

    it('names a tile by its photo\'s path where another photo of the cluster has the same name, and by the name alone without a shooting time', async () => {
      const inFolder = (folder: string, hour: number) => Object.assign(photo('IMG_0001.JPG', hour), { path: `/photos/${folder}/IMG_0001.JPG` });
      fixture.componentRef.setInput('photos', [inFolder('a', 9), inFolder('b', 10), photo('drawing.png')]);
      await fixture.whenStable();

      expect(tiles().map(tile => tile.getAttribute('aria-label'))).toEqual([
        '/photos/a/IMG_0001.JPG 2019-03-16 Sat 09:00:00', '/photos/b/IMG_0001.JPG 2019-03-16 Sat 10:00:00', 'drawing.png',
      ]);
    });

    it('gives the focus to the chosen tile when it is asked, as the map does when the popup opens from a click or Enter', async () => {
      tiles()[1].click();
      await fixture.whenStable();

      fixture.componentInstance.focusChosenTile();

      expect(document.activeElement).toBe(tiles()[1]);
    });

    it('goes from tile to tile with the arrows as the tiles are laid out, and with Home and End, choosing the tile that the focus comes to', async () => {
      await showSevenPhotos();
      expect(focusedTile()).toBe(0);

      const steps: [string, number][] = [
        ['ArrowRight', 1], ['ArrowDown', 4],
        // To the last tile, where the row below is shorter.
        ['ArrowDown', 6], ['ArrowDown', 6],
        ['ArrowUp', 3], ['ArrowLeft', 2], ['End', 6], ['Home', 0],
        // Nowhere past the first tile.
        ['ArrowLeft', 0], ['ArrowUp', 0],
      ];
      for (const [key, tile] of steps) {
        const event = await press(key);
        expect({ key, focused: focusedTile(), chosen: chosenTile(), taken: event.defaultPrevented }).toEqual({ key, focused: tile, chosen: tile, taken: true });
      }
      await press('End');
      expect(shownName()).toBe('7.jpg');
      expect(tiles().map(tile => tile.getAttribute('tabindex'))).toEqual(['-1', '-1', '-1', '-1', '-1', '-1', '0']);
      expect(tiles()[6].getAttribute('aria-selected')).toBe('true');
      expect(shownTime()).toBe('2019-03-16 Sat 07:00:00');
    });

    it('goes the other way with Left and Right where the tiles are laid out from right to left', async () => {
      await showSevenPhotos();
      pane().style.direction = 'rtl';

      await press('ArrowLeft');
      expect(chosenTile()).toBe(1);
      await press('ArrowRight');
      expect(chosenTile()).toBe(0);
      await press('ArrowRight');
      expect(chosenTile()).toBe(0);
    });

    it('leaves to the menus a key with Cmd, Ctrl or Alt, as Show Photo Taken Before and After take Cmd or Ctrl with an arrow, and a key that it does not take', async () => {
      await showSevenPhotos();

      for (const modifiers of [{ metaKey: true }, { ctrlKey: true }, { altKey: true }]) {
        const event = await press('ArrowRight', modifiers);
        expect(event.defaultPrevented).toBe(false);
      }
      expect((await press('a')).defaultPrevented).toBe(false);
      expect((await press('Enter')).defaultPrevented).toBe(false);
      expect(chosenTile()).toBe(0);
      expect(focusedTile()).toBe(0);
    });

    it('closes the popup with Escape, which goes no further, as the map\'s full screen takes Escape from the window', async () => {
      const dismiss = vi.fn();
      fixture.componentRef.setInput('dismiss', dismiss);
      const heardByWindow = vi.fn();
      window.addEventListener('keydown', heardByWindow);
      fixture.componentInstance.focusChosenTile();

      await press('Escape');

      window.removeEventListener('keydown', heardByWindow);
      expect(dismiss).toHaveBeenCalledTimes(1);
      expect(heardByWindow).not.toHaveBeenCalled();
    });
  });

  it('chooses the tile of the photo that it is given to choose, as for a photo revealed on the map, until it is given none', async () => {
    const photos = [photo('late.jpg', 20), photo('early.jpg', 8), photo('noon.jpg', 12)];
    fixture.componentRef.setInput('photos', photos);
    fixture.componentRef.setInput('chosenPhoto', photos[0]);
    await fixture.whenStable();

    expect(selectedTiles()).toEqual([tiles()[2]]);
    expect(shownName()).toBe('late.jpg');

    // The map's photos of the same path, as when the map has been rendered again.
    fixture.componentRef.setInput('photos', [photo('late.jpg', 20), photo('early.jpg', 8), photo('noon.jpg', 12)]);
    fixture.componentRef.setInput('chosenPhoto', photo('noon.jpg', 12));
    await fixture.whenStable();
    expect(shownName()).toBe('noon.jpg');

    fixture.componentRef.setInput('photos', photos);
    fixture.componentRef.setInput('chosenPhoto', null);
    await fixture.whenStable();
    expect(selectedTiles()).toEqual([tiles()[0]]);
    expect(shownName()).toBe('early.jpg');
  });
});
