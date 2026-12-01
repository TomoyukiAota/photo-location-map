import isEqualWith from 'lodash-es/isEqualWith.js';
import moment from 'moment';
import { Photo } from '../model/photo.model';

/** Whether the photos are at the same paths, whatever their order. Each path is there once at most, as in a folder. */
export function haveSamePaths(a: readonly Photo[], b: readonly Photo[]): boolean {
  if (a.length !== b.length)
    return false;
  const pathsOfA = new Set(a.map(photo => photo.path));
  return b.every(photo => pathsOfA.has(photo.path));
}

/**
 * Whether the photos are the same photos with the same data, whatever their order. Each path is there once at most, as
 * in a folder.
 * TL;DR: A folder opened again makes a new Photo object of each of its files, with the data of the one before unless
 * the file changed since. The selection, and the photos pinned on the map, keep the photos that they have when nothing
 * changed, so that the map stays as it is, and take the new ones when a photo's data changed.
 * Details: Until December 2026, the selection and the pinned photos compared the paths alone. The photos of the opening
 * before then stayed selected and pinned. A photo whose date or place was rewritten with its modification time kept, as
 * exiftool -P keeps it, which the photo data cache reads again for its ctime (src-main/exif/photo-data-cache.ts), kept
 * its old date and place on the map and the chart, while its row in the tree showed the new ones.
 */
export function haveSamePhotos(a: readonly Photo[], b: readonly Photo[]): boolean {
  if (a.length !== b.length)
    return false;
  const photosOfA = new Map(a.map(photo => [photo.path, photo]));
  return b.every(photo => {
    const photoOfA = photosOfA.get(photo.path);
    return photoOfA === photo || (photoOfA !== undefined && haveSameData(photoOfA, photo));
  });
}

/**
 * Whether two Photo objects of a file have the same data: its name and type, and what its EXIF data give, as its date,
 * place, size, camera and thumbnail.
 * - A date is compared by its time and its offset from UTC, which are what the views show of it, rather than by the
 *   fields that moment keeps inside, such as what it was made from. That also takes a third less time: 26 ms for
 *   10,000 photos with the same data, against 40 ms, in Node.js on a Mac.
 * - A thumbnail that the page turned on a canvas has an object URL of its own, made anew at each opening of the folder,
 *   which revokes those of the opening before (ThumbnailObjectUrlStorage): its photo is never the same as before.
 */
function haveSameData(a: Photo, b: Photo): boolean {
  return isEqualWith(a, b, (x: unknown, y: unknown) => moment.isMoment(x) && moment.isMoment(y)
    ? Object.is(x.valueOf(), y.valueOf()) && Object.is(x.utcOffset(), y.utcOffset())
    : undefined);
}
