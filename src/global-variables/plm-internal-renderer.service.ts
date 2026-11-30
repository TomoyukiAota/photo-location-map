import { inject, Service } from '@angular/core';
import { MatDialog } from '@angular/material/dialog';
import { Logger } from '../../src-shared/log/logger';
import { AboutBoxComponent } from '../app/about-box/about-box.component';
import { DirectoryTreeViewSelectionService } from '../app/directory-tree-view/directory-tree-view-selection.service';
import { FaceSearchService } from '../app/face-search/face-search.service';
import { SettingsDialogService } from '../app/settings-dialog/service/settings-dialog.service';
import { OpenAfterLaunchService } from '../app/shared/service/open-after-launch.service';
import { PhotoSelectionHistoryService } from '../app/shared/service/photo-selection-history.service';
import { SelectPreviousNextService } from '../app/shared/service/select-previous-next.service';
import { ShowPreviousNextService } from '../app/shared/service/show-previous-next.service';
import { WelcomeDialogComponent } from '../app/welcome-dialog/welcome-dialog.component';
import {
  PlmInternalRenderer,
  PlmInternalRendererAboutBox,
  PlmInternalRendererPhotoSelection,
  PlmInternalRendererRecordAtAppLaunch,
  PlmInternalRendererSettingsDialog,
  PlmInternalRendererWelcomeDialog
} from './global-variable-for-internal-use-in-renderer';

@Service()
export class PlmInternalRendererService {
  private dialog = inject(MatDialog);
  private settingsDialogService = inject(SettingsDialogService);
  private directoryTreeViewSelectionService = inject(DirectoryTreeViewSelectionService);
  private openAfterLaunchService = inject(OpenAfterLaunchService);
  private photoSelectionHistoryService = inject(PhotoSelectionHistoryService);
  // Made with this service, at the start: it enables the Selection menu's Select Previous and Select Next.
  private selectPreviousNextService = inject(SelectPreviousNextService);
  // Made with this service, at the start: it enables the View menu's Show Photo Taken Before and After.
  private showPreviousNextService = inject(ShowPreviousNextService);
  // Made with this service, at the start: it enables the Selection menu's Narrow Down to Photos with Faces.
  private faceSearchService = inject(FaceSearchService);

  public initialize(): void {
    window.plmInternalRenderer = window.plmInternalRenderer || new PlmInternalRenderer();

    window.plmInternalRenderer.recordAtAppLaunch = window.plmInternalRenderer.recordAtAppLaunch || new PlmInternalRendererRecordAtAppLaunch();
    window.plmInternalRenderer.recordAtAppLaunch.handleRecordAtAppLaunchFinished = () => this.handleRecordAtAppLaunchFinished();

    window.plmInternalRenderer.aboutBox = window.plmInternalRenderer.aboutBox || new PlmInternalRendererAboutBox();
    window.plmInternalRenderer.aboutBox.showAboutBox = () => this.showAboutBox();

    window.plmInternalRenderer.settingsDialog = window.plmInternalRenderer.settingsDialog || new PlmInternalRendererSettingsDialog();
    window.plmInternalRenderer.settingsDialog.showSettingsDialog = () => this.showSettingsDialog();

    window.plmInternalRenderer.welcomeDialog = window.plmInternalRenderer.welcomeDialog || new PlmInternalRendererWelcomeDialog();
    window.plmInternalRenderer.welcomeDialog.showWelcomeDialog = () => this.showWelcomeDialog();

    window.plmInternalRenderer.photoSelection = window.plmInternalRenderer.photoSelection || new PlmInternalRendererPhotoSelection();
    window.plmInternalRenderer.photoSelection.undo = () => this.undoPhotoSelection();
    window.plmInternalRenderer.photoSelection.redo = () => this.redoPhotoSelection();
    window.plmInternalRenderer.photoSelection.selectOnlyThis = (photoPath) => this.selectOnlyThis(photoPath);
    window.plmInternalRenderer.photoSelection.selectPrevious = () => this.selectPreviousNextService.selectPreviousOfSelectedPhoto();
    window.plmInternalRenderer.photoSelection.selectNext = () => this.selectPreviousNextService.selectNextOfSelectedPhoto();
    window.plmInternalRenderer.photoSelection.narrowDownToPhotosWithFaces = () => void this.faceSearchService.narrowDownSelectedPhotos();
  }

  public destroy(): void {
    window.plmInternalRenderer.recordAtAppLaunch.handleRecordAtAppLaunchFinished = null;
    window.plmInternalRenderer.aboutBox.showAboutBox = null;
    window.plmInternalRenderer.settingsDialog.showSettingsDialog = null;
    window.plmInternalRenderer.welcomeDialog.showWelcomeDialog = null;
    window.plmInternalRenderer.photoSelection = null;
  }

  private handleRecordAtAppLaunchFinished() {
    // noinspection JSIgnoredPromiseFromCall
    this.openAfterLaunchService.openAfterLaunchIfNeeded();
  }

  private showAboutBox(): void {
    this.dialog.open(AboutBoxComponent, {
      width: '600px',
      // Its height in English. A translation whose texts take more lines makes the dialog taller, instead of
      // cutting off what is at its bottom.
      minHeight: '420px',
      panelClass: 'custom-dialog-container',
      autoFocus: false,
      restoreFocus: false
    });
    Logger.info('Displayed About Box.');
  }

  private showSettingsDialog() {
    this.settingsDialogService.open();
  }

  private showWelcomeDialog(): void {
    this.dialog.open(WelcomeDialogComponent, {
      width: '620px',
      // Its height in English. A translation whose texts take more lines makes the dialog taller, instead of
      // cutting off its OK button, as a fixed height did in Japanese.
      minHeight: '495px',
      panelClass: 'custom-dialog-container',
      autoFocus: false,
      restoreFocus: false,
      disableClose: true
    });
    Logger.info('Displayed Welcome Dialog.');
  }

  private undoPhotoSelection() {
    this.photoSelectionHistoryService.undo();
    Logger.debug(`Called PlmInternalRendererService::undoPhotoSelection`);
  }

  private redoPhotoSelection() {
    this.photoSelectionHistoryService.redo();
    Logger.debug(`Called PlmInternalRendererService::redoPhotoSelection`);
  }

  private selectOnlyThis(photoPath: string) {
    this.directoryTreeViewSelectionService.select([photoPath]);
    Logger.debug(`Called PlmInternalRendererService::selectOnlyThis for ${photoPath}`);
  }
}
