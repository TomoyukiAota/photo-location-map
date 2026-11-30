import { inject, InjectionToken, Service } from '@angular/core';
import { leafletMapLogger as logger } from '../leaflet-map-logger';
import type { KnownVersions, WaybackRelease, WaybackVersion } from './wayback';

/** The most places whose versions WaybackDateCache keeps, 0.3 to 1 KB each for their 12 to 40 versions. */
export const maxCachedPlaces = 100_000;

/** How long the list of Wayback's releases is used before it is fetched again: Esri publishes one every few weeks. */
export const cachedReleasesLifetimeMs = 24 * 60 * 60 * 1000;

/** The versions at a place, as WaybackDateCache keeps them. */
export interface CachedPlace {
  /** The key of the place in MapDateService: its zoom, and the sixteenth of the map's tile. */
  readonly key: string;
  /** The number of the newest release when the versions were looked up. */
  readonly newestRelease: number;
  /** For each version, newest first: the number of its release, and when its imagery was taken, or null. */
  readonly versions: ReadonlyArray<readonly [number, string | null]>;
  /** When the place was last looked at, in milliseconds since 1970. */
  readonly seenAt: number;
}

/** The list of Wayback's releases, as WaybackDateCache keeps it. */
export interface CachedReleases {
  readonly releases: readonly WaybackRelease[];
  /** When it was fetched, in milliseconds since 1970. */
  readonly fetchedAt: number;
}

/** Where WaybackDateCache keeps what it keeps: IndexedDB, or a double in the unit tests. */
export interface WaybackDateStore {
  releases(): Promise<CachedReleases | undefined>;
  saveReleases(releases: CachedReleases): Promise<void>;
  place(key: string): Promise<CachedPlace | undefined>;
  savePlace(place: CachedPlace): Promise<void>;
  /** Up to `count` places, in the order of their keys: after the place of `after`, or from the first without it. */
  placesAfter(after: string | undefined, count: number): Promise<CachedPlace[]>;
  /** How many places are kept. */
  count(): Promise<number>;
  /** Removes the `count` places that were looked at longest ago. */
  removeOldest(count: number): Promise<void>;
  /** Removes every place, and the list of the releases. */
  clear(): Promise<void>;
}

/** Opens the store of WaybackDateCache, or gives null where there is no IndexedDB, as in the unit tests' jsdom. */
export const openWaybackDateStore = new InjectionToken<() => Promise<WaybackDateStore | null>>('openWaybackDateStore', {
  factory: () => openIndexedDbWaybackDateStore,
});

/** What WaybackDateCache keeps of a place: whether it keeps the place, and its versions if they fit the releases. */
export interface KeptPlace {
  readonly kept: boolean;
  readonly known?: KnownVersions;
}

/**
 * What Wayback answered, kept on the computer, so that a place looked at before shows when its imagery was taken at
 * once, after a restart too: the list of the releases for a day, and the versions at up to `maxPlaces` places, those
 * looked at longest ago going first.
 * TL;DR: In the page's IndexedDB. What a release answers never changes, so the versions kept at a place stay right as
 * Esri publishes releases: MapDateService asks about the newer releases only (versionsAt() in wayback.ts).
 * Details:
 * - Not in the folder of the cache of the thumbnails, which the app empties at its start of what is not the thumbnail
 *   of a photo that is there (removeInvalidThumbnailCache()).
 * - The places are counted when the store is first used, and counted on as they are added; those looked at longest
 *   ago are removed while there are more than `maxPlaces`.
 * - Where the store fails, as when the disk is full, the cache logs it and keeps nothing more until a restart: the map
 *   asks Wayback as it does without the cache.
 */
@Service()
export class WaybackDateCache {
  /** The most places kept: `maxCachedPlaces`, unless a test keeps fewer. */
  public maxPlaces = maxCachedPlaces;
  /** How many places size() reads at once, 0.3 to 1 MB of them, unless a test reads fewer. */
  public placesMeasuredAtOnce = 1000;
  private readonly open = inject(openWaybackDateStore);
  private store: Promise<WaybackDateStore | null> | null = null;
  private placeCount = 0;

  /** The list of the releases, if it was fetched less than `cachedReleasesLifetimeMs` ago. */
  public async releases(now = Date.now()): Promise<WaybackRelease[] | undefined> {
    const cached = await this.use(store => store.releases());
    if (!cached || !(cached.fetchedAt <= now && now - cached.fetchedAt < cachedReleasesLifetimeMs))
      return undefined;
    return [...cached.releases];
  }

  public async saveReleases(releases: readonly WaybackRelease[], now = Date.now()): Promise<void> {
    await this.use(store => store.saveReleases({ releases, fetchedAt: now }));
  }

  /**
   * What is kept of the place of `key`: its versions, by the releases of `releases`, unless one of them is no longer
   * in the list.
   */
  public async place(key: string, releases: readonly WaybackRelease[]): Promise<KeptPlace> {
    const cached = await this.use(store => store.place(key));
    if (!cached)
      return { kept: false };
    const byNumber = new Map(releases.map(release => [release.number, release]));
    if (!byNumber.has(cached.newestRelease))
      return { kept: true };
    const versions: WaybackVersion[] = [];
    for (const [number, captureDate] of cached.versions) {
      const release = byNumber.get(number);
      if (!release)
        return { kept: true };
      versions.push({ release, captureDate });
    }
    return { kept: true, known: { newestRelease: cached.newestRelease, versions } };
  }

  /** Keeps the versions at the place of `key`, looked at `now`, which `kept` tells whether it was kept before. */
  public async savePlace(key: string, newestRelease: number, versions: readonly WaybackVersion[], kept: boolean,
                         now = Date.now()): Promise<void> {
    await this.use(async store => {
      await store.savePlace({
        key,
        newestRelease,
        versions: versions.map(version => [version.release.number, version.captureDate] as const),
        seenAt: now,
      });
      if (kept)
        return;
      this.placeCount++;
      await this.removeOldestBeyondMax(store);
    });
  }

  /** How many places are kept. */
  public async count(): Promise<number> {
    return (await this.use(async () => this.placeCount)) ?? 0;
  }

  /**
   * The size of what is kept, in bytes: the places and the list of the releases, as JSON, whose characters are all
   * ASCII, a byte each. The places are read `placesMeasuredAtOnce` at a time.
   * TL;DR: The size of what the cache holds, which deleting it takes to 0, rather than the size on disk of its database,
   * which is not told apart from the origin's other databases, and follows what was written rather than what is kept.
   * Details: as seen in Electron 45.3.2 (Chromium 156), in a profile of its own, with places of 12 to 40 versions:
   * - Chromium keeps the IndexedDB of an origin in one LevelDB, which the databases that mixpanel-browser opens share
   *   (mixpanelBrowserDb and mixpanelFlagsDb). navigator.storage.estimate() gives the size of all of them as Chromium
   *   last counted it: 56 MB once the 100,000 places below were deleted, while their files had come down to 32 MB, after
   *   a reload of the page too.
   * - LevelDB adds each write to its files, and frees the room of what was rewritten or deleted only when it compacts
   *   them, when it chooses: 30 places and the list of the releases, 47 KB as JSON, took 65 KB on disk, 1.1 MB once each
   *   place was saved 20 times more, as one looked at again is, and 1.3 MB once they were deleted. 100,000 places, 60 MB
   *   as JSON, took 18 MB, and 65 MB once deleted, then 32 MB 10 s later.
   * - Reading the 100,000 places and measuring them took 1.1 s on an Apple M5, while the Cache tab says that it is
   *   calculating.
   */
  public async size(): Promise<number> {
    return (await this.use(async store => {
      const releases = await store.releases();
      let bytes = releases ? jsonSize(releases) : 0;
      let after: string | undefined;
      for (;;) {
        const places = await store.placesAfter(after, this.placesMeasuredAtOnce);
        for (const place of places)
          bytes += jsonSize(place);
        if (places.length < this.placesMeasuredAtOnce)
          return bytes;
        after = places[places.length - 1].key;
      }
    })) ?? 0;
  }

  /** Forgets every place and the list of the releases. */
  public async clear(): Promise<void> {
    await this.use(async store => {
      await store.clear();
      this.placeCount = 0;
    });
  }

  /** Runs `action` with the store, or does nothing where there is none, or it has failed. */
  private async use<T>(action: (store: WaybackDateStore) => Promise<T>): Promise<T | undefined> {
    this.store ??= this.open()
      .then(async store => {
        if (store) {
          this.placeCount = await store.count();
          await this.removeOldestBeyondMax(store);
        }
        return store;
      })
      .catch(error => this.failed(error));
    const store = await this.store;
    if (!store)
      return undefined;
    try {
      return await action(store);
    } catch (error) {
      await this.failed(error);
      return undefined;
    }
  }

  private async removeOldestBeyondMax(store: WaybackDateStore): Promise<void> {
    if (this.placeCount <= this.maxPlaces)
      return;
    await store.removeOldest(this.placeCount - this.maxPlaces);
    this.placeCount = this.maxPlaces;
  }

  private async failed(error: unknown): Promise<null> {
    logger.errorNotRecorded('Failed to use the cache of the dates of Wayback\'s imagery, which keeps nothing more until a restart', error);
    this.store = Promise.resolve(null);
    return null;
  }
}

/** The length of `value` as JSON: its size in bytes, as its characters are all ASCII. */
function jsonSize(value: unknown): number {
  return JSON.stringify(value).length;
}

const databaseName = 'plm-wayback-dates';
const placeStore = 'places';
const releaseStore = 'releases';
/** The key of the list of the releases, the only entry of its store. */
const releaseKey = 'list';

function result<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function completion(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error);
    transaction.onabort = () => reject(transaction.error);
  });
}

/** The store of WaybackDateCache in the page's IndexedDB, or null where the page has no IndexedDB. */
async function openIndexedDbWaybackDateStore(): Promise<WaybackDateStore | null> {
  if (typeof indexedDB === 'undefined')
    return null;
  const opening = indexedDB.open(databaseName, 1);
  opening.onupgradeneeded = () => {
    const database = opening.result;
    database.createObjectStore(placeStore, { keyPath: 'key' }).createIndex('seenAt', 'seenAt');
    database.createObjectStore(releaseStore);
  };
  const database = await result(opening);
  const write = async (stores: string[], action: (transaction: IDBTransaction) => void) => {
    const transaction = database.transaction(stores, 'readwrite');
    action(transaction);
    await completion(transaction);
  };
  return {
    releases: () => result(database.transaction(releaseStore).objectStore(releaseStore).get(releaseKey)),
    saveReleases: releases => write([releaseStore], transaction => transaction.objectStore(releaseStore).put(releases, releaseKey)),
    place: key => result(database.transaction(placeStore).objectStore(placeStore).get(key)),
    savePlace: place => write([placeStore], transaction => transaction.objectStore(placeStore).put(place)),
    placesAfter: (after, count) => result(database.transaction(placeStore).objectStore(placeStore)
      .getAll(after === undefined ? null : IDBKeyRange.lowerBound(after, true), count)),
    count: () => result(database.transaction(placeStore).objectStore(placeStore).count()),
    removeOldest: count => write([placeStore], transaction => {
      let left = count;
      const cursor = transaction.objectStore(placeStore).index('seenAt').openCursor();
      cursor.onsuccess = () => {
        if (!cursor.result || left <= 0)
          return;
        cursor.result.delete();
        left--;
        cursor.result.continue();
      };
    }),
    clear: () => write([placeStore, releaseStore], transaction => {
      transaction.objectStore(placeStore).clear();
      transaction.objectStore(releaseStore).clear();
    }),
  };
}
