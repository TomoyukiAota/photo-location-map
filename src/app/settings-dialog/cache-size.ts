import { currentLanguage } from '../../../src-shared/i18n/i18n';

/**
 * The size of a cache, in megabytes, or in gigabytes from 1,000 megabytes on, as the application's language writes it.
 * With `kilobytesBelowAMegabyte`, a size below a megabyte is in whole kilobytes, rounded up, so that a cache that holds
 * anything does not read as empty: the photos' cache of a small folder is a few hundred bytes.
 */
export function formatCacheSize(bytes: number, { kilobytesBelowAMegabyte = false } = {}): string {
  if (kilobytesBelowAMegabyte && bytes < 1_000_000) {
    return new Intl.NumberFormat(currentLanguage, { style: 'unit', unit: 'kilobyte', unitDisplay: 'short' })
      .format(Math.ceil(bytes / 1000));
  }
  const megabytes = bytes / 1_000_000;
  const useGigabytes = megabytes >= 1000;
  return new Intl.NumberFormat(currentLanguage, {
    style: 'unit',
    unit: useGigabytes ? 'gigabyte' : 'megabyte',
    unitDisplay: 'short',
    maximumFractionDigits: 2,
  }).format(useGigabytes ? megabytes / 1000 : megabytes);
}
