import { useState } from 'react';
import { Check, ChevronDown, UserRoundPlus, Users } from 'lucide-react';
import { Popover } from 'radix-ui';
import { AvatarBadge } from '@/components/ui/avatar-badge';
import { useI18n } from '@/lib/I18nContext';
import { type TaskScope } from '@/lib/tasks';
import { cn } from '@/lib/utils';
import type { TaskPeople } from './useTaskPeople';

const panel = 'z-[200] w-64 rounded-lg border border-border bg-panel p-2 text-small text-text shadow-[var(--shadow-popover)]';
const row = 'flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left hover:bg-bg-hover focus-visible:bg-bg-hover disabled:opacity-50';
const input = 'h-8 w-full rounded-md border border-border bg-transparent px-2 text-small';

const scopes = { team: 'Team', mine: 'My tasks', sent: 'Assigned by me', unassigned: 'Unassigned' } as const;

export function TaskAssignee({ people, label, value, by, disabled, onChange }: {
  people: TaskPeople; label: string; value: string | null; by?: string | null;
  disabled?: boolean; onChange: (handle: string | null) => void;
}) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');

  // Keep pure local Spaces quiet: never show a broken local handle / GitHub picker.
  // If a synced Markdown line already carries an assignee, show it read-only.
  if (!people.linked) {
    if (!value) return null;
    return (
      <span
        title={by ? t('Assigned by @{handle}', { handle: by }) : undefined}
        className="flex h-[22px] max-w-28 shrink-0 items-center truncate px-1 text-meta text-text-tertiary"
      >
        @{value}
      </span>
    );
  }

  const choose = (next: string | null) => {
    setOpen(false);
    if (next !== value) onChange(next);
  };
  const search = query.trim().replace(/^@/, '').toLowerCase();
  const matches = people.members.filter((member) => (
    member.handle.includes(search) || member.name.toLowerCase().includes(search)
  ));

  return (
    <Popover.Root open={open} onOpenChange={(next) => { setOpen(next); setQuery(''); }}>
      <Popover.Trigger asChild>
        <button
          type="button"
          disabled={disabled}
          aria-label={label}
          title={by ? t('Assigned by @{handle}', { handle: by }) : label}
          className={cn(
            'flex h-[22px] max-w-28 shrink-0 items-center gap-1 rounded-md px-1 text-meta hover:bg-bg-hover hover:text-text',
            value ? 'text-text-secondary' : 'text-text-faint',
          )}
        >
          {value ? <span className="truncate">@{value}</span> : <UserRoundPlus className="size-3.5" />}
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content align="end" sideOffset={6} className={panel} aria-label={label}>
          {by && <p className="mb-1 truncate px-1 text-meta text-text-tertiary">{t('Assigned by @{handle}', { handle: by })}</p>}
          <form
            className="mb-1.5"
            onSubmit={(event) => {
              event.preventDefault();
              event.stopPropagation();
              const exact = matches.find((member) => member.handle === search) ?? (matches.length === 1 ? matches[0] : null);
              if (exact) choose(exact.handle);
            }}
          >
            <input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              aria-label={t('Assignee')}
              placeholder="@username"
              autoComplete="off"
              className={input}
            />
          </form>
          <div className="max-h-48 overflow-auto">
            {open && matches.map((member) => (
              <button key={member.handle} type="button" className={row} onClick={() => choose(member.handle)}>
                <AvatarBadge name={member.name} size={18} />
                <span className="min-w-0 flex-1 truncate">
                  {member.name !== member.handle ? (
                    <>
                      <span>{member.name}</span>
                      <span className="ml-1 text-meta text-text-tertiary">@{member.handle}</span>
                    </>
                  ) : `@${member.handle}`}
                </span>
                {value === member.handle && <Check className="ml-auto size-3.5 shrink-0" />}
              </button>
            ))}
          </div>
          {value && (
            <button type="button" className={cn(row, 'mt-1 border-t border-border-soft pt-1.5 text-text-secondary')} onClick={() => choose(null)}>
              {t('Unassign')}
            </button>
          )}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

export function TaskFilters({ people, scope, onSelect }: {
  people: TaskPeople; scope: TaskScope; onSelect: (value: TaskScope) => void;
}) {
  const { t } = useI18n();
  if (!people.linked) return null;
  return (
    <Popover.Root>
      <Popover.Trigger asChild>
        <button
          type="button"
          aria-label={t('Task filters')}
          title={t('Task filters')}
          className={cn(
            'flex h-7 items-center gap-1.5 rounded-md px-2 text-meta hover:bg-bg-hover',
            scope === 'team' ? 'text-text-secondary' : 'bg-accent-soft text-accent',
          )}
        >
          <Users className="size-3.5" /> {t(scopes[scope])} <ChevronDown className="size-3" />
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content align="end" sideOffset={6} className={panel} aria-label={t('Task filters')}>
          {(Object.keys(scopes) as TaskScope[]).map((key) => (
            <Popover.Close key={key} asChild>
              <button type="button" className={row} onClick={() => onSelect(key)}>
                {t(scopes[key])} {key === scope && <Check className="ml-auto size-3.5" />}
              </button>
            </Popover.Close>
          ))}
          {people.me && (
            <p className="mt-1.5 truncate border-t border-border-soft px-2 pt-1.5 text-meta text-text-tertiary">
              @{people.me}
            </p>
          )}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
