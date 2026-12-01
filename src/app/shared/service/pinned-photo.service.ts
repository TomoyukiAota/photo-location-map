import { computed, inject, Service } from '@angular/core';
import { DateTimeTakenChartConfigService } from '../../date-time-taken-chart/config/date-time-taken-chart-config.service';
import { photosToPin } from '../../date-time-taken-chart/photos-to-pin';
import { Photo } from '../model/photo.model';
import { haveSamePhotos } from './same-photos';
import { SelectedPhotoService } from './selected-photo.service';

@Service()
export class PinnedPhotoService {
  private readonly selectedPhotoService = inject(SelectedPhotoService);
  private readonly chartConfigService = inject(DateTimeTakenChartConfigService);

  /**
   * The photos pinned on the map: the selected photos that the chart's zoom and its menu's checkbox let through
   * (photosToPin). While the same photos with the same data are pinned, in any order, it keeps the photos that it has,
   * so that the map, which renders its markers again and moves to them whenever it changes, stays as it is. A photo
   * whose date or place changed before its folder was opened again is not the same, and the map shows its new ones
   * (haveSamePhotos()).
   */
  public readonly pinnedPhotos = computed<readonly Photo[]>(() => photosToPin(this.selectedPhotoService.selectedPhotos(), {
    xValuesWithinZoom: this.chartConfigService.xValuesWithinZoom(),
    xAxisUnit: this.chartConfigService.xAxisUnit(),
    showDateUnknownPhotos: this.chartConfigService.showDateUnknownPhotos(),
  }), { equal: haveSamePhotos });

  public getPinnedPhotos(): Photo[] {
    return Array.from(this.pinnedPhotos());
  }
}
