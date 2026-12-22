import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import React from 'react';
import { createServer, type ViteDevServer } from 'vite';
import { JSDOM } from 'jsdom';
import { act } from 'react';

const webRoot = fileURLToPath(new URL('../', import.meta.url));
let vite: ViteDevServer;

test.before(async () => {
  vite = await createServer({ root: webRoot, appType: 'custom', logLevel: 'silent', server: { middlewareMode: true } });
});

test.after(async () => {
  await vite.close();
});

const JOURNAL_PATH = 'journal/2026-12-22.md';
const BODY = [
  '---',
  'type: Journal',
  'title: 2026-12-22',
  'date: 2026-12-22',
  '---',
  '',
  '# 2026年12月22日 星期二',
  '',
  '## 计划',
  '',
  '- [ ] 第一件事',
  '- [ ] 第二件事',
  '',
  '## 记录',
  '',
  '记录内容',
  '',
].join('\n');

test('a task checkbox in the journal stream toggles its Markdown line', async () => {
  const dom = new JSDOM('<!doctype html><div id="root"></div>', { url: 'http://localhost' });
  Object.assign(globalThis, {
    window: dom.window,
    document: dom.window.document,
    HTMLElement: dom.window.HTMLElement,
    Element: dom.window.Element,
    Node: dom.window.Node,
    IS_REACT_ACT_ENVIRONMENT: true,
  });
  const { createRoot } = await import('react-dom/client');
  const { JournalDay } = await vite.ssrLoadModule('/src/components/views/JournalsView.tsx');
  const container = document.getElementById('root')!;
  const root = createRoot(container);
  const writes: Array<{ path: string; body: string; expected: string }> = [];
  const entry = { key: '2026-12-22', date: new Date(2026, 11, 22), path: JOURNAL_PATH, missing: false };
  const props = {
    entry,
    today: false,
    read: async () => BODY,
    write: async (path: string, body: string, expected: string) => {
      writes.push({ path, body, expected });
    },
    createToday: async () => JOURNAL_PATH,
    onOpenPage: () => undefined,
  };
  try {
    await act(async () => root.render(React.createElement(JournalDay, props)));
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });

    const checkbox = container.querySelector('input.reader-task-checkbox') as HTMLInputElement | null;
    assert.ok(checkbox, 'the journal renders a task checkbox');
    assert.equal(checkbox.disabled, false, 'the journal checkbox is interactive');
    const item = checkbox.closest('li[data-source-line]') as HTMLElement | null;
    assert.ok(item, 'the rendered task item carries its Markdown source line for the checkbox handler');
    // Block lines are relative to the day body shown below the date; the toggle
    // handler adds the frontmatter/heading offset back before writing the file.
    const shown = BODY.slice(BODY.indexOf('## 计划'));
    const shownTaskLine = shown.split('\n').findIndex((line) => line.includes('第一件事')) + 1;
    assert.equal(Number(item.dataset.sourceLine), shownTaskLine);

    await act(async () => { checkbox.click(); });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });

    assert.equal(writes.length, 1, 'clicking the checkbox saves the toggled journal');
    assert.equal(writes[0].path, JOURNAL_PATH);
    assert.equal(writes[0].expected, BODY);
    assert.match(writes[0].body, /- \[x\] 第一件事/);
    assert.match(writes[0].body, /- \[ \] 第二件事/);
  } finally {
    await act(async () => root.unmount());
    dom.window.close();
  }
});
