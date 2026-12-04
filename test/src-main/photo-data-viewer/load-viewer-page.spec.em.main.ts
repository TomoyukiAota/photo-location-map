import assert from 'assert';
import { EventEmitter } from 'events';
import { loadViewerPage, ViewerWindow } from '../../../src-main/photo-data-viewer/load-viewer-page.js';

describe('loadViewerPage (in main process)', () => {
  const url = 'https://viewer.example/?language=en';

  /**
   * A stand-in for the viewer's window, whose load the test settles, and which records in `done` what is done to it and
   * what the user is told. `load` loads the page into it.
   */
  function setUp() {
    let settle: { resolve: () => void, reject: (error: Error) => void };
    const window = Object.assign(new EventEmitter(), {
      destroyed: false,
      done: [] as string[],
      loadedUrls: [] as string[],
      loadURL(url: string) {
        window.loadedUrls.push(url);
        return new Promise<void>((resolve, reject) => { settle = { resolve, reject }; });
      },
      isDestroyed: () => window.destroyed,
      show: () => { window.done.push('show'); },
      close: () => { window.done.push('close'); },
    });
    const tellNotLoaded = async (errorCode: string) => { window.done.push(`tell ${errorCode}`); };
    const load = (show: boolean, tell = tellNotLoaded) => loadViewerPage(window as unknown as ViewerWindow, url, show, tell);
    return { window, load, settle: () => settle };
  }

  /** What loadURL() rejects with. */
  const loadError = (code: string, errno: number) => Object.assign(new Error(`${code} (${errno}) loading '${url}'`), { code, errno, url });
  const stoppedByClosing = loadError('ERR_FAILED', -2);

  it('shows the window once its page has loaded', async () => {
    const { window, load, settle } = setUp();

    const loading = load(true);
    assert.deepEqual(window.done, []);
    settle().resolve();
    await loading;

    assert.deepEqual(window.loadedUrls, [url]);
    assert.deepEqual(window.done, ['show']);
  });

  it('leaves the window hidden when it is not to be shown, as in a headless test', async () => {
    const { window, load, settle } = setUp();

    const loading = load(false);
    settle().resolve();
    await loading;

    assert.deepEqual(window.done, []);
  });

  it('takes a load that closing the window stopped as no failure, and does not show the window', async () => {
    const { window, load, settle } = setUp();

    const loading = load(true);
    window.emit('close');
    settle().reject(stoppedByClosing);

    await assert.doesNotReject(loading);
    assert.deepEqual(window.done, []);
  });

  it('takes a load that a destroyed window stopped as no failure, without a close event', async () => {
    const { window, load, settle } = setUp();

    const loading = load(true);
    window.destroyed = true;
    settle().reject(stoppedByClosing);

    await assert.doesNotReject(loading);
    assert.deepEqual(window.done, []);
  });

  for (const [code, errno] of [
    ['ERR_CONNECTION_ABORTED', -103],
    ['ERR_NAME_NOT_RESOLVED', -105],
    ['ERR_CERT_AUTHORITY_INVALID', -202],
    ['ERR_HTTP2_PROTOCOL_ERROR', -337],
    ['ERR_TIMED_OUT', -7],
    ['ERR_NETWORK_CHANGED', -21],
  ] as const) {
    it(`tells the user that the page could not be loaded when its server cannot be reached, then closes the window: ${code}`, async () => {
      const { window, load, settle } = setUp();

      const loading = load(true);
      settle().reject(loadError(code, errno));

      await assert.doesNotReject(loading);
      assert.deepEqual(window.done, [`tell ${code}`, 'close']);
    });
  }

  it('does not close a window that is gone once the user was told', async () => {
    const { window, load, settle } = setUp();

    const loading = load(true, async () => { window.destroyed = true; });
    settle().reject(loadError('ERR_NAME_NOT_RESOLVED', -105));
    await loading;

    assert.deepEqual(window.done, []);
  });

  it('rejects with any other error of a page that does not load in a window that stays open', async () => {
    const { window, load, settle } = setUp();
    // As when another load of the page takes the place of one that is still going.
    const aborted = loadError('ERR_ABORTED', -3);

    const loading = load(true);
    settle().reject(aborted);

    await assert.rejects(loading, error => error === aborted);
    assert.deepEqual(window.done, []);
  });

  it('does not show a window that was closed after its page loaded', async () => {
    const { window, load, settle } = setUp();

    const loading = load(true);
    settle().resolve();
    window.destroyed = true;
    await loading;

    assert.deepEqual(window.done, []);
  });
});
