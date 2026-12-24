import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import React, { act, useRef, useState } from 'react';
import { createServer, type ViteDevServer } from 'vite';
import { JSDOM } from 'jsdom';
import type { PageLineage } from '../src/lib/page-lineage.ts';

let vite: ViteDevServer;
test.before(async () => {
  vite = await createServer({ root: fileURLToPath(new URL('../', import.meta.url)), appType: 'custom', logLevel: 'silent', server: { middlewareMode: true } });
});
test.after(async () => { await vite.close(); });

const sampleLineage: PageLineage = {
  sources: [
    { kind: 'url', url: 'https://example.com/interview' },
    { kind: 'file', path: 'notes/interview.md' },
  ],
  commits: [
    {
      oid: 'fedcba9876543210',
      summary: 'Refine synthesis',
      author: 'wfnuser',
      committedAt: 1_725_003_600,
      agents: [{ name: 'Codex', changeId: 'change-1', task: 'Organize interview' }],
    },
    {
      oid: '0123456789abcdef',
      summary: 'Initial draft',
      author: 'alice',
      committedAt: 1_725_000_000,
    },
  ],
  agents: [{ name: 'Codex', changeId: 'change-1', task: 'Organize interview' }],
  commit: { oid: 'fedcba9876543210', summary: 'Refine synthesis', author: 'wfnuser', committedAt: 1_725_003_600 },
  review: { id: 'review-id', number: 12, title: 'Compile interview' },
};

async function mount(options: { lineage?: PageLineage; onOpenFile?: (path: string) => void; onOpenReview?: (id: string) => void; loadSource?: (path: string) => Promise<{ title?: string; content: string }> } = {}) {
  const dom = new JSDOM('<!doctype html><div id="root"></div>', { url: 'http://localhost' });
  Object.assign(globalThis, { window: dom.window, document: dom.window.document, HTMLElement: dom.window.HTMLElement, Node: dom.window.Node, IS_REACT_ACT_ENVIRONMENT: true });
  const { createRoot } = await import('react-dom/client');
  const { PageReader } = await vite.ssrLoadModule('/src/components/PageReader.tsx');
  const { PageInfoHeaderToggle } = await vite.ssrLoadModule('/src/components/PageLineage.tsx');
  const host = document.getElementById('root')!;
  const root = createRoot(host);
  const activeLineage = options.lineage ?? sampleLineage;

  function Harness() {
    const [open, setOpen] = useState(false);
    const triggerRef = useRef<HTMLButtonElement | null>(null);
    return React.createElement(PageReader, {
      body: '# Durable knowledge',
      lineage: activeLineage,
      infoOpen: open,
      onInfoOpenChange: setOpen,
      infoTriggerRef: triggerRef,
      onOpenFile: options.onOpenFile,
      onOpenReview: options.onOpenReview,
      loadSource: options.loadSource,
      toolbar: React.createElement(PageInfoHeaderToggle, {
        sourceCount: activeLineage.sources.length,
        open,
        onToggle: () => setOpen((value) => !value),
        triggerRef,
      }),
    });
  }

  await act(async () => root.render(React.createElement(Harness)));
  const click = async (name: string) => {
    const button = [...host.querySelectorAll('button')].find((b) => (
      b.textContent?.includes(name)
      || b.getAttribute('aria-label')?.includes(name)
      || b.getAttribute('title')?.includes(name)
    ));
    assert.ok(button, 'Missing action: ' + name);
    await act(async () => button.click());
  };
  return { host, click, cleanup: async () => { await act(async () => root.unmount()); dom.window.close(); } };
}

test('page info opens beside the article, lists multi-commit history, and returns focus on close', async () => {
  const opened: string[] = [];
  const ui = await mount({
    onOpenFile: (path) => opened.push(`file:${path}`),
    onOpenReview: (id) => opened.push(`review:${id}`),
  });
  try {
    assert.equal(ui.host.querySelector('aside'), null);
    await ui.click('Page info');
    const panel = ui.host.querySelector('aside[aria-label="Page info"]');
    assert.ok(panel, 'side panel appears on demand');
    assert.ok(!ui.host.querySelector('article')!.contains(panel));

    // Sourced page opens on Sources tab first.
    assert.equal(panel.querySelector('a[target="_blank"]')?.getAttribute('href'), 'https://example.com/interview');
    await ui.click('Open file');
    assert.deepEqual(opened, ['file:notes/interview.md']);

    // History tab lists all document commits newest first, Agent metadata, and Review link.
    await ui.click('History');
    assert.match(panel.textContent!, /Refine synthesis/);
    assert.match(panel.textContent!, /Initial draft/);
    assert.match(panel.textContent!, /fedcba9/);
    assert.match(panel.textContent!, /0123456/);
    assert.match(panel.textContent!, /Codex/);
    assert.match(panel.textContent!, /Organize interview/);
    await ui.click('Compile interview');
    assert.deepEqual(opened, ['file:notes/interview.md', 'review:review-id']);

    await ui.click('Close page info');
    assert.equal(ui.host.querySelector('aside'), null);
    assert.equal(document.activeElement?.getAttribute('aria-expanded'), 'false');
  } finally { await ui.cleanup(); }
});

test('file source excerpts load lazily when expanded and support retry on error', async () => {
  let calls = 0;
  const ui = await mount({
    loadSource: async (path) => {
      assert.equal(path, 'notes/interview.md');
      calls += 1;
      if (calls === 1) throw new Error('Source unavailable');
      return { title: 'Interview with the team', content: '# Interview\n\nEvidence from the team.' };
    },
  });
  try {
    assert.equal(calls, 0);
    await ui.click('Page info');
    assert.equal(calls, 0, 'not fetched until the user expands the file preview');

    const details = ui.host.querySelector('.page-info-source details') as HTMLDetailsElement | null;
    assert.ok(details);
    await act(async () => {
      details.open = true;
      details.dispatchEvent(new window.Event('toggle'));
    });
    assert.match(ui.host.textContent!, /Source unavailable/);

    await ui.click('Retry');
    assert.match(ui.host.textContent!, /Interview with the team/);
    assert.match(ui.host.textContent!, /Evidence from the team/);
  } finally { await ui.cleanup(); }
});

test('empty page opens on History tab and never fabricates commits or sources', async () => {
  const ui = await mount({
    lineage: { sources: [], commits: [], agents: [], commit: null, review: null },
  });
  try {
    await ui.click('Page info');
    const historyTab = ui.host.querySelector('button[role="tab"][aria-selected="true"]');
    assert.match(historyTab?.textContent ?? '', /History/);
    assert.match(ui.host.textContent!, /No commits recorded for this page yet/);
    assert.doesNotMatch(ui.host.textContent!, /wfnuser|Codex/);

    await ui.click('Sources');
    assert.match(ui.host.textContent!, /No sources declared in frontmatter/);
  } finally { await ui.cleanup(); }
});
