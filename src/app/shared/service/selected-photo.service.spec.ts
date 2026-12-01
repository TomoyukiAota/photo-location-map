import { TestBed } from '@angular/core/testing';
import { Logger } from '../../../../src-shared/log/logger';
import { DateTimeOriginal } from '../model/date-time-original';
import { Exif } from '../model/exif.model';
import { Photo } from '../model/photo.model';
import { PhotoSelectionHistoryService } from './photo-selection-history.service';
import { SelectedPhotoService } from './selected-photo.service';

/** A photo, a new Photo object at each call, as each opening of its folder makes one: taken at `takenAt` if given. */
function photo(path: string, takenAt?: Date): Photo {
  const exif = takenAt ? Object.assign(new Exif(), { dateTimeOriginal: new DateTimeOriginal(takenAt) }) : null;
  return Object.assign(new Photo(), { name: path.slice(path.lastIndexOf('/') + 1), path, filenameExtension: '.jpg', exif });
}

describe('SelectedPhotoService', () => {
  const add = vi.fn();
  let service: SelectedPhotoService;

  beforeEach(() => {
    add.mockClear();
    TestBed.configureTestingModule({ providers: [{ provide: PhotoSelectionHistoryService, useValue: { add } }] });
    service = TestBed.inject(SelectedPhotoService);
  });

  it('selects the photos it is given, adds them to the history, and gives a copy of them', () => {
    const photos = [photo('/photos/a.jpg'), photo('/photos/b.jpg')];
    service.setSelectedPhotos(photos);

    expect(service.selectedPhotos()).toEqual(photos);
    expect(add).toHaveBeenCalledWith(photos);
    const copy = service.getSelectedPhotos();
    copy.pop();
    expect(service.selectedPhotos()).toHaveLength(2);
  });

  it('keeps its selection when the same photos are selected again in any order, and gives them to the history, which compares their paths', () => {
    const [a, b] = [photo('/photos/a.jpg'), photo('/photos/b.jpg')];
    service.setSelectedPhotos([a, b]);
    const selected = service.selectedPhotos();

    service.setSelectedPhotos([b, a]);

    expect(service.selectedPhotos()).toBe(selected);
    expect(add).toHaveBeenLastCalledWith([b, a]);
  });

  it('keeps its selection when a folder opened again selects its photos with the same data', () => {
    service.setSelectedPhotos([photo('/photos/a.jpg', new Date(2013, 4, 1)), photo('/photos/b.jpg', new Date(2019, 4, 1))]);
    const selected = service.selectedPhotos();

    const openedAgain = [photo('/photos/a.jpg', new Date(2013, 4, 1)), photo('/photos/b.jpg', new Date(2019, 4, 1))];
    service.setSelectedPhotos(openedAgain);

    expect(service.selectedPhotos()).toBe(selected);
    // The first state of the history that the opening reset.
    expect(add).toHaveBeenCalledTimes(2);
    expect(add.mock.lastCall?.[0]).toBe(openedAgain);
  });

  it('selects the photos of a folder opened again when the date of one of them changed', () => {
    service.setSelectedPhotos([photo('/photos/a.jpg', new Date(2013, 4, 1)), photo('/photos/b.jpg', new Date(2019, 4, 1))]);

    const openedAgain = [photo('/photos/a.jpg', new Date(2013, 4, 1)), photo('/photos/b.jpg', new Date(2020, 4, 1))];
    service.setSelectedPhotos(openedAgain);

    expect(service.selectedPhotos()).toBe(openedAgain);
    expect(add).toHaveBeenLastCalledWith(openedAgain);
  });

  it('logs how many photos are selected, not the photos', () => {
    const info = vi.spyOn(Logger, 'info').mockImplementation(() => undefined);
    try {
      service.setSelectedPhotos([photo('/photos/a.jpg'), photo('/photos/b.jpg')]);

      expect(info).toHaveBeenCalledExactlyOnceWith('Selected Photos: 2');
    } finally {
      info.mockRestore();
    }
  });
});
