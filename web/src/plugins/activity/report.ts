import type { Locale } from '../../lib/i18n.ts';

// Half-open Unix-second intervals. Only the display knows the local time zone.
export interface Interval { start: number; end: number; app: string; site?: string }
export const midnight = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime() / 1000;
export function shift(day: number, days: number) {
  const d = new Date(day * 1000);
  d.setDate(d.getDate() + days);
  return midnight(d);
}
export function dateKey(day: number) {
  const d = new Date(day * 1000);
  return [d.getFullYear(), String(d.getMonth() + 1).padStart(2, '0'), String(d.getDate()).padStart(2, '0')].join('-');
}

export function duration(seconds: number, locale: Locale) {
  const h = Math.floor(seconds / 3600);
  const m = Math.floor(seconds / 60) % 60;
  const zh = locale === 'zh-CN';
  if (h || m) return [h && (h + (zh ? '小时' : 'h')), m && (m + (zh ? '分' : 'm'))].filter(Boolean).join(' ');
  return seconds + (zh ? '秒' : 's');
}

function ranked(map: Map<string, number>) {
  return Array.from(map, ([name, seconds]) => ({ name, seconds })).sort((a, b) => b.seconds - a.seconds);
}

export function report(rows: Interval[], day: number, now = Date.now() / 1000) {
  const tomorrow = shift(day, 1);
  const hours = Array.from({ length: Math.ceil((tomorrow - day) / 3600) }, (_, i) => ({
    at: day + i * 3600, total: 0, apps: new Map<string, number>(),
  }));
  const byApp = new Map<string, number>();
  const timeline: Interval[] = [];
  let cursor = day;
  let total = 0;
  for (const row of rows.filter(r => r.end > day && r.start < tomorrow).sort((a,b) => a.start - b.start)) {
    const start = Math.max(cursor, row.start);
    const end = Math.min(tomorrow, row.end, Math.floor(now));
    if (!(end > start)) continue;
    cursor = end;
    total += end - start;
    byApp.set(row.app, (byApp.get(row.app) ?? 0) + end - start);
    const last = timeline.at(-1);
    if (last && last.app === row.app && last.site === row.site && last.end === start) last.end = end;
    else timeline.push({ ...row, start, end });
    for (let t = start; t < end;) {
      const hour = hours[Math.floor((t - day) / 3600)];
      const seconds = Math.min(end, hour.at + 3600) - t;
      hour.total += seconds;
      hour.apps.set(row.app, (hour.apps.get(row.app) ?? 0) + seconds);
      t += seconds;
    }
  }
  return { day, total, apps: ranked(byApp), timeline, hours };
}

export function summaryMarkdown(data: ReturnType<typeof report>, locale: Locale) {
  const title = locale === 'zh-CN' ? '屏幕时间' : 'Screen time';
  const lines = data.apps.map(({ name, seconds }) => {
    const safe = name.replace(/[\r\n]/g, ' ').replace(/[\\*_[\]<>!#~]/g, '\\$&').replace(/\x60/g, '\\\x60');
    return '- ' + safe + ' · ' + duration(seconds, locale);
  });
  return ['### ' + title + ' · ' + dateKey(data.day) + ' · ' + duration(data.total, locale), '', ...lines].join('\n');
}
