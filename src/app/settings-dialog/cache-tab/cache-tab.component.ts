import { Component, computed, inject, output, signal } from '@angular/core';
import { MatButton } from '@angular/material/button';
import { bridge } from '../../../../src-shared/bridge/plm-bridge';
import { currentLanguage, t } from '../../../../src-shared/i18n/i18n';
import { Logger } from '../../../../src-shared/log/logger';
import { maxCachedPlaces, WaybackDateCache } from '../../map/leaflet-map/dated-layers/wayback-date-cache';
import { ConfirmDialogService } from '../../shared/confirm-dialog/confirm-dialog.service';
import { TranslatePipe } from '../../shared/i18n/translate.pipe';
import { formatCacheSize } from '../cache-size';

/** A count, as the application's language writes numbers. */
function formatted(count: number): string {
  return new Intl.NumberFormat(currentLanguage).format(count);
}

/**
 * The Cache tab of the settings dialog: each cache of the application, and the deleting of all of them.
 * TL;DR: The cache of the thumbnails is on the Thumbnails tab (CacheSettingsComponent), which this opens. The cache of
 * what was read of the photos (src-main/exif/photo-data-cache.ts) is measured and deleted here, and the cache of the
 * dates of the map's imagery (WaybackDateCache) measured, counted and deleted. All of them are deleted at once here.
 * Details:
 * - Deleting the photos' cache or the map's, once the user confirms, needs no restart: the photos of an opened folder
 *   are in the page, and are read again the next time their folder opens; the map asks Wayback again for the places
 *   looked at.
 * - Deleting all of them deletes the map's and the photos' first, then has the main process delete the thumbnails' and
 *   restart the app, as Delete Thumbnail Cache does.
 */
@Component({
  selector: 'app-cache-tab',
  templateUrl: './cache-tab.component.html',
  styleUrls: ['./cache-tab.component.scss'],
  imports: [MatButton, TranslatePipe],
})
export class CacheTabComponent {
  private readonly confirmDialogService = inject(ConfirmDialogService);
  private readonly waybackDateCache = inject(WaybackDateCache);

  /** The link to the Thumbnails tab was clicked. */
  public readonly openThumbnailsTab = output<void>();
  /** The size of the photos' cache in bytes, once it is measured; null until then, or where it could not be. */
  protected readonly photoDataBytes = signal<number | null>(null);
  private readonly photoDataSizeUnavailable = signal(false);
  protected readonly photoDataSize = computed(() => {
    const bytes = this.photoDataBytes();
    const size = bytes !== null ? formatCacheSize(bytes, { kilobytesBelowAMegabyte: true })
      : t(this.photoDataSizeUnavailable() ? 'settings.cache.sizeUnavailable' : 'settings.cache.sizeLoading');
    return t('settings.cacheTab.size', { size });
  });
  /** Whether the photos' cache can be deleted: it holds something, or its size could not be measured, which says nothing. */
  protected readonly canDeletePhotoData = computed(() => this.photoDataSizeUnavailable() || (this.photoDataBytes() ?? 0) > 0);
  /** How many places the map's cache keeps, once they are counted. */
  protected readonly mapPlaces = signal<number | null>(null);
  /** The size of what the map's cache holds in bytes, once it is measured; null until then. */
  protected readonly mapBytes = signal<number | null>(null);
  /** The measurings of the map's cache begun, so that one that ends after a later one, as after a deletion, is not shown. */
  private mapMeasurings = 0;
  protected readonly mapDescription = t('settings.cacheTab.map.description', { max: formatted(maxCachedPlaces) });
  protected readonly mapSize = computed(() => {
    const bytes = this.mapBytes();
    const size = bytes !== null ? formatCacheSize(bytes, { kilobytesBelowAMegabyte: true }) : t('settings.cache.sizeLoading');
    return t('settings.cacheTab.size', { size });
  });
  protected readonly mapCount = computed(() => {
    const count = this.mapPlaces();
    return count === null ? '' : t('settings.cacheTab.map.count', { count: formatted(count) });
  });
  /** Whether the map's cache can be deleted: it keeps places, or the list of Wayback's releases, which its size counts. */
  protected readonly canDeleteMap = computed(() => (this.mapPlaces() ?? 0) > 0 || (this.mapBytes() ?? 0) > 0);

  constructor() {
    void this.measurePhotoDataCache();
    void this.measureMapCache();
  }

  private async measurePhotoDataCache(): Promise<void> {
    try {
      this.photoDataBytes.set(await bridge().photoDataCache.size());
      this.photoDataSizeUnavailable.set(false);
    } catch (error) {
      Logger.error('Failed to measure the photo data cache.', error);
      this.photoDataBytes.set(null);
      this.photoDataSizeUnavailable.set(true);
    }
  }

  /**
   * Counts the places of the map's cache, which the cache knows, then measures what the cache holds, which it reads
   * (WaybackDateCache.size()).
   */
  private async measureMapCache(): Promise<void> {
    const measuring = ++this.mapMeasurings;
    const places = await this.waybackDateCache.count();
    if (measuring === this.mapMeasurings)
      this.mapPlaces.set(places);
    const bytes = await this.waybackDateCache.size();
    if (measuring === this.mapMeasurings)
      this.mapBytes.set(bytes);
  }

  /** Once the user confirms, deletes what was read of the photos, which their folders read again when they open. */
  public async deletePhotoDataCache(): Promise<void> {
    const isOkPressed = await this.confirmDialogService.confirm(t('settings.cacheTab.photoData.confirmDelete'));
    if (!isOkPressed)
      return;
    Logger.info('Delete the photo data cache.');
    try {
      await bridge().photoDataCache.delete();
    } catch (error) {
      Logger.error('Failed to delete the photo data cache.', error);
    }
    await this.measurePhotoDataCache();
  }

  /** Once the user confirms, forgets the dates of the map's imagery, which the map asks Wayback for again. */
  public async deleteMapCache(): Promise<void> {
    const isOkPressed = await this.confirmDialogService.confirm(t('settings.cacheTab.map.confirmDelete'));
    if (!isOkPressed)
      return;
    Logger.info('Delete the map cache.');
    await this.waybackDateCache.clear();
    await this.measureMapCache();
  }

  /**
   * Once the user confirms, deletes the map's cache and the photos', then has the main process delete the thumbnails'
   * and restart.
   */
  public async deleteAllCaches(): Promise<void> {
    const isOkPressed = await this.confirmDialogService.confirm(t('settings.cacheTab.all.confirmDelete'));
    if (!isOkPressed)
      return;
    Logger.info('Delete all caches, which restarts the application.');
    await this.waybackDateCache.clear();
    await bridge().photoDataCache.delete().catch(error => Logger.error('Failed to delete the photo data cache.', error));
    // The main process empties the thumbnails' cache, then restarts the app, which ends this page.
    bridge().thumbnailCache.deleteAndRestart()
      .catch(error => Logger.error('Failed to delete the thumbnail cache.', error));
  }
}
