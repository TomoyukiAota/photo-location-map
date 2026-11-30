import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { DirectoryTreeViewDataService } from '../../directory-tree-view/directory-tree-view-data.service';
import { DirectoryTreeViewSelectionService } from '../../directory-tree-view/directory-tree-view-selection.service';
import { NestedNode } from '../../directory-tree-view/directory-tree-view.model';
import { DateTimeOriginal } from '../model/date-time-original';
import { LatLng } from '../model/lat-lng.model';
import { Photo } from '../model/photo.model';
import { PhotoDataService } from './photo-data.service';
import { PhotoRevealService } from './photo-reveal.service';
import { ShowPreviousNextService } from './show-previous-next.service';

/** A photo of the opened folder: taken at `taken`, when it has DateTimeOriginal, and with a location unless not. */
interface PhotoFile {
  readonly taken?: Date;
  readonly location?: boolean;
}

describe('ShowPreviousNextService', () => {
  // The opened folder, as the tree view's data service and the photo data service give it.
  const tree = signal<readonly NestedNode[]>([]);
  const photos = signal(new Map<string, Photo>());
  let service: ShowPreviousNextService;

  function file(path: string, modified = new Date(2024, 0, 1)): NestedNode {
    return Object.assign(new NestedNode(), {
      name: path.slice(path.lastIndexOf('/') + 1), path, type: 'file', fsStats: { mtime: modified },
      isSelectable: photos().get(path)?.hasGpsInfo ?? false, children: [],
    });
  }

  function folder(path: string, children: NestedNode[]): NestedNode {
    return Object.assign(new NestedNode(), {
      name: path.slice(path.lastIndexOf('/') + 1), path, type: 'directory', fsStats: { mtime: new Date(2024, 0, 1) },
      isSelectable: children.some(child => child.isSelectable), children,
    });
  }

  /** The photos of the folder to open, each with its DateTimeOriginal and location as given. */
  function photosOf(files: Record<string, PhotoFile>): void {
    photos.set(new Map(Object.entries(files).map(([path, { taken, location = true }]) => [path, Object.assign(new Photo(), {
      name: path.slice(path.lastIndexOf('/') + 1), path, filenameExtension: '.jpg',
      exif: { dateTimeOriginal: taken ? new DateTimeOriginal(taken) : undefined, gpsInfo: location ? { latLng: new LatLng(34.68, 135.19) } : undefined },
    })])));
  }

  /** From the photo `from` to the last, by Show Photo Taken After, and back to the first, by Show Photo Taken Before. */
  function walk(from: string): { forward: string[], backward: string[] } {
    const forward = [from];
    for (let next = service.nextOf(from); next !== null; next = service.nextOf(next)) forward.push(next);
    const last = forward[forward.length - 1];
    const backward = [last];
    for (let previous = service.previousOf(last); previous !== null; previous = service.previousOf(previous)) backward.push(previous);
    return { forward, backward };
  }

  beforeEach(() => {
    tree.set([]);
    photos.set(new Map());
    TestBed.configureTestingModule({
      providers: [
        { provide: DirectoryTreeViewDataService, useValue: { tree } },
        { provide: PhotoDataService, useValue: { getPhoto: (path: string) => photos().get(path) ?? null } },
      ],
    });
    service = TestBed.inject(ShowPreviousNextService);
  });

  it('goes through every photo in the order they were taken, with a location or without, across the subfolders, and past no file that is not a photo', () => {
    photosOf({
      '/trip/a day 2/IMG_0003.JPG': { taken: new Date(2019, 2, 17, 9, 0, 0) },
      '/trip/a day 2/drawing.png': { location: false },
      '/trip/b day 1/IMG_0002.JPG': { taken: new Date(2019, 2, 16, 15, 0, 0), location: false },
      '/trip/b day 1/IMG_0001.JPG': { taken: new Date(2019, 2, 16, 9, 0, 0) },
    });
    tree.set([folder('/trip', [
      // Without DateTimeOriginal: at its file's modified time, as the tree's "By Date Taken" has it.
      folder('/trip/a day 2', [file('/trip/a day 2/IMG_0003.JPG'), file('/trip/a day 2/drawing.png', new Date(2019, 2, 16, 12, 0, 0))]),
      folder('/trip/b day 1', [file('/trip/b day 1/IMG_0002.JPG'), file('/trip/b day 1/IMG_0001.JPG')]),
      file('/trip/notes.txt'),
    ])]);

    expect(walk('/trip/b day 1/IMG_0001.JPG')).toEqual({
      forward: ['/trip/b day 1/IMG_0001.JPG', '/trip/a day 2/drawing.png', '/trip/b day 1/IMG_0002.JPG', '/trip/a day 2/IMG_0003.JPG'],
      backward: ['/trip/a day 2/IMG_0003.JPG', '/trip/b day 1/IMG_0002.JPG', '/trip/a day 2/drawing.png', '/trip/b day 1/IMG_0001.JPG'],
    });
    expect(service.previousOf('/trip/b day 1/IMG_0001.JPG')).toBeNull();
    expect(service.nextOf('/trip/a day 2/IMG_0003.JPG')).toBeNull();
    expect(service.nextOf('/trip/notes.txt')).toBeNull();
  });

  it('goes through the photos taken at the same time by their names, as the tree does, then by their paths', () => {
    const burst = new Date(2019, 2, 16, 9, 0, 0);
    photosOf({
      '/trip/b/IMG_0002.JPG': { taken: burst },
      '/trip/a/IMG_0002.JPG': { taken: burst },
      '/trip/a/IMG_0001.JPG': { taken: burst, location: false },
    });
    tree.set([folder('/trip', [
      folder('/trip/b', [file('/trip/b/IMG_0002.JPG')]),
      folder('/trip/a', [file('/trip/a/IMG_0002.JPG'), file('/trip/a/IMG_0001.JPG')]),
    ])]);

    expect(walk('/trip/a/IMG_0001.JPG').forward).toEqual(['/trip/a/IMG_0001.JPG', '/trip/a/IMG_0002.JPG', '/trip/b/IMG_0002.JPG']);
  });

  it('shows a photo in the sidebar, where the sidebar shows it for a step, and on the map as it is, without changing the selection', () => {
    photosOf({ '/trip/IMG_0001.JPG': { taken: new Date(2019, 2, 16, 9, 0, 0) } });
    tree.set([folder('/trip', [file('/trip/IMG_0001.JPG')])]);
    const revealService = TestBed.inject(PhotoRevealService);
    const revealInSidebar = vi.spyOn(revealService, 'revealInSidebar');
    const revealInMapWithoutPinning = vi.spyOn(revealService, 'revealInMapWithoutPinning');
    const revealInMap = vi.spyOn(revealService, 'revealInMap');
    const selectionService = TestBed.inject(DirectoryTreeViewSelectionService);
    const select = vi.spyOn(selectionService, 'select');
    const add = vi.spyOn(selectionService, 'add');

    service.show('/trip/IMG_0001.JPG');
    service.show('/trip/gone.JPG');

    const photo = photos().get('/trip/IMG_0001.JPG');
    expect(revealInSidebar).toHaveBeenCalledExactlyOnceWith(photo, { scroll: 'whenNotFullyShown' });
    expect(revealInMapWithoutPinning).toHaveBeenCalledExactlyOnceWith(photo);
    expect(revealInMap).not.toHaveBeenCalled();
    expect(select).not.toHaveBeenCalled();
    expect(add).not.toHaveBeenCalled();
  });
});
