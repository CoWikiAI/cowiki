import { translate, type Locale } from './i18n.ts';

/** Compact relative time, e.g. "5s ago", "2h ago", "3d ago". Empty for invalid input. */
export function timeAgo(iso: string, locale: Locale = 'en'): string {
  const then = new Date(iso).getTime();
  if (Number.isNaN(then)) return '';
  const secs = Math.max(0, Math.floor((Date.now() - then) / 1000));
  if (secs < 60) return translate(locale, '{count}s ago', { count: secs });
  const mins = Math.floor(secs / 60);
  if (mins < 60) return translate(locale, '{count}m ago', { count: mins });
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return translate(locale, '{count}h ago', { count: hrs });
  return translate(locale, '{count}d ago', { count: Math.floor(hrs / 24) });
}
