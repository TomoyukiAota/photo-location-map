export namespace IpcConstants {
  /** What `--open` asks the app to open after it launches, checked by the main process (src-main/command-line-options/). */
  export namespace CommandLineOptions {
    export const OpenTarget = 'ipc-constants-get-open-target';
  }

  /**
   * A folder or a file that the user dropped on the main window, whose path the preload reads from the File that the
   * page gives it (src-main/dropped-item/).
   */
  export namespace DroppedItem {
    /** What the item would open, before the user confirms. */
    export const OpenTarget = 'ipc-constants-dropped-item-open-target';
    /** The item that the user confirmed, whose folder the page may then read. */
    export const Choose = 'ipc-constants-dropped-item-choose';
  }

  export namespace RecordAtAppLaunch {
    export const Finished = 'ipc-constants-record-at-app-launch-finished';
  }

  export namespace AboutBox {
    export const Name = 'ipc-constants-show-about-box';
  }

  export namespace ManageSettings {
    export const Name = 'ipc-constants-manage-settings';
  }

  export namespace WelcomeDialog {
    export const Name = 'ipc-constants-show-welcome-dialog';
  }

  export namespace ThumbnailGenerationInMainProcess {
    export const Name = 'ipc-constants-thumbnail-generation-in-main-process';
    /** Drops the thumbnails that wait to be made; those being made are finished. */
    export const Cancel = 'ipc-constants-thumbnail-generation-cancel';
  }

  export namespace PhotoDataViewer {
    export const Name = 'ipc-constants-launch-photo-data-viewer';
    /** Photo Data Viewer's page asks its window's photo (electron-util/preload/photo-data-viewer.cjs). */
    export const Photo = 'ipc-constants-photo-data-viewer-photo';
  }

  export namespace PhotoSelection {
    export const Undo = 'ipc-constants-photo-selection-undo';
    export const Redo = 'ipc-constants-photo-selection-redo';
    export const UpdateUndoRedoMenus = 'ipc-constants-photo-selection-update-undo-redo-menus';
    /** The Selection menu's Select Previous and Select Next, which act on the one selected photo (src-main/menu/selection-menu.ts). */
    export const SelectPrevious = 'ipc-constants-photo-selection-select-previous';
    export const SelectNext = 'ipc-constants-photo-selection-select-next';
    export const UpdateSelectPreviousNextMenus = 'ipc-constants-photo-selection-update-select-previous-next-menus';
    /** The Selection menu's Narrow Down to Photos with Faces, which acts on the selected photos (src/app/face-search/). */
    export const NarrowDownToPhotosWithFaces = 'ipc-constants-photo-selection-narrow-down-to-photos-with-faces';
    export const UpdateNarrowDownToPhotosWithFacesMenu = 'ipc-constants-photo-selection-update-narrow-down-to-photos-with-faces-menu';
  }

  /**
   * The View menu's Show Photo Taken Before and Show Photo Taken After, which act on the photo of the popup open on the
   * map (src-main/menu/show-previous-next-menu.ts, src/app/shared/service/show-previous-next.service.ts).
   */
  export namespace ShowPreviousNext {
    export const ShowPrevious = 'ipc-constants-show-previous-next-show-previous';
    export const ShowNext = 'ipc-constants-show-previous-next-show-next';
    export const UpdateMenus = 'ipc-constants-show-previous-next-update-menus';
  }

  /**
   * The map in full screen: the window in full screen, with the map alone in it (src-main/menu/map-full-screen.ts,
   * src/app/map/leaflet-map/full-screen/).
   */
  export namespace MapFullScreen {
    /** The page puts the map in full screen, or takes it out, which the window and the View menu's item follow. */
    export const Set = 'ipc-constants-map-full-screen-set';
    /** The View menu's Map in Full Screen, clicked. */
    export const Toggle = 'ipc-constants-map-full-screen-toggle';
    /** The window has left full screen, whatever left it, which ends the map's full screen. */
    export const WindowLeft = 'ipc-constants-map-full-screen-window-left';
  }

  export namespace PhotoMarkerGrouping {
    /** The View menu has changed whether photo markers are grouped. */
    export const Changed = 'ipc-constants-photo-marker-grouping-changed';
  }

  /** The faces that a photo's metadata marks, which the search for faces takes as found (src-main/face-search/). */
  export namespace FaceRegions {
    export const Have = 'ipc-constants-face-regions-have';
  }

  export namespace ExplorerContextMenu {
    export const Add = 'ipc-constants-explorer-context-menu-add';
    export const Remove = 'ipc-constants-explorer-context-menu-remove';
  }

  /** The renderer's synchronous request for what it needs to know about the app (src-shared/startup/). */
  export namespace StartupMetadata {
    export const Get = 'ipc-constants-get-startup-metadata';
  }

  /** The folder picker for Open Folder, shown by the main process for the window that asks. */
  export namespace FolderDialog {
    export const Show = 'ipc-constants-show-folder-dialog';
    /** Whether the folder that the picker would start in is still a folder (open-folder-dialog-history.ts). */
    export const IsDirectory = 'ipc-constants-folder-dialog-is-directory';
  }

  /** The tree of a folder that the user opens, made off the main thread by the main process (src-main/directory-tree/). */
  export namespace DirectoryTree {
    export const Create = 'ipc-constants-create-directory-tree';
  }

  /**
   * The images of a HEIF photo that the main window's page decodes for its thumbnail (src-main/heif/): the file's
   * thumbnail item, the same decoded to a JPEG by libheif for a page that cannot decode HEVC, and the tiles of the
   * whole image.
   */
  export namespace Heif {
    export const EmbeddedThumbnail = 'ipc-constants-heif-embedded-thumbnail';
    export const EmbeddedThumbnailJpeg = 'ipc-constants-heif-embedded-thumbnail-jpeg';
    export const WholeImage = 'ipc-constants-heif-whole-image';
  }

  /**
   * The thumbnails that the main window's page makes of the JPEG and PNG photos without one in their EXIF data
   * (src/app/jpeg-png-thumbnail/): the photo's file, which the main process reads for the page, and the thumbnail,
   * which it keeps in the cache (src-main/thumbnail-generation/jpeg-png-thumbnail-files.ts).
   */
  export namespace JpegPngThumbnail {
    export const ReadPhoto = 'ipc-constants-jpeg-png-thumbnail-read-photo';
    export const Save = 'ipc-constants-jpeg-png-thumbnail-save';
  }

  export namespace Cr3 {
    /** A JPEG embedded in a Canon CR3 photo, for the main window's thumbnails. */
    export const Preview = 'ipc-constants-cr3-preview';
    /** The JPEG embedded in a Canon CR3 photo from which the main window's page makes its thumbnail. */
    export const JpegForThumbnail = 'ipc-constants-cr3-jpeg-for-thumbnail';
  }

  export namespace Tiff {
    /**
     * The JPEG from which the main window's page makes the thumbnail of a TIFF photo: one that the file holds, or one
     * that the main process makes of an image of the file (src-main/tiff/).
     */
    export const JpegForThumbnail = 'ipc-constants-tiff-jpeg-for-thumbnail';
  }

  /** The cache of thumbnails (src-main/thumbnail-generation/). */
  export namespace ThumbnailCache {
    /** Whether each file's thumbnail was attempted and is in the cache, and where it is. */
    export const State = 'ipc-constants-thumbnail-state';
    export const Size = 'ipc-constants-thumbnail-cache-size';
    export const Open = 'ipc-constants-open-thumbnail-cache';
    export const DeleteAndRestart = 'ipc-constants-delete-thumbnail-cache-and-restart';
  }

  /** Opening a web page in the OS browser, and a file or folder with the OS (src-main/shell/). */
  export namespace Shell {
    export const OpenExternal = 'ipc-constants-open-external-url';
    export const OpenWithAssociatedApp = 'ipc-constants-open-with-associated-app';
    export const OpenContainingFolder = 'ipc-constants-open-containing-folder';
  }

  /** A line of a renderer's log, which the main process writes to the log file (src-main/log/). */
  export namespace Log {
    export const Append = 'log-file-writer-append';
  }

  /**
   * EXIF and what the embedded thumbnail is, of photos of a folder: read in the main process, or taken from the cache of
   * what it read (src-main/exif/).
   */
  export namespace Exif {
    export const ReadPhotos = 'ipc-constants-read-exif-of-photos';
  }

  /** The cache of what the main process read of the photos (src-main/exif/photo-data-cache.ts). */
  export namespace PhotoDataCache {
    export const Size = 'ipc-constants-photo-data-cache-size';
    export const Delete = 'ipc-constants-delete-photo-data-cache';
  }

  /** The settings: a renderer's synchronous request for its copy, and its writes (src-shared/user-data-storage/). */
  export namespace UserDataStorage {
    export const Snapshot = 'ipc-constants-user-data-storage-snapshot';
    export const Write = 'ipc-constants-user-data-storage-write';
  }

  /** A restart of the app, for a change that takes effect only on launch. Sent without waiting for an answer. */
  export namespace AppRestart {
    export const Request = 'ipc-constants-restart-app';
  }
}
