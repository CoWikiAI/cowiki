import { LOCALE_CHOICES } from '@/lib/i18n';
import { useI18n } from '@/lib/I18nContext';

export function LanguageSwitcher() {
  const { locale, setLocale, t } = useI18n();
  return (
    <div
      className="grid grid-cols-2 gap-0.5 rounded-lg bg-bg-secondary p-0.5 ring-1 ring-inset ring-border-soft"
      role="radiogroup"
      aria-label={t('Language')}
    >
      {LOCALE_CHOICES.map(([value, label]) => (
        <button
          key={value}
          type="button"
          role="radio"
          aria-checked={locale === value}
          onClick={() => setLocale(value)}
          className={`h-7 rounded-md px-2 text-small transition-colors ${
            locale === value
              ? 'bg-panel font-medium text-text shadow-[var(--shadow-chip)] ring-1 ring-border'
              : 'text-text-tertiary hover:text-text-secondary'
          }`}
        >
          {label}
        </button>
      ))}
    </div>
  );
}
