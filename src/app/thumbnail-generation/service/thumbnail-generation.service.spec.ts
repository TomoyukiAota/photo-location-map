import { computed, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Logger } from '../../../../src-shared/log/logger';
import { ThumbnailQuality } from '../../../../src-shared/user-settings/thumbnail-quality';
import { ThumbnailSizeService } from '../../shared/thumbnail-size/thumbnail-size.service';

import { ThumbnailGenerationService } from './thumbnail-generation.service';

describe('ThumbnailGenerationService', () => {
  let service: ThumbnailGenerationService;
  /** The settings, as ThumbnailSizeService has them. */
  let quality: ReturnType<typeof signal<ThumbnailQuality>>;
  let size: ReturnType<typeof signal<number>>;
  /** The sizes at which the cache has each photo's thumbnail, by the photo's path; none for the others. */
  let cachedAt: Map<string, number[]>;

  beforeEach(() => {
    vi.useFakeTimers();
    quality = signal<ThumbnailQuality>('high');
    size = signal(400);
    cachedAt = new Map();
    vi.spyOn(window.plm.thumbnails, 'state').mockImplementation(async (filePaths, longerSide) => filePaths.map(filePath => ({
      attemptFinished: (cachedAt.get(filePath) ?? []).includes(longerSide),
      cacheAvailable: (cachedAt.get(filePath) ?? []).includes(longerSide),
      thumbnailFilePath: `${filePath}.plm.jpg`,
    })));
    TestBed.configureTestingModule({
      providers: [{ provide: ThumbnailSizeService, useValue: { quality, longerSide: computed(() => quality() === 'high' ? size() : 400) } }],
    });
    service = TestBed.inject(ThumbnailGenerationService);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('asks the cache nothing when a folder opens, at either quality, and makes no thumbnail of it', async () => {
    const generate = vi.spyOn(window.plm.thumbnails, 'generate');
    for (const chosen of ['high', 'fast'] as const) {
      quality.set(chosen);
      await service.setFolder();
      await vi.advanceTimersByTimeAsync(5000);
      expect(window.plm.thumbnails.state).not.toHaveBeenCalled();
      expect(generate).not.toHaveBeenCalled();
    }
  });

  it('asks the cache about the photos that places show in a turn together, at the size that the settings choose', async () => {
    await service.setFolder();
    cachedAt.set('/photos/a.heic', [800]);
    cachedAt.set('/photos/b.heic', [400]);
    size.set(800);
    const answers = Promise.all(['/photos/a.heic', '/photos/b.heic', '/photos/a.heic'].map(path => service.cachedThumbnailOf(path)));
    const a = { filePath: '/photos/a.heic.plm.jpg', longerSide: 800 };
    expect(await answers).toEqual([a, null, a]);
    expect(window.plm.thumbnails.state).toHaveBeenCalledExactlyOnceWith(['/photos/a.heic', '/photos/b.heic'], 800);

    // A later turn is asked about on its own.
    expect(await service.cachedThumbnailOf('/photos/b.heic')).toBeNull();
    expect(window.plm.thumbnails.state).toHaveBeenLastCalledWith(['/photos/b.heic'], 800);
  });

  it('takes a photo that cannot be asked about for one without a thumbnail in the cache', async () => {
    vi.mocked(window.plm.thumbnails.state).mockRejectedValueOnce(new Error('The main process did not answer.'));
    const error = vi.spyOn(Logger, 'error').mockImplementation(() => {});
    expect(await service.cachedThumbnailOf('/photos/a.heic')).toBeNull();
    expect(error).toHaveBeenCalledOnce();
  });

  it('at Fast, takes no thumbnail that the main process was asked to make since the folder opened', async () => {
    // a's thumbnail was in the cache when the folder opened; b's is made at High in this session, at 400 too.
    await service.setFolder();
    cachedAt.set('/photos/a.heic', [400]);
    service.generate('/photos/b.heic');
    await Promise.resolve();
    cachedAt.set('/photos/b.heic', [400]);
    /** Whether the cache answers with a thumbnail of each photo. */
    const found = async (...paths: string[]) => (await Promise.all(paths.map(path => service.cachedThumbnailOf(path)))).map(answer => answer !== null);
    expect(await found('/photos/a.heic', '/photos/b.heic')).toEqual([true, true]);

    quality.set('fast');
    await service.applyThumbnailSettings();
    // Fast shows the small thumbnail that b holds, rather than the one of high quality made in this session.
    expect(await found('/photos/a.heic', '/photos/b.heic')).toEqual([true, false]);

    quality.set('high');
    await service.applyThumbnailSettings();
    expect(await found('/photos/b.heic')).toEqual([true]);
    // Another folder: b is no longer one made in it.
    await service.setFolder();
    quality.set('fast');
    expect(await found('/photos/b.heic')).toEqual([true]);
  });

  it('makes the thumbnails that the page could not, those asked for in a turn together', async () => {
    await service.setFolder();
    const generate = vi.spyOn(window.plm.thumbnails, 'generate');
    service.generate('/photos/a.heic');
    service.generate('/photos/b.heic');
    service.generate('/photos/a.heic');
    await Promise.resolve();
    // Only the files to make: the folder's others are not sent with each request, as they were at its opening.
    expect(generate).toHaveBeenCalledExactlyOnceWith(['/photos/a.heic', '/photos/b.heic'], 400);
    expect(service.isMade('/photos/a.heic')).toBe(true);

    service.generate('/photos/c.heic');
    service.generate('/photos/a.heic');
    await Promise.resolve();
    expect(generate).toHaveBeenLastCalledWith(['/photos/c.heic'], 400);
    expect(generate).toHaveBeenCalledTimes(2);
  });

  it('drops the thumbnails that wait to be made when another folder opens, once any was asked for', async () => {
    const cancel = vi.spyOn(window.plm.thumbnails, 'cancel');
    await service.setFolder();
    await service.setFolder();
    expect(cancel).not.toHaveBeenCalled();

    service.generate('/photos/a.heic');
    await Promise.resolve();
    await service.setFolder();
    expect(cancel).toHaveBeenCalledOnce();
    expect(service.isMade('/photos/a.heic')).toBe(false);
  });

  it('asks nothing of the photos asked for in the turn that another folder opens in, or new settings apply in', async () => {
    await service.setFolder();
    const generate = vi.spyOn(window.plm.thumbnails, 'generate');

    // A photo of the previous folder asked for in the same turn as the next folder is taken: its request, which a
    // microtask sends, must not go out while the folder is taken.
    service.generate('/photos/a.heic');
    await service.setFolder();
    await Promise.resolve();
    expect(generate).not.toHaveBeenCalled();
    expect(service.isMade('/photos/a.heic')).toBe(false);

    service.generate('/photos/b.heic');
    await service.applyThumbnailSettings();
    await Promise.resolve();
    expect(generate).not.toHaveBeenCalled();
    expect(service.isMade('/photos/b.heic')).toBe(false);
  });

  it('drops the thumbnails that wait to be made for new settings, after which the photos shown are made at the new size', async () => {
    await service.setFolder();
    const generate = vi.spyOn(window.plm.thumbnails, 'generate');
    service.generate('/photos/a.heic');
    await Promise.resolve();
    const cancel = vi.spyOn(window.plm.thumbnails, 'cancel');

    size.set(800);
    await service.applyThumbnailSettings();
    expect(cancel).toHaveBeenCalledOnce();
    expect(service.isMade('/photos/a.heic')).toBe(false);
    expect(generate).toHaveBeenCalledOnce();

    service.generate('/photos/a.heic');
    await Promise.resolve();
    expect(generate).toHaveBeenLastCalledWith(['/photos/a.heic'], 800);
  });
});
