import { inject, Service } from '@angular/core';
import { LoadedFilesStatusBarService } from '../../loaded-files-status-bar/service/loaded-files-status-bar.service';
import { PhotoMarkerGroupingService } from '../../map/leaflet-map/photo-marker-grouping.service';

/** Puts back, as Cancel does, the settings that apply while the settings dialog changes them (AppearanceSettingsComponent). */
@Service()
export class RestoreSettingsService {
  private loadedFilesStatusBarService = inject(LoadedFilesStatusBarService);
  private photoMarkerGroupingService = inject(PhotoMarkerGroupingService);

  public restore() {
    this.restoreShowStatusBar();
    this.restoreGroupPhotoMarkers();
  }

  private restoreShowStatusBar() {
    this.loadedFilesStatusBarService.restoreVisibilityToSettingValue();
  }

  private restoreGroupPhotoMarkers() {
    this.photoMarkerGroupingService.restoreToSettingValue();
  }
}
