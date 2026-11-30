import { photosPerRequest, requestsOf } from './exif-fetcher';

describe('requestsOf', () => {
  const photo = (path: string) => ({ path, modifiedMs: 0 });

  it('puts the photos of each folder together, in the order in which the folders come, and marks the last request of each', () => {
    const inA = Array.from({ length: photosPerRequest * 2 + 50 }, (_, index) => photo(`/photos/a/${index}.jpg`));
    const inB = [photo('/photos/b/1.jpg'), photo('/photos/b/2.jpg')];
    // A photo of b among those of a, as the tree has it when a folder holds files and folders.
    const photos = [...inA.slice(0, 10), inB[0], ...inA.slice(10), inB[1]];

    const requests = requestsOf(photos);

    expect(requests.map(request => [request.photos.length, request.lastOfFolder])).toEqual([
      [photosPerRequest, false], [photosPerRequest, false], [50, true], [2, true],
    ]);
    expect(requests.slice(0, 3).flatMap(request => request.photos)).toEqual(inA);
    expect(requests[3].photos).toEqual(inB);
  });

  it('takes a folder of Windows by its backslashes', () => {
    const requests = requestsOf([photo('C:\\photos\\a\\1.jpg'), photo('C:\\photos\\b\\1.jpg'), photo('C:\\photos\\a\\2.jpg')]);

    expect(requests.map(request => request.photos.map(each => each.path))).toEqual([
      ['C:\\photos\\a\\1.jpg', 'C:\\photos\\a\\2.jpg'], ['C:\\photos\\b\\1.jpg'],
    ]);
    expect(requests.every(request => request.lastOfFolder)).toBe(true);
  });
});
