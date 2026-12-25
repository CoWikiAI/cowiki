import assert from 'node:assert/strict';
import test from 'node:test';
import { DEFAULT_JOURNAL_CONFIG } from '../src/lib/journal.ts';
import { tasksFromSources } from '../src/lib/tasks.ts';
import { previewBlocks, previewByNote, previewSummary, restorePlugins, validatePlugin } from '../src/plugins/preview-plugin.ts';

const block = { type: 'tasks', status: 'done', completed: 'today', groupBy: 'source' };
const entry = { id: 'list', label: 'List', title: 'Notes', blocks: [block] };
const manifest = { id: 'demo.notes', version: '1.0.0', api: 0, permissions: ['tasks.read'], entry };

test('packages cannot grant themselves access, name a source or supply code', () => {
  assert.deepEqual(validatePlugin(manifest), manifest);
  for (const change of [
    { id: 'journal' }, { id: 'demo.notes:show' }, { api: '0' }, { version: '' },
    { script: 'run' }, { permissions: [] }, { permissions: ['tasks.read', 'pages.write'] }, { grants: ['a'] },
    { entry: { ...entry, blocks: [{ ...block, path: 'Notes.md' }] } },
    { entry: { ...entry, blocks: [{ ...block, bucket: 'today' }] } },
    { entry: { ...entry, blocks: [{ type: 'tasks', status: 'todo', bucket: 'unknown' }] } },
    { entry: { ...entry, blocks: [{ type: 'tasks', status: 'cancelled', bucket: 'today' }] } },
    { entry: { ...entry, blocks: [{ ...block, status: 'todo' }] } },
    { entry: { ...entry, blocks: [block, { type: 'html', text: 'Hello' }] } },
    { entry: { ...entry, blocks: [block, { type: 'heading', text: 'Notes', hint: { url: 'x' } }] } },
    { entry: { ...entry, blocks: Array(13).fill(block) } },
  ]) assert.throws(() => validatePlugin({ ...manifest, ...change }));
});

test('restart revalidates the package and never combines duplicate plugin identities', () => {
  const item = { plugin: manifest, grants: ['first'] };
  assert.deepEqual(restorePlugins(JSON.stringify([item])), [item]);
  assert.throws(() => restorePlugins(JSON.stringify([item, item])));
  assert.throws(() => restorePlugins(JSON.stringify([{ ...item, plugin: { ...manifest, api: 3 } }])), /API 0/);
});

test('preview follows Tasks journal fallback and local ISO weeks across New Year', () => {
  const now = new Date(2027, 0, 1, 23, 30);
  const tasks = tasksFromSources([
    { path: 'journal/2027-01-01.md', content: '# Daily\n- DONE Logseq\n- [x] No stamp' },
    { path: 'A.md', content: '- [x] Last Monday ✅ 2026-12-28\n- [x] Earlier ✅ 2026-12-27\n- [ ] Next' },
  ], DEFAULT_JOURNAL_CONFIG);
  const result = previewBlocks(validatePlugin({ ...manifest, entry: { ...entry, blocks: [
    block, { ...block, completed: 'this-week', groupBy: 'date' }, { type: 'tasks', status: 'todo' },
  ] } }), tasks, now);
  const groups = result.map(b => {
    assert.equal(b.type, 'tasks');
    return b.groups;
  });
  assert.deepEqual([...groups[0].values()], [[{ path: 'journal/2027-01-01.md', line: 1, text: 'Logseq', date: '2027-01-01' }]]);
  assert.deepEqual([...groups[1].keys()], ['2027-01-01', '2026-12-28']);
  assert.equal(groups[2].get('')?.[0].text, 'Next');
});

test('a multi-block preview counts distinct notes and source lines, including undated tasks', () => {
  const tasks = tasksFromSources([
    { path: 'A.md', content: '- DOING Review\n- TODO Publish' },
    { path: 'B.md', content: '- [ ] Publish' },
  ], DEFAULT_JOURNAL_CONFIG);
  const todo = { type: 'tasks', status: 'todo' };
  const plugin = validatePlugin({ ...manifest, entry: { ...entry, blocks: [
    { type: 'tasks', status: 'doing' }, todo, { ...todo, groupBy: 'source' },
  ] } });
  const blocks = previewBlocks(plugin, tasks, new Date());
  assert.deepEqual(previewSummary(blocks), { count: 3, notes: 2 });
  assert.deepEqual([...previewByNote(blocks, ' PUBLISH ').values()].flat().map(row => row.line), [1, 0]);
  assert.deepEqual(previewSummary(blocks, previewByNote(blocks, 'a.Md')), { count: 2, notes: 1 });
  assert.deepEqual(previewSummary(previewBlocks(plugin, [], new Date())), { count: 0, notes: 0 });
});

test('open task buckets use the Tasks calendar, preserve overdue dates and exclude undated work', () => {
  const tasks = tasksFromSources([
    { path: 'A.md', content: '- TODO Late 📅 2026-12-31 ⏳ 2027-01-02\n- TODO Today ⏳ 2027-01-01\n- TODO Later 📅 2027-01-02\n- TODO Someday\n- DONE Shipped 📅 2026-12-31' },
    { path: 'journal/2027-01-01.md', content: '- DOING Review' },
  ], DEFAULT_JOURNAL_CONFIG);
  const plugin = validatePlugin({ ...manifest, entry: { ...entry, blocks: [
    { type: 'tasks', status: 'todo', bucket: 'overdue' },
    { type: 'tasks', status: 'todo', bucket: 'today' },
    { type: 'tasks', status: 'doing', bucket: 'today' },
  ] } });
  const blocks = previewBlocks(plugin, tasks, new Date(2027, 0, 1, 0, 1));
  assert.deepEqual(blocks.map(b => b.type === 'tasks' && b.count), [1, 1, 1]);
  const rows = [...previewByNote(blocks).values()].flat();
  assert.deepEqual(rows.map(row => row.text), ['Late', 'Today', 'Review']);
  assert.equal(rows[0].date, '2026-12-31');
  assert.equal(previewByNote(blocks, 'Later').size, 0);
});
