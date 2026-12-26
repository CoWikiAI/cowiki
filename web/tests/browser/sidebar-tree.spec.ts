import { test, expect, type Page } from '@playwright/test';
import { createServer, type ViteDevServer } from 'vite';
import { fileURLToPath } from 'node:url';

let server: ViteDevServer;
let origin: string;
test.beforeAll(async () => {
  server = await createServer({ root: fileURLToPath(new URL('../../', import.meta.url)), logLevel: 'silent', server: { host: '127.0.0.1', port: 0 } });
  await server.listen();
  const address = server.httpServer!.address();
  if (!address || typeof address === 'string') throw new Error('Missing test port');
  origin = 'http://127.0.0.1:' + address.port;
});
test.afterAll(async () => { await server.close(); });

type PageMeta = {
  slug: string;
  path: string;
  title: string;
  summary: string;
  branch: string;
  kind: 'page' | 'folder';
  children: PageMeta[];
};

function pageMeta(path: string, title = path.replace(/\.md$/, '').split('/').pop() || path): PageMeta {
  return { slug: path.replace(/\.md$/, ''), path, title, summary: '', branch: 'main', kind: 'page', children: [] };
}

function folderMeta(path: string, children: PageMeta[]): PageMeta {
  return { slug: path, path, title: path.split('/').pop() || path, summary: '', branch: 'main', kind: 'folder', children };
}

async function desktop(page: Page, { extraRootPages = 0 } = {}) {
  const space = { name: 'Personal', slug: 'personal', id: 'personal', visibility: 'private', role: 'owner', localPath: '/fixture/personal' };
  const files = new Map([
    ['Welcome.md', '# Welcome\n'],
    ['Inbox/note.md', '# Note\n'],
    ...Array.from({ length: extraRootPages }, (_, i) => [`Page ${String(i + 1).padStart(3, '0')}.md`, '# Page\n'] as [string, string]),
  ]);
  const copies: string[] = [];
  const moves: Array<[string, string]> = [];

  const tree = (): PageMeta[] => {
    const inbox = [...files.keys()].filter((path) => path.startsWith('Inbox/')).map((path) => pageMeta(path));
    const archive = [...files.keys()].filter((path) => path.startsWith('Archive/')).map((path) => pageMeta(path));
    const rootPages = [...files.keys()].filter((path) => !path.includes('/')).map((path) => pageMeta(path));
    return [
      folderMeta('Archive', archive),
      folderMeta('Inbox', inbox),
      ...rootPages,
    ];
  };

  await page.route('**/*', (route) => route.request().url().startsWith(origin) ? route.continue() : route.abort());
  await page.exposeFunction('fixtureInvoke', async (cmd: string, args: { path?: string; from?: string; to?: string; pageSlug?: string }) => {
    switch (cmd) {
      case 'local_list_spaces': return [space];
      case 'local_list_pages': return tree();
      case 'local_get_page': {
        const path = (args.pageSlug || '').endsWith('.md') ? args.pageSlug! : `${args.pageSlug}.md`;
        if (!files.has(path)) throw new Error('No such file or directory (os error 2)');
        return { ...pageMeta(path), body: files.get(path) };
      }
      case 'local_duplicate_path': {
        const from = args.path!;
        const copy = from.replace(/\.md$/, ' copy.md');
        files.set(copy, files.get(from) || '');
        copies.push(copy);
        return copy;
      }
      case 'local_rename_path': {
        const from = args.from!;
        const to = args.to!;
        files.set(to, files.get(from) || '');
        files.delete(from);
        moves.push([from, to]);
        return 0;
      }
      case 'local_read_space_config': return { features: { modules: { journal: false } } };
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
  return { copies, moves, files };
}

test('right-clicking a Knowledge row opens the file actions', async ({ page }) => {
  const state = await desktop(page);
  await page.goto(origin);
  await expect(page.getByRole('button', { name: 'Page options for Welcome' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Space actions' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Add page or folder' })).toBeVisible();
  await page.getByText('Welcome', { exact: true }).click({ button: 'right' });
  await expect(page.getByRole('menuitem', { name: 'Create copy' })).toBeVisible();
  await expect(page.getByRole('menuitem', { name: 'Copy path' })).toBeVisible();
  await expect(page.getByRole('menuitem', { name: 'Rename' })).toBeVisible();
  await page.keyboard.press('Escape');

  await page.getByText('Welcome', { exact: true }).click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Create copy' }).click();
  await expect(page.getByText('Welcome copy', { exact: true })).toBeVisible();
  expect(state.copies).toEqual(['Welcome copy.md']);
});

test('Chromium copies the Knowledge path to the clipboard', async ({ page, context, browserName }) => {
  test.skip(browserName !== 'chromium', 'real clipboard permissions are Chromium-only');
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await desktop(page);
  await page.goto(origin);
  await page.getByText('Welcome', { exact: true }).click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Copy path' }).click();
  await expect(page.getByText('Copied path.')).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('Welcome.md');
});

test('WebKit records the copied Knowledge path without clipboard-write', async ({ page, browserName }) => {
  test.skip(browserName !== 'webkit', 'WebKit cannot grant clipboard-write');
  await page.addInitScript(() => {
    const writes: string[] = [];
    Object.assign(window, { __clipboardWrites: writes });
    navigator.clipboard.writeText = async (value: string) => {
      writes.push(String(value));
    };
  });
  await desktop(page);
  await page.goto(origin);
  await page.getByText('Welcome', { exact: true }).click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Copy path' }).click();
  await expect(page.getByText('Copied path.')).toBeVisible();
  expect(await page.evaluate(() => (window as Window & { __clipboardWrites: string[] }).__clipboardWrites)).toEqual(['Welcome.md']);
});

test('the focused Knowledge row opens the same actions with Shift+F10', async ({ page }) => {
  await desktop(page);
  await page.goto(origin);
  await page.getByRole('treeitem', { name: 'Welcome' }).focus();
  await page.keyboard.press('Shift+F10');
  await expect(page.getByRole('menuitem', { name: 'Rename' })).toBeVisible();
  await expect(page.getByRole('menuitem', { name: 'Copy path' })).toBeVisible();
});

test('a page can be dragged into another folder', async ({ page }) => {
  const state = await desktop(page);
  await page.goto(origin);
  await page.getByText('Inbox', { exact: true }).click();
  await expect(page.getByText('note', { exact: true })).toBeVisible();
  await page.getByText('note', { exact: true }).dragTo(page.getByText('Archive', { exact: true }));
  await expect.poll(() => state.moves).toEqual([['Inbox/note.md', 'Archive/note.md']]);
});

test('holding a drag at the bottom edge scrolls a long Knowledge tree', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 600 });
  await desktop(page, { extraRootPages: 80 });
  await page.goto(origin);
  // Pages sort by name, so `Page 001` is near the top and `Welcome` is off-screen.
  const row = page.getByRole('treeitem', { name: 'Page 001' });
  await expect(row).toBeInViewport();
  // The tree's scroll container is the nearest scrollable ancestor of a row.
  const scroller = await row.evaluateHandle((el) => {
    let node = el.parentElement;
    while (node && getComputedStyle(node).overflowY !== 'auto') node = node.parentElement;
    return node!;
  });
  const scrollTop = () => scroller.evaluate((el) => el.scrollTop);
  const box = (await scroller.asElement()!.boundingBox())!;
  expect(await scrollTop()).toBe(0);

  const start = (await row.boundingBox())!;
  await page.mouse.move(start.x + 20, start.y + start.height / 2);
  await page.mouse.down();
  await page.mouse.move(start.x + 30, start.y + start.height / 2 + 10, { steps: 4 });
  // Overshoot the list into the sidebar footer: native drag auto-scroll stops
  // there, but the tree should keep scrolling while the pointer stays in its column.
  await page.mouse.move(start.x + 30, box.y + box.height + 12, { steps: 10 });
  await expect.poll(scrollTop).toBeGreaterThan(200);
  await page.mouse.up();
});

test('dragging the sidebar edge resizes it without selecting text', async ({ page }) => {
  await desktop(page, { extraRootPages: 10 });
  await page.goto(origin);
  await expect(page.getByRole('treeitem', { name: 'Welcome' })).toBeVisible();
  const handle = page.getByRole('separator', { name: 'Resize sidebar' });
  const before = Number(await handle.getAttribute('aria-valuenow'));
  const box = (await handle.boundingBox())!;
  const x = box.x + box.width / 2;
  const y = box.y + 300;
  await page.mouse.move(x, y);
  await page.mouse.down();
  // Sweep across the tree and back over the page so any selection would grow.
  await page.mouse.move(x - 120, y + 150, { steps: 12 });
  await page.mouse.move(x + 200, y - 100, { steps: 12 });
  expect(await page.evaluate(() => window.getSelection()?.toString() ?? '')).toBe('');
  await page.mouse.up();
  expect(await page.evaluate(() => window.getSelection()?.toString() ?? '')).toBe('');
  expect(Number(await handle.getAttribute('aria-valuenow'))).not.toBe(before);
  // Selection works again once the resize ends.
  expect(await page.evaluate(() => getComputedStyle(document.body).userSelect)).not.toBe('none');
  // A mouse resize must not leave the keyboard focus ring on the handle.
  expect(await handle.evaluate((el) => el.matches(':focus-visible'))).toBe(false);
});

test('dropping on a root page moves the item back to the Space root', async ({ page }) => {
  const state = await desktop(page);
  await page.goto(origin);
  await page.getByText('Inbox', { exact: true }).click();
  await expect(page.getByText('note', { exact: true })).toBeVisible();
  await page.getByText('note', { exact: true }).dragTo(page.getByText('Welcome', { exact: true }));
  await expect.poll(() => state.moves).toEqual([['Inbox/note.md', 'note.md']]);
});
