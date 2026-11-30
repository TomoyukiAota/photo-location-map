import type { Exif } from '../../src/app/shared/model/exif.model.js';

// Construction tests do not decode files. Real EXIF behavior remains covered
// in Electron-Mocha and the photo-loading Playwright scenarios.

export interface PhotoToRead {
  readonly path: string;
  readonly modifiedMs: number;
}

export function fetchExifOfPhotos(_photos: readonly PhotoToRead[], _lastOfFolder: boolean): Promise<Exif[]> {
  throw new Error('EXIF decoding requires the real Electron test environment');
}

export function fetchExifUsingExifr(_filePath: string, _modifiedMs: number): Promise<Exif> {
  throw new Error('EXIF decoding requires the real Electron test environment');
}
