import { cssString } from './css-string.js';

describe('cssString', () => {
  it('quotes a text', () => {
    expect(cssString('サムネイルを生成中...')).toBe('"サムネイルを生成中..."');
  });

  it('escapes the quotes and backslashes in a text, and writes a line break as CSS does', () => {
    expect(cssString('a "b" \\ c\nd')).toBe('"a \\"b\\" \\\\ c\\A d"');
  });
});
