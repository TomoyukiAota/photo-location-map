import * as os from 'os';
import { app, screen } from 'electron';
import { Analytics } from '../src-shared/analytics/analytics.js';
import { DateTimeFormat } from '../src-shared/date-time/date-time-format.js';
import { DevOrProd } from '../src-shared/dev-or-prod/dev-or-prod.js';
import { currentLanguage } from '../src-shared/i18n/i18n.js';
import { IpcConstants } from '../src-shared/ipc/ipc-constants.js';
import { Logger } from '../src-shared/log/logger.js';
import { toLoggableString } from '../src-shared/log/to-loggable-string.js';
import { UserDataStorage } from '../src-shared/user-data-storage/user-data-storage.js';
import { UserDataStoragePath } from '../src-shared/user-data-storage/user-data-stroage-path.js';
import { currentUserSettings } from '../src-shared/user-settings/user-settings.js';
import { commandLineOptionsValue } from './command-line-options/command-line-options-value.js';
import { recordLaunchesThatEndedAbnormally } from './launch/launch-file-setup.js';
import { mainWindow } from './electron-main.js';
import { LaunchInfo } from './launch-info.js';
import { StartupTime } from './startup-time.js';
import { recordWindowState } from './window-config.js';

const recordAppLaunch = () => {
  Analytics.trackEvent('App Launch', `App Launch`);
};

const recordCommandLineOptions = () => {
  Logger.info(`process.argv:\n${toLoggableString(process.argv)}`);
  const options = commandLineOptionsValue.get();
  Logger.info(`Parsed command line options:\n${toLoggableString(options)}`);
  Analytics.trackEvent('Command Line Options', 'Command Line Options: "--live-reload"', `Is "--live-reload" set? -> ${!!options.liveReload}`);
  Analytics.trackEvent('Command Line Options', 'Command Line Options: "--open <path>"', `Is "--open <path>" set? -> ${!!options.open}`);
};

const recordCurrentLaunchDateTime = () => {
  const currentLaunchDateTime = LaunchInfo.currentLaunchDateTime;
  Analytics.trackEvent('Launch Info', `Launch Info: Current Launch Date`, `Current Launch Date: ${currentLaunchDateTime}`);
  Logger.info(`Current Launch Date: ${currentLaunchDateTime}`);
};

const recordLastLaunchDateTime = () => {
  const lastLaunchDateTime = LaunchInfo.lastLaunchDateTime;
  Analytics.trackEvent('Launch Info', `Launch Info: Last Launch Date`, `Last Launch Date: ${lastLaunchDateTime}`);
  Logger.info(`Last Launch Date: ${lastLaunchDateTime}`);
};

const recordFirstLaunchDateTime = () => {
  const firstLaunchDateTime = LaunchInfo.firstLaunchDateTime;
  Analytics.trackEvent('Launch Info', `Launch Info: First Launch Date`, `First Launch Date: ${firstLaunchDateTime}`);
  Logger.info(`First Launch Date: ${firstLaunchDateTime}`);
};

const recordPeriodOfUse = () => {
  const periodOfUse = LaunchInfo.periodOfUse;
  Analytics.trackEvent('Launch Info', `Launch Info: Period of Use`, `Period of Use: ${periodOfUse}`);
  Logger.info(`Period of Use: ${periodOfUse}`);
  const periodOfUseAsIso8601 = LaunchInfo.periodOfUseAsIso8601;
  Analytics.trackEvent('Launch Info', `Launch Info: Period of Use (ISO 8601)`, `Period of Use (ISO 8601): ${periodOfUseAsIso8601}`);
  Logger.info(`Period of Use (ISO 8601): ${periodOfUseAsIso8601}`);
};

const recordLaunchCount = () => {
  const launchCount = LaunchInfo.launchCount;
  Analytics.trackEvent('Launch Info', `Launch Info: Launch Count`, `Launch Count: ${launchCount}`);
  Logger.info(`Launch Count: ${launchCount}`);
};

const recordAppVer = () => {
  Analytics.trackEvent('App Ver', 'App Ver', `App Ver: ${app.getVersion()}`);
  Logger.info(`Application Version: ${app.getVersion()}`);
};

const recordDevOrProd = () => {
  Analytics.trackEvent('DevOrProd', 'DevOrProd', `DevOrProd: ${DevOrProd.toString()}`);
  Logger.info(`DevOrProd: ${DevOrProd.toString()}`);
};

const recordOs = () => {
  Analytics.trackEvent('OS Info', 'OS Info', `OS: ${os.platform()}`, `OS Ver: ${os.release()}`);
  Logger.info(`OS: ${os.platform()}; OS Ver: ${os.release()}`);
};

const recordSystemInfo = () => {
  const category = 'System Info';
  Analytics.trackEvent(category, 'System Info: CPU Architecture', `CPU Architecture: ${process.arch}`);
  // True when an x64 build runs on an arm64 machine through emulation (Windows on ARM, or Rosetta on macOS).
  const translated = app.runningUnderARM64Translation;
  Analytics.trackEvent(category, 'System Info: Running under ARM64 Translation', `Running under ARM64 Translation: ${translated}`);
  const cpuCores = os.cpus().length;
  Analytics.trackEvent(category, 'System Info: CPU Cores', `CPU Cores: ${cpuCores}`, cpuCores);
  const memoryGiB = Math.round(os.totalmem() / 2 ** 30 * 10) / 10;
  Analytics.trackEvent(category, 'System Info: Memory', `Memory (GiB): ${memoryGiB}`, memoryGiB);
  Logger.info(`[System Info] CPU architecture: ${process.arch}, running under ARM64 translation: ${translated}, `
    + `CPU cores: ${cpuCores}, memory: ${memoryGiB} GiB`);
};

const recordLanguages = () => {
  const category = 'System Info';
  // Which translations of the app, which is English only, would be worth adding.
  const preferredLanguages = app.getPreferredSystemLanguages().join(', ');
  Analytics.trackEvent(category, 'System Info: Preferred Languages', `Preferred Languages: ${preferredLanguages}`);
  const systemLocale = app.getSystemLocale();
  Analytics.trackEvent(category, 'System Info: System Locale', `System Locale: ${systemLocale}`);
  Logger.info(`[System Info] Preferred languages: ${preferredLanguages}, system locale: ${systemLocale}`);
};

const recordStartupTime = () => {
  const times = StartupTime.takeOnce();
  if (!times)
    return;

  const category = 'Startup Time';
  Analytics.trackEvent(category, 'Startup Time: App Ready', `App Ready (ms): ${times.appReadyMs}`, times.appReadyMs);
  Analytics.trackEvent(category, 'Startup Time: Main Window Ready to Show',
    `Main Window Ready to Show (ms): ${times.mainWindowReadyToShowMs}`, times.mainWindowReadyToShowMs);
  Logger.info(`[Startup Time] App ready: ${times.appReadyMs} ms, main window ready to show: ${times.mainWindowReadyToShowMs} ms`);
};

const recordDisplays = () => {
  const allDisplays = screen.getAllDisplays();
  Analytics.trackEvent('Display', `[Display] Number of Displays`, `Number of Displays: ${allDisplays.length}`);
  Logger.info(`[Display] Number of displays: ${allDisplays.length}`);
  allDisplays.forEach((display, index) => {
    Analytics.trackEvent('Display', `[Display] Each Display Info`, `Display ${index + 1}`, `Width: ${display.size.width}, Height: ${display.size.height}`);
    Analytics.trackEvent('Display', `[Display] Each Display Scale Factor`, `Display ${index + 1}`, `Scale Factor: ${display.scaleFactor}`);
    Logger.info(`[Display] Display ${index + 1}, Width: ${display.size.width}, Height: ${display.size.height}, Scale Factor: ${display.scaleFactor}`);
  });
};

const recordLoadedUserSettings = () => {
  const settings = currentUserSettings;
  const momentJsFormatString = DateTimeFormat.ForUser.getMomentJsDateTimeFormat(settings.dateFormat, settings.clockSystemFormat);
  Analytics.trackEvent('Loaded User Settings', `Date Format`, `Date Format: ${settings.dateFormat}`);
  Analytics.trackEvent('Loaded User Settings', `Clock System Format`, `Clock System Format: ${settings.clockSystemFormat}`);
  Analytics.trackEvent('Loaded User Settings', `moment.js Format`, `moment.js Format: ${momentJsFormatString}`);
  // The setting, `auto` unless the user chose a language, and the language that the application is shown in.
  Analytics.trackEvent('Loaded User Settings', `Language`, `Language: ${settings.language}`);
  Analytics.trackEvent('Loaded User Settings', `Language in Use`, `Language in Use: ${currentLanguage}`);
  Analytics.trackEvent('Loaded User Settings', `Thumbnail Quality`, `Thumbnail Quality: ${settings.thumbnailQuality}`);
  Analytics.trackEvent('Loaded User Settings', `Sidebar Thumbnail Size`, `Sidebar Thumbnail Size: ${settings.sidebarThumbnailSize}`);
  Analytics.trackEvent('Loaded User Settings', `Map Thumbnail Size`, `Map Thumbnail Size: ${settings.mapThumbnailSize}`);
  Analytics.trackEvent('Loaded User Settings', `Group Photo Markers`, `Group Photo Markers: ${settings.groupPhotoMarkers}`);
  Analytics.trackEvent('Loaded User Settings', `Sticky Folder Rows Maximum`, `Sticky Folder Rows Maximum: ${settings.stickyFolderRowsMaximum}`);
  Analytics.trackEvent('Loaded User Settings', `Sticky Folder Rows Left Out`, `Sticky Folder Rows Left Out: ${settings.stickyFolderRowsLeftOut}`);
};

const recordLoadedLeafletBaseLayer = () => {
  const loadedBaseLayer = UserDataStorage.readOrDefault(UserDataStoragePath.LeafletMap.SelectedBaseLayer, 'Not Loaded');
  Analytics.trackEvent('Leaflet Map', `[Leaflet Map] Base Layer at App Launch`, `Base Layer at App Launch: "${loadedBaseLayer}"`);
};

const recordSidebarMenuSortKey = () => {
  const sortKey = UserDataStorage.readOrDefault(UserDataStoragePath.DirectoryTreeView.SortKey, 'Not Loaded');
  Analytics.trackEvent('Sidebar Menu', `[Sort] Key at App Launch`, `Sort Key at App Launch: ${sortKey}`);
};

const recordSideBarMenuSortDirection = () => {
  const sortDirection = UserDataStorage.readOrDefault(UserDataStoragePath.DirectoryTreeView.SortDirection, 'Not Loaded');
  Analytics.trackEvent('Sidebar Menu', `[Sort] Direction at App Launch`, `Sort Direction at App Launch: ${sortDirection}`);
};

const finishRecordAtAppLaunch = () => {
  mainWindow.webContents.send(IpcConstants.RecordAtAppLaunch.Finished);
};

export const recordAtAppLaunch = () => {
  recordAppLaunch();
  recordStartupTime();
  recordCommandLineOptions();
  recordCurrentLaunchDateTime();
  recordLastLaunchDateTime();
  recordFirstLaunchDateTime();
  recordPeriodOfUse();
  recordLaunchCount();

  recordAppVer();
  recordDevOrProd();

  recordOs();
  recordSystemInfo();
  recordLanguages();
  recordLaunchesThatEndedAbnormally();

  recordDisplays();
  recordWindowState();

  recordLoadedUserSettings();

  recordLoadedLeafletBaseLayer();

  recordSidebarMenuSortKey();
  recordSideBarMenuSortDirection();

  finishRecordAtAppLaunch();
};
