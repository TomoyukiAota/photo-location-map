import { utilityProcess } from 'electron';
import * as fs from 'fs';
import * as os from 'os';
import * as pathModule from 'path';
import physicalCpuCount from 'physical-cpu-count';
import { stringArrayToLogText } from '../../src-shared/log/multiline-log-text.js';
import { perfMark } from '../../src-shared/perf/perf-mark.js';
import { removeInvalidThumbnailCacheOncePerLaunch } from '../../src-shared/thumbnail/cache/remove-invalid-thumbnail-cache.js';
import { createThumbnailGenerationLogFile, getThumbnailFilePath } from '../../src-shared/thumbnail/cache/thumbnail-cache-util.js';
import { thumbnailGenerationLogger as logger } from '../../src-shared/thumbnail/generation/thumbnail-generation-logger.js';
import { ThumbnailFileGenerationArg, ThumbnailFileGenerationResult } from './generate-thumbnail-file-arg-and-result.js';
import { oneWriteAtATime } from './one-write-at-a-time.js';
import { ThumbnailFailures } from './thumbnail-failures.js';
import { logged } from '../../src-shared/log/logged-line.js';

/**
 * Has the thumbnails of `heifFilePathsToGenerateThumbnail` made at `longerSide`, in their order, before those that wait
 * to be made: the photos that a place shows, which the page could not make itself (src/app/heif-thumbnail/). A file
 * that waits or is being made at that size is not added again.
 * TL;DR: The last asked for first, as a scroll brings new photos into view: those that it passed wait.
 * Details: The page asked for every HEIF photo of a folder at its opening once, which were made in the order asked.
 * It asks for those that it shows only now (src/app/thumbnail-generation/service/thumbnail-generation.service.ts): made
 * in the order asked, the rows in view after a scroll would wait behind those that it had brought into view before.
 */
export function handleThumbnailGenerationIpcRequest(heifFilePathsToGenerateThumbnail: string[], longerSide: number): void {
  if (!heifFilePathsToGenerateThumbnail) {
    logger.error(`handleThumbnailGenerationIpcRequest should be called with a string array.`);
    logger.errorNotRecorded(`heifFilePathsToGenerateThumbnail: ${heifFilePathsToGenerateThumbnail}`, heifFilePathsToGenerateThumbnail);
    return;
  }

  logHeifFilesToGenerateThumbnail(heifFilePathsToGenerateThumbnail);
  const asked: ThumbnailFileGenerationArg[] = [];
  for (const filePath of heifFilePathsToGenerateThumbnail) {
    const key = waitingOrBeingMadeKey(filePath, longerSide);
    if (waitingOrBeingMade.has(key))
      continue;
    waitingOrBeingMade.add(key);
    asked.push(createThumbnailFileGenerationArg(filePath, longerSide));
  }
  putFirst(waiting, asked);

  if (!isGenerating) {
    // noinspection JSUnusedLocalSymbols
    const ignoredPromise = generateWaitingThumbnails();    // Promise is deliberately ignored.
  }
}

/**
 * Puts `asked` before what `waiting` holds, in their order, as the thumbnails of the last request are made first.
 * TL;DR: One by one rather than spread, which would take a request of very many files as as many arguments.
 */
export function putFirst<T>(waiting: T[], asked: readonly T[]): void {
  const waitedBefore = waiting.splice(0);
  for (const item of asked)
    waiting.push(item);
  for (const item of waitedBefore)
    waiting.push(item);
}

/**
 * Drops the thumbnails that wait to be made, as when the user chose the fast thumbnails while the main process made
 * the thumbnails of the photos shown: those being made are finished.
 */
export function cancelThumbnailGeneration(): void {
  logger.info(`Dropped ${waiting.length} thumbnails that waited to be made.`);
  for (const arg of waiting)
    waitingOrBeingMade.delete(waitingOrBeingMadeKey(arg.srcFilePath, arg.longerSide));
  waiting.length = 0;
}

/** The thumbnails that wait to be made, in the order that they are made: those of the last request first. */
const waiting: ThumbnailFileGenerationArg[] = [];
/**
 * The thumbnails that wait or are being made, by their file and size (waitingOrBeingMadeKey). TL;DR: By the size too,
 * so that a thumbnail asked for at a new size, while the previous size's is being made, is made after it rather than
 * left out: the previous one's log would not say the new size, and the page would wait for ever.
 */
const waitingOrBeingMade = new Set<string>();

function waitingOrBeingMadeKey(filePath: string, longerSide: number): string {
  return `${longerSide}:${filePath}`;
}
let isGenerating = false;

class FileForWorker {
  private static _fileName = 'generate-thumbnail-file-worker.js';
  // In a package, the script is in app.asar. Each worker is a utility process of Electron, which loads the script and
  // its modules from the archive as the main process does: nothing is left out of the archive for it
  // (docs/tasks/20261114_enable-asar/).
  private static _absoluteFilePath = pathModule.join(import.meta.dirname, this._fileName);
  public static get absoluteFilePath() { return this._absoluteFilePath; }
}

function checkFileForWorkerExists(): void {
  const filePath = FileForWorker.absoluteFilePath;
  logger.info(`The expected file path for worker used during thumbnail generation is "${filePath}"`);
  const isFileFound = fs.existsSync(filePath);

  if (isFileFound) {
    logger.info(`The file for worker used during thumbnail generation is found.`);
  } else {
    logger.error(`The file for worker used during thumbnail generation is NOT found.`);
  }
}

function logHeifFilesToGenerateThumbnail(heifFilePathsToGenerateThumbnail: string[]): void {
  logger.info(`Number of HEIF files to generate thumbnails: ${heifFilePathsToGenerateThumbnail.length}`);
  if (heifFilePathsToGenerateThumbnail.length >= 1) {
    const filePathsText = stringArrayToLogText(heifFilePathsToGenerateThumbnail);
    logger.info(`HEIF files to generate thumbnails are as follows:${filePathsText}`);
  }
}

function createThumbnailFileGenerationArg(filePath: string, longerSide: number) {
  const arg = new ThumbnailFileGenerationArg();
  arg.srcFilePath = filePath;
  const {thumbnailFileDir, thumbnailFilePath} = getThumbnailFilePath(arg.srcFilePath);
  arg.outputFileDir = thumbnailFileDir;
  arg.outputFilePath = thumbnailFilePath;
  arg.longerSide = longerSide;
  return arg;
}

const logicalCpuCount = os.cpus().length;
const numberOfProcessesToUse = physicalCpuCount >= 2 ? physicalCpuCount - 1 : 1;

/**
 * Makes the thumbnails that wait, in worker processes, a new one for each file, until none waits, and records the
 * failures.
 */
async function generateWaitingThumbnails() {
  isGenerating = true;
  try {
    await generateUntilNoneWaits();
  } finally {
    isGenerating = false;
  }
}

async function generateUntilNoneWaits() {
  checkFileForWorkerExists();
  void removeInvalidThumbnailCacheOncePerLaunch();
  logger.info(`Number of CPU cores, Physical: ${physicalCpuCount}, Logical: ${logicalCpuCount}`);
  logger.info(`Number of processes for thumbnail generation: ${numberOfProcessesToUse}`);

  // The worker process needs to be restarted per thumbnail.
  // If the worker process continues to be used for multiple thumbnails,
  // the memory consumption of the process increases, and the app will eventually crash.
  // In the code below, thumbnail generation is split into chunks, and worker processes are restarted by each chunk.
  // By numberOfFilesInChunk === numberOfProcessesToUse, each worker process will be restarted per thumbnail.
  const numberOfFilesInChunk = numberOfProcessesToUse;

  perfMark('thumbnails:main-started', { files: waiting.length });
  const failures = new ThumbnailFailures();
  let files = 0;
  for (let chunkNumber = 1; waiting.length > 0; chunkNumber++) {
    const argChunk = waiting.splice(0, numberOfFilesInChunk);
    files += argChunk.length;
    logger.info(`Started chunk #${chunkNumber}, of ${argChunk.length} files; ${waiting.length} files wait after it.`);
    await runWorkerForThumbnailGeneration(argChunk, failures);
    for (const arg of argChunk)
      waitingOrBeingMade.delete(waitingOrBeingMadeKey(arg.srcFilePath, arg.longerSide));
    logger.info(`Finished chunk #${chunkNumber}.`);
  }
  failures.record();
  logFilesWithoutThumbnail(failures.filePaths);
  perfMark('thumbnails:main-finished', { files });
}

/**
 * Logs the files whose thumbnails could not be made since the main process started to make the thumbnails that waited,
 * together, as the dialog of the status bar of the generation listed them before it was removed
 * (src/app/thumbnail-generation/service/thumbnail-generation.service.ts). Each is logged with its reason too, as it
 * fails. Not recorded, as the paths are the user's: "Thumbnail Generation Failed" records the reasons only.
 */
function logFilesWithoutThumbnail(filePaths: string[]): void {
  if (filePaths.length === 0)
    return;
  logger.warnNotRecorded(`The thumbnails of the following ${filePaths.length} files could not be made:${stringArrayToLogText(filePaths)}`);
}

async function runWorkerForThumbnailGeneration(argArray: ThumbnailFileGenerationArg[], failures: ThumbnailFailures) {
  const logLines = argArray.map(arg => `From "${arg.srcFilePath}", a thumbnail file "${arg.outputFilePath}" will be generated.`);
  const logText = stringArrayToLogText(logLines);
  logger.info(`Queuing tasks for worker to generate thumbnail:${logText}`);

  await Promise.allSettled(argArray.map(arg => generateThumbnailAndLog(arg, failures)));
}

/**
 * Makes the thumbnail of `arg` in a process of its own, and writes the log of the attempt, which says whether it was
 * made, at its size, once the thumbnails of the same file that started before have ended (oneWriteAtATime): the
 * previous size's, when a folder's thumbnails are made again at a new size. Never rejects: a failure is in the log,
 * and in `failures`.
 * TL;DR: The thumbnail and the log that were there go first, so that the cache never says that it has the new
 * thumbnail, of another size or of a newer version of the photo, while it has the previous one.
 * Details: The worker writes the thumbnail last, once it has made it, in the same file as the previous one. The previous
 * file stayed when the worker failed, and the log said that the thumbnail was made at the new size, as only whether a
 * file was there was looked at; and the previous log stayed beside the new file when the new log could not be written.
 */
export function generateThumbnailAndLog(arg: ThumbnailFileGenerationArg, failures: ThumbnailFailures,
                                        workerFile = FileForWorker.absoluteFilePath): Promise<void> {
  return oneWriteAtATime(arg.outputFilePath, () => generateThumbnailAndLogNow(arg, failures, workerFile));
}

async function generateThumbnailAndLogNow(arg: ThumbnailFileGenerationArg, failures: ThumbnailFailures,
                                          workerFile: string): Promise<void> {
  const logFilePath = pathModule.join(arg.outputFileDir, `${pathModule.basename(arg.srcFilePath)}.log.json`);
  await Promise.all([logFilePath, arg.outputFilePath].map(filePath => fs.promises.rm(filePath, { force: true }).catch(error =>
    logger.warn(logged`Failed to remove "${filePath}" before its thumbnail is made again. error: ${error}`, error))));

  let result: ThumbnailFileGenerationResult;
  try {
    result = await generateThumbnailInProcess(arg, workerFile);
  } catch (error) {
    // The worker process failed and sent nothing back, such as when it crashed. The generation log file is still
    // written: the window counts a thumbnail as done by it, and without it would wait for this one for ever.
    logger.errorNotRecorded(`The worker for thumbnail generation failed for "${arg.srcFilePath}". error: ${error}`, error);  // Recorded as "worker-failed", below.
    failures.addFile(arg.srcFilePath, 'worker-failed', error);
    try {
      await createThumbnailGenerationLogFile(arg.srcFilePath, arg.outputFileDir, false, logger, undefined, arg.longerSide);
    } catch (logFileError) {
      logger.error(logged`Failed to write the thumbnail generation log file for "${arg.srcFilePath}".`, logFileError);
    }
    return;
  }

  const { status, error } = result ?? {};
  logger.info(`Observed completion of worker for thumbnail generation. Status: ${status}`);
  logger.info(`Finished attempting to create a thumbnail file "${arg.outputFilePath}" from "${arg.srcFilePath}".`);
  const isThumbnailFileCreated = status === 'success' && await fs.promises.access(arg.outputFilePath).then(() => true, () => false);
  logger.info(`Was the thumbnail file created? -> ${isThumbnailFileCreated}`);
  if (!isThumbnailFileCreated) {
    // Recorded as a reason of failed thumbnails (thumbnail-failures.ts), below.
    logger.warnNotRecorded(`Failed to create a thumbnail file: the worker answered ${status}, or the file is not there.` +
      ` Attempted to create a thumbnail file "${arg.outputFilePath}" from "${arg.srcFilePath}". Error: ${error}`);
    failures.addFile(arg.srcFilePath, status ?? 'unknown', error);
  }
  try {
    await createThumbnailGenerationLogFile(arg.srcFilePath, arg.outputFileDir, isThumbnailFileCreated, logger, undefined, arg.longerSide);
  } catch (logFileError) {
    logger.error(logged`Failed to write the thumbnail generation log file for "${arg.srcFilePath}".`, logFileError);
  }
}

/**
 * TL;DR: Makes the thumbnail of `arg` in a process of its own, and resolves with the result that the process sent once
 * the process has ended, or rejects when it ended without sending one, as when it crashed.
 * Details: Each thumbnail gets a new process, as the memory of a process grows with each that it makes (see
 * generateThumbnails). The process is Electron's utility process rather than child_process.fork, which Electron refuses
 * with the fuse runAsNode off (docs/contributing/electron-fuses.md). It runs `workerFile`, which the tests replace.
 */
export function generateThumbnailInProcess(arg: ThumbnailFileGenerationArg,
                                           workerFile = FileForWorker.absoluteFilePath): Promise<ThumbnailFileGenerationResult> {
  return new Promise((resolve, reject) => {
    const worker = utilityProcess.fork(workerFile, [], { serviceName: 'Photo Location Map Thumbnail Generation' });
    let result: ThumbnailFileGenerationResult | undefined;
    let fatalError = '';
    // A message posted before the worker listens is kept for it.
    worker.once('spawn', () => worker.postMessage({ ...arg }));
    worker.once('message', (sent: ThumbnailFileGenerationResult) => {
      result = sent;
      worker.kill();
    });
    // A fatal error of V8 in the worker, which Electron emits before 'exit': without a listener, the worker's emitter
    // would throw it in the main process.
    worker.on('error', (type, location) => { fatalError = ` after ${type} at ${location}`; });
    // Settled once the process has ended, not when its result arrives: the next chunk's processes start then, and this
    // one, still ending, would hold its memory beside theirs.
    worker.once('exit', code => {
      if (result)
        resolve(result);
      else
        reject(new Error(`The process for thumbnail generation exited with code ${code}${fatalError} without sending a result.`));
    });
  });
}
