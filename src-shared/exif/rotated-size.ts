/** A width and a height, in pixels. */
export interface Size {
  readonly width: number;
  readonly height: number;
}

/**
 * The size of an image of `srcWidth` × `srcHeight` as it is shown turned as EXIF's Orientation says: its sides
 * swapped for 5 to 8, which turn it by a quarter, and kept for the others.
 */
export function getRotatedSize(srcWidth: number, srcHeight: number, orientation: number): Size {
  return 4 < orientation && orientation < 9
    ? { width: srcHeight, height: srcWidth }
    : { width: srcWidth, height: srcHeight };
}
