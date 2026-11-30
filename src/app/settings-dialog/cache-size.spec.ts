import { formatCacheSize } from './cache-size';

describe('formatCacheSize', () => {
  it('writes a size in megabytes, and in gigabytes from 1,000 megabytes on', () => {
    expect(formatCacheSize(0)).toBe('0 MB');
    expect(formatCacheSize(36_400_000)).toBe('36.4 MB');
    expect(formatCacheSize(1_250_000_000)).toBe('1.25 GB');
  });

  it('writes a size below a megabyte in whole kilobytes, rounded up, where asked, so that a cache that holds anything is not 0', () => {
    const inKilobytes = (bytes: number) => formatCacheSize(bytes, { kilobytesBelowAMegabyte: true });
    expect(inKilobytes(0)).toBe('0 kB');
    expect(inKilobytes(600)).toBe('1 kB');
    expect(inKilobytes(130_400)).toBe('131 kB');
    expect(inKilobytes(36_400_000)).toBe('36.4 MB');
  });
});
