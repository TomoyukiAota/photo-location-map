import { inject, Service } from '@angular/core';
import { bridge } from '../../../../src-shared/bridge/plm-bridge';
import { IpcParams } from '../../../../src-shared/ipc/ipc-params';
import { Logger } from '../../../../src-shared/log/logger';
import { DirectoryTreeViewSelectionService } from '../../directory-tree-view/directory-tree-view-selection.service';
import { Photo } from '../model/photo.model';
import { haveSamePaths } from './same-photos';

@Service()
export class PhotoSelectionHistoryService {
  private directoryTreeViewSelectionService = inject(DirectoryTreeViewSelectionService);

  private history: Photo[][] = [];
  private redoableStates: Photo[][] = [];
  private isUndoRedoInProgress = false;

  public reset() {
    this.history.length = 0;
    this.redoableStates.length = 0;
    this.updateUndoRedoMenus();
  }

  /**
   * Adds the photos as the latest state, unless they are at the paths of the latest state, in any order, as when Select
   * Only This is repeated. After a reset, the first photos are a state whatever their paths: a folder opened again
   * selects the paths selected before, which Undo goes back to.
   */
  public add(photos: Photo[]) {
    if (this.isUndoRedoInProgress) {
      this.isUndoRedoInProgress = false;
      return;
    }
    const latest = this.history.at(-1);
    if (latest && haveSamePaths(latest, photos))
      return;
    this.history.push(photos);
    this.redoableStates.length = 0;
    this.updateUndoRedoMenus();
  }

  public undo(): void {
    if (!this.isUndoable) return;
    this.isUndoRedoInProgress = true;
    Logger.info('Undoing Photo Selection.');
    const currentPhotos = this.history.pop();
    this.redoableStates.push(currentPhotos);
    const previousPhotos = this.history[this.history.length - 1];
    const photoPaths = this.getPhotoPaths(previousPhotos);
    this.directoryTreeViewSelectionService.select(photoPaths);
    this.updateUndoRedoMenus();
  }

  public redo(): void {
    if (!this.isRedoable) return;
    this.isUndoRedoInProgress = true;
    Logger.info('Redoing Photo Selection.');
    const photos = this.redoableStates.pop();
    this.history.push(photos);
    const photoPaths = this.getPhotoPaths(photos);
    this.directoryTreeViewSelectionService.select(photoPaths);
    this.updateUndoRedoMenus();
  }

  private updateUndoRedoMenus(): void {
    const ipcParams: IpcParams.PhotoSelection.UpdateUndoRedoMenus = {
      isUndoMenuEnabled: this.isUndoable,
      isRedoMenuEnabled: this.isRedoable,
    };
    bridge().menus.updateUndoRedo(ipcParams)
      .catch(error => Logger.error('Failed to update the Undo and Redo menus.', error));
  }

  private get isUndoable(): boolean {
    return this.history.length >= 2; // Undoable from 2nd state. 1st state cannot be undone since it does not have the previous state.
  }

  private get isRedoable(): boolean {
    return this.redoableStates.length >= 1;
  }

  private getPhotoPaths(photos: Photo[]): string[] {
    return photos.map(photo => photo.path);
  }
}
