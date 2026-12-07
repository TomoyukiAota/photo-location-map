import { computed, signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { MATERIAL_ANIMATIONS } from '@angular/material/core';
import { Analytics } from '../../../src-shared/analytics/analytics';
import type { ThumbnailState } from '../../../src-shared/bridge/plm-bridge';
import { Logger } from '../../../src-shared/log/logger';
import { ThumbnailQuality } from '../../../src-shared/user-settings/thumbnail-quality';
import { IconDataUrl } from '../../assets/icon-data-url';
import { DirectoryTreeViewSelectionService } from '../directory-tree-view/directory-tree-view-selection.service';
import { MapFullScreenService } from '../map/leaflet-map/full-screen/map-full-screen.service';
import { DateTimeOriginal } from '../shared/model/date-time-original';
import { Dimensions } from '../shared/model/dimensions.model';
import { Exif } from '../shared/model/exif.model';
import { LatLng } from '../shared/model/lat-lng.model';
import { Photo } from '../shared/model/photo.model';
import { NearViewDirective } from '../shared/near-view/near-view.directive';
import { NearViewService } from '../shared/near-view/near-view.service.js';
import { Thumbnail } from '../shared/model/thumbnail.model';
import { OpenedDirectory } from '../shared/opened-directory';
import { PhotoRevealService } from '../shared/service/photo-reveal.service';
import { ThumbnailSizeService } from '../shared/thumbnail-size/thumbnail-size.service';
import {
  ariaKeyShortcutsOf,
  selectNextShortcut,
  selectPreviousShortcut,
  shortcutText,
  showNextShortcut,
  showPreviousShortcut,
} from '../../../src-shared/shortcut/shortcut';
import { SelectPreviousNextService } from '../shared/service/select-previous-next.service';
import { ShowPreviousNextService } from '../shared/service/show-previous-next.service';
import { HeifImageSource } from '../heif-thumbnail/heif-image-source';
import { HeifThumbnailService } from '../heif-thumbnail/heif-thumbnail.service';
import { JpegPngImageSource } from '../jpeg-png-thumbnail/jpeg-png-image-source';
import { JpegPngThumbnailService } from '../jpeg-png-thumbnail/jpeg-png-thumbnail.service';
import { thumbnailCheckIntervalMs } from './generated-thumbnail.service';
import { MoreOptionsMenuComponent } from './more-options-menu/more-options-menu.component';
import { PhotoInfoViewerComponent } from './photo-info-viewer.component';
import { PhotoInfoViewerPlace } from './photo-info-viewer-place';
import { ThumbnailRotationService } from './thumbnail-rotation.service';

/** A photo at a path, with the EXIF data given. */
function photoAt(path: string, exif?: Exif): Photo {
  const name = path.slice(path.lastIndexOf('/') + 1);
  return Object.assign(new Photo(), { name, path, filenameExtension: name.slice(name.lastIndexOf('.')).toLowerCase(), exif });
}

/** A JPEG photo as a camera writes it: with a thumbnail, a shooting time and a location. */
function cameraPhoto(path = '/photos/IMG_0001.JPG'): Photo {
  return photoAt(path, {
    thumbnail: new Thumbnail('blob:thumbnail-of-IMG_0001', new Dimensions(160, 120)),
    dateTimeOriginal: new DateTimeOriginal(new Date(2019, 2, 16, 17, 29, 58)),
    gpsInfo: { latLng: new LatLng(34.68, 135.19) },
  });
}

/** The address of a thumbnail that the app made, in its cache, at the size of 400 pixels. */
function madeAddress(filePath: string): string {
  return `plm-file://local/${encodeURIComponent(filePath)}?size=400`;
}

describe('PhotoInfoViewerComponent', () => {
  let fixture: ComponentFixture<PhotoInfoViewerComponent>;
  let element: HTMLElement;
  let livePhotos: ReturnType<typeof vi.spyOn>;
  /** The thumbnails' quality and size, as ThumbnailSizeService has them: High quality, at 400 pixels, as by default. */
  let quality: ReturnType<typeof signal<ThumbnailQuality>>;
  let size: ReturnType<typeof signal<number>>;

  beforeEach(() => {
    // The opened folder is a stand-in here (test/angular/directory-double.ts), which knows of no Live Photos.
    livePhotos = vi.spyOn(OpenedDirectory, 'getLivePhotosFilePathIfAvailable').mockReturnValue({ livePhotosAvailable: false, livePhotosFilePath: '' });
    quality = signal<ThumbnailQuality>('high');
    size = signal(400);
    TestBed.configureTestingModule({
      providers: [{ provide: ThumbnailSizeService, useValue: { quality, longerSide: computed(() => quality() === 'high' ? size() : 400) } }],
    });
  });

  afterEach(() => livePhotos.mockRestore());

  async function show(photo: Photo, place: PhotoInfoViewerPlace): Promise<void> {
    fixture = TestBed.createComponent(PhotoInfoViewerComponent);
    fixture.componentRef.setInput('photo', photo);
    fixture.componentRef.setInput('place', place);
    element = fixture.nativeElement;
    await fixture.whenStable();
  }

  const thumbnail = () => element.querySelector<HTMLImageElement>('img.photo-info-viewer-thumbnail');
  /** The buttons under or beside the thumbnail, by their tooltips. */
  const buttons = () => Array.from(element.querySelectorAll<HTMLButtonElement>('.photo-info-viewer-lower-div > button'));
  const button = (title: string) => buttons().find(candidate => candidate.querySelector('img').title === title);
  async function click(target: HTMLElement): Promise<void> {
    target.click();
    await fixture.whenStable();
  }

  it('shows a photo\'s thumbnail, name, shooting time and buttons in a popup of the map', async () => {
    await show(cameraPhoto(), 'leaflet-map-popup');

    expect(element.getAttribute('data-place')).toBe('leaflet-map-popup');
    // The camera's EXIF thumbnail, smaller than the thumbnail of 400 pixels that the app makes of it at High quality:
    // shown filling its box until that one is made.
    expect(thumbnail().getAttribute('src')).toBe('blob:thumbnail-of-IMG_0001');
    expect(thumbnail().getAttribute('loading')).toBe('lazy');
    // Nothing for a screen reader, as the photo's name is under it.
    expect(thumbnail().getAttribute('alt')).toBe('');
    expect(thumbnail().className).toBe('photo-info-viewer-thumbnail photo-info-viewer-provisional-thumbnail');
    expect(element.querySelector('.photo-info-viewer-name').textContent).toBe('IMG_0001.JPG');
    expect(element.querySelector('.photo-info-viewer-name').getAttribute('dir')).toBe('auto');
    expect(element.querySelector('.photo-info-viewer-date-time-taken').textContent).toBe('2019-03-16 Sat 17:29:58');
    expect(buttons().map(each => each.querySelector('img').title)).toEqual(['Rotate Thumbnail', 'Open File', 'More Options']);
    expect(buttons().map(each => each.querySelector('img').alt)).toEqual(['Rotate Thumbnail', 'Open File', 'More Options']);
    // The small button that turns a tile's thumbnail is for tiles only.
    expect(element.querySelector('.photo-info-viewer-rotate-button-in-thumbnail-container')).toBeNull();
  });

  it('shows the thumbnail, the shooting time and the buttons, without the name, in a row of the folder tree', async () => {
    await show(cameraPhoto(), 'dir-tree-view');

    expect(element.querySelector('.photo-info-viewer-name')).toBeNull();
    // Nothing for a screen reader, as the photo's name is beside it, in the row's checkbox.
    expect(thumbnail().getAttribute('alt')).toBe('');
    expect(element.querySelector('.photo-info-viewer-date-time-taken').textContent).toBe('2019-03-16 Sat 17:29:58');
    expect(element.querySelector('.photo-info-viewer-date-time-taken-unknown')).toBeNull();
    expect(buttons()).toHaveLength(3);
  });

  it('shows a tile of a cluster\'s popup with its date and time on two lines, a small button to turn it, and nothing else', async () => {
    await show(cameraPhoto(), 'leaflet-map-tile');

    expect(element.querySelector('.photo-info-viewer-name')).toBeNull();
    expect(element.querySelector('.photo-info-viewer-lower-div')).toBeNull();
    // Hidden from screen readers, which hear the tile's name from the cluster's list box (PhotoClusterViewerComponent),
    // with the small button out of the order of Tab, and the image of the photo with alt="", as in a row and a popup.
    expect(element.querySelector(':scope > div').getAttribute('aria-hidden')).toBe('true');
    expect(element.querySelector('.photo-info-viewer-rotate-button-in-thumbnail-container').getAttribute('tabindex')).toBe('-1');
    expect(thumbnail().getAttribute('alt')).toBe('');
    const lines = Array.from(element.querySelectorAll('.photo-info-viewer-date-time-taken > div'), line => line.textContent);
    expect(lines).toEqual(['2019-03-16 Sat', '17:29:58']);
    expect(element.querySelector<HTMLImageElement>('.photo-info-viewer-rotate-button-in-thumbnail-container > img').title).toBe('Rotate Thumbnail');
  });

  it('marks the shooting time of a photo that has none, which a row of the tree gives no room', async () => {
    await show(photoAt('/photos/drawing.png'), 'dir-tree-view');

    expect(element.querySelector('.photo-info-viewer-date-time-taken').textContent).toBe('');
    expect(element.querySelector('.photo-info-viewer-date-time-taken-unknown')).not.toBeNull();
  });

  describe('in a row of the folder tree that is not yet near what is shown', () => {
    /** Whether the row is near, as the row's NearViewDirective tells. */
    const near = signal(false);

    beforeEach(() => {
      near.set(false);
      TestBed.configureTestingModule({
        providers: [{ provide: NearViewDirective, useValue: { isNear: near.asReadonly(), distanceFromMiddleWhenNear: 120 } }],
      });
    });

    it('shows the shooting time with the room of the thumbnail and the buttons, and them once the row comes near', async () => {
      await show(cameraPhoto(), 'dir-tree-view');

      expect(element.querySelector('.photo-info-viewer-date-time-taken').textContent).toBe('2019-03-16 Sat 17:29:58');
      expect(element.querySelector('.photo-info-viewer-thumbnail-container')).not.toBeNull();
      expect(thumbnail()).toBeNull();
      expect(buttons()).toEqual([]);
      expect(element.querySelectorAll('.photo-info-viewer-lower-div > .photo-info-viewer-button-room')).toHaveLength(1);

      near.set(true);
      await fixture.whenStable();

      expect(thumbnail().getAttribute('src')).toBe('blob:thumbnail-of-IMG_0001');
      expect(buttons()).toHaveLength(3);
      expect(element.querySelector('.photo-info-viewer-button-room')).toBeNull();
      expect(element.querySelector('.photo-info-viewer-date-time-taken').textContent).toBe('2019-03-16 Sat 17:29:58');
    });

    it('asks for the thumbnail that the app makes of a JPEG or PNG photo only once the row comes near, with how near', async () => {
      const watch = vi.spyOn(TestBed.inject(JpegPngThumbnailService), 'watch');
      await show(photoAt('/photos/drawing.png'), 'dir-tree-view');
      expect(watch).not.toHaveBeenCalled();

      near.set(true);
      await fixture.whenStable();
      expect(watch).toHaveBeenCalledWith('/photos/drawing.png', 120);
    });

    it('marks the shooting time of a photo that has none, as the row does once it is near', async () => {
      await show(photoAt('/photos/drawing.png'), 'dir-tree-view');

      expect(element.querySelector('.photo-info-viewer-date-time-taken').textContent).toBe('');
      expect(element.querySelector('.photo-info-viewer-date-time-taken-unknown')).not.toBeNull();
    });
  });

  it('says that the information is unavailable for a photo without a path', async () => {
    await show(photoAt(''), 'leaflet-map-popup');

    expect(element.textContent.trim()).toBe('Photo information is unavailable.');
    expect(thumbnail()).toBeNull();
  });

  describe('thumbnail', () => {
    describe('of a JPEG or PNG photo without one in its EXIF data, which the app makes', () => {
      const drawing = '/photos/# 1/drawing #2.png';
      let canMake: boolean;
      let decoded: (jpeg: Blob) => void;

      beforeEach(() => {
        canMake = true;
        TestBed.overrideProvider(JpegPngImageSource, {
          useValue: {
            canMake: () => canMake,
            states: async (photoPaths: string[]) => photoPaths.map((): ThumbnailState =>
              ({ attemptFinished: false, cacheAvailable: false, thumbnailFilePath: '/cache/photos/# 1/drawing #2.png.plm.jpg' })),
            readPhoto: async () => ({ bytes: new Uint8Array([1]), lastModified: '2026-11-23T01:02:03.000Z' }),
            readTiffJpeg: async () => ({ bytes: new Uint8Array([1]), lastModified: '2026-11-23T01:02:03.000Z' }),
            makeThumbnail: () => new Promise<Blob>(resolve => { decoded = resolve; }),
            save: async () => '/cache/photos/# 1/drawing #2.png.plm.jpg',
          },
        });
      });

      it('is a picture with an hourglass while the thumbnail is being made, then the thumbnail of the cache', async () => {
        await TestBed.inject(JpegPngThumbnailService).prepare([photoAt(drawing)]);
        await show(photoAt(drawing), 'leaflet-map-popup');
        expect(thumbnail().getAttribute('src')).toBe(IconDataUrl.generatingThumbnail);
        expect(thumbnail().classList.contains('photo-info-viewer-generating-thumbnail')).toBe(true);

        await vi.waitFor(() => expect(decoded).toBeDefined());
        decoded(new Blob(['jpeg']));
        await vi.waitFor(() => {
          fixture.detectChanges();
          // The whole path in one segment of the address, escaped, so that a # does not start a fragment.
          expect(thumbnail().getAttribute('src')).toBe(madeAddress('/cache/photos/# 1/drawing #2.png.plm.jpg'));
        });
      });

      it('is the photo itself, where the page cannot make the thumbnail', async () => {
        canMake = false;
        await TestBed.inject(JpegPngThumbnailService).prepare([photoAt(drawing)]);
        await show(photoAt(drawing), 'leaflet-map-popup');

        expect(thumbnail().getAttribute('src')).toBe(`plm-file://local/${encodeURIComponent(drawing)}`);
        expect(thumbnail().className).toBe('photo-info-viewer-thumbnail');
      });

      it('is the image that says that there is none, for a photo itself that the page cannot decode, rather than a broken image', async () => {
        canMake = false;
        const warn = vi.spyOn(Logger, 'warn').mockImplementation(() => undefined);
        const photo = photoAt(drawing);
        await TestBed.inject(JpegPngThumbnailService).prepare([photo]);
        await show(photo, 'dir-tree-view');
        expect(thumbnail().getAttribute('src')).toBe(`plm-file://local/${encodeURIComponent(drawing)}`);

        // The error of an empty file, or of one that is not the image that its name says.
        thumbnail().dispatchEvent(new Event('error'));
        await fixture.whenStable();
        expect(thumbnail().getAttribute('src')).toBe(IconDataUrl.noThumbnail);
        expect(thumbnail().getAttribute('alt')).toBe('No thumbnail available');
        const said = `[Photo Info Viewer] ${drawing} could not be decoded. The image that says that it has no thumbnail is shown in its place.`;
        expect(warn.mock.calls.filter(([line]) => String(line) === said)).toHaveLength(1);
        // Another viewer of the photo, as its popup, shows it at once; the folder opened again, which makes new photos,
        // tries the file again.
        await show(photo, 'leaflet-map-popup');
        expect(thumbnail().getAttribute('src')).toBe(IconDataUrl.noThumbnail);
        await show(photoAt(drawing), 'leaflet-map-popup');
        expect(thumbnail().getAttribute('src')).toBe(`plm-file://local/${encodeURIComponent(drawing)}`);
        warn.mockRestore();
      });

      it('is made of a TIFF photo too, which shows the image that flickers until then', async () => {
        const scan = photoAt('/photos/scan.tif');
        await TestBed.inject(JpegPngThumbnailService).prepare([scan]);
        await show(scan, 'leaflet-map-popup');
        expect(thumbnail().getAttribute('src')).toBe(IconDataUrl.generatingThumbnail);

        await vi.waitFor(() => expect(decoded).toBeDefined());
        decoded(new Blob(['jpeg']));
        await vi.waitFor(() => {
          fixture.detectChanges();
          expect(thumbnail().getAttribute('src')).toBe(madeAddress('/cache/photos/# 1/drawing #2.png.plm.jpg'));
        });
      });

      it('is an image that says so, for a TIFF photo, which the page cannot show itself, where its thumbnail cannot be made', async () => {
        canMake = false;
        const scan = photoAt('/photos/scan.tif');
        await TestBed.inject(JpegPngThumbnailService).prepare([scan]);
        await show(scan, 'leaflet-map-popup');

        expect(thumbnail().getAttribute('src')).toBe(IconDataUrl.noThumbnail);
        // What screen readers say of it; the styles show the same text under it, from the application's root.
        expect(thumbnail().getAttribute('alt')).toBe('No thumbnail available');
        expect(thumbnail().classList.contains('photo-info-viewer-thumbnail-placeholder')).toBe(true);
        expect(thumbnail().classList.contains('photo-info-viewer-generating-thumbnail')).toBe(false);
      });
    });

    // Nothing decodes the EXIF thumbnails while a folder opens: the img element finds one that does not decode.
    describe('in the EXIF data, which the page cannot decode', () => {
      let decoded: (jpeg: Blob) => void;

      beforeEach(() => {
        decoded = undefined;
        TestBed.overrideProvider(JpegPngImageSource, {
          useValue: {
            canMake: () => true,
            states: async (photoPaths: string[]) => photoPaths.map((photoPath): ThumbnailState =>
              ({ attemptFinished: false, cacheAvailable: false, thumbnailFilePath: `/cache${photoPath}.plm.jpg` })),
            readPhoto: async () => ({ bytes: new Uint8Array([1]), lastModified: '2026-11-23T01:02:03.000Z' }),
            readTiffJpeg: async () => ({ bytes: new Uint8Array([1]), lastModified: '2026-11-23T01:02:03.000Z' }),
            makeThumbnail: () => new Promise<Blob>(resolve => { decoded = resolve; }),
            save: async (photoPath: string) => `/cache${photoPath}.plm.jpg`,
          },
        });
      });

      /** The img element's error, as when the page could not decode the image that it was to show. */
      async function failToDecode(): Promise<void> {
        thumbnail().dispatchEvent(new Event('error'));
        await fixture.whenStable();
      }

      /** Lets the app make the thumbnail that it was asked for, and expects the viewer to show it from the cache. */
      async function expectMade(cacheFilePath: string): Promise<void> {
        await vi.waitFor(() => expect(decoded).toBeDefined());
        decoded(new Blob(['jpeg']));
        await vi.waitFor(() => {
          fixture.detectChanges();
          expect(thumbnail().getAttribute('src')).toBe(madeAddress(cacheFilePath));
        });
      }

      it('gives way to the thumbnail that the app makes of the photo at Fast too, in every place that shows the photo, never to the photo itself', async () => {
        quality.set('fast');
        const warn = vi.spyOn(Logger, 'warn').mockImplementation(() => undefined);
        const photo = cameraPhoto();
        await TestBed.inject(JpegPngThumbnailService).prepare([photo]);
        await show(photo, 'dir-tree-view');
        expect(thumbnail().getAttribute('src')).toBe('blob:thumbnail-of-IMG_0001');

        // The photo itself would be its whole file, which the page would keep for the rest of the session, as it did
        // for every photo without an EXIF thumbnail (JpegPngThumbnailService).
        const image = thumbnail();
        image.dispatchEvent(new Event('error'));
        image.dispatchEvent(new Event('error'));
        await fixture.whenStable();
        expect(thumbnail().getAttribute('src')).toBe(IconDataUrl.generatingThumbnail);
        expect(warn).toHaveBeenCalledOnce();
        expect(String(warn.mock.calls[0][0])).toBe('[Photo Info Viewer] The thumbnail in the EXIF data of '
          + '/photos/IMG_0001.JPG could not be decoded. The photo is shown as one without it.');
        await expectMade('/cache/photos/IMG_0001.JPG.plm.jpg');
        // In place of the image that says that it is being made, which it fades in.
        expect(thumbnail().className).toBe('photo-info-viewer-thumbnail photo-info-viewer-fade-in-after-thumbnail-generation');
        // Another viewer of the photo, as its popup or its row made again, shows it at once, without fading it in.
        await show(photo, 'leaflet-map-popup');
        expect(thumbnail().getAttribute('src')).toBe(madeAddress('/cache/photos/IMG_0001.JPG.plm.jpg'));
        expect(thumbnail().className).toBe('photo-info-viewer-thumbnail');
        warn.mockRestore();
      });

      it('gives way to the thumbnail that the app makes at High quality of one as large as the size, which needed none made', async () => {
        const warn = vi.spyOn(Logger, 'warn').mockImplementation(() => undefined);
        const photo = photoAt('/photos/IMG_0002.JPG', { thumbnail: new Thumbnail('blob:thumbnail-of-IMG_0002', new Dimensions(512, 384)) });
        await TestBed.inject(JpegPngThumbnailService).prepare([photo]);
        await show(photo, 'leaflet-map-popup');
        expect(thumbnail().getAttribute('src')).toBe('blob:thumbnail-of-IMG_0002');
        expect(thumbnail().className).toBe('photo-info-viewer-thumbnail');

        await failToDecode();
        expect(thumbnail().getAttribute('src')).toBe(IconDataUrl.generatingThumbnail);
        await expectMade('/cache/photos/IMG_0002.JPG.plm.jpg');
        warn.mockRestore();
      });

      it('gives way to the thumbnail that the app makes of the photo at High quality', async () => {
        const warn = vi.spyOn(Logger, 'warn').mockImplementation(() => undefined);
        await show(cameraPhoto(), 'leaflet-map-popup');
        expect(thumbnail().getAttribute('src')).toBe('blob:thumbnail-of-IMG_0001');

        await failToDecode();
        expect(thumbnail().getAttribute('src')).toBe(IconDataUrl.generatingThumbnail);
        expect(warn).toHaveBeenCalledOnce();
        warn.mockRestore();
      });

      it('gives way to the thumbnail that the app makes of a TIFF photo, which the page cannot show itself, as of a JPEG photo', async () => {
        quality.set('fast');
        const warn = vi.spyOn(Logger, 'warn').mockImplementation(() => undefined);
        const scan = photoAt('/photos/scan.tif', { thumbnail: new Thumbnail('blob:thumbnail-of-scan', new Dimensions(160, 120)) });
        await TestBed.inject(JpegPngThumbnailService).prepare([scan]);
        await show(scan, 'leaflet-map-tile');
        expect(thumbnail().getAttribute('src')).toBe('blob:thumbnail-of-scan');

        await failToDecode();
        expect(thumbnail().getAttribute('src')).toBe(IconDataUrl.generatingThumbnail);
        await expectMade('/cache/photos/scan.tif.plm.jpg');
        warn.mockRestore();
      });

      it('is told apart from an image of another kind that does not load, which stays as it is', async () => {
        const warn = vi.spyOn(Logger, 'warn').mockImplementation(() => undefined);
        await show(photoAt('/photos/drawing.png'), 'dir-tree-view');
        const shown = thumbnail().getAttribute('src');

        await failToDecode();
        expect(thumbnail().getAttribute('src')).toBe(shown);
        expect(warn).not.toHaveBeenCalled();
        warn.mockRestore();
      });
    });

    describe('of a JPEG photo with a camera\'s EXIF thumbnail, smaller than the size', () => {
      let decoded: (jpeg: Blob) => void;

      beforeEach(() => {
        TestBed.overrideProvider(JpegPngImageSource, {
          useValue: {
            canMake: () => true,
            states: async (photoPaths: string[]) => photoPaths.map((photoPath): ThumbnailState =>
              ({ attemptFinished: false, cacheAvailable: false, thumbnailFilePath: `/cache${photoPath}.plm.jpg` })),
            readPhoto: async () => ({ bytes: new Uint8Array([1]), lastModified: '2026-11-23T01:02:03.000Z' }),
            readTiffJpeg: async () => ({ bytes: new Uint8Array([1]), lastModified: '2026-11-23T01:02:03.000Z' }),
            makeThumbnail: () => new Promise<Blob>(resolve => { decoded = resolve; }),
            save: async (photoPath: string) => `/cache${photoPath}.plm.jpg`,
          },
        });
      });

      it('is the EXIF thumbnail, filling the box, until the app has made one from the photo at High quality, then that one', async () => {
        const photo = cameraPhoto();
        await TestBed.inject(JpegPngThumbnailService).prepare([photo]);
        await show(photo, 'leaflet-map-popup');
        expect(thumbnail().getAttribute('src')).toBe('blob:thumbnail-of-IMG_0001');
        expect(thumbnail().classList.contains('photo-info-viewer-provisional-thumbnail')).toBe(true);

        await vi.waitFor(() => expect(decoded).toBeDefined());
        decoded(new Blob(['jpeg']));
        await vi.waitFor(() => {
          fixture.detectChanges();
          expect(thumbnail().getAttribute('src')).toBe(madeAddress('/cache/photos/IMG_0001.JPG.plm.jpg'));
        });
        expect(thumbnail().className).toBe('photo-info-viewer-thumbnail');
      });

      it('is the EXIF thumbnail as it is at Fast, which makes none', async () => {
        quality.set('fast');
        const photo = cameraPhoto();
        const watch = vi.spyOn(TestBed.inject(JpegPngThumbnailService), 'watch');
        await TestBed.inject(JpegPngThumbnailService).prepare([photo]);
        await show(photo, 'leaflet-map-popup');

        expect(thumbnail().getAttribute('src')).toBe('blob:thumbnail-of-IMG_0001');
        expect(thumbnail().className).toBe('photo-info-viewer-thumbnail');
        expect(watch).not.toHaveBeenCalled();
      });
    });

    // An app turned the photo's pixels, and left its thumbnail as it was (isExifThumbnailOnItsSide).
    describe('in the EXIF data, which lies on its side against the photo', () => {
      let canMake: boolean;
      let decoded: (jpeg: Blob) => void;

      beforeEach(() => {
        canMake = true;
        decoded = undefined;
        TestBed.overrideProvider(JpegPngImageSource, {
          useValue: {
            canMake: () => canMake,
            states: async (photoPaths: string[]) => photoPaths.map((photoPath): ThumbnailState =>
              ({ attemptFinished: false, cacheAvailable: false, thumbnailFilePath: `/cache${photoPath}.plm.jpg` })),
            readPhoto: async () => ({ bytes: new Uint8Array([1]), lastModified: '2026-11-23T01:02:03.000Z' }),
            readTiffJpeg: async () => ({ bytes: new Uint8Array([1]), lastModified: '2026-11-23T01:02:03.000Z' }),
            makeThumbnail: () => new Promise<Blob>(resolve => { decoded = resolve; }),
            save: async (photoPath: string) => `/cache${photoPath}.plm.jpg`,
          },
        });
      });

      /**
       * A photo whose pixels stand portrait, with the landscape thumbnail of before, as Windows Photo Viewer left
       * test/test-resources/actual-photos/Unga/IMG_2581.JPG.
       */
      function turnedPhoto(path = '/photos/IMG_2581.JPG'): Photo {
        return photoAt(path, {
          thumbnail: new Thumbnail('blob:thumbnail-of-IMG_2581', new Dimensions(160, 120)),
          imageDimensions: new Dimensions(2448, 3264),
          dateTimeOriginal: new DateTimeOriginal(new Date(2015, 0, 17, 12, 0, 0)),
        });
      }

      for (const [name, chosen] of [['High quality', 'high'], ['Fast', 'fast']] as const) {
        it(`is shown nowhere at ${name}: the image that says that the thumbnail is being made, then the one that the app makes`, async () => {
          quality.set(chosen);
          const photo = turnedPhoto();
          await TestBed.inject(JpegPngThumbnailService).prepare([photo]);
          await show(photo, 'dir-tree-view');
          expect(thumbnail().getAttribute('src')).toBe(IconDataUrl.generatingThumbnail);
          expect(thumbnail().classList.contains('photo-info-viewer-provisional-thumbnail')).toBe(false);

          await vi.waitFor(() => expect(decoded).toBeDefined());
          decoded(new Blob(['jpeg']));
          await vi.waitFor(() => {
            fixture.detectChanges();
            expect(thumbnail().getAttribute('src')).toBe(madeAddress('/cache/photos/IMG_2581.JPG.plm.jpg'));
          });
          // Another place that shows the photo, as its marker's popup, shows the one made at once.
          await show(photo, 'leaflet-map-popup');
          expect(thumbnail().getAttribute('src')).toBe(madeAddress('/cache/photos/IMG_2581.JPG.plm.jpg'));
        });
      }

      it('gives way to the photo itself, which stands as it is shown, where the page cannot make the thumbnail', async () => {
        canMake = false;
        const photo = turnedPhoto();
        await TestBed.inject(JpegPngThumbnailService).prepare([photo]);
        await show(photo, 'leaflet-map-popup');

        expect(thumbnail().getAttribute('src')).toBe(`plm-file://local/${encodeURIComponent('/photos/IMG_2581.JPG')}`);
      });

      it('is shown as it is for a TIFF photo, which the page cannot show itself, where its thumbnail cannot be made, rather than the image that says that there is none', async () => {
        canMake = false;
        const scan = photoAt('/photos/scan.tif', {
          thumbnail: new Thumbnail('blob:thumbnail-of-scan', new Dimensions(160, 120)), imageDimensions: new Dimensions(2448, 3264),
        });
        await TestBed.inject(JpegPngThumbnailService).prepare([scan]);
        await show(scan, 'leaflet-map-popup');

        expect(thumbnail().getAttribute('src')).toBe('blob:thumbnail-of-scan');
      });
    });

    describe('of a HEIF photo, which the main process makes where the page cannot', () => {
      let finished: boolean;

      beforeEach(() => {
        vi.useFakeTimers();
        finished = false;
        vi.spyOn(window.plm.thumbnails, 'state').mockImplementation(async photoPaths => photoPaths.map((photoPath): ThumbnailState =>
          ({ attemptFinished: finished, cacheAvailable: finished, thumbnailFilePath: `/cache${photoPath}.plm.jpg` })));
      });

      afterEach(() => vi.useRealTimers());

      /** Lets the timers of this long run, then renders what they changed. */
      async function pass(milliseconds: number): Promise<void> {
        await vi.advanceTimersByTimeAsync(milliseconds);
        fixture.detectChanges();
      }

      async function showHeifPhoto(exif?: Exif): Promise<void> {
        fixture = TestBed.createComponent(PhotoInfoViewerComponent);
        fixture.componentRef.setInput('photo', photoAt('/photos/IMG_0002.HEIC', exif));
        fixture.componentRef.setInput('place', 'dir-tree-view');
        element = fixture.nativeElement;
        fixture.detectChanges();
      }

      it('is a picture with an hourglass while the thumbnail is being made, then the thumbnail, which fades in once', async () => {
        await showHeifPhoto();
        await pass(0);
        expect(thumbnail().getAttribute('src')).toBe(IconDataUrl.generatingThumbnail);
        expect(thumbnail().classList.contains('photo-info-viewer-generating-thumbnail')).toBe(true);
        expect(thumbnail().classList.contains('photo-info-viewer-thumbnail-placeholder')).toBe(true);
        // What a screen reader says of the picture: the text that the box shows under it, from its style.
        expect(thumbnail().getAttribute('alt')).toBe('Generating thumbnail...');

        finished = true;
        await pass(thumbnailCheckIntervalMs);
        expect(thumbnail().getAttribute('src')).toBe(madeAddress('/cache/photos/IMG_0002.HEIC.plm.jpg'));
        expect(thumbnail().className).toBe('photo-info-viewer-thumbnail photo-info-viewer-fade-in-after-thumbnail-generation');
        expect(thumbnail().getAttribute('alt')).toBe('');

        // The class goes once the animation is over, so that the thumbnail does not fade in again in a popup that is
        // opened again.
        await pass(799);
        expect(thumbnail().classList.contains('photo-info-viewer-fade-in-after-thumbnail-generation')).toBe(true);
        await pass(1);
        expect(thumbnail().className).toBe('photo-info-viewer-thumbnail');
      });

      it('is the image that says that there is none, when the main process could not make the thumbnail of a photo without a small one', async () => {
        vi.mocked(window.plm.thumbnails.state).mockImplementation(async photoPaths => photoPaths.map((photoPath): ThumbnailState =>
          ({ attemptFinished: true, cacheAvailable: false, thumbnailFilePath: `/cache${photoPath}.plm.jpg` })));
        await showHeifPhoto();
        await pass(thumbnailCheckIntervalMs);

        // Not the address of the cache's file, which is not there, and showed the browser's sign of a broken image.
        expect(thumbnail().getAttribute('src')).toBe(IconDataUrl.noThumbnail);
        expect(thumbnail().getAttribute('alt')).toBe('No thumbnail available');
        expect(thumbnail().className).toBe('photo-info-viewer-thumbnail photo-info-viewer-thumbnail-placeholder');
      });

      it('is its EXIF thumbnail, filling the box, while the thumbnail of a photo without a small one is made, and as it is where none could be', async () => {
        const exif = { thumbnail: new Thumbnail('blob:thumbnail-of-IMG_0002', new Dimensions(160, 120)) } as Exif;
        vi.mocked(window.plm.thumbnails.state).mockImplementation(async photoPaths => photoPaths.map((photoPath): ThumbnailState =>
          ({ attemptFinished: finished, cacheAvailable: false, thumbnailFilePath: `/cache${photoPath}.plm.jpg` })));
        await showHeifPhoto(exif);
        await pass(0);
        expect(thumbnail().getAttribute('src')).toBe('blob:thumbnail-of-IMG_0002');
        expect(thumbnail().className).toBe('photo-info-viewer-thumbnail photo-info-viewer-provisional-thumbnail');

        finished = true;
        await pass(thumbnailCheckIntervalMs);
        expect(thumbnail().getAttribute('src')).toBe('blob:thumbnail-of-IMG_0002');
        expect(thumbnail().className).toBe('photo-info-viewer-thumbnail');
      });

      it('fades in too when it comes before the image that says that it is being made has started to show', async () => {
        // The main process answers 200 ms after it is asked, with the thumbnail made, before the image that says that it
        // is being made starts to show, after 1 s (photo-info-viewer.component.scss): the thumbnail fades in all the
        // same, as every thumbnail that comes in that image's place does.
        vi.mocked(window.plm.thumbnails.state).mockImplementation(photoPaths => new Promise(resolve => setTimeout(() =>
          resolve(photoPaths.map((photoPath): ThumbnailState =>
            ({ attemptFinished: true, cacheAvailable: true, thumbnailFilePath: `/cache${photoPath}.plm.jpg` }))), 200)));
        await showHeifPhoto();
        await pass(199);
        expect(thumbnail().getAttribute('src')).toBe(IconDataUrl.generatingThumbnail);
        expect(thumbnail().classList.contains('photo-info-viewer-generating-thumbnail')).toBe(true);

        await pass(1);
        expect(thumbnail().getAttribute('src')).toBe(madeAddress('/cache/photos/IMG_0002.HEIC.plm.jpg'));
        expect(thumbnail().className).toBe('photo-info-viewer-thumbnail photo-info-viewer-fade-in-after-thumbnail-generation');
        await pass(800);
        expect(thumbnail().className).toBe('photo-info-viewer-thumbnail');
      });

      it('is asked for at the size that it was made at, which a new setting does not change before it is made again', async () => {
        finished = true;
        TestBed.inject(HeifThumbnailService).watch('/photos/IMG_0002.HEIC');
        await vi.advanceTimersByTimeAsync(0);
        await showHeifPhoto();
        expect(thumbnail().getAttribute('src')).toBe(madeAddress('/cache/photos/IMG_0002.HEIC.plm.jpg'));

        // The settings choose a new size a moment before the services forget the thumbnails of the previous one: the
        // page would otherwise keep the previous size's image as the new size's.
        size.set(800);
        fixture.detectChanges();
        expect(thumbnail().getAttribute('src')).toBe(madeAddress('/cache/photos/IMG_0002.HEIC.plm.jpg'));
      });

      it('is the thumbnail at once, without fading in, when it is known already', async () => {
        finished = true;
        TestBed.inject(HeifThumbnailService).watch('/photos/IMG_0002.HEIC');
        await vi.advanceTimersByTimeAsync(0);

        await showHeifPhoto();

        expect(thumbnail().getAttribute('src')).toBe(madeAddress('/cache/photos/IMG_0002.HEIC.plm.jpg'));
        expect(thumbnail().className).toBe('photo-info-viewer-thumbnail');
      });
    });
  });

  describe('thumbnail of a CR3 photo', () => {
    const filePath = '/photos/Canon.CR3';
    /** Tells the camera's JPEG that it has come near the view, or gone from it, once it is watched. */
    let visibility: ((near: boolean) => void) | undefined;
    /** The JPEG that the main process reads for the thumbnail that the app makes; none in a photo taken with HDR PQ. */
    let cr3Jpeg: { bytes: Uint8Array, lastModified: string } | null;
    let decoded: ((jpeg: Blob) => void) | undefined;
    // An SOF0 JPEG header and scan markers, enough for orientation processing. A test dispatches the browser's error.
    const bytes = Uint8Array.from([0xff, 0xd8, 0xff, 0xc0, 0, 11, 8, 0, 120, 0, 160, 1, 1, 0x11, 0, 0xff, 0xda, 0xff, 0xd9]);
    let preview: ReturnType<typeof vi.spyOn>;
    let createUrl: ReturnType<typeof vi.spyOn>;
    let revokeUrl: ReturnType<typeof vi.spyOn>;

    beforeEach(() => {
      visibility = undefined;
      cr3Jpeg = { bytes: new Uint8Array([1]), lastModified: '2026-11-30T01:02:03.000Z' };
      decoded = undefined;
      TestBed.overrideProvider(NearViewService, { useValue: {
        watchVisibility: (_element: Element, callback: (near: boolean) => void) => {
          visibility = callback;
          return () => {};
        },
      } });
      TestBed.overrideProvider(JpegPngImageSource, {
        useValue: {
          canMake: () => true,
          states: async (photoPaths: string[]) => photoPaths.map((photoPath): ThumbnailState =>
            ({ attemptFinished: false, cacheAvailable: false, thumbnailFilePath: `/cache${photoPath}.plm.jpg` })),
          readCr3Jpeg: async () => cr3Jpeg,
          makeThumbnail: () => new Promise<Blob>(resolve => { decoded = resolve; }),
          save: async (photoPath: string) => `/cache${photoPath}.plm.jpg`,
        },
      });
      preview = vi.spyOn(window.plm.cr3, 'preview').mockResolvedValue({ bytes, orientation: 6 });
      createUrl = vi.spyOn(URL, 'createObjectURL').mockReturnValueOnce('blob:cr3/first').mockReturnValueOnce('blob:cr3/second');
      revokeUrl = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    });

    afterEach(() => {
      fixture?.destroy();
      revokeUrl.mockRestore();
      createUrl.mockRestore();
      preview.mockRestore();
    });

    it('is at High quality the one that the app makes of the JPEG that the camera wrote in it, from its cache', async () => {
      const photo = photoAt(filePath);
      await TestBed.inject(JpegPngThumbnailService).prepare([photo]);
      await show(photo, 'leaflet-map-popup');
      expect(thumbnail().getAttribute('src')).toBe(IconDataUrl.generatingThumbnail);

      await vi.waitFor(() => expect(decoded).toBeDefined());
      decoded(new Blob(['jpeg']));
      await vi.waitFor(() => {
        fixture.detectChanges();
        expect(thumbnail().getAttribute('src')).toBe(madeAddress('/cache/photos/Canon.CR3.plm.jpg'));
      });
      // The camera's JPEG is not shown as it is, so it is not read.
      expect(visibility).toBeUndefined();
      expect(preview).not.toHaveBeenCalled();
    });

    it('is at Fast the camera\'s small JPEG as it is, read only near the view, and released once it is not', async () => {
      quality.set('fast');
      const photo = photoAt(filePath);
      await TestBed.inject(JpegPngThumbnailService).prepare([photo]);
      await show(photo, 'leaflet-map-popup');
      expect(preview).not.toHaveBeenCalled();

      visibility(true);
      await vi.waitFor(() => expect(thumbnail().getAttribute('src')).toBe('blob:cr3/first'));
      expect(preview).toHaveBeenCalledExactlyOnceWith(filePath, false);
      expect(decoded).toBeUndefined();

      visibility(false);
      await fixture.whenStable();
      expect(revokeUrl).toHaveBeenCalledWith('blob:cr3/first');

      visibility(true);
      await vi.waitFor(() => expect(thumbnail().getAttribute('src')).toBe('blob:cr3/second'));
      thumbnail().dispatchEvent(new Event('error'));
      await fixture.whenStable();
      expect(thumbnail().getAttribute('src')).toBe(IconDataUrl.noThumbnail);
      expect(revokeUrl).toHaveBeenCalledWith('blob:cr3/second');
    });

    it('is at High quality the camera\'s large JPEG as it is where the app cannot make the thumbnail', async () => {
      cr3Jpeg = null;
      const photo = photoAt(filePath);
      await TestBed.inject(JpegPngThumbnailService).prepare([photo]);
      await show(photo, 'leaflet-map-popup');
      await vi.waitFor(() => expect(visibility).toBeDefined());

      visibility(true);
      await vi.waitFor(() => expect(thumbnail().getAttribute('src')).toBe('blob:cr3/first'));
      expect(preview).toHaveBeenCalledExactlyOnceWith(filePath, true);
      expect(decoded).toBeUndefined();
    });
  });

  describe('thumbnail of a HEIF photo that the page decodes', () => {
    let wholeImage: (blob: Blob | null) => void;

    beforeEach(() => {
      let urls = 0;
      vi.spyOn(URL, 'createObjectURL').mockImplementation(() => `blob:heif/${++urls}`);
      vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
      TestBed.overrideProvider(HeifImageSource, {
        useValue: {
          pageDecodesHevc: async () => true,
          embeddedThumbnail: async () => new Blob(['small']),
          wholeImage: () => new Promise<Blob | null>(resolve => { wholeImage = resolve; }),
        },
      });
    });

    afterEach(() => {
      vi.useRealTimers();
      vi.restoreAllMocks();
    });

    /** Shows the HEIF photo in a place, with the timers faked from then on. */
    function showWithFakeTimers(path: string, place: PhotoInfoViewerPlace, exif?: Exif): void {
      vi.useFakeTimers();
      fixture = TestBed.createComponent(PhotoInfoViewerComponent);
      fixture.componentRef.setInput('photo', photoAt(path, exif));
      fixture.componentRef.setInput('place', place);
      element = fixture.nativeElement;
      fixture.detectChanges();
    }

    /** Lets the timers run for that long, then renders what they changed. */
    async function pass(milliseconds: number): Promise<void> {
      await vi.advanceTimersByTimeAsync(milliseconds);
      fixture.detectChanges();
    }

    it('is the small thumbnail that the photo holds, faded in, before the image that says that it is being made shows', async () => {
      showWithFakeTimers('/photos/IMG_0004.HEIC', 'dir-tree-view');
      // The image that says so is in the page, which its style hides for 1 s (photo-info-viewer.component.scss).
      expect(thumbnail().getAttribute('src')).toBe(IconDataUrl.generatingThumbnail);

      // The small thumbnail comes within a few milliseconds, with no time passing here, and fades in in the image's
      // place.
      await pass(0);

      // Until the whole image is made, the small thumbnail fills the box, stretched where it is smaller.
      expect(thumbnail().getAttribute('src')).toBe('blob:heif/1');
      expect(thumbnail().className).toBe('photo-info-viewer-thumbnail photo-info-viewer-provisional-thumbnail '
        + 'photo-info-viewer-fade-in-after-thumbnail-generation');
      await pass(800);
      expect(thumbnail().className).toBe('photo-info-viewer-thumbnail photo-info-viewer-provisional-thumbnail');
    });

    it('is the small thumbnail that the photo holds, then the one of high quality, at once, as the owner chose', async () => {
      showWithFakeTimers('/photos/IMG_0003.HEIC', 'leaflet-map-popup');
      await pass(800);
      expect(thumbnail().getAttribute('src')).toBe('blob:heif/1');
      expect(thumbnail().className).toBe('photo-info-viewer-thumbnail photo-info-viewer-provisional-thumbnail');

      // It replaces the small one at once: no cross-fade, as the owner chose.
      wholeImage(new Blob(['whole']));
      await pass(0);
      expect(thumbnail().getAttribute('src')).toBe('blob:heif/2');
      expect(thumbnail().className).toBe('photo-info-viewer-thumbnail');
    });

    for (const fast of [false, true]) {
      it(`is its EXIF thumbnail, filling the box, until the small thumbnail that the photo holds, which is larger, comes${fast ? ', at Fast too' : ''}`, async () => {
        let small: ((blob: Blob | null) => void) | undefined;
        TestBed.overrideProvider(HeifImageSource, {
          useValue: {
            pageDecodesHevc: async () => true,
            embeddedThumbnail: () => new Promise<Blob | null>(resolve => { small = resolve; }),
            wholeImage: () => new Promise<Blob | null>(resolve => { wholeImage = resolve; }),
          },
        });
        if (fast)
          quality.set('fast');
        showWithFakeTimers('/photos/IMG_0005.HEIC', 'leaflet-map-popup',
          { thumbnail: new Thumbnail('blob:thumbnail-of-IMG_0005', new Dimensions(160, 120)) } as Exif);
        expect(thumbnail().getAttribute('src')).toBe('blob:thumbnail-of-IMG_0005');
        expect(thumbnail().className).toBe('photo-info-viewer-thumbnail photo-info-viewer-provisional-thumbnail');

        // The small thumbnail is asked for once the photo is shown, after the cache, where the service asks it first,
        // has said that it has none (HeifThumbnailService.watch): the EXIF thumbnail stays meanwhile.
        await vi.waitFor(() => expect(small).toBeDefined());
        if (!small)
          throw new Error('The small thumbnail was not asked for.');
        fixture.detectChanges();
        expect(thumbnail().getAttribute('src')).toBe('blob:thumbnail-of-IMG_0005');

        // It replaces the EXIF thumbnail at once, as the one of high quality replaces it: neither came in place of the
        // image that says that the thumbnail is being made.
        small(new Blob(['small']));
        await pass(0);
        expect(thumbnail().getAttribute('src')).toBe('blob:heif/1');
        expect(thumbnail().className).toBe(fast ? 'photo-info-viewer-thumbnail' : 'photo-info-viewer-thumbnail photo-info-viewer-provisional-thumbnail');
      });
    }
  });

  describe('buttons', () => {
    it('turn the thumbnail by a quarter for each click, in this place only', async () => {
      await show(cameraPhoto(), 'leaflet-map-popup');
      expect(thumbnail().style.transform).toBe('');

      await click(button('Rotate Thumbnail'));
      expect(thumbnail().style.transform).toBe('rotate(90deg)');
      await click(button('Rotate Thumbnail'));
      expect(thumbnail().style.transform).toBe('rotate(180deg)');

      const rotations = TestBed.inject(ThumbnailRotationService);
      expect(rotations.degreesOf('leaflet-map-popup', '/photos/IMG_0001.JPG')).toBe(180);
      expect(rotations.degreesOf('dir-tree-view', '/photos/IMG_0001.JPG')).toBe(0);
    });

    it('show the thumbnail as it was turned before this component was made', async () => {
      TestBed.inject(ThumbnailRotationService).rotate('dir-tree-view', '/photos/IMG_0001.JPG');

      await show(cameraPhoto(), 'dir-tree-view');

      expect(thumbnail().style.transform).toBe('rotate(90deg)');
    });

    it('open the photo with the OS, from the Open File button and from the thumbnail, not from the room around it', async () => {
      const open = vi.spyOn(window.plm.shell, 'openWithAssociatedApp');
      await show(cameraPhoto(), 'leaflet-map-popup');

      await click(button('Open File'));
      await click(thumbnail());
      // The box around the image, whose listener the image's click reaches (onThumbnailClick()).
      await click(thumbnail().parentElement);

      expect(open.mock.calls).toEqual([['/photos/IMG_0001.JPG'], ['/photos/IMG_0001.JPG']]);
    });

    it('play the movie of the photo\'s Live Photos, for a photo that has one', async () => {
      livePhotos.mockReturnValue({ livePhotosAvailable: true, livePhotosFilePath: '/photos/IMG_0001.MOV' });
      const open = vi.spyOn(window.plm.shell, 'openWithAssociatedApp');
      await show(cameraPhoto(), 'dir-tree-view');
      expect(buttons().map(each => each.querySelector('img').title)).toEqual(['Rotate Thumbnail', 'Open File', 'Live Photos', 'More Options']);

      await click(button('Live Photos'));

      expect(open).toHaveBeenCalledExactlyOnceWith('/photos/IMG_0001.MOV');
    });

    it('keep their clicks from what is around them, as a row of the tree, which a click on the thumbnail reaches', async () => {
      await show(cameraPhoto(), 'dir-tree-view');
      const heardAround: string[] = [];
      element.addEventListener('click', event => heardAround.push((event.target as HTMLElement).className));

      for (const each of buttons())
        each.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      thumbnail().dispatchEvent(new MouseEvent('click', { bubbles: true }));

      expect(heardAround).toEqual(['photo-info-viewer-thumbnail photo-info-viewer-provisional-thumbnail']);
    });
  });

  describe('in a tile', () => {
    it('leaves a click on the thumbnail to the tile, which the click chooses, without opening the photo', async () => {
      const open = vi.spyOn(window.plm.shell, 'openWithAssociatedApp');
      await show(cameraPhoto(), 'leaflet-map-tile');
      const heardByTile = vi.fn();
      element.addEventListener('click', heardByTile);

      await click(thumbnail());

      expect(open).not.toHaveBeenCalled();
      expect(heardByTile).toHaveBeenCalledTimes(1);
    });

    it('turns the thumbnail with the small button, without a click for the tile', async () => {
      await show(cameraPhoto(), 'leaflet-map-tile');
      const heardByTile = vi.fn();
      element.addEventListener('click', heardByTile);

      await click(element.querySelector('.photo-info-viewer-rotate-button-in-thumbnail-container'));

      expect(thumbnail().style.transform).toBe('rotate(90deg)');
      expect(heardByTile).not.toHaveBeenCalled();
    });
  });

  describe('More Options menu', () => {
    let menuFixture: ComponentFixture<MoreOptionsMenuComponent> | undefined;

    beforeEach(() => {
      menuFixture = undefined;
      // The menus open and close at once, rather than after an animation that jsdom never runs.
      TestBed.configureTestingModule({ providers: [{ provide: MATERIAL_ANIMATIONS, useValue: { animationsDisabled: true } }] });
    });

    /** The photo's viewer, with the menu that the home view has for every photo, which its button opens. */
    async function showWithMenu(photo: Photo, place: PhotoInfoViewerPlace): Promise<void> {
      if (!menuFixture) {
        menuFixture = TestBed.createComponent(MoreOptionsMenuComponent);
        await menuFixture.whenStable();
      }
      await show(photo, place);
    }

    /** The open menus, above the page in the overlay container: the menu, and a submenu while one is open. */
    const menus = () => Array.from(document.querySelectorAll<HTMLElement>('.cdk-overlay-container .photo-info-viewer-more-options-menu'));
    const itemsOf = (menu: HTMLElement) => Array.from(menu.querySelectorAll<HTMLButtonElement>('.photo-info-viewer-more-options-menu-item'));
    /** An item's text, without the shortcut that it shows beside the text. */
    const labelOf = (menuItem: HTMLElement) => (menuItem.querySelector('.photo-info-viewer-more-options-menu-item-label') ?? menuItem).textContent.trim();
    const textsOf = (menu: HTMLElement) => itemsOf(menu).map(labelOf);
    const item = (menu: HTMLElement, text: string) => itemsOf(menu).find(candidate => labelOf(candidate) === text);
    const shortcutOf = (menuItem: HTMLElement) => menuItem.querySelector('.photo-info-viewer-more-options-menu-shortcut');
    /** Once the menus have closed: the menu's content goes once it has closed, after a timeout. */
    const closed = () => vi.waitFor(() => expect(menus()).toEqual([]));

    /** Opens the menu, and the submenu of the item `submenu` if one is given; the menu that is then on top. */
    async function open(submenu?: string): Promise<HTMLElement> {
      await click(button('More Options'));
      if (submenu)
        await click(item(menus()[0], submenu));
      return menus().at(-1);
    }

    it('opens above the page, with what can be done with a photo that has a location, and the submenus of Show, Select and Google', async () => {
      await showWithMenu(cameraPhoto(), 'leaflet-map-popup');
      expect(menus()).toEqual([]);
      expect(button('More Options').getAttribute('aria-haspopup')).toBe('menu');
      expect(button('More Options').getAttribute('aria-expanded')).toBe('false');

      const menu = await open();

      expect(element.contains(menu)).toBe(false);
      expect(menu.getAttribute('role')).toBe('menu');
      expect(button('More Options').getAttribute('aria-expanded')).toBe('true');
      expect(textsOf(menu)).toEqual(['Show', 'Select', 'Open Folder', 'Google', 'View Data']);
      expect(itemsOf(menu).map(each => each.getAttribute('aria-haspopup'))).toEqual(['menu', 'menu', null, 'menu', null]);
      await click(item(menu, 'Show'));
      expect(menus()).toHaveLength(2);
      expect(textsOf(menus()[1])).toEqual(['In Sidebar', 'Photo Taken Before', 'Photo Taken After']);
      // The pointer on another item closes the submenu, and opens that item's submenu.
      item(menu, 'Select').dispatchEvent(new MouseEvent('mouseenter'));
      await vi.waitFor(() => expect(menus().map(textsOf)).toEqual([
        ['Show', 'Select', 'Open Folder', 'Google', 'View Data'],
        ['Only This', 'Photo Taken Before', 'Photo Taken After'],
      ]));
      item(menu, 'Google').dispatchEvent(new MouseEvent('mouseenter'));
      await vi.waitFor(() => expect(menus().map(textsOf)).toEqual([
        ['Show', 'Select', 'Open Folder', 'Google', 'View Data'],
        ['Open Google Maps', 'Open Google Earth', 'Open Google Street View'],
      ]));
    });

    it('shows a photo of a row of the folder tree on the map, rather than in the sidebar', async () => {
      const revealInMap = vi.spyOn(TestBed.inject(PhotoRevealService), 'revealInMap').mockImplementation(() => undefined);
      await showWithMenu(cameraPhoto(), 'dir-tree-view');

      expect(textsOf(await open())).toEqual(['Show', 'Select', 'Open Folder', 'Google', 'View Data']);
      await click(button('More Options'));
      await closed();
      const show = await open('Show');

      expect(textsOf(show)).toEqual(['In Map', 'Photo Taken Before', 'Photo Taken After']);
      await click(item(show, 'In Map'));
      expect(revealInMap).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ path: '/photos/IMG_0001.JPG' }));
      await closed();
    });

    it('has Photo Taken Before and Photo Taken After in Show, without a location too, which show the photo taken before or after, and cannot be chosen where there is none', async () => {
      // The photos taken just before and after, which ShowPreviousNextService has tests of its own for.
      const neighbors: Record<string, [string | null, string | null]> = {
        '/photos/IMG_0001.JPG': [null, '/photos/drawing.png'],
        '/photos/drawing.png': ['/photos/IMG_0001.JPG', '/photos/IMG_0003.JPG'],
        '/photos/IMG_0003.JPG': ['/photos/drawing.png', null],
      };
      const showPhoto = vi.fn();
      TestBed.overrideProvider(ShowPreviousNextService, { useValue: {
        previousOf: (path: string) => neighbors[path]?.[0] ?? null,
        nextOf: (path: string) => neighbors[path]?.[1] ?? null,
        show: showPhoto,
      } });
      const select = vi.spyOn(TestBed.inject(DirectoryTreeViewSelectionService), 'select');
      /** Which of the items of Show can be chosen, for the photo. */
      const choosable = async (photo: Photo) => {
        await showWithMenu(photo, 'dir-tree-view');
        const show = await open('Show');
        const result = Object.fromEntries(itemsOf(show).map(each => [labelOf(each), !each.disabled]));
        document.body.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }));
        await closed();
        return result;
      };

      expect(await choosable(cameraPhoto('/photos/IMG_0001.JPG'))).toEqual({ 'In Map': true, 'Photo Taken Before': false, 'Photo Taken After': true });
      expect(await choosable(cameraPhoto('/photos/IMG_0003.JPG'))).toEqual({ 'In Map': true, 'Photo Taken Before': true, 'Photo Taken After': false });
      expect(await choosable(photoAt('/photos/drawing.png'))).toEqual({ 'Photo Taken Before': true, 'Photo Taken After': true });
      for (const text of ['Photo Taken Before', 'Photo Taken After']) {
        await click(item(await open('Show'), text));
        await closed();
      }

      expect(showPhoto.mock.calls).toEqual([['/photos/IMG_0001.JPG'], ['/photos/IMG_0003.JPG']]);
      expect(select).not.toHaveBeenCalled();
    });

    it('has Photo Taken Before and Photo Taken After in Select, which select the photo taken before or after, and cannot be chosen where there is none', async () => {
      // The photos taken just before and after, which SelectPreviousNextService has tests of its own for.
      const neighbors: Record<string, [string | null, string | null]> = {
        '/photos/IMG_0001.JPG': [null, '/photos/IMG_0002.JPG'],
        '/photos/IMG_0002.JPG': ['/photos/IMG_0001.JPG', '/photos/IMG_0003.JPG'],
        '/photos/IMG_0003.JPG': ['/photos/IMG_0002.JPG', null],
      };
      const select = vi.fn();
      TestBed.overrideProvider(SelectPreviousNextService, { useValue: {
        previousOf: (path: string) => neighbors[path]?.[0] ?? null,
        nextOf: (path: string) => neighbors[path]?.[1] ?? null,
        select,
      } });
      /** Which of the items of Select can be chosen, for the photo. */
      const choosable = async (path: string) => {
        await showWithMenu(cameraPhoto(path), 'dir-tree-view');
        const selection = await open('Select');
        const result = Object.fromEntries(itemsOf(selection).map(each => [labelOf(each), !each.disabled]));
        document.body.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }));
        await closed();
        return result;
      };

      expect(await choosable('/photos/IMG_0001.JPG')).toEqual({ 'Only This': true, 'Photo Taken Before': false, 'Photo Taken After': true });
      expect(await choosable('/photos/IMG_0003.JPG')).toEqual({ 'Only This': true, 'Photo Taken Before': true, 'Photo Taken After': false });
      expect(await choosable('/photos/IMG_0002.JPG')).toEqual({ 'Only This': true, 'Photo Taken Before': true, 'Photo Taken After': true });
      for (const text of ['Photo Taken Before', 'Photo Taken After']) {
        await click(item(await open('Select'), text));
        await closed();
      }

      expect(select.mock.calls).toEqual([['/photos/IMG_0001.JPG'], ['/photos/IMG_0003.JPG']]);
    });

    describe('shortcuts', () => {
      // The unit tests run with the platform that they run on (test/angular/bridge-double.ts).
      const platform = process.platform;
      const select = vi.fn();
      const showPhoto = vi.fn();

      beforeEach(() => {
        select.mockReset();
        showPhoto.mockReset();
        // Three photos, the first and the last of which have none before and none after them.
        const neighbors: Record<string, [string | null, string | null]> = {
          '/photos/IMG_0001.JPG': [null, '/photos/IMG_0002.JPG'],
          '/photos/IMG_0002.JPG': ['/photos/IMG_0001.JPG', '/photos/IMG_0003.JPG'],
          '/photos/IMG_0003.JPG': ['/photos/IMG_0002.JPG', null],
        };
        TestBed.overrideProvider(SelectPreviousNextService, { useValue: {
          previousOf: (path: string) => neighbors[path]?.[0] ?? null,
          nextOf: (path: string) => neighbors[path]?.[1] ?? null,
          select,
        } });
        TestBed.overrideProvider(ShowPreviousNextService, { useValue: {
          previousOf: (path: string) => neighbors[path]?.[0] ?? null,
          nextOf: (path: string) => neighbors[path]?.[1] ?? null,
          show: showPhoto,
        } });
      });

      /** A key pressed with Cmd on macOS, or with Ctrl on Windows and Linux, unless `init` says otherwise; once dispatched. */
      function press(key: string, init: KeyboardEventInit = {}): KeyboardEvent {
        const mac = platform === 'darwin';
        const event = new KeyboardEvent('keydown', { key, metaKey: mac, ctrlKey: !mac, bubbles: true, cancelable: true, ...init });
        (document.activeElement ?? document.body).dispatchEvent(event);
        return event;
      }

      it('are shown beside Photo Taken Before and Photo Taken After, of Show and of Select, apart from their texts, and told to a screen reader', async () => {
        await showWithMenu(cameraPhoto('/photos/IMG_0002.JPG'), 'dir-tree-view');
        const show = await open('Show');
        expect(itemsOf(show).map(each => [labelOf(each), shortcutOf(each)?.textContent ?? null, each.getAttribute('aria-keyshortcuts')])).toEqual([
          ['In Map', null, null],
          ['Photo Taken Before', shortcutText(showPreviousShortcut, platform), ariaKeyShortcutsOf(showPreviousShortcut, platform)],
          ['Photo Taken After', shortcutText(showNextShortcut, platform), ariaKeyShortcutsOf(showNextShortcut, platform)],
        ]);
        document.body.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }));
        await closed();
        const selection = await open('Select');

        expect(itemsOf(selection).map(each => [labelOf(each), shortcutOf(each)?.textContent ?? null, each.getAttribute('aria-keyshortcuts')])).toEqual([
          ['Only This', null, null],
          ['Photo Taken Before', shortcutText(selectPreviousShortcut, platform), ariaKeyShortcutsOf(selectPreviousShortcut, platform)],
          ['Photo Taken After', shortcutText(selectNextShortcut, platform), ariaKeyShortcutsOf(selectNextShortcut, platform)],
        ]);
        const shown = shortcutOf(item(selection, 'Photo Taken After'));
        expect(shown.getAttribute('aria-hidden')).toBe('true');
        expect(shown.getAttribute('dir')).toBe('ltr');
      });

      it('choose their items while the menu is open, for its photo, whichever submenu is open, and close the menu', async () => {
        const trackEvent = vi.spyOn(Analytics, 'trackEvent');
        try {
          await showWithMenu(cameraPhoto('/photos/IMG_0002.JPG'), 'dir-tree-view');
          await open('Select');
          // Cmd or Ctrl itself, pressed first, is no shortcut.
          expect(press(platform === 'darwin' ? 'Meta' : 'Control').defaultPrevented).toBe(false);
          expect(menus()).toHaveLength(2);
          const after = press('ArrowRight', { shiftKey: true });
          // Taken by the menu: the page has handled it, which Electron does not give the application menu.
          expect(after.defaultPrevented).toBe(true);
          await closed();
          await open();
          expect(press('ArrowLeft', { shiftKey: true }).defaultPrevented).toBe(true);
          await closed();
          // The arrow without Shift shows the photo, though Select is open.
          await open('Select');
          expect(press('ArrowRight').defaultPrevented).toBe(true);
          await closed();
          await open('Show');
          expect(press('ArrowLeft').defaultPrevented).toBe(true);
          await closed();

          expect(select.mock.calls).toEqual([['/photos/IMG_0003.JPG'], ['/photos/IMG_0001.JPG']]);
          expect(showPhoto.mock.calls).toEqual([['/photos/IMG_0003.JPG'], ['/photos/IMG_0001.JPG']]);
          expect(trackEvent.mock.calls).toEqual([
            ['Photo Info Viewer', '[PIV] Pressed Shortcut of "Photo Taken After"'],
            ['Photo Info Viewer', '[PIV] Pressed Shortcut of "Photo Taken Before"'],
            ['Photo Info Viewer', '[PIV] Pressed Shortcut of "Show Photo Taken After"'],
            ['Photo Info Viewer', '[PIV] Pressed Shortcut of "Show Photo Taken Before"'],
          ]);
        } finally {
          trackEvent.mockRestore();
        }
      });

      it('do nothing for an item that cannot be chosen, which keeps the menu open, and any other closes the menu and goes on', async () => {
        await showWithMenu(cameraPhoto('/photos/IMG_0003.JPG'), 'dir-tree-view');
        await open('Select');

        expect(press('ArrowRight', { shiftKey: true }).defaultPrevented).toBe(true);
        expect(press('ArrowRight').defaultPrevented).toBe(true);
        expect(menus()).toHaveLength(2);
        // An arrow with another modifier is no shortcut of the menu, nor is an arrow alone, which moves in the menu.
        expect(press('ArrowLeft', { metaKey: false, ctrlKey: false }).defaultPrevented).toBe(false);
        expect(menus()).toHaveLength(2);
        const undo = press('z');
        expect(undo.defaultPrevented).toBe(false);
        await closed();
        expect(select).not.toHaveBeenCalled();
        expect(showPhoto).not.toHaveBeenCalled();

        await open();
        const withAlt = press('ArrowLeft', { altKey: true });
        expect(withAlt.defaultPrevented).toBe(false);
        await closed();
        expect(select).not.toHaveBeenCalled();
        expect(showPhoto).not.toHaveBeenCalled();
      });
    });

    it('has no item that needs a location for a photo without one, and Show with Photo Taken Before and After', async () => {
      await showWithMenu(photoAt('/photos/drawing.png'), 'dir-tree-view');

      expect(textsOf(await open())).toEqual(['Show', 'Open Folder', 'View Data']);
      await click(button('More Options'));
      await closed();
      expect(textsOf(await open('Show'))).toEqual(['Photo Taken Before', 'Photo Taken After']);
    });

    it('opens View Data for a CR3 photo and can open it in the associated app', async () => {
      TestBed.overrideProvider(NearViewService, { useValue: { watchVisibility: () => () => {} } });
      const filePath = '/photos/Canon.CR3';
      const associatedApp = vi.spyOn(window.plm.shell, 'openWithAssociatedApp');
      await showWithMenu(photoAt(filePath), 'dir-tree-view');

      const viewer = vi.spyOn(window.plm.photoDataViewer, 'open');
      await click(item(await open(), 'View Data'));
      await closed();
      expect(viewer).toHaveBeenCalledWith({ photo: { name: 'Canon.CR3', path: filePath } });
      await click(button('Open File'));
      expect(associatedApp).toHaveBeenCalledExactlyOnceWith(filePath);
    });

    it('closes when its button is clicked again, and when the pointer is pressed or the wheel turned elsewhere, and not in itself', async () => {
      await showWithMenu(cameraPhoto(), 'leaflet-map-popup');
      document.body.appendChild(element);
      try {
        await open();
        await click(button('More Options'));
        await closed();

        const menu = await open('Select');
        menu.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }));
        menus()[0].dispatchEvent(new Event('wheel', { bubbles: true }));
        expect(menus()).toHaveLength(2);
        // What is pressed then is pressed too: nothing takes the press, which goes on to it. Listened for only now, as
        // the presses in the menu above reach the page's body too.
        const heard = vi.fn();
        document.body.addEventListener('pointerdown', heard, { once: true });
        const pressElsewhere = new MouseEvent('pointerdown', { bubbles: true, cancelable: true });
        document.body.dispatchEvent(pressElsewhere);
        expect(heard).toHaveBeenCalledExactlyOnceWith(pressElsewhere);
        expect(pressElsewhere.defaultPrevented).toBe(false);
        await closed();

        await open();
        element.dispatchEvent(new Event('wheel', { bubbles: true }));
        await closed();
      } finally {
        element.remove();
      }
    });

    it('does what its items say, closes, and gives its button the focus back', async () => {
      const select = vi.spyOn(TestBed.inject(DirectoryTreeViewSelectionService), 'select');
      const openContainingFolder = vi.spyOn(window.plm.shell, 'openContainingFolder');
      const openExternal = vi.spyOn(window.plm.shell, 'openExternal');
      const openPhotoDataViewer = vi.spyOn(window.plm.photoDataViewer, 'open');
      const revealInSidebar = vi.spyOn(TestBed.inject(PhotoRevealService), 'revealInSidebar');
      await showWithMenu(cameraPhoto(), 'leaflet-map-popup');
      document.body.appendChild(element);
      try {
        for (const [submenu, text] of [
          ['Show', 'In Sidebar'], ['Select', 'Only This'], [undefined, 'Open Folder'],
          ['Google', 'Open Google Maps'], ['Google', 'Open Google Earth'], ['Google', 'Open Google Street View'], [undefined, 'View Data'],
        ] as const) {
          button('More Options').focus();
          await click(item(await open(submenu), text));
          await closed();
          expect(document.activeElement).toBe(button('More Options'));
        }
      } finally {
        element.remove();
      }

      expect(select).toHaveBeenCalledExactlyOnceWith(['/photos/IMG_0001.JPG']);
      expect(revealInSidebar).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ path: '/photos/IMG_0001.JPG' }));
      expect(openContainingFolder).toHaveBeenCalledExactlyOnceWith('/photos/IMG_0001.JPG');
      expect(openExternal.mock.calls).toEqual([
        ['https://maps.google.com/?q=34.68,135.19&ll=34.68,135.19&z=14'],
        ['https://earth.google.com/web/search/34.68,135.19'],
        ['https://www.google.com/maps/@?api=1&map_action=pano&parameters&viewpoint=34.68,135.19'],
      ]);
      expect(openPhotoDataViewer).toHaveBeenCalledExactlyOnceWith({ photo: { name: 'IMG_0001.JPG', path: '/photos/IMG_0001.JPG' } });
    });

    it('takes the map out of full screen for Show in Sidebar, which the sidebar is hidden in, and leaves it there for the other items', async () => {
      const showPhoto = vi.fn();
      TestBed.overrideProvider(ShowPreviousNextService, { useValue: { previousOf: () => null, nextOf: () => '/photos/IMG_0002.JPG', show: showPhoto } });
      const mapFullScreen = TestBed.inject(MapFullScreenService);
      mapFullScreen.enter('button');
      await showWithMenu(cameraPhoto(), 'leaflet-map-popup');
      document.body.appendChild(element);
      try {
        await click(item(await open(), 'Open Folder'));
        await closed();
        expect(mapFullScreen.on()).toBe(true);
        await click(item(await open('Show'), 'Photo Taken After'));
        await closed();
        expect(showPhoto).toHaveBeenCalledExactlyOnceWith('/photos/IMG_0002.JPG');
        expect(mapFullScreen.on()).toBe(true);

        await click(item(await open('Show'), 'In Sidebar'));
        await closed();
        expect(mapFullScreen.on()).toBe(false);
      } finally {
        element.remove();
      }
    });

    it('tells the analytics which of Google\'s sites its items open, without the photo\'s place', async () => {
      await showWithMenu(cameraPhoto(), 'leaflet-map-popup');
      const trackEvent = vi.spyOn(Analytics, 'trackEvent');
      try {
        for (const text of ['Open Google Maps', 'Open Google Earth', 'Open Google Street View']) {
          await click(item(await open('Google'), text));
          await closed();
        }

        expect(trackEvent.mock.calls).toEqual([
          ['Photo Info Viewer', '[PIV] Clicked "Open Google Maps"'],
          ['Opened URL', 'Opened URL', '[Photo Info Viewer] Opened URL for "Open Google Maps" Menu Item',
            'https://maps.google.com/ with query parameters for latitude, longitude, and zoom'],
          ['Photo Info Viewer', '[PIV] Clicked "Open Google Earth"'],
          ['Opened URL', 'Opened URL', '[Photo Info Viewer] Opened URL for "Open Google Earth" Menu Item',
            'https://earth.google.com/web/search/ with latitude and longitude'],
          ['Photo Info Viewer', '[PIV] Clicked "Open Google Street View"'],
          ['Opened URL', 'Opened URL', '[Photo Info Viewer] Opened URL for "Open Google Street View" Menu Item',
            'https://www.google.com/maps/ with query parameters for latitude, longitude'],
        ]);
        expect(JSON.stringify(trackEvent.mock.calls)).not.toMatch(/34\.68|135\.19/);
      } finally {
        trackEvent.mockRestore();
      }
    });
  });
});
