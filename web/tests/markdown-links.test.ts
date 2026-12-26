import assert from 'node:assert/strict';
import test from 'node:test';

import { isInternalPageHref, resolveMarkdownLink } from '../src/lib/markdown-links.ts';
import { lineForAnchor } from '../src/lib/page-anchors.ts';

test('resolves Markdown links relative to the linking page', () => {
  for (const [href, from, path, fragment = ''] of [
    ['go%E4%BB%93%E5%BA%93.md', '走查.md', 'go仓库.md'],
    ['../go仓库.md', 'Wiki/note.md', 'go仓库.md'],
    ['go仓库.md', 'Wiki/note.md', 'Wiki/go仓库.md'],
    ['/go仓库', 'Wiki/note.md', 'go仓库.md'],
    ['v1.2', '走查.md', 'v1.2.md'],
    ['C%23笔记.md#小%20节', '走查.md', 'C#笔记.md', '小 节'],
    ['#多包结构', 'go仓库.md', 'go仓库.md', '多包结构'],
  ]) assert.deepEqual(resolveMarkdownLink(href, from), { path, fragment }, href);
  for (const href of ['https://example.com', '//example.com', 'mailto:a@b.c', '#cowiki-wiki:go仓库', '']) {
    assert.equal(isInternalPageHref(href), false, href);
  }
});

test('finds heading and block lines outside frontmatter and fences', () => {
  const body = [
    '---', '# YAML', '---', '# C', '## C++', '```md', '## Fenced', '```',
    '## **Hello** World', '- one ^a', '- two ^b', '', 'Setext title', '---', '## 1.1 小节 ##',
  ].join('\n');
  for (const [fragment, line] of [
    ['C', 3], ['c++', 4], ['Hello World', 8], ['hello-world', 8], ['C#Hello World', 8],
    ['^a', 9], ['^b', 10], ['Setext title', 12], ['1.1 小节', 14],
    ['YAML', undefined], ['Fenced', undefined], ['^c', undefined], ['', undefined],
  ] as const) assert.equal(lineForAnchor(body, fragment), line, fragment);
});
