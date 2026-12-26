import { CalendarRange, ChevronLeft, ChevronRight } from 'lucide-react';

import { C } from '@/lib/design';
import { useI18n } from '@/lib/I18nContext';
import { addDays, dateKey, isoWeek, startOfIsoWeek } from '@/lib/journal';

interface WeekNavProps {
  /** Monday of the week being shown. */
  week: Date;
  onOpenWeek: (date: Date) => void;
}

/** Previous/next week navigation. */
export function WeekNav({ week, onOpenWeek }: WeekNavProps) {
  const { t, intl } = useI18n();
  const monday = startOfIsoWeek(week);
  const sunday = addDays(monday, 6);
  const isThisWeek = dateKey(startOfIsoWeek(new Date())) === dateKey(monday);
  const start = monday.toLocaleDateString(intl, { month: 'short', day: 'numeric' });
  const end = sunday.toLocaleDateString(intl, monday.getMonth() === sunday.getMonth()
    ? { day: 'numeric' }
    : { month: 'short', day: 'numeric' });
  return (
    <div style={{ display: 'inline-flex', alignItems: 'center', gap: 2 }}>
      <button type="button" onClick={() => onOpenWeek(addDays(monday, -7))} aria-label={t('Previous week')} title={t('Previous week')} style={iconButton}>
        <ChevronLeft size={14} />
      </button>
      <span style={{ ...iconButton, gap: 6, padding: '4px 8px', color: C.ink2, fontWeight: 600, cursor: 'default' }}>
        <CalendarRange size={13} color={C.accent} />
        {t('Week {week} · {start} – {end}', { week: isoWeek(monday).week, start, end })}
      </span>
      <button type="button" onClick={() => onOpenWeek(addDays(monday, 7))} aria-label={t('Next week')} title={t('Next week')} style={iconButton}>
        <ChevronRight size={14} />
      </button>
      {!isThisWeek && (
        <button type="button" onClick={() => onOpenWeek(new Date())} style={{ ...iconButton, padding: '4px 8px', color: C.accent, fontWeight: 650 }}>
          {t('This week')}
        </button>
      )}
    </div>
  );
}

const iconButton: React.CSSProperties = {
  display: 'inline-flex', alignItems: 'center', justifyContent: 'center', padding: 5,
  border: 'none', borderRadius: 6, background: 'transparent', color: C.muted, cursor: 'pointer', fontSize: 13,
};
