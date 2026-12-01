import { signal, inject, Service } from '@angular/core';
import { Logger } from '../../../../src-shared/log/logger';
import { Photo } from '../model/photo.model';
import { PhotoSelectionHistoryService } from './photo-selection-history.service';
import { haveSamePhotos } from './same-photos';

@Service()
export class SelectedPhotoService {
  private photoSelectionHistoryService = inject(PhotoSelectionHistoryService);

  private readonly selectedPhotosState = signal<readonly Photo[]>([]);
  /** The photos selected in the directory tree view. */
  public readonly selectedPhotos = this.selectedPhotosState.asReadonly();

  /**
   * Selects the photos, unless the same photos with the same data are selected already, in any order (haveSamePhotos()).
   * A folder opened again selects new Photo objects at the paths selected before. They replace the photos selected when
   * the data of one of them changed, so that the map, the chart and everything else that follows the selection show
   * what this opening read. The history has a rule of its own (PhotoSelectionHistoryService.add()).
   */
  public setSelectedPhotos(desiredSelectedPhotos: Photo[]) {
    // Before the check below: the photos of a folder opened again, even the same photos with the same data, are the
    // first state of the history, which the opening reset.
    this.photoSelectionHistoryService.add(desiredSelectedPhotos);
    if (haveSamePhotos(desiredSelectedPhotos, this.selectedPhotos()))
      return;

    this.selectedPhotosState.set(desiredSelectedPhotos);
    // How many, not the photos: the file got the text alone, while the console got the photos, of which V8 made a
    // string at each change of the selection (160,042 characters for 10,000 photos), sent to the main process.
    Logger.info(`Selected Photos: ${desiredSelectedPhotos.length}`);
  }

  public getSelectedPhotos(): Photo[] {
    return Array.from(this.selectedPhotos());
  }
}
