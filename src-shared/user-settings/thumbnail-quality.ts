/**
 * The quality of the thumbnails, which the Thumbnails tab of the Settings dialog chooses:
 * - 'high': made from the whole photo, at the size that the settings choose (thumbnail-size.ts), 400 pixels on the
 *   longer side by default, as the app made them before it had a choice. A thumbnail that the photo holds is not
 *   stretched to the place that shows it: where it is smaller than that size, one is made from the photo once a place
 *   shows the photo, and the small one is shown until then. The thumbnails made are kept in the cache, and the photos
 *   that no place shows have none made (docs/tasks/20261201_high-quality-thumbnails/STATUS.md). A JPEG's EXIF
 *   thumbnail is 160 x 120 from most cameras and phones, and a HEIF photo's thumbnail item 320 x 240 from an iPhone of
 *   12 megapixels. A CR3 photo's is made from an image that the camera wrote in the file, a JPEG, or HEVC with HDR PQ,
 *   not from the sensor data, which the app does not develop (src-main/cr3/cr3-preview.ts).
 * - 'fast': the thumbnails that the photos hold, shown right away, in the place of a thumbnail of 400 pixels; one of
 *   400 pixels is made only of a photo that holds none, or, for a JPEG or PNG photo, none that can be shown: one that
 *   the page cannot decode, or one that lies on its side against the photo (needsMadeThumbnail in
 *   src/app/jpeg-png-thumbnail/jpeg-png-thumbnail.service.ts).
 * TL;DR: High quality by default, which the owner chose. The status bar of the generation of HEIF thumbnails offered
 * the faster one while they were made; it went once only the thumbnails of the photos shown were made
 * (docs/tasks/20261201_high-quality-thumbnails/STATUS.md).
 */
export type ThumbnailQuality = 'high' | 'fast';

export const thumbnailQualities: readonly ThumbnailQuality[] = ['high', 'fast'];
export const defaultThumbnailQuality: ThumbnailQuality = 'high';

export function isThumbnailQuality(value: unknown): value is ThumbnailQuality {
  return thumbnailQualities.includes(value as ThumbnailQuality);
}
