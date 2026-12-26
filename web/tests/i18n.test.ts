import assert from 'node:assert/strict';
import test from 'node:test';

import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import {
  detectSystemLocale,
  intlLocale,
  loadLocale,
  LOCALE_STORAGE_KEY,
  saveLocale,
  translate,
  translateLabel,
  ZH_CN,
} from '../src/lib/i18n.ts';
import { commentRelTime, fillSlot, reviewStatusLabel, roleLabel } from '../src/lib/i18n-labels.ts';
import { timeAgo } from '../src/lib/time.ts';

test('locale defaults to English and persists per device', () => {
  const values = new Map<string, string>();
  const storage = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
  };
  assert.equal(loadLocale(storage, 'en-US'), 'en');
  assert.equal(loadLocale(storage, 'zh-CN'), 'zh-CN');
  saveLocale('zh-CN', storage);
  assert.equal(values.get(LOCALE_STORAGE_KEY), 'zh-CN');
  assert.equal(loadLocale(storage, 'en-US'), 'zh-CN');

  values.set(LOCALE_STORAGE_KEY, 'fr');
  assert.equal(loadLocale(storage, 'en-US'), 'en');

  const broken = {
    getItem: () => { throw new Error('blocked'); },
    setItem: () => { throw new Error('blocked'); },
  };
  assert.equal(loadLocale(broken, 'zh-Hans'), 'zh-CN');
  assert.doesNotThrow(() => saveLocale('zh-CN', broken));
});

test('translations support interpolation, fallback labels, and non-empty Chinese copy', () => {
  assert.equal(translate('en', 'Settings'), 'Settings');
  assert.equal(translate('zh-CN', 'Settings'), '设置');
  assert.equal(translate('en', '{count} cards to review today.', { count: 12 }), '12 cards to review today.');
  assert.equal(translate('zh-CN', '{count} cards to review today.', { count: 12 }), '今天有 12 张卡要复习。');
  assert.equal(translateLabel('zh-CN', 'Daily journal'), '每日日记');
  assert.equal(translateLabel('zh-CN', 'Custom User Title'), 'Custom User Title');
  assert.equal(intlLocale('en'), 'en-US');
  assert.equal(intlLocale('zh-CN'), 'zh-CN');

  for (const [key, value] of Object.entries(ZH_CN)) {
    assert.ok(value.trim().length > 0, `Empty zh-CN translation for "${key}"`);
  }
});

test('system language, roles, review status, and relative time follow locale', () => {
  assert.equal(detectSystemLocale('zh-TW'), 'zh-CN');
  assert.equal(detectSystemLocale('en-GB'), 'en');
  const t = (key: keyof typeof ZH_CN, vars?: Record<string, string | number>) => translate('zh-CN', key, vars);
  assert.equal(roleLabel('owner', t), '所有者');
  assert.equal(reviewStatusLabel('merged', t), '已合并');
  const recent = new Date(Date.now() - 5 * 60_000).toISOString();
  assert.equal(timeAgo(recent, 'zh-CN'), '5 分钟前');
  assert.equal(commentRelTime(recent, 'zh-CN', true), '5 分钟前');
});

test('confirmation dialogs keep the name bold in both languages', () => {
  const key = 'Delete {title} and everything inside it?';
  const bold = createElement('strong', null, 'A & {title}');
  const html = (locale: 'en' | 'zh-CN') => renderToStaticMarkup(fillSlot(translate(locale, key), 'title', bold));
  assert.equal(html('en'), 'Delete <strong>A &amp; {title}</strong> and everything inside it?');
  assert.equal(html('zh-CN'), '删除 <strong>A &amp; {title}</strong> 及其中的全部内容？');
});
