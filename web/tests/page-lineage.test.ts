import assert from 'node:assert/strict';
import test from 'node:test';

import { pageLineage, sourceFilename, sourceOriginalUrl } from '../src/lib/page-lineage.ts';

test('page lineage parses external URLs and Space-relative paths verbatim without legacy prefixes', () => {
  const lineage = pageLineage(`---
type: Note
title: Durable knowledge
sources:
  - https://arxiv.org/abs/2507.02259
  - notes/interview.md
  - papers/memagent.pdf
  - .cowiki/sources/legacy.md
  - ../outside.md
---

# Durable knowledge
`);

  assert.deepEqual(lineage.sources, [
    { kind: 'url', url: 'https://arxiv.org/abs/2507.02259' },
    { kind: 'file', path: 'notes/interview.md' },
    { kind: 'file', path: 'papers/memagent.pdf' },
    { kind: 'file', path: '.cowiki/sources/legacy.md' },
  ]);
  assert.equal(sourceFilename('.cowiki/sources/research/paper.md'), 'research/paper.md');
});

test('page lineage accepts a single scalar source and preserves multi-commit history', () => {
  const lineage = pageLineage(
    `---
type: Note
sources: https://example.com/report
---
`,
    {
      commits: [
        {
          oid: 'fedcba9876543210',
          summary: 'Refine findings',
          author: 'wfnuser',
          committedAt: 1_725_003_600,
          agents: [{ name: 'Codex', changeId: 'change-2', task: 'Polish summary' }],
        },
        {
          oid: '0123456789abcdef',
          summary: 'Initial draft',
          author: 'alice',
          committedAt: 1_725_000_000,
        },
      ],
      review: { id: 'review-id', number: 12, title: 'Compile interview' },
    },
  );

  assert.deepEqual(lineage.sources, [{ kind: 'url', url: 'https://example.com/report' }]);
  assert.equal(lineage.commits.length, 2);
  assert.equal(lineage.commit?.oid, 'fedcba9876543210');
  assert.equal(lineage.agents[0]?.name, 'Codex');
  assert.equal(lineage.review?.number, 12);
});

test('mixed scalar sources never send a local filename as part of a URL', () => {
  const url = { kind: 'url', url: 'https://example.org/guide' };
  const file = { kind: 'file', path: 'notes.md' };
  const read = (raw: string) => pageLineage(`---\nsources: "${raw}"\n---\n`).sources;
  assert.deepEqual(read('https://example.org/guide, notes.md'), [url, file]);
  assert.deepEqual(read('notes.md, https://example.org/guide'), [file, url]);
  assert.deepEqual(read('https://example.org/guide,../private.md,notes.md,notes.md'), [url, file]);
});

test('only scalar reference lists split: preserve comma filenames and literal YAML items', () => {
  const filename = { kind: 'file', path: 'notes, 2026.md' };
  assert.deepEqual(pageLineage('---\nsources: "notes, 2026.md"\n---\n').sources, [filename]);
  assert.deepEqual(pageLineage('---\nsources: "notes.md, reports/b.md"\n---\n').sources, [
    { kind: 'file', path: 'notes.md' },
    { kind: 'file', path: 'reports/b.md' },
  ]);
  assert.deepEqual(pageLineage(`---
sources:
  - "notes, 2026.md"
  - "one.md, two.md"
  - "https://example.org/guide?a=b,c"
---
`).sources, [
    filename,
    { kind: 'file', path: 'one.md, two.md' },
    { kind: 'url', url: 'https://example.org/guide?a=b,c' },
  ]);
});

test('page lineage falls back to single commit when provenance omits commits array', () => {
  const lineage = pageLineage('# Note', {
    commit: {
      oid: '0123456789abcdef',
      summary: 'Cloud merge',
      author: 'bob',
      committedAt: 1_725_000_000,
    },
  });

  assert.equal(lineage.commits.length, 1);
  assert.equal(lineage.commits[0].oid, '0123456789abcdef');
});

test('page lineage rejects unsafe paths, unsafe URLs, duplicate sources keys, and malformed frontmatter', () => {
  assert.deepEqual(pageLineage('# Plain Markdown').sources, []);
  assert.deepEqual(pageLineage('---\nsources: [broken.md\n---\n').sources, []);
  assert.deepEqual(pageLineage('---\nsources: a.md\nsources: b.md\n---\n').sources, []);
  assert.deepEqual(pageLineage(String.raw`---
sources:
  - ..\private.md
  - C:/outside.md
  - /absolute.md
  - .hidden/secret.md
  - .cowiki/sources/../escape.md
  - javascript:alert(1)
  - https://user:secret@example.com/private
  - { path: nested.md }
  - notes/safe.md
  - notes/safe.md
---
`).sources, [{ kind: 'file', path: 'notes/safe.md' }]);
});

test('Source provenance exposes only safe original web URLs', () => {
  assert.equal(
    sourceOriginalUrl('---\nsource_url: "https://example.com/article"\n---\n'),
    'https://example.com/article',
  );
  assert.equal(sourceOriginalUrl('---\nsource_url: javascript:alert(1)\n---\n'), null);
  assert.equal(sourceOriginalUrl('---\nsource_url: https://user:secret@example.com\n---\n'), null);
});
