import type { TiffJpegForThumbnail } from '../../src-shared/bridge/plm-bridge.js';
import { isCutShort } from '../../src-shared/jpeg/cut-short-jpeg.js';
import { logged } from '../../src-shared/log/logged-line.js';
import { Logger } from '../../src-shared/log/logger.js';
import type { ShowableFile } from '../file-server/showable-file.js';
import { fileVersionOf, readAt, readTiffStructure, sourceForThumbnail } from './tiff-file.js';
import { decodeTiffThumbnail } from './tiff-thumbnail-decoder.js';

// TL;DR: What the main window's page makes the thumbnail of a TIFF photo from: a JPEG that the file holds, or a JPEG
// that the app makes of one of its images in a utility process, either turned by the page as the file's orientation
// says, as the JPEG of a Canon CR3 photo is (src/app/jpeg-png-thumbnail/).
// Details: Chromium decodes no TIFF, so the page cannot make the thumbnail from the file, as it does a JPEG photo's.

/**
 * The JPEG from which the page makes the thumbnail of `longerSide` pixels of the TIFF file `file`, read through its
 * handle, which is left open, with the file's orientation and the time that the file had when it was read; null where
 * none can be made (sourceForThumbnail in tiff-file.ts), or the file cannot be read or decoded, or changed between its
 * read here and its decoding in the utility process, which then has the pixels of another version than the orientation
 * and the time. The utility process opens the file by its path, and decodes it only where it is the file of the
 * handle, by its device and inode, unchanged (decodeToJpeg in tiff-thumbnail-worker.ts).
 */
export async function readTiffJpegForThumbnail({ handle, path: filePath }: ShowableFile, longerSide: number): Promise<TiffJpegForThumbnail | null> {
  try {
    // The time as the rest of the app has it: a stat of BigInts can give it a millisecond earlier, as it does not
    // round. The version of the file by the latter, which is exact.
    const lastModified = (await handle.stat()).mtime.toISOString();
    const version = fileVersionOf(await handle.stat({ bigint: true }));
    const structure = await readTiffStructure(handle);
    const source = structure && sourceForThumbnail(structure, longerSide);
    if (!source)
      return null;
    if (source.kind === 'jpeg') {
      const bytes = await readAt(handle, source.jpeg.offset, source.jpeg.length);
      return isCutShort(bytes) ? null : { bytes, orientation: structure.orientation, lastModified };
    }
    const bytes = await decodeTiffThumbnail(filePath, source.image, structure.littleEndian, longerSide, version, structure.iccProfile);
    return { bytes, orientation: structure.orientation, lastModified };
  } catch (error) {
    // The page shows the file's EXIF thumbnail then, where it has one, or the image that says that there is none.
    Logger.info(logged`The thumbnail of the TIFF file "${filePath}" could not be made: ${error}`);
    return null;
  }
}
