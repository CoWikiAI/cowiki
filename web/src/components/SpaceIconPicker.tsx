import { useState } from 'react';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import { C, colorForSpaceId } from '@/lib/design';
import { useI18n } from '@/lib/I18nContext';
import {
  SPACE_EMOJI_PRESETS,
  isEmojiGlyph,
  normalizeSpaceIcon,
  spaceAvatarGlyph,
} from '@/lib/space-avatar';

interface SpaceIconPickerProps {
  value: string | null;
  spaceName: string;
  spaceColorKey?: string;
  onChange: (icon: string | null) => void;
}

export function SpaceIconPicker({
  value,
  spaceName,
  spaceColorKey,
  onChange,
}: SpaceIconPickerProps) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const [customValue, setCustomValue] = useState('');

  const glyph = spaceAvatarGlyph(spaceName, value);
  const tileColor = colorForSpaceId(spaceColorKey || spaceName || 'space');
  const selected = normalizeSpaceIcon(value);

  const selectIcon = (icon: string | null) => {
    onChange(icon);
    setCustomValue('');
    setOpen(false);
  };

  return (
    <DropdownMenu open={open} onOpenChange={(next) => { setOpen(next); if (!next) setCustomValue(''); }}>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          aria-label={t('Choose space emoji')}
          title={t('Choose space emoji')}
          className={`inline-flex size-9 shrink-0 items-center justify-center rounded-lg transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
            glyph.isEmoji ? 'text-lg leading-none' : 'text-sm font-bold'
          }`}
          style={glyph.isEmoji
            ? {
                background: C.panel,
                border: `1px solid ${C.line}`,
                cursor: 'pointer',
              }
            : {
                background: tileColor,
                color: C.onAccent,
                border: 'none',
                cursor: 'pointer',
              }}
        >
          {glyph.text}
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-[264px] rounded-xl p-2.5">
        <div className="mb-2 flex items-center justify-between px-0.5">
          <span className="text-xs font-medium text-text-secondary">{t('Space icon')}</span>
          {selected && (
            <button
              type="button"
              onClick={() => selectIcon(null)}
              className="rounded px-1.5 py-0.5 text-xs text-text-tertiary transition-colors hover:bg-bg-hover hover:text-text"
            >
              {t('Use letter')}
            </button>
          )}
        </div>
        <div className="grid grid-cols-6 gap-1">
          {SPACE_EMOJI_PRESETS.map((emoji) => {
            const isSelected = selected === emoji;
            return (
              <button
                key={emoji}
                type="button"
                aria-label={t('Select {emoji}', { emoji })}
                onClick={() => selectIcon(emoji)}
                className={`flex size-9 items-center justify-center rounded-md text-lg transition-colors ${
                  isSelected
                    ? 'bg-accent-soft ring-1 ring-accent'
                    : 'hover:bg-bg-hover'
                }`}
              >
                {emoji}
              </button>
            );
          })}
        </div>
        <div className="mt-2.5 border-t border-border-soft pt-2">
          <Input
            value={customValue}
            onChange={(event) => {
              const raw = event.target.value;
              setCustomValue(raw);
              const normalized = normalizeSpaceIcon(raw);
              if (normalized && isEmojiGlyph(normalized)) {
                onChange(normalized);
              }
            }}
            onKeyDown={(event) => {
              event.stopPropagation();
              if (event.key === 'Enter') {
                event.preventDefault();
                const normalized = normalizeSpaceIcon(customValue);
                if (normalized && isEmojiGlyph(normalized)) selectIcon(normalized);
              }
            }}
            placeholder={t('Or paste any emoji…')}
            className="h-8 text-xs"
          />
        </div>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
