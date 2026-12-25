import { test, expect, type Page } from '@playwright/test';
import { createServer, type ViteDevServer } from 'vite';
import { fileURLToPath } from 'node:url';

// Exercise the actual desktop UI with a disposable native IPC boundary, not a
// replacement React component. Files/settings survive a reload in each test.
let server: ViteDevServer;
let origin: string;
test.use({ timezoneId: 'America/New_York' });
test.beforeAll(async () => {
  server = await createServer({ root: fileURLToPath(new URL('../../', import.meta.url)), logLevel: 'silent', server: { host: '127.0.0.1', port: 0 } });
  await server.listen();
  const address = server.httpServer!.address();
  if (!address || typeof address === 'string') throw new Error('Missing test port');
  origin = 'http://127.0.0.1:' + address.port;
});
test.afterAll(async () => { await server.close(); });

// One Settings window; the sidebar's gear opens it on the Space's group.
async function openModulesSettings(page: Page) {
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await expect(page.getByRole('dialog').getByRole('heading', { name: 'General', exact: true })).toBeVisible();
}

const today = 'Daily/2026-11-01'; // local day at 02:30 UTC on November 2
const unknownSettings = { version: 7, data: ['preserve'] };
interface FixtureOptions {
  beforeWrite?: () => Promise<void>;
  onRemove?: (space: string) => void;
  beforeConfig?: (space: string) => Promise<void>;
  beforePage?: (space: string, slug: string) => Promise<void>;
  disabled?: boolean;
  secondSpace?: boolean;
  allModules?: boolean;
  tasksFromFiles?: boolean;
  beforeTasks?: () => Promise<void>;
}
async function desktop(page: Page, options: FixtureOptions = {}) {
  const files = new Map([['Welcome', '# Welcome\n'], ['Template', '# {{title}}\n\nFrom my template {{date}}']]);
  const space = { name: 'Personal', slug: 'personal', id: 'personal', visibility: 'private', role: 'owner', localPath: '/fixture/personal' };
  const work = { ...space, name: 'Work', slug: 'work', id: 'work', localPath: '/fixture/work' };
  const otherFiles = new Map([['Other', '# Other notebook\n']]);
  let config = {
    features: {
      modules: {
        journal: !options.disabled,
        ...(options.allModules ? { tasks: true, flashcards: true } : {}),
        later: false,
      },
      journal: { format: 'YYYY-MM-DD', folder: 'Daily', template: 'Template.md' },
      nextPlugin: unknownSettings,
    },
  };
  const creates: string[] = [];
  const calls: Record<string, number> = {};
  const meta = (slug: string) => ({ slug, path: slug + '.md', title: slug, summary: '', branch: 'main', kind: 'page', children: [] });
  await page.clock.setFixedTime(new Date('2026-11-02T02:30:00Z'));
  await page.route('**/*', route => route.request().url().startsWith(origin) ? route.continue() : route.abort());
  await page.exposeFunction('fixtureInvoke', async (cmd: string, args: { spaceSlug: string; pageSlug: string; content: string; createOnly: boolean; expectedContent?: string; config: typeof config }) => {
    calls[cmd] = (calls[cmd] ?? 0) + 1;
    const notes = args?.spaceSlug === 'work' ? otherFiles : files;
    switch (cmd) {
      case 'local_list_spaces': return options.secondSpace ? [space, work] : [space];
      case 'local_remove_space': options.onRemove?.(args.spaceSlug); return;
      case 'local_list_pages': return Array.from(notes.keys(), meta);
      case 'local_get_page': {
        await options.beforePage?.(args.spaceSlug, args.pageSlug);
        if (!notes.has(args.pageSlug)) throw new Error('No such file or directory (os error 2)');
        return { ...meta(args.pageSlug), body: notes.get(args.pageSlug) };
      }
      case 'local_write_page':
        await options.beforeWrite?.();
        if (args.createOnly && notes.has(args.pageSlug)) throw new Error('a page with this name already exists');
        if (args.expectedContent != null && args.expectedContent !== notes.get(args.pageSlug)) throw new Error('page changed');
        notes.set(args.pageSlug, args.content);
        if (args.createOnly) creates.push(args.pageSlug);
        return;
      case 'local_read_space_config': await options.beforeConfig?.(args.spaceSlug); return config;
      case 'local_write_space_config': config = args.config; return;
      case 'local_list_page_comments': return { comments: [], snapshots: [] };
      case 'local_list_task_sources':
        await options.beforeTasks?.();
        if (options.tasksFromFiles) return Array.from(notes, ([slug, content]) => ({ path: slug + '.md', content }));
        if (options.allModules) return [];
        throw new Error('Unsupported fixture IPC: ' + cmd);
      case 'local_list_card_sources': case 'local_list_broken_links':
        if (options.allModules) return [];
        throw new Error('Unsupported fixture IPC: ' + cmd);
      case 'local_read_card_reviews':
        if (options.allModules) return null;
        throw new Error('Unsupported fixture IPC: ' + cmd);
      case 'local_working_diff': case 'local_list_agent_changes': case 'local_list_sources': case 'local_list_backlinks': case 'local_recent_pages': return [];
      case 'cloud_get_status': return { state: 'unlinked', conflicts: [], message: '', pullRequest: null, committed: false, cloudSpaceId: null, cloudBaseUrl: null };
      case 'local_set_auto_checkpoint': case 'local_auto_checkpoint': return null;
      default: throw new Error('Unsupported fixture IPC: ' + cmd);
    }
  });
  await page.addInitScript(() => {
    const ipc = { pending: 0, async invoke(cmd: string, args: unknown) {
      ipc.pending++;
      try { return await Reflect.get(window, 'fixtureInvoke')(cmd, args); }
      finally { ipc.pending--; }
    } };
    Object.assign(window, { __TAURI_INTERNALS__: ipc });
    if (!localStorage.getItem('cowiki.personal.preferences'))
      localStorage.setItem('cowiki.personal.preferences', JSON.stringify({ autoCheckpoint: false }));
  });
  return { files, creates, calls, config: () => config };
}

const todayLabel = 'Sunday, November 1, 2026';
const journalsButton = (page: Page) => page.getByRole('button', { name: 'Journals', exact: true });
const todayEntry = (page: Page) => page.getByRole('region', { name: todayLabel });
// An empty day is one bullet ready for text, as in Logseq.
const emptyDay = (page: Page) => todayEntry(page).getByRole('button', { name: 'Write in this day' });

const homeButton = (page: Page) => page.getByRole('button', { name: 'Home', exact: true });

async function confirmSpaceRemoval(page: Page) {
  await page.getByRole('button', { name: 'Space actions' }).click();
  await page.getByRole('menuitem', { name: 'Remove Space' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Remove Space' }).click();
}

test('removal keeps a conflicted page open and waits for a successful save before switching Spaces', async ({ page }) => {
  let conflict = true;
  let savedAtRemoval = '';
  const removed: string[] = [];
  const state = await desktop(page, {
    secondSpace: true,
    beforeWrite: async () => { if (conflict) throw new Error('External edit'); },
    onRemove: (slug) => {
      removed.push(slug);
      savedAtRemoval = state.files.get('Welcome') ?? '';
    },
  });
  state.files.set('Welcome', '# Welcome\n\nEditable body.');
  await page.goto(origin);
  await page.getByText('Welcome', { exact: true }).first().click();
  await page.getByText('Editable body.').click();
  await expect(page.locator('.cm-content')).toBeVisible();
  await page.keyboard.type('keep this draft');
  await confirmSpaceRemoval(page);
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.locator('.cm-content')).toContainText('keep this draft');
  expect(removed).toEqual([]);
  conflict = false;
  await confirmSpaceRemoval(page);
  await expect(page.locator('[data-space-title]')).toContainText('Work');
  expect(removed).toEqual(['personal']);
  expect(savedAtRemoval).toContain('keep this draft');
});

test('removing the last Space waits for inline journal edits on Home', async ({ page }) => {
  const removed: string[] = [];
  let conflict = false;
  const state = await desktop(page, {
    beforeWrite: async () => { if (conflict) throw new Error('Journal conflict'); },
    onRemove: (slug) => { removed.push(slug); },
  });
  await page.goto(origin);
  await emptyDay(page).click();
  await expect(todayEntry(page).locator('.cm-content')).toBeVisible();
  conflict = true;
  await page.keyboard.type('draft journal');
  await confirmSpaceRemoval(page);
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(todayEntry(page).locator('.cm-content')).toContainText('draft journal');
  expect(removed).toEqual([]);
  conflict = false;
  await confirmSpaceRemoval(page);
  await expect(page.locator('[data-space-title]')).toHaveCount(0);
  expect(removed).toEqual(['personal']);
  expect(state.files.get(today)).toContain('draft journal');
});

test('a Space opens on Home with today to write in; Journals holds the earlier days', async ({ page }) => {
  const state = await desktop(page);
  state.files.set('Daily/2026-10-30', '# 2026-10-30\n\nAn earlier day\n');
  await page.goto(origin);
  await expect(homeButton(page)).toHaveAttribute('aria-current', 'page');
  await expect(page.getByRole('button', { name: 'Wiki', exact: true })).toHaveCount(0);
  // Home shows today only; opening it writes nothing.
  await expect(emptyDay(page)).toBeVisible();
  await expect(page.getByRole('region', { name: 'Friday, October 30, 2026' })).toHaveCount(0);
  expect(state.creates).toEqual([]);

  await emptyDay(page).click();
  // The template's title is the day's heading, so only its body is edited.
  await expect(todayEntry(page).locator('.cm-content')).toHaveText('From my template 2026-11-01');
  await page.keyboard.press('End');
  await page.keyboard.type(' and more');
  await page.keyboard.press('Escape');
  await expect(todayEntry(page).locator('.cm-content')).toHaveCount(0);
  await expect(todayEntry(page)).toContainText('From my template 2026-11-01 and more');
  expect(state.creates).toEqual([today]);
  expect(state.files.get(today)).toBe('# 2026-11-01\n\nFrom my template 2026-11-01 and more');

  // Journals is the stream: today first, earlier days below, each edited in place.
  await journalsButton(page).click();
  await expect(journalsButton(page)).toHaveAttribute('aria-current', 'page');
  await expect(todayEntry(page)).toContainText('From my template 2026-11-01 and more');
  await page.getByText('An earlier day').click();
  await expect(page.locator('.cm-content')).toHaveText('An earlier day');
  await page.keyboard.press('Escape');

  const savedBody = state.files.get(today);
  await openModulesSettings(page);
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('checkbox', { name: /Daily journal|Daily Notes/i }).uncheck();
  await dialog.getByRole('button', { name: 'Save', exact: true }).click();
  // Saved: the bar goes; the window stays open until closed.
  await expect(dialog.getByRole('button', { name: 'Save', exact: true })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(journalsButton(page)).toHaveCount(0);
  await expect(homeButton(page)).toBeVisible();
  expect(state.config().features.modules.later).toBe(false);
  expect(state.config().features.nextPlugin).toEqual(unknownSettings);
  expect(state.files.get(today)).toBe(savedBody);
  await page.goto(origin + '/personal/' + today);
  await expect(page.locator('article')).toContainText('From my template 2026-11-01');
  await expect(page.getByRole('button', { name: 'Tasks', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Flashcards', exact: true })).toBeVisible();
});

test('disabling an open plugin view returns Home and keeps the other views available', async ({ page }) => {
  const state = await desktop(page, { allModules: true });
  await page.goto(origin + '/personal/Welcome');
  await expect(page.locator('article')).toContainText('Welcome');
  for (const label of ['Tasks', 'Flashcards']) {
    const tab = page.getByRole('button', { name: label, exact: true });
    await tab.click();
    await expect(tab).toHaveAttribute('aria-current', 'page');
    await openModulesSettings(page);
    const dialog = page.getByRole('dialog');
    await dialog.getByRole('checkbox', { name: new RegExp('^' + label) }).uncheck();
    const save = dialog.getByRole('button', { name: 'Save', exact: true });
    await save.click();
    await expect(save).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(tab).toHaveCount(0);
    await expect(homeButton(page)).toHaveAttribute('aria-current', 'page');
    await expect(journalsButton(page)).toBeVisible();
  }
  await page.getByRole('button', { name: 'Back', exact: true }).click();
  await expect(page.locator('article')).toContainText('Welcome');
  expect(state.config().features.modules).toMatchObject({ tasks: false, flashcards: false, journal: true });
  expect(state.creates).toEqual([]);
});

async function openLocalPlugins(page: Page) {
  await openModulesSettings(page);
  await page.getByRole('button', { name: 'Local plugins', exact: true }).click();
}

async function grantTaskAccess(page: Page) {
  await page.getByRole('switch').click();
  await page.getByRole('button', { name: 'Allow task reading and enable' }).click();
}

const previewPlugin = {
  id: 'test.notes', version: '1.0.0', api: 0, permissions: ['tasks.read'],
  entry: { id: 'show', label: 'Read list', title: 'Finished', blocks: [
    { type: 'tasks', status: 'done', completed: 'this-week', groupBy: 'date' },
    { type: 'heading', text: 'Notes', hint: '<img src=x>' },
  ] },
};

async function choosePlugin(page: Page, plugin = previewPlugin) {
  await page.getByLabel('Choose plugin file').setInputFiles({
    name: 'plugin.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(plugin)),
  });
}

test('a read-only preview needs a grant per Space and a new grant after replacement', async ({ page }) => {
  const state = await desktop(page, { allModules: true, secondSpace: true, tasksFromFiles: true });
  const original = '# Welcome\n- [x] Monday [done:: 2026-10-26]\n- [x] Sunday ✅ 2026-11-01\n- [x] Earlier ✅ 2026-10-25\n- [ ] Pending';
  state.files.set('Welcome', original);
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const action = button('Read list');
  const dialog = page.getByRole('dialog');
  const toggle = page.getByRole('switch');
  await page.goto(origin + '/personal/Welcome');
  await expect(page.locator('article')).toContainText('Monday');
  await expect(action).toHaveCount(0);
  await openLocalPlugins(page);
  // Home may already have counted tasks during startup. Installation adds no read.
  const readsBeforeInstall = state.calls.local_list_task_sources ?? 0;
  await choosePlugin(page, { ...previewPlugin, api: 1 });
  await expect(dialog).toContainText('This client supports API 0');
  await choosePlugin(page);
  await button('Install without enabling').click();
  await expect(toggle).not.toBeChecked();
  await expect(dialog).toContainText('Review this week’s completed tasks by day');
  await toggle.press('Space');
  await expect(dialog).toContainText('Personal');
  await expect(dialog).toContainText('test.notes · v1.0.0');
  await expect(button('Cancel')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(toggle).toBeFocused();
  await expect(toggle).not.toBeChecked();
  await page.keyboard.press('Escape');
  await expect(action).toHaveCount(0);
  expect(state.calls.local_list_task_sources ?? 0).toBe(readsBeforeInstall);
  await openLocalPlugins(page);
  await grantTaskAccess(page);
  await page.keyboard.press('Escape');
  await page.reload();
  await expect(action).toBeVisible();
  for (let run = 0; run < 2; run++) {
    await action.click();
    await expect(dialog).toContainText('Monday');
    await expect(dialog).toContainText('Sunday');
    await expect(dialog).toContainText('2 tasks completed');
    await expect(dialog).not.toContainText(/Earlier|Pending/);
    await expect(dialog).toContainText('<img src=x>');
    await expect(dialog.locator('input, img')).toHaveCount(0);
    if (!run) {
      await page.keyboard.press('ArrowDown');
      await expect(dialog.getByRole('button', { name: /Sunday/ })).toBeFocused();
      await page.keyboard.press('ArrowDown');
      await expect(dialog.getByRole('button', { name: /Monday.*Welcome.md.*Line 2/ })).toBeFocused();
      await page.keyboard.press('ArrowUp');
      await expect(dialog.getByRole('button', { name: /Sunday/ })).toBeFocused();
      await page.keyboard.press('Escape');
    }
  }
  await dialog.getByRole('button', { name: /Monday.*Welcome.md.*Line 2/ }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.locator('article')).toContainText('Monday');
  await button('W').click();
  await expect(action).toHaveCount(0);
  await openLocalPlugins(page);
  await grantTaskAccess(page);
  await page.keyboard.press('Escape');
  await action.click();
  await expect(dialog).toContainText('No tasks here.');
  await expect(dialog).not.toContainText('Monday');
  await page.keyboard.press('Escape');
  await button('P').click();
  await expect(action).toBeVisible();
  await openLocalPlugins(page);
  await choosePlugin(page, { ...previewPlugin, version: '1.1.0', entry: { ...previewPlugin.entry, title: 'Updated' } });
  await button('Replace and revoke all grants').click();
  await expect(toggle).not.toBeChecked();
  await grantTaskAccess(page);
  await button('Manage Updated').click();
  await expect(dialog).toContainText('test.notes · v1.1.0');
  await expect(dialog.getByRole('heading', { name: 'Updated' })).toBeFocused();
  await button('Open preview').click();
  await expect(dialog.getByRole('button', { name: /Monday/ })).toBeVisible();
  await expect(dialog).toContainText('Updated');
  await page.keyboard.press('Escape');
  await button('W').click();
  await expect(action).toHaveCount(0);
  await button('P').click();
  await expect(action).toBeVisible();
  await openLocalPlugins(page);
  await page.getByRole('switch').click();
  await page.keyboard.press('Escape');
  await expect(action).toHaveCount(0);
  await openLocalPlugins(page);
  await grantTaskAccess(page);
  await button('Manage Updated').click();
  await button('Uninstall').click();
  await expect(dialog).toContainText('Remove test.notes from every Space on this device?');
  await expect(button('Cancel')).toBeFocused();
  await button('Cancel').click();
  await expect(toggle).toBeChecked();
  await button('Manage Updated').click();
  await button('Uninstall').click();
  await button('Confirm uninstall').click();
  await page.keyboard.press('Escape');
  await page.reload();
  await expect(journalsButton(page)).toBeVisible();
  await expect(button('Tasks')).toBeVisible();
  await expect(button('Flashcards')).toBeVisible();
  await expect(action).toHaveCount(0);
  expect(state.files.get('Welcome')).toBe(original);
  expect(state.calls.local_write_page ?? 0).toBe(0);
  expect(state.calls.local_write_space_config ?? 0).toBe(0);
});

test('trial uses no Space data and report tools search only the granted snapshot', async ({ page }) => {
  const state = await desktop(page, { allModules: true, tasksFromFiles: true });
  state.files.set('Welcome', '# Welcome\n- [x] Release ✅ 2026-11-01\n- [x] Research ✅ 2026-10-31\n- TODO Private');
  const dialog = page.getByRole('dialog');
  const button = (name: string) => dialog.getByRole('button', { name, exact: true });
  await page.goto(origin + '/personal/Welcome');
  await openLocalPlugins(page);
  const reads = () => state.calls.local_list_task_sources ?? 0;
  const initial = reads();
  await choosePlugin(page);
  await button('Try with sample data').click();
  await expect(dialog).toContainText('Sample data');
  await expect(dialog).toContainText('Outline the first milestone');
  await expect(dialog).not.toContainText('Release');
  await expect(dialog.locator('[data-source]')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(button('Try with sample data')).toBeFocused();
  await button('Install without enabling').click();
  await button('Manage Finished').click();
  await button('Try with sample data').click();
  await button('Enable').click();
  await expect(button('Cancel')).toBeFocused();
  expect(reads()).toBe(initial);
  await button('Allow task reading and enable').click();
  await button('Manage Finished').click();
  await button('Open preview').click();
  await expect(dialog).toContainText('Release');
  await dialog.getByRole('button', { name: /By note/ }).click();
  await expect(dialog.locator('[data-source]')).toHaveCount(2);
  await button('Search').click();
  const search = dialog.getByRole('textbox', { name: 'Search tasks or notes' });
  await search.fill('Private');
  await expect(dialog).toContainText('No results');
  await search.fill('research');
  await expect(dialog.locator('[data-source]')).toHaveCount(1);
  await expect(dialog).toContainText('1 task completed');
  await expect(dialog.locator('mark')).toHaveText('Research');
  await page.keyboard.press('Escape');
  await expect(button('Search')).toBeFocused();
  await expect(dialog.locator('[data-source]')).toHaveCount(2);
  expect(reads()).toBe(initial + 1);
  expect(state.calls.local_write_page ?? 0).toBe(0);
});

test('find installed plugins by command or ID and cancel a replacement', async ({ page }) => {
  await desktop(page, { allModules: true });
  await page.goto(origin + '/personal/Welcome');
  await openLocalPlugins(page);
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  for (const id of ['alpha', 'beta', 'gamma', 'delta', 'omega']) {
    await choosePlugin(page, { ...previewPlugin, id: 'test.' + id, entry: { ...previewPlugin.entry, label: 'Read ' + id } });
    await button('Install without enabling').click();
  }
  const search = page.getByRole('searchbox', { name: 'Search plugins' });
  await search.fill('read OMEGA');
  const toggle = page.getByRole('switch');
  await expect(toggle).toHaveAccessibleName('Finished · test.omega');
  await search.fill('test.beta');
  await expect(toggle).toHaveAccessibleName('Finished · test.beta');
  await grantTaskAccess(page);
  await choosePlugin(page, { ...previewPlugin, id: 'test.beta', version: '1.1.0' });
  await expect(page.getByRole('dialog')).toContainText('v1.0.0 → v1.1.0');
  await button('Cancel installation').click();
  await expect(toggle).toBeChecked();
  await expect(search).toHaveValue('test.beta');
});

test('same-title plugins stay distinct and preview cannot discard a Space draft', async ({ page }) => {
  const state = await desktop(page, { allModules: true });
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  await page.goto(origin + '/personal/Welcome');
  await openModulesSettings(page);
  await page.getByRole('checkbox', { name: /^Flashcards/ }).uncheck();
  await button('Local plugins').click();
  await choosePlugin(page);
  await button('Install without enabling').click();
  await grantTaskAccess(page);
  await choosePlugin(page, { ...previewPlugin, id: 'other.notes' });
  await button('Install without enabling').click();
  await expect(page.getByRole('switch', { name: /test.notes/ })).toBeChecked();
  await expect(page.getByRole('switch', { name: /other.notes/ })).not.toBeChecked();
  await button('Manage Finished · test.notes').click();
  await expect(button('Open preview')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(button('Save')).toBeVisible();
  expect(state.calls.local_write_space_config ?? 0).toBe(0);
});

for (const change of ['switch away and back', 'disable and re-enable']) test('drop a pending preview after ' + change, async ({ page }) => {
  const gate = Promise.withResolvers<void>();
  const started = Promise.withResolvers<void>();
  let held = false;
  const state = await desktop(page, { allModules: true, secondSpace: true, tasksFromFiles: true,
    beforeTasks: async () => {
      if (!held) return;
      held = false;
      started.resolve();
      await gate.promise;
    } });
  state.files.set('Welcome', '# Welcome\n- [x] Private ✅ 2026-11-01');
  await page.goto(origin + '/personal/Welcome');
  await openLocalPlugins(page);
  await choosePlugin(page);
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  await button('Install without enabling').click();
  await grantTaskAccess(page);
  await page.keyboard.press('Escape');
  try {
    held = true;
    await button('Read list').click();
    await started.promise;
    if (change === 'switch away and back') {
      await button('W').click();
      await expect(button('Read list')).toHaveCount(0);
      await button('P').click();
    } else {
      await openLocalPlugins(page);
      await page.getByRole('switch').click();
      await grantTaskAccess(page);
      await page.keyboard.press('Escape');
    }
    await expect(button('Read list')).toBeVisible();
  } finally { gate.resolve(); }
  await page.waitForFunction(() => Reflect.get(window, '__TAURI_INTERNALS__').pending === 0);
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await button('Read list').click();
  await expect(page.getByRole('dialog')).toContainText('Private');
});

test('a deep link opens its page; the root opens Home without writing a note', async ({ page }) => {
  const state = await desktop(page);
  await page.goto(origin + '/personal/Welcome');
  await expect(page.locator('article')).toContainText('Welcome');
  await expect(journalsButton(page)).toBeVisible();
  await page.goto(origin);
  await expect(emptyDay(page)).toBeVisible();
  expect(state.creates).toEqual([]);
});

test('a page edits where it is clicked; selecting text does not edit', async ({ page }) => {
  const state = await desktop(page);
  state.files.set('Welcome', '# Welcome\n\nFirst paragraph here.\n\nSecond paragraph there.\n');
  await page.goto(origin + '/personal/Welcome');
  await expect(page.getByRole('button', { name: 'Edit', exact: true })).toHaveCount(0);
  const second = page.locator('article').getByText('Second paragraph there.');
  // A drag selection is for commenting, not editing.
  const box = (await second.boundingBox())!;
  await page.mouse.move(box.x + 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width - 2, box.y + box.height / 2, { steps: 5 });
  await page.mouse.up();
  await expect(page.locator('.cm-content')).toHaveCount(0);
  await page.evaluate(() => window.getSelection()?.removeAllRanges());
  // A click edits, with the caret where the click was.
  await second.click({ position: { x: 2, y: box.height / 2 } });
  await expect(page.locator('.cm-content')).toBeVisible();
  await page.keyboard.type('NEW ');
  await page.keyboard.press('Escape');
  await expect(page.locator('article')).toContainText('NEW Second paragraph there.');
  expect(state.files.get('Welcome')).toContain('\n\nNEW Second paragraph there.');
});

test('a disabled Space never offers Journals while its settings are still loading', async ({ page }) => {
  const gate = Promise.withResolvers<void>();
  const reading = Promise.withResolvers<void>();
  const state = await desktop(page, { disabled: true, beforeConfig: () => { reading.resolve(); return gate.promise; } });
  try {
    await page.goto(origin);
    await reading.promise;
    // Home opens at once; module entries wait for the Space's settings.
    await expect(homeButton(page)).toHaveAttribute('aria-current', 'page');
    await expect(page.getByRole('button', { name: 'Tasks', exact: true })).toHaveCount(0);
    await expect(journalsButton(page)).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Write in this day' })).toHaveCount(0);
  } finally { gate.resolve(); }
  await expect(homeButton(page)).toHaveAttribute('aria-current', 'page');
  await expect(journalsButton(page)).toHaveCount(0);
  await openModulesSettings(page);
  await expect(page.getByRole('checkbox', { name: /Daily journal|Daily Notes/i })).not.toBeChecked();
  expect(state.creates).toEqual([]);
});

for (const switchBack of [false, true]) test(`a slow first write to today is dropped after switching ${switchBack ? 'away and back' : 'away'}`, async ({ page }) => {
  const gate = Promise.withResolvers<void>();
  const started = Promise.withResolvers<void>();
  const state = await desktop(page, { secondSpace: true, beforePage: async (space, slug) => {
    if (space === 'personal' && slug === today) { started.resolve(); await gate.promise; }
  } });
  try {
    await page.goto(origin);
    await emptyDay(page).click();
    await started.promise;
    await page.getByRole('button', { name: 'W', exact: true }).click();
    await expect(page.locator('[data-space-title]')).toHaveAttribute('title', 'Work');
    await expect(todayEntry(page)).toBeVisible();
    if (switchBack) {
      await page.getByRole('button', { name: 'P', exact: true }).click();
      await expect(page.locator('[data-space-title]')).toHaveAttribute('title', 'Personal');
    }
  } finally { gate.resolve(); }
  await page.waitForFunction(() => Reflect.get(window, '__TAURI_INTERNALS__').pending === 0);
  await expect(page).toHaveURL(origin + '/');
  await expect(page.locator('.cm-content')).toHaveCount(0);
  expect(state.creates).toEqual([]);
});

test('saving a journal folder does not revert an external update to another plugin', async ({ page }) => {
  const state = await desktop(page);
  await page.goto(origin);
  await expect(journalsButton(page)).toBeVisible();
  await openModulesSettings(page);
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: 'Journal', exact: true }).click();
  await dialog.locator('section').filter({ has: page.getByRole('heading', { name: 'Journal', exact: true }) }).getByLabel('Folder', { exact: true }).fill('Diary');
  state.config().features.modules.later = true; // another client after opening
  await dialog.getByRole('button', { name: 'Save', exact: true }).click();
  // Saved: the bar goes; the window stays open until closed.
  await expect(dialog.getByRole('button', { name: 'Save', exact: true })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  expect(state.config().features.journal.folder).toBe('Diary');
  expect(state.config().features.modules.later).toBe(true);
});

for (const entry of ['/', '/personal/Welcome']) test(`unreadable settings recover in place (${entry})`, async ({ page }) => {
  let damaged = true;
  const state = await desktop(page, { beforeConfig: async () => {
    if (damaged) throw new Error('Unreadable settings document');
  } });
  await page.goto(origin + entry);
  if (entry === '/') await expect(page.getByRole('button', { name: 'Home', exact: true })).toHaveAttribute('aria-current', 'page');
  else await expect(page.locator('article')).toContainText('Welcome');
  const originalSelection = page.url();
  await openModulesSettings(page);
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText('Unreadable settings document');
  await expect(dialog.getByRole('checkbox', { name: /Daily journal/ })).toBeDisabled();
  await expect(dialog.getByRole('button', { name: 'Save', exact: true })).toHaveCount(0);
  expect(state.creates).toEqual([]);
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(journalsButton(page)).toHaveCount(0);
  await openModulesSettings(page);
  damaged = false;
  await dialog.getByRole('button', { name: 'Reload settings', exact: true }).click();
  await expect(dialog.getByRole('checkbox', { name: /Daily journal/ })).toBeEnabled();
  await page.keyboard.press('Escape');
  await expect(journalsButton(page)).toBeVisible();
  await page.waitForFunction(() => Reflect.get(window, '__TAURI_INTERNALS__').pending === 0);
  await expect(page).toHaveURL(originalSelection);
  expect(state.creates).toEqual([]);
  if (entry === '/') {
    await emptyDay(page).click();
    await expect(todayEntry(page).locator('.cm-content')).toHaveText('From my template 2026-11-01');
  } else {
    await expect(page.locator('article')).toContainText('Welcome');
  }
});

test('selecting another Space while the first is loading shows the new Space', async ({ page }) => {
  const gate = Promise.withResolvers<void>();
  const reading = Promise.withResolvers<void>();
  const state = await desktop(page, { secondSpace: true, beforeConfig: async slug => {
    if (slug === 'personal') { reading.resolve(); await gate.promise; }
  } });
  try {
    await page.goto(origin);
    await reading.promise;
    await page.getByRole('button', { name: 'W', exact: true }).click();
    await expect(journalsButton(page)).toBeVisible();
  } finally { gate.resolve(); }
  await page.waitForFunction(() => Reflect.get(window, '__TAURI_INTERNALS__').pending === 0);
  await expect(page.locator('[data-space-title]')).toHaveAttribute('title', 'Work');
  await expect(todayEntry(page)).toBeVisible();
  expect(state.creates).toEqual([]);
});

test('the settings dialog stays inside a short window with its actions visible', async ({ page }) => {
  await page.setViewportSize({ width: 1100, height: 600 });
  await desktop(page);
  await page.goto(origin);
  await openModulesSettings(page);
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('heading', { name: 'General', exact: true })).toBeInViewport({ ratio: 1 });
  // Space changes are saved together, from a bar that appears once something changed,
  // and stays reachable even after switching to an App settings tab.
  await dialog.getByRole('checkbox', { name: /Daily journal/ }).uncheck();
  await expect(dialog.getByRole('button', { name: 'Save', exact: true })).toBeInViewport({ ratio: 1 });
  await dialog.getByRole('button', { name: 'General', exact: true }).last().click();
  await expect(dialog.getByText('Unsaved changes in Personal')).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Save', exact: true })).toBeVisible();
  await dialog.getByRole('button', { name: 'General', exact: true }).first().click();
  const box = (await dialog.boundingBox())!;
  expect(box.y).toBeGreaterThanOrEqual(0);
  expect(box.y + box.height).toBeLessThanOrEqual(600);
  expect(Math.abs(box.x + box.width / 2 - 550)).toBeLessThanOrEqual(1);
  // Module switches are real checkboxes in the CoWiki style, not the platform's.
  const toggle = dialog.getByRole('checkbox', { name: /Daily journal/ });
  expect(await toggle.evaluate((element) => getComputedStyle(element).appearance)).toBe('none');
});

test('Home inline journal autosave does not rescan the Space until editing ends', async ({ page }) => {
  const state = await desktop(page, { allModules: true });
  state.files.set(today, '# 2026-11-01\n\nMorning notes\n');
  await page.goto(origin);
  await expect(todayEntry(page)).toContainText('Morning notes');
  await page.waitForFunction(() => Reflect.get(window, '__TAURI_INTERNALS__').pending === 0);

  const baseline = {
    recent: state.calls.local_recent_pages ?? 0,
    tasks: state.calls.local_list_task_sources ?? 0,
    cards: state.calls.local_list_card_sources ?? 0,
    links: state.calls.local_list_broken_links ?? 0,
  };
  expect(baseline.tasks).toBeGreaterThan(0);

  // Edit inline and let the 700ms autosave write to disk while still editing.
  await todayEntry(page).getByText('Morning notes').click();
  await expect(todayEntry(page).locator('.cm-content')).toBeVisible();
  await page.keyboard.press('End');
  await page.keyboard.type(' and autosaved text');
  await expect.poll(() => state.calls.local_write_page ?? 0, { timeout: 3000 }).toBe(1);
  await page.waitForFunction(() => Reflect.get(window, '__TAURI_INTERNALS__').pending === 0);

  // Autosaving must NOT trigger a full-Space rescan.
  expect(state.calls.local_recent_pages ?? 0).toBe(baseline.recent);
  expect(state.calls.local_list_task_sources ?? 0).toBe(baseline.tasks);
  expect(state.calls.local_list_card_sources ?? 0).toBe(baseline.cards);
  expect(state.calls.local_list_broken_links ?? 0).toBe(baseline.links);

  // Leaving the editor refreshes Home once.
  await page.keyboard.press('Escape');
  await expect(todayEntry(page).locator('.cm-content')).toHaveCount(0);
  await expect.poll(() => state.calls.local_list_task_sources ?? 0).toBe(baseline.tasks + 1);
  expect(state.calls.local_recent_pages ?? 0).toBe(baseline.recent + 1);
  expect(state.calls.local_list_card_sources ?? 0).toBe(baseline.cards + 1);
  expect(state.calls.local_list_broken_links ?? 0).toBe(baseline.links + 1);

  // Entering and exiting without typing does not trigger another rescan.
  await todayEntry(page).getByText('Morning notes and autosaved text').click();
  await expect(todayEntry(page).locator('.cm-content')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(todayEntry(page).locator('.cm-content')).toHaveCount(0);
  await page.waitForFunction(() => Reflect.get(window, '__TAURI_INTERNALS__').pending === 0);
  expect(state.calls.local_list_task_sources ?? 0).toBe(baseline.tasks + 1);
});
