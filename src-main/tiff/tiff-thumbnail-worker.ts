import { open } from 'node:fs/promises';
import jpegJs from 'jpeg-js';
import { srgbConversionOf } from './icc-conversion.js';
import { iccColorSpaceOf, withIccProfile } from './icc-profile.js';
import { decodeTiffImage, profileColorSpaceOf } from './tiff-decoding.js';
import { fileVersionOf, isSameFileVersion, readAt, type TiffFileVersion, type TiffIccProfile, type TiffImage } from './tiff-file.js';

// TL;DR: Decodes an image of a TIFF file to a JPEG of the thumbnail's size, in a utility process that the main process
// starts (tiff-thumbnail-decoder.ts): a decoding takes from a tenth of a second to seconds, which the main process
// would not answer the page during. In the colors of the file's ICC profile, as Preview shows the photo.
// Details:
// - The JPEG holds the pixels as the file stores them: the page turns them as the file's orientation says, as it does
//   those of a Canon CR3 photo's JPEG (src/app/jpeg-png-thumbnail/). Its quality is the HEIF thumbnails', 92.
// - A profile of RGB, as Lightroom's ProPhoto RGB and Adobe RGB and Photos' Display P3, the JPEG carries, which the
//   page's decoder applies (icc-profile.ts). One of CMYK or of grey is applied here, as Chromium applies one of CMYK
//   only roughly, and one of grey only to a JPEG of one component, which jpeg-js does not write (icc-conversion.ts).
//   A profile of other colors than the image's is left out, as Chromium leaves it out.

/** A request of the main process: the image to decode, by a number that the answer repeats. */
export interface TiffThumbnailRequest {
  readonly id: number;
  readonly filePath: string;
  readonly image: TiffImage;
  readonly littleEndian: boolean;
  readonly longerSide: number;
  /** The file whose directories the main process read, which the decoding checks that it reads, unchanged. */
  readonly version: TiffFileVersion;
  readonly iccProfile?: TiffIccProfile;
}

export type TiffThumbnailAnswer =
  | { readonly id: number, readonly jpeg: Uint8Array }
  | { readonly id: number, readonly error: string };

const jpegQuality = 92;

/**
 * A JPEG of the image of the TIFF file at `filePath`, of at most `longerSide` pixels on its longer side, in the colors
 * of the file's ICC profile at `iccProfile` where it has one; rejects where the file is not of `version`, which the main
 * process read the image's directory of, as when it was replaced since, or where it changed while it was decoded, which
 * would give pixels of two versions.
 */
export async function decodeToJpeg(filePath: string, image: TiffImage, littleEndian: boolean, longerSide: number,
                                   version: TiffFileVersion, iccProfile?: TiffIccProfile): Promise<Uint8Array> {
  const handle = await open(filePath, 'r');
  try {
    if (!isSameFileVersion(fileVersionOf(await handle.stat({ bigint: true })), version))
      throw new Error('The file changed after its directories were read.');
    // The profile, where it is of the colors that the decoding gives of the image.
    const colorSpace = profileColorSpaceOf(image);
    const bytes = iccProfile && await readAt(handle, iccProfile.offset, iccProfile.length);
    const profile = bytes && iccColorSpaceOf(bytes) === colorSpace ? bytes : undefined;
    const conversion = profile && colorSpace !== 'RGB ' ? srgbConversionOf(profile) : undefined;
    const { width, height, rgba } = await decodeTiffImage((offset, length) => readAt(handle, offset, length), image, littleEndian, longerSide, conversion);
    if (!isSameFileVersion(fileVersionOf(await handle.stat({ bigint: true })), version))
      throw new Error('The file changed while it was decoded.');
    const jpeg = new Uint8Array(jpegJs.encode({ data: Buffer.from(rgba.buffer, rgba.byteOffset, rgba.byteLength), width, height }, jpegQuality).data);
    return profile && colorSpace === 'RGB ' ? withIccProfile(jpeg, profile) : jpeg;
  } finally {
    await handle.close();
  }
}

// The main process starts this file as a utility process; in a test, it is imported for decodeToJpeg.
if (process.parentPort) {
  process.parentPort.on('message', async ({ data }: { data: TiffThumbnailRequest }) => {
    let answer: TiffThumbnailAnswer;
    try {
      answer = { id: data.id, jpeg: await decodeToJpeg(data.filePath, data.image, data.littleEndian, data.longerSide, data.version, data.iccProfile) };
    } catch (error) {
      answer = { id: data.id, error: error instanceof Error ? `${error.name}: ${error.message}` : String(error) };
    }
    process.parentPort.postMessage(answer);
  });
}
