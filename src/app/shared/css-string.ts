/**
 * A text as a string of CSS, in its quotes, for a custom property whose value a style shows with `content`, as the
 * text under the picture that stands in for a thumbnail (photo-info-viewer.component.scss). A quote or a backslash in
 * the text is escaped, and a line break is written as CSS writes one: in its own form, it would end the string, and
 * the style would drop the declaration.
 */
export function cssString(text: string): string {
  return `"${text.replace(/[\\"]/g, '\\$&').replace(/\n/g, '\\A ')}"`;
}
