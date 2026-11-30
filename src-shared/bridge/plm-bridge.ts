import type { PhotosRead } from '../exif/exif-read-result.js';
import type { HeifEmbeddedThumbnail, HeifWholeImage } from '../heif/heif-images.js';
import type { IpcParams } from '../ipc/ipc-params.js';
import type { PhotoDataViewerIpcParams } from '../photo-data-viewer/photo-data-viewer-ipc-params.js';
import type { StartupMetadata } from '../startup/startup-metadata.js';
import type { ThumbnailQuality } from '../user-settings/thumbnail-quality.js';

/** The tree of a folder that the user opens, which the main process made (src-main/directory-tree/), as plain data. */
export type DirectoryTreeResult =
  | {
    kind: 'ok';
    /** Each item has `fsStats` with the item's `mtime`; null when the folder is not there, as directory-tree returns. */
    tree: DirectoryTree | null;
    /** For each file with a Live Photos movie next to it, the movie's path, lowercased as the app has matched it. */
    livePhotos: Record<string, string>;
  }
  | { kind: 'failed'; message: string };

/** Where the thumbnail of one photo is in the cache (src-main/thumbnail-generation/thumbnail-state.ts). */
export interface ThumbnailState {
  /** A thumbnail was attempted for the file as it is now: made, or failed. */
  attemptFinished: boolean;
  /** A thumbnail of the file as it is now is in the cache. */
  cacheAvailable: boolean;
  /** Where the thumbnail is, or will be. */
  thumbnailFilePath: string;
}

/** A JPEG or PNG photo's file, read for its thumbnail (src-main/thumbnail-generation/jpeg-png-thumbnail-files.ts). */
export interface PhotoFileForThumbnail {
  bytes: Uint8Array;
  /** The time that the file was last modified when it was read, as an ISO string, which the cache keeps. */
  lastModified: string;
}

/**
 * A JPEG that the camera wrote in a Canon CR3 photo, read for the thumbnail that the page makes of the photo
 * (readCr3JpegForThumbnail in src-main/cr3/cr3-preview.ts): `lastModified` is the CR3 file's.
 */
export interface Cr3JpegForThumbnail extends PhotoFileForThumbnail {
  /** EXIF's Orientation, from 1 to 8, at which the JPEG is shown. */
  orientation: number;
}

/**
 * A JPEG that a TIFF photo holds, or that the main process made of one of its images, read for the thumbnail that the
 * page makes of the photo (readTiffJpegForThumbnail in src-main/tiff/tiff-thumbnail.ts): `lastModified` is the TIFF
 * file's.
 */
export interface TiffJpegForThumbnail extends PhotoFileForThumbnail {
  /** The TIFF file's Orientation, from 1 to 8, at which the JPEG is shown. */
  orientation: number;
}

/**
 * What a path given to the app opens, as the main process found it: the path of `--open`, which the app opens after it
 * launches, or that of a folder or a file that the user dropped on the main window.
 */
export type OpenTarget =
  | { kind: 'none' }
  | { kind: 'file'; path: string; parentFolderPath: string }
  | { kind: 'directory'; path: string }
  | { kind: 'unexpected'; path: string }
  /** The path could not be read, such as one that is not there; `message` is the error's. */
  | { kind: 'failed'; path: string; message: string };

/** Stops a listener. */
export type Unsubscribe = () => void;
type Listener = () => void;
type AnalyticsListener = (category: string, action: string, label?: string, value?: string | number) => void;

/**
 * What the main window's preload (electron-util/preload/main-window.cjs) gives its page, as `window.plm`: the only
 * way the page, which has no Node.js and runs sandboxed with context isolation, reaches the main process. Each
 * member is one operation that the app needs; the main process checks that a request came from the main window's
 * page, and what it asks for (src-main/ipc/).
 */
export interface PlmBridge {
  readonly version: 1;
  /** Asked for once, synchronously, before the page's modules ran; null when the main process refused. */
  readonly startup: StartupMetadata | null;
  readonly storage: {
    /** The renderer's settings, read once (src-shared/user-data-storage/). */
    snapshot(): Record<string, string>;
    write(storagePath: ReadonlyArray<string>, value: string): Promise<void>;
  };
  readonly log: { append(message: string): void };
  readonly analytics: {
    sendToBackend(category: string, action: string, label?: string, value?: string | number): void;
    onAmplitudeEvent(listener: AnalyticsListener): Unsubscribe;
    onMixpanelEvent(listener: AnalyticsListener): Unsubscribe;
  };
  readonly folderDialog: {
    show(request: { defaultPath?: string }): Promise<{ canceled: boolean, filePaths: string[] }>;
    /** Whether the folder that the picker starts in is still a folder; false for any other path. */
    isDirectory(directoryPath: string): Promise<boolean>;
  };
  readonly exif: {
    /**
     * What the main process read of the photos at `filePaths`, of one folder, in their order: from the cache of what it
     * read, for each photo that has not changed since (src-main/exif/photo-data-cache.ts). `lastOfFolder` says that every
     * photo of the folder has been asked for with this request, so that the folder's file of the cache is written.
     */
    readPhotos(filePaths: string[], lastOfFolder: boolean): Promise<PhotosRead>;
  };
  readonly photoDataCache: {
    /** The size of the cache's files, in bytes. */
    size(): Promise<number>;
    /** Empties the cache; no restart is needed. */
    delete(): Promise<void>;
  };
  readonly cr3: {
    /** An embedded JPEG and the orientation at which to show it, or null when there is no usable JPEG. */
    preview(filePath: string, preferLarge: boolean): Promise<{ bytes: Uint8Array; orientation: number } | null>;
    /**
     * The embedded JPEG from which the page makes the photo's thumbnail of `longerSide` pixels on its longer side, at
     * High quality; null when there is no usable JPEG.
     */
    jpegForThumbnail(filePath: string, longerSide: number): Promise<Cr3JpegForThumbnail | null>;
  };
  readonly tiff: {
    /**
     * The JPEG from which the page makes the photo's thumbnail of `longerSide` pixels on its longer side at `quality`;
     * null when none can be made.
     */
    jpegForThumbnail(filePath: string, longerSide: number, quality: ThumbnailQuality): Promise<TiffJpegForThumbnail | null>;
  };
  /**
   * Whether the metadata of each photo marks a face, for the search for faces (src-main/face-search/): up to 100
   * photos of the folders that the user opened at a time, answered in their order.
   */
  readonly faceRegions: { have(filePaths: string[]): Promise<boolean[]> };
  readonly directoryTree: { create(directoryPath: string): Promise<DirectoryTreeResult> };
  readonly thumbnails: {
    /**
     * Has the main process make the thumbnails of `heifFilePathsToGenerate`, `longerSide` pixels on their longer side
     * (src-shared/user-settings/thumbnail-size.ts), after any that wait to be made.
     */
    generate(allHeifFilePaths: string[], heifFilePathsToGenerate: string[], longerSide: number): Promise<void>;
    /** Where the thumbnail of each file is, as it is in the cache at `longerSide`: one of another size counts as none. */
    state(filePaths: string[], longerSide: number): Promise<ThumbnailState[]>;
    /** Drops the thumbnails that wait to be made, for a new setting of their quality; those being made are finished. */
    cancel(): Promise<void>;
  };
  /**
   * The images of a HEIF photo of a folder that the user opened, which the page decodes for its thumbnail
   * (src-main/heif/); null when the file has no such image, or it cannot be read.
   */
  readonly heif: {
    /** The thumbnail item of the primary image. */
    embeddedThumbnail(filePath: string): Promise<HeifEmbeddedThumbnail | null>;
    /** The same, an HEVC one, decoded by libheif to a JPEG of the image, for a page that cannot decode HEVC. */
    embeddedThumbnailJpeg(filePath: string): Promise<Uint8Array | null>;
    /** The tiles of the primary image. */
    wholeImage(filePath: string): Promise<HeifWholeImage | null>;
  };
  /**
   * The thumbnails that the page makes of the JPEG and PNG photos of a folder that the user opened
   * (src/app/jpeg-png-thumbnail/), which the main process keeps in the cache.
   */
  readonly jpegPngThumbnails: {
    /** The photo's file as it is now; null when it cannot be read. */
    readPhoto(filePath: string): Promise<PhotoFileForThumbnail | null>;
    /**
     * Keeps the thumbnail of the photo as it was when it was read, `longerSide` pixels on its longer side, or, with
     * null, that none could be made of it, so that it is not tried again until the file or the size changes. Resolves
     * with where the thumbnail is, once it is written.
     */
    save(filePath: string, lastModified: string, jpeg: Uint8Array | null, longerSide: number): Promise<string>;
  };
  readonly thumbnailCache: {
    /** Combined size in bytes of the files in the thumbnail cache. */
    size(): Promise<number>;
    open(): Promise<void>;
    /** Empties the cache, then restarts the app; the restart ends the page. */
    deleteAndRestart(): Promise<void>;
  };
  readonly shell: {
    /** Opens an http or https URL in the OS browser. */
    openExternal(url: string): Promise<void>;
    /** Opens a file or folder in an opened folder, with the OS. */
    openWithAssociatedApp(filePath: string): Promise<void>;
    openContainingFolder(filePath: string): Promise<void>;
  };
  readonly app: { restart(): void };
  readonly commandLine: { openTarget(): Promise<OpenTarget> };
  /**
   * A folder or a file that the user dropped on the page, given as the File of the drop: the preload reads its path,
   * so that the page can have only what the user dropped opened. A File that is not on the disk opens nothing.
   */
  readonly droppedItem: {
    /** What the item would open, for the page to ask the user; nothing is chosen yet. */
    openTarget(file: File): Promise<OpenTarget>;
    /**
     * Chooses the item, once the user has confirmed: the page may then read its folder, or the folder that it is in.
     */
    choose(file: File): Promise<OpenTarget>;
  };
  readonly menus: {
    updateUndoRedo(params: IpcParams.PhotoSelection.UpdateUndoRedoMenus): Promise<void>;
    updateSelectPreviousNext(params: IpcParams.PhotoSelection.UpdateSelectPreviousNextMenus): Promise<void>;
    updateShowPreviousNext(params: IpcParams.ShowPreviousNext.UpdateMenus): Promise<void>;
    updateNarrowDownToPhotosWithFaces(params: IpcParams.PhotoSelection.UpdateNarrowDownToPhotosWithFacesMenu): Promise<void>;
  };
  /**
   * The map in full screen (src/app/map/leaflet-map/full-screen/): the main process puts the window in full screen
   * with it, unless the window is already, gives the window back as it was without it, and checks the View menu's item.
   */
  readonly mapFullScreen: { set(on: boolean): Promise<void> };
  /** Whether the View menu's Group Photo Markers item is checked after the user changes it. */
  readonly photoMarkerGrouping: { onChanged(listener: (grouped: boolean) => void): Unsubscribe };
  readonly photoDataViewer: { open(params: PhotoDataViewerIpcParams): Promise<void> };
  readonly explorerContextMenu: { add(): Promise<void>; remove(): Promise<void> };
  readonly events: {
    onAboutBox(listener: Listener): Unsubscribe;
    onManageSettings(listener: Listener): Unsubscribe;
    onWelcomeDialog(listener: Listener): Unsubscribe;
    onUndo(listener: Listener): Unsubscribe;
    onRedo(listener: Listener): Unsubscribe;
    onSelectPrevious(listener: Listener): Unsubscribe;
    onSelectNext(listener: Listener): Unsubscribe;
    /** The View menu's Show Photo Taken Before was clicked. */
    onShowPrevious(listener: Listener): Unsubscribe;
    /** The View menu's Show Photo Taken After was clicked. */
    onShowNext(listener: Listener): Unsubscribe;
    onNarrowDownToPhotosWithFaces(listener: Listener): Unsubscribe;
    /** The View menu's Map in Full Screen was clicked. */
    onToggleMapFullScreen(listener: Listener): Unsubscribe;
    /** The window left full screen, by any means. */
    onWindowLeftFullScreen(listener: Listener): Unsubscribe;
    onRecordAtAppLaunchFinished(listener: Listener): Unsubscribe;
  };
}

declare global {
  interface Window {
    plm?: PlmBridge;
  }
}

/** The bridge, in a page that the main window's preload ran in; undefined elsewhere, as in the main process. */
export function plmBridge(): PlmBridge | undefined {
  return typeof window === 'undefined' ? undefined : window.plm;
}

/** What the preload dispatches on window once window.plm is there (electron-util/preload/main-window.cjs). */
export const bridgeReadyEvent = 'plm-bridge-ready';

/**
 * TL;DR: Resolves once the page has its bridge: at once, as the preload runs before the page's scripts, or when the
 * preload, run after them, says it is there. src/main.ts waits for it before it loads the app.
 * Details: Under Playwright's debugger, which pauses each new page at its start, Electron 45.2.1 ran the sandboxed
 * preload after the page's module in 6 of 16 launches of the e2e suite's profile: at 70 to 77 ms, after
 * DOMContentLoaded at 64 to 69 ms, against 3 to 10 ms, well before it, in the others. The app's modules read the
 * startup metadata while they are evaluated, so the page then failed with "process is not defined", as DevOrProd took
 * it for a page with Node.js. Launches without a debugger, 35 of them, and with Playwright's switches but no
 * debugger attached, ran the preload first every time. Waiting costs nothing when the preload is first.
 */
export function whenBridgeReady(): Promise<void> {
  if (plmBridge())
    return Promise.resolve();
  // This file is also built for the main process, without the DOM's types.
  const target = window as unknown as { addEventListener(type: string, listener: () => void, options: { once: boolean }): void };
  return new Promise(resolve => target.addEventListener(bridgeReadyEvent, () => resolve(), { once: true }));
}

/** The bridge, which the renderer's code cannot do without. */
export function bridge(): PlmBridge {
  const plm = plmBridge();
  if (!plm)
    throw new Error('This page has no bridge to the main process (electron-util/preload/main-window.cjs).');
  return plm;
}
