import { open } from 'node:fs/promises';
import type {
  PhotoDataViewerCr3Photo,
  PhotoDataViewerExifValue,
} from '../../src-shared/photo-data-viewer/photo-data-viewer-bridge.js';
import { readCr3Container } from '../cr3/cr3-container.js';
import { readCr3Metadata } from '../cr3/cr3-metadata.js';
import { readCr3PreviewFrom } from '../cr3/cr3-preview.js';
import { showablePathIn } from '../file-server/photo-files.js';
import { userChosenFolderPaths } from '../ipc/user-chosen-folders.js';

/** EXIF can include binary data and vendor-specific objects. Pass only values the viewer can display. */
function displayable(value: unknown): PhotoDataViewerExifValue | undefined {
  if (value === null)
    return null;
  if (typeof value === 'string' || typeof value === 'boolean')
    return value;
  if (typeof value === 'number' && Number.isFinite(value))
    return value;
  if (value instanceof Date && Number.isFinite(value.getTime()))
    return value;
  const array = Array.isArray(value) || (ArrayBuffer.isView(value) && 'length' in value)
    ? value as ArrayLike<unknown> : undefined;
  if (array && array.length <= 64) {
    const values = Array.from(array);
    if (values.every((item): item is number => typeof item === 'number' && Number.isFinite(item)))
      return values;
  }
  return undefined;
}

function viewerExif(metadata: Record<string, unknown>): Record<string, PhotoDataViewerExifValue> | null {
  const entries = Object.entries(metadata).flatMap(([key, value]) => {
    const shown = displayable(value);
    return shown === undefined ? [] : [[key, shown] as const];
  });
  return entries.length ? Object.fromEntries(entries) : null;
}

/** Returns the CR3's EXIF and file details, independently of whether a JPEG preview is available. */
export async function readCr3PhotoForViewer(filePath: string, name: string): Promise<PhotoDataViewerCr3Photo> {
  const allowedPath = await showablePathIn(filePath, userChosenFolderPaths());
  if (!allowedPath)
    throw new Error('Photo Data Viewer can only open a photo in a folder that the user opened.');
  const handle = await open(allowedPath, 'r');
  try {
    const { size, mtimeMs: lastModified } = await handle.stat();
    const container = await readCr3Container(handle);
    const [metadata, preview] = await Promise.all([
      readCr3Metadata(handle, container.metadata, true),
      readCr3PreviewFrom(handle, container, true),
    ]);
    return { kind: 'cr3', name, size, lastModified, exif: viewerExif(metadata), preview };
  } finally {
    await handle.close();
  }
}
