import { Service, signal } from '@angular/core';
import { Photo } from '../shared/model/photo.model';
import { Thumbnail } from '../shared/model/thumbnail.model';

/**
 * The thumbnails of EXIF data that the page could not decode, in place of which the viewers show what they show for a
 * photo without such a thumbnail: for a JPEG or PNG photo, the thumbnail that the app makes of it, at either quality
 * (needsMadeThumbnail in src/app/jpeg-png-thumbnail/jpeg-png-thumbnail.service.ts). Also the JPEG and PNG photos shown as
 * themselves, which a viewer does for one whose thumbnail cannot be made, that the page could not decode either: the
 * viewers show the image that says that the photo has no thumbnail in their place.
 * TL;DR: Found as the error of a viewer's img element, once it shows the thumbnail, as nothing decodes the thumbnails
 * while a folder opens (createThumbnail() in src/app/shared/exif-fetcher/using-exifr/fetch-exif-using-exifr.ts). Kept
 * here, apart from the viewers, so that a viewer made again for the photo, as a row of the tree is when its folder is
 * expanded again, shows what it shows for a photo without one at once.
 * Details:
 * - A thumbnail is known by its address, which no other thumbnail has: that of a JPEG names the photo, its orientation
 *   and its modification time (exifThumbnailUrl in src-shared/main-window-schemes.ts), so that the thumbnail of the
 *   photo changed since is another, and one turned on a canvas has an object URL of its own.
 * - Chromium fires the error only for a JPEG whose tables or headers it cannot read, as one with a Huffman or
 *   quantization table of a number that JPEG does not have, a sampling factor of 0, a frame of 2 components or a scan of
 *   a component that the frame does not have: the header of a frame that orientedJpeg() reads is not enough. A
 *   thumbnail whose image data are damaged loads, and shows what Chromium could decode of it, part of it or nothing:
 *   cut short, with bytes overwritten, without its end or without its quantization tables. Seen in Electron 45, with
 *   copies of a fixture's EXIF thumbnail damaged in each way (docs/tasks/20261125_undecodable-exif-thumbnails/STATUS.md).
 *   One cut short, or without its end, is left out while the folder opens (isCutShort() in
 *   src-shared/jpeg/cut-short-jpeg.ts).
 * - A photo shown as itself is known by its Photo, which the folder makes anew when it is opened again, as the address
 *   of the photo itself does not change with the file: a file mended since is tried again then. Its error is that of an
 *   empty file, or of one that is not the image that its name says.
 */
@Service()
export class UndecodableThumbnailService {
  private readonly urls = signal<ReadonlySet<string>>(new Set());
  /** The photos shown as themselves that the page could not decode; the folder's photos go with the folder. */
  private readonly photos = new WeakSet<Photo>();
  /** Counts the photos added, so that what reads isPhotoUndecodable() follows them, as a WeakSet is no signal. */
  private readonly photosAdded = signal(0);

  /** Whether the page could not decode the thumbnail. */
  public isUndecodable(thumbnail: Thumbnail): boolean {
    return this.urls().has(thumbnail.url);
  }

  /** Remembers that the page could not decode the thumbnail. */
  public add(thumbnail: Thumbnail): void {
    if (!this.urls().has(thumbnail.url))
      this.urls.update(urls => new Set(urls).add(thumbnail.url));
  }

  /** Whether the page could not decode the photo itself, shown as its thumbnail. */
  public isPhotoUndecodable(photo: Photo): boolean {
    this.photosAdded();
    return this.photos.has(photo);
  }

  /** Remembers that the page could not decode the photo itself, shown as its thumbnail. */
  public addPhoto(photo: Photo): void {
    if (this.photos.has(photo))
      return;
    this.photos.add(photo);
    this.photosAdded.update(count => count + 1);
  }
}
