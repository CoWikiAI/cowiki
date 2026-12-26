import { createElement, Fragment, type ReactNode } from 'react';

import { translate, type Locale, type TranslationKey } from './i18n.ts';

type Translate = (key: TranslationKey, vars?: Record<string, string | number>) => string;

const ROLE_KEYS: Record<string, TranslationKey> = {
  owner: 'Owner',
  manager: 'Manager',
  editor: 'Editor',
  viewer: 'Viewer',
};

const REVIEW_STATUS_KEYS: Record<string, TranslationKey> = {
  open: 'Open',
  merged: 'Merged',
  closed: 'Closed',
};

/** Fill one `{slot}` of a translated sentence with an element, such as a bold name. */
export function fillSlot(sentence: string, slot: string, node: ReactNode): ReactNode {
  const [before, after] = sentence.split(`{${slot}}`);
  return createElement(Fragment, null, before, node, after);
}

export function roleLabel(role: string, t: Translate): string {
  const key = ROLE_KEYS[role.toLowerCase()];
  return key ? t(key) : role;
}

export function reviewStatusLabel(status: string, t: Translate): string {
  const key = REVIEW_STATUS_KEYS[status.toLowerCase()];
  return key ? t(key) : status;
}

export function commentRelTime(iso: string, locale: Locale, ago = false): string {
  const timestamp = new Date(iso).getTime();
  if (!Number.isFinite(timestamp)) return translate(locale, 'recently');
  const seconds = Math.max(0, (Date.now() - timestamp) / 1000);
  if (seconds < 60) return translate(locale, 'now');
  if (seconds < 3600) {
    const count = Math.floor(seconds / 60);
    return translate(locale, ago ? '{count}m ago' : '{count}m', { count });
  }
  if (seconds < 86400) {
    const count = Math.floor(seconds / 3600);
    return translate(locale, ago ? '{count}h ago' : '{count}h', { count });
  }
  const count = Math.floor(seconds / 86400);
  return translate(locale, ago ? '{count}d ago' : '{count}d', { count });
}
