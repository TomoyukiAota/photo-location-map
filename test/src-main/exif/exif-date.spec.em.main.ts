import assert from 'assert';
import { managedExifr } from '../../../electron-util/managed-exifr.js';
import { exifDate } from '../../../src-main/exif/exif-date.js';

describe('exifDate (in main process)', () => {
  it('makes a Date of the clock of a text of EXIF data in the local time zone, and gives the text where it is not a date', () => {
    assert.strictEqual((exifDate('2022:04:06 18:50:25') as Date).getTime(), new Date(2022, 3, 6, 18, 50, 25).getTime());
    assert.strictEqual(exifDate(' 2022:04:06 18:50:25 ') instanceof Date, true);
    assert.strictEqual(exifDate('2003:08:30'), '2003:08:30');
    assert.strictEqual(exifDate('unknown'), 'unknown');
  });

  it('gives what exifr 7.1.3 gives of each text, as readExif() gave it', () => {
    // exifr's reviver of DateTimeOriginal (tag 0x9003 of the EXIF directory), its reviveDate.
    const exifrDate = managedExifr.tagRevivers.get('exif')?.get(0x9003);
    assert(exifrDate, 'exifr has a reviver of DateTimeOriginal.');
    const texts = ['2022:04:06 18:50:25', '2019:03:16 17:29:58', ' 2022:04:06 ', '2022-04-06 18:50:25', '2022:04:06 18:50',
      '2003:08:30', '0000:00:00 00:00:00', '    :  :     :  :  ', '2022:13:40 25:61:61', '1999:12:31 23:59:59', 'unknown', '', ' '];
    for (const text of texts)
      assert.deepStrictEqual(exifDate(text), exifrDate(text), JSON.stringify(text));
  });
});
