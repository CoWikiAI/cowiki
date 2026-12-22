import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer, type ViteDevServer } from 'vite';

const webRoot = fileURLToPath(new URL('../', import.meta.url));
let vite: ViteDevServer;

test.before(async () => {
  vite = await createServer({ root: webRoot, appType: 'custom', logLevel: 'silent', server: { middlewareMode: true } });
});

test.after(async () => {
  await vite.close();
});

test('PageReader stays clean with no bottom Sources & records box and keeps PageInfo closed by default', async () => {
  const { PageReader } = await vite.ssrLoadModule('/src/components/PageReader.tsx');
  const { PageInfoHeaderToggle } = await vite.ssrLoadModule('/src/components/PageLineage.tsx');

  const html = renderToStaticMarkup(React.createElement(PageReader, {
    body: '# Durable knowledge\n\nThe page stays focused on reading.',
    lineage: {
      sources: [{ kind: 'url', url: 'https://example.com/paper' }],
      commits: [{ oid: '0123456789abcdef', summary: 'Compile interview', author: 'wfnuser', committedAt: 1_725_000_000 }],
      agents: [{ name: 'Codex', changeId: 'change-1', task: 'Organize interview' }],
      commit: { oid: '0123456789abcdef', summary: 'Compile interview', author: 'wfnuser', committedAt: 1_725_000_000 },
      review: { id: 'review-id', number: 12, title: 'Compile interview' },
    },
  }));

  assert.doesNotMatch(html, /Sources &amp; records/);
  assert.doesNotMatch(html, /0 sources/);
  assert.doesNotMatch(html, /<aside/);

  const emptyToggle = renderToStaticMarkup(React.createElement(PageInfoHeaderToggle, { sourceCount: 0 }));
  assert.match(emptyToggle, /aria-expanded="false"/);
  assert.doesNotMatch(emptyToggle, />0</);

  const sourcedToggle = renderToStaticMarkup(React.createElement(PageInfoHeaderToggle, { sourceCount: 2 }));
  assert.match(sourcedToggle, />2</);
});
