import { Analytics } from '../../../src-shared/analytics/analytics';
import { countBy, countsLabel } from '../../../src-shared/analytics/counts-label';
import { Logger } from '../../../src-shared/log/logger';
import { Photo } from './model/photo.model';

export class PathPhotoMapRecorder {
  /**
   * How many photos the folder has to be read, before they are read.
   * TL;DR: So that analytics know the size of a folder whose opening was given up while its photos were read.
   * Details: The counts of record() and of DirTreeObjectRecorder are sent once the photos are read: half a second for
   * each thousand photos on an Apple M5 with an SSD, and about a seek for each photo on a hard disk, by estimate 20 to
   * 80 minutes for 271,070. A folder that was closed before then left no number of photos at all
   * (docs/tasks/20261130_metadata-cache/STATUS.md).
   */
  public static recordFilesToRead(numberOfFiles: number): void {
    Logger.info(`Number of files to read: ${numberOfFiles}`);
    Analytics.trackEvent('Opened Folder Info', 'Opened Folder: Files to Read', `Files to Read: ${numberOfFiles}`);
  }

  public static record(pathPhotoMap: Map<string, Photo>): void {
    const photos = Array.from(pathPhotoMap.values());

    const numOfPhotosWithExif = photos.filter(photo => !!photo.exif).length;
    const numOfPhotosWithGpsInfo = photos.filter(photo => !!photo.exif?.gpsInfo).length;

    Logger.info(`Number of files with EXIF: ${numOfPhotosWithExif}`);
    Logger.info(`Number of files with GPS info: ${numOfPhotosWithGpsInfo}`);

    Analytics.trackEvent('Opened Folder Info', 'Opened Folder: Files with EXIF', `Files with EXIF: ${numOfPhotosWithExif}`);
    Analytics.trackEvent('Opened Folder Info', 'Opened Folder: Files with GPS Info', `Files with GPS Info: ${numOfPhotosWithGpsInfo}`);

    // Which cameras users shoot with: the number of photos per camera make, as written in EXIF.
    const photoCountsByCameraMake = countBy(photos.map(photo => photo.exif?.cameraMake || '(none)'));
    Logger.info(`Photos by camera make: `, photoCountsByCameraMake);
    Analytics.trackEvent('Opened Folder Info', 'Opened Folder: Camera Makes', countsLabel(photoCountsByCameraMake));
  }
}
