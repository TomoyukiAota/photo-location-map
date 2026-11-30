import assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { gunzipSync } from 'zlib';
import { deletePhotoDataCache, photoDataCacheSize, readPhotos } from '../../../src-main/exif/photo-data-cache.js';
import type { ExifReadResult } from '../../../src-shared/exif/exif-read-result.js';

describe('The photo data cache (in main process)', () => {
  let root: string;
  let cacheDir: string;
  let folder: string;
  /** The paths that the reader was asked to read, in order. */
  let readPaths: string[];
  /** What the reader gives for a photo, by its name. */
  let resultOf: (filePath: string) => ExifReadResult;

  /** A reader of photos that counts what it reads. */
  const read = async (filePath: string): Promise<ExifReadResult> => {
    readPaths.push(filePath);
    return resultOf(filePath);
  };
  /** A clock an hour ahead, so that the photos written by the test are not taken for photos changed a moment ago. */
  const later = () => Date.now() + 3_600_000;
  const photo = (name: string, content = name) => {
    const filePath = path.join(folder, name);
    fs.writeFileSync(filePath, content);
    return filePath;
  };
  /** The names of the photos that the cache's file of `ofFolder` holds. */
  const cachedNames = (ofFolder: string): string[] => fs.readdirSync(cacheDir).filter(name => name.endsWith('.json.gz'))
    .map(name => JSON.parse(gunzipSync(fs.readFileSync(path.join(cacheDir, name))).toString('utf8')))
    .filter(file => file.folder === ofFolder).flatMap(file => Object.keys(file.photos)).sort();

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'plm-photo-data-cache-'));
    cacheDir = path.join(root, 'cache');
    folder = path.join(root, 'photos');
    fs.mkdirSync(folder);
    readPaths = [];
    resultOf = filePath => ({
      parse: 'ok', parseMs: 5, thumbnailMs: 3, frame: { width: 4032, height: 3024 },
      output: { DateTimeOriginal: new Date(Date.UTC(2017, 11, 16, 11, 11, 22)), latitude: 34.7, longitude: 135.2, Orientation: 6, Make: path.basename(filePath) },
      thumbnail: { kind: 'jpeg', width: 120, height: 160 },
    });
  });
  afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

  it('reads each photo once, and gives it from the cache the next time as it was read, without the times of reading', async () => {
    const photos = [photo('a.jpg'), photo('b.jpg')];
    const first = await readPhotos(photos, read, cacheDir, later);
    assert.deepStrictEqual(readPaths, photos);
    assert.strictEqual(first.fromCache, 0);

    const again = await readPhotos(photos, read, cacheDir, later);
    assert.deepStrictEqual(readPaths, photos, 'Nothing is read again.');
    assert.strictEqual(again.fromCache, 2);
    assert.deepStrictEqual(again.results, first.results.map(result => ({ ...result, parseMs: 0, thumbnailMs: 0 })));
    const date = again.results[0].parse === 'ok' ? again.results[0].output.DateTimeOriginal : undefined;
    assert(date instanceof Date && date.getTime() === Date.UTC(2017, 11, 16, 11, 11, 22), 'The date is a Date again.');
  });

  it('reads a photo again when its size, its modification time or its ctime changed, even with its modification time set back', async () => {
    const [a, b, c] = [photo('a.jpg', 'aaaa'), photo('b.jpg', 'bbbb'), photo('c.jpg', 'cccc')];
    await readPhotos([a, b, c], read, cacheDir, later);
    readPaths = [];
    // a: another size; b: another modification time; c: rewritten at the same size, with its modification time set
    // back, as exiftool -P does, which only its ctime tells.
    const { atime, mtime } = fs.statSync(c);
    fs.writeFileSync(a, 'aaaaa');
    fs.utimesSync(b, atime, new Date(mtime.getTime() - 60_000));
    await new Promise(resolve => setTimeout(resolve, 20));
    fs.writeFileSync(c, 'CCCC');
    fs.utimesSync(c, atime, mtime);
    assert.strictEqual(fs.statSync(c).mtimeMs, mtime.getTime(), 'The modification time was set back.');

    const again = await readPhotos([a, b, c], read, cacheDir, later);
    assert.deepStrictEqual(readPaths, [a, b, c]);
    assert.strictEqual(again.fromCache, 0);
  });

  it('keeps no photo changed a moment ago, as its next change may come within the precision of its times', async () => {
    const photos = [photo('a.jpg')];
    await readPhotos(photos, read, cacheDir);
    await readPhotos(photos, read, cacheDir);
    assert.deepStrictEqual(readPaths, [...photos, ...photos]);
  });

  it('keeps no photo that could not be read, nor one whose EXIF thumbnail comes with its bytes', async () => {
    const [failed, other, empty] = [photo('failed.jpg'), photo('other.tif'), photo('empty.jpg')];
    resultOf = filePath => filePath === failed ? { parse: 'failed', error: 'Error: EIO' }
      : filePath === other ? { parse: 'ok', output: {}, frame: null, thumbnail: { kind: 'other', bytes: new Uint8Array([1, 2]) }, parseMs: 1, thumbnailMs: 1 }
        : { parse: 'empty' };
    await readPhotos([failed, other, empty], read, cacheDir, later);
    readPaths = [];

    const again = await readPhotos([failed, other, empty], read, cacheDir, later);
    assert.deepStrictEqual(readPaths, [failed, other]);
    assert.strictEqual(again.fromCache, 1);
    assert.deepStrictEqual(again.results[2], { parse: 'empty' });
  });

  it('leaves out the photos that are no longer there when it writes a folder\'s file anew, and keeps those of other requests', async () => {
    const [a, b, c] = [photo('a.jpg'), photo('b.jpg'), photo('c.jpg')];
    await readPhotos([a, b], read, cacheDir, later);
    assert.deepStrictEqual(cachedNames(folder), ['a.jpg', 'b.jpg']);
    fs.rmSync(b);

    // A request of c alone, as the photos of a large folder come in several: a is still there, b is not.
    await readPhotos([c], read, cacheDir, later);
    assert.deepStrictEqual(cachedNames(folder), ['a.jpg', 'c.jpg']);
  });

  it('keeps the photos of each folder apart, in the order asked', async () => {
    const other = path.join(root, 'other photos');
    fs.mkdirSync(other);
    const inOther = path.join(other, 'a.jpg');
    fs.writeFileSync(inOther, 'another a');
    const a = photo('a.jpg');
    await readPhotos([a, inOther], read, cacheDir, later);

    const again = await readPhotos([inOther, a], read, cacheDir, later);
    assert.strictEqual(again.fromCache, 2);
    assert.deepStrictEqual(again.results.map(result => result.parse === 'ok' && result.output.Make), ['a.jpg', 'a.jpg']);
    assert.deepStrictEqual(cachedNames(folder), ['a.jpg']);
    assert.deepStrictEqual(cachedNames(other), ['a.jpg']);
  });

  it('reads the photos again when the cache\'s file cannot be read', async () => {
    const photos = [photo('a.jpg')];
    await readPhotos(photos, read, cacheDir, later);
    for (const name of fs.readdirSync(cacheDir))
      fs.writeFileSync(path.join(cacheDir, name), 'not gzip');

    const again = await readPhotos(photos, read, cacheDir, later);
    assert.strictEqual(again.fromCache, 0);
    assert.deepStrictEqual(cachedNames(folder), ['a.jpg'], 'The file is written anew.');
  });

  it('measures and deletes what the cache holds, after which the photos are read again', async () => {
    const photos = [photo('a.jpg'), photo('b.jpg')];
    assert.strictEqual(await photoDataCacheSize(cacheDir), 0, 'No cache yet.');
    await readPhotos(photos, read, cacheDir, later);
    assert(await photoDataCacheSize(cacheDir) > 0);

    await deletePhotoDataCache(cacheDir);
    assert.strictEqual(await photoDataCacheSize(cacheDir), 0);
    assert(fs.existsSync(cacheDir), 'The folder stays, as a file manager can have it open.');
    readPaths = [];
    assert.strictEqual((await readPhotos(photos, read, cacheDir, later)).fromCache, 0);
    assert.deepStrictEqual(readPaths, photos);
  });
});
