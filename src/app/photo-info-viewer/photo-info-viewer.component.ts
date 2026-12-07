import { Component, DestroyRef, effect, ElementRef, inject, input, signal } from '@angular/core';
import { MatMenuTrigger } from '@angular/material/menu';
import { Analytics } from '../../../src-shared/analytics/analytics';
import { FilenameExtension } from '../../../src-shared/filename-extension/filename-extension';
import { t } from '../../../src-shared/i18n/i18n';
import { Logger } from '../../../src-shared/log/logger';
import { isFilePathTooLongOnWindows, maxFilePathLengthOnWindows } from '../../../src-shared/max-file-path-length-on-windows/max-file-path-length-on-windows';
import { IconDataUrl } from '../../assets/icon-data-url';
import { PhotoViewerLauncher } from '../photo-viewer-launcher/photo-viewer-launcher';
import { Photo } from '../shared/model/photo.model';
import { openWithAssociatedApp } from '../shared/open-with-os';
import { NearViewDirective } from '../shared/near-view/near-view.directive';
import { OpenedDirectory } from '../shared/opened-directory';
import { HeifThumbnailService } from '../heif-thumbnail/heif-thumbnail.service';
import { hasUsableExifThumbnail, JpegPngThumbnailService, needsMadeThumbnail } from '../jpeg-png-thumbnail/jpeg-png-thumbnail.service';
import { ThumbnailSizeService } from '../shared/thumbnail-size/thumbnail-size.service';
import { Cr3PreviewService } from './cr3-preview.service.js';
import { MoreOptionsMenuService } from './more-options-menu/more-options-menu.service';
import { photoInfoViewerLogger as logger } from './photo-info-viewer-logger';
import { PhotoInfoViewerPlace } from './photo-info-viewer-place';
import { ThumbnailRotationService } from './thumbnail-rotation.service';
import { UndecodableThumbnailService } from './undecodable-thumbnail.service';
import { LoggedLine, logged } from '../../../src-shared/log/logged-line';
import { madeThumbnailUrl, photoFileUrl } from '../../../src-shared/main-window-schemes';

/** What the img element of a thumbnail shows. */
interface Thumbnail {
  /** An image of the photo; or what stands in for one that is being made, or for one that cannot be made. */
  readonly kind: 'image' | 'generating' | 'unavailable';
  /**
   * Whether the image is the small thumbnail that the photo holds, shown until a larger one is made of it: it fills
   * its place, stretched, rather than being shown at its own size, which is smaller than its place.
   */
  readonly provisional?: boolean;
  readonly src: string;
  /**
   * What a screen reader says of the image that says that the thumbnail is being made, or that the photo has none, as
   * the text under it says (photo-info-viewer.component.scss); for an image that cannot be loaded, what is shown in its
   * place: why, for a file whose path is too long for Windows. Null for an image of the photo, which tells a screen
   * reader nothing: a row of the tree and a popup have the photo's name beside it, and a tile of a cluster's popup is
   * named by its photo, with what it holds hidden from screen readers (the template).
   */
  readonly alt: string | null;
  /** What the log says about such a file. */
  readonly warning: LoggedLine | null;
}

/**
 * A picture with an hourglass, which the text under it explains, and the alt to screen readers: read once, as the
 * texts of viewerTexts are, for all the viewers.
 */
const generatingThumbnail: Thumbnail = {
  kind: 'generating', src: IconDataUrl.generatingThumbnail, alt: t('photoInfo.generatingThumbnail'), warning: null,
};
/** The photo has no thumbnail that the app can show: a crossed-out picture, with the same text and alt, read once. */
const unavailableThumbnail: Thumbnail = { kind: 'unavailable', src: IconDataUrl.noThumbnail, alt: t('photoInfo.noThumbnail'), warning: null };

/**
 * How long the class that fades a new thumbnail in stays: 300 ms of its animation (photo-info-viewer.component.scss),
 * and 500 ms for a late start. The animation took 2 s while only HEIF thumbnails were made, each of which took about
 * that long; a JPEG's thumbnail is made in tens of milliseconds, and would look faded long after it came.
 */
const fadeInAfterGenerationMs = 800;

/** The icons of the buttons, by what each button does. */
const buttonIcons = {
  rotate: IconDataUrl.rotate,
  openFile: IconDataUrl.launchExternalApp,
  livePhotos: IconDataUrl.play,
  moreOptions: IconDataUrl.moreOptions,
} as const;

/**
 * The texts of the viewer, which are the same for every photo: the buttons' tooltips, and what is said of a photo
 * that cannot be shown. Read once, as the language does not change while the application runs
 * (src-shared/i18n/i18n.ts), rather than with the `t` pipe, which would be an object of its own for each use in
 * each viewer.
 */
const viewerTexts = {
  rotate: t('photoInfo.rotateThumbnail'),
  openFile: t('photoInfo.openFile'),
  livePhotos: t('photoInfo.livePhotos'),
  moreOptions: t('photoInfo.moreOptions'),
  unavailable: t('photoInfo.unavailable'),
} as const;

/** The thumbnail that the camera wrote into the photo's EXIF data: until a larger one is made, when `provisional`. */
function thumbnailOfExif(photo: Photo, provisional = false): Thumbnail {
  return { kind: 'image', provisional, src: photo.exif.thumbnail.url, alt: null, warning: null };
}

/**
 * The photo itself as its thumbnail, which the page can show for a JPEG, PNG, WebP or AVIF file, for one whose
 * thumbnail the page cannot make (JpegPngThumbnailService), and that has no EXIF thumbnail that a place may show
 * (hasUsableExifThumbnail).
 */
function thumbnailOfPhotoItself(photo: Photo): Thumbnail {
  if (!isFilePathTooLongOnWindows(photo.path))
    return { kind: 'image', src: photoFileUrl(photo.path), alt: null, warning: null };

  return {
    kind: 'image',
    src: photoFileUrl(photo.path),
    alt: t('photoInfo.pathTooLong', { length: photo.path.length, maximum: maxFilePathLengthOnWindows }),
    warning: logged`
Thumbnail of ${photo.name} cannot be displayed because the length of the file path exceeds the maximum.
Please change the location of ${photo.name} to shorten the path.
-------------------------------
Maximum file path length: ${maxFilePathLengthOnWindows}
File path length of ${photo.name}: ${photo.path.length}
-------------------------------
File path of ${photo.name} is "${photo.path}"
`,
  };
}

/** The thumbnail that the app made of a photo, in its cache, at `longerSide`, which its address says (madeThumbnailUrl). */
function thumbnailOfGeneratedFile(photo: Photo, thumbnailFilePath: string, longerSide: number): Thumbnail {
  if (!isFilePathTooLongOnWindows(thumbnailFilePath))
    return { kind: 'image', src: madeThumbnailUrl(thumbnailFilePath, longerSide), alt: null, warning: null };

  return {
    kind: 'image',
    src: madeThumbnailUrl(thumbnailFilePath, longerSide),
    alt: t('photoInfo.generatedThumbnailPathTooLong', { length: thumbnailFilePath.length, maximum: maxFilePathLengthOnWindows }),
    warning: logged`
Thumbnail of ${photo.name} cannot be displayed because the length of the file path of the generated thumbnail exceeds the maximum.
Please change the location of ${photo.name} to shorten the path of the generated thumbnail.
-------------------------------
Maximum file path length: ${maxFilePathLengthOnWindows}
File path length of ${photo.name}: ${photo.path.length}
File path length of generated thumbnail: ${thumbnailFilePath.length}
-------------------------------
File path of ${photo.name} is "${photo.path}"
-------------------------------
File path of generated thumbnail is "${thumbnailFilePath}"
`,
  };
}

/**
 * A photo's information: its thumbnail, name and shooting time, with the buttons that turn the thumbnail, open the
 * file, play its Live Photos movie and open the menu of what else can be done with it.
 * TL;DR: One component for the three places that show a photo. Each has its own layout, which the styles give by
 * the place, and shows only the parts that it has room for.
 * Details:
 * - A row of the folder tree has the thumbnail and the shooting time, with the buttons in a column that shows while
 *   the pointer is over the row. A popup of the map has everything. A tile of a cluster's popup has the thumbnail,
 *   small, with a small button that turns it, and the shooting time on two lines; a click on it chooses the tile
 *   rather than opening the file.
 * - The template is used in the tree and in the cluster's popup. Leaflet makes a marker's popup itself, so the map
 *   makes that popup's component outside any template (src/app/map/leaflet-map/leaflet-content.service.ts).
 * - A screen reader is told nothing of the thumbnail of a photo in a row of the tree or in a popup, which have the
 *   photo's name beside it and the Open File button for what its click does. The image that stands in for a thumbnail
 *   being made, or for none, says so (Thumbnail.alt). The click that opens the file is the box's rather than the
 *   image's, for the reason in onThumbnailClick(). A tile is an option of the cluster's list box, which names it by its
 *   photo's name and shooting time (PhotoClusterViewerComponent), and what the tile holds is hidden from screen readers.
 * - Nothing that has to last is kept here: how far the thumbnail is turned is in ThumbnailRotationService, the
 *   thumbnail of a HEIF photo in HeifThumbnailService, that which the app makes of a JPEG or PNG photo, or of a CR3
 *   photo at High quality, in JpegPngThumbnailService, the JPEG that the camera wrote in a CR3 photo, shown as it is,
 *   in Cr3PreviewService, and the thumbnails of EXIF data, and the photos shown as themselves, that the page could not
 *   decode in UndecodableThumbnailService. The size of the box is a CSS custom property of the application's root element
 *   (ThumbnailSizeService), which the styles read. A component is made when its place shows the photo and destroyed
 *   when it no longer does, as when a folder of the tree is collapsed, so that a large folder costs no more than what
 *   is shown of it.
 * - Kept light: there is a component for every photo shown, thousands for a folder that has its photos in it, as
 *   each has a row in the tree. What the template shows is read through methods rather than computed values, which
 *   Angular follows in the same way, while a computed value is an object of its own in each component. The texts
 *   are read once for all the components, and the buttons have no listener that nothing needs. The More Options
 *   button opens the menu that the home view has once for every photo, rather than a menu of its own
 *   (MoreOptionsMenuComponent).
 * - In a row of the tree, it makes the thumbnail and the buttons only once the row comes near the part of the tree
 *   that is shown, which the row's NearViewDirective tells; the other places show everything at once. Until then it
 *   shows the shooting time, with room for the rest, so that the row is as high and as wide as it is with them, and
 *   nothing moves when they are made. A large folder expands faster and holds less so, and no thumbnail far from the
 *   view is loaded (docs/tasks/20261119_lazy-tree-rows/STATUS.md). A tile of a cluster's popup has the directive too,
 *   only for when to ask for the thumbnail that the app makes of a JPEG or PNG photo (JpegPngThumbnailService).
 * - Each element keeps the class that it had when this content was built with DOM calls, which the end-to-end
 *   tests find the elements by.
 */
@Component({
  selector: 'app-photo-info-viewer',
  templateUrl: './photo-info-viewer.component.html',
  styleUrl: './photo-info-viewer.component.scss',
  imports: [MatMenuTrigger],
  host: {
    '[attr.data-place]': 'place()',
  },
})
export class PhotoInfoViewerComponent {
  private readonly cr3PreviewService = inject(Cr3PreviewService);
  private readonly heifThumbnailService = inject(HeifThumbnailService);
  private readonly jpegPngThumbnailService = inject(JpegPngThumbnailService);
  private readonly thumbnailSizeService = inject(ThumbnailSizeService);
  private readonly thumbnailRotationService = inject(ThumbnailRotationService);
  private readonly undecodableThumbnailService = inject(UndecodableThumbnailService);

  public readonly photo = input.required<Photo>();
  public readonly place = input.required<PhotoInfoViewerPlace>();

  protected readonly icons = buttonIcons;
  protected readonly texts = viewerTexts;

  /** Whether the thumbnail has just come in place of the image that says that it is being made, and fades in. */
  protected readonly fadesInAfterGeneration = signal(false);

  /** The menu that the More Options button opens, which the home view has for every photo (MoreOptionsMenuComponent). */
  protected readonly moreOptionsMenu = inject(MoreOptionsMenuService).menu;

  /** Whether the row of the tree that this is in has come near the part of the tree that is shown; none elsewhere. */
  protected readonly nearView = inject(NearViewDirective, { optional: true });

  /** The movie of a photo's Live Photos, for livePhotosFilePath(). */
  private livePhotos: { photo: Photo; filePath: string | null } | undefined;

  constructor() {
    const host = inject<ElementRef<HTMLElement>>(ElementRef);
    let fadeInTimer: ReturnType<typeof setTimeout> | undefined;
    /**
     * The CR3 photo whose camera's JPEG this shows as it is, at which quality, and how to stop reading it. Stopped where
     * it is used, rather than by a function of its own, which each viewer would hold: 0.1 MB for 2,000 rows of the tree.
     */
    let cr3Preview: { photo: Photo; preferLarge: boolean; stop: () => void } | undefined;
    inject(DestroyRef).onDestroy(() => {
      clearTimeout(fadeInTimer);
      cr3Preview?.stop();
    });
    /** The photo whose thumbnail was being made when this last looked. */
    let photoPathOfGeneratingThumbnail: string | undefined;

    // What follows from the photo and its thumbnail, apart from what the template shows.
    effect(() => {
      const photo = this.photo();
      if (!photo?.path) {
        Logger.error(logged`[PhotoInfoViewerComponent] photo.path is not available. photo: ${photo}, photo?.name: ${photo?.name}`, photo);
        return;
      }

      // The JPEG that the camera wrote in a CR3 photo, as it is: at Fast, and at High quality where the app cannot make
      // the photo's thumbnail. It is read for as long as the photo and the quality stay, not again at each run of this
      // effect: a run comes when the image does, and a new read would drop that image and read it again.
      const preferLarge = this.prefersLargeCr3Preview();
      const showsCr3Preview = FilenameExtension.isCr3(photo.filenameExtension) && this.showsCr3Preview(photo);
      if (!showsCr3Preview || cr3Preview?.photo !== photo || cr3Preview.preferLarge !== preferLarge) {
        cr3Preview?.stop();
        cr3Preview = showsCr3Preview
          ? { photo, preferLarge, stop: this.cr3PreviewService.watch(host.nativeElement, photo, preferLarge) }
          : undefined;
      }

      const thumbnail = this.thumbnail();
      if (thumbnail.warning)
        logger.warn(thumbnail.warning);

      // A HEIF photo's thumbnail is made once a place shows the photo, and replaced once its high quality is made.
      if (FilenameExtension.isThumbnailGenerationAvailable(photo.filenameExtension))
        this.heifThumbnailService.watch(photo.path);
      // That of a JPEG or PNG photo that the app makes, without one in its EXIF data that a place may show or, at High
      // quality, with one smaller than the chosen size, and that of a CR3 photo at High quality, once a row or a tile
      // comes near the view, as its NearViewDirective says, and at once in a popup, which has none. A row tells how far
      // it was from the window's middle, as the sidebar fills the window's height; the tiles of a popup are made in
      // their order, whose first are those that the popup shows.
      if (this.needsMadeThumbnail(photo) && (this.nearView?.isNear() ?? true)) {
        const distance = this.place() === 'dir-tree-view' ? this.nearView?.distanceFromMiddleWhenNear ?? 0 : 0;
        this.jpegPngThumbnailService.watch(photo.path, distance);
      }

      if (thumbnail.kind === 'generating') {
        photoPathOfGeneratingThumbnail = photo.path;
        return;
      }

      // A thumbnail that comes in place of the image that says that it is being made fades in, whether or not that
      // image had started to show, as a HEIF photo's small thumbnail does; not one that was there from the first, nor
      // the one of high quality that replaces a small one, which the owner chose to keep switching at once. The class
      // is applied and removed, so that the thumbnail fades in just once: an animation starts again whenever its
      // element is put back into the page, as a popup's content is.
      if (thumbnail.kind === 'image' && photoPathOfGeneratingThumbnail === photo.path) {
        this.fadesInAfterGeneration.set(true);
        clearTimeout(fadeInTimer);
        fadeInTimer = setTimeout(() => this.fadesInAfterGeneration.set(false), fadeInAfterGenerationMs);
      }
      photoPathOfGeneratingThumbnail = undefined;
    });
  }

  /**
   * The photo's thumbnail. For a JPEG, PNG or TIFF photo, the one in its EXIF data, unless the app makes one of it
   * (needsMadeThumbnail), as it does of one whose EXIF thumbnail the page cannot decode (UndecodableThumbnailService)
   * or lies on its side against the photo (isExifThumbnailOnItsSide): then the one that JpegPngThumbnailService makes,
   * with its EXIF thumbnail shown until then, and shown instead where none can be made, or the photo itself where it has
   * none that a place may show (hasUsableExifThumbnail), unless the page could not decode the photo either. A TIFF
   * photo, which the page cannot show itself, shows its EXIF thumbnail then where the page decodes it, even on its side.
   * For a HEIF photo, the one that HeifThumbnailService makes: the small thumbnail that the photo holds, shown until the
   * one of the quality that the settings choose is made; its EXIF thumbnail, where it has one that a place may show,
   * until the small one is decoded, or where the photo holds none, until the one of that quality is made; and where none
   * could be made, its EXIF thumbnail where the page decodes it, even on its side. A CR3 photo shows at High quality the
   * one that JpegPngThumbnailService makes of the JPEG that the camera wrote in it, and at Fast, or where none can be
   * made, that JPEG itself, read when it comes near the view (Cr3PreviewService). Another photo shows the one in its
   * EXIF data where it has one that the page decodes, even on its side, as the app makes no other of it. A photo that
   * has none of these shows the image that says that it has no thumbnail: a TIFF photo of which none can be made and
   * without an EXIF thumbnail that the page decodes, a HEIF photo of which none could be made and without an EXIF
   * thumbnail that the page decodes, a CR3 photo without a usable JPEG, and a photo whose image could not be decoded.
   */
  protected thumbnail(): Thumbnail {
    const photo = this.photo();
    if (!photo?.path)
      return unavailableThumbnail;
    if (FilenameExtension.isCr3(photo.filenameExtension)) {
      if (this.needsMadeThumbnail(photo)) {
        const made = this.jpegPngThumbnailService.stateOf(photo.path);
        switch (made.kind) {
          case 'cached':
            return thumbnailOfGeneratedFile(photo, made.filePath, made.longerSide);
          case 'decoded':
            return { kind: 'image', src: made.url, alt: null, warning: null };
          case 'pending':
            return generatingThumbnail;
        }
      }
      const preview = this.cr3PreviewService.stateOf(photo, this.prefersLargeCr3Preview());
      switch (preview.kind) {
        case 'image':
          return { kind: 'image', src: preview.url, alt: null, warning: null };
        case 'pending':
          return generatingThumbnail;
        default:
          return unavailableThumbnail;
      }
    }
    // A JPEG or PNG photo, the most of them, is told by its first test.
    if (FilenameExtension.isDisplayableInBrowser(photo.filenameExtension) || FilenameExtension.isTiff(photo.filenameExtension)) {
      // One that needs none made has an EXIF thumbnail that a place may show, as far as the page knows.
      if (!this.needsMadeThumbnail(photo))
        return thumbnailOfExif(photo);
      const hasExifThumbnail = hasUsableExifThumbnail(photo, this.undecodableThumbnailService);
      const jpegPngThumbnail = this.jpegPngThumbnailService.stateOf(photo.path);
      switch (jpegPngThumbnail.kind) {
        case 'cached':
          return thumbnailOfGeneratedFile(photo, jpegPngThumbnail.filePath, jpegPngThumbnail.longerSide);
        case 'decoded':
          return { kind: 'image', src: jpegPngThumbnail.url, alt: null, warning: null };
        case 'photoItself':
          if (hasExifThumbnail)
            return thumbnailOfExif(photo);
          // The page cannot show a TIFF file itself.
          if (FilenameExtension.isTiff(photo.filenameExtension))
            return this.hasDecodableExifThumbnail(photo) ? thumbnailOfExif(photo) : unavailableThumbnail;
          return this.undecodableThumbnailService.isPhotoUndecodable(photo) ? unavailableThumbnail : thumbnailOfPhotoItself(photo);
        default:
          return hasExifThumbnail ? thumbnailOfExif(photo, true) : generatingThumbnail;
      }
    }
    // A HEIF photo's EXIF thumbnail, as a camera writes one, is smaller than the thumbnail item that the photo holds,
    // 320 pixels or more in an iPhone's photo, which is decoded in a few milliseconds: it is shown until then only.
    if (FilenameExtension.isThumbnailGenerationAvailable(photo.filenameExtension)) {
      const heifThumbnail = this.heifThumbnailService.stateOf(photo.path);
      switch (heifThumbnail.kind) {
        case 'decoded':
          return { kind: 'image', src: heifThumbnail.url, alt: null, warning: null };
        case 'generated':
          return thumbnailOfGeneratedFile(photo, heifThumbnail.filePath, heifThumbnail.longerSide);
        case 'failed':
          return this.hasDecodableExifThumbnail(photo) ? thumbnailOfExif(photo) : unavailableThumbnail;
        default:
          if (heifThumbnail.provisionalUrl !== null)
            return { kind: 'image', provisional: true, src: heifThumbnail.provisionalUrl, alt: null, warning: null };
          return hasUsableExifThumbnail(photo, this.undecodableThumbnailService) ? thumbnailOfExif(photo, true) : generatingThumbnail;
      }
    }
    if (this.hasDecodableExifThumbnail(photo))
      return thumbnailOfExif(photo);
    return unavailableThumbnail;
  }

  /** Whether the photo has a thumbnail in its EXIF data that the page decodes, as far as it knows, on its side or not. */
  private hasDecodableExifThumbnail(photo: Photo): boolean {
    return !!photo.exif?.thumbnail && !this.undecodableThumbnailService.isUndecodable(photo.exif.thumbnail);
  }

  /** Whether the app makes the photo's thumbnail at the quality and the size that the settings choose. */
  private needsMadeThumbnail(photo: Photo): boolean {
    return needsMadeThumbnail(photo, this.thumbnailSizeService.quality(), this.thumbnailSizeService.longerSide(),
      this.undecodableThumbnailService);
  }

  private prefersLargeCr3Preview(): boolean {
    return this.thumbnailSizeService.quality() === 'high';
  }

  /**
   * Whether a CR3 photo shows the JPEG that the camera wrote in it as it is (Cr3PreviewService): at Fast, and at High
   * quality where the app cannot make its thumbnail (JpegPngThumbnailService), as when the thumbnail's path in the
   * cache would be too long for Windows.
   */
  private showsCr3Preview(photo: Photo): boolean {
    return !this.needsMadeThumbnail(photo) || this.jpegPngThumbnailService.stateOf(photo.path).kind === 'photoItself';
  }

  /** The thumbnail as it is turned: by a quarter more for each click, so that it always turns clockwise. */
  protected thumbnailTransform(): string | null {
    const degrees = this.thumbnailRotationService.degreesOf(this.place(), this.photo().path);
    return degrees === 0 ? null : `rotate(${degrees}deg)`;
  }

  protected dateTimeTaken(): string {
    return this.photo().exif?.dateTimeOriginal?.toDateTimeString({ dayOfWeek: true }) || '';
  }

  protected dateTaken(): string {
    return this.photo().exif?.dateTimeOriginal?.toDateString({ dayOfWeek: true }) || '';
  }

  protected timeTaken(): string {
    return this.photo().exif?.dateTimeOriginal?.toTimeString() || '';
  }

  /**
   * The movie of the photo's Live Photos, or null when it has none, looked up once for a photo. The movies are those of
   * the folder whose tree is shown, while another folder is being read too, as a row of the tree looks up its photo's
   * only once it comes near the view (OpenedDirectory.setLivePhotos()).
   */
  protected livePhotosFilePath(): string | null {
    const photo = this.photo();
    if (this.livePhotos?.photo !== photo) {
      const { livePhotosAvailable, livePhotosFilePath } = OpenedDirectory.getLivePhotosFilePathIfAvailable(photo.path);
      this.livePhotos = { photo, filePath: livePhotosAvailable ? livePhotosFilePath : null };
    }
    return this.livePhotos.filePath;
  }

  /**
   * A thumbnail of the EXIF data that the page could not decode: from then on, the viewers show what they show for a
   * photo without one, at either quality (UndecodableThumbnailService): for a JPEG, PNG or TIFF photo, the thumbnail
   * that the app makes of it, which the viewer asks for as it does for one without an EXIF thumbnail
   * (JpegPngThumbnailService); for a HEIF photo, the one that HeifThumbnailService makes; for another photo, the image
   * that says that there is none. A JPEG or PNG photo shown as itself, which the page could not decode either, as an
   * empty or damaged file, shows that image too, rather than the browser's sign of a broken image; one whose path is too
   * long for Windows keeps its text that says why. An image of another kind that does not load is left as it is.
   */
  protected onThumbnailError(url: string): void {
    const photo = this.photo();
    if (FilenameExtension.isCr3(photo.filenameExtension)) {
      this.cr3PreviewService.markUndecodable(photo, this.prefersLargeCr3Preview(), url);
      return;
    }
    if (url === photoFileUrl(photo.path)) {
      if (!isFilePathTooLongOnWindows(photo.path) && !this.undecodableThumbnailService.isPhotoUndecodable(photo)) {
        logger.warn(logged`${photo.path} could not be decoded. The image that says that it has no thumbnail is shown in its place.`);
        this.undecodableThumbnailService.addPhoto(photo);
      }
      return;
    }
    const exifThumbnail = photo.exif?.thumbnail;
    if (!exifThumbnail || url !== exifThumbnail.url || this.undecodableThumbnailService.isUndecodable(exifThumbnail))
      return;
    logger.warn(logged`The thumbnail in the EXIF data of ${photo.path} could not be decoded. The photo is shown as one without it.`);
    this.undecodableThumbnailService.add(exifThumbnail);
  }

  /**
   * A click on the thumbnail of a row of the tree or of a popup, which opens the file, as the Open File button does; that
   * on a tile's goes to the tile, which the click chooses.
   * TL;DR: The listener is on the box of the thumbnail rather than on its image, so that a screen reader is told nothing
   * of the image of a photo: Chromium keeps an image that has a listener of its own in its accessibility tree, without a
   * name, even with alt="".
   * Details: Seen in Chromium 156 (Electron 45), through CDP's Accessibility.getFullAXTree: an img with alt="" is left
   * out of the tree, but kept as an image with an empty name when the img has a listener for clicks, and left out when
   * only an element around it has one. A click on the room in the box around the image, or on the text under an image
   * that stands in for a thumbnail, which is the box's ::after, is the box's own, and opens nothing, as before the
   * listener moved (docs/tasks/20261201_thumbnails-for-screen-readers/STATUS.md).
   */
  protected onThumbnailClick(event: MouseEvent): void {
    if (event.target === event.currentTarget)
      return;

    const photo = this.photo();
    logger.info(`Clicked the thumbnail of ${photo.path}`);
    Analytics.trackEvent('Photo Info Viewer', '[PIV] Clicked Thumbnail');
    PhotoViewerLauncher.launch(photo);
  }

  protected onRotateButtonClick(event: MouseEvent): void {
    this.keepToButton(event);
    const photo = this.photo();
    logger.info(`Clicked the rotate button for ${photo.path}`);
    Analytics.trackEvent('Photo Info Viewer', '[PIV] Clicked Rotate Button');
    this.thumbnailRotationService.rotate(this.place(), photo.path);
  }

  protected onOpenFileButtonClick(event: MouseEvent): void {
    this.keepToButton(event);
    const photo = this.photo();
    logger.info(`Clicked the launch photo viewer button for ${photo.path}`);
    Analytics.trackEvent('Photo Info Viewer', '[PIV] Clicked Launch Photo Viewer Button');
    PhotoViewerLauncher.launch(photo);
  }

  protected onLivePhotosButtonClick(event: MouseEvent, livePhotosFilePath: string): void {
    this.keepToButton(event);
    logger.info(`Clicked the play live photos button for ${this.photo().path}`);
    Analytics.trackEvent('Photo Info Viewer', '[PIV] Clicked Play Live Photos Button');
    openWithAssociatedApp(livePhotosFilePath);
  }

  /** The button opens its menu, or closes it when it is open, itself (matMenuTriggerFor in the template). */
  protected onMoreOptionsButtonClick(event: MouseEvent): void {
    this.keepToButton(event);
  }

  /**
   * Keeps a click on a button from the elements around the button: a click on a tile chooses the tile, and one on a
   * row of the tree goes to the row's node.
   */
  private keepToButton(event: MouseEvent): void {
    event.stopPropagation();
  }
}
