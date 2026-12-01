import assert from 'assert';
import { exifDate } from '../../../src-main/exif/exif-date.js';

/** `value` as the clock of the local time zone where it is a Date, as exifDate makes one, and as it is otherwise. */
function clockOf(value: Date | string): string {
  if (!(value instanceof Date))
    return value;
  const two = (number: number) => String(number).padStart(2, '0');
  return `Date ${value.getFullYear()}-${two(value.getMonth() + 1)}-${two(value.getDate())} `
    + `${two(value.getHours())}:${two(value.getMinutes())}:${two(value.getSeconds())}`;
}

describe('exifDate (in main process)', () => {
  it('makes a Date of the clock of a text of EXIF data in the local time zone, and gives the text where it is not a date', () => {
    assert.strictEqual((exifDate('2022:04:06 18:50:25') as Date).getTime(), new Date(2022, 3, 6, 18, 50, 25).getTime());
    assert.strictEqual(exifDate('2003:08:30'), '2003:08:30');
    assert.strictEqual(exifDate('unknown'), 'unknown');
  });

  // What exifr 7.1.3's reviver of DateTimeOriginal gave of each text, which exifDate gave too when it was compared with
  // it, before exifr was removed (docs/tasks/20261201_exif-library/STATUS.md).
  it('gives what exifr 7.1.3 gave of each text, as readExif() gave it, to the quirks', () => {
    const asExifrGave: [string, string][] = [
      ['2022:04:06 18:50:25', 'Date 2022-04-06 18:50:25'],
      ['2019:03:16 17:29:58', 'Date 2019-03-16 17:29:58'],
      ['2022-04-06 18:50:25', 'Date 2022-04-06 18:50:25'],
      // A date alone, or a time without its seconds: undefined rather than NaN makes the Date invalid.
      [' 2022:04:06 ', ' 2022:04:06 '],
      ['2022:04:06 18:50', '2022:04:06 18:50'],
      ['2003:08:30', '2003:08:30'],
      // Zeros and blanks make the year 1900 of JavaScript's Date, before which the day and the month go back.
      ['0000:00:00 00:00:00', 'Date 1899-11-30 00:00:00'],
      ['    :  :     :  :  ', 'Date 1899-11-30 00:00:00'],
      ['2022:13:40 25:61:61', 'Date 2023-02-10 02:02:01'],
      ['1999:12:31 23:59:59', 'Date 1999-12-31 23:59:59'],
      ['unknown', 'unknown'],
      ['', ''],
      [' ', ' '],
    ];
    for (const [text, expected] of asExifrGave)
      assert.strictEqual(clockOf(exifDate(text)), expected, JSON.stringify(text));
  });
});
