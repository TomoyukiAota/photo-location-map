import { Dimensions } from './dimensions.model.js';

/**
 * The thumbnail in a photo's EXIF data, as the page shows it: from its address, which the main process answers with
 * the thumbnail turned as the photo is (exifThumbnailUrl in src-shared/main-window-schemes.ts), or, for one that the
 * page turned on a canvas, an object URL of the page's own; and its size as shown.
 */
export class Thumbnail {
  constructor(public readonly url: string,
              public readonly dimensions: Dimensions) {
  }
}
