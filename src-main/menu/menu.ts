import { Menu } from 'electron';
import * as os from 'os';
import { Logger } from '../../src-shared/log/logger.js';
import { menuTemplateOnWindowsLinux } from './menu-template-on-windows-linux.js';
import { menuTemplateOnMac } from './menu-template-on-mac.js';
import { configureIpcForMapFullScreen } from './map-full-screen.js';
import { configureIpcForSelectionMenu } from './selection-menu.js';
import { configureIpcForShowPreviousNextMenu } from './show-previous-next-menu.js';
import { keepAppKitFullScreenItemOut } from './toggle-full-screen.js';

const getMenuTemplate = () => {
  switch (os.platform()) {
    case 'win32':
      return menuTemplateOnWindowsLinux;
    case 'darwin':
      return menuTemplateOnMac;
    case 'linux':
      return menuTemplateOnWindowsLinux;
    default:
      const message = 'Unsupported platform for Application Menu.';
      Logger.error(message);
      throw new Error(message);
  }
};

keepAppKitFullScreenItemOut();
const menu = Menu.buildFromTemplate(getMenuTemplate());
Menu.setApplicationMenu(menu);
configureIpcForSelectionMenu(menu);
configureIpcForShowPreviousNextMenu(menu);
configureIpcForMapFullScreen(menu);
