import { TestBed } from '@angular/core/testing';
import { currentUserSettings } from '../../../../src-shared/user-settings/user-settings';
import { PhotoMarkerGroupingService } from './photo-marker-grouping.service';

describe('PhotoMarkerGroupingService', () => {
  const savedGroupPhotoMarkers = currentUserSettings.groupPhotoMarkers;

  beforeEach(() => TestBed.configureTestingModule({}));
  afterEach(() => currentUserSettings.groupPhotoMarkers = savedGroupPhotoMarkers);

  it('starts from the Group photo markers setting', () => {
    currentUserSettings.groupPhotoMarkers = 'false';

    expect(TestBed.inject(PhotoMarkerGroupingService).grouped()).toBe(false);
  });

  it('takes the value being tried, and the setting again when restored', () => {
    currentUserSettings.groupPhotoMarkers = 'true';
    const service = TestBed.inject(PhotoMarkerGroupingService);
    expect(service.grouped()).toBe(true);

    service.setGrouped(false);
    expect(service.grouped()).toBe(false);

    service.restoreToSettingValue();
    expect(service.grouped()).toBe(true);
  });
});
