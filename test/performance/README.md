# Performance comparisons

This harness measures the application at each stage of the removal of `@electron/remote`
([plan](../../docs/tasks/20261106_remove-electron-remote/PLAN.md),
[protocol](../../docs/tasks/20261106_remove-electron-remote/PERFORMANCE.md)). It launches builds of the
application with Playwright, on fresh test profiles, and reads the times that the application records as User
Timing marks (`src-shared/perf/perf-mark.ts`). It reads the page only through the DOM and those marks, so a
measurement means the same whether or not the renderer has Node.js.

Performance is measured on macOS and Windows only: Photo Location Map does not support Linux officially. The memory
of the whole process tree is sampled with `ps`, which only macOS and Linux have; on Windows, only the memory that
Electron reports for its own processes is recorded.

## What is controlled

- **Profile**: every launch gets a new `PLM_TEST_ROOT` profile (`electron-util/isolated-test-profile.js`), except
  the second launch of a startup trial, which measures a launch on a used profile.
- **Windows**: `PLM_TEST_HEADLESS=1` keeps them off the screen. On macOS they are hidden and paint as shown ones
  do; on Windows they are shown fully transparent (`electron-util/e2e-test-hooks.js`). Neither is what users see.
- **Network**: `PLM_TEST_OFFLINE=1` cancels every request that leaves the computer. The map's base-layer list then
  comes from its built-in copy, and tiles stay blank. Without it, each startup would wait for a download.
- **Photo Data Viewer**: `PLM_TEST_PHOTO_DATA_VIEWER_SERVER` serves it from a local build at a known commit
  instead of its production server, which is deployed apart from this app. `run.mjs` records a hash of what the
  server serves at the start and end of a series.
- **Workloads**: `workload.mjs` makes the opened folders from the public fixtures only, with a SHA-256 manifest.
  The files are copies, made just before a series, so the operating system has them in its cache: reads of photos
  are warm, and not controlled further.
- **Order**: with several builds, each round runs them in the opposite order of the previous round.

## Running a series

```sh
# 1. The viewer: a build of Photo Data Viewer for this app, served on a loopback port (its repository's README).
PDV_IN_PLM=True npx next build --webpack && PDV_IN_PLM=True npx next start -p 3130 -H 127.0.0.1

# 2. The workloads, once per series.
mise exec -- node test/performance/workload.mjs "$PWD/.upgrade-artifacts/remove-electron-remote/workloads"

# 3. The builds: each a packaged app kept outside release/, which the next build overwrites, and of each, a copy
#    that Playwright can control, whose executable --app takes:
mise exec -- node script/package-test/inspectable-package.js <the app of build 0> <a new folder for its copy>

# 4. The series, then its summary.
mise exec -- node test/performance/run.mjs --protocol rer-2 \
  --out "$PWD/.upgrade-artifacts/remove-electron-remote/series/<series>" \
  --workloads "$PWD/.upgrade-artifacts/remove-electron-remote/workloads" \
  --viewer-server http://127.0.0.1:3130 \
  --app 0=<executable of build 0> --app A=<executable of build A> --trials 10 --warmup 1
mise exec -- node test/performance/summarize.mjs .upgrade-artifacts/remove-electron-remote/series/<series> \
  --baseline 0 --protocol test/performance/protocol-rer-2.json
```

On Windows, in PowerShell, the steps are the same, with `$env:PDV_IN_PLM = 'True'` before the viewer's two
commands. Make each build a directory with `npm run build:prod`, then
`npx electron-builder build --win dir --x64 --publish never`, and copy `release\win-unpacked\` out before the next
build; the app that `inspectable-package.js` takes is that copied folder, and `--app` takes the executable that it
prints, in quotes.

A packaged app's executable is that of a copy with Electron's fuse `enableNodeCliInspectArguments` on, which Playwright needs to control the app: `node script/package-test/inspectable-package.js <app> <folder>` makes one of the app, an `.app` on macOS or the folder of its executable elsewhere, in the folder, which must not exist yet, and prints its executable (`docs/contributing/electron-fuses.md`). Without arguments, it makes one of the package that the package test built, in `release/e2e/`. `--app <label>=checkout` measures the checkout's build (`dist/` and `out/app/`) instead of a packaged app. `--app-env <label>:<NAME>=<value>` sets an environment variable for one build's launches, such as `PLM_TEST_PHOTO_TRANSPORT=ipc` for the transport experiment of stage C2; `series.json` records it with the build. Do not
run a series while builds, tests or other measurements run on the computer.

## Scenarios

| Scenario | What it does | Main metrics |
| --- | --- | --- |
| `startup` | Launches on a new profile, which shows the welcome dialog (after the Language dialog, in a build with several languages), then again on the same profile. | `cold.` / `warm.` `home-rendered-ms` (spawn to the home view's first render), `renderer-modules-ms` (navigation to the app's bootstrap, in `src/start-app.ts` since stage C1), `did-finish-load-ms`, settled memory. |
| `open-folder` | Opens the large workload (`click` on Open Folder with the picker stubbed in the main process), with its HEIC thumbnails made where the main process makes them from the opening (a build before 2026-12-01, where the page does not decode HEVC), then opens it again with them cached. | `start-to-complete-ms`, its parts (`directory-tree-ms`, `photo-data-ms`, `finish-ms`), `start-to-markers-ms`, `start-to-thumbnails-done-ms` (where the main process made the thumbnails), the sums of the EXIF steps, long tasks and frame gaps in the renderer, the main process's event-loop delay, peak and settled memory. |
| `view-data` | Opens Photo Data Viewer for a JPEG from its marker's popup twice (the first with the viewer not yet in the profile's HTTP cache), then for a HEIC, then the HEIC three more times. | `request-to-page-loaded-ms`, `request-to-image-ms` (the photo decoded), `request-to-metadata-ms`, peak and settled memory, memory left after the cycles. |
| `settings` | Saves Show status bar, which applies at once, then a new date format, which restarts the app. | `save.click-to-persisted-ms`, `restart.click-to-home-rendered-ms` (Save to the relaunched app's home view), `restart.click-to-exit-ms`. |

Times are from the epoch clock, which the harness and the application's processes share. Each metric ending in
`-ms` is in milliseconds, `-kb` in kilobytes; the others are counts. The EXIF sums add up times of up to ten files
read at once, so they show where the time goes, not how long the folder took. Resident memory counts pages that
processes share once per process, so a sum overstates the memory in use; each process's value is kept in the
trial's details.

## The rows of the folder tree

`tree-rows.mjs` is a measurement of its own, apart from the series above, for a change to what a row of the folder
tree shows. A folder that has its photos in it has a row, and so a viewer of the photo
(`src/app/photo-info-viewer/`), for each photo as soon as it is opened, thousands for a large folder, while the
large workload above has its photos in folders that are not expanded. A row makes its checkbox and its photo's
thumbnail and buttons once it comes near the sidebar's view; a build before 2026-11-19 made them for every row at once.

```sh
mise exec -- node test/performance/tree-rows.mjs --app before=<build> --app now=checkout --photos 2000 --trials 3
```

`<build>` is a packaged app's executable, `checkout` for this checkout's build, or the folder of another checkout
with its own build and `node_modules`, such as a git worktree of the commit before the change. Build each with
`npm run build:prod` first. The script makes a folder of that many copies of one JPEG of the fixtures in a
temporary folder (clones, which take no space, where the file system can), opens it in each build in turn, and
prints for each trial, and as medians at the end:

| Figure | What it is |
| --- | --- |
| `openMs` | From the click on Open Folder to the frame after the last row is in the page, with the thumbnails of the rows in the sidebar's view loaded. Most of it is reading the photos. |
| `rowsAgainMs` | The folder collapsed, then from the click that expands it to the frame after the last row, with the thumbnails in view loaded: the rows made again. |
| `checkboxMs` | From a click on one row's checkbox to the frame after it shows: what the other rows cost a change of one. |
| `undoMs` | From Undo or Redo in the Selection menu, which change that row's selection again, to the frame after it shows, as `checkboxMs`: what the other rows cost a change that comes from outside the tree, as the map's and the chart's do. |
| `scrollFrameMs`, `scrollLongestFrameMs` | The mean and the longest time between two frames while the sidebar scrolls down from the top by 100 pixels a frame, past about a hundred rows, which make their checkboxes and their photos' thumbnails and buttons as they come near the view. It comes before the clicks of `checkboxMs` and the Undo of `undoMs`, which change the selection, have the map render its photos again and take another time in another build, so that it follows the same work in every build. |
| `heapMb`, `nodes`, `listeners` | The page's JavaScript heap after a garbage collection, and its nodes and event listeners, once the folder is open. |
| `processMb` | The working set of the page's process then, which Electron reports. Most of it is the thumbnails. |
| `heapAfterRowsAgainMb` | The heap after the rows were made again three times: more than `heapMb` by much is a leak. |

## The tiles of a cluster's popup

`cluster-tiles.mjs` is a measurement of its own too, for a change to the tiles of a cluster's popup. The popup of a
cluster whose photos were taken at one place, which no zoom splits, has a tile, and so a viewer of the photo, for
each of them, made all at once: thousands for a large cluster.

```sh
mise exec -- node test/performance/cluster-tiles.mjs --app before=<build> --app now=checkout --photos 2000 --trials 5
```

`<build>` is as for `tree-rows.mjs`. The script makes a folder of that many copies of one JPEG of the fixtures, which
are one cluster, opens it in each build in turn, opens the cluster's popup, and prints for each trial, and as medians
at the end:

| Figure | What it is |
| --- | --- |
| `openMs` | From the click on the cluster to the frame after the popup has all its tiles. |
| `clickMs` | From a click on the tile after the chosen one to the frame after it shows as chosen: what every other tile costs a change of the choice. |
| `keyMs` | The same from Right on the chosen tile, in a build whose tiles take the keys (since 2026-12-07). |
| `popupHeapMb`, `popupNodes`, `popupListeners` | What the open popup adds to the page's JavaScript heap after a garbage collection, and to its nodes and event listeners. |
| `heapMb`, `nodes`, `listeners` | The page's, with the popup open. |

## Results

`run.mjs` writes `series.json` (the host, the builds with a hash of their code, the workloads, the viewer) and one
JSON file per trial under `trials/<label>/<scenario>/`, failed and interrupted ones too, with their error.
`summarize.mjs` writes `summary.json` and `summary.md`: for each metric and build, the number of trials, median,
90th percentile (with ten trials or more), minimum, maximum and median absolute deviation, and for each build its
difference from the baseline build.

With a protocol file, each difference also gets a verdict. A rule's noise band is `noiseMads` times the baseline's
scaled median absolute deviation, or `floor`, whichever is larger; its budget is `budgetPercent` of the baseline's
median, or the noise band, whichever is larger. A difference above the budget is a regression, below its negative an
improvement. `invariant` rules require the same values, such as the number of files read.
