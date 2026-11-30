import assert from 'assert';
import type { DirectoryTree } from 'directory-tree';
import * as fs from 'fs';
import * as path from 'path';
import { DirTreeObjectRecorder } from '../../../src-shared/dir-tree-object-recorder/dir-tree-object-recorder.js';
import { createDirectoryTree } from '../../../src-shared/dir-tree/create-directory-tree.js';
import { convertToFlattenedDirTree } from '../../../src-shared/dir-tree/dir-tree-util.js';
import { repositoryPath } from '../../test-util/repository.js';

/** A file of a flattened tree, as directory-tree gives it: its extension in lower case, with the dot. */
function file(filePath: string): DirectoryTree {
  return { path: filePath, name: path.posix.basename(filePath), type: 'file', size: 0,
    extension: path.posix.extname(filePath).toLowerCase() } as DirectoryTree;
}


describe('DirTreeObjectRecorder', () => {
  it('getNumbersToRecord should pair a photo with the movie at its path, without regard to case', () => {
    // Arrange
    const flattenedDirTree = [
      { path: '/photos', name: 'photos', type: 'directory', size: 0 } as DirectoryTree,
      file('/photos/a/IMG_0001.JPG'), file('/photos/a/IMG_0001.MOV'),
      file('/photos/a/img_0002.jpg'), file('/photos/a/IMG_0002.mov'),
      file('/photos/a/IMG_0003.HEIC'), file('/photos/a/IMG_0003.MOV'),
      file('/photos/a/IMG_0004.JPG'),
      file('/photos/a/IMG_0005.MOV'),
      file('/photos/a/IMG_0006.JPG'), file('/photos/b/IMG_0006.MOV'),  // The movie is in another folder.
      file('/photos/a/IMG_0007.JPG'), file('/photos/a/IMG_0007.MP4'),  // The count is of MOV movies only.
    ];

    // Act
    const numberOf = DirTreeObjectRecorder.getNumbersToRecord(flattenedDirTree);

    // Assert
    assert.equal(numberOf.livePhotos.jpeg, 2);
    assert.equal(numberOf.livePhotos.heif, 1);
  });

  it('getNumbersToRecord should count the Live Photos of 100,000 photos in a time in proportion to them', () => {
    // Arrange: 100,000 photos in folders of 200, every hundredth with its movie.
    const flattenedDirTree: DirectoryTree[] = [];
    for (let index = 0; index < 100_000; index++) {
      const folder = `/Volumes/Photos/${String(Math.floor(index / 200)).padStart(4, '0')}`;
      flattenedDirTree.push(file(`${folder}/IMG_${String(index).padStart(6, '0')}.JPG`));
      if (index % 100 === 0)
        flattenedDirTree.push(file(`${folder}/IMG_${String(index).padStart(6, '0')}.MOV`));
    }

    // Act
    const start = performance.now();
    const numberOf = DirTreeObjectRecorder.getNumbersToRecord(flattenedDirTree);
    const elapsedMs = performance.now() - start;

    // Assert: each photo's movie looked for among all the paths took 48 s on an Apple M5, and a Set about 0.1 s.
    assert.equal(numberOf.livePhotos.jpeg, 1000);
    assert.ok(elapsedMs < 5000, `Counting took ${Math.round(elapsedMs)} ms.`);
  });

  it('getNumbersToRecord should handle files in dir-tree-object-recorder-test-resource folder', () => {
    // Arrange
    const testResourceDirectory = repositoryPath('test', 'test-resources', 'dir-tree-object-recorder-test-resource');
    const dirTreeObject = createDirectoryTree(testResourceDirectory);
    const flattenedDirTree = convertToFlattenedDirTree(dirTreeObject);

    // Act
    const numberOf = DirTreeObjectRecorder.getNumbersToRecord(flattenedDirTree);

    // Assert
    assert.equal(numberOf.totalItems, 28);
    assert.equal(numberOf.directories, 11);
    assert.equal(numberOf.files, 17);

    assert.equal(numberOf.photos.jpeg, 7);
    assert.equal(numberOf.photos.tiff, 2);
    assert.equal(numberOf.photos.png, 1);
    assert.equal(numberOf.photos.heif, 3);
    assert.equal(numberOf.photos.webp, 1);
    assert.equal(numberOf.photos.total, (7 + 2 + 1 + 3 + 1));
    assert.equal(numberOf.photos.supportedPercentage, '71.429');

    assert.equal(numberOf.livePhotos.jpeg, 1);
    assert.equal(numberOf.livePhotos.heif, 1);
    assert.equal(numberOf.livePhotos.total, (1 + 1));
  });

  it('getNumbersToRecord should handle an empty folder', () => {
    // Arrange
    const emptyDirectory = repositoryPath('test', 'test-resources', 'empty-folder');
    fs.mkdirSync(emptyDirectory, { recursive: true });
    const dirTreeObject = createDirectoryTree(emptyDirectory);
    const flattenedDirTree = convertToFlattenedDirTree(dirTreeObject);

    // Act
    const numberOf = DirTreeObjectRecorder.getNumbersToRecord(flattenedDirTree);

    // Assert
    assert.equal(numberOf.totalItems, 1);
    assert.equal(numberOf.directories, 1);
    assert.equal(numberOf.files, 0);

    assert.equal(numberOf.photos.jpeg, 0);
    assert.equal(numberOf.photos.tiff, 0);
    assert.equal(numberOf.photos.png, 0);
    assert.equal(numberOf.photos.heif, 0);
    assert.equal(numberOf.photos.webp, 0);
    assert.equal(numberOf.photos.total, 0);
    assert.equal(numberOf.photos.supportedPercentage, 'N/A (No photos loaded)');

    assert.equal(numberOf.livePhotos.jpeg, 0);
    assert.equal(numberOf.livePhotos.heif, 0);
    assert.equal(numberOf.livePhotos.total, 0);
  });

  it('getFileCountsByExtension should count every file by its extension as written', () => {
    // Arrange
    const testResourceDirectory = repositoryPath('test', 'test-resources', 'dir-tree-object-recorder-test-resource');
    const flattenedDirTree = convertToFlattenedDirTree(createDirectoryTree(testResourceDirectory));

    // Act
    const counts = DirTreeObjectRecorder.getFileCountsByExtension(flattenedDirTree);

    // Assert
    const total = Array.from(counts.values()).reduce((sum, count) => sum + count, 0);
    assert.equal(total, 17);  // Every file, as in numberOf.files above.
    assert.ok(Array.from(counts.keys()).every(extension => !extension.startsWith('.')));
    assert.equal(counts.get('webp'), 1);
    assert.equal(counts.get('MOV'), 2);  // Case is kept: "Live Photos.MOV".
    assert.equal(counts.get('JPG'), 1);
    assert.equal(counts.get('jpg'), 1);
    assert.equal(counts.get('mov'), undefined);
  });
});
