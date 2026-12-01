import { utilityProcess, UtilityProcess } from 'electron';
import * as pathModule from 'path';
import { logged, shown } from '../../src-shared/log/logged-line.js';
import { Logger } from '../../src-shared/log/logger.js';
import type { TiffFileVersion, TiffIccProfile, TiffImage } from './tiff-file.js';
import type { TiffThumbnailAnswer, TiffThumbnailRequest } from './tiff-thumbnail-worker.js';

// TL;DR: The utility process that decodes images of TIFF files (tiff-thumbnail-worker.ts): started at the first
// request, kept while requests come, and ended once idle, or once it has decoded many.
// Details:
// - Apart from the main process, which would not answer the page during a decoding of seconds, and which a broken
//   file that made the decoder run out of memory would take down with it.
// - One process, as the page asks for two thumbnails at a time at most (JpegPngThumbnailService), whose decodings
//   take turns at its awaits; a new one after maxDecodesPerProcess, so that whatever memory the decodings left
//   behind goes with the old one.
// - Each process answers its own requests: one that exits rejects those that it had, not those that a newer one
//   took meanwhile.

const workerFile = pathModule.join(import.meta.dirname, 'tiff-thumbnail-worker.js');
const idleMs = 30_000;
const maxDecodesPerProcess = 500;

interface Pending {
  resolve(jpeg: Uint8Array): void;
  reject(error: Error): void;
}

interface Worker {
  readonly process: UtilityProcess;
  /** Settles once the process has started, which a message waits for, as the generation's workers do. */
  readonly spawned: Promise<void>;
  readonly pending: Map<number, Pending>;
  decodes: number;
}

let worker: Worker | undefined;
let nextId = 0;
let idleTimer: ReturnType<typeof setTimeout> | undefined;

function start(): Worker {
  const started = utilityProcess.fork(workerFile, [], { serviceName: 'Photo Location Map TIFF Thumbnail Decoding' });
  const spawned = new Promise<void>(resolve => started.once('spawn', () => resolve()));
  const created: Worker = { process: started, spawned, pending: new Map(), decodes: 0 };
  started.on('message', (answer: TiffThumbnailAnswer) => {
    const request = created.pending.get(answer.id);
    created.pending.delete(answer.id);
    if ('jpeg' in answer)
      request?.resolve(answer.jpeg);
    else
      request?.reject(new Error(answer.error));
    if (created.pending.size === 0 && worker === created)
      scheduleEnd();
  });
  // Without a listener, a fatal error in the process would be thrown in the main process (thumbnail-generation.ts).
  started.on('error', (type, location) => Logger.warn(logged`The process of TIFF thumbnail decoding had ${shown(type)} at ${location}.`));
  started.once('exit', code => {
    if (worker === created)
      worker = undefined;
    for (const request of created.pending.values())
      request.reject(new Error(`The process of TIFF thumbnail decoding exited with code ${code}.`));
    created.pending.clear();
  });
  return created;
}

function scheduleEnd(): void {
  clearTimeout(idleTimer);
  if (worker && worker.decodes >= maxDecodesPerProcess) {
    end();
    return;
  }
  idleTimer = setTimeout(end, idleMs);
}

function end(): void {
  clearTimeout(idleTimer);
  worker?.process.kill();
  worker = undefined;
}

/**
 * A JPEG of the image of the TIFF file at `filePath`, of at most `longerSide` pixels on its longer side, unturned, in
 * the colors of the file's ICC profile where it has one; rejects where the file is no longer of `version`.
 */
export function decodeTiffThumbnail(filePath: string, image: TiffImage, littleEndian: boolean, longerSide: number,
                                    version: TiffFileVersion, iccProfile?: TiffIccProfile): Promise<Uint8Array> {
  clearTimeout(idleTimer);
  worker ??= start();
  worker.decodes++;
  const id = nextId++;
  const { process, spawned, pending } = worker;
  // Answered by the process, or rejected when it exits first, as one that could not start does.
  const answer = new Promise<Uint8Array>((resolve, reject) => pending.set(id, { resolve, reject }));
  const request: TiffThumbnailRequest = { id, filePath, image, littleEndian, longerSide, version, iccProfile };
  void spawned.then(() => process.postMessage(request));
  return answer;
}
