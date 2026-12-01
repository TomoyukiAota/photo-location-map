import moment from 'moment';
import { DateTimeOriginal } from '../model/date-time-original';
import { Dimensions } from '../model/dimensions.model';
import { Exif } from '../model/exif.model';
import { GpsInfo } from '../model/gps-info.model';
import { LatLng } from '../model/lat-lng.model';
import { Photo } from '../model/photo.model';
import { Thumbnail } from '../model/thumbnail.model';
import { haveSamePaths, haveSamePhotos } from './same-photos';

interface Changes {
  readonly takenAt?: DateTimeOriginal;
  readonly latitude?: number;
  readonly thumbnailUrl?: string;
}

/**
 * The Photo object that an opening of a folder makes of a file, with new objects at each call, as each opening makes
 * them (PathPhotoMapCreator and createExifFromExifrParseOutput()): taken on 2019-05-01 at 10:00, at a place in Osaka,
 * unless `changes` say otherwise.
 */
function read(name: string, changes: Changes = {}): Photo {
  const exif = new Exif();
  exif.dateTimeOriginal = changes.takenAt ?? new DateTimeOriginal(new Date(2019, 4, 1, 10));
  exif.imageDimensions = new Dimensions(4032, 3024);
  exif.gpsInfo = Object.assign(new GpsInfo(), { latLng: new LatLng(changes.latitude ?? 34.6873, 135.570) });
  exif.cameraMake = 'Apple';
  exif.thumbnail = new Thumbnail(changes.thumbnailUrl ?? `thumbnail of ${name}`, new Dimensions(160, 120));
  return Object.assign(new Photo(), { name, path: `/photos/${name}`, filenameExtension: '.JPG', exif });
}

describe('haveSamePaths', () => {
  it('compares the paths of the photos, whatever their order and data', () => {
    expect(haveSamePaths([read('a.JPG'), read('b.JPG')], [read('b.JPG', { latitude: 34.7040 }), read('a.JPG')])).toBe(true);
    expect(haveSamePaths([read('a.JPG'), read('b.JPG')], [read('a.JPG'), read('c.JPG')])).toBe(false);
    expect(haveSamePaths([read('a.JPG'), read('b.JPG')], [read('a.JPG')])).toBe(false);
  });
});

describe('haveSamePhotos', () => {
  it('finds the same Photo objects the same, whatever their order', () => {
    const [a, b] = [read('a.JPG'), read('b.JPG')];
    expect(haveSamePhotos([a, b], [b, a])).toBe(true);
  });

  it('finds the photos that a folder opened again makes of files that did not change the same', () => {
    expect(haveSamePhotos([read('a.JPG'), read('b.JPG')], [read('b.JPG'), read('a.JPG')])).toBe(true);
  });

  it('finds a photo whose date, place or thumbnail changed another', () => {
    const before = [read('a.JPG'), read('b.JPG')];
    expect(haveSamePhotos(before, [read('a.JPG'), read('b.JPG', { takenAt: new DateTimeOriginal(new Date(2020, 4, 1, 10)) })]))
      .toBe(false);
    expect(haveSamePhotos(before, [read('a.JPG'), read('b.JPG', { latitude: 34.7040 })])).toBe(false);
    // A thumbnail that the page turned on a canvas, whose object URL each opening makes anew.
    expect(haveSamePhotos(before, [read('a.JPG'), read('b.JPG', { thumbnailUrl: 'blob:another' })])).toBe(false);
  });

  it('finds a photo without EXIF data another than one with them, and the same as another without them', () => {
    const withoutExif = () => Object.assign(read('a.JPG'), { exif: null });
    expect(haveSamePhotos([read('a.JPG')], [withoutExif()])).toBe(false);
    expect(haveSamePhotos([withoutExif()], [withoutExif()])).toBe(true);
  });

  it('finds photos at other paths, or another number of them, other photos', () => {
    expect(haveSamePhotos([read('a.JPG'), read('b.JPG')], [read('a.JPG'), read('c.JPG')])).toBe(false);
    expect(haveSamePhotos([read('a.JPG'), read('b.JPG')], [read('a.JPG')])).toBe(false);
  });

  it('compares a date by its time and its offset from UTC, not by what its moment was made from', () => {
    const fromText = new DateTimeOriginal(moment('2019-05-01T10:00:00'));
    expect(haveSamePhotos([read('a.JPG')], [read('a.JPG', { takenAt: fromText })])).toBe(true);
    // The same time at another offset, which the views show as another time of the day.
    const inOsaka = new DateTimeOriginal(moment.parseZone('2019-05-01T10:00:00+09:00'));
    const inLondon = new DateTimeOriginal(moment.parseZone('2019-05-01T02:00:00+01:00'));
    expect(haveSamePhotos([read('a.JPG', { takenAt: inOsaka })], [read('a.JPG', { takenAt: inLondon })])).toBe(false);
    // A date that the EXIF data do not give right, which the photo data cache keeps as "invalid".
    const invalid = () => new DateTimeOriginal(new Date(NaN));
    expect(haveSamePhotos([read('a.JPG', { takenAt: invalid() })], [read('a.JPG', { takenAt: invalid() })])).toBe(true);
  });
});
