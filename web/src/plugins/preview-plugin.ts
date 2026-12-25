import { addDays, dateKey, startOfIsoWeek } from '../lib/journal.ts';
import { effectiveDoneDate, groupTasks, taskDay, weekBoard, type TaskItem, type TaskStatus } from '../lib/tasks.ts';

interface TaskBlock {
  type: 'tasks';
  status: TaskStatus;
  completed?: 'today' | 'this-week';
  bucket?: 'today' | 'overdue';
  groupBy?: 'date' | 'source';
}

export interface PreviewPlugin {
  id: string;
  version: string;
  api: 0;
  permissions: ['tasks.read'];
  entry: {
    id: string;
    label: string;
    title: string;
    blocks: (TaskBlock | { type: 'heading'; text: string; hint?: string })[];
  };
}

export interface Installation {
  plugin: PreviewPlugin;
  grants: string[];
}

export const packageLimit = 64 * 1024;

function record(value: unknown, keys: string): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
    && Object.keys(value).every((field) => keys.split(' ').includes(field));
}

function label(value: unknown) {
  return typeof value === 'string' && value.trim() && value.length <= 100
    && !/[\p{Cc}\p{Bidi_Control}]/u.test(value);
}

function validBlock(b: unknown) {
  if (record(b, 'type text hint') && b.type === 'heading') return label(b.text) && (b.hint === undefined || label(b.hint));
  return record(b, 'type status completed bucket groupBy') && b.type === 'tasks'
    && ['done', 'todo', 'doing', 'cancelled'].some(status => status === b.status)
    && (b.completed === undefined || (b.status === 'done' && (b.completed === 'today' || b.completed === 'this-week')))
    && (b.bucket === undefined || ((b.status === 'todo' || b.status === 'doing') && (b.bucket === 'today' || b.bucket === 'overdue')))
    && (b.groupBy === undefined || b.groupBy === 'source' || (b.groupBy === 'date' && b.status === 'done'));
}

// Installation and restoration share the exact same closed schema. Permissions
// requested by a file are distinct from grants made on this device.
export function validatePlugin(value: unknown): PreviewPlugin {
  if (!record(value, 'id version api permissions entry')
    || typeof value.id !== 'string' || value.id.length > 80 || !/^[a-z][a-z0-9-]*(\.[a-z][a-z0-9-]*)+$/.test(value.id)
    || typeof value.version !== 'string' || !/^\d{1,6}\.\d{1,6}\.\d{1,6}$/.test(value.version)) {
    throw new Error('Invalid plugin manifest.');
  }
  if (value.api !== 0) throw new Error('Incompatible plugin. This client supports API 0.');
  if (!Array.isArray(value.permissions) || value.permissions.length !== 1 || value.permissions[0] !== 'tasks.read') {
    throw new Error('Only the tasks.read permission is supported and required.');
  }
  const e = value.entry;
  if (!record(e, 'id label title blocks') || typeof e.id !== 'string' || !/^[a-z][a-z0-9-]{0,39}$/.test(e.id)
    || !label(e.label) || !label(e.title) || !Array.isArray(e.blocks) || e.blocks.length > 12
    || !e.blocks.every(validBlock) || !e.blocks.some(b => b.type === 'tasks')) {
    throw new Error('Invalid command or preview blocks.');
  }
  return value as unknown as PreviewPlugin;
}

export function restorePlugins(raw: string | null): Installation[] {
  if (!raw) return [];
  const entries: unknown = JSON.parse(raw);
  const ids = new Set<string>();
  if (!Array.isArray(entries)) throw new Error('Invalid plugin list.');
  return entries.map(({ plugin, grants }) => {
    const verified = validatePlugin(plugin);
    if (ids.has(verified.id) || !Array.isArray(grants) || !grants.every(key => typeof key === 'string')) {
      throw new Error('Invalid plugin list.');
    }
    ids.add(verified.id);
    return { plugin: verified, grants };
  });
}

export interface PreviewRow {
  text: string;
  path: string;
  line: number;
  date: string | null;
}

export function previewBlocks(plugin: PreviewPlugin, tasks: TaskItem[], now: Date) {
  const monday = startOfIsoWeek(now);
  const today = dateKey(now);
  const buckets = plugin.entry.blocks.some(b => b.type === 'tasks' && b.bucket) ? groupTasks(tasks, today) : null;
  return plugin.entry.blocks.map((block) => {
    if (block.type === 'heading') return block;
    const range = block.completed === 'this-week' ? [monday, addDays(monday, 6)]
      : block.completed === 'today' ? [now, now] : null;
    const pool = buckets && block.bucket ? buckets[block.bucket] : tasks;
    const rows = range ? weekBoard(tasks, dateKey(range[0]), dateKey(range[1]), today).done
      : pool.filter(t => t.status === block.status);
    const groups = new Map<string, PreviewRow[]>();
    for (const task of rows) {
      // Match the day that put an open task in Tasks' overdue group.
      const date = task.status === 'done' ? effectiveDoneDate(task)
        : block.bucket === 'overdue' ? (task.due && task.due < today ? task.due : taskDay(task)) : null;
      const key = block.groupBy === 'date' ? date ?? '' : block.groupBy === 'source' ? task.path : '';
      const group = groups.get(key) ?? [];
      group.push({ text: task.text, path: task.path, line: task.line, date });
      groups.set(key, group);
    }
    return { type: block.type, status: block.status, groupBy: block.groupBy, range, count: rows.length, groups };
  });
}

// Index only the rows already returned by the package. One line can match several blocks.
export function previewByNote(blocks: ReturnType<typeof previewBlocks>, query = '') {
  const notes = new Map<string, (PreviewRow & { status: TaskStatus })[]>();
  const seen = new Set<string>();
  const term = query.trim().toLowerCase();
  for (const block of blocks) {
    if (block.type !== 'tasks') continue;
    for (const rows of block.groups.values()) {
      for (const row of rows) {
        const key = row.path + ':' + row.line;
        if (seen.has(key)) continue;
        seen.add(key);
        if (term && !row.text.toLowerCase().includes(term) && !row.path.toLowerCase().includes(term)) continue;
        const group = notes.get(row.path) ?? [];
        group.push({ ...row, status: block.status });
        notes.set(row.path, group);
      }
    }
  }
  return notes;
}

export function previewSummary(blocks: ReturnType<typeof previewBlocks>, notes = previewByNote(blocks)) {
  const lists = blocks.filter(b => b.type === 'tasks');
  const count = [...notes.values()].reduce((sum, rows) => sum + rows.length, 0);
  return lists.length === 1 && lists[0].range ? { range: lists[0].range, count } : { notes: notes.size, count };
}
