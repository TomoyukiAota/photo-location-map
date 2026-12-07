import { AfterViewInit, Component, ComponentRef, ElementRef, Injector, OnDestroy, Type, effect, untracked, viewChild, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import * as turf from '@turf/turf';
import { Control, DivIcon, LayersControlEvent, LeafletEvent, LeafletKeyboardEvent, LeafletMouseEvent, Map as LeafletMap, Marker, Popup, PopupEvent } from 'leaflet';
import throttle from 'lodash-es/throttle.js';
import { Analytics } from '../../../../src-shared/analytics/analytics';
import { recordUnhandledError } from '../../../../src-shared/analytics/record-error';
import { currentLanguage, t } from '../../../../src-shared/i18n/i18n';
import { getLanguage } from '../../../../src-shared/i18n/languages';
import { logged } from '../../../../src-shared/log/logged-line';
import { UserDataStorage } from '../../../../src-shared/user-data-storage/user-data-storage';
import { UserDataStoragePath } from '../../../../src-shared/user-data-storage/user-data-stroage-path';
import { BooleanSetting } from '../../../../src-shared/user-settings/boolean-setting';
import { currentUserSettings } from '../../../../src-shared/user-settings/user-settings';
import { DirectoryTreeViewSelectionService } from '../../directory-tree-view/directory-tree-view-selection.service';
import { Photo } from '../../shared/model/photo.model';
import { MapRevealMove, MapRevealRequest, PhotoRevealService } from '../../shared/service/photo-reveal.service';
import { PinnedPhotoService } from '../../shared/service/pinned-photo.service';
import { ShowPreviousNextService } from '../../shared/service/show-previous-next.service';
import { PhotoClusterViewerComponent, sortByShootingTime } from '../../photo-cluster-viewer/photo-cluster-viewer.component';
import { PhotoInfoViewerComponent } from '../../photo-info-viewer/photo-info-viewer.component';
import { addEachMarker } from './add-each-marker';
import { DatedLayers } from './dated-layers/dated-layers';
import { MapDateService } from './dated-layers/map-date.service';
import { createDivIconHtml } from './div-icon';
import { addMapFullScreenControl } from './full-screen/map-full-screen-control';
import { addGeomanToggleControl } from './geoman/geoman-toggle-control';
import { LeafletContentService } from './leaflet-content.service';
import { leafletMapLogger as logger } from './leaflet-map-logger';
import { MapControlLayout, observeMapControlLayout } from './map-control-layout';
import { OverlappingPhotoPickerComponent } from './overlapping-photo-picker/overlapping-photo-picker.component';
import { PhotoMarkerGroupingService } from './photo-marker-grouping.service';
import { PhotosOfOpenPopup } from './photos-of-open-popup';
import { PhotoRouteOverlay } from './photo-route-overlay';
import { keepPopupThroughZoom, PopupClosedByDoubleClick } from './popup-through-zoom';
import { hiddenBuiltInBaseLayersOf, rasterTileBaseLayerConfigsVersion1 } from './raster-tile-base-layer-configs-version-1';
import { RegionInfoComponent } from './region-info/region-info.component';
import { observeUserZoomIn } from './user-map-zoom';
import { ClusteredMarker, viewToReveal } from './view-to-reveal';

// "declare let L: any;" is defined here (in addition to global scope typing given by types/index.d.ts)
// in order to avoid the compile errors for the types from leaflet.markercluster
declare let L: any;

/**
 * The highest zoom level that the map goes to by itself to show the photos pinned: a photo's place with what is
 * around it. A higher one that the user chose is kept while one photo follows another (renderMap()).
 */
const maxZoomToShowPhotos = 13;
const individualPinSize = 24;
const ungroupedMarkersPerFrame = 400;

function individualPinIcon(className = 'plm-leaflet-map-ungrouped-icon'): DivIcon {
  return L.divIcon({
    iconSize: [individualPinSize, individualPinSize],
    popupAnchor: [0, -individualPinSize / 2],
    className,
  });
}

/** The photo of a marker on the map (createPhotoMarker()). */
const photoOf = (marker: Marker): Photo => (marker.options as any).photo;

/**
 * The map of the home view, with a marker for each photo pinned.
 * TL;DR: The map is made once, and stays as it is while other photos are pinned: its markers and route change, and its view
 * moves to them (renderMap()).
 * Details: The map, its base layer and the tiles that it has loaded, the regions drawn on it and its controls stay. It
 * was made again for every change of the pinned photos until November 2026, which loaded its tiles again, and dropped
 * the regions drawn.
 */
@Component({
  selector: 'app-leaflet-map',
  templateUrl: './leaflet-map.component.html',
  styleUrls: ['./leaflet-map.component.scss'],
})
export class LeafletMapComponent implements OnDestroy, AfterViewInit {
  private directoryTreeViewSelectionService = inject(DirectoryTreeViewSelectionService);
  private injector = inject(Injector);
  private leafletContentService = inject(LeafletContentService);
  private mapDateService = inject(MapDateService);
  private photoMarkerGroupingService = inject(PhotoMarkerGroupingService);
  private photoRevealService = inject(PhotoRevealService);
  private pinnedPhotoService = inject(PinnedPhotoService);
  private showPreviousNextService = inject(ShowPreviousNextService);

  private readonly mapContainer = viewChild.required<ElementRef<HTMLDivElement>>('mapContainer');
  // Tells Leaflet of each change of the map's size (watchSize()).
  private resizeObserver: ResizeObserver | null = null;
  private controlLayoutObserver: ResizeObserver | null = null;
  protected readonly geomanExpanded = signal(false);
  protected readonly controlLayout = signal<MapControlLayout>({ placement: 'single-column' }, {
    equal: (a, b) => a.placement === b.placement && a.regionInfoBottom === b.regionInfoBottom
      && a.regionInfoMaxWidth === b.regionInfoMaxWidth
      && a.navigationRight === b.navigationRight && a.fullScreenBesideZoom === b.fullScreenBesideZoom,
  });
  // Makes the map, a moment after the home view is shown (makeMapLater()).
  private makeMapTimer: ReturnType<typeof setTimeout> | null = null;

  private readonly commonBaseLayerOptions = {
    // Set the common max zoom level for all base layers.
    // Otherwise, as of Dec 31, 2024, switching base layers breaks marker cluster functionalities as follows:
    // Issue A:
    // Step 1) Using OpenStreetMap which has "maxZoom: 19", clicking a marker cluster shows a popup.
    // Step 2) Zoom out, switch to Esri World Imagery which has "maxZoom: 18", and then clicking the marker cluster does not show the popup.
    // Issue B:
    // Step 1) Using Esri World Imagery which has "maxZoom: 18", clicking a marker cluster shows a popup.
    // Step 2) Switch to OpenStreetMap which has "maxZoom: 19", and then zooming in results in showing markers (pins) for individual photos without clusters.
    maxZoom: 19,
  };

  // Made by the first render (makeMapLater()), and kept until the component is destroyed.
  private map: LeafletMap | null = null;
  // The Leaflet.markercluster group of the photos on the map, and the marker of each of them by the photo's path.
  private markerClusterGroup: any = null;
  private readonly markers = new Map<string, Marker>();
  // Whether the markers on the map are grouped, which follows PhotoMarkerGroupingService (setPhotoMarkerGrouping()).
  private groupPhotoMarkers = this.photoMarkerGroupingService.grouped();
  private ungroupedMarkerFrame: number | null = null;
  private readonly ungroupedPhotoPopups = new WeakMap<Marker, Popup>();
  private overlappingPhotoPickerPopup: Popup | null = null;
  // The components that the popups of the markers and of their clusters show, which go with the markers.
  private readonly markerContents = new Set<ComponentRef<unknown>>();
  private regionInfo: Control;
  // The layers of a past date, and their control, for this map (dated-layers/dated-layers.ts).
  private datedLayers: DatedLayers | null = null;
  private photoRoute: PhotoRouteOverlay | null = null;
  private regionInfoContent: ComponentRef<RegionInfoComponent>;
  // The viewer of each cluster whose popup has been opened on this map, which the cluster's popup shows again.
  private clusterViewers = new WeakMap<object, ComponentRef<PhotoClusterViewerComponent>>();
  // The popup that is open on the map, and the one that the clicks of a double-click closed, which the double-click
  // opens again (configurePopups()).
  private popupOpen: Popup | null = null;
  private userZoom: ReturnType<typeof observeUserZoomIn> | null = null;
  // Do not open a dismissed popup again while that same pin is still visible.
  private readonly dismissedPhotoMarkers = new Set<Marker>();
  private readonly popupClosedByDoubleClick = new PopupClosedByDoubleClick<Popup>();
  // The markers that each popup shows, the viewer of each cluster's popup, and the markers of the popup open, which the
  // map keeps under it (configurePopups()).
  private markersOfPopup = new WeakMap<Popup, readonly Marker[]>();
  private viewerOfClusterPopup = new WeakMap<Popup, ComponentRef<PhotoClusterViewerComponent>>();
  private photosOfOpenPopup: PhotosOfOpenPopup | null = null;
  private photos: Photo[] = [];
  private photosWithinRegion: Set<Photo> = new Set<Photo>();
  // What is needed to reveal a photo once the map shows it. The effect that asks the map to render the pinned photos
  // runs a moment after they change, and the render may wait for a moment more (renderMapWithThrottling), so a
  // request to reveal a photo that the request has just pinned comes before both.
  // - The reveal asked for, until the map shows the photos pinned now, and whether it takes the keyboard's focus along
  //   (hasFocusOnPhotos()), as the focus was when it was asked for.
  private photoToReveal: (MapRevealRequest & { readonly takesFocus?: boolean }) | null = null;
  // - How many requests to reveal a photo or to close the popup have come: a reveal that waits for the map to be still
  //   gives way to a later request, as when a shortcut held down goes through the photos.
  private revealRequests = 0;
  // - The pinned photos that the map was last asked to render.
  private pinnedPhotosToRender: readonly Photo[] | null = null;
  // - Whether the map is about to render.
  private isRenderPending = false;

  constructor() {
    this.photoRevealService.revealInMapRequested
      .pipe(takeUntilDestroyed())
      .subscribe(request => this.handleRevealInMapRequested(request));
    this.photoRevealService.mapPopupCloseRequested
      .pipe(takeUntilDestroyed())
      .subscribe(() => this.handleMapPopupCloseRequested());
  }

  private get selectedBaseLayerName(): string {
    return UserDataStorage.readOrDefault(UserDataStoragePath.LeafletMap.SelectedBaseLayer, null);
  }
  private set selectedBaseLayerName(baseLayerName: string) {
    UserDataStorage.write(UserDataStoragePath.LeafletMap.SelectedBaseLayer, baseLayerName);
    Analytics.trackEvent('Leaflet Map', `[Leaflet Map] Changed Base Layer`, `Changed Base Layer to "${baseLayerName}"`);
  }

  public ngAfterViewInit(): void {
    this.watchSize();
    // Renders the photos whenever other photos are pinned, once the map is made. Created here because the map needs its
    // container.
    effect(() => {
      const pinnedPhotos = this.pinnedPhotoService.pinnedPhotos();
      untracked(() => {
        this.pinnedPhotosToRender = pinnedPhotos;
        this.updateMap([...pinnedPhotos]);
      });
    }, { injector: this.injector });
    // Groups the markers or ungroups them as the Group photo pins setting changes, which the settings dialog does
    // while its checkbox is changed, and as Cancel there restores it.
    effect(() => {
      const grouped = this.photoMarkerGroupingService.grouped();
      untracked(() => this.setPhotoMarkerGrouping(grouped));
    }, { injector: this.injector });
    this.makeMapLater();
  }

  public ngOnDestroy(): void {
    this.resizeObserver?.disconnect();
    // A render still waiting would draw into the removed view.
    clearTimeout(this.makeMapTimer);
    this.renderMapWithThrottling.cancel();
    this.removeMap();
  }

  /**
   * Makes the map a second after the home view is shown, with the photos pinned then, as it was when every render of
   * the map waited for a second.
   * TL;DR: Making the map takes the page's main thread for a moment, which the window's first moments need.
   * Details: The dialogs that open with the window, the Language dialog at the first launch and the Welcome dialog,
   * take the focus at the end of their opening animation by a timer, and start the animation in the next frame. Made
   * between the two, the map would hold back the frame, so that the dialog took the focus still small, before its
   * animation. The e2e case of the Language dialog, which measures the dialog once it has the focus, saw that.
   */
  private makeMapLater(): void {
    this.makeMapTimer = setTimeout(() => {
      this.makeMapTimer = null;
      this.renderMapWithThrottling([...(this.pinnedPhotosToRender ?? [])]);
    }, 1000 /* ms */);
  }

  /**
   * Tells Leaflet of each change of the map's size, as Split.js lays the home view out and as the gutters around the
   * map are dragged: Leaflet measures its container by itself only when the window is resized. Its center stays.
   */
  private watchSize(): void {
    this.resizeObserver = new ResizeObserver(() => this.map?.invalidateSize({ debounceMoveend: true }));
    this.resizeObserver.observe(this.mapContainer().nativeElement);
  }

  private updateMap(photos: Photo[]): void {
    this.isRenderPending = true;
    // Until the map is made, which renders the photos pinned then.
    if (this.map)
      this.renderMapWithThrottling(photos);
  }

  /**
   * Renders the photos at once, and, when other photos are pinned within the next 300 ms, the last of them at the end
   * of that time: a key held down, or clicks in a row, would otherwise move the map many times a second, and load the
   * tiles of each of its views.
   */
  private renderMapWithThrottling = throttle((photos: Photo[]) => {
    try {
      this.renderMap(photos);
    } finally {
      this.isRenderPending = false;
    }
    this.revealPhotoToReveal();
  }, 300 /* ms */);

  /**
   * Shows the photos in place of those that the map showed: the markers and route change, and the view moves to them, as
   * it did when the map was made for them, without an animation, as Show in Map moves it.
   * - Several photos: the view fits them, at maxZoomToShowPhotos at the most.
   * - One photo: its popup opens in the middle of the map, at maxZoomToShowPhotos; or at the map's zoom when the map
   *   showed one photo before, as Photo Taken Before and Photo Taken After go from one photo to the next.
   * - No photo: the view stays.
   * The regions drawn on the map count the photos again, and the layers of a past date follow their dates.
   */
  private renderMap(photos: Photo[]): void {
    const showedOnePhoto = this.map !== null && this.photos.length === 1;
    this.removeMarkers();
    // Before the map is made, as the layers of a past date take their date from the photos when they are added.
    this.photos = photos;
    if (!this.map)
      this.initializeMap();

    this.renderPhotoMarkers(photos, false, showedOnePhoto);
    this.updateRegionInfo();
    this.datedLayers.photosChanged();
    this.photoRoute.setPhotos(photos);
  }

  private setPhotoMarkerGrouping(grouped: boolean): void {
    if (grouped === this.groupPhotoMarkers)
      return;
    this.groupPhotoMarkers = grouped;
    if (!this.map)
      return;
    this.removeMarkers();
    this.renderPhotoMarkers(this.photos, true);
    this.revealPhotoToReveal();
  }

  private renderPhotoMarkers(photos: Photo[], keepView: boolean, keepSinglePhotoZoom = false): void {
    if (photos.length === 1)
      this.renderMarkerClusterGroupForSinglePhoto(photos[0], keepView, keepSinglePhotoZoom);
    else if (photos.length > 1) {
      if (this.groupPhotoMarkers)
        this.renderMarkerClusterGroupForMultiplePhotos(photos, keepView);
      else
        this.renderUngroupedPhotos(photos, keepView);
    }
  }

  private cancelUngroupedMarkerRender(): void {
    if (this.ungroupedMarkerFrame !== null)
      cancelAnimationFrame(this.ungroupedMarkerFrame);
    this.ungroupedMarkerFrame = null;
  }

  /**
   * Takes the markers off the map, with the popup that is open and the components that their popups showed. The popup
   * goes at once, as Leaflet's fade would show it for 200 ms without its component (_plm-leaflet-map.scss).
   */
  private removeMarkers(): void {
    this.cancelUngroupedMarkerRender();
    this.userZoom?.cancel();
    this.map?.closePopup();
    this.dismissedPhotoMarkers.clear();
    this.popupClosedByDoubleClick.forget();
    this.photosOfOpenPopup?.forget();
    if (this.markerClusterGroup)
      this.map.removeLayer(this.markerClusterGroup);
    this.markerClusterGroup = null;
    this.markers.clear();
    this.clusterViewers = new WeakMap();
    this.markersOfPopup = new WeakMap();
    this.viewerOfClusterPopup = new WeakMap();
    for (const content of this.markerContents)
      content.destroy();
    this.markerContents.clear();
  }

  private removeMap(): void {
    this.cancelUngroupedMarkerRender();
    this.userZoom?.disconnect();
    this.userZoom = null;
    this.controlLayoutObserver?.disconnect();
    this.controlLayoutObserver = null;
    this.datedLayers?.destroy();
    this.datedLayers = null;
    this.photoRoute?.layer.remove();
    this.photoRoute = null;
    if (this.map) {
      this.map.off();
      this.map.remove();
      this.map = null;
    }
    this.photosOfOpenPopup = null;
    this.markerClusterGroup = null;
    this.markers.clear();
    this.markerContents.clear();
    // The components that the map showed: in its popups, its region info and its control of a past date.
    this.leafletContentService.destroyAll();
  }

  /** A component for a popup of a marker or of a cluster, which goes when the markers do (removeMarkers()). */
  private createMarkerContent<C>(component: Type<C>, inputs: Readonly<Record<string, unknown>>): ComponentRef<C> {
    const content = this.leafletContentService.create(component, inputs);
    this.markerContents.add(content);
    return content;
  }

  private initializeMap(): void {
    this.map = L.map(this.mapContainer().nativeElement, {zoomControl: false}).setView([0, 0], 2);
    this.configurePopups();
    this.nameCloseButtonOfPopups();
    this.configureAttribution();
    this.configureScale();
    this.configureZoom();
    this.configurePopupAfterZoomIn();
    addMapFullScreenControl(this.map, this.leafletContentService);
    this.configureBaseLayer();
    // After the base layer, up to whose last zoom level Leaflet.markercluster makes the clusters of its group.
    this.photosOfOpenPopup = new PhotosOfOpenPopup(this.map);
    this.configureRegionSelector();
    addGeomanToggleControl(this.map, this.leafletContentService, this.geomanExpanded);
    this.controlLayoutObserver = observeMapControlLayout(this.map.getContainer(), layout => {
      this.controlLayout.set(layout);
      if (layout.placement === 'single-column' || layout.placement === 'two-columns')
        this.geomanExpanded.set(false);
    });
    this.layOutPopupAtEachSize();
  }

  /**
   * Keeps the popup that is open through a zoom of the map, however the map zooms: the popup stays as it is, where it
   * is, with what it shows, and so does what it points at. It closes as before: by its close button, a click on the
   * map, Escape, another popup, or other photos pinned.
   * TL;DR: A zoom closed the popup of a photo, whose marker Leaflet.markercluster takes off the map and puts back. Kept
   * open, the popup pointed at nothing once a zoom out had put its marker into a cluster.
   * Details:
   * - Leaflet does not close the popup of a marker that Leaflet.markercluster takes off the map (keepPopupThroughZoom()),
   *   nor a cluster's popup, which is opened on the map at the cluster's place, not bound to the cluster
   *   (showPopupForMarkerCluster()).
   * - The map keeps what the popup open shows under it, out of its clusters, at every zoom (PhotosOfOpenPopup): the
   *   photo's marker, rather than a cluster that it would go into, or the photos of a cluster's popup as one cluster,
   *   rather than markers that it would split into, or a larger cluster. They go back into the clusters once the popup
   *   closes.
   * - The first click of a double-click closes the popup, as any click on the map does, and the double-click, which
   *   zooms the map, opens it again (PopupClosedByDoubleClick). These listeners come before those of any popup, so that
   *   a click is seen before the popup closes at it.
   */
  private configurePopups(): void {
    this.map.on('popupopen', (event: PopupEvent) => {
      this.popupOpen = event.popup;
      this.photosOfOpenPopup.take(this.markersOfPopup.get(event.popup) ?? [], this.markerClusterGroup);
      const photo = this.photoShownBy(event.popup);
      if (photo)
        this.showPreviousNextService.popupShows(photo);
    });
    this.map.on('popupclose', (event: PopupEvent) => {
      const photo = this.photoShownBy(event.popup);
      if (photo)
        this.showPreviousNextService.popupClosed(photo);
      if (event.popup === this.popupOpen) {
        const markers = this.markersOfPopup.get(event.popup);
        if (markers?.length === 1)
          this.dismissedPhotoMarkers.add(markers[0]);
        this.popupOpen = null;
      }
      this.photosOfOpenPopup.giveBack();
      this.forgetDismissedMarkersOutsideView(this.map);
    });
    this.map.on('preclick', (event: LeafletMouseEvent) => {
      const photoPopup = this.popupOpen === this.overlappingPhotoPickerPopup ? null : this.popupOpen;
      this.popupClosedByDoubleClick.clicked(photoPopup, event.originalEvent.detail);
    });
    // A double-click that does not zoom the map, as when Leaflet-Geoman is set to finish a shape there, is two clicks.
    this.map.on('dblclick', () => {
      const popup = this.popupClosedByDoubleClick.doubleClicked();
      if (popup && this.map.doubleClickZoom.enabled())
        this.openPopupAgain(popup);
    });
  }

  /**
   * Opens the popup again as it was, without Leaflet's pan to bring it into view, which would move the map while it
   * zooms.
   */
  private openPopupAgain(popup: Popup): void {
    const { autoPan } = popup.options;
    popup.options.autoPan = false;
    popup.openOn(this.map);
    popup.options.autoPan = autoPan;
  }

  /**
   * Names the close button of each popup "Close" in the application's language, for a screen reader. Leaflet names it
   * "Close popup" in English, with an `aria-label` of its own and no option to change it (`Popup._initLayout()` in
   * leaflet/src/layer/Popup.js), which makes the button with the popup's other elements as the popup first opens. The
   * map fires popupopen for every popup that it opens, of a photo, of a cluster or of the picker, once they are made.
   */
  private nameCloseButtonOfPopups(): void {
    this.map.on('popupopen', (event: PopupEvent) =>
      event.popup.getElement()?.querySelector('.leaflet-popup-close-button')?.setAttribute('aria-label', t('common.close')));
  }

  private configureAttribution(): void {
    // Manually set to 'Leaflet' without the URL link.
    // The default is 'Leaflet' with the link to https://leafletjs.com/
    // The page will be opened within the application window, which confuses users.
    this.map.attributionControl.setPrefix('Leaflet');
  }

  private configureScale() {
    L.control.scale({position: 'bottomright'}).addTo(this.map);
  }

  private configureZoom() {
    L.control.zoom({position: 'bottomright', zoomInTitle: t('map.zoomIn'), zoomOutTitle: t('map.zoomOut')}).addTo(this.map);
  }

  /** When enabled, opens the only pin on screen after a user zoom, using the same popup as a click. */
  private configurePopupAfterZoomIn(): void {
    const map = this.map;
    let view = 0;
    map.on('movestart', () => view++);
    map.on('moveend resize', () => this.forgetDismissedMarkersOutsideView(map));
    this.userZoom = observeUserZoomIn(map, () => {
      const zoomedView = view;
      const group = this.markerClusterGroup;
      this.whenStill(map, group, () => {
        if (currentUserSettings.autoOpenSinglePhotoAfterZoomIn !== BooleanSetting.TrueValue
          || view !== zoomedView || this.popupOpen || !group || !this.showsPinnedPhotos())
          return;
        const marker = this.onlyPhotoMarkerOnScreen(map);
        if (marker && !this.dismissedPhotoMarkers.has(marker))
          this.openPhotoPopup(marker);
      });
    });
  }

  private forgetDismissedMarkersOutsideView(map: LeafletMap): void {
    if (!this.dismissedPhotoMarkers.size)
      return;
    this.whenStill(map, this.markerClusterGroup, () => {
      const viewport = map.getContainer().getBoundingClientRect();
      for (const marker of this.dismissedPhotoMarkers) {
        if (!this.isMarkerOnScreen(marker, viewport))
          this.dismissedPhotoMarkers.delete(marker);
      }
    });
  }

  /** Markercluster keeps some layers outside the viewport. A visible cluster rules out a single photo. */
  private onlyPhotoMarkerOnScreen(map: LeafletMap): Marker | null {
    const viewport = map.getContainer().getBoundingClientRect();
    let photoMarker: Marker | null = null;
    let severalPhotos = false;
    map.eachLayer(layer => {
      if (severalPhotos || !(layer instanceof (L.Marker as typeof Marker)) || !this.isMarkerOnScreen(layer, viewport))
        return;
      if (layer instanceof L.MarkerCluster) {
        severalPhotos = true;
      } else if (photoOf(layer)) {
        severalPhotos = photoMarker !== null;
        photoMarker = layer;
      }
    });
    return severalPhotos ? null : photoMarker;
  }

  private isMarkerOnScreen(marker: Marker, viewport: DOMRect): boolean {
    const icon = marker.getElement();
    if (!icon?.isConnected)
      return false;
    // The clickable label is positioned above the photo's anchor. Part of it can be visible even beyond the edge.
    const box = (icon.querySelector('.plm-leaflet-map-div-icon-content') ?? icon).getBoundingClientRect();
    return box.right > viewport.left && box.left < viewport.right && box.bottom > viewport.top && box.top < viewport.bottom;
  }

  private configureBaseLayer() {
    const rasterTileBaseLayers = this.getRasterTileBaseLayers();
    // The layers of a past date come after those of the list, which the app downloads, and which can hide them.
    const datedLayers = new DatedLayers(this.map, this.mapDateService, this.leafletContentService, () => this.photos,
      this.commonBaseLayerOptions, hiddenBuiltInBaseLayersOf(rasterTileBaseLayerConfigsVersion1));
    this.datedLayers = datedLayers;
    const baseLayers = {
      ...rasterTileBaseLayers,
      ...datedLayers.baseLayers,
    };
    this.photoRoute = new PhotoRouteOverlay(this.map);
    const overlays = { [t('map.photoRoute')]: this.photoRoute.layer };
    const layersControl: Control.Layers = L.control.layers(baseLayers, overlays, {position: 'topright'}).addTo(this.map);
    // Leaflet gives the control's button the tooltip "Layers", and no option to change it.
    layersControl.getContainer()?.querySelector('.leaflet-control-layers-toggle')?.setAttribute('title', t('map.layers'));

    // A layer chosen before that is not offered now, as one that the list hides, gives way to the first one. It stays
    // the one saved until the user chooses another, so that it is shown again once it is offered again.
    const previousBaseLayer = baseLayers[this.selectedBaseLayerName];
    const defaultBaseLayer = Object.values(baseLayers)[0];
    const selectedBaseLayer = previousBaseLayer ?? defaultBaseLayer;
    selectedBaseLayer.addTo(this.map);
    datedLayers.baseLayerChanged(selectedBaseLayer);

    this.map.on('baselayerchange', (event: LayersControlEvent) => {
      this.selectedBaseLayerName = event.name;
      datedLayers.baseLayerChanged(event.layer);
    });
  }

  private getRasterTileBaseLayers() {
    const tileLayers = {};
    rasterTileBaseLayerConfigsVersion1.rasterTileBaseLayerConfigs.forEach(config => {
      const tileLayer = L.tileLayer(config.url, {
        ...config.options,
        ...this.commonBaseLayerOptions,
      });
      tileLayers[config.name] = tileLayer;
    });
    return tileLayers;
  }

  private configureRegionSelector() {
    this.configureRegionInfo();
    this.configureLeafletGeoman();
    this.updateRegionInfo();
  }

  private configureRegionInfo() {
    this.regionInfoContent = this.leafletContentService.create(RegionInfoComponent, { photoCount: 0 });
    this.regionInfoContent.instance.selectPhotos.subscribe(() => this.selectPhotosWithinRegion());
    const content: HTMLElement = this.regionInfoContent.location.nativeElement;
    L.RegionInfo = L.Control.extend({
      // Control::onAdd required for Leaflet
      onAdd: function(map) {
        this._div = L.DomUtil.create('div', 'leaflet-bar plm-leaflet-map-region-info');
        L.DomEvent.disableClickPropagation(this._div);
        this._div.appendChild(content);
        return this._div;
      },
    });

    L.regionInfo = function(opts) {
      return new L.RegionInfo(opts);
    };

    this.regionInfo = L.regionInfo({ position: 'bottomleft' }).addTo(this.map);
    this.hideRegionInfo();
  }

  private hideRegionInfo() {
    this.regionInfo.getContainer().classList.add('plm-leaflet-map-region-info-hidden');
  }

  private showRegionInfo() {
    this.regionInfo.getContainer().classList.remove('plm-leaflet-map-region-info-hidden');
  }

  private selectPhotosWithinRegion(): void {
    logger.info(`Select Photos in Regions, Photos: ${this.photosWithinRegion.size}, Regions: ${this.getNumberOfRegions()}`);
    Analytics.trackEvent('Leaflet Map', `[Leaflet Map] Select Photos in Regions`, `Photos: ${this.photosWithinRegion.size}, Regions: ${this.getNumberOfRegions()}`);
    const photoPaths = Array.from(this.photosWithinRegion).map(photo => photo.path);
    this.directoryTreeViewSelectionService.select(photoPaths);
  }

  private configureLeafletGeoman() {
    (this.map as any).pm.addControls({
      position: 'bottomright',
      drawMarker: false,
      drawCircleMarker: false,
      drawPolyline: false,
      drawCircle: false,
      cutPolygon: false,
      rotateMode: false,
      oneBlock: true,
    });

    (this.map as any).on('pm:create', (e) => this.onGeomanLayerCreated(e));
    (this.map as any).on('pm:remove', () => this.onGeomanLayerRemoved());

    const customTranslation = {
      buttonTitles: {
        drawRectButton: t('map.setRegionByRectangle'),
        drawPolyButton: t('map.setRegionByVertex'),
        drawTextButton: t('map.setText'),
        editButton: t('map.editRegion'),
        dragButton: t('map.dragRegion'),
        deleteButton: t('map.removeRegion'),
      },
    };
    // The texts that are not set here, such as the tooltips while a region is drawn, are Leaflet-Geoman's own in the
    // application's language, or its English ones when it has no translation for the language.
    (this.map as any).pm.setLang('customTranslation', customTranslation, getLanguage(currentLanguage).geomanLocale);
    // Leaflet-Geoman puts the tooltip of a button on the element around it, which names nothing for a screen reader,
    // and has no option to name the button itself, as of 2.20.8 (`PMButton._makeButton()` in
    // src/js/Toolbar/L.Controls.ts of its repository). Each button is named by its tooltip once setLang() has made the
    // buttons anew: Leaflet-Geoman makes them only when it adds its toolbar, which the application does nowhere else.
    this.map.getContainer().querySelectorAll<HTMLElement>('.leaflet-pm-toolbar > .button-container[title]')
      .forEach(tool => tool.querySelector('.leaflet-buttons-control-button')?.setAttribute('aria-label', tool.title));
  }

  private onGeomanLayerCreated(e) {
    e.layer.on('pm:change', () => this.onGeomanLayerChanged());
    this.updateRegionInfo();
    if (this.regionExists()) {
      this.showRegionInfo();
    }
    const geometryType = e?.layer?.toGeoJSON?.()?.geometry?.type;
    logger.info(`Create Geoman Layer, layer.geoJson.geometry.type: ${geometryType}`);
    Analytics.trackEvent('Leaflet Map', `[Leaflet Map] Create Geoman Layer`, `layer.geoJson.geometry.type: ${geometryType}`);
  }

  private onGeomanLayerChanged = throttle(() => this.updateRegionInfo(), 200 /* ms */);

  private onGeomanLayerRemoved() {
    if (!this.regionExists()) {
      this.hideRegionInfo();
    }
    this.updateRegionInfo();
    logger.info(`Remove Geoman Layer`);
    Analytics.trackEvent('Leaflet Map', `[Leaflet Map] Remove Geoman Layer`);
  }

  private updateRegionInfo() {
    this.updatePhotosWithinRegion();
    this.regionInfoContent.setInput('photoCount', this.photosWithinRegion.size);
  }

  private regionExists(): boolean {
    return this.getNumberOfRegions() > 0;
  }

  private getNumberOfRegions(): number {
    return this.getGeoJsonPolygons().length;
  }

  private getGeoJsonPolygons() {
    return this.getLayersDrawnByGeoman()
      .map(layer => layer.toGeoJSON())
      .filter(geoJson => geoJson.geometry.type === 'Polygon');
  }

  private getLayersDrawnByGeoman() {
    const layers = L.PM.Utils.findLayers(this.map);
    const layersDrawnByGeoman = layers.filter(layer => layer._drawnByGeoman);
    return layersDrawnByGeoman;
  }

  private updatePhotosWithinRegion() {
    this.photosWithinRegion = new Set<Photo>();
    const geoJsonPolygons = this.getGeoJsonPolygons();
    geoJsonPolygons.forEach(geoJsonPolygon => {
      const photosWithinPolygon = this.photos.filter(photo => {
        const {latitude, longitude} = photo.exif.gpsInfo.latLng;
        return turf.booleanWithin(turf.point([longitude, latitude]), geoJsonPolygon);
      });
      photosWithinPolygon.forEach(photo => this.photosWithinRegion.add(photo));
    });
  }

  /**
   * The photo's marker, with its popup open in the middle of the map: at maxZoomToShowPhotos, or at the map's zoom when
   * `keepZoom`. The view is set before the group is added, which then adds the marker, in view.
   */
  private renderMarkerClusterGroupForSinglePhoto(photo: Photo, keepView: boolean, keepZoom: boolean): void {
    const markerClusterGroup = this.groupPhotoMarkers
      ? L.markerClusterGroup({ animate: false })
      : this.makeUngroupedMarkerGroup();
    const marker = this.createPhotoMarker(photo);
    markerClusterGroup.addLayer(marker);
    this.markerClusterGroup = markerClusterGroup;
    if (!keepView)
      this.map.setView(marker.getLatLng(), keepZoom ? this.map.getZoom() : maxZoomToShowPhotos, { animate: false });
    this.map.addLayer(markerClusterGroup);
    if (!keepView)
      this.centerOnPopup(this.openPhotoPopup(marker));
  }

  private renderMarkerClusterGroupForMultiplePhotos(photos: Photo[], keepView: boolean): void {
    const markerClusterGroup = L.markerClusterGroup({
      animate: true,              // Animation looks good for multiple photo case.
      maxClusterRadius: 120,      // Increase cluster radius so that markers are either clustered or individually placed without overlaps.
      spiderfyOnMaxZoom: false,   // Disable spiderfy
      zoomToBoundsOnClick: false  // Disable Leaflet.MarkerCluster's zoom behavior. Instead, this app controls zoom using cluster.zoomToBounds() with clusterclick event.
    });
    addEachMarker(photos, photo => markerClusterGroup.addLayer(this.createPhotoMarker(photo)), this.recordMarkerError);
    markerClusterGroup.on('clusterclick',  e => this.handleClusterClick(e));
    // Enter on a cluster, which Leaflet makes a button that Tab reaches, does what a click does. Leaflet.markercluster
    // fires a key on a cluster as clusterkeypress, which its own listener took only while its zoom or spiderfy on click
    // was on, both of which are off above.
    markerClusterGroup.on('clusterkeypress', (e: LeafletKeyboardEvent) => {
      if (e.originalEvent.key === 'Enter')
        this.handleClusterClick(e, { byKeyboard: true });
    });
    this.markerClusterGroup = markerClusterGroup;
    // Before the group is added, which then clusters the markers at the zoom of the view that shows them.
    const bounds = markerClusterGroup.getBounds();
    if (!keepView && bounds.isValid())
      this.map.fitBounds(bounds, { maxZoom: maxZoomToShowPhotos, animate: false });
    this.map.addLayer(markerClusterGroup);
  }

  private makeUngroupedMarkerGroup() {
    return L.markerClusterGroup({ animate: false, disableClusteringAtZoom: this.map.getMinZoom() });
  }

  /**
   * Markercluster still culls off-screen pins with clustering disabled. Add bounded batches to the live group so that
   * a map showing thousands of individual pins can paint and accept input before the last batch is mounted.
   */
  private renderUngroupedPhotos(photos: Photo[], keepView: boolean): void {
    const group = this.makeUngroupedMarkerGroup();
    if (!keepView) {
      const bounds = L.latLngBounds([]);
      addEachMarker(photos, photo => bounds.extend(this.photoPosition(photo)), this.recordMarkerError);
      if (bounds.isValid())
        this.map.fitBounds(bounds, { maxZoom: maxZoomToShowPhotos, animate: false });
    }
    this.markerClusterGroup = group;
    this.map.addLayer(group);

    const addBatch = (offset: number) => {
      const end = Math.min(offset + ungroupedMarkersPerFrame, photos.length);
      const markers: Marker[] = [];
      addEachMarker(photos.slice(offset, end), photo => markers.push(this.createPhotoMarker(photo)), this.recordMarkerError);
      group.addLayers(markers);
      if (end < photos.length) {
        this.ungroupedMarkerFrame = requestAnimationFrame(() => addBatch(end));
      } else if (this.ungroupedMarkerFrame !== null) {
        this.ungroupedMarkerFrame = null;
        this.revealPhotoToReveal();
      }
    };
    addBatch(0);
  }

  private recordMarkerError(error: unknown, photo: Photo): void {
    logger.errorNotRecorded(`Failed to add the marker of ${photo.path}`, error);
    recordUnhandledError(error, 'Renderer'); // The logged path stays out of analytics.
  }

  // When a marker cluster is clicked, this function is called.
  // This function zooms or shows a popup.
  // The condition to zoom or to show a popup corresponds with
  // the condition to call cluster.zoomToBounds() or cluster.spiderfy() in Leaflet.markercluster's source code.
  // Permalink to Leaflet.markercluster's repo as of Feb 3, 2023:
  // https://github.com/Leaflet/Leaflet.markercluster/blob/b2512acb4dcf444352ea258472ae05871c12eda7/src/MarkerClusterGroup.js#L856-L886
  // The popup gives the focus to its chosen tile, after a click as after Enter, as the picker of overlapping photos gives
  // it to its first photo: the cluster under the popup comes after the popup in the order of Tab (PhotosOfOpenPopup's
  // pane), so the popup could not be reached from it. After Enter, a zoom gives the focus to the map, whose cluster is
  // gone, as Leaflet.markercluster does.
  private handleClusterClick(e: LeafletEvent, { byKeyboard = false } = {}) {
    // The markers of the popup that the click has just closed are in the cluster again, if they go into it.
    this.photosOfOpenPopup.giveBackNow();
    const cluster = e.layer;
    const zoomToBounds = () => {
      cluster.zoomToBounds();
      if (byKeyboard)
        this.map.getContainer().focus({ preventScroll: true });
    };
    if (cluster._childClusters.length >= 2) {
      zoomToBounds();
      return;
    }
    if (cluster._childClusters.length === 1) {
      let bottomCluster = cluster;
      while (bottomCluster._childClusters.length === 1) {
        bottomCluster = bottomCluster._childClusters[0];
      }
      // Named as originalSpiderfyCondition because this is the condition when cluster.spiderfy() is called in Leaflet.markercluster
      const originalSpiderfyCondition = bottomCluster._zoom === this.map.getMaxZoom() && bottomCluster._childCount === cluster._childCount;
      if (!originalSpiderfyCondition) {
        zoomToBounds();
        return;
      }
    }
    // The code above handles the case to zoom, which is to call cluster.zoomToBounds().
    // The code below handles the case to show a popup, which corresponds with calling cluster.spiderfy() in Leaflet.markercluster.
    const popup = this.showPopupForMarkerCluster(cluster);
    this.viewerOfClusterPopup.get(popup)?.instance.focusChosenTile();
  }

  /**
   * Escape in a cluster's popup: the popup closes, and the cluster of its photos gets the focus, as the picker of
   * overlapping photos gives it back to its pin. Leaflet closes a popup with Escape only while the map's own element has
   * the focus.
   * TL;DR: The focus goes to the cluster once its photos are back among the others, which makes its element anew.
   * Details: The map keeps the photos of the popup open under it, apart from the other markers, and gives them back
   * once the popup has closed (PhotosOfOpenPopup.giveBack()), in a microtask: the cluster that shows them then, or the
   * photo's own marker at a zoom that shows it alone, is another element.
   */
  private dismissClusterPopup(): void {
    const popup = this.popupOpen;
    const markers = popup ? this.markersOfPopup.get(popup) : undefined;
    if (!popup || !markers?.length)
      return;
    const markerClusterGroup = this.markerClusterGroup;
    this.map.closePopup(popup);
    queueMicrotask(() => markerClusterGroup?.getVisibleParent(markers[0])?.getElement()?.focus({ preventScroll: true }));
  }

  /** Opens the popup of a cluster's photos, with the tile of the photo given chosen, or of the first one without. */
  private showPopupForMarkerCluster(cluster, chosenPhoto: Photo | null = null): Popup {
    const markers: Marker[] = cluster.getAllChildMarkers();
    const photos = markers.map(photoOf);
    let viewer = this.clusterViewers.get(cluster);
    if (viewer) {
      this.giveViewerPhotos(viewer, photos, chosenPhoto);
    } else {
      viewer = this.createMarkerContent(PhotoClusterViewerComponent, { photos, chosenPhoto, dismiss: () => this.dismissClusterPopup() });
      this.clusterViewers.set(cluster, viewer);
    }
    const popupContent: HTMLElement = viewer.location.nativeElement;
    const popup: Popup = L.popup({
      maxWidth: 100000,   // Set to some large number so that there is no maxWidth limit.
      offset: L.point(0, -10),
    }).setLatLng(cluster.getLatLng())
      .setContent(popupContent);
    // Before the popup opens, which takes its markers under it (configurePopups()).
    this.markersOfPopup.set(popup, markers);
    this.viewerOfClusterPopup.set(popup, viewer);
    return popup.openOn(this.map);
  }

  /**
   * Gives a cluster's viewer its photos again, after which it chooses the tile given, or the first one, as in a popup
   * that is opened for the first time.
   */
  private giveViewerPhotos(viewer: ComponentRef<PhotoClusterViewerComponent>, photos: Photo[], chosenPhoto: Photo | null): void {
    viewer.setInput('photos', photos);
    viewer.setInput('chosenPhoto', chosenPhoto);
    viewer.changeDetectorRef.detectChanges();
  }

  private photoPosition(photo: Photo): [number, number] {
    const { latitude, longitude } = photo.exif.gpsInfo.latLng;
    return [latitude, longitude];
  }

  private createPhotoMarker(photo: Photo): Marker {
    const marker: Marker = L.marker(this.photoPosition(photo), this.groupPhotoMarkers ? {
      icon: L.divIcon({
        popupAnchor: [0, -35],
        className: 'plm-leaflet-map-div-icon',
        html: createDivIconHtml(photo),
      }),
    } : {
      icon: individualPinIcon(),
      title: photo.name,
    });
    (marker.options as any).photo = photo;
    this.markers.set(photo.path, marker);

    if (this.groupPhotoMarkers) {
      marker.bindPopup(this.photoPopupContent(photo), { maxWidth: 100000 });
      keepPopupThroughZoom(marker);
      this.markersOfPopup.set(marker.getPopup(), [marker]);
      marker.on('popupopen', event => this.updateDivIconBackgroundColor(event, 'rgba( 63,  81, 181, .15)'));
      marker.on('popupclose', event => this.updateDivIconBackgroundColor(event, 'rgba(255, 255, 255, 1  )'));
    } else {
      marker.on('add', () => marker.getElement()?.setAttribute('aria-label', photo.name));
      marker.on('click', () => this.activateUngroupedMarker(marker));
      marker.on('keypress', (event: LeafletKeyboardEvent) => {
        if (event.originalEvent.key === 'Enter')
          this.activateUngroupedMarker(marker);
      });
      marker.on('popupopen', () => marker.getElement()?.classList.add('plm-pin-popup-open'));
      marker.on('popupclose', () => marker.getElement()?.classList.remove('plm-pin-popup-open'));
    }
    return marker;
  }

  /** Leaflet needs the component only when the popup opens. It reuses the same content on later opens. */
  private photoPopupContent(photo: Photo): () => HTMLElement {
    let viewer: ComponentRef<PhotoInfoViewerComponent> | undefined;
    return () => {
      viewer ??= this.createMarkerContent(PhotoInfoViewerComponent, { photo, place: 'leaflet-map-popup' });
      return viewer.location.nativeElement as HTMLElement;
    };
  }

  private openPhotoPopup(marker: Marker): Popup {
    if (this.groupPhotoMarkers) {
      marker.openPopup();
      return marker.getPopup();
    }

    // Ungrouped pins handle activation themselves. Click and Enter can show the picker, while Reveal opens the
    // requested photo directly. A standalone popup avoids Leaflet's automatic click/Enter handlers from bindPopup().
    let popup = this.ungroupedPhotoPopups.get(marker);
    if (!popup) {
      popup = L.popup({ maxWidth: 100000 }, marker).setLatLng(marker.getLatLng()).setContent(this.photoPopupContent(photoOf(marker)));
      this.ungroupedPhotoPopups.set(marker, popup);
      this.markersOfPopup.set(popup, [marker]);
    }
    return popup.openOn(this.map);
  }

  /**
   * The photo that a popup shows, which the View menu's Show Photo Taken Before and After start from: its marker's, or
   * the one whose tile is chosen in a cluster's popup; none in the picker of overlapping photos.
   */
  private photoShownBy(popup: Popup): Photo | null {
    if (popup === this.overlappingPhotoPickerPopup)
      return null;
    const viewer = this.viewerOfClusterPopup.get(popup);
    if (viewer)
      return viewer.instance.shownPhoto() ?? null;
    const markers = this.markersOfPopup.get(popup);
    return markers?.length === 1 ? photoOf(markers[0]) : null;
  }

  private activateUngroupedMarker(marker: Marker): void {
    if (this.popupOpen && this.popupOpen === this.ungroupedPhotoPopups.get(marker)) {
      this.map.closePopup(this.popupOpen);
      return;
    }
    const origin = this.map.latLngToLayerPoint(marker.getLatLng());
    const overlapping: Photo[] = [];
    for (const photo of this.photos) {
      const candidate = this.markers.get(photo.path);
      if (candidate ? !candidate.getElement()?.isConnected : this.ungroupedMarkerFrame === null)
        continue;
      // Include photos whose batch has not reached the live group yet, so the picker stays complete while pins appear.
      const point = this.map.latLngToLayerPoint(candidate?.getLatLng() ?? this.photoPosition(photo));
      if (Math.abs(point.x - origin.x) < individualPinSize && Math.abs(point.y - origin.y) < individualPinSize)
        overlapping.push(photo);
    }
    if (overlapping.length < 2) {
      this.openPhotoPopup(marker);
      return;
    }
    overlapping.sort((a, b) => a.path.localeCompare(b.path));
    this.showOverlappingPhotoPicker(marker, sortByShootingTime(overlapping));
  }

  private showOverlappingPhotoPicker(anchor: Marker, photos: readonly Photo[]): void {
    const popup: Popup = L.popup({ autoPan: false, maxWidth: 100000 }, anchor).setLatLng(anchor.getLatLng());
    let hoveredPin: Marker | undefined;
    const picker = this.leafletContentService.create(OverlappingPhotoPickerComponent, {
      photos,
      hoverPhoto: (photo: Photo | null) => {
        if (!photo) {
          hoveredPin?.remove();
          return;
        }
        const position = this.photoPosition(photo);
        // A pin in the tooltip pane is visible even where the rest of the pins, including the popup's anchor, overlap.
        hoveredPin ??= L.marker(position, {
          icon: individualPinIcon('plm-leaflet-map-ungrouped-icon plm-pin-tile-hovered'),
          pane: 'tooltipPane',
          interactive: false,
          keyboard: false,
          pmIgnore: true,
        });
        hoveredPin.setLatLng(position).addTo(this.map);
      },
      choosePhoto: (photo: Photo) => {
        const marker = this.markers.get(photo.path);
        if (marker) {
          this.openPhotoPopup(marker);
          marker.getElement()?.focus({ preventScroll: true });
        } else {
          this.map.closePopup(popup);
          this.revealRequests++;
          this.photoToReveal = { photo, move: 'toMiddle' };
        }
      },
      dismiss: () => {
        this.map.closePopup(popup);
        queueMicrotask(() => anchor.getElement()?.focus({ preventScroll: true }));
      },
    });
    // Keep just the clicked pin under the picker. Moving all candidates there would cluster them again.
    this.markersOfPopup.set(popup, [anchor]);
    this.overlappingPhotoPickerPopup = popup;
    popup.once('remove', () => {
      hoveredPin?.remove();
      if (this.overlappingPhotoPickerPopup === popup)
        this.overlappingPhotoPickerPopup = null;
      picker.destroy();
    });
    const element: HTMLElement = picker.location.nativeElement;
    popup.setContent(element).openOn(this.map);
    // A large picker near an edge needs to fit before its first button takes focus.
    const box = popup.getElement().getBoundingClientRect();
    const viewport = this.map.getContainer().getBoundingClientRect();
    if (box.left < viewport.left || box.right > viewport.right || box.top < viewport.top || box.bottom > viewport.bottom)
      this.centerOnPopup(popup);
    element.querySelector('button')?.focus({ preventScroll: true });
  }

  private updateDivIconBackgroundColor(event: PopupEvent, color: string) {
    const divIconHtml: HTMLDivElement = event.target.options.icon.options.html;
    const contentContainer = divIconHtml.querySelector('.plm-leaflet-map-div-icon-content-container') as HTMLDivElement;
    contentContainer.style.backgroundColor = color;
  }

  /**
   * Pans the map without an animation, so that the popup and its marker are in the middle of the map: for the popup of
   * a photo that the map renders alone, or reveals, rather than for one that a click on a marker opens, where the map
   * would move under the pointer. Based on the Stack Overflow answer in https://stackoverflow.com/a/23960984/7947548,
   * without the animation of its pan, which does not look good.
   * TL;DR: A popup too high for that ends 5 pixels below the map's top edge instead, as far as Leaflet keeps a popup
   * that it pans to (autoPanPadding).
   * Details: The point centered is half the popup's height above its marker, while the popup stands some 50 pixels above
   * its marker. A popup of the larger thumbnails, which takes nearly all the map's height (photo-info-viewer.component.scss),
   * began above the map's top edge.
   */
  private centerOnPopup(popup: Popup) {
    const px = this.map.project(popup.getLatLng());          // find the pixel location on the map where the popup anchor is
    px.y -= popup.getElement().clientHeight/2;               // find the height of the popup container, divide by 2, subtract from the Y axis of marker location
    this.map.panTo(this.map.unproject(px),{animate: false}); // pan to new center
    const pastTop = this.map.getContainer().getBoundingClientRect().top + 5 - popup.getElement().getBoundingClientRect().top;
    if (pastTop > 0)
      this.map.panBy([0, -pastTop], {animate: false});
  }

  /**
   * Lays the open popup out again at each new size of the map, whose room its thumbnail takes
   * (photo-info-viewer.component.scss): its width, and its place over its marker.
   * TL;DR: Only Leaflet's own steps that lay a popup out and place it, not Popup.update().
   * Details: Leaflet sets a popup's width when it lays the popup out, as wide as its content is then: a thumbnail that
   * grew with the map would run past its edge. Popup.update() does that too, but also puts the content in again, which
   * scrolls the tiles of a cluster's popup back to their top, and pans the map to the popup, which would move the map
   * at each step of a gutter's drag and bring back a popup left out of view. The steps are not Leaflet's API.
   */
  private layOutPopupAtEachSize(): void {
    this.map.on('resize', () => this.map.eachLayer(layer => {
      if (!(layer instanceof L.Popup))
        return;
      const popup = layer as Popup & { _updateLayout(): void, _updatePosition(): void };
      popup._updateLayout();
      popup._updatePosition();
    }));
  }

  //#region --- Reveal ---
  /** A request to reveal a photo, which is pinned by then (PhotoRevealService). */
  private handleRevealInMapRequested(request: MapRevealRequest): void {
    logger.info(`Reveal ${request.photo.path}, moving the map ${request.move === 'asClick' ? 'as a click does' : 'to have it in the middle'}`);
    this.revealRequests++;
    this.photoToReveal = { ...request, takesFocus: this.hasFocusOnPhotos() };
    this.revealPhotoToReveal();
  }

  /**
   * A request to show no popup, for a photo that the map does not show, which Show Photo Taken Before or After goes to
   * (PhotoRevealService.revealInMapWithoutPinning()): the popup open closes, and a reveal still to come is forgotten.
   * The focus, if the popup had it, goes to the map, from which the next photo revealed takes it (hasFocusOnPhotos()),
   * rather than to the window's body with the popup.
   */
  private handleMapPopupCloseRequested(): void {
    logger.info('Close the popup, for a photo that the map does not show');
    this.revealRequests++;
    this.photoToReveal = null;
    const popupHadFocus = !!this.popupOpen?.getElement()?.contains(document.activeElement);
    this.map?.closePopup();
    if (popupHadFocus)
      this.map.getContainer().focus({ preventScroll: true });
  }

  /**
   * Whether the keyboard's focus is on the map's photos: a tile or a button of a popup, a marker, a cluster, or the map
   * itself, rather than on one of the map's controls or out of the map. A reveal then takes it to what shows the photo
   * revealed (focusRevealed()), so that a screen reader says the photo that Show Photo Taken Before or After goes to,
   * and the focus is not lost with the popup that closes.
   */
  private hasFocusOnPhotos(): boolean {
    const focused = document.activeElement;
    return !!focused && !!this.map?.getContainer().contains(focused) && !focused.closest('.leaflet-control-container');
  }

  /**
   * Gives the focus to what shows the photo that a reveal has shown: the chosen tile of a cluster's popup, or the
   * photo's marker, as the picker of overlapping photos gives it to the marker of the photo chosen.
   */
  private focusRevealed(popup: Popup, marker: Marker): void {
    const viewer = this.viewerOfClusterPopup.get(popup);
    if (viewer)
      viewer.instance.focusChosenTile();
    else
      marker.getElement()?.focus({ preventScroll: true });
  }

  /** Whether the map shows the photos that are pinned now, with no render to come. */
  private showsPinnedPhotos(): boolean {
    return !this.isRenderPending && this.ungroupedMarkerFrame === null
      && this.pinnedPhotosToRender === this.pinnedPhotoService.pinnedPhotos();
  }

  /** Reveals the photo to reveal, once the map shows the photos pinned now: right away, or after it has rendered them. */
  private revealPhotoToReveal(): void {
    const request = this.photoToReveal;
    if (!request || !this.showsPinnedPhotos())
      return;

    this.photoToReveal = null;
    const marker = this.markers.get(request.photo.path);
    if (marker)
      this.revealMarker(marker, request.photo, request.move, request.takesFocus ?? false);
    else
      logger.warn(logged`Cannot reveal ${request.photo.path}, which is not on the map.`);
  }

  /**
   * Shows a photo's marker as a click on it shows it: with its popup open; or, for a photo taken at the place of
   * others, with the popup of their cluster, with the photo's tile chosen. For `move` 'toMiddle', the map moves there
   * without an animation, to the zoom level at which the marker or that cluster is shown (viewToReveal()), keeping a
   * higher one, and the popup is in the middle of the map, with its marker, as the popup of a folder's only photo is.
   * For 'asClick', the map stays where it is when it shows the marker by itself, or the photo in the popup open, as
   * after a click on the marker or the tile; elsewhere, it moves as for 'toMiddle'.
   * A later request to reveal a photo or to close the popup, which comes before the map is still, ends this one.
   * When `takesFocus`, the focus goes to what shows the photo then (focusRevealed()).
   */
  private revealMarker(marker: Marker, photo: Photo, move: MapRevealMove, takesFocus: boolean): void {
    const map = this.map;
    const markerClusterGroup = this.markerClusterGroup;
    const request = this.revealRequests;
    const takeFocusTo = (popup: Popup) => {
      if (takesFocus)
        this.focusRevealed(popup, marker);
    };
    this.whenStill(map, markerClusterGroup, () => {
      if (request !== this.revealRequests)
        return;
      if (this.popupOpen !== this.overlappingPhotoPickerPopup && this.photosOfOpenPopup.shows(marker)) {
        this.revealInPopupOpen(photo, move);
        if (this.viewerOfClusterPopup.has(this.popupOpen))
          takeFocusTo(this.popupOpen);
        return;
      }
      if (move === 'asClick' && this.isMarkerOnScreen(marker, map.getContainer().getBoundingClientRect())) {
        // Leaflet pans the map as much as the popup needs to be in view, as for a click (autoPan).
        takeFocusTo(this.openPhotoPopup(marker));
        return;
      }
      const view = viewToReveal(marker as unknown as ClusteredMarker, map.getMaxZoom());
      this.userZoom?.cancel();
      map.setView(view.center, Math.max(map.getZoom(), view.zoom), { animate: false });
      this.whenStill(map, markerClusterGroup, () => {
        if (request !== this.revealRequests)
          return;
        const shown = markerClusterGroup.getVisibleParent(marker);
        if (shown === marker) {
          const popup = this.openPhotoPopup(marker);
          this.centerOnPopup(popup);
          takeFocusTo(popup);
        } else if (shown) {
          const popup = this.showPopupForMarkerCluster(shown, photo);
          this.centerOnPopup(popup);
          takeFocusTo(popup);
        } else {
          logger.warn(logged`Cannot reveal ${photo.path}, whose marker is not shown.`);
        }
      });
    });
  }

  /**
   * Reveals a photo that the popup open shows, whose marker the map keeps under the popup at every zoom
   * (PhotosOfOpenPopup): its tile is chosen in a cluster's popup, and the popup comes to the middle of the map, unless
   * `move` is 'asClick', which leaves the map as a click on the tile does.
   */
  private revealInPopupOpen(photo: Photo, move: MapRevealMove): void {
    const popup = this.popupOpen;
    const viewer = this.viewerOfClusterPopup.get(popup);
    if (viewer)
      this.giveViewerPhotos(viewer, this.markersOfPopup.get(popup).map(photoOf), photo);
    if (move === 'toMiddle')
      this.centerOnPopup(popup);
  }

  /**
   * Calls `callback` once the map and its clusters have stopped moving, unless the map renders other markers before.
   * TL;DR: Leaflet does not change its view while it animates a zoom, and Leaflet.markercluster moves its markers for a
   * moment after each zoom.
   * Details:
   * - Leaflet ignores setView() while it animates a zoom (_tryAnimatedZoom() in leaflet/src/map/Map.js), such as the
   *   one to the initial maximum zoom level after the map has rendered photos close to each other. It starts that
   *   animation in the next animation frame, so this waits for a frame before it looks, and looks again after each
   *   move.
   * - Leaflet.markercluster splits and merges its clusters after a zoom, and moves the markers that come out of a
   *   cluster from the cluster's place to their own, for a moment after which it fires animationend.
   */
  private whenStill(map: LeafletMap, markerClusterGroup: any, callback: () => void): void {
    const check = () => requestAnimationFrame(() => {
      if (map !== this.map || markerClusterGroup !== this.markerClusterGroup)
        return; // Rendered again: the marker that was to be revealed is gone.
      if ((map as any)._animatingZoom)
        map.once('moveend', check);
      else if (markerClusterGroup?._inZoomAnimation > 0)
        markerClusterGroup.once('animationend', check);
      else
        callback();
    });
    check();
  }
  //#endregion --- Reveal ---
}
