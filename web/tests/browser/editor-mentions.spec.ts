import { expect, test, type Page } from '@playwright/test';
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

test.afterAll(async () => {
  await server.close();
});

const ALICE_ID = '11111111-1111-4111-8111-111111111111';
const BOB_ID = '22222222-2222-4222-8222-222222222222';
const TEAM_MEMBERS = [
  { userId: ALICE_ID, handle: 'alice', displayName: 'Alice Chen', role: 'owner' },
  { userId: BOB_ID, handle: 'bob', displayName: 'Bob Lin', role: 'editor' },
];

async function desktop(page: Page, files: Map<string, string>, cloud: boolean) {
  const space = { name: 'Team Space', slug: 'team', id: 'team', visibility: 'private', role: 'owner', localPath: '/Users/me/cowiki/team' };
  // WebView fetch cannot access hosted Cloud from the desktop origin.
  await page.route('**/*', (route) => route.request().url().startsWith(origin) ? route.continue() : route.abort());
  let directoryReads = 0;
  await page.exposeFunction('fixtureInvoke', async (cmd: string, args?: { pageSlug?: string; content?: string; url?: string; authorization?: string }) => {
    switch (cmd) {
      case 'cloud_api_request': {
        if (!cloud || args?.authorization !== 'Bearer cw_test_token') return { status: 401, body: '{}' };
        if (args.url === 'https://api.cowiki.app/api/spaces/cloud-space-1/members') {
          directoryReads++;
          return { status: 200, body: JSON.stringify(TEAM_MEMBERS) };
        }
        if (args.url === 'https://api.cowiki.app/api/notifications/unread-count') {
          return { status: 200, body: '{"count":0}' };
        }
        return { status: 404, body: '{}' };
      }
      case 'local_list_spaces': return [space];
      case 'local_list_pages': return [...files.keys()].map((path) => {
        const slug = path.replace(/\.md$/i, '');
        return { slug, path, title: slug.split('/').at(-1) ?? slug, summary: '', branch: 'main', kind: 'page', children: [] };
      });
      case 'local_get_page': {
        const path = `${args?.pageSlug ?? ''}.md`;
        const body = files.get(path);
        if (body === undefined) throw new Error('No such file or directory (os error 2)');
        return { slug: args?.pageSlug ?? '', path, title: path, summary: '', branch: 'main', kind: 'page', children: [], body };
      }
      case 'local_write_page': {
        const path = `${args?.pageSlug ?? ''}.md`;
        files.set(path, args?.content ?? '');
        return null;
      }
      case 'local_read_space_config': return { features: { modules: { journal: false, tasks: true, flashcards: false }, journal: { format: 'YYYY-MM-DD', folder: 'journal', template: null } } };
      case 'local_list_task_sources': return [...files.entries()].map(([path, content]) => ({ path, content }));
      case 'local_list_card_sources': case 'local_recent_pages': case 'local_list_sources': case 'local_list_backlinks': return [];
      case 'local_list_page_comments': return { comments: [], snapshots: [] };
      case 'local_working_diff': case 'local_list_agent_changes': return [];
      case 'cloud_get_status': return cloud
        ? { state: 'synced', conflicts: [], message: '', pullRequest: null, committed: true, cloudSpaceId: 'cloud-space-1', cloudBaseUrl: origin }
        : { state: 'unlinked', conflicts: [], message: '', pullRequest: null, committed: false, cloudSpaceId: null, cloudBaseUrl: null };
      default: return null;
    }
  });
  await page.addInitScript((linked: boolean) => {
    Object.assign(window, { __TAURI_INTERNALS__: { invoke: (cmd: string, args: unknown) => Reflect.get(window, 'fixtureInvoke')(cmd, args) } });
    localStorage.setItem('cowiki.team.preferences', JSON.stringify({ autoCheckpoint: false }));
    if (linked) {
      localStorage.setItem('cowiki_api_key', 'cw_test_token');
      localStorage.setItem('cowiki_user', JSON.stringify({ id: '11111111-1111-4111-8111-111111111111', name: 'Alice Chen', mode: 'remote' }));
    }
  }, cloud);
  return () => directoryReads;
}

test('Cloud-linked editor injects task assignment and prose @mentions cleanly in Live Preview and Reader', async ({ page }) => {
  const files = new Map([['Plan.md', '# Plan\n\n- [ ] Ship release\n\nPlease review']]);
  const directoryReads = await desktop(page, files, true);
  await page.goto(origin + '/team/Plan');
  await expect.poll(directoryReads).toBeGreaterThan(0);
  await expect(page.locator('article').getByText('Ship release')).toBeVisible();

  // Click into the task line to start editing.
  await page.locator('article').getByText('Ship release').click();
  const editor = page.locator('.cm-content');
  await expect(editor).toBeVisible();

  // Move to end of the task line, open @ popup first, then narrow to @bob.
  const taskLine = page.locator('.cm-line', { hasText: 'Ship release' });
  await taskLine.click();
  await page.keyboard.press('End');
  await page.keyboard.type(' @');

  const menu = page.locator('.cm-tooltip-autocomplete');
  await expect(menu).toBeVisible();
  await expect(menu).toContainText('@alice');
  await expect(menu).toContainText('@bob');

  await page.keyboard.type('bo');
  await expect(menu).toContainText('@bob');
  await expect(menu).toContainText('assign');
  await expect(menu).not.toContainText('@alice');
  await page.keyboard.press('Enter');

  // Live Preview shows clean @bob badge and hides raw metadata.
  await expect(page.locator('.cm-lp-assignee')).toHaveText('@bob');
  await expect(editor).not.toContainText('assigned-by::');
  await expect(editor).not.toContainText('cowiki-task:');

  // Now mention @bob in the prose paragraph below.
  const proseLine = page.locator('.cm-line', { hasText: 'Please review' });
  await proseLine.click();
  await page.keyboard.press('End');
  await page.keyboard.type(' @bo');
  await expect(menu).toBeVisible();
  await page.keyboard.press('Enter');
  await expect(page.locator('.cm-lp-mention')).toHaveText('@bob');

  // Escape saves and returns to Reader view; saved Markdown carries exact syntax and Reader renders a clean pill.
  await page.keyboard.press('Escape');
  await expect(page.locator('.reader-assignee')).toHaveText('@bob');
  await expect(page.locator('article')).not.toContainText('assigned-by::');
  await expect(page.locator('article')).not.toContainText('cowiki-task:');

  const saved = files.get('Plan.md') ?? '';
  expect(saved).toMatch(/- \[ \] Ship release \[assignee:: @bob\] \[assigned-by:: @alice\] <!-- cowiki-task:[a-f0-9-]+ -->/);
  expect(saved).toContain('Please review @bob');
});

test('pure local Space editor never shows a teammate @ popup', async ({ page }) => {
  const files = new Map([['Plan.md', '# Plan\n\nNotes here']]);
  await desktop(page, files, false);
  await page.goto(origin + '/team/Plan');
  await page.locator('article').getByText('Notes here').click();
  await page.locator('.cm-line', { hasText: 'Notes here' }).click();
  await page.keyboard.press('End');
  await page.keyboard.type(' @bo');
  await expect(page.locator('.cm-tooltip-autocomplete')).toHaveCount(0);
});
