import { useRef, useState, type ReactNode } from 'react';
import { useI18n } from '@/lib/I18nContext';
import { ViewTabs } from '@/components/ui/view-header';
import { ChevronRight, X } from 'lucide-react';
import { duration, type report } from './report';
import './activity.css';

type Day = ReturnType<typeof report>;

const clock = (at: number) => new Date(at * 1000).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });

interface Props {
  data: Day;
  datePicker: ReactNode;
  weekPicker: ReactNode;
  emptyLabel: string;
}

export function UsageChart({ data, datePicker, weekPicker, emptyLabel }: Props) {
  const { t, locale } = useI18n();
  const [view, setView] = useState<'apps' | 'timeline'>('apps');
  const [app, setApp] = useState('');
  const [hour, setHour] = useState<number>();
  const [limit, setLimit] = useState(40);
  const [preview, setPreview] = useState('');
  const restoreApp = useRef('');
  const highlight = app || preview;
  const selected = highlight
    ? data.apps.find(row => row.name === highlight)?.seconds
    : data.hours.find(row => row.at === hour)?.total;
  const fmt = (s: number) => duration(s, locale);
  const choose = (tab: 'apps' | 'timeline', name = '', at?: number) => {
    setView(tab);
    setPreview('');
    setApp(name);
    setHour(at);
    setLimit(40);
  };
  const details = data.timeline.filter(row =>
    (!app || app === row.app) && (hour === undefined || (row.start < hour + 3600 && row.end > hour)));
  const filter = app || (hour === undefined ? '' : clock(hour) + ' – ' + clock(hour + 3600));
  const summary = <div className="usage-summary">
    <div className="min-w-0">
      {datePicker}
      {data.total ? <div className="usage-total" data-testid="usage-total" role="group"
        aria-label={selected ? highlight || filter : t('Tracked time')}>
        <span className={selected ? 'usage-selected' : undefined}>
          {fmt(selected ?? data.total).split(/(\d+)/).map((part, i) => i % 2 ? <strong key={i}>{part}</strong> : part)}
        </span>
        {selected !== undefined && <span className="usage-day-total"> / {fmt(data.total)}</span>}
      </div> : <div className="mt-2 text-body font-medium">{emptyLabel}</div>}
    </div>
    {weekPicker}
  </div>;
  if (!data.total) return summary;
  return <>
    {summary}
    <div className="usage-plot" role="group" aria-label={t('Time by hour')}>
      <div className="usage-grid" aria-hidden><span data-tick={fmt(3600)} /><span data-tick={fmt(1800)} /><span data-tick="0" /></div>
      {data.hours.map(({ at, apps, total }, i) => {
        const part = apps.get(highlight) ?? 0;
        const text = clock(at) + ' · ' + (total ? fmt(total) : t('No duration recorded'));
        return <button key={at} type="button" aria-label={text} title={text}
          className="usage-hour" disabled={!total} aria-pressed={hour === at}
          onClick={() => choose('timeline', '', at)}>
          {total > 0 && <span className={highlight || (hour !== undefined && at !== hour) ? 'usage-bar muted' : 'usage-bar'}
            style={{ height: (total / 36) + '%' }}>
            {part > 0 && <span className="usage-highlight" style={{ height: (part / total * 100) + '%' }} />}
          </span>}
          {i % 3 === 0 && <span className="usage-tick">{clock(at).slice(0, 2)}</span>}
        </button>;
      })}
    </div>
    <ViewTabs label={t('Time breakdown')} className="mb-2" tabs={[
      { id: 'apps', label: t('Applications'), count: data.apps.length },
      { id: 'timeline', label: t('Timeline') },
    ]} value={view} onChange={tab => choose(tab)} />
    {view === 'apps' ? data.apps.map(({ name, seconds }) => (
      <button type="button" key={name} onClick={() => choose('timeline', name)} className="usage-app" title={name}
        ref={node => {
          if (node && restoreApp.current === name) {
            restoreApp.current = '';
            node.focus();
          }
        }}
        onKeyDown={event => {
          if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
          event.preventDefault();
          const row = event.currentTarget;
          const next = event.key === 'ArrowDown' ? row.nextElementSibling : row.previousElementSibling;
          if (next instanceof HTMLButtonElement) next.focus();
        }}
        onMouseEnter={() => setPreview(name)} onMouseLeave={() => setPreview('')}
        onFocus={() => setPreview(name)} onBlur={() => setPreview('')}>
        <span className="flex min-w-0 items-center gap-1"><span className="truncate font-medium">{name}</span>
          <ChevronRight size={13} className="shrink-0" aria-hidden />
        </span>
        <span className="usage-track"><span style={{ width: (seconds / data.total * 100) + '%' }} /></span>
        <span className="text-right">{fmt(seconds)}</span>
        <span className="text-right text-meta text-text-tertiary">{Math.round(seconds / data.total * 100)}%</span>
      </button>
    )) : <>
      {filter && <button type="button" key={filter} autoFocus className="usage-filter" onClick={() => choose('timeline')}
        onKeyDown={event => {
          if (event.key !== 'Escape') return;
          event.stopPropagation();
          restoreApp.current = app;
          choose(app ? 'apps' : 'timeline');
        }}
        aria-label={t('Clear filter: {filter}', { filter })}>
        <span className="truncate">{filter}</span><X size={13} className="shrink-0" />
      </button>}
      <ul aria-label={filter || t('Timeline')}>
        {details.slice(0, limit).map(row => {
          const start = Math.max(row.start, hour ?? row.start);
          const end = Math.min(row.end, hour === undefined ? row.end : hour + 3600);
          return <li key={start} className="usage-event">
            <span className="text-meta text-text-nav">{clock(start)} – {clock(end)}</span>
            <span className="min-w-0 flex-1 truncate">
              {!app && <span>{row.app}</span>}
              {row.site && <span className={app ? undefined : 'ml-3 text-text-secondary'}>{row.site}</span>}
            </span>
            <span>{fmt(end - start)}</span>
          </li>;
        })}
      </ul>
      {details.length > limit && <button className="my-3 text-small text-accent" onClick={() => setLimit(limit + 40)}>{t('Show more')}</button>}
    </>}
  </>;
}
