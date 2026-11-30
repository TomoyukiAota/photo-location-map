import decode from 'heic-decode';
import jpegJs from 'jpeg-js';
import type { HeifEmbeddedThumbnail } from '../../src-shared/heif/heif-images.js';
import { downscaled, pqToSdr } from './pq-to-sdr.js';
import { singleImageHeif } from './single-image-heif.js';
import { transformRgba } from './transform-rgba.js';

// TL;DR: Decodes HEIF thumbnail items to JPEG with libheif (heic-decode's WebAssembly build), for a page that cannot
// decode HEVC: on Linux, and on a Windows PC without a decoder for HEVC in its graphics hardware. One process serves
// the thumbnails one after another, until it is idle (src-main/heif/embedded-thumbnail-decoder.ts).
// It decodes the HEVC images of a Canon CR3 photo taken with HDR PQ too, which it makes JPEGs of SDR (pq-to-sdr.ts).
// Details: A thumbnail of 320x240 takes 3.8 ms to decode and 3.5 ms to encode on an Apple M5, against 400 to 1,400 ms
// for the whole photo. The JPEG's quality is today's thumbnail worker's, 92 (generate-thumbnail-file-worker.ts).

/**
 * How a picture of HDR PQ is decoded, a Canon CR3 photo's (src-main/cr3/cr3-hevc-preview.ts): with the content of its
 * colr box, nclx, by which libheif converts its YCbCr to RGB, then in the colors of SDR, and at most `longerSide`
 * pixels on its longer side, the size of the thumbnail that the page makes of it, where it is given.
 */
export interface PqPicture {
  readonly colr: Uint8Array;
  readonly longerSide?: number;
}

/** A request of the main process: the thumbnail item to decode, by a number that the answer repeats. */
export interface EmbeddedThumbnailRequest {
  readonly id: number;
  readonly thumbnail: Extract<HeifEmbeddedThumbnail, { kind: 'hevc' }>;
  readonly pq?: PqPicture;
}

export type EmbeddedThumbnailAnswer =
  | { readonly id: number, readonly jpeg: Uint8Array }
  | { readonly id: number, readonly error: string };

const jpegQuality = 92;

export async function decodeToJpeg(thumbnail: EmbeddedThumbnailRequest['thumbnail'], pq?: PqPicture): Promise<Uint8Array> {
  const { hevc } = thumbnail;
  const file = singleImageHeif(hevc.description, thumbnail.data, hevc.codedWidth, hevc.codedHeight, pq?.colr);
  const picture = await decode({ buffer: file });
  let image = transformRgba({ width: picture.width, height: picture.height, data: picture.data }, thumbnail);
  if (pq) {
    image = pqToSdr(image);
    if (pq.longerSide)
      image = downscaled(image, pq.longerSide);
  }
  return new Uint8Array(jpegJs.encode({ data: Buffer.from(image.data.buffer, image.data.byteOffset, image.data.byteLength),
    width: image.width, height: image.height }, jpegQuality).data);
}

// The main process starts this file as a utility process; in a test, it is imported for decodeToJpeg.
if (process.parentPort) {
  process.parentPort.on('message', async ({ data }: { data: EmbeddedThumbnailRequest }) => {
    let answer: EmbeddedThumbnailAnswer;
    try {
      answer = { id: data.id, jpeg: await decodeToJpeg(data.thumbnail, data.pq) };
    } catch (error) {
      answer = { id: data.id, error: error instanceof Error ? `${error.name}: ${error.message}` : String(error) };
    }
    process.parentPort.postMessage(answer);
  });
}
