import { Service, signal } from '@angular/core';
import { BooleanSetting } from '../../../../src-shared/user-settings/boolean-setting';
import { currentUserSettings } from '../../../../src-shared/user-settings/user-settings';

/** Whether the map groups the markers of the photos near each other, which LeafletMapComponent follows. */
@Service()
export class PhotoMarkerGroupingService {
  private readonly groupedState = signal(PhotoMarkerGroupingService.readSetting());
  /** The "Group photo markers" setting, or the value being tried in the settings dialog. */
  public readonly grouped = this.groupedState.asReadonly();

  /** Groups the markers or ungroups them, as the settings dialog does while its checkbox is changed. */
  public setGrouped(grouped: boolean) {
    this.groupedState.set(grouped);
  }

  /** Goes back to the "Group photo markers" setting, as Cancel in the settings dialog does. */
  public restoreToSettingValue() {
    this.setGrouped(PhotoMarkerGroupingService.readSetting());
  }

  private static readSetting(): boolean {
    return BooleanSetting.convertToBoolean(currentUserSettings.groupPhotoMarkers);
  }
}
