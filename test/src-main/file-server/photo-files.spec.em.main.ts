import assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { openShowable, respondToPhotoFileRequest } from '../../../src-main/file-server/photo-files.js';
import { openShowableIn } from '../../../src-main/file-server/showable-file.js';
import { forgetUserChosenFolders, rememberUserChosenFolder } from '../../../src-main/ipc/user-chosen-folders.js';
import {
  exifThumbnailOrientationOf, exifThumbnailUrl, madeThumbnailUrl, photoFilePathOf, photoFileUrl,
} from '../../../src-shared/main-window-schemes.js';
import { repositoryPath } from '../../test-util/repository.js';

describe('The photos of the main window\'s page (in main process)', () => {
  let root: string;
  let opened: string;
  let cache: string;
  let photo: string;
  let camerasPhoto: string;
  let secret: string;

  before(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'plm-photo-files-'));
    opened = path.join(root, 'opened 写真 # 100%');
    cache = path.join(root, 'cache');
    fs.mkdirSync(path.join(opened, 'day 1'), { recursive: true });
    fs.mkdirSync(path.join(root, 'outside'), { recursive: true });
    fs.mkdirSync(cache, { recursive: true });
    // Characters that an address would read otherwise, in a name that every file system takes (Windows takes no "?").
    photo = path.join(opened, 'day 1', 'IMG #1 50%.jpg');
    fs.writeFileSync(photo, 'photo');
    // A photo with a thumbnail in its EXIF data, of 160 x 120.
    camerasPhoto = path.join(opened, 'day 1', 'IMG_4676.JPG');
    fs.copyFileSync(repositoryPath('test', 'test-resources', 'actual-photos', 'Kobe', 'IMG_4676.JPG'), camerasPhoto);
    secret = path.join(root, 'outside', 'secret.jpg');
    fs.writeFileSync(secret, 'not to be shown');
    fs.writeFileSync(path.join(cache, 'IMG_0002.HEIC.plm.jpg'), 'thumbnail');
  });

  after(() => {
    forgetUserChosenFolders();
    fs.rmSync(root, { recursive: true, force: true });
  });

  /** The answer to a request of the page, as protocol.handle gives it, with only what the handler reads. */
  const respond = (url: string, method = 'GET') => respondToPhotoFileRequest({ url, method } as Request,
    filePath => openShowableIn(filePath, [opened, cache]));

  /** Makes a link, or skips the test where links cannot be made, as on Windows without the right to. */
  function link(context: Mocha.Context, target: string, at: string, kind: 'file' | 'folder'): void {
    try {
      fs.symlinkSync(target, at, kind === 'folder' && process.platform === 'win32' ? 'junction' : kind === 'folder' ? 'dir' : 'file');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EPERM')
        context.skip();
      throw error;
    }
  }

  it('gives an address whose path comes back whole, whatever its characters, with only unreserved ones unescaped', () => {
    for (const filePath of [photo, 'C:\\Users\\a b\\写真\\#1 %20.jpg', '/a/b?c#d', "/photos/(private)/it's a!*.jpg"]) {
      const url = photoFileUrl(filePath);
      assert.match(url, /^plm-file:\/\/local\/[\w.~%-]*$/, url);
      assert.strictEqual(photoFilePathOf(url), filePath, filePath);
    }
    for (const url of ['plm-file://other/%2Fa.jpg', 'plm-app://app/index.html', 'file:///a.jpg', 'plm-file://local/%E0%A4%A'])
      assert.strictEqual(photoFilePathOf(url), undefined, url);
  });

  it('answers a photo of an opened folder, and a thumbnail that the app made, with the headers that Chromium gave them', async () => {
    const shown = await respond(photoFileUrl(photo));
    assert.strictEqual(shown.status, 200);
    assert.strictEqual(await shown.text(), 'photo');
    assert.strictEqual(shown.headers.get('content-type'), 'image/jpeg');
    assert.strictEqual(shown.headers.get('last-modified'), fs.statSync(photo).mtime.toUTCString());

    const thumbnail = await respond(photoFileUrl(path.join(cache, 'IMG_0002.HEIC.plm.jpg')));
    assert.strictEqual(thumbnail.status, 200);
    assert.strictEqual(await thumbnail.text(), 'thumbnail');
    assert.strictEqual(thumbnail.headers.get('content-type'), 'image/jpeg');

    const png = path.join(opened, 'day 1', 'scan.PNG');
    fs.writeFileSync(png, 'png');
    assert.strictEqual((await respond(photoFileUrl(png))).headers.get('content-type'), 'image/png');
  });

  it('lets the app\'s page alone read what it answers, for the search for faces', async () => {
    for (const filePath of [photo, path.join(cache, 'IMG_0002.HEIC.plm.jpg')])
      assert.strictEqual((await respond(photoFileUrl(filePath))).headers.get('access-control-allow-origin'), 'plm-app://app');
    // What is not answered allows nothing.
    assert.strictEqual((await respond(photoFileUrl(secret))).headers.get('access-control-allow-origin'), null);
    // In live reload, the page is ng serve's, whatever origin a request names.
    const request = { url: photoFileUrl(photo), method: 'GET', headers: new Headers({ Origin: 'https://example.com' }) } as Request;
    const devServerAnswer = await respondToPhotoFileRequest(request, filePath => openShowableIn(filePath, [opened]), 'http://localhost:4200');
    assert.strictEqual(devServerAnswer.headers.get('access-control-allow-origin'), 'http://localhost:4200');
  });

  it('gives an address of a photo\'s EXIF thumbnail whose path comes back whole, with the orientation, which no other address has', () => {
    const url = exifThumbnailUrl(photo, 6, 1764460800000);
    assert.strictEqual(photoFilePathOf(url), photo);
    assert.strictEqual(exifThumbnailOrientationOf(url), 6);
    assert.notStrictEqual(url, exifThumbnailUrl(photo, 6, 1764460800001), 'A photo changed since has another address.');
    for (const other of [photoFileUrl(photo), madeThumbnailUrl(photo, 400), photoFileUrl('/a/b?exif-thumbnail=6')])
      assert.strictEqual(exifThumbnailOrientationOf(other), undefined, other);
  });

  it('answers the EXIF thumbnail of a photo of an opened folder, turned as its address says, for the app\'s page alone', async () => {
    const answer = await respond(exifThumbnailUrl(camerasPhoto, 6, 0));
    assert.strictEqual(answer.status, 200);
    assert.strictEqual(answer.headers.get('content-type'), 'image/jpeg');
    assert.strictEqual(answer.headers.get('access-control-allow-origin'), 'plm-app://app');
    const jpeg = new Uint8Array(await answer.arrayBuffer());
    // The EXIF segment of the orientation alone, right after the SOI, which says 6 (orientedJpeg()).
    assert.deepStrictEqual([...jpeg.subarray(0, 4)], [0xff, 0xd8, 0xff, 0xe1]);
    assert.strictEqual(jpeg[31], 6);
    assert(jpeg.length < 20000, 'The thumbnail, not the photo.');
  });

  it('answers nothing for the EXIF thumbnail of a file without one, or of a photo of another folder', async () => {
    assert.strictEqual((await respond(exifThumbnailUrl(photo, 1, 0))).status, 404);
    const elsewhere = path.join(root, 'outside', 'IMG_4676.JPG');
    fs.copyFileSync(camerasPhoto, elsewhere);
    assert.strictEqual((await respond(exifThumbnailUrl(elsewhere, 1, 0))).status, 404);
  });

  it('answers nothing of another folder, as a file that is not there, however the path is written', async () => {
    for (const filePath of [
      secret,
      `${opened}${path.sep}..${path.sep}outside${path.sep}secret.jpg`,
      path.join('outside', 'secret.jpg'),
      path.join(opened, 'day 1'),
      path.join(opened, 'missing.jpg'),
    ])
      assert.strictEqual((await respond(photoFileUrl(filePath))).status, 404, filePath);
    assert.strictEqual((await respond(`plm-file://other/${encodeURIComponent(photo)}`)).status, 404);
    assert.strictEqual((await respond('plm-file://local/%E0%A4%A')).status, 404);
  });

  it('answers nothing that a link in an opened folder leads to elsewhere, whether the link is the file or a folder on the way', async function () {
    link(this, secret, path.join(opened, 'link to a file.jpg'), 'file');
    link(this, path.join(root, 'outside'), path.join(opened, 'link to a folder'), 'folder');

    assert.strictEqual((await respond(photoFileUrl(path.join(opened, 'link to a file.jpg')))).status, 404);
    assert.strictEqual((await respond(photoFileUrl(path.join(opened, 'link to a folder', 'secret.jpg')))).status, 404);
  });

  it('answers a photo of an opened folder that is itself a link, by the folder\'s real path', async function () {
    const linkedFolder = path.join(root, 'link to the opened folder');
    link(this, opened, linkedFolder, 'folder');

    const shown = await respondToPhotoFileRequest({ url: photoFileUrl(path.join(linkedFolder, 'day 1', 'IMG #1 50%.jpg')), method: 'GET' } as Request,
      filePath => openShowableIn(filePath, [linkedFolder]));
    assert.strictEqual(shown.status, 200);
    assert.strictEqual(await shown.text(), 'photo');
  });

  it('answers the photo and the EXIF thumbnail of the file that was checked, read through its handle, wherever its path leads then', async function () {
    // The main process read them by the path after the check, where another program could have put a link in between.
    link(this, secret, path.join(root, 'a link can be made'), 'file');
    /** Opens the photo at `filePath` as the page may, then replaces it with a link to a file of another folder. */
    const openThenSwap = async (filePath: string) => {
      const file = await openShowableIn(filePath, [opened]);
      fs.renameSync(filePath, `${filePath} before`);
      fs.symlinkSync(secret, filePath, 'file');
      return file;
    };
    const photoToSwap = path.join(opened, 'day 1', 'photo to swap.JPG');
    fs.copyFileSync(camerasPhoto, photoToSwap);
    const answer = await respondToPhotoFileRequest({ url: photoFileUrl(photoToSwap), method: 'GET' } as Request, openThenSwap);
    assert.deepStrictEqual(Buffer.from(await answer.arrayBuffer()), fs.readFileSync(camerasPhoto));

    const thumbnailToSwap = path.join(opened, 'day 1', 'thumbnail to swap.JPG');
    fs.copyFileSync(camerasPhoto, thumbnailToSwap);
    const thumbnail = await respondToPhotoFileRequest({ url: exifThumbnailUrl(thumbnailToSwap, 1, 0), method: 'GET' } as Request, openThenSwap);
    assert.strictEqual(thumbnail.status, 200, 'The thumbnail of the photo, not of the file of the link, which has none.');
    assert.deepStrictEqual([...new Uint8Array(await thumbnail.arrayBuffer()).subarray(0, 2)], [0xff, 0xd8]);
  });

  it('only reads', async () => {
    assert.strictEqual((await respond(photoFileUrl(photo), 'POST')).status, 405);
  });

  it('lets the page show the files of the folders that the user opened', async () => {
    // The thumbnail cache is the user's own here (PLM_TEST_ROOT is not set), so it is left alone: the tests above take
    // a cache of their own, and the e2e suite shows the thumbnails of its profile's.
    const pathOf = async (filePath: string) => {
      const file = await openShowable(filePath);
      await file?.handle.close();
      return file?.path;
    };
    forgetUserChosenFolders();
    assert.strictEqual(await pathOf(photo), undefined);
    rememberUserChosenFolder(opened);
    // The native real path, as fs.promises.realpath gives it: on Windows, with a short name of a folder (RUNNER~1) long.
    assert.strictEqual(await pathOf(photo), fs.realpathSync.native(photo));
    assert.strictEqual(await pathOf(secret), undefined);
  });
});
