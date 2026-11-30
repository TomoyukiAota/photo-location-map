import { ComponentFixture, TestBed } from '@angular/core/testing';
import { WaybackDateStoreDouble } from '../../../../test/angular/wayback-date-store-double';
import { openWaybackDateStore, WaybackDateCache } from '../../map/leaflet-map/dated-layers/wayback-date-cache';
import { ConfirmDialogService } from '../../shared/confirm-dialog/confirm-dialog.service';
import { CacheTabComponent } from './cache-tab.component';

describe('CacheTabComponent', () => {
  let store: WaybackDateStoreDouble;
  let fixture: ComponentFixture<CacheTabComponent>;
  let element: HTMLElement;
  /** The size that the main process gives of the photos' cache. */
  let photoDataBytes: number;

  const text = (selector: string) => element.querySelector(selector)?.textContent.trim();
  const button = (selector: string) => element.querySelector<HTMLButtonElement>(selector);
  /** Waits until `check` passes on the page as it is rendered. */
  const rendered = (check: () => void) => vi.waitFor(async () => {
    await fixture.whenStable();
    check();
  });

  beforeEach(async () => {
    // Three places in the map's cache.
    store = new WaybackDateStoreDouble();
    for (const key of ['16/1/1', '16/1/2', '17/2/2'])
      store.places.set(key, { key, newestRelease: 3692, versions: [], seenAt: 1 });
    TestBed.configureTestingModule({ providers: [{ provide: openWaybackDateStore, useValue: async () => store }] });
    photoDataBytes = 36_400_000;
    vi.spyOn(window.plm.photoDataCache, 'size').mockImplementation(async () => photoDataBytes);
    fixture = TestBed.createComponent(CacheTabComponent);
    element = fixture.nativeElement;
    await fixture.whenStable();
  });

  it('opens the Thumbnails tab, where the cache of the thumbnails is', () => {
    const opened: string[] = [];
    fixture.componentInstance.openThumbnailsTab.subscribe(() => opened.push('thumbnails'));

    button('.cache-tab-link').click();

    expect(text('.cache-tab-link')).toBe('Open the Thumbnails Tab');
    expect(opened).toEqual(['thumbnails']);
  });

  it('measures and counts what the map\'s cache keeps, and deletes it once the user confirms only, without a restart', async () => {
    const deleteAndRestart = vi.spyOn(window.plm.thumbnailCache, 'deleteAndRestart');
    const confirm = vi.spyOn(TestBed.inject(ConfirmDialogService), 'confirm').mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    // Three places of 62 bytes as JSON, in kilobytes rounded up: {"key":"16/1/1","newestRelease":3692,"versions":[],"seenAt":1}
    await rendered(() => {
      expect(text('.cache-tab-map-size')).toBe('Cache size: 1 kB');
      expect(text('.cache-tab-map-count')).toBe('Places cached: 3');
    });
    // Its most, as English writes numbers.
    expect(element.textContent).toContain('for up to 100,000 places shown with Esri World Imagery Wayback');

    await fixture.componentInstance.deleteMapCache();
    expect(store.places.size).toBe(3);
    button('.cache-tab-delete-map').click();

    await rendered(() => {
      expect(text('.cache-tab-map-size')).toBe('Cache size: 0 kB');
      expect(text('.cache-tab-map-count')).toBe('Places cached: 0');
    });
    expect(store.places.size).toBe(0);
    expect(button('.cache-tab-delete-map').disabled).toBe(true);
    expect(confirm).toHaveBeenCalledTimes(2);
    expect(confirm).toHaveBeenCalledWith('Do you want to delete the map cache?');
    expect(deleteAndRestart).not.toHaveBeenCalled();
  });

  it('says that it calculates the size of the map\'s cache until it has measured it, and shows the last measuring only', async () => {
    const cache = TestBed.inject(WaybackDateCache);
    let endFirstMeasuring: (bytes: number) => void = () => {};
    const size = vi.spyOn(cache, 'size').mockImplementationOnce(() => new Promise(resolve => endFirstMeasuring = resolve));
    vi.spyOn(TestBed.inject(ConfirmDialogService), 'confirm').mockResolvedValue(true);
    fixture = TestBed.createComponent(CacheTabComponent);
    element = fixture.nativeElement;

    await rendered(() => expect(text('.cache-tab-map-count')).toBe('Places cached: 3'));
    expect(text('.cache-tab-map-size')).toBe('Cache size: Calculating…');
    // The places counted, the cache may be deleted.
    expect(button('.cache-tab-delete-map').disabled).toBe(false);
    await fixture.componentInstance.deleteMapCache();
    await rendered(() => expect(text('.cache-tab-map-size')).toBe('Cache size: 0 kB'));
    // The first measuring, of the places before they were deleted, ends after the one that followed the deletion.
    endFirstMeasuring(36_400_000);

    // Once what follows its end has run, and the page is rendered again.
    await new Promise(resolve => setTimeout(resolve));
    await fixture.whenStable();
    expect(text('.cache-tab-map-size')).toBe('Cache size: 0 kB');
    expect(size).toHaveBeenCalledTimes(2);
  });

  it('deletes the list of Wayback\'s releases that the map\'s cache keeps without a place, which its size counts', async () => {
    const cache = TestBed.inject(WaybackDateCache);
    await cache.clear();
    await cache.saveReleases([{ number: 3692, date: '2026-11-18', metadataUrl: 'https://metadata.maptiles.arcgis.com/' }]);
    vi.spyOn(TestBed.inject(ConfirmDialogService), 'confirm').mockResolvedValue(true);
    fixture = TestBed.createComponent(CacheTabComponent);
    element = fixture.nativeElement;

    await rendered(() => expect(text('.cache-tab-map-size')).toBe('Cache size: 1 kB'));
    expect(text('.cache-tab-map-count')).toBe('Places cached: 0');
    expect(button('.cache-tab-delete-map').disabled).toBe(false);
    button('.cache-tab-delete-map').click();

    await rendered(() => expect(text('.cache-tab-map-size')).toBe('Cache size: 0 kB'));
    expect(store.kept).toBeUndefined();
    expect(button('.cache-tab-delete-map').disabled).toBe(true);
  });

  it('shows each button that deletes a cache in red, as the one that deletes the thumbnails\' cache is', () => {
    for (const selector of ['.cache-tab-delete-photo-data', '.cache-tab-delete-map', '.cache-tab-delete-all'])
      expect([...button(selector).classList]).toEqual(expect.arrayContaining(['mat-mdc-unelevated-button', 'mat-warn', 'delete-button']));
  });

  it('measures the cache of the photos\' data, and deletes it once the user confirms only, without a restart', async () => {
    const deletePhotoData = vi.spyOn(window.plm.photoDataCache, 'delete').mockImplementation(async () => { photoDataBytes = 0; });
    const deleteAndRestart = vi.spyOn(window.plm.thumbnailCache, 'deleteAndRestart');
    const confirm = vi.spyOn(TestBed.inject(ConfirmDialogService), 'confirm').mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    await rendered(() => expect(text('.cache-tab-photo-data-size')).toBe('Cache size: 36.4 MB'));
    expect(element.textContent).toContain('the dates, locations and other data read from its photos are cached');

    await fixture.componentInstance.deletePhotoDataCache();
    expect(deletePhotoData).not.toHaveBeenCalled();
    button('.cache-tab-delete-photo-data').click();

    await rendered(() => expect(text('.cache-tab-photo-data-size')).toBe('Cache size: 0 kB'));
    expect(deletePhotoData).toHaveBeenCalledExactlyOnceWith();
    expect(button('.cache-tab-delete-photo-data').disabled).toBe(true);
    expect(confirm).toHaveBeenCalledWith('Do you want to delete the photo data cache? The photos will be read again the next time their folders are opened.');
    expect(deleteAndRestart).not.toHaveBeenCalled();
  });

  it('says so when the size of the photos\' cache cannot be measured', async () => {
    vi.spyOn(window.plm.photoDataCache, 'size').mockRejectedValue(new Error('EACCES'));
    fixture = TestBed.createComponent(CacheTabComponent);
    element = fixture.nativeElement;

    await rendered(() => expect(text('.cache-tab-photo-data-size')).toBe('Cache size: Unavailable'));
    // The cache may still be deleted: its size not measured says nothing of it.
    expect(button('.cache-tab-delete-photo-data').disabled).toBe(false);
  });

  it('deletes all caches once the user confirms only, the map\'s and the photos\' first, then the thumbnails\' with a restart', async () => {
    const deletePhotoData = vi.spyOn(window.plm.photoDataCache, 'delete');
    const deleteAndRestart = vi.spyOn(window.plm.thumbnailCache, 'deleteAndRestart');
    const confirm = vi.spyOn(TestBed.inject(ConfirmDialogService), 'confirm').mockResolvedValueOnce(false).mockResolvedValueOnce(true);

    await fixture.componentInstance.deleteAllCaches();
    expect(store.places.size).toBe(3);
    expect(deletePhotoData).not.toHaveBeenCalled();
    expect(deleteAndRestart).not.toHaveBeenCalled();
    await fixture.componentInstance.deleteAllCaches();

    expect(store.places.size).toBe(0);
    expect(deletePhotoData).toHaveBeenCalledExactlyOnceWith();
    expect(deleteAndRestart).toHaveBeenCalledExactlyOnceWith();
    expect(deletePhotoData.mock.invocationCallOrder[0]).toBeLessThan(deleteAndRestart.mock.invocationCallOrder[0]);
    expect(confirm).toHaveBeenCalledWith('This application will restart after deleting all caches.\nDo you want to continue?');
  });
});
