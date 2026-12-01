import assert from 'assert';
import { execFileSync } from 'child_process';
import * as fs from 'fs';
import fsPromises from 'fs/promises';
import { syncBuiltinESMExports } from 'module';
import * as os from 'os';
import * as path from 'path';
import { isWithinRealFolder, openShowableIn, readShowableIn, type ShowableFile } from '../../../src-main/file-server/showable-file.js';

describe('A file that the page may be given, opened by its real path (in main process)', () => {
  let root: string;
  let opened: string;
  let secret: string;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'plm-showable-file-'));
    opened = path.join(root, 'opened 写真');
    fs.mkdirSync(path.join(opened, 'day 1'), { recursive: true });
    fs.writeFileSync(path.join(opened, 'day 1', 'a.jpg'), 'photo');
    fs.mkdirSync(path.join(root, 'outside'));
    secret = path.join(root, 'outside', 'a.jpg');
    fs.writeFileSync(secret, 'not to be shown');
  });

  afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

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

  /** What openShowableIn() gives of `filePath`: the real path of the file, and what is read through its handle, which is then closed. */
  async function openedIn(filePath: string, folders = [opened]): Promise<{ path: string, text: string } | undefined> {
    const file = await openShowableIn(filePath, folders);
    if (!file)
      return undefined;
    try {
      return { path: file.path, text: await file.handle.readFile('utf8') };
    } finally {
      await file.handle.close();
    }
  }

  /**
   * What `run` gives while `swap` is done right before the first call of `name` of Node.js's fs/promises, as another
   * program could do at that moment.
   * fsPromises is the CommonJS module's object: showable-file.ts calls the function of fs/promises's ES module, whose
   * exports follow it once syncBuiltinESMExports() is called.
   */
  async function swappingBefore<T>(name: 'open' | 'lstat', swap: () => void, run: () => Promise<T>): Promise<T> {
    const module = fsPromises as unknown as Record<typeof name, (...args: unknown[]) => Promise<unknown>>;
    const original = module[name];
    let swapped = false;
    module[name] = (...args: unknown[]) => {
      if (!swapped) {
        swapped = true;
        swap();
      }
      return original(...args);
    };
    syncBuiltinESMExports();
    try {
      return await run();
    } finally {
      module[name] = original;
      syncBuiltinESMExports();
      assert(swapped, `The swap is done before ${name}().`);
    }
  }

  it('opens a file of an opened folder by its real path, also where the folder is reached through a link', async function () {
    const realFile = fs.realpathSync.native(path.join(opened, 'day 1', 'a.jpg'));
    assert.deepStrictEqual(await openedIn(path.join(opened, 'day 1', 'a.jpg')), { path: realFile, text: 'photo' });
    // An opened folder that is itself a link is taken at its real path.
    const linkedFolder = path.join(root, 'link to the opened folder');
    link(this, opened, linkedFolder, 'folder');
    assert.deepStrictEqual(await openedIn(path.join(linkedFolder, 'day 1', 'a.jpg'), [linkedFolder]), { path: realFile, text: 'photo' });
    assert.deepStrictEqual(await openedIn(path.join(opened, 'day 1', 'a.jpg'), [linkedFolder]), { path: realFile, text: 'photo' });
  });

  it('opens nothing of another folder, however the path is written, nor what is not a file', async () => {
    for (const filePath of [
      secret,
      `${opened}${path.sep}..${path.sep}outside${path.sep}a.jpg`,
      path.join(opened, 'day 1'),
      path.join(opened, 'missing.jpg'),
    ])
      assert.strictEqual(await openedIn(filePath), undefined, filePath);
  });

  it('opens nothing that a link in an opened folder leads to elsewhere, whether the link is the file or a folder on the way', async function () {
    link(this, secret, path.join(opened, 'link to a file.jpg'), 'file');
    link(this, path.join(root, 'outside'), path.join(opened, 'link to a folder'), 'folder');

    assert.strictEqual(await openedIn(path.join(opened, 'link to a file.jpg')), undefined);
    assert.strictEqual(await openedIn(path.join(opened, 'link to a folder', 'a.jpg')), undefined);
  });

  it('opens a named pipe in an opened folder at once, without waiting for a program to write in it, and gives nothing of it', async function () {
    if (process.platform === 'win32')
      this.skip(); // A named pipe of Windows is not in a folder.
    const pipe = path.join(opened, 'pipe.jpg');
    execFileSync('mkfifo', [pipe]);
    let timer: ReturnType<typeof setTimeout>;
    const waited = new Promise<'waited'>(resolve => { timer = setTimeout(() => resolve('waited'), 10_000); });
    assert.strictEqual(await Promise.race([openedIn(pipe), waited]), undefined);
    clearTimeout(timer);
  });

  it('opens nothing where the file was replaced with a link to a file elsewhere between the check of its real path and its open', async function () {
    const file = path.join(opened, 'day 1', 'a.jpg');
    // The link is made first, so that a test that cannot make one is skipped before the swap.
    const ready = path.join(opened, 'ready.jpg');
    link(this, secret, ready, 'file');
    const swap = () => fs.renameSync(ready, file);
    assert.strictEqual(await swappingBefore('open', swap, () => openedIn(file)), undefined);
    assert.strictEqual(fs.readFileSync(file, 'utf8'), 'not to be shown', 'The file was swapped.');
  });

  it('opens nothing where a folder on the way was replaced with a link to a folder elsewhere between the check and the open', async function () {
    const file = path.join(opened, 'day 1', 'a.jpg');
    const ready = path.join(opened, 'ready');
    link(this, path.join(root, 'outside'), ready, 'folder');
    const swap = () => {
      fs.renameSync(path.join(opened, 'day 1'), path.join(opened, 'day 1 before'));
      fs.renameSync(ready, path.join(opened, 'day 1'));
    };
    assert.strictEqual(await swappingBefore('open', swap, () => openedIn(file)), undefined);
    assert.strictEqual(fs.readFileSync(file, 'utf8'), 'not to be shown', 'The folder was swapped.');
  });

  it('opens nothing where the file was replaced with another between its open and the check of what it opened', async () => {
    const file = path.join(opened, 'day 1', 'a.jpg');
    const swap = () => {
      fs.renameSync(file, path.join(opened, 'day 1', 'a before.jpg'));
      fs.writeFileSync(file, 'another');
    };
    assert.strictEqual(await swappingBefore('lstat', swap, () => openedIn(file)), undefined);
  });

  it('reads the file that was checked through its handle, wherever its path leads once it is open', async function () {
    const file = path.join(opened, 'day 1', 'a.jpg');
    const ready = path.join(opened, 'ready.jpg');
    link(this, secret, ready, 'file');
    const showable = await openShowableIn(file, [opened]);
    try {
      fs.renameSync(file, path.join(opened, 'day 1', 'a before.jpg'));
      fs.renameSync(ready, file);
      assert.strictEqual(await showable.handle.readFile('utf8'), 'photo');
    } finally {
      await showable.handle.close();
    }
  });

  it('closes the file once it has been read, or has failed to be, and reads nothing that cannot be opened', async () => {
    let given: ShowableFile;
    const file = path.join(opened, 'day 1', 'a.jpg');
    assert.strictEqual(await readShowableIn(file, [opened], async showable => {
      given = showable;
      return showable.handle.readFile('utf8');
    }), 'photo');
    assert.strictEqual(given.handle.fd, -1, 'Closed.');
    await assert.rejects(readShowableIn(file, [opened], async showable => {
      given = showable;
      throw new Error('Not read.');
    }), /Not read/);
    assert.strictEqual(given.handle.fd, -1, 'Closed.');
    assert.strictEqual(await readShowableIn(secret, [opened], () => assert.fail('Not to be read.')), undefined);
  });

  it('compares real paths by their case, so that a sibling whose name differs in case only is another folder, on every system', () => {
    // A real path has the case of the file system. One that folded case, as macOS's and Windows's comparisons of the
    // opened folders do, would take a sibling on a case-sensitive volume, such as one of APFS, for the opened folder.
    const folder = path.join(path.sep, 'Volumes', 'Case', 'Photos');
    assert.strictEqual(isWithinRealFolder(path.join(path.sep, 'Volumes', 'Case', 'photos', 'secret.jpg'), folder), false);
    assert.strictEqual(isWithinRealFolder(path.join(path.sep, 'Volumes', 'Case', 'PHOTOS'), folder), false);
    assert.strictEqual(isWithinRealFolder(path.join(folder, 'a.jpg'), folder), true);
    assert.strictEqual(isWithinRealFolder(folder, folder), true);
    assert.strictEqual(isWithinRealFolder(`${folder}2${path.sep}a.jpg`, folder), false);
  });

  it('takes the case of a path as the file system does: one folder in any case where it ignores case, two where not', async () => {
    const folder = path.join(root, 'Case');
    fs.mkdirSync(folder);
    fs.writeFileSync(path.join(folder, 'a.jpg'), 'photo');
    const ignoresCase = fs.existsSync(path.join(root, 'case'));
    const realFile = fs.realpathSync.native(path.join(folder, 'a.jpg'));
    if (ignoresCase) {
      assert.deepStrictEqual(await openedIn(path.join(root, 'case', 'A.JPG'), [folder]), { path: realFile, text: 'photo' });
    } else {
      fs.mkdirSync(path.join(root, 'case'));
      fs.writeFileSync(path.join(root, 'case', 'secret.jpg'), 'not to be shown');
      assert.strictEqual(await openedIn(path.join(root, 'case', 'secret.jpg'), [folder]), undefined);
      assert.deepStrictEqual(await openedIn(path.join(folder, 'a.jpg'), [folder]), { path: realFile, text: 'photo' });
    }
  });
});
