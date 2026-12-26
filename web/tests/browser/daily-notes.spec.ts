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
  activity?: { flags: boolean[]; windows?: boolean; rows: { start: number; end: number; app: string; site?: string }[] };
  beforeWrite?: () => Promise<void>;
  onRemove?: (space: string) => void;
  beforeConfig?: (space: string) => Promise<void>;
  beforePage?: (space: string, slug: string) => Promise<void>;
  disabled?: boolean;
  secondSpace?: boolean;
  allModules?: boolean;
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
  if (options.activity) await page.addInitScript((windows) => {
    const platform = windows ? 'Win32' : 'MacIntel';
    Object.defineProperty(navigator, 'platform', { value: platform });
  }, !!options.activity.windows);
  await page.route('**/*', route => route.request().url().startsWith(origin) ? route.continue() : route.abort());
  await page.exposeFunction('fixtureInvoke', async (cmd: string, args: { spaceSlug: string; pageSlug: string; content: string; createOnly: boolean; expectedContent?: string; config: typeof config }) => {
    calls[cmd] = (calls[cmd] ?? 0) + 1;
    const notes = args?.spaceSlug === 'work' ? otherFiles : files;
    switch (cmd) {
      case 'activity_tracking': options.activity!.flags.push(Reflect.get(args, 'enabled')); return;
      case 'activity_read': return { rows: options.activity!.rows, recording: options.activity!.flags.at(-1) ?? false, active: false, failed: false };
      case 'activity_clear': options.activity!.rows = []; return;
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
      case 'local_list_task_sources': case 'local_list_card_sources': case 'local_list_broken_links':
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

function weekFixture() {
  const day = Date.parse('2026-12-24T00:00:00-05:00') / 1000;
  const spans: [number, number, string, string?][] = [
    [502, 536, 'Mail'], [540, 582, 'CoWiki'], [584, 618, 'Google Chrome', 'arxiv.org'],
    [619, 673, 'Visual Studio Code'], [680, 705, 'Terminal'], [709, 726, 'CoWiki'],
    [804, 850, 'Google Chrome', 'github.com'], [855, 888, 'CoWiki'], [890, 946, 'Visual Studio Code'],
    [953, 993, 'Zoom'], [1002, 1030, 'CoWiki'], [1030, 1052, 'Terminal'], [1060, 1073, 'Mail'],
    [1140, 1190, 'CoWiki'], [1190, 1220, 'Google Chrome', 'docs.rs'],
  ];
  const rows = spans.map(([a, b, app, site]) => ({ start: day + a * 60, end: day + b * 60, app, site }));
  for (const [i, minutes] of [255, 334, 112, 426, 325, 384].entries()) {
    const start = day - (6 - i) * 86400 + 9 * 3600;
    rows.push({ start, end: start + minutes * 60, app: 'CoWiki', site: undefined });
  }
  return rows;
}

test('screen time: Chinese week, timeline, narrow desktop and private copy', async ({ page, browserName }) => {
  const rows = weekFixture();
  const state = await desktop(page, { activity: { flags: [], rows } });
  await page.clock.setFixedTime(new Date('2026-12-25T03:00:00Z'));
  await page.addInitScript(() => {
    localStorage.setItem('cowiki.locale', 'zh-CN');
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: (value: string) => Reflect.set(window, 'summaryText', value) } });
  });
  await page.setViewportSize({ width: 1380, height: 916 });
  await page.goto(origin);
  await page.getByRole('button', { name: '屏幕时间', exact: true }).click({ timeout: 4500 });
  const total = page.getByTestId('usage-total');
  await expect(total).toHaveText('8小时 44分');
  await page.mouse.move(2, 2);
  const plot = page.getByRole('group', { name: '分时用量' });
  const initialPosition = await plot.boundingBox();
  const preview = process.env.COWIKI_PREVIEW;
  if (preview) await page.screenshot({ path: preview + '/screen-time-' + browserName + '.png', animations: 'disabled' });
  await page.getByRole('button', { name: /Google Chrome/ }).hover();
  await expect(total).toHaveText('1小时 50分 / 8小时 44分', { timeout: 1600 });
  expect(await plot.boundingBox()).toEqual(initialPosition);
  await expect(page.locator('.usage-hour .usage-highlight')).toHaveCount(6, { timeout: 2000 });
  if (preview) await page.screenshot({ path: preview + '/focus-' + browserName + '.png', animations: 'disabled' });
  await page.mouse.move(2, 2);
  await expect(page.locator('.usage-hour .usage-highlight')).toHaveCount(0);
  await expect(total).toHaveText('8小时 44分');
  await page.getByRole('button', { name: '屏幕时间操作' }).click();
  await page.getByRole('menuitem', { name: '复制 Markdown' }).click();
  await expect(page.getByRole('status').filter({ hasText: '已复制摘要' })).toBeVisible();
  const copied = await page.evaluate(() => Reflect.get(window, 'summaryText'));
  expect(copied).toContain('Google Chrome');
  expect(copied).not.toContain('github.com');
  await page.getByRole('button', { name: '前一天' }).click();
  await page.getByRole('button', { name: '后一天' }).click();
  await page.getByRole('button', { name: /Google Chrome/ }).click();
  await expect(page.getByText('github.com')).toBeVisible();
  const clear = page.getByRole('button', { name: '清除筛选：Google Chrome' });
  await expect(clear).toBeVisible({ timeout: 2000 });
  await expect(total).toHaveText('1小时 50分 / 8小时 44分');
  await expect(page.getByText('Google Chrome', { exact: true })).toHaveCount(1);
  await expect(page.getByText('arxiv.org')).toBeVisible();
  await expect(page.getByText('docs.rs')).toBeVisible();
  await page.setViewportSize({ width: 980, height: 680 });
  const report = page.locator('.usage-page');
  await expect.poll(() => report.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  if (preview) await page.screenshot({ path: preview + '/timeline-' + browserName + '.png', animations: 'disabled' });
  await clear.press('Enter');
  await expect(total).toHaveText('8小时 44分');
  await expect(page.getByRole('tab', { name: '时间线' })).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByText('Google Chrome', { exact: true })).toHaveCount(3);
  await expect(page.getByText('Zoom', { exact: true })).toBeVisible();
  await plot.getByRole('button', { name: /09:00/ }).click();
  await expect(total).toHaveText('58分 / 8小时 44分');
  await expect(page.getByRole('list', { name: '09:00 – 10:00' })).toContainText('09:44 – 10:00');
  await expect(page.getByRole('list', { name: '09:00 – 10:00' })).not.toContainText('Zoom');
  expect(state.creates).toEqual([]);
});


test('screen time: keyboard drilldown keeps long app names and the reset control inside a narrow pane', async ({ page, browserName }) => {
  const start = Date.parse('2026-11-01T14:00:00Z') / 1000;
  const app = 'SampleScreenReaderWithAnUnusuallyLongUnbrokenNameForAccessibilityTesting';
  await desktop(page, { activity: { flags: [], rows: [
    { start, end: start + 900, app },
    { start: start + 900, end: start + 2400, app: 'Notes' },
  ] } });
  await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
  await page.setViewportSize({ width: 810, height: 670 });
  await page.goto(origin);
  await page.getByRole('button', { name: 'Screen time', exact: true }).click({ timeout: 3500 });
  const entry = page.getByRole('button', { name: new RegExp(app) });
  const total = page.getByTestId('usage-total');
  const notes = page.getByRole('button', { name: /Notes/ });
  await notes.focus();
  await notes.press('ArrowDown');
  await expect(entry).toBeFocused({ timeout: 1600 });
  await expect(total).toHaveText('15m / 40m');
  await page.keyboard.press('ArrowUp');
  await expect(notes).toBeFocused();
  await expect(total).toHaveText('25m / 40m');
  await entry.press('Enter');
  const clear = page.getByRole('button', { name: 'Clear filter: ' + app });
  await expect(clear).toBeFocused({ timeout: 2000 });
  await expect(page.getByRole('listitem').filter({ hasText: '15m' })).toContainText('09:00 – 09:15');
  const pane = page.locator('.usage-page');
  expect(await pane.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  if (process.env.COWIKI_PREVIEW) await page.screenshot({ path: process.env.COWIKI_PREVIEW + '/narrow-' + browserName + '.png', animations: 'disabled' });
  await page.keyboard.press('Escape');
  await expect(entry).toBeFocused();
  await expect(page.getByRole('tab', { name: /Applications/ })).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('Enter');
  await expect(clear).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByText('Notes', { exact: true })).toBeVisible();
  await expect(total).toHaveText('40m');
});

test.describe('screen time: Windows renderer', () => {
  test.use({ userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/135.0' });
  test('offers history import, but no native tracking', async ({ page }) => {
    const flags: boolean[] = [];
    await desktop(page, { activity: { flags, rows: [], windows: true } });
    await page.goto(origin);
    await page.getByRole('button', { name: 'Screen time', exact: true }).click({ timeout: 3500 });
    await expect(page.getByText('Viewing history only. Automatic tracking needs macOS.')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Start tracking' })).toHaveCount(0);
    await page.getByRole('button', { name: 'Import ActivityWatch' }).click();
    await expect(page.getByRole('button', { name: 'Choose JSON file' })).toBeVisible();
    expect(flags).toEqual([]);
  });
});

test('screen time: a 24 hour session stops automatically and is not saved as continuous tracking', async ({ page }) => {
  const flags: boolean[] = [];
  await desktop(page, { activity: { flags, rows: [] } });
  await page.clock.install();
  await page.goto(origin);
  const tab = page.getByRole('button', { name: 'Screen time', exact: true });
  const start = async () => {
    await tab.click({ timeout: 3500 });
    await page.getByRole('button', { name: 'Screen time actions' }).click({ timeout: 2000 });
    await page.getByRole('menuitem', { name: 'Track for 24 hours' }).click();
    await expect.poll(() => flags.at(-1)).toBe(true);
  };
  await start();
  await expect(page.getByText('Waiting for activity')).toBeVisible({ timeout: 2000 });
  await page.clock.fastForward(86401000);
  await expect.poll(() => flags.at(-1)).toBe(false);
  await start();
  const count = flags.filter(Boolean).length;
  await page.reload();
  await tab.click();
  await expect(page.getByRole('button', { name: 'Start tracking' })).toBeVisible();
  expect(flags.filter(Boolean)).toHaveLength(count);
});

test('screen time: recording is opt-in, can be paused or hidden, and never edits the Space', async ({ page, browserName }) => {
  const flags: boolean[] = [];
  const state = await desktop(page, { activity: { flags, rows: [] } });
  await page.goto(origin);
  const tab = page.getByRole('button', { name: 'Screen time', exact: true });
  await tab.click({ timeout: 3500 });
  await expect(page.getByRole('heading', { name: 'Screen time' })).toBeVisible();
  await expect(page.getByRole('group', { name: 'Usage over seven days' })).toHaveCount(0);
  await expect(page.getByText(/app names and times/i)).toBeVisible();
  if (process.env.COWIKI_PREVIEW) await page.screenshot({ path: process.env.COWIKI_PREVIEW + '/empty-' + browserName + '.png' });
  expect(flags).not.toContain(true);
  const start = page.getByRole('button', { name: 'Start tracking' });
  await start.click();
  await expect.poll(() => flags.at(-1)).toBe(true);
  await homeButton(page).click();
  expect(flags.at(-1)).toBe(true);
  await expect(tab.getByTitle('Tracking')).toBeVisible();
  await tab.click();
  await page.getByRole('button', { name: 'Pause tracking' }).click();
  await expect.poll(() => flags.at(-1)).toBe(false);
  await expect(tab.getByTitle('Tracking')).toHaveCount(0);
  await start.click();
  await expect.poll(() => flags.at(-1)).toBe(true);
  await openModulesSettings(page);
  await page.getByRole('checkbox', { name: /^Screen time/ }).uncheck();
  await expect.poll(() => flags.at(-1)).toBe(false);
  await page.keyboard.press('Escape');
  await expect(tab).toHaveCount(0);
  await expect(homeButton(page)).toHaveAttribute('aria-current', 'page');
  await page.reload();
  await expect(journalsButton(page)).toBeVisible();
  await expect(tab).toHaveCount(0);
  expect(flags.at(-1)).toBe(false);
  expect(state.calls.local_write_space_config ?? 0).toBe(0);
  expect(state.creates).toEqual([]);
});

test('screen time: day report, drilldown, journal navigation and erasure', async ({ page }) => {
  const start = Date.parse('2026-11-01T14:00:00Z') / 1000;
  const rows = [
    { start, end: start + 3600, app: 'CoWiki' },
    { start: start + 3600, end: start + 5400, app: 'Firefox', site: 'example.org' },
    { start: start - 86400, end: start - 85800, app: 'Mail' },
  ];
  const state = await desktop(page, { activity: { flags: [], rows } });
  await page.goto(origin);
  await page.getByRole('button', { name: 'Screen time', exact: true }).click({ timeout: 3500 });
  await expect(page.getByTestId('usage-total')).toHaveText('1h 30m');
  await page.getByRole('button', { name: /Firefox/ }).last().click();
  await expect(page.getByText('example.org')).toBeVisible();
  await page.getByRole('button', { name: 'Previous day' }).click();
  await expect(page.getByTestId('usage-total')).toHaveText('10m');
  await page.getByRole('button', { name: 'Next day' }).click();
  await expect(page.getByTestId('usage-total')).toHaveText('1h 30m');
  await page.getByRole('button', { name: 'Screen time actions' }).click();
  await page.getByRole('menuitem', { name: 'Open journal' }).click();
  await expect(page.locator('.cm-content')).toContainText('From my template 2026-11-01');
  expect(state.files.get(today)).toContain('From my template 2026-11-01');
  expect(state.files.get(today)).not.toContain('Firefox');
  await page.getByRole('button', { name: 'Back', exact: true }).click();
  await page.getByRole('button', { name: 'Screen time actions' }).click();
  await page.getByRole('menuitem', { name: 'Screen time settings' }).click();
  await page.getByRole('button', { name: 'Clear history' }).click();
  expect(state.calls.activity_clear).toBeFalsy();
  await page.getByRole('button', { name: 'Delete all records' }).click();
  await expect.poll(() => state.calls.activity_clear).toBe(1);
  await expect(page.getByTestId('usage-total')).toHaveCount(0);
});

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
