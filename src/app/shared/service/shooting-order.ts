import {
  compareByShootingTime,
  compareNames,
  shootingTimeOf,
} from '../../directory-tree-view/dir-tree-view-sort/dir-tree-view-sort-comparison';
import { NestedNode } from '../../directory-tree-view/directory-tree-view.model';
import { Photo } from '../model/photo.model';

/** Files by their paths, in the order that they were taken (shootingOrderOf()). */
export interface ShootingOrder {
  readonly paths: readonly string[];
  /** Where each path is in `paths`. */
  readonly indexes: ReadonlyMap<string, number>;
}

/** The order of two paths of the same name and time: by their letters, whatever their case, then by their case. */
export function comparePaths(a: string, b: string): number {
  return compareNames(a, b) || (a < b ? -1 : a > b ? 1 : 0);
}

/**
 * The files in the folder tree's order "By Date Taken", ascending, over the whole opened folder rather than within each
 * of its folders: a trip from its beginning to its end, whatever subfolders its photos are in. Select Previous and
 * Select Next go through the photos with a location in this order, and Show Photo Taken Before and After through every
 * photo.
 * TL;DR: By the shooting time of the tree's sort, DateTimeOriginal or the file's modified time, and by name for files
 * taken at the same time, as in the tree (dir-tree-view-sort-comparison.ts).
 * Details: Files of the same time and name, in two subfolders, are in the order of their paths.
 */
export function shootingOrderOf(files: readonly NestedNode[], photoOf: (path: string) => Photo | null): ShootingOrder {
  const keys = files.map(node => ({
    path: node.path,
    name: node.name,
    shootingTime: shootingTimeOf(photoOf(node.path), node.fsStats.mtime),
  }));
  keys.sort((a, b) => compareByShootingTime(a, b) || comparePaths(a.path, b.path));
  const paths = keys.map(key => key.path);
  return { paths, indexes: new Map(paths.map((path, index) => [path, index])) };
}

/** The path just before (-1) or just after (1) `path` in the order: null past either end, and for a path not in it. */
export function neighborIn(order: ShootingOrder, path: string, offset: -1 | 1): string | null {
  const index = order.indexes.get(path);
  return index === undefined ? null : order.paths[index + offset] ?? null;
}
