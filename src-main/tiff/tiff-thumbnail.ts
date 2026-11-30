import { open } from 'node:fs/promises';
import type { TiffJpegForThumbnail } from '../../src-shared/bridge/plm-bridge.js';
import { isCutShort } from '../../src-shared/jpeg/cut-short-jpeg.js';
import { logged } from '../../src-shared/log/logged-line.js';
import { Logger } from '../../src-shared/log/logger.js';
import type { ThumbnailQuality } from '../../src-shared/user-settings/thumbnail-quality.js';
import { readAt, readTiffStructure, sourceForThumbnail, type TiffImage } from './tiff-file.js';
import { decodeTiffThumbnail } from './tiff-thumbnail-decoder.js';

// TL;DR: What the main window's page makes the thumbnail of a TIFF photo from: a JPEG that the file holds, or a JPEG
// that the app makes of one of its images in a utility process, either turned by the page as the file's orientation
// says, as the JPEG of a Canon CR3 photo is (src/app/jpeg-png-thumbnail/).
// Details: Chromium decodes no TIFF, so the page cannot make the thumbnail from the file, as it does a JPEG photo's.

/**
 * The JPEG from which the page makes the thumbnail of `longerSide` pixels at `quality` of the TIFF file at
 * `filePath`, with the file's orientation and the time that the file had when it was read; null where none can be
 * made (sourceForThumbnail in tiff-file.ts), or the file cannot be read or decoded.
 */
export async function readTiffJpegForThumbnail(filePath: string, longerSide: number, quality: ThumbnailQuality): Promise<TiffJpegForThumbnail | null> {
  try {
    let decode: { image: TiffImage, littleEndian: boolean, orientation: number, lastModified: string };
    const handle = await open(filePath, 'r');
    try {
      const lastModified = (await handle.stat()).mtime.toISOString();
      const structure = await readTiffStructure(handle);
      const source = structure && sourceForThumbnail(structure, longerSide, quality);
      if (!source)
        return null;
      if (source.kind === 'jpeg') {
        const bytes = await readAt(handle, source.jpeg.offset, source.jpeg.length);
        return isCutShort(bytes) ? null : { bytes, orientation: structure.orientation, lastModified };
      }
      decode = { image: source.image, littleEndian: structure.littleEndian, orientation: structure.orientation, lastModified };
    } finally {
      await handle.close();
    }
    const bytes = await decodeTiffThumbnail(filePath, decode.image, decode.littleEndian, longerSide);
    return { bytes, orientation: decode.orientation, lastModified: decode.lastModified };
  } catch (error) {
    // The page shows the file's EXIF thumbnail then, where it has one, or the image that says that there is none.
    Logger.info(logged`The thumbnail of the TIFF file "${filePath}" could not be made: ${error}`);
    return null;
  }
}
