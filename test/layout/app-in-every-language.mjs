// Opens the application in every language and reports where the layout does not hold for a language's texts.
// See README.md in this folder. Build the application first (npm run build:dev or build:prod), then:
//
//   node test/layout/app-in-every-language.mjs [--languages=de,fi] [--pictures] [--output=<folder>]
//
// For each language, on an empty profile of a computer in that language, it goes through the screens that show
// texts: the Language dialog, the Welcome dialog, the hint over the window while files are dragged over it, the
// question that a dropped folder asks, the home view without and
// with a folder of photos (in a window of 1200x800 and of 800x600), a photo's popup with its menu and the menu's submenus, the tree's menu, that of a photo's row with its submenus, the rows that the tree keeps at its top with the menu of one of them, the Sort menu and its info dialog, the
// chart's menu, its message for a duration that it cannot show and its button for the photos within a zoom, the date of
// the map's layer of a past date and while its dates load, a region on the map, the tabs of the Settings dialog with the choices of the clock's
// field, the note on the thumbnails' sizes and the Thumbnails tab in a window of 800x600, the question before a restart, the About box, the status bar while the thumbnails of HEIF files are made, the
// dialog of the thumbnails that failed, the dialog of a folder without location data, the dialog of the search for
// faces, while it looks and when it found none, and the pictures that stand in for a thumbnail that the app cannot show
// and for one that is being made, with their texts, in a photo's row of the tree, in its popup, and in the tiles of a
// cluster's popup with the photo chosen in it.
//
// In each screen it finds the texts that are cut, the texts that reach outside their dialog or the window, to a side
// or in height, the texts of buttons, tabs, menu items, labels and headings that are on more than one line, and the
// boxes that scroll; and the text under the picture that stands in for a thumbnail, which CSS draws, outside the
// thumbnail's box, and on more than one line. It prints what a language has and English does not have in the same
// screen, a text on more lines than the English one among it, and what English itself has, and writes everything to
// measurements.json in the output folder. With --pictures, it also writes a picture of each screen in each language,
// <screen>-<code>.png, which contact-sheets.mjs puts side by side.
//
// The windows are kept off the screen as in the e2e suite (test/e2e/README.md): hidden on macOS, transparent on
// Windows, and shown on Linux.
import { createRequire } from 'node:module';
import { cp, copyFile, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { answerDatedLayers } from '../test-util/dated-layer-answers.mjs';
import { jpegWithoutExifThumbnail } from '../test-util/jpeg-without-exif-thumbnail.mjs';
import { tiffWithDirectoriesAfterPixels } from '../test-util/tiff-with-directories-after-pixels.mjs';

const root = path.resolve(import.meta.dirname, '../..');
const option = name => process.argv.slice(2).find(argument => argument.startsWith(`--${name}=`))?.slice(name.length + 3);
const pictures = process.argv.includes('--pictures');
const only = option('languages')?.split(',');
const output = path.resolve(option('output') ?? path.join(tmpdir(), 'plm-layout-app'));
const require = createRequire(import.meta.url);
const { _electron } = require('playwright');
const locales = path.join(root, 'src-shared/i18n/locales');
// English first: what it has is what the other languages are compared with.
const codes = ['en', ...(await readdir(locales)).filter(file => file.endsWith('.json')).map(file => file.slice(0, -5)).filter(code => code !== 'en').sort()]
  .filter(code => !only || code === 'en' || only.includes(code));
await mkdir(output, { recursive: true });

// The folders that the application opens: photos with location data and a HEIF file, whose thumbnail is made; two
// HEIF files that cannot be read, with a photo that has location data; and a photo without location data.
const folders = await mkdtemp(path.join(tmpdir(), 'plm-layout-folders-'));
const photos = path.join(folders, 'Photos');
await cp(path.join(root, 'test/test-resources/actual-photos'), photos, { recursive: true });
await copyFile(path.join(root, 'test/e2e/fixtures/demo.heic'), path.join(photos, 'demo.heic'));
const broken = path.join(folders, 'Broken');
await mkdir(broken);
for (const name of ['A broken.HEIC', 'B broken.HEIC'])
  await copyFile(path.join(root, 'test/test-resources/unsupported-files/Invalid Photo.JPG'), path.join(broken, name));
await copyFile(path.join(root, 'test/test-resources/actual-photos/Kobe/IMG_4676.JPG'), path.join(broken, 'Kobe.JPG'));
// Many HEIF files, whose thumbnails take long enough to be made for the status bar to be measured while it offers the
// fast thumbnails.
const generating = path.join(folders, 'Generating');
await mkdir(generating);
for (let index = 1; index <= 20; index++)
  await copyFile(path.join(root, 'test/e2e/fixtures/demo.heic'), path.join(generating, `demo ${index}.heic`));
await copyFile(path.join(root, 'test/test-resources/actual-photos/Kobe/IMG_4676.JPG'), path.join(generating, 'Kobe.JPG'));
const nowhere = path.join(folders, 'Nowhere');
await mkdir(nowhere);
await copyFile(path.join(root, 'test/test-resources/unsupported-files/Invalid Photo.JPG'), path.join(nowhere, 'Invalid Photo.JPG'));
// A photo with a face, and a HEIF file of its own, whose thumbnail the search for faces waits for, which keeps its
// dialog open while it is measured.
const faces = path.join(folders, 'Faces');
await mkdir(faces);
await copyFile(path.join(root, 'test/e2e/fixtures/faces/astronaut-portrait.jpg'), path.join(faces, 'portrait.jpg'));
await copyFile(path.join(root, 'test/e2e/fixtures/demo.heic'), path.join(faces, 'faces.heic'));
// Photos of which the app can show no thumbnail, as in the e2e case of the picture that says so: TIFF files that hold
// none and whose image is in JPEG 2000, which the app does not decode. Two taken at one place, which the map puts in a
// cluster, and one far from them, which has a marker and a popup of its own.
const kobe = [34.688075, 135.195861];
const goldCoast = [-28.002, 153.431];
const noThumbnails = path.join(folders, 'No thumbnail');
await mkdir(noThumbnails);
for (const [name, [latitude, longitude], minute] of [['Scan 1.tif', kobe, '30'], ['Scan 2.tif', kobe, '31'], ['Scan 3.tif', goldCoast, '32']])
  await writeFile(path.join(noThumbnails, name), tiffWithDirectoriesAfterPixels(latitude, longitude, `2024:04:01 09:${minute}:00`, { compression: 34712 }));
// Photos whose thumbnails the page makes, as their EXIF data hold none, and keep their locations: two from Kobe, in a
// cluster, and one from the Gold Coast. The step of the picture that says that a thumbnail is being made holds them.
const madeThumbnails = path.join(folders, 'Thumbnails to make');
await mkdir(madeThumbnails);
const kobeWithoutThumbnail = jpegWithoutExifThumbnail(await readFile(path.join(photos, 'Kobe/IMG_4676.JPG')));
for (const name of ['Kobe 1.JPG', 'Kobe 2.JPG']) await writeFile(path.join(madeThumbnails, name), kobeWithoutThumbnail);
await writeFile(path.join(madeThumbnails, 'Gold Coast.JPG'), jpegWithoutExifThumbnail(await readFile(path.join(photos, 'Gold Coast/IMG_1579.JPG'))));

/**
 * What is wrong with the texts within the elements of `selector`, in the page: those that an element around them
 * cuts, those that reach outside `within` (the dialog, the map; the window otherwise), those of a button, a tab, a
 * menu item, a label or a heading that are on more than one line, and the boxes that scroll; and the text under the
 * picture that stands in for a thumbnail, outside the thumbnail's box or on more than one line, with the sizes of the
 * text, its box and its picture in `indicators`.
 */
const measure = ([selector, within]) => {
  const found = { cut: [], outside: [], lines: [], scrolls: [] };
  const nameOf = element => `${element.tagName.toLowerCase()}${typeof element.className === 'string' && element.className.trim()
    ? '.' + element.className.trim().split(/\s+/).slice(0, 2).join('.') : ''}`;
  const labels = 'button, [mat-menu-item], .mat-mdc-menu-item, mat-list-item, th, label, mat-label, mat-option, .mat-mdc-select-value,'
    + ' mat-checkbox, .setting-title, .dialog-header, .settings-dialog-header, .language-dialog-title, option, select,'
    + ' .photo-info-viewer-more-options-menu-item, .plm-leaflet-map-region-info-text, .date-unknown-photos-count';
  // What scrolls by design, whatever the language: the map, the lists of languages and of files, the tree.
  const scrollsByDesign = '.leaflet-container, cdk-virtual-scroll-viewport, .language-list, mat-tree, #home-sidebar-lower-pane';
  const boundsElement = within ? document.querySelector(within) : null;
  const bounds = boundsElement ? boundsElement.getBoundingClientRect()
    : { left: 0, right: window.innerWidth, top: 0, bottom: window.innerHeight };
  const range = document.createRange();
  for (const root of document.querySelectorAll(selector)) {
    for (const box of [root, ...root.querySelectorAll('*')]) {
      if (box.closest(scrollsByDesign)) continue;
      const style = getComputedStyle(box);
      if (['auto', 'scroll'].includes(style.overflowX) && box.scrollWidth > box.clientWidth + 1)
        found.scrolls.push(`${nameOf(box)} sideways: ${box.scrollWidth - box.clientWidth}px`);
      if (['auto', 'scroll'].includes(style.overflowY) && box.scrollHeight > box.clientHeight + 1)
        found.scrolls.push(`${nameOf(box)} in height: ${box.scrollHeight - box.clientHeight}px`);
    }
    // TL;DR: The text under the picture that stands in for a thumbnail that is being made, or for one that the app
    // cannot show, is the ::after of the thumbnail's box (photo-info-viewer.component.scss), which no text node holds:
    // it is measured by its box, which lets out what does not fit.
    // Details:
    // - Its lines are its height over its line's, as getComputedStyle gives the size that it is drawn at.
    // - What of it leaves the box is in the box's scroll sizes, as its overflow is visible: a word longer than a line,
    //   past the line's end in the direction of the text, or more lines than the box has room for, below it. The
    //   picture's row gives way to the text first, so that the picture shrinks before the text leaves the box: the
    //   picture's size is in `indicators`.
    const thumbnailBox = '.photo-info-viewer-thumbnail-container';
    for (const box of [...(root.matches(thumbnailBox) ? [root] : []), ...root.querySelectorAll(thumbnailBox)]) {
      const after = getComputedStyle(box, '::after');
      // The first string of `content`, as CSS writes it, with a backslash before a quote, a backslash and the code of
      // a line break (src/app/shared/css-string.ts).
      const string = /^"((?:[^"\\]|\\[\s\S])*)"/.exec(after.content)?.[1];
      if (!string || after.display === 'none' || after.visibility === 'hidden' || box.getClientRects().length === 0) continue;
      const text = string.replace(/\\([\da-f]{1,6}) ?|\\([\s\S])/gi, (_, code, character) => code ? String.fromCodePoint(parseInt(code, 16)) : character);
      const place = box.closest('[data-place]')?.getAttribute('data-place');
      const shown = `${nameOf(box)}::after in ${place} “${text.length > 50 ? text.slice(0, 50) + '…' : text}”`;
      const lines = Math.round(parseFloat(after.height) / parseFloat(after.lineHeight));
      const past = { side: box.scrollWidth - box.clientWidth, below: box.scrollHeight - box.clientHeight };
      const boxStyle = getComputedStyle(box);
      for (const [where, overflow, length] of [['side', boxStyle.overflowX, past.side], ['below', boxStyle.overflowY, past.below]]) {
        if (length <= 1) continue;
        if (overflow === 'visible') found.outside.push(`${shown} ${where === 'side' ? 'past the side of' : 'below'} its box: ${length}px`);
        else found.cut.push(`${shown} by its box (${overflow}${where === 'below' ? ', in height' : ''}): ${length}px`);
      }
      if (lines > 1) found.lines.push(`${shown}: ${lines} lines`);
      const picture = box.querySelector(':scope > img')?.getBoundingClientRect();
      // Sizes as [width, height], in pixels.
      (found.indicators ??= []).push({ place, text, lines, box: [box.clientWidth, box.clientHeight],
        textBox: [parseFloat(after.width), parseFloat(after.height)].map(Math.round),
        picture: picture && [picture.width, picture.height].map(Math.round), past: [past.side, past.below] });
    }
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const text = node.textContent.trim();
      const element = node.parentElement;
      if (!text || !element) continue;
      const style = getComputedStyle(element);
      if (style.visibility === 'hidden' || style.display === 'none' || element.closest('[hidden], .cdk-visually-hidden, .leaflet-tile-pane, canvas, mat-icon')) continue;
      range.selectNodeContents(node);
      const rects = [...range.getClientRects()].filter(rect => rect.width > 0 && rect.height > 0);
      if (rects.length === 0) continue;
      const left = Math.min(...rects.map(rect => rect.left));
      const right = Math.max(...rects.map(rect => rect.right));
      const top = Math.min(...rects.map(rect => rect.top));
      const bottom = Math.max(...rects.map(rect => rect.bottom));
      const shown = `${nameOf(element)} “${text.length > 50 ? text.slice(0, 50) + '…' : text}”`;
      // Cut by an element around it that hides or scrolls what does not fit. An inline element hides nothing.
      // The same elements say what is left to be seen of the text in height, for "outside": what is within each
      // of those that hide or scroll in height, wherever that element itself is.
      let seenTop = top;
      let seenBottom = bottom;
      let cut = false;
      for (let around = element; around && around !== document.body; around = around.parentElement) {
        const aroundStyle = getComputedStyle(around);
        if (aroundStyle.display === 'inline' || aroundStyle.display === 'contents') continue;
        const box = around.getBoundingClientRect();
        const inner = { left: box.left + parseFloat(aroundStyle.borderLeftWidth), right: box.right - parseFloat(aroundStyle.borderRightWidth),
          top: box.top + parseFloat(aroundStyle.borderTopWidth), bottom: box.bottom - parseFloat(aroundStyle.borderBottomWidth) };
        if (aroundStyle.overflowY !== 'visible') {
          seenTop = Math.max(seenTop, inner.top);
          seenBottom = Math.min(seenBottom, inner.bottom);
        }
        // What is shown in the top layer, as a menu or the choices of a field, is cut by nothing around it.
        if (around.matches(':popover-open') || aroundStyle.position === 'fixed') break;
        if (cut) continue;
        if (aroundStyle.overflowX !== 'visible' && (right > inner.right + 1 || left < inner.left - 1)) {
          found.cut.push(`${shown} by ${nameOf(around)} (${aroundStyle.overflowX}): ${Math.round(Math.max(right - inner.right, inner.left - left))}px`);
          cut = true;
        } else if (!['visible', 'auto', 'scroll'].includes(aroundStyle.overflowY) && (bottom > inner.bottom + 2 || top < inner.top - 2)) {
          found.cut.push(`${shown} by ${nameOf(around)} (${aroundStyle.overflowY}, in height): ${Math.round(Math.max(bottom - inner.bottom, inner.top - top))}px`);
          cut = true;
        }
      }
      if (right > Math.min(window.innerWidth, bounds.right) + 1 || left < Math.max(0, bounds.left) - 1)
        found.outside.push(`${shown}: ${Math.round(left)}..${Math.round(right)} of ${Math.round(bounds.left)}..${Math.round(bounds.right)}`);
      // Below or above the dialog or the window, as in a dialog that is taller than the window: what is left to be
      // seen of the text reaches there. A text that is outside to a side as well is reported for both.
      if (seenBottom > seenTop && (seenBottom > Math.min(window.innerHeight, bounds.bottom) + 2 || seenTop < Math.max(0, bounds.top) - 2))
        found.outside.push(`${shown} in height: ${Math.round(seenTop)}..${Math.round(seenBottom)} of ${Math.round(bounds.top)}..${Math.round(bounds.bottom)}`);
      const lines = new Set(rects.map(rect => Math.round(rect.top))).size;
      // The button that selects the photos within the chart's zoom is made for up to three lines (see its component).
      const linesByDesign = element.closest('app-select-photos-within-zoom') ? 3 : 1;
      if (lines > linesByDesign && element.closest(labels)) found.lines.push(`${shown}: ${lines} lines`);
    }
  }
  return found;
};

const results = {};
const failures = [];
for (const code of codes) {
  const profile = await mkdtemp(path.join(tmpdir(), 'plm-layout-profile-'));
  // The application takes PLM_TEST_SYSTEM_LANGUAGES as the operating system's languages in a test profile.
  // The page decodes no HEVC, so that the main process makes the thumbnails of the HEIF files, whose status bar is
  // measured, as on a computer without a decoder for HEVC (src/app/heif-thumbnail/).
  const env = { ...process.env, PLM_TEST_ROOT: profile, PLM_E2E: '1', PLM_TEST_HEADLESS: process.platform === 'linux' ? '0' : '1',
    PLM_TEST_SYSTEM_LANGUAGES: `${code},en-US`, PLM_TEST_HEVC_IN_PAGE: 'off' };
  for (const key of ['PLM_EM_MAIN', 'PLM_EM_RENDERER', 'ELECTRON_RUN_AS_NODE', 'NODE_OPTIONS']) delete env[key];
  const app = await _electron.launch({ executablePath: require('electron'), args: ['test/e2e/main.mjs'], cwd: root, env, timeout: 30000 });
  results[code] = {};
  try {
    const page = await app.firstWindow();
    page.setDefaultTimeout(15000);
    const mainWindow = await app.browserWindow(page);
    const resize = async (width, height) => {
      await mainWindow.evaluate((window, [width, height]) => window.setContentSize(width, height), [width, height]);
      await page.waitForFunction(width => window.innerWidth === width, width);
    };
    await resize(1200, 800);
    await page.waitForSelector('app-root app-home');
    await page.waitForFunction(() => !!window.plmInternalRenderer?.settingsDialog?.showSettingsDialog);
    await page.waitForSelector('.leaflet-pm-toolbar');
    const shownIn = await page.evaluate(() => document.documentElement.lang);
    if (shownIn !== code) failures.push(`${code}: the application is in ${shownIn}`);
    const dialog = 'mat-dialog-container';
    const openFolder = async folder => {
      await app.evaluate(({ dialog }, folder) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [folder] }); }, folder);
      await page.locator('.open-folder-button').click();
    };
    /**
     * Measures the texts within `selector`, which must stay within `within` (the dialog, for a dialog), and with
     * --pictures takes a picture of `target`, or of the window.
     */
    const screen = async (name, selector, target, within) => {
      await page.evaluate(() => document.fonts.ready);
      // The animation with which a dialog or a menu opens.
      await page.waitForTimeout(350);
      results[code][name] = await page.evaluate(measure, [selector, within ?? (selector === dialog ? dialog : null)]);
      if (!pictures) return;
      const file = path.join(output, `${name}-${code}.png`);
      if (target) await page.locator(target).first().screenshot({ path: file, scale: 'css' });
      else await page.screenshot({ path: file, scale: 'css' });
    };
    /** A step of its own: what fails in it is noted, whatever it left open is closed, and the next ones still run. */
    const step = async (name, run) => {
      try { await run(); } catch (problem) {
        failures.push(`${code} ${name}: ${String(problem.message).split('\n')[0]}`);
        for (let count = 0; count < 4 && await page.locator('.cdk-overlay-backdrop, mat-dialog-container').count(); count += 1) {
          await page.keyboard.press('Escape');
          await page.waitForTimeout(300);
        }
      }
    };
    const closeMenus = async () => {
      for (let count = 0; count < 4 && await page.locator('.mat-mdc-menu-panel').count(); count += 1) {
        await page.keyboard.press('Escape');
        await page.waitForTimeout(250);
      }
    };
    /** Waits until `selector` has stayed where it is for a quarter of a second, as the map does once it has panned. */
    const untilStill = async selector => {
      let last;
      for (let still = 0, checks = 0; still < 5; checks += 1) {
        if (checks === 100) throw new Error(`${selector} kept moving for 5 seconds`);
        await page.waitForTimeout(50);
        const box = await page.locator(selector).first().boundingBox();
        const where = box && `${Math.round(box.x)},${Math.round(box.y)}`;
        still = where && where === last ? still + 1 : 0;
        last = where;
      }
    };

    await step('language-dialog', async () => {
      await page.waitForSelector('app-language-dialog');
      await screen('language-dialog', dialog, dialog);
      await page.locator('app-language-dialog .ok-button').click();
    });
    await step('welcome', async () => {
      await page.waitForSelector('app-welcome-dialog');
      await screen('welcome', dialog, dialog);
      await page.locator('app-welcome-dialog .ok-button').click();
      await page.waitForSelector('app-welcome-dialog', { state: 'detached' });
    });
    await step('home-empty', () => screen('home-empty', 'app-root'));
    await step('drop-hint', async () => {
      // The hint over the window while files are dragged over it, then taken out of it.
      await page.evaluate(() => {
        const dataTransfer = new DataTransfer();
        dataTransfer.items.add(new File([], 'photo.jpg'));
        window.__plmLayoutDrag = dataTransfer;
        for (const type of ['dragenter', 'dragover'])
          document.body.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer }));
      });
      await page.waitForSelector('app-drop-hint');
      await screen('drop-hint', 'app-drop-hint');
      await page.evaluate(() => {
        const dataTransfer = window.__plmLayoutDrag;
        delete window.__plmLayoutDrag;
        document.body.dispatchEvent(new DragEvent('dragleave', { bubbles: true, cancelable: true, dataTransfer }));
      });
      await page.waitForSelector('app-drop-hint', { state: 'detached' });
    });
    await step('drop-question', async () => {
      // The question that a dropped folder asks, with its path below it. The drop's File has the folder's path, as
      // in a drop from the OS (dragOnWindow in test/e2e/regression.spec.mjs).
      await page.evaluate(() => document.body.append(Object.assign(document.createElement('input'),
        { type: 'file', hidden: true, id: 'plm-layout-dragged-files' })));
      const cdp = await page.context().newCDPSession(page);
      const { result } = await cdp.send('Runtime.evaluate', { expression: `document.getElementById('plm-layout-dragged-files')` });
      await cdp.send('DOM.setFileInputFiles', { objectId: result.objectId, files: [photos] });
      await cdp.detach();
      await page.evaluate(() => {
        const input = document.getElementById('plm-layout-dragged-files');
        const dataTransfer = new DataTransfer();
        dataTransfer.items.add(input.files[0]);
        input.remove();
        for (const type of ['dragenter', 'dragover', 'drop'])
          document.body.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer }));
      });
      await page.waitForSelector('app-confirm-dialog .path');
      await screen('drop-question', 'app-confirm-dialog', 'mat-dialog-container:has(app-confirm-dialog)');
      await page.locator('app-confirm-dialog .cancel-button').click();
      await page.waitForSelector('app-confirm-dialog', { state: 'detached' });
    });
    await step('home-loaded', async () => {
      await openFolder(photos);
      // The loading dialog is there for a moment only: it is measured at once, if it is caught at all.
      const loading = await page.waitForSelector('app-loading-folder-dialog', { timeout: 5000 }).catch(() => null);
      if (loading) results[code].loading = await page.evaluate(measure, [dialog, dialog]).catch(() => undefined);
      await page.waitForFunction(() => document.querySelectorAll('.plm-leaflet-map-div-icon, .marker-cluster').length > 0);
      // The status bar of the thumbnails, once they are made, with its details opened.
      const statusBar = page.locator('app-thumbnail-generation-status-bar');
      await statusBar.locator('.close-button.fade-in-close-button').waitFor({ timeout: 40000 });
      await statusBar.locator('.progress-bar-with-details').click();
      await page.waitForTimeout(400);
      await screen('home-loaded', 'app-root');
      // A small window, in which the two status bars and the sidebar have little room.
      await resize(800, 600);
      await screen('home-small', 'app-thumbnail-generation-status-bar, app-loaded-files-status-bar, app-sidebar-upper-pane');
      await resize(1200, 800);
    });
    await step('popup-menu', async () => {
      await page.locator('.plm-leaflet-map-div-icon').first().dispatchEvent('click');
      // TL;DR: The button is clicked with the mouse where it is once the map has panned, as a person clicks it.
      // Details: The menu opens below its button, or above it, where the window has room for it from where the button
      // is when it is clicked. Playwright's click of the element scrolled the map's container, which Leaflet keeps at
      // no scroll, to bring the button into view: for the click, the button was 270 px higher, at the top of the map,
      // and the menu opened below it, away from the button once Leaflet had scrolled the container back. The map also
      // pans for about a quarter of a second after the popup opens, which moves the button.
      const moreOptionsButton = '.leaflet-popup .photo-info-viewer-more-options-button';
      await untilStill(moreOptionsButton);
      const buttonBox = await page.locator(moreOptionsButton).boundingBox();
      await page.mouse.click(buttonBox.x + buttonBox.width / 2, buttonBox.y + buttonBox.height / 2);
      const menus = '.photo-info-viewer-more-options-menu';
      await page.waitForSelector(menus);
      // The menu is above the window, rather than in the popup: within the window, as its submenus are.
      await screen('popup-menu', `.leaflet-popup, ${menus}`);
      // The submenus Show, Select and Google, the first, the second and the fourth of the popup's items, which the
      // pointer opens.
      for (const [name, index] of [['popup-menu-show', 0], ['popup-menu-selection', 1], ['popup-menu-google', 3]]) {
        await page.locator(`${menus} .photo-info-viewer-more-options-menu-item`).nth(index).hover();
        await page.waitForFunction(selector => document.querySelectorAll(selector).length === 2, menus);
        await screen(name, menus);
        await page.keyboard.press('Escape');
        await page.waitForFunction(selector => document.querySelectorAll(selector).length === 1, menus);
      }
      await page.keyboard.press('Escape');
      await page.locator('.leaflet-popup-close-button').click().catch(() => {});
    });
    await step('tree-menu', async () => {
      await page.locator('mat-tree-node').nth(1).click({ button: 'right' });
      await page.waitForSelector('.mat-mdc-menu-panel');
      await screen('tree-menu', '.mat-mdc-menu-panel', '#home-left-sidebar');
      await closeMenus();
    });
    await step('tree-photo-menu', async () => {
      // The menu of a photo's row, with its submenus Show and Select, which the pointer opens.
      const photoRow = page.locator('mat-tree-node.leaf-tree-node').filter({ has: page.locator('app-photo-info-viewer') }).first();
      await photoRow.scrollIntoViewIfNeeded();
      await photoRow.click({ button: 'right' });
      const submenuItems = page.locator('.context-menu-button[aria-haspopup="menu"]');
      await submenuItems.first().waitFor();
      for (let index = 0; index < await submenuItems.count(); index++) {
        await submenuItems.nth(index).hover();
        await page.waitForFunction(() => document.querySelectorAll('.mat-mdc-menu-panel').length === 2);
        await screen(index === 0 ? 'tree-photo-menu-show' : 'tree-photo-menu-selection', '.mat-mdc-menu-panel');
        await page.keyboard.press('Escape');
        await page.waitForFunction(() => document.querySelectorAll('.mat-mdc-menu-panel').length === 1);
      }
      await closeMenus();
    });
    await step('tree-sticky-rows', async () => {
      // The rows of the folders above the rows shown, which the tree keeps at its top once it is scrolled into a folder,
      // and the menu of one of them, with Scroll to Here.
      const folderRow = name => page.locator('mat-tree mat-tree-node').filter({ has: page.getByText(name, { exact: true }) });
      const expanded = ['Apple Park', 'Gold Coast', 'Kobe', 'Unga'];
      for (const name of expanded) await folderRow(name).getByRole('button').click();
      await page.locator('mat-tree-node.leaf-tree-node').filter({ hasText: 'IMG_4676.JPG' }).evaluate(element => {
        const box = element.closest('#home-sidebar-lower-pane');
        box.scrollTop += element.getBoundingClientRect().top - box.getBoundingClientRect().top - box.clientTop;
      });
      const kept = page.locator('app-dir-tree-view-sticky-rows .sticky-row');
      await kept.nth(1).waitFor();
      await kept.nth(1).click({ button: 'right' });
      await page.waitForSelector('.mat-mdc-menu-panel');
      // The window, as the menu is over the map beside the sidebar.
      await screen('tree-sticky-rows', '.mat-mdc-menu-panel, app-dir-tree-view-sticky-rows');
      await closeMenus();
      // The tree as it was, for the steps after this one.
      await page.locator('#home-sidebar-lower-pane').evaluate(box => box.scrollTop = 0);
      for (const name of expanded) await folderRow(name).getByRole('button').click();
    });
    await step('sort-menu', async () => {
      // The menu's one item opens the Sort menu, whose second item has the button of the info dialog.
      await page.locator('.more-options-button').click();
      await page.locator('.mat-mdc-menu-panel button[mat-menu-item]').first().click();
      await page.locator('.shooting-time-label-and-info-button').waitFor();
      await screen('sort-menu', '.mat-mdc-menu-panel');
      await page.locator('.shooting-time-label-and-info-button button').click();
      const info = page.locator('app-dir-tree-view-sort-shooting-time-info');
      await info.waitFor();
      await info.locator('.dialog-body button').click();
      await info.locator('.message-details').waitFor();
      await screen('sort-info', dialog, dialog);
      await info.locator('.close-button').click();
      await info.waitFor({ state: 'detached' });
      await closeMenus();
    });
    await step('chart', async () => {
      await page.locator('app-date-time-taken-chart-config .more-options-icon').click();
      await page.waitForSelector('.more-options-menu');
      await screen('chart-menu', '.more-options-menu, app-date-time-taken-chart-config', 'app-date-time-taken-chart');
      await closeMenus();
      // Photos taken years apart cannot be shown by the second: the chart says so.
      await page.locator('app-date-time-taken-chart-config select').selectOption('second');
      await page.waitForTimeout(600);
      await screen('chart-unsupported', 'app-date-time-taken-chart', 'app-date-time-taken-chart');
      await page.locator('app-date-time-taken-chart-config select').selectOption('day');
      await page.waitForTimeout(600);
      // A zoom, by the left handle of the chart's slider, which shows the button that selects the photos within it.
      const chart = await page.locator('app-date-time-taken-chart .chart').boundingBox();
      const handle = chart.y + chart.height - 23;
      await page.mouse.move(chart.x + 94, handle);
      await page.mouse.down();
      await page.mouse.move(chart.x + 90 + (chart.width - 180) * 0.6, handle, { steps: 12 });
      await page.mouse.up();
      await page.waitForSelector('app-select-photos-within-zoom button', { timeout: 5000 });
      await screen('chart-zoom', 'app-date-time-taken-chart .sidebar', 'app-date-time-taken-chart', 'app-date-time-taken-chart');
    });
    await step('map-date', async () => {
      // The box of the date of the layer of a past date, with the servers' answers of the e2e suite: zoomed out to the
      // photos of the world, it says that the imagery has a date only closer. Its dates are held at first, to see them
      // loading.
      let answerDates;
      await answerDatedLayers(page, { held: new Promise(resolve => answerDates = resolve) });
      const chooseLayer = async name => {
        await page.locator('.leaflet-control-layers').hover();
        await page.locator('.leaflet-control-layers-base label').filter({ hasText: name }).click();
        await page.mouse.move(1, 1);
      };
      await chooseLayer('Esri World Imagery Wayback');
      await page.waitForSelector('.plm-leaflet-map-date-spinner');
      await screen('map-date-loading', '.plm-leaflet-map-date', '#home-map', '#home-map');
      answerDates();
      await page.waitForFunction(() => !!document.querySelector('.plm-leaflet-map-date-value')?.textContent.trim());
      await screen('map-date-imagery', '.plm-leaflet-map-date', '#home-map', '#home-map');
      await chooseLayer('OpenStreetMap');
    });
    await step('region', async () => {
      const map = await page.locator('#plm-leaflet-map').boundingBox();
      await page.locator('.leaflet-pm-toolbar .leaflet-pm-icon-rectangle').first().click();
      await page.mouse.click(map.x + map.width * 0.3, map.y + map.height * 0.3);
      await page.mouse.move(map.x + map.width * 0.7, map.y + map.height * 0.7, { steps: 5 });
      await page.mouse.click(map.x + map.width * 0.7, map.y + map.height * 0.7);
      await page.waitForSelector('.plm-leaflet-map-region-info-text');
      await screen('region', '.plm-leaflet-map-region-info, .leaflet-control-container', '#home-map', '#home-map');
    });
    await step('settings', async () => {
      await page.evaluate(() => window.plmInternalRenderer.settingsDialog.showSettingsDialog());
      await page.waitForSelector('app-settings-dialog');
      const tabs = page.locator('app-settings-dialog mat-list-item');
      // The OS tab is there on Windows only.
      const names = ['language', 'appearance', 'datetime', 'thumbnails', ...(process.platform === 'win32' ? ['os'] : []), 'cache'];
      for (const [index, name] of names.entries()) {
        await tabs.nth(index).click();
        await screen(`settings-${name}`, dialog, dialog);
        if (name === 'thumbnails') {
          // The note on the sizes, which the button at the end of their heading opens over the dialog.
          await page.locator('.thumbnail-size-info-button').click();
          await page.waitForSelector('.thumbnail-size-note');
          await screen('settings-thumbnails-note', '.thumbnail-size-note', null, dialog);
          await page.keyboard.press('Escape');
          await page.waitForSelector('.thumbnail-size-note', { state: 'detached' });
          // The cache under the quality, which the tab scrolls to (settings-dialog.component.scss).
          await page.locator('app-cache-settings .delete-button').scrollIntoViewIfNeeded();
          await screen('settings-thumbnails-cache', dialog, dialog);
          // The sizes in a small window, where a place's name and its slider are side by side in some languages, and
          // the slider is under the name in the others.
          await resize(800, 600);
          await page.locator('.thumbnail-size').scrollIntoViewIfNeeded();
          await screen('settings-thumbnails-small', dialog, dialog);
          await resize(1200, 800);
        }
        if (name !== 'datetime') continue;
        // The choices of the clock's field, then one of them, after which the dialog says that it restarts.
        await page.locator('.clock-system-format-dropdown mat-select').click();
        await page.waitForSelector('mat-option');
        await screen('settings-clock-choices', '.mat-mdc-select-panel', null, dialog);
        await page.locator('mat-option').first().click();
        await page.waitForTimeout(300);
        await screen('settings-datetime-changed', dialog, dialog);
      }
      await page.locator('app-settings-dialog .settings-dialog-footer-buttons button').first().click();
      await page.waitForSelector('app-confirm-dialog');
      await screen('confirm-restart', 'app-confirm-dialog', 'mat-dialog-container:has(app-confirm-dialog)');
      await page.locator('app-confirm-dialog .cancel-button').click();
      await page.waitForSelector('app-confirm-dialog', { state: 'detached' });
      await page.locator('.settings-dialog-cancel-button').click();
      await page.waitForSelector('app-settings-dialog', { state: 'detached' });
    });
    await step('about', async () => {
      await page.evaluate(() => window.plmInternalRenderer.aboutBox.showAboutBox());
      await page.waitForSelector('app-about-box');
      await screen('about', dialog, dialog);
      await page.keyboard.press('Escape');
      await page.waitForSelector('app-about-box', { state: 'detached' });
    });
    await step('home-generating', async () => {
      // The status bar while the thumbnails are made, which offers the fast thumbnails in the Settings dialog. After
      // the steps of the map: once this folder of many photos had been open, a marker of the next folder sometimes
      // opened no popup for the popup's step, with the application before this step was added too.
      await openFolder(generating);
      await page.locator('app-thumbnail-generation-status-bar .faster-in-settings').waitFor({ timeout: 40000 });
      await screen('home-generating', 'app-thumbnail-generation-status-bar, app-loaded-files-status-bar', 'app-root');
      // Open Folder is disabled until the app has seen that the thumbnails are made, which it checks every 5 seconds.
      await page.waitForSelector('.open-folder-button button:enabled', { timeout: 60000 });
    });
    await step('error-dialog', async () => {
      await openFolder(broken);
      const statusBar = page.locator('app-thumbnail-generation-status-bar');
      // The link of the details to the files with errors, once the generation has finished: while it runs, the
      // status bar has another, to the fast thumbnails.
      const filesWithErrors = statusBar.locator('.details .anchor-tag-like-text');
      await filesWithErrors.waitFor({ state: 'attached', timeout: 40000 });
      const details = statusBar.locator('.progress-bar-with-details');
      if (!await details.evaluate(element => element.classList.contains('expanded-progress-bar-with-details'))) await details.click();
      await page.waitForTimeout(400);
      await screen('home-errors', 'app-thumbnail-generation-status-bar, app-loaded-files-status-bar', 'app-root');
      await filesWithErrors.click();
      await page.waitForSelector('app-thumbnail-generation-error-dialog tr[mat-row]');
      await screen('error-dialog', dialog, dialog);
      await page.locator('app-thumbnail-generation-error-dialog .close-button').first().click();
      await page.waitForSelector('app-thumbnail-generation-error-dialog', { state: 'detached' });
    });
    const narrowDownToPhotosWithFaces = () => app.evaluate(({ Menu }) =>
      Menu.getApplicationMenu().getMenuItemById('photo-selection-narrow-down-to-photos-with-faces').click());
    await step('face-search', async () => {
      // The search waits for the thumbnail of the HEIF file, which is made after the folder opens.
      await openFolder(faces);
      await page.waitForSelector('mat-tree-node:has-text("faces.heic")');
      await narrowDownToPhotosWithFaces();
      await page.waitForSelector('app-face-search-dialog .state.shown mat-progress-bar');
      await screen('face-search', dialog, dialog);
      await page.waitForSelector('app-face-search-dialog', { state: 'detached', timeout: 40000 });
      // Open Folder is disabled until the app has seen that the thumbnail is made, which it checks every 5 seconds.
      await page.waitForSelector('.open-folder-button button:enabled', { timeout: 40000 });
    });
    await step('face-search-none-found', async () => {
      // The photos of the folder have no faces.
      await openFolder(photos);
      await page.waitForSelector('mat-tree-node:has-text("Kobe")');
      await narrowDownToPhotosWithFaces();
      await page.waitForSelector('app-face-search-dialog .state.shown .message', { timeout: 40000 });
      await screen('face-search-none-found', dialog, dialog);
      await page.locator('app-face-search-dialog .state.shown button').click();
      await page.waitForSelector('app-face-search-dialog', { state: 'detached' });
    });
    await step('no-location', async () => {
      await openFolder(nowhere);
      await page.waitForSelector('app-no-photos-with-location-data-dialog');
      await screen('no-location', dialog, dialog);
      // By its button, as Escape does not close it (disableClose, in open-folder.service.ts).
      await page.locator('app-no-photos-with-location-data-dialog .close-button').click();
      await page.waitForSelector('app-no-photos-with-location-data-dialog', { state: 'detached' });
    });
    /**
     * Waits until every thumbnail within `within` shows the picture that stands in for one that is being made
     * (`generating`), or for one that the app cannot show, with its text, `count` of them or more. Both fade in where a
     * thumbnail is being made, from 1 s to 2 s after their element is put in the page, as a popup's is when it opens
     * (photo-info-viewer.component.scss).
     */
    const untilIndicators = (within, generating, count) => page.waitForFunction(([within, generating, count]) => {
      const images = [...document.querySelectorAll(`${within} .photo-info-viewer-thumbnail-container > .photo-info-viewer-thumbnail`)];
      return images.length >= count && images.every(image => image.classList.contains('photo-info-viewer-thumbnail-placeholder')
        && image.classList.contains('photo-info-viewer-generating-thumbnail') === generating
        && getComputedStyle(image).opacity === '1' && getComputedStyle(image.parentElement, '::after').opacity === '1');
    }, [within, generating, count], { timeout: 40000 });
    /**
     * The pictures that stand in for the thumbnails, and their texts: in the rows of the tree, in the popup of the photo
     * that has a marker of its own, and in the popup of the cluster of the other two, in their tiles and beside them.
     */
    const indicatorScreens = async (name, generating) => {
      await untilIndicators('#home-sidebar-lower-pane', generating, 3);
      // The thumbnails' boxes only: the rows' other texts go on below the window, in the pane that scrolls, where
      // the last row's shooting time was cut in some languages and, being wider, at the pane's side in English.
      await screen(`${name}-tree`, '#home-sidebar-lower-pane .photo-info-viewer-thumbnail-container', '#home-sidebar-lower-pane');
      for (const [where, marker, count] of [['popup', '.plm-leaflet-map-div-icon', 1], ['cluster', '.marker-cluster', 3]]) {
        // Clicked in the page, as the popup's step clicks a marker.
        await page.locator(marker).first().dispatchEvent('click');
        await untilIndicators('.leaflet-popup', generating, count);
        await untilStill('.leaflet-popup');
        await screen(`${name}-${where}`, '.leaflet-popup', '.leaflet-popup', '#home-map');
        await page.locator('.leaflet-popup-close-button').dispatchEvent('click');
        await page.waitForSelector('.leaflet-popup', { state: 'detached' });
      }
    };
    await step('thumbnail-unavailable', async () => {
      await openFolder(noThumbnails);
      await indicatorScreens('thumbnail-unavailable', false);
    });
    await step('thumbnail-generating', async () => {
      // TL;DR: The page makes the thumbnails of these photos, which takes a fraction of a second, less than the picture
      // waits before it shows: each one is held at its last step, until the step has measured them.
      // Details: The last step is the JPEG that a canvas makes of the decoded photo (jpeg-png-image-decoding.ts),
      // after the decoding, which fails after 10 seconds. Only two thumbnails are made at a time, so the others wait
      // behind them meanwhile (JpegPngThumbnailService).
      await page.evaluate(() => {
        const convertToBlob = OffscreenCanvas.prototype.convertToBlob;
        let release;
        const held = new Promise(resolve => release = resolve);
        OffscreenCanvas.prototype.convertToBlob = async function (...options) {
          await held;
          return convertToBlob.apply(this, options);
        };
        window.__plmLayoutReleaseThumbnails = () => {
          OffscreenCanvas.prototype.convertToBlob = convertToBlob;
          release();
        };
      });
      try {
        await openFolder(madeThumbnails);
        await indicatorScreens('thumbnail-generating', true);
      } finally {
        await page.evaluate(() => window.__plmLayoutReleaseThumbnails());
      }
    });
  } catch (problem) {
    failures.push(`${code}: ${String(problem.message).split('\n')[0]}`);
  } finally {
    await app.close().catch(() => {});
    await rm(profile, { recursive: true, force: true });
  }
  process.stdout.write(`${code} `);
}
process.stdout.write('\n');
await rm(folders, { recursive: true, force: true });
await writeFile(path.join(output, 'measurements.json'), JSON.stringify(results, null, 1));

// What a language has and English does not have in the same screen: the same element with the same fault, whatever
// its text and its numbers are. The lines of a text are the exception: a text on more lines than the English one
// is reported, as "Open Folder" on two lines does not excuse a translation on four.
const kinds = ['cut', 'outside', 'lines', 'scrolls'];
// The text is everything between the item's first “ and its last ”, whatever it has in it: the end of a line, or
// quotes of its own, which end with the same ” in many languages (“…” in Korean, „…” in Polish, ”…” in Finnish).
// Ended at the text's own ”, the kind would keep the rest of the text, and would not match English's.
const kindOf = item => item.replace(/“.*”/s, '').replace(/\d+/g, 'N');
const linesOf = item => Number(item.match(/: (\d+) lines$/)?.[1] ?? 1);
let found = 0;
for (const [code, screens] of Object.entries(results)) {
  if (code === 'en') continue;
  for (const [name, at] of Object.entries(screens)) {
    for (const kind of kinds) {
      const inEnglish = new Map();
      for (const item of results.en?.[name]?.[kind] ?? []) inEnglish.set(kindOf(item), Math.max(inEnglish.get(kindOf(item)) ?? 1, linesOf(item)));
      for (const item of at?.[kind] ?? []) {
        if (inEnglish.has(kindOf(item)) && linesOf(item) <= inEnglish.get(kindOf(item))) continue;
        found += 1;
        console.log(`${code.padEnd(8)} ${name.padEnd(26)} ${kind.padEnd(8)} ${item}`);
      }
    }
  }
}
console.log(`${found} finding(s) that English does not have, in ${Object.keys(results).length} language(s).`);
console.log('English itself:');
for (const [name, at] of Object.entries(results.en ?? {}))
  for (const kind of kinds)
    for (const item of at?.[kind] ?? []) console.log(`  ${name.padEnd(26)} ${kind.padEnd(8)} ${item}`);
if (failures.length) console.log(`Steps that did not run to their end:\n  ${failures.join('\n  ')}`);
console.log(`Written to ${output}.`);
process.exitCode = failures.length ? 1 : 0;
