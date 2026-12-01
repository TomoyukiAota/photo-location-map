import assert from 'assert';
import { EventEmitter } from 'events';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { app, protocol, type WebContents } from 'electron';
import { forgetUserChosenFolders, rememberUserChosenFolder } from '../../../src-main/ipc/user-chosen-folders.js';
import { grantPhoto, isViewerPage, keepOnViewerPages, photoFor, photoMimeType, respondToPhotoRequest } from '../../../src-main/photo-data-viewer/photo-delivery.js';
import { getPhotoDataViewerServerUrl } from '../../../src-main/photo-data-viewer/photo-data-viewer-server-config.js';
import { makeCr3Fixture, makeJpeg } from '../../test-util/cr3-fixture.mjs';

// A stand-in for the web contents of a window of Photo Data Viewer: its events are emitted by the test.
class Contents extends EventEmitter {
  private destroyed = false;
  public isDestroyed() { return this.destroyed; }
  public destroy() { this.destroyed = true; this.emit('destroyed'); }
}
const asWebContents = (contents: Contents) => contents as unknown as WebContents;
const viewerOrigin = new URL(getPhotoDataViewerServerUrl()).origin;
const navigate = (contents: Contents, url: string, details: Partial<{ isMainFrame: boolean, isSameDocument: boolean }> = {}) =>
  contents.emit('did-start-navigation', { url, isMainFrame: true, isSameDocument: false, ...details });
// What protocol.handle passes for the viewer's fetch(): the URL, the mode and the referrer, which Chromium sets from the
// page. It passes no Origin header.
const request = (url: string, referrer = `${viewerOrigin}/`, mode: RequestMode = 'cors') =>
  ({ url, referrer, mode, headers: new Headers() }) as unknown as Request;

/**
 * What `run` gives while every URL of Node.js has the parts of `other`, as a URL made while code that the inspector ran
 * parsed another had them in the e2e suite (src-main/file-server/app-page.ts). They are each URL's own again once `run`
 * has returned: for a handler, at its first await.
 */
function withPartsOf<T>(other: string, run: () => T): T {
  const names = ['protocol', 'host', 'hostname', 'port', 'pathname', 'search', 'hash', 'origin'] as const;
  const otherUrl = new URL(other);
  const values = names.map(name => [name, otherUrl[name]] as const);
  const descriptors = names.map(name => [name, Object.getOwnPropertyDescriptor(URL.prototype, name)!] as const);
  for (const [name, value] of values)
    Object.defineProperty(URL.prototype, name, { configurable: true, get: () => value });
  try {
    return run();
  } finally {
    for (const [name, descriptor] of descriptors)
      Object.defineProperty(URL.prototype, name, descriptor);
  }
}

describe('The photo of Photo Data Viewer\'s window (in main process)', () => {
  let root: string;
  let photo: { name: string, path: string };
  before(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'plm-photo-delivery-'));
    photo = { name: '写真 # 50%.JPG', path: path.join(root, '写真 # 50%.JPG') };
    fs.writeFileSync(photo.path, Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]));
  });
  after(() => fs.rmSync(root, { recursive: true, force: true }));

  it('has the MIME type that mime-types gave the viewer for the extension, or none', () => {
    for (const [name, type] of [['a.jpg', 'image/jpeg'], ['A.JPEG', 'image/jpeg'], ['a.jpe', 'image/jpeg'], ['a.HEIC', 'image/heic'],
      ['a.heif', 'image/heif'], ['a.png', 'image/png'], ['a.tif', 'image/tiff'], ['a.TIFF', 'image/tiff'], ['a.webp', 'image/webp'],
      ['a.jfif', ''], ['a', ''], ['a.mov', '']])
      assert.strictEqual(photoMimeType(name), type, name);
  });

  it('gives the window\'s page a URL that only the viewer\'s origin can read the photo from', async () => {
    const contents = new Contents();
    grantPhoto(asWebContents(contents), photo);
    const given = await photoFor(asWebContents(contents), 'url');
    assert.deepStrictEqual({ name: given.name, type: given.type }, { name: photo.name, type: 'image/jpeg' });
    assert.ok('url' in given && /^plm-photo:\/\/photo\/[0-9a-f]{64}$/.test(given.url), JSON.stringify(given));
    if (!('url' in given)) return;
    const answer = await respondToPhotoRequest(request(given.url));
    assert.strictEqual(answer.status, 200);
    // The photo's headers alone, not the file's, such as its Last-Modified time.
    assert.deepStrictEqual([...answer.headers], [
      ['access-control-allow-origin', viewerOrigin], ['cache-control', 'no-store'], ['content-type', 'image/jpeg']]);
    assert.deepStrictEqual(Buffer.from(await answer.arrayBuffer()), fs.readFileSync(photo.path));
    // Another page, one that sends no referrer, and a request that Chromium's CORS check would not cover.
    assert.strictEqual((await respondToPhotoRequest(request(given.url, 'https://example.com/'))).status, 403);
    assert.strictEqual((await respondToPhotoRequest(request(given.url, ''))).status, 403);
    assert.strictEqual((await respondToPhotoRequest(request(given.url, `${viewerOrigin}/`, 'no-cors'))).status, 403);
    const anotherToken = given.url.slice(0, -1) + (given.url.endsWith('0') ? '1' : '0');
    assert.strictEqual((await respondToPhotoRequest(request(anotherToken))).status, 404);
    contents.destroy();
  });

  // The handler reads the photo's token, and the origin of the page that asks, from the addresses themselves, so that a
  // URL of Node.js whose parts are another URL's, such as a file: URL that code which the e2e suite evaluates in the main
  // process parses, does not change the answer (photo-delivery.ts, and app-page.spec.em.main.ts for the main window).
  it('answers the photo to the viewer\'s page alone whatever parts a URL that Node.js parses meanwhile has', async () => {
    const contents = new Contents();
    grantPhoto(asWebContents(contents), photo);
    const given = await photoFor(asWebContents(contents), 'url');
    if (!('url' in given)) throw new Error('No URL');
    const other = 'file:///C:/photos/a.jpg';
    const answer = await withPartsOf(other, () => respondToPhotoRequest(request(given.url)));
    assert.strictEqual(answer.status, 200);
    assert.strictEqual(answer.headers.get('access-control-allow-origin'), viewerOrigin);
    assert.deepStrictEqual(Buffer.from(await answer.arrayBuffer()), fs.readFileSync(photo.path));
    assert.strictEqual((await withPartsOf(other, () => respondToPhotoRequest(request(given.url, 'https://example.com/')))).status, 403);
    // The pages that the window may stay on and keep its photo for (keepOnViewerPages, grantPhoto).
    assert.deepStrictEqual(withPartsOf(other, () => [`${viewerOrigin}/?plmBridge=1`, 'https://example.com/'].map(url => isViewerPage(url))),
      [true, false]);
    contents.destroy();
  });

  // TL;DR: protocol.handle relays the photo of an answer that is still net.fetch's without JavaScript, as
  // photo-delivery.ts says, and streams any other through JavaScript.
  // Details: These are the conditions of relayUntouchedFetch in Electron's lib/browser/api/protocol.ts, which reads
  // the __fetch that net.fetch puts on its answer. After an upgrade of Electron that fails here, look again at how
  // protocol.handle answers, as for the files of the main window's page (app-page.spec.em.main.ts).
  it('answers with the Response of net.fetch itself, unread, which protocol.handle relays without JavaScript', async () => {
    const contents = new Contents();
    grantPhoto(asWebContents(contents), photo);
    const given = await photoFor(asWebContents(contents), 'url');
    if (!('url' in given)) throw new Error('No URL');
    const answer = await respondToPhotoRequest(request(given.url)) as Response & { __fetch?: { body: unknown } };
    assert.ok(answer.__fetch, 'The answer is not the Response of net.fetch.');
    assert.strictEqual(answer.body, answer.__fetch.body);
    assert.strictEqual(answer.bodyUsed, false);
    assert.strictEqual(answer.body?.locked, false);
    contents.destroy();
  });

  it('reads the photo past the app\'s own handler of file: URLs, and answers 404 when the photo is gone', async () => {
    // The app's handler (src-main/electron-main.ts) cannot read a path with "#" in it, as the photo's here has.
    await app.whenReady();
    protocol.handle('file', () => new Response(null, { status: 500 }));
    try {
      const contents = new Contents();
      const gone = { name: 'gone # 1.jpg', path: path.join(root, 'gone # 1.jpg') };
      grantPhoto(asWebContents(contents), photo);
      const given = await photoFor(asWebContents(contents), 'url');
      if (!('url' in given)) throw new Error('No URL');
      const answer = await respondToPhotoRequest(request(given.url));
      assert.strictEqual(answer.status, 200);
      assert.deepStrictEqual(Buffer.from(await answer.arrayBuffer()), fs.readFileSync(photo.path));
      grantPhoto(asWebContents(contents), gone);
      const missing = await photoFor(asWebContents(contents), 'url');
      if ('url' in missing) assert.strictEqual((await respondToPhotoRequest(request(missing.url))).status, 404);
      contents.destroy();
    } finally {
      protocol.unhandle('file');
    }
  });

  it('gives the bytes instead with the ipc transport', async () => {
    const contents = new Contents();
    grantPhoto(asWebContents(contents), photo);
    const given = await photoFor(asWebContents(contents), 'ipc');
    assert.ok('bytes' in given);
    if ('bytes' in given) assert.deepStrictEqual(Buffer.from(given.bytes), fs.readFileSync(photo.path));
    contents.destroy();
  });

  it('gives CR3 metadata and the embedded JPEG only to a viewer that opts in', async () => {
    const contents = new Contents();
    const preview = makeJpeg(48, 32);
    const raw = { name: 'Canon #1.CR3', path: path.join(root, 'Canon #1.CR3') };
    fs.writeFileSync(raw.path, makeCr3Fixture({ large: preview }));
    const { size, mtimeMs } = fs.statSync(raw.path);
    rememberUserChosenFolder(root);
    try {
      grantPhoto(asWebContents(contents), photo);
      const jpeg = await photoFor(asWebContents(contents), 'url', true);
      assert.ok('url' in jpeg);
      if (!('url' in jpeg)) return;
      assert.strictEqual((await respondToPhotoRequest(request(jpeg.url))).status, 200);

      grantPhoto(asWebContents(contents), raw);
      // Replacing the granted photo cannot keep a URL that would serve the original CR3.
      assert.strictEqual((await respondToPhotoRequest(request(jpeg.url))).status, 404);
      for (const transport of ['url', 'ipc'] as const) {
        await assert.rejects(photoFor(asWebContents(contents), transport), /does not support Canon CR3/);
        const given = await photoFor(asWebContents(contents), transport, true);
        assert.deepStrictEqual(Object.keys(given).sort(), ['exif', 'kind', 'lastModified', 'name', 'preview', 'size']);
        assert('kind' in given && given.kind === 'cr3');
        assert.strictEqual(given.name, raw.name);
        assert.strictEqual(given.size, size);
        assert.strictEqual(given.lastModified, mtimeMs);
        assert.strictEqual(given.exif?.Make, 'Canon');
        assert.deepStrictEqual(given.exif?.DateTimeOriginal, new Date(2026, 10, 28, 12, 34, 56));
        assert.strictEqual(given.exif?.latitude, -34 - 56 / 60);
        assert.strictEqual(given.exif?.longitude, -12 - 34 / 60);
        assert(given.preview);
        assert.strictEqual(given.preview.orientation, 6);
        assert.deepStrictEqual(Buffer.from(given.preview.bytes), preview.bytes);
      }
    } finally {
      contents.destroy();
      forgetUserChosenFolders();
    }
  });

  it('keeps CR3 metadata when there is no embedded preview', async () => {
    const contents = new Contents();
    const raw = { name: 'without preview.CR3', path: path.join(root, 'without preview.CR3') };
    fs.writeFileSync(raw.path, makeCr3Fixture());
    rememberUserChosenFolder(root);
    try {
      grantPhoto(asWebContents(contents), raw);
      const given = await photoFor(asWebContents(contents), 'url', true);
      assert('kind' in given && given.kind === 'cr3');
      assert.strictEqual(given.preview, null);
      assert.strictEqual(given.exif?.Make, 'Canon');
    } finally {
      contents.destroy();
      forgetUserChosenFolders();
    }
  });

  it('refuses to read CR3 outside the folder authorized by the user', async () => {
    const contents = new Contents();
    const raw = { name: 'other folder.CR3', path: path.join(root, 'other folder.CR3') };
    fs.writeFileSync(raw.path, makeCr3Fixture());
    const chosen = path.join(root, 'chosen');
    fs.mkdirSync(chosen);
    rememberUserChosenFolder(chosen);
    try {
      grantPhoto(asWebContents(contents), raw);
      await assert.rejects(photoFor(asWebContents(contents), 'url', true), /folder/i);
    } finally {
      contents.destroy();
      forgetUserChosenFolders();
    }
  });

  it('keeps the photo for a reload of the viewer, and revokes it for another origin, a closed window or a crash', async () => {
    for (const end of ['another origin', 'closed', 'crashed'] as const) {
      const contents = new Contents();
      grantPhoto(asWebContents(contents), photo);
      const given = await photoFor(asWebContents(contents), 'url');
      navigate(contents, `${viewerOrigin}/?plmBridge=1`);
      navigate(contents, 'https://example.com/', { isMainFrame: false });
      navigate(contents, `https://example.com/#same`, { isSameDocument: true });
      assert.strictEqual((await photoFor(asWebContents(contents), 'url')).name, photo.name, end);
      if (end === 'another origin') navigate(contents, 'https://example.com/');
      if (end === 'closed') contents.destroy();
      if (end === 'crashed') contents.emit('render-process-gone');
      await assert.rejects(photoFor(asWebContents(contents), 'url'), /no photo/, end);
      if ('url' in given) assert.strictEqual((await respondToPhotoRequest(request(given.url))).status, 404, end);
    }
  });

  it('gives each window its own photo', async () => {
    const [first, second] = [new Contents(), new Contents()];
    const other = { name: 'other.heic', path: path.join(root, 'other.heic') };
    fs.writeFileSync(other.path, 'heic');
    grantPhoto(asWebContents(first), photo);
    grantPhoto(asWebContents(second), other);
    const [one, two] = [await photoFor(asWebContents(first), 'url'), await photoFor(asWebContents(second), 'url')];
    assert.deepStrictEqual([one.name, two.name, two.type], [photo.name, 'other.heic', 'image/heic']);
    assert.notStrictEqual('url' in one && one.url, 'url' in two && two.url);
    first.destroy();
    assert.strictEqual((await photoFor(asWebContents(second), 'url')).name, 'other.heic');
    second.destroy();
  });

  it('keeps the window on the viewer\'s origin', () => {
    const contents = new Contents();
    keepOnViewerPages(asWebContents(contents));
    const navigate = (name: string, url: string) => {
      let prevented = false;
      contents.emit(name, { url, preventDefault: () => { prevented = true; } });
      return prevented;
    };
    assert.strictEqual(navigate('will-navigate', `${viewerOrigin}/?plmBridge=1`), false);
    assert.strictEqual(navigate('will-navigate', 'https://example.com/'), true);
    assert.strictEqual(navigate('will-navigate', 'file:///Users/a/photo.jpg'), true);
    assert.strictEqual(navigate('will-redirect', 'https://example.com/'), true);
  });

  it('takes the viewer\'s origin as its page', () => {
    assert.strictEqual(isViewerPage(`${viewerOrigin}/?plmBridge=1`), true);
    for (const url of ['https://example.com/', 'file:///index.html', '', undefined, 'not a url'])
      assert.strictEqual(isViewerPage(url), false, String(url));
  });
});
