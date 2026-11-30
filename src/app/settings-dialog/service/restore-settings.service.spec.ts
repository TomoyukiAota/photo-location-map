import { TestBed } from '@angular/core/testing';
import { LoadedFilesStatusBarService } from '../../loaded-files-status-bar/service/loaded-files-status-bar.service';
import { PhotoMarkerGroupingService } from '../../map/leaflet-map/photo-marker-grouping.service';
import { RestoreSettingsService } from './restore-settings.service';

describe('RestoreSettingsService', () => {
  let service: RestoreSettingsService;

  beforeEach(() => {
    TestBed.configureTestingModule({});
    service = TestBed.inject(RestoreSettingsService);
  });

  it('puts back the status bar and the grouping of the photo markers that the settings dialog was trying', () => {
    const statusBar = TestBed.inject(LoadedFilesStatusBarService);
    const grouping = TestBed.inject(PhotoMarkerGroupingService);
    expect([statusBar.visible(), grouping.grouped()]).toEqual([true, true]);
    statusBar.setVisibility(false);
    grouping.setGrouped(false);

    service.restore();

    expect([statusBar.visible(), grouping.grouped()]).toEqual([true, true]);
  });
});
