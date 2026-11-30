import { TestBed } from '@angular/core/testing';
import { DateTimeOriginal } from '../../../shared/model/date-time-original';
import { Photo } from '../../../shared/model/photo.model';
import { NearViewService } from '../../../shared/near-view/near-view.service';
import { OverlappingPhotoPickerComponent } from './overlapping-photo-picker.component';

describe('OverlappingPhotoPickerComponent', () => {
  const photo = (path: string): Photo => Object.assign(new Photo(), {
    path,
    name: path.split('/').at(-1),
    filenameExtension: '.jpg',
    exif: { dateTimeOriginal: new DateTimeOriginal(new Date(2025, 0, 1, 15, 7, 52)) },
  });

  beforeEach(() => {
    // jsdom has no IntersectionObserver, so each preview is near the view when it is made.
    TestBed.configureTestingModule({ providers: [{
      provide: NearViewService,
      useValue: { watch: (_element: Element, whenNear: (distanceFromMiddle: number) => void) => { whenNear(0); return () => undefined; } },
    }] });
  });

  async function show(photos: Photo[]) {
    const fixture = TestBed.createComponent(OverlappingPhotoPickerComponent);
    const choosePhoto = vi.fn();
    const hoverPhoto = vi.fn();
    const dismiss = vi.fn();
    fixture.componentRef.setInput('photos', photos);
    fixture.componentRef.setInput('choosePhoto', choosePhoto);
    fixture.componentRef.setInput('hoverPhoto', hoverPhoto);
    fixture.componentRef.setInput('dismiss', dismiss);
    await fixture.whenStable();
    return { fixture, element: fixture.nativeElement as HTMLElement, choosePhoto, hoverPhoto, dismiss };
  }

  it('uses the path to distinguish same-named photos and responds to choosing one or pressing Escape', async () => {
    const second = photo('/second/image.jpg');
    const { element, choosePhoto, dismiss } = await show([photo('/first/image.jpg'), second]);
    const buttons = element.querySelectorAll<HTMLButtonElement>('.photo-choice');
    const tiles = element.querySelectorAll('app-photo-info-viewer[data-place="leaflet-map-tile"][inert]');
    expect(tiles).toHaveLength(2);
    expect(tiles[0].querySelector('.photo-info-viewer-thumbnail')).not.toBeNull();
    expect(tiles[0].querySelector('.photo-info-viewer-date-time-taken').textContent).toContain('15:07:52');
    expect(element.textContent).not.toContain('image.jpg');
    expect(buttons[0].getAttribute('aria-label')).toMatch(/^\/first\/image\.jpg .+15:07:52$/);
    expect(buttons[1].getAttribute('aria-label')).toMatch(/^\/second\/image\.jpg .+15:07:52$/);

    buttons[1].click();
    expect(choosePhoto).toHaveBeenCalledWith(second);
    buttons[1].dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(dismiss).toHaveBeenCalledTimes(1);
  });

  it('reports the hovered photo until the pointer leaves its tile', async () => {
    const second = photo('/photos/b.jpg');
    const { element, hoverPhoto } = await show([photo('/photos/a.jpg'), second]);
    const tile = element.querySelectorAll('.photo-choice')[1];

    tile.dispatchEvent(new MouseEvent('mouseenter'));
    tile.dispatchEvent(new MouseEvent('mouseleave'));

    expect(hoverPhoto.mock.calls).toEqual([[second], [null]]);
  });

  it('shows large lists in batches and focuses the first newly shown photo', async () => {
    const photos = Array.from({ length: 51 }, (_, index) => photo(`/photos/image-${index}.jpg`));
    const { fixture, element } = await show(photos);
    expect(element.querySelectorAll<HTMLButtonElement>('.photo-choice')).toHaveLength(50);

    element.querySelector<HTMLButtonElement>('.more-photos').click();
    await fixture.whenStable();

    expect(element.querySelectorAll<HTMLButtonElement>('.photo-choice')).toHaveLength(51);
    expect(element.querySelector('.more-photos')).toBeNull();
    expect(document.activeElement).toBe(element.querySelectorAll<HTMLButtonElement>('.photo-choice')[50]);
  });
});
