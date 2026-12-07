// Measures what the tiles of a cluster's popup cost: the popup of a cluster that cannot be split, as its photos were
// taken at one place, has a tile, and so a viewer (src/app/photo-info-viewer/), for each of them, thousands for a large
// cluster, all at once. The time to open the popup, the time to choose a tile and the popup's memory tell what a
// change to the tiles costs. See test/performance/README.md.
//
//   node test/performance/cluster-tiles.mjs --app <label>=<build> [--app <label>=<build> ...] [--photos 2000] [--trials 5]
//
// <build> is a packaged app's executable, "checkout" for this checkout's build (dist/ and out/app/), or the folder of
// another checkout with its own build and node_modules, such as a git worktree of the commit before a change.
// Prints one JSON line for each trial, then the median of each figure for each build.
import { constants } from 'node:fs';
import { copyFile, mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { close, dismissWelcome, launch, newProfile, removeProfile, root, stubFolderPicker, waitForUsable } from './lib/app.mjs';

const { values } = parseArgs({ options: {
  app: { type: 'string', multiple: true },
  photos: { type: 'string', default: '2000' },
  trials: { type: 'string', default: '5' },
} });
if (!values.app?.length) throw new Error('Give at least one --app <label>=<build>.');
const photoCount = Number(values.photos);
const trials = Number(values.trials);
if (!Number.isInteger(photoCount) || photoCount < 2) throw new Error(`--photos must be a whole number of at least 2, not ${values.photos}.`);
if (!Number.isInteger(trials) || trials < 1) throw new Error(`--trials must be a whole number of at least 1, not ${values.trials}.`);

const builds = [];
for (const entry of values.app) {
  const [label, ...rest] = entry.split('=');
  const build = rest.join('=');
  // Without a build, the working directory would be taken for one.
  if (!label || !build) throw new Error(`--app takes <label>=<build>, not ${entry}.`);
  if (build === 'checkout') {
    builds.push({ label, target: {} });
    continue;
  }
  // Resolved, so that a bundle is known by its name with a slash after it too.
  const resolved = path.resolve(build);
  const isFolder = await stat(resolved).then(found => found.isDirectory(), error => {
    if (error.code !== 'ENOENT') throw error;
    throw new Error(`--app ${entry}: there is nothing at ${resolved}. Give an executable, "checkout" or the folder of a checkout.`);
  });
  if (isFolder && resolved.endsWith('.app'))
    throw new Error(`--app ${entry}: give the executable inside the bundle, ${path.join(resolved, 'Contents/MacOS/<name>')}.`);
  builds.push({ label, target: isFolder ? { checkout: resolved } : { executable: resolved } });
}

/**
 * Fills the folder: copies of one JPEG of the fixtures, which has a thumbnail, a shooting time and a location, so that
 * all of them are one cluster, which no zoom splits. Copied as clones where the file system can (APFS), which takes no
 * space; elsewhere the copies are written out.
 */
async function fillFolder() {
  const photo = path.join(root, 'test/test-resources/actual-photos/Kobe/IMG_4676.JPG');
  for (let index = 1; index <= photoCount; index++)
    await copyFile(photo, path.join(folder, `IMG_${String(index).padStart(6, '0')}.JPG`), constants.COPYFILE_FICLONE);
}
/** The folder of photos, a temporary one, which is made and removed around the trials. */
let folder;

const median = numbers => [...numbers].sort((a, b) => a - b)[Math.floor(numbers.length / 2)];

/** One trial of a build: its figures, in milliseconds, megabytes and counts. */
async function measure(build) {
  const profile = await newProfile();
  const { app, page } = await launch({ target: build.target, profile });
  try {
    await waitForUsable(page);
    await dismissWelcome(page);
    const session = await page.context().newCDPSession(page);
    await session.send('Performance.enable');
    /** The page's JavaScript heap after a garbage collection, and its nodes and event listeners. */
    const memory = async () => {
      for (let turn = 0; turn < 3; turn++) {
        await session.send('HeapProfiler.collectGarbage');
        await page.waitForTimeout(300);
      }
      const { metrics } = await session.send('Performance.getMetrics');
      const metric = name => metrics.find(each => each.name === name)?.value;
      return { heapMb: metric('JSHeapUsedSize') / 1048576, nodes: metric('Nodes'), listeners: metric('JSEventListeners') };
    };

    await stubFolderPicker(app, folder);
    await page.locator('.open-folder-button button').click();
    await page.locator('.marker-cluster').first().waitFor({ timeout: 300000 });
    await page.locator('app-loading-folder-dialog').waitFor({ state: 'detached', timeout: 300000 });
    await page.waitForTimeout(4000);
    const beforePopup = await memory();

    // From the click on the cluster to the frame after the popup has all its tiles. The click is the element's own
    // event, as the controls at the map's edge can lie over the cluster in a small window.
    const openMs = await page.evaluate(count => new Promise((resolve, reject) => {
      const start = performance.now();
      const check = () => {
        if (document.querySelectorAll('.leaflet-popup .photo-cluster-viewer-tile').length === count)
          requestAnimationFrame(() => resolve(Math.round(performance.now() - start)));
        else if (performance.now() - start > 120000)
          reject(new Error(`The popup did not have ${count} tiles within 2 minutes.`));
        else
          requestAnimationFrame(check);
      };
      document.querySelector('.marker-cluster').dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, view: window }));
      check();
    }), photoCount);
    await page.waitForTimeout(5000);
    const withPopup = await memory();

    /**
     * From a click on the tile after the chosen one, or from Right on the chosen one, to the frame after that tile is
     * shown chosen: what every other tile costs a change of the choice.
     */
    const chooseNext = how => page.evaluate(how => new Promise((resolve, reject) => {
      const tiles = [...document.querySelectorAll('.leaflet-popup .photo-cluster-viewer-tile')];
      const index = tiles.findIndex(tile => tile.classList.contains('selected-tile'));
      const next = tiles[index + 1];
      const start = performance.now();
      const check = () => {
        if (next.classList.contains('selected-tile'))
          requestAnimationFrame(() => resolve(Math.round((performance.now() - start) * 10) / 10));
        else if (performance.now() - start > 30000)
          reject(new Error('The next tile was not chosen within 30 seconds.'));
        else
          requestAnimationFrame(check);
      };
      if (how === 'click') {
        next.click();
      } else {
        tiles[index].focus({ preventScroll: true });
        tiles[index].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }));
      }
      check();
    }), how);
    const clickMs = [];
    for (let turn = 0; turn < 6; turn++) {
      clickMs.push(await chooseNext('click'));
      await page.waitForTimeout(800);
    }
    // A build before 2026-12-07 has no keys for the tiles.
    const takesKeys = await page.evaluate(() => document.querySelector('.leaflet-popup [role="listbox"]') !== null);
    const keyMs = [];
    for (let turn = 0; takesKeys && turn < 6; turn++) {
      keyMs.push(await chooseNext('key'));
      await page.waitForTimeout(800);
    }

    const round = (value, places) => Math.round(value * 10 ** places) / 10 ** places;
    return { openMs, clickMs: median(clickMs), keyMs: takesKeys ? median(keyMs) : null,
      popupHeapMb: round(withPopup.heapMb - beforePopup.heapMb, 2), popupNodes: withPopup.nodes - beforePopup.nodes,
      popupListeners: withPopup.listeners - beforePopup.listeners, heapMb: round(withPopup.heapMb, 2), nodes: withPopup.nodes,
      listeners: withPopup.listeners };
  } finally {
    await close(app);
    await removeProfile(profile);
  }
}

const results = Object.fromEntries(builds.map(build => [build.label, []]));
try {
  folder = await mkdtemp(path.join(tmpdir(), 'plm-cluster-tiles-'));
  await fillFolder();
  for (let trial = 0; trial < trials; trial++) {
    // Each round runs the builds in the opposite order of the round before.
    for (const build of trial % 2 === 0 ? builds : [...builds].reverse()) {
      const figures = await measure(build);
      results[build.label].push(figures);
      console.log(JSON.stringify({ build: build.label, photos: photoCount, trial: trial + 1, ...figures }));
    }
  }
} finally {
  if (folder) await rm(folder, { recursive: true, force: true });
}

console.log(`\nMedians of ${trials} trials with ${photoCount} photos:`);
console.table(Object.fromEntries(Object.entries(results).map(([label, figures]) =>
  [label, Object.fromEntries(Object.keys(figures[0]).map(name =>
    [name, figures[0][name] === null ? null : median(figures.map(each => each[name]))]))])));
