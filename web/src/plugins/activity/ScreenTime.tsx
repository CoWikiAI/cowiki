import { useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { BookOpen, Clock, Ellipsis, ChevronLeft, ChevronRight, Copy, Pause, Play, Settings2, Trash2, Upload } from 'lucide-react';
import { Popover } from 'radix-ui';
import { Button } from '@/components/ui/button';
import { MonthCalendar } from '@/components/ui/date-picker';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { ViewHeader, ViewIconButton } from '@/components/ui/view-header';
import { useI18n } from '@/lib/I18nContext';
import { isMacLike } from '@/lib/platform';
import { useTodayKey } from '@/lib/useTodayKey';
import { fromDateKey } from '@/lib/journal';
import { SettingSwitch } from '../PluginSettings';
import { dateKey, duration, midnight, report, shift, summaryMarkdown } from './report';
import { type useRecorder, useReport } from './recorder';
import { UsageChart } from './UsageChart';

interface Props {
  recorder: ReturnType<typeof useRecorder>;
  onRecording: (enabled: boolean) => void;
  openJournal?: (date: Date) => Promise<void>;
}

function Privacy() {
  const { t } = useI18n();
  return <div className="space-y-1 text-small leading-5 text-text-secondary">
    <p>{isMacLike() ? t('While CoWiki runs, record frontmost app names and times on this Mac. No titles, screenshots or keystrokes.') : t('Viewing history only. Automatic tracking needs macOS.')}</p>
    {isMacLike() && <p>{t('After two minutes without input, tracking pauses.')}</p>}
    <p>{t('Kept for 90 days on this device. Never added to a Space automatically.')}</p>
  </div>;
}

export function ScreenTime({ recorder, onRecording, openJournal }: Props) {
  const { enabled: requested, until, status } = recorder;
  const { t, locale, intl } = useI18n();
  const today = midnight(fromDateKey(useTodayKey()) ?? new Date());
  const [selected, setSelected] = useState<number>();
  const [month, setMonth] = useState(() => new Date());
  const [calendar, setCalendar] = useState(false);
  const [settings, setSettings] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [sites, setSites] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [version, refresh] = useState(0);
  useEffect(() => {
    if (!message) return;
    const id = window.setTimeout(() => setMessage(''), 4600);
    return () => window.clearTimeout(id);
  }, [message]);

  const day = selected ?? today;
  const last = Math.min(today, shift(day, 6));
  const first = shift(last, -6);
  const result = useReport(first, shift(last, 1), status, version);
  const snapshot = result?.snapshot;
  const week = Array.from({ length: 7 }, (_, i) => report(snapshot?.rows ?? [], shift(first, i)));
  const data = week.find(entry => entry.day === day) ?? report([], day);
  const max = Math.max(...week.map(entry => entry.total));
  const hasData = !!data.total;
  const fmt = (s: number) => duration(s, locale);
  const date = new Date(day * 1000);
  const changeDay = (next: number) => {
    setSelected(next >= today ? undefined : next);
    setCalendar(false);
    setMessage('');
  };
  const openSettings = (remove = false) => {
    setSettings(true);
    setSites(false);
    setConfirm(remove);
  };
  const importFile = async () => {
    setBusy(true);
    try {
      const seconds = await invoke<number | null>('activity_import', { includeSites: sites });
      if (seconds === null) return;
      setMessage(seconds ? t('Added {time}', { time: fmt(seconds) }) : t('No new time to import.'));
      refresh(v => v + 1);
    } catch {
      setMessage(t('The import failed. Choose one device with window and AFK events (JSON, up to 64 MB).'));
    } finally {
      setSettings(false);
      setBusy(false);
    }
  };
  const remove = async () => {
    setBusy(true);
    onRecording(false);
    try {
      await invoke('activity_clear');
      refresh(v => v + 1);
      setMessage(t('History cleared'));
    } catch { setMessage(t('Could not clear history.')); }
    finally { setSettings(false); setBusy(false); }
  };
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(summaryMarkdown(data, locale));
      setMessage(t('Summary copied'));
    } catch { setMessage(t('Copy failed')); }
  };
  const error = status === 'error' || snapshot?.failed;
  const waiting = day === today && !hasData && snapshot?.recording && !snapshot.active && !error;
  const toggle = isMacLike() && <Button size="sm" variant="outline"
    disabled={busy} onClick={() => onRecording(!requested)}>
    {requested ? <Pause /> : <Play />}{requested ? t('Pause tracking') : t('Start tracking')}
  </Button>;
  const datePicker = (
    <div className="-ml-2 flex flex-wrap items-center text-text-secondary">
      <ViewIconButton label={t('Previous day')} onClick={() => changeDay(shift(day, -1))}><ChevronLeft size={17} /></ViewIconButton>
      <Popover.Root open={calendar} onOpenChange={open => { setCalendar(open); setMonth(date); }}>
        <Popover.Trigger asChild>
          <button className="inline-flex h-8 items-center rounded-md px-1 text-small font-medium hover:bg-bg-hover">
            {date.toLocaleDateString(intl, { weekday: 'short', month: 'short', day: 'numeric' })}
          </button>
        </Popover.Trigger>
        <Popover.Portal>
          <Popover.Content sideOffset={6} className="z-[200] w-60 rounded-lg border border-border bg-panel p-2 shadow-[var(--shadow-popover)]">
            <MonthCalendar month={month} onMonthChange={setMonth} selected={dateKey(day)} today={dateKey(today)}
              enabled={key => key <= dateKey(today)} onChoose={key => changeDay(midnight(new Date(key + 'T00:00:00')))} />
          </Popover.Content>
        </Popover.Portal>
      </Popover.Root>
      <ViewIconButton label={t('Next day')} disabled={day >= today} onClick={() => changeDay(shift(day, 1))}><ChevronRight size={17} /></ViewIconButton>
      {day !== today && <Button size="xs" variant="ghost" onClick={() => changeDay(today)}>{t('Today')}</Button>}
    </div>
  );
  const weekPicker = max > 0 && (
    <div className="usage-week" role="group" aria-label={t('Usage over seven days')}>
      {week.map(entry => {
        const at = new Date(entry.day * 1000);
        const label = at.toLocaleDateString(intl) + ' · ' + (entry.total ? fmt(entry.total) : t('No duration recorded'));
        return <button type="button" key={entry.day} title={label} aria-label={label} aria-pressed={entry.day === day}
          onClick={() => changeDay(entry.day)}>
          <span><i style={{ height: entry.total ? Math.max(6, entry.total / max * 100) + '%' : '2px' }} /></span>
          {at.toLocaleDateString(intl, { weekday: 'short' })}
        </button>;
      })}
    </div>
  );
  return <div className="scroll-pane absolute inset-0">
    <section className="usage-page">
      <ViewHeader title={t('Screen time')} actions={<>
        {snapshot?.recording && !error && (!waiting || until) && <span className="usage-live">
          {until ? t('Stops {time}', { time: new Date(until * 1000).toLocaleString(intl, {
            month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit',
          }) }) : snapshot.active ? t('Tracking') : t('Waiting for activity')}
        </span>}
        {toggle}
        <DropdownMenu>
          <DropdownMenuTrigger aria-label={t('Screen time actions')} className="flex size-8 items-center justify-center rounded-md text-text-secondary hover:bg-bg-hover">
            <Ellipsis size={18} />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            {isMacLike() && !requested && <DropdownMenuItem onSelect={() => recorder.setUntil(Math.floor(Date.now() / 1000) + 86400)}>
              <Clock />{t('Track for 24 hours')}
            </DropdownMenuItem>}
            {hasData && <DropdownMenuItem onSelect={() => void copy()}><Copy />{t('Copy Markdown')}</DropdownMenuItem>}
            {openJournal && <DropdownMenuItem onSelect={() => void openJournal(date).catch(() => setMessage(t('Unable to open journal')))}>
              <BookOpen />{t('Open journal')}
            </DropdownMenuItem>}
            <DropdownMenuItem onSelect={() => openSettings()}><Settings2 />{t('Screen time settings')}</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </>} />
      {error && <p className="mb-2 text-small text-red" role="alert">{t('Tracking stopped. Pause and restart to try again.')}</p>}
      {message && <p role="status" className="usage-feedback">{message}</p>}
      {!result ? <p className="py-12 text-small text-text-tertiary">{t('Loading…')}</p>
        : !snapshot ? <div role="alert">{t('Could not read screen time.')} <Button variant="outline" onClick={() => refresh(v => v + 1)}>{t('Retry')}</Button></div>
        : <>
          <UsageChart key={day} data={data} datePicker={datePicker} weekPicker={weekPicker}
            emptyLabel={waiting ? t('Waiting for activity') : t('No activity recorded')} />
          {!hasData && <div className="usage-intro">
            {isMacLike()
              ? <p className="text-small text-text-secondary">{t('Only app names and times are recorded on this Mac, kept for 90 days and never added to a Space automatically.')}</p>
              : <p className="text-small text-text-secondary">{t('Viewing history only. Automatic tracking needs macOS.')}</p>}
            <Button size="sm" variant="outline" className="mt-5" onClick={() => openSettings()}><Upload />{t('Import ActivityWatch')}</Button>
          </div>}
        </>}
      <Dialog open={settings} onOpenChange={setSettings}>
        <DialogContent>
          <DialogTitle>{t('Screen time settings')}</DialogTitle>
          <DialogDescription asChild><div><Privacy /></div></DialogDescription>
          <div className="space-y-2 border-t border-border-soft pt-4">
            <h3 className="text-body font-medium">{t('Import ActivityWatch')}</h3>
            <p className="text-small text-text-tertiary">{t('Use a single-device JSON export with window and AFK events. Only new active intervals from the past 90 days are added.')}</p>
            <SettingSwitch label={t('Include website domains')}
              description={t('Chrome and Firefox tabs marked non-private only. No titles, paths or queries.')}
              checked={sites} onChange={setSites} />
            <Button size="sm" variant="outline" disabled={busy} onClick={importFile}><Upload />{t('Choose JSON file')}</Button>
          </div>
          <div className="space-y-3 border-t border-border-soft pt-4">
            {confirm ? <>
              <p className="text-small">{t('Stop tracking and permanently delete all screen time on this device?')}</p>
              <div className="flex gap-2">
                <Button size="sm" variant="destructive" disabled={busy} onClick={remove}>{t('Delete all records')}</Button>
                <Button size="sm" variant="ghost" onClick={() => setConfirm(false)}>{t('Cancel')}</Button>
              </div>
            </> : <Button size="sm" variant="ghost" className="text-red" disabled={busy} onClick={() => setConfirm(true)}>
              <Trash2 />{t('Clear history')}
            </Button>}
          </div>
        </DialogContent>
      </Dialog>
    </section>
  </div>;
}
