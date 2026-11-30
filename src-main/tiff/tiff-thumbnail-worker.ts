import { open } from 'node:fs/promises';
import jpegJs from 'jpeg-js';
import { decodeTiffImage } from './tiff-decoding.js';
import { readAt, type TiffImage } from './tiff-file.js';

// TL;DR: Decodes an image of a TIFF file to a JPEG of the thumbnail's size, in a utility process that the main process
// starts (tiff-thumbnail-decoder.ts): a decoding takes from a tenth of a second to seconds, which the main process
// would not answer the page during.
// Details: The JPEG holds the pixels as the file stores them: the page turns them as the file's orientation says, as
// it does those of a Canon CR3 photo's JPEG (src/app/jpeg-png-thumbnail/). Its quality is the HEIF thumbnails', 92.

/**
 * The version of a file that the main process read, which the decoding checks the file against: the same file, by its
 * device and its inode, at the same size and time.
 */
export interface TiffFileVersion {
  readonly dev: number;
  readonly ino: number;
  readonly size: number;
  readonly mtimeMs: number;
}

const isOfVersion = (stats: TiffFileVersion, version: TiffFileVersion) => stats.dev === version.dev
  && stats.ino === version.ino && stats.size === version.size && stats.mtimeMs === version.mtimeMs;

/** A request of the main process: the image to decode, by a number that the answer repeats. */
export interface TiffThumbnailRequest {
  readonly id: number;
  readonly filePath: string;
  readonly image: TiffImage;
  readonly littleEndian: boolean;
  readonly longerSide: number;
  readonly version: TiffFileVersion;
}

export type TiffThumbnailAnswer =
  | { readonly id: number, readonly jpeg: Uint8Array }
  | { readonly id: number, readonly error: string };

const jpegQuality = 92;

/**
 * A JPEG of the image of the TIFF file at `filePath`, of at most `longerSide` pixels on its longer side; rejects where
 * the file is not of `version`, which the main process read the image's directory of, as when it was replaced since,
 * or where it changed while it was decoded, which would give pixels of two versions.
 */
export async function decodeToJpeg(filePath: string, image: TiffImage, littleEndian: boolean, longerSide: number,
                                   version: TiffFileVersion): Promise<Uint8Array> {
  const handle = await open(filePath, 'r');
  try {
    if (!isOfVersion(await handle.stat(), version))
      throw new Error('The file changed after its directories were read.');
    const { width, height, rgba } = await decodeTiffImage((offset, length) => readAt(handle, offset, length), image, littleEndian, longerSide);
    if (!isOfVersion(await handle.stat(), version))
      throw new Error('The file changed while it was decoded.');
    return new Uint8Array(jpegJs.encode({ data: Buffer.from(rgba.buffer, rgba.byteOffset, rgba.byteLength), width, height }, jpegQuality).data);
  } finally {
    await handle.close();
  }
}

// The main process starts this file as a utility process; in a test, it is imported for decodeToJpeg.
if (process.parentPort) {
  process.parentPort.on('message', async ({ data }: { data: TiffThumbnailRequest }) => {
    let answer: TiffThumbnailAnswer;
    try {
      answer = { id: data.id, jpeg: await decodeToJpeg(data.filePath, data.image, data.littleEndian, data.longerSide, data.version) };
    } catch (error) {
      answer = { id: data.id, error: error instanceof Error ? `${error.name}: ${error.message}` : String(error) };
    }
    process.parentPort.postMessage(answer);
  });
}
