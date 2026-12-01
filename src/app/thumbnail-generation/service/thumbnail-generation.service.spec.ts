import { computed, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ThumbnailQuality } from '../../../../src-shared/user-settings/thumbnail-quality';
import { ThumbnailSizeService } from '../../shared/thumbnail-size/thumbnail-size.service';
import { ThumbnailGenerationStatusBarService } from '../status-bar/service/thumbnail-generation-status-bar.service';

import { idleThumbnailGenerationStatus, ThumbnailGenerationService } from './thumbnail-generation.service';

function folder(...fileNames: string[]): DirectoryTree {
  return {
    path: '/photos', name: 'photos', type: 'directory',
    children: fileNames.map(name => ({ path: `/photos/${name}`, name, type: 'file', extension: name.slice(name.lastIndexOf('.')) })),
  } as DirectoryTree;
}

describe('ThumbnailGenerationService', () => {
  let service: ThumbnailGenerationService;
  /** The settings, as ThumbnailSizeService has them. */
  let quality: ReturnType<typeof signal<ThumbnailQuality>>;
  let size: ReturnType<typeof signal<number>>;

  beforeEach(() => {
    vi.useFakeTimers();
    quality = signal<ThumbnailQuality>('high');
    size = signal(400);
    TestBed.configureTestingModule({
      providers: [{ provide: ThumbnailSizeService, useValue: { quality, longerSide: computed(() => quality() === 'high' ? size() : 400) } }],
    });
    service = TestBed.inject(ThumbnailGenerationService);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('asks nothing of the cache for a folder without HEIF files', async () => {
    const state = vi.spyOn(window.plm.thumbnails, 'state');
    await service.setFolder(await service.checkThumbnailCache(folder('a.jpg')));
    expect(state).not.toHaveBeenCalled();
    expect(service.status()).toEqual(idleThumbnailGenerationStatus);
    expect(service.isGenerating()).toBe(false);
  });

  it('makes no thumbnail of a folder when it opens, at either quality: only those of the photos shown that the page could not make', async () => {
    // The main process says that these files have no thumbnail in the cache (test/angular/bridge-double.ts). The page
    // of a unit test has no WebCodecs, as a page that cannot decode HEVC: the main process made every thumbnail of high
    // quality of the folder from its opening before.
    const generate = vi.spyOn(window.plm.thumbnails, 'generate');
    for (const chosen of ['high', 'fast'] as const) {
      quality.set(chosen);
      await service.setFolder(await service.checkThumbnailCache(folder('a.heic', 'b.heic', 'c.jpg')));
      await vi.advanceTimersByTimeAsync(5000);
      expect(generate).not.toHaveBeenCalled();
      expect(service.isGenerating()).toBe(false);
      expect(service.status()).toEqual(idleThumbnailGenerationStatus);
      expect(service.isMade('/photos/a.heic')).toBe(false);
      expect(service.isCached('/photos/a.heic')).toBe(false);
    }
  });

  it('makes the thumbnails that the page could not, those asked for in a turn together, and shows them on the status bar', async () => {
    await service.setFolder(await service.checkThumbnailCache(folder('a.heic', 'b.heic', 'c.heic')));
    const generate = vi.spyOn(window.plm.thumbnails, 'generate');
    const statusBar = TestBed.inject(ThumbnailGenerationStatusBarService);
    service.generate('/photos/a.heic');
    service.generate('/photos/b.heic');
    service.generate('/photos/a.heic');
    await Promise.resolve();
    // Only the files to make: the folder's others are not sent with each request, as they were at its opening.
    expect(generate).toHaveBeenCalledExactlyOnceWith(['/photos/a.heic', '/photos/b.heic'], 400);
    expect(service.status()).toEqual({
      phase: 'generating', numOfGenerationRequiredThumbnails: 2, numOfProcessedThumbnails: 0, progressPercent: 0, result: null,
    });
    expect(service.isMade('/photos/a.heic')).toBe(true);
    expect(statusBar.visible()).toBe(true);

    service.generate('/photos/c.heic');
    await Promise.resolve();
    expect(generate).toHaveBeenLastCalledWith(['/photos/c.heic'], 400);
    expect(service.status()).toMatchObject({ phase: 'generating', numOfGenerationRequiredThumbnails: 3 });
  });

  it('reports the progress of a generation from the poll every 5 seconds, and is done once every thumbnail was attempted', async () => {
    await service.setFolder(await service.checkThumbnailCache(folder('a.heic', 'b.heic')));
    service.generate('/photos/a.heic');
    service.generate('/photos/b.heic');
    await Promise.resolve();
    await vi.advanceTimersByTimeAsync(5000);
    expect(service.status()).toMatchObject({ phase: 'generating', numOfProcessedThumbnails: 0, progressPercent: 0 });

    vi.spyOn(window.plm.thumbnails, 'state').mockImplementation(async filePaths => filePaths.map(filePath => ({
      attemptFinished: true, cacheAvailable: filePath.endsWith('a.heic'), thumbnailFilePath: `${filePath}.plm.jpg`,
    })));
    await vi.advanceTimersByTimeAsync(5000);
    expect(service.status()).toMatchObject({
      phase: 'done', numOfProcessedThumbnails: 2, progressPercent: 100,
      result: { errorOccurred: true, filePathsWithoutThumbnail: ['/photos/b.heic'] },
    });
    expect(service.isGenerating()).toBe(false);
  });

  it('drops the thumbnails that wait to be made for new settings, and makes none of the folder\'s itself at either quality', async () => {
    await service.setFolder(await service.checkThumbnailCache(folder('a.heic', 'b.heic')));
    const generate = vi.spyOn(window.plm.thumbnails, 'generate');
    service.generate('/photos/a.heic');
    await Promise.resolve();
    const cancel = vi.spyOn(window.plm.thumbnails, 'cancel');

    quality.set('fast');
    expect(service.thumbnailQuality()).toBe('fast');
    await service.applyThumbnailSettings();
    expect(cancel).toHaveBeenCalledOnce();
    expect(service.status()).toEqual(idleThumbnailGenerationStatus);
    expect(TestBed.inject(ThumbnailGenerationStatusBarService).visible()).toBe(false);
    expect(service.isMade('/photos/a.heic')).toBe(false);

    quality.set('high');
    await service.applyThumbnailSettings();
    await vi.advanceTimersByTimeAsync(5000);
    expect(generate).toHaveBeenCalledOnce();
    expect(service.isGenerating()).toBe(false);
  });

  it('looks up the thumbnails of the cache again at Fast, so that one at another size is not taken for cached', async () => {
    // At the folder's open, the cache has a's thumbnail at 800 pixels, b's at 400 and 800, c's at neither.
    const cachedAt = new Map([['/photos/a.heic', [800]], ['/photos/b.heic', [400, 800]], ['/photos/c.heic', []]]);
    vi.spyOn(window.plm.thumbnails, 'state').mockImplementation(async (filePaths, longerSide) => filePaths.map(filePath => ({
      attemptFinished: cachedAt.get(filePath).includes(longerSide), cacheAvailable: cachedAt.get(filePath).includes(longerSide),
      thumbnailFilePath: `${filePath}.plm.jpg`,
    })));
    size.set(800);
    await service.setFolder(await service.checkThumbnailCache(folder('a.heic', 'b.heic', 'c.heic')));
    expect(['a', 'b', 'c'].map(name => service.isCached(`/photos/${name}.heic`))).toEqual([true, true, false]);
    // The main process makes c's at 800 meanwhile, and the cache happens to have one of 400 too: one of this session.
    cachedAt.set('/photos/c.heic', [400, 800]);

    quality.set('fast');
    await service.applyThumbnailSettings();
    // a's is not at 400, which Fast asks for; c's was not in the cache when the folder was opened.
    expect(['a', 'b', 'c'].map(name => service.isCached(`/photos/${name}.heic`))).toEqual([false, true, false]);
  });

  it('looks up the thumbnails of the cache again at a new size, for the photos shown to ask for theirs at it', async () => {
    const state = vi.spyOn(window.plm.thumbnails, 'state');
    await service.setFolder(await service.checkThumbnailCache(folder('a.heic', 'b.heic')));
    expect(state).toHaveBeenLastCalledWith(['/photos/a.heic', '/photos/b.heic'], 400);
    service.generate('/photos/a.heic');
    await Promise.resolve();
    const cancel = vi.spyOn(window.plm.thumbnails, 'cancel');
    const generate = vi.spyOn(window.plm.thumbnails, 'generate');

    size.set(800);
    await service.applyThumbnailSettings();
    expect(cancel).toHaveBeenCalledOnce();
    expect(state).toHaveBeenLastCalledWith(['/photos/a.heic', '/photos/b.heic'], 800);
    expect(generate).not.toHaveBeenCalled();

    service.generate('/photos/a.heic');
    await Promise.resolve();
    expect(generate).toHaveBeenCalledExactlyOnceWith(['/photos/a.heic'], 800);
  });
});
