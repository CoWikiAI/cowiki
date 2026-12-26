import { test, expect, type Page } from '@playwright/test';
import { createServer, type ViteDevServer } from 'vite';
import { fileURLToPath } from 'node:url';

let server: ViteDevServer;
let origin: string;

test.beforeAll(async () => {
  server = await createServer({
    root: fileURLToPath(new URL('../../', import.meta.url)),
    logLevel: 'silent',
    server: { host: '127.0.0.1', port: 0 },
  });
  await server.listen();
  const address = server.httpServer!.address();
  if (!address || typeof address === 'string') throw new Error('Missing test port');
  origin = 'http://127.0.0.1:' + address.port;
});

test.afterAll(async () => { await server.close(); });

async function setup(page: Page, body: string) {
  const space = {
    name: 'Personal', slug: 'personal', id: 'personal',
    visibility: 'private', role: 'owner', localPath: '/fixture/personal',
  };
  const files = new Map([['Doc', body]]);
  const meta = (slug: string) => ({
    slug, path: slug + '.md', title: slug, summary: '', branch: 'main', kind: 'page', children: [],
  });
  await page.route('**/*', (route) => route.request().url().startsWith(origin) ? route.continue() : route.abort());
  await page.exposeFunction('fixtureInvoke', async (cmd: string, args: { pageSlug: string; content: string }) => {
    switch (cmd) {
      case 'local_list_spaces': return [space];
      case 'local_list_pages': return Array.from(files.keys(), meta);
      case 'local_get_page': return { ...meta(args.pageSlug), body: files.get(args.pageSlug), edited_by: 'wfnuser', edited_at: 1700000000 };
      case 'local_write_page': files.set(args.pageSlug, args.content); return;
      case 'local_read_space_config': return { features: { modules: { journal: true, tasks: true, flashcards: true }, journal: { format: 'YYYY-MM-DD', folder: 'Daily', template: null } } };
      case 'local_list_page_comments': return { comments: [], snapshots: [] };
      case 'local_working_diff': case 'local_list_agent_changes': case 'local_list_sources': case 'local_list_backlinks': case 'local_recent_pages': return [];
      case 'cloud_get_status': return { state: 'unlinked', conflicts: [], message: '', pullRequest: null, committed: false, cloudSpaceId: null, cloudBaseUrl: null };
      case 'local_set_auto_checkpoint': case 'local_auto_checkpoint': return null;
      default: throw new Error('Unsupported fixture IPC: ' + cmd);
    }
  });
  await page.addInitScript(() => {
    Object.assign(window, { __TAURI_INTERNALS__: { invoke: (cmd: string, args: unknown) => Reflect.get(window, 'fixtureInvoke')(cmd, args) } });
    localStorage.setItem('cowiki.personal.preferences', JSON.stringify({ autoCheckpoint: false }));
  });
  return { getDoc: () => files.get('Doc') ?? '' };
}

test('clicking the gap above a task leaves the task in place and the Markdown unchanged', async ({ page }) => {
  const body = '**Knowledge**\n\n- [ ] Check sources\n';
  const { getDoc } = await setup(page, body);
  await page.goto(origin + '/personal/Doc');
  await page.locator('article').getByText('Check sources').click();

  const checkbox = page.locator('.cm-lp-checkbox');
  const taskTop = () => checkbox.evaluate(el => el.getBoundingClientRect().top);
  const before = await taskTop();
  await page.locator('.cm-line').nth(1).click();
  expect(Math.abs(await taskTop() - before)).toBeLessThan(1);
  await page.locator('.cm-content').screenshot({ path: test.info().outputPath('task-gap.png') });

  await page.keyboard.press('Escape');
  await expect(page.locator('.cm-content')).toHaveCount(0);
  expect(getDoc()).toBe(body);

  // The gap is still an editable Markdown line when the user actually types.
  await page.locator('article').getByText('Check sources').click();
  await page.locator('.cm-line').nth(1).click();
  await page.keyboard.type('Notes');
  await page.keyboard.press('Escape');
  await expect.poll(getDoc).toBe('**Knowledge**\nNotes\n- [ ] Check sources\n');
});

test('typing - [ ] never flashes a bullet dot and [] shortcut creates a checkbox directly', async ({ page }) => {
  await setup(page, '# Notes\n\nStart\n');
  await page.goto(origin + '/personal/Doc');
  await page.locator('article').getByText('Start').click();
  await page.locator('.cm-content').waitFor();
  await page.keyboard.press('End');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Enter');

  // Keystroke-by-keystroke `- [ ] Buy milk` must never show a bullet dot before the checkbox appears.
  const line = page.locator('.cm-line').nth(4);
  for (const ch of ['-', ' ', '[', ' ', ']']) {
    await page.keyboard.type(ch);
    await expect(line.locator('.cm-lp-bullet')).toHaveCount(0);
  }
  await page.keyboard.type(' Buy milk');
  await expect(line.locator('.cm-lp-bullet')).toHaveCount(0);
  await expect(line.locator('.cm-lp-checkbox')).toHaveCount(1);
  await expect(line).toContainText('Buy milk');

  // Press Enter -> continues task; press Enter again on empty task -> exits list cleanly (no blank gap).
  await page.keyboard.press('Enter');
  await page.keyboard.press('Enter');
  // `[] ` at line start expands immediately into a checkbox without flashing a bullet dot.
  await page.keyboard.type('[]');
  await page.keyboard.type(' ');
  await page.keyboard.type('Quick task');
  const quickLine = page.locator('.cm-line', { hasText: 'Quick task' });
  await expect(quickLine.locator('.cm-lp-bullet')).toHaveCount(0);
  await expect(quickLine.locator('.cm-lp-checkbox')).toHaveCount(1);
});

test('ordered lists auto-number on Enter, exit cleanly on empty item, and renumber on Tab', async ({ page }) => {
  const { getDoc } = await setup(page, '# Plan\n\nIntro\n');
  await page.goto(origin + '/personal/Doc');
  await page.locator('article').getByText('Intro').click();
  await page.locator('.cm-content').waitFor();
  await page.keyboard.press('End');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Enter');

  await page.keyboard.type('1. Alpha');
  await page.keyboard.press('Enter');
  await page.keyboard.type('Beta');
  await page.keyboard.press('Enter');
  await page.keyboard.type('Gamma');

  await expect(page.locator('.cm-lp-ol-mark')).toHaveText(['1.', '2.', '3.']);

  // Tab on `2. Beta` nests it as `1.` and renumbers `3. Gamma` -> `2.`.
  await page.locator('.cm-line', { hasText: 'Beta' }).click();
  await page.keyboard.press('Tab');
  await expect(page.locator('.cm-lp-ol-mark')).toHaveText(['1.', '1.', '2.']);

  // Shift-Tab restores `2. Beta` and `3. Gamma`.
  await page.keyboard.press('Shift+Tab');
  await expect(page.locator('.cm-lp-ol-mark')).toHaveText(['1.', '2.', '3.']);

  // Enter on empty 2nd item exits the list cleanly without adding a blank line.
  await page.locator('.cm-line', { hasText: 'Gamma' }).click();
  await page.keyboard.press('End');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Enter');
  await page.keyboard.type('After list');
  await expect(page.locator('.cm-lp-ol-mark')).toHaveText(['1.', '2.', '3.']);

  // Toggle task via Mod+Enter and verify persisted Markdown has clean ASCII spaces (no WebKit NBSP).
  await page.keyboard.press('ControlOrMeta+Enter');
  await expect(page.locator('.cm-line', { hasText: 'After list' }).locator('.cm-lp-checkbox')).toHaveCount(1);
  await page.keyboard.press('Escape');
  await expect.poll(getDoc).toContain('1. Alpha\n2. Beta\n3. Gamma\n- [ ] After list');
  expect(getDoc()).not.toContain('\u00a0');
});

test('live preview renders flashcard tags, cloze deletions, highlights, and extended task statuses', async ({ page }) => {
  const md = [
    '# Study',
    '',
    '- What is a closure？#card',
    '  A function with its lexical environment',
    '- Rust provides {{cloze zero-cost}} abstractions [[card]]',
    '- Highlight ==key term== here',
    '- [/] Working item',
    '- [-] Dropped item',
    '',
    'Footer line',
  ].join('\n');
  await setup(page, md);
  await page.goto(origin + '/personal/Doc');
  await page.locator('article').getByText('Footer line').click();
  await page.locator('.cm-content').waitFor();

  await expect(page.locator('.cm-lp-card-tag')).toHaveCount(2);
  await expect(page.locator('.cm-lp-cloze')).toHaveText(['zero-cost']);
  await expect(page.locator('.cm-lp-highlight')).toHaveText(['key term']);
  await expect(page.locator('.cm-lp-checkbox[data-task-state="doing"]')).toHaveCount(1);
  await expect(page.locator('.cm-lp-checkbox[data-task-state="cancelled"]')).toHaveCount(1);
  await expect(page.locator('.cm-lp-task-cancelled')).toContainText('Dropped item');
});
