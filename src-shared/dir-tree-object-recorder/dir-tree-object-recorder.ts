import type { DirectoryTree } from 'directory-tree';
import { Analytics } from '../analytics/analytics.js';
import { countBy, countsLabel } from '../analytics/counts-label.js';
import { convertToFlattenedDirTree } from '../dir-tree/dir-tree-util.js';
import { FilenameExtension } from '../filename-extension/filename-extension.js';
import { Logger } from '../log/logger.js';

class NumbersOfPhotos {
  public jpeg: number;
  public tiff: number;
  public png: number;
  public heif: number;
  public webp: number;
  public get total(): number { return this.jpeg + this.tiff + this.png + this.heif + this.webp; }

  public get supportedPercentage(): string {
    if (this.total === 0)
      return 'N/A (No photos loaded)';

    const supportedRatio = (this.jpeg + this.heif) / this.total;
    return (supportedRatio * 100).toFixed(3);
  }
}

class NumbersOfLivePhotos {
  public jpeg: number;
  public heif: number;
  public get total(): number { return this.jpeg + this.heif; }
}

class NumbersToRecordFromDirTreeObject {
  public totalItems: number;
  public directories: number;
  public files: number;
  public photos = new NumbersOfPhotos();
  public livePhotos = new NumbersOfLivePhotos();
}

enum LivePhotosFormat {
  Jpeg,
  Heif
}

export class DirTreeObjectRecorder {
  public static record(dirTreeObject: DirectoryTree): void {
    Logger.info('Directory tree object: ', dirTreeObject);
    const flattenedDirTree = convertToFlattenedDirTree(dirTreeObject);
    Logger.info('Flattened directory tree: ', flattenedDirTree);
    const numberOf = this.getNumbersToRecord(flattenedDirTree);

    Logger.info(`Numbers of items in the selected directory are as follows:`);
    Logger.info(`Total Items: ${numberOf.totalItems}, Directories: ${numberOf.directories}, Files: ${numberOf.files}`);
    Logger.info(`[Photos] Total: ${numberOf.photos.total}, JPEG: ${numberOf.photos.jpeg}, TIFF: ${numberOf.photos.tiff}, `
      + `PNG: ${numberOf.photos.png}, HEIF: ${numberOf.photos.heif}, WebP: ${numberOf.photos.webp}`);
    Logger.info(`[Photos] Supported Percentage: ${numberOf.photos.supportedPercentage} %`);
    Logger.info(`[Live Photos] JPEG & MOV: ${numberOf.livePhotos.jpeg}, HEIF & MOV: ${numberOf.livePhotos.heif}, (JPEG or HEIF) & MOV: ${numberOf.livePhotos.total}`);

    const track = Analytics.trackEvent;
    const category = 'Opened Folder Info';
    track(category, `Opened Folder: Total Items`, `Total Items: ${numberOf.totalItems}`);
    track(category, `Opened Folder: Directories`, `Directories: ${numberOf.directories}`);
    track(category, `Opened Folder: Files`, `Files: ${numberOf.files}`);

    track(category, `Opened Folder: Photos (JPEG)`, `Photos (JPEG): ${numberOf.photos.jpeg}`);
    track(category, `Opened Folder: Photos (TIFF)`, `Photos (TIFF): ${numberOf.photos.tiff}`);
    track(category, `Opened Folder: Photos (PNG)`, `Photos (PNG): ${numberOf.photos.png}`);
    track(category, `Opened Folder: Photos (HEIF)`, `Photos (HEIF): ${numberOf.photos.heif}`);
    track(category, `Opened Folder: Photos (WebP)`, `Photos (WebP): ${numberOf.photos.webp}`);
    track(category, `Opened Folder: Photos (Total)`, `Photos (Total): ${numberOf.photos.total}`);
    track(category, `Opened Folder: Photos (Support)`, `Photos (Supported %): ${numberOf.photos.supportedPercentage} %`);

    track(category, `Opened Folder: Live Photos JPEG & MOV`, `Live Photos JPEG & MOV: ${numberOf.livePhotos.jpeg}`);
    track(category, `Opened Folder: Live Photos HEIF & MOV`, `Live Photos HEIF & MOV: ${numberOf.livePhotos.heif}`);
    track(category, `Opened Folder: Live Photos ANY & MOV`, `Live Photos ANY & MOV: ${numberOf.livePhotos.total}`);

    // Every extension, not only the supported ones, to see which formats would be worth supporting.
    const fileCountsByExtension = this.getFileCountsByExtension(flattenedDirTree);
    Logger.info(`Files by extension: `, fileCountsByExtension);
    track(category, `Opened Folder: Files by Extension`, countsLabel(fileCountsByExtension));
  }

  /** The number of files per extension, as written (e.g. "JPG", "jpg", "cr3"); files without one count as "(none)". */
  public static getFileCountsByExtension(flattenedDirTree: DirectoryTree[]): Map<string, number> {
    // From the name rather than element.extension, which directory-tree lower-cases.
    const extensions = flattenedDirTree
      .filter(element => element.type === 'file')
      .map(element => extensionAsWritten(element.name) || '(none)');
    return countBy(extensions);
  }

  public static getNumbersToRecord(flattenedDirTree: DirectoryTree[]): NumbersToRecordFromDirTreeObject {
    const numberOf = new NumbersToRecordFromDirTreeObject();
    numberOf.totalItems = flattenedDirTree.length;
    numberOf.directories = flattenedDirTree.filter(element => element.type === 'directory').length;
    numberOf.files = flattenedDirTree.filter(element => element.type === 'file').length;
    numberOf.photos.jpeg = flattenedDirTree.filter(element => FilenameExtension.isJpeg(element.extension)).length;
    numberOf.photos.tiff = flattenedDirTree.filter(element => FilenameExtension.isTiff(element.extension)).length;
    numberOf.photos.png = flattenedDirTree.filter(element => FilenameExtension.isPng(element.extension)).length;
    numberOf.photos.heif = flattenedDirTree.filter(element => FilenameExtension.isHeif(element.extension)).length;
    numberOf.photos.webp = flattenedDirTree.filter(element => FilenameExtension.isWebp(element.extension)).length;
    numberOf.livePhotos.jpeg = this.getNumberOfLivePhotos(flattenedDirTree, LivePhotosFormat.Jpeg);
    numberOf.livePhotos.heif = this.getNumberOfLivePhotos(flattenedDirTree, LivePhotosFormat.Heif);
    return numberOf;
  }

  /**
   * How many photos of the format have a movie of Live Photos next to them: a file named as the photo, with `.MOV`,
   * the whole path compared in upper case.
   * TL;DR: The paths are looked up in a Set, so that the count takes a time in proportion to the files, not to their
   * square.
   * Details: Each photo's movie was looked for with Array.includes among all the paths. That took 121 s for 100,000
   * photos and 17 minutes for 271,070, the folder of issue #543, on an Apple M5 in November 2026: the folder's tree
   * was read and its photos too, but the page did not answer, with the loading dialog saying that it was generating the
   * map, as this runs before the dialog closes. With the Set, 271,070 photos take 0.5 s
   * (docs/tasks/20261130_metadata-cache/STATUS.md).
   */
  private static getNumberOfLivePhotos(flattenedDirTree: DirectoryTree[], format: LivePhotosFormat): number {
    const filterByExtension = format === LivePhotosFormat.Jpeg
      ? element => FilenameExtension.isJpeg(element.extension)
      : element => FilenameExtension.isHeif(element.extension);

    const possibleLivePhotoMovFilePaths = flattenedDirTree
      .filter(filterByExtension)
      .map(element => element.path)
      .map(path => this.removeExtension(path))
      .map(path => `${path}.MOV`)
      .map(path => path.toUpperCase());

    const allFilePaths = new Set(flattenedDirTree
      .map(element => element.path)
      .map(path => path.toUpperCase()));

    const livePhotos = possibleLivePhotoMovFilePaths.filter(path => allFilePaths.has(path));
    return livePhotos.length;
  }

  private static removeExtension(path: string): string {
    return path.replace(/\.[^/.]+$/, '');
  }
}

/** The text after the last dot, like path.extname without the dot, but keeping its case. */
function extensionAsWritten(fileName: string): string {
  const dot = fileName.lastIndexOf('.');
  return dot > 0 ? fileName.slice(dot + 1) : '';
}
