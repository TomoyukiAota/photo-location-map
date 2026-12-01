import { TestBed } from '@angular/core/testing';
import { DirectoryTreeViewSelectionService } from '../../directory-tree-view/directory-tree-view-selection.service';
import { Photo } from '../model/photo.model';
import { PhotoSelectionHistoryService } from './photo-selection-history.service';

/** A photo of the folder, a new Photo object at each call, as each opening of the folder makes one. */
function photo(name: string): Photo {
  return Object.assign(new Photo(), { name, path: `/photos/${name}`, filenameExtension: '.jpg', exif: null });
}

describe('PhotoSelectionHistoryService', () => {
  const select = vi.fn();
  let service: PhotoSelectionHistoryService;
  /** Whether the Undo menu item was last enabled. */
  let isUndoEnabled: () => boolean | undefined;

  beforeEach(() => {
    select.mockClear();
    TestBed.configureTestingModule({ providers: [{ provide: DirectoryTreeViewSelectionService, useValue: { select } }] });
    service = TestBed.inject(PhotoSelectionHistoryService);
    const updateUndoRedo = vi.spyOn(window.plm.menus, 'updateUndoRedo');
    isUndoEnabled = () => updateUndoRedo.mock.lastCall?.[0].isUndoMenuEnabled;
  });

  it('adds no state for photos at the paths of the latest state, in any order, as when Select Only This is repeated', () => {
    service.add([photo('a.jpg'), photo('b.jpg')]);
    service.add([photo('c.jpg')]);
    service.add([photo('c.jpg')]);

    service.undo();

    expect(select).toHaveBeenCalledExactlyOnceWith(['/photos/a.jpg', '/photos/b.jpg']);
  });

  it('takes the first photos after a reset as a state, even at the paths selected before, which Undo goes back to', () => {
    // The folder's photos, selected as it opens, and one of them.
    service.add([photo('a.jpg'), photo('b.jpg')]);
    service.add([photo('b.jpg')]);
    // The folder opened again, which resets the history, and selects its photos as before, then one of them again.
    service.reset();
    service.add([photo('b.jpg'), photo('a.jpg')]);
    expect(isUndoEnabled()).toBe(false);
    service.add([photo('b.jpg')]);
    expect(isUndoEnabled()).toBe(true);

    service.undo();

    expect(select).toHaveBeenCalledExactlyOnceWith(['/photos/b.jpg', '/photos/a.jpg']);
  });
});
