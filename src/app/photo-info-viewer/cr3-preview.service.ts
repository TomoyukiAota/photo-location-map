import { inject, Service, signal, untracked, WritableSignal } from '@angular/core';
import PQueue from 'p-queue';
import { bridge } from '../../../src-shared/bridge/plm-bridge.js';
import { logged } from '../../../src-shared/log/logged-line.js';
import { Photo } from '../shared/model/photo.model.js';
import { NearViewService } from '../shared/near-view/near-view.service.js';
import { orientedJpeg } from '../../../src-shared/jpeg/oriented-jpeg.js';
import { photoInfoViewerLogger as logger } from './photo-info-viewer-logger.js';

type Cr3Preview =
  | { readonly kind: 'pending' }
  | { readonly kind: 'unavailable' }
  | { readonly kind: 'image'; readonly url: string };

const pending: Cr3Preview = { kind: 'pending' };
const unavailable: Cr3Preview = { kind: 'unavailable' };

interface PreviewEntry {
  readonly state: WritableSignal<Cr3Preview>;
  viewers: number;
  reading: boolean;
}

/** Embedded JPEGs of the CR3 photos shown in the tree and map. A row and a popup share the same read and image. */
@Service()
export class Cr3PreviewService {
  private readonly nearView = inject(NearViewService);
  private readonly queue = new PQueue({ concurrency: 2 });
  // The folder makes new Photo objects when opened again, even for files whose paths did not change.
  private readonly byPhoto = new WeakMap<Photo, { small?: PreviewEntry; large?: PreviewEntry }>();

  public stateOf(photo: Photo, preferLarge: boolean): Cr3Preview {
    return this.entryOf(photo, preferLarge).state();
  }

  /** Reads only while a place is near the view. A popup that closes releases its image even if Leaflet keeps its views. */
  public watch(element: Element, photo: Photo, preferLarge: boolean): () => void {
    let near = false;
    const entry = this.entryOf(photo, preferLarge);
    const update = (isNear: boolean) => {
      if (near === isNear)
        return;
      near = isNear;
      if (near) {
        entry.viewers++;
        this.request(photo.path, preferLarge, entry);
      } else if (--entry.viewers === 0) {
        const preview = untracked(entry.state);
        if (preview.kind === 'image') {
          URL.revokeObjectURL(preview.url);
          entry.state.set(pending);
        }
      }
    };
    const stop = this.nearView.watchVisibility(element, update);
    return () => {
      stop();
      update(false);
    };
  }

  /** The image was well formed enough to show but Chromium could not decode it. */
  public markUndecodable(photo: Photo, preferLarge: boolean, url: string): void {
    const entry = this.entryOf(photo, preferLarge);
    const preview = entry.state();
    if (preview.kind === 'image' && preview.url === url) {
      URL.revokeObjectURL(url);
      entry.state.set(unavailable);
    }
  }

  private entryOf(photo: Photo, preferLarge: boolean): PreviewEntry {
    let previews = this.byPhoto.get(photo);
    if (!previews) {
      previews = {};
      this.byPhoto.set(photo, previews);
    }
    const quality = preferLarge ? 'large' : 'small';
    return previews[quality] ??= { state: signal(pending), viewers: 0, reading: false };
  }

  private request(filePath: string, preferLarge: boolean, entry: PreviewEntry): void {
    if (entry.reading || untracked(entry.state).kind !== 'pending')
      return;
    entry.reading = true;
    void this.queue.add(async () => {
      try {
        if (entry.viewers === 0)
          return;
        const preview = await bridge().cr3.preview(filePath, preferLarge);
        if (entry.viewers === 0)
          return;
        const jpeg = preview && orientedJpeg(preview.bytes, preview.orientation);
        entry.state.set(jpeg ? { kind: 'image', url: URL.createObjectURL(new Blob(jpeg.parts as BlobPart[], { type: 'image/jpeg' })) }
          : unavailable);
      } catch (error) {
        logger.warn(logged`Could not read the embedded JPEG of ${filePath}.`, error);
        if (entry.viewers > 0)
          entry.state.set(unavailable);
      } finally {
        entry.reading = false;
      }
    });
  }
}
