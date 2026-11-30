import { Analytics } from '../../../src-shared/analytics/analytics';
import { ExifFetcher } from './exif-fetcher/exif-fetcher';
import { PathPhotoMapCreator } from './path-photo-map-creator';

describe('PathPhotoMapCreator', () => {
  afterEach(() => vi.restoreAllMocks());

  it('records how many photos the folder has to be read before it reads them', async () => {
    const trackEvent = vi.spyOn(Analytics, 'trackEvent').mockImplementation(() => undefined);
    let eventsBeforeReading: unknown[][] | undefined;
    vi.spyOn(ExifFetcher, 'generatePathExifPairs').mockImplementation(async () => {
      eventsBeforeReading = trackEvent.mock.calls.map(call => [...call]);
      return [];
    });
    const folder = {
      path: '/photos', name: 'photos', type: 'directory', size: 0, children: [
        { path: '/photos/a.jpg', name: 'a.jpg', type: 'file', size: 0, extension: '.jpg' },
        { path: '/photos/b.heic', name: 'b.heic', type: 'file', size: 0, extension: '.heic' },
        { path: '/photos/notes.txt', name: 'notes.txt', type: 'file', size: 0, extension: '.txt' },
      ],
    } as DirectoryTree;

    const photos = await PathPhotoMapCreator.create(folder);

    expect(photos.size).toBe(2);
    expect(eventsBeforeReading).toEqual([['Opened Folder Info', 'Opened Folder: Files to Read', 'Files to Read: 2']]);
  });
});
