import type { BrowserWindow } from 'electron';
import { logged, shown } from '../../src-shared/log/logged-line.js';
import { photoDataViewerLogger as logger } from '../../src-shared/photo-data-viewer/photo-data-viewer-logger.js';
import { perfMark } from '../../src-shared/perf/perf-mark.js';

/** What loadViewerPage uses of Photo Data Viewer's window, which a test stands in for. */
export type ViewerWindow = Pick<BrowserWindow, 'loadURL' | 'once' | 'isDestroyed' | 'show' | 'close'>;

/**
 * Loads Photo Data Viewer's page into its window, and shows the window once the page has loaded, if `show`.
 * TL;DR: A load that closing the window stopped is no failure: it is logged, and the window is not shown. Where the
 * page's server cannot be reached, `tellNotLoaded` tells the user, and the window, which shows nothing, is then closed.
 * Details: A user can close the window as soon as it appears, while its page is still loading. loadURL() then rejects,
 * just after the window's close event, as with ERR_FAILED (-2). It also rejects without a network, and on a network
 * that does not let the page's server be reached, as with ERR_CONNECTION_ABORTED (-103). Unhandled, those rejections
 * were shown in the dialog of an unhandled error and recorded as one (src-main/unhandled-errors.ts), in front of a blank
 * window, and in the e2e suite, whose windows are hidden, the dialog held the main process. Any other rejection still
 * propagates: a page that does not load for another reason is recorded that way (src-main/record-window-failures.ts).
 */
export async function loadViewerPage(window: ViewerWindow, url: string, show: boolean,
                                     tellNotLoaded: (errorCode: string) => Promise<void>): Promise<void> {
  let isClosing = false;
  window.once('close', () => { isClosing = true; });

  try {
    await window.loadURL(url);
  } catch (error) {
    if (isClosing || window.isDestroyed()) {
      logger.info(`The window was closed while its page was loading, which stopped the load: ${error}`);
      return;
    }
    const errorCode = connectionErrorCodeOf(error);
    if (!errorCode)
      throw error;
    logger.warn(logged`The page's server could not be reached: ${shown(errorCode)}`);
    await tellNotLoaded(errorCode);
    if (!window.isDestroyed())
      window.close();
    return;
  }

  perfMark('view-data:page-loaded');
  if (show && !window.isDestroyed())
    window.show();
}

/**
 * The code of `error`, with which loadURL() rejected, where the connection to the page's server failed, such as
 * ERR_NAME_NOT_RESOLVED, or undefined. Chromium numbers the errors of connections, certificates, HTTP and DNS from -100
 * on, and has two more among the system's errors before them
 * (https://source.chromium.org/chromium/chromium/src/+/main:net/base/net_error_list.h).
 */
function connectionErrorCodeOf(error: unknown): string | undefined {
  const { errno, code } = error as { errno?: number, code?: string };
  return errno <= -100 || ['ERR_TIMED_OUT', 'ERR_NETWORK_CHANGED'].includes(code) ? code : undefined;
}
