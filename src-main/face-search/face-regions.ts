import { open } from 'node:fs/promises';
import * as path from 'path';
import { hasWhole, readPhotoTags, xmpOptions } from '../exif/photo-tags.js';
import { FilenameExtension } from '../../src-shared/filename-extension/filename-extension.js';

/** A value of XMP as ExifReader gives one: `value` holds a struct's fields, or a bag's items, an array. */
interface XmpValue {
  readonly value?: unknown;
}

/** The value at `names`, field after field of the structs, in `xmp`; undefined where there is none. */
function at(xmp: unknown, ...names: string[]): XmpValue | undefined {
  let value: unknown = xmp;
  for (const [index, name] of names.entries()) {
    const struct = index === 0 ? value : (value as XmpValue | undefined)?.value;
    value = typeof struct === 'object' && struct !== null ? (struct as Record<string, unknown>)[name] : undefined;
  }
  return typeof value === 'object' && value !== null ? value as XmpValue : undefined;
}

/** The items of a bag of XMP, as ExifReader gives one: an array of the items, each of its fields. */
function itemsOf(bag: XmpValue | undefined): Record<string, XmpValue | undefined>[] {
  const items = Array.isArray(bag?.value) ? bag.value : [];
  return items.filter((item): item is Record<string, XmpValue | undefined> => typeof item === 'object' && item !== null);
}

/**
 * Whether a photo's XMP, as ExifReader gives it (`xmp` of its expanded tags), marks a face.
 * TL;DR: A region of the Metadata Working Group whose type is Face, or a region of Microsoft's People tags.
 * Details:
 * - The Metadata Working Group's regions (mwg-rs:Regions) are what Lightroom, digiKam, Picasa and ExifTool write, and
 *   iPhones, with Apple's own extensions, by ExifTool's documentation. A region of another type, Pet, Focus or
 *   BarCode, marks no face.
 * - Microsoft's People tags (MP:RegionInfo), from Windows Photo Gallery, mark people: each region is a face.
 * - Both are written with or without a name: a face that was found but not named counts too.
 * - ExifReader names the fields without their namespaces' prefixes: Regions and its RegionList, of the Metadata Working
 *   Group, and RegionInfo and its Regions, of Microsoft.
 */
export function hasFaceRegionIn(xmp: unknown): boolean {
  if (itemsOf(at(xmp, 'Regions', 'RegionList')).some(region => region.Type?.value === 'Face'))
    return true;
  return itemsOf(at(xmp, 'RegionInfo', 'Regions')).length > 0;
}

/**
 * Whether the photo's metadata marks a face, which the search for faces then takes as found without looking.
 * TL;DR: JPEG files only, whose XMP is read with ExifReader (src-main/exif/photo-tags.ts). False for any other file, and
 * for one that cannot be read.
 * Details: The XMP is read from the first bytes of the file, as far as its first XMP segment, which exifr 7.1.3 lost,
 * with the rest of the metadata, where the segment started within the last 37 bytes of its first 64 KiB (exifr's issue
 * 141). ExifReader reads a HEIF file's XMP too, an item of its own, which the search does not take yet: it looks for
 * faces in a HEIF photo as in any other.
 */
export async function hasFaceRegion(filePath: string): Promise<boolean> {
  if (!FilenameExtension.isJpeg(path.extname(filePath).toLowerCase()))
    return false;
  try {
    const handle = await open(filePath, 'r');
    try {
      const { size } = await handle.stat();
      const { tags } = await readPhotoTags(handle, size, xmpOptions, (read, length) => hasWhole(read, 'xmp', length));
      return hasFaceRegionIn(tags.xmp);
    } finally {
      await handle.close();
    }
  } catch {
    return false; // The search looks for faces in it as in a photo without regions.
  }
}
