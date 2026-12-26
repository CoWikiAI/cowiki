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

async function desktop(page: Page, files: Map<string, string>) {
  const space = { name: 'note', slug: 'note', id: 'note', visibility: 'private', role: 'owner', localPath: '/fixture/note' };
  await page.route('**/*', (route) => route.request().url().startsWith(origin) ? route.continue() : route.abort());
  await page.exposeFunction('fixtureInvoke', async (cmd: string, args: { pageSlug?: string; content?: string; url?: string } = {}) => {
    switch (cmd) {
      case 'local_list_spaces': return [space];
      case 'local_list_pages': {
        return [...files.keys()].map((path) => ({
          slug: path.replace(/\.md$/i, ''), path, title: path.split('/').at(-1)!.replace(/\.md$/i, ''), summary: '', branch: 'main', kind: 'page', children: [],
        }));
      }
      case 'local_get_page': {
        const slug = String(args.pageSlug ?? '').replace(/\.md$/i, '');
        const path = `${slug}.md`;
        const body = files.get(path);
        if (body === undefined) throw new Error('No such file or directory (os error 2)');
        return { slug, path, title: slug.split('/').at(-1), summary: '', branch: 'main', kind: 'page', children: [], body };
      }
      case 'local_write_page': return null;
      case 'local_read_space_config': return { features: { modules: { journal: false } } };
      case 'local_list_page_comments': return { comments: [], snapshots: [] };
      case 'local_working_diff': case 'local_list_agent_changes': case 'local_list_sources': case 'local_list_backlinks': case 'local_recent_pages': return [];
      case 'cloud_get_status': return { state: 'unlinked', conflicts: [], message: '', pullRequest: null, committed: false, cloudSpaceId: null, cloudBaseUrl: null };
      case 'open_external_url': {
        await page.evaluate((url) => { Reflect.set(window, 'openedExternalUrl', url); }, args.url ?? '');
        return null;
      }
      default: return null;
    }
  });
  await page.addInitScript(() => {
    Object.assign(window, { __TAURI_INTERNALS__: { invoke: (cmd: string, args: unknown) => Reflect.get(window, 'fixtureInvoke')(cmd, args) } });
    localStorage.setItem('cowiki.note.preferences', JSON.stringify({ autoCheckpoint: false }));
  });
}

const FILES = new Map([
  ['go仓库.md', '# go仓库\n\nintro\n\n## 多包结构\n紧跟正文\n\n- 第一项 ^a\n- 第二项 ^b\n- 第三项\n\n' + '段落\n\n'.repeat(30)],
  ['走查.md', [
    '# 走查', '起始段落', '[去笔记](go仓库.md)', '[去标题](go仓库.md#多包结构)', '[[go仓库#多包结构]]', '[[go仓库#^b|去块]]',
    '[去附件](a.pdf)', '[去末尾](#末尾)', '[带空格](<./带 空格/第 0 章.md>)', '[外链](https://example.com/docs)', '| 表 |\n| --- |\n| [表内](go仓库.md) |', '段落\n\n'.repeat(30), '## 末尾\n',
  ].join('\n\n')],
  ['带 空格/第 0 章.md', '# 第 0 章\n'],
  ['Wiki/note.md', '# Wiki note\n\n[错路径](go仓库.md)\n\n[对路径](../go仓库.md)\n'],
]);

const target = (page: Page) => page.locator('.reader-target-line');

for (const mode of ['reading', 'editing']) {
  test.describe(mode, () => {
    const link = (page: Page, name: string) => page
      .locator(mode === 'editing' ? '.cm-lp-link, .cm-lp-wikilink' : 'article a.wikilink')
      .filter({ hasText: name });
    const title = (page: Page) => page.locator('article h1');

    test.beforeEach(async ({ page }) => {
      await desktop(page, FILES);
      await page.goto(origin + '/note/' + encodeURIComponent('走查'));
      if (mode === 'editing') await page.locator('article p', { hasText: '起始段落' }).click();
      await expect(link(page, '去笔记')).toBeVisible();
    });

    for (const [name, opened] of [['去笔记', 'go仓库'], ['带空格', '第 0 章'], ['表内', 'go仓库']]) {
      test(`${name} opens its page and Back returns`, async ({ page }) => {
        await link(page, name).click();
        await expect(title(page)).toHaveText(opened);
        await page.getByRole('button', { name: 'Back' }).click();
        await expect(title(page)).toHaveText('走查');
      });
    }

    for (const [name, landed] of [['去标题', '多包结构'], ['多包结构', '多包结构'], ['去块', '第二项'], ['去末尾', '末尾']]) {
      test(`${name} scrolls to its line`, async ({ page }) => {
        await link(page, name).click();
        await expect(target(page)).toHaveText(landed);
        await expect(target(page)).toBeInViewport();
      });
    }

    test('a missing target leaves the page open', async ({ page }) => {
      await link(page, '去附件').click();
      await expect(page.getByText('Page "a.pdf" not found')).toBeVisible();
      await expect(link(page, '去笔记')).toBeVisible();
    });

    test('page links share the wikilink colour', async ({ page }) => {
      const colour = await link(page, '多包结构').evaluate((el) => getComputedStyle(el).color);
      await expect(link(page, '去笔记')).toHaveCSS('color', colour);
    });

    test('external links open the target address', async ({ page }) => {
      const external = mode === 'editing'
        ? link(page, '外链')
        : page.locator('article a', { hasText: '外链' });
      if (mode === 'reading') {
        await external.click();
        await expect.poll(() => page.evaluate(() => Reflect.get(window, 'openedExternalUrl'))).toBe('https://example.com/docs');
        return;
      }
      const popupPromise = page.waitForEvent('popup');
      await external.click();
      await expect(await popupPromise).toHaveURL('https://example.com/docs');
    });
  });
}

test('a link expanded to its source only moves the caret', async ({ page }) => {
  await desktop(page, FILES);
  await page.goto(origin + '/note/' + encodeURIComponent('走查'));
  await page.locator('article p', { hasText: '起始段落' }).click();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowDown');
  const source = page.locator('.cm-line', { hasText: '[去笔记](go仓库.md)' });
  await source.click({ position: { x: 20, y: 8 } });
  await expect(source).toBeVisible();
  await expect(page.locator('article')).toHaveCount(0);
});

test('nested Markdown links resolve from the current folder', async ({ page }) => {
  await desktop(page, FILES);
  await page.goto(origin + '/note/Wiki/note');
  await page.locator('article a', { hasText: '错路径' }).click();
  await expect(page.getByText('Page "Wiki/go仓库" not found')).toBeVisible();
  await page.locator('article a', { hasText: '对路径' }).click();
  await expect(page.locator('article h1')).toHaveText('go仓库');
});

test('Cloud links keep their heading and browser Back', async ({ page }) => {
  const files: Record<string, string> = { 'a.md': '# A\n\n[去标题](b.md#多包结构)\n\n[外链](https://example.com/docs)\n\n![图](x.png)\n', 'b.md': FILES.get('go仓库.md')! };
  await page.route('**/api/public/spaces/**', (route) => {
    const url = new URL(route.request().url());
    const path = url.searchParams.get('path') ?? '';
    const json = url.pathname.endsWith('/content') ? { path, oid: path, content: files[path] }
      : url.pathname.endsWith('/tree') ? { entries: Object.keys(files).map((entry) => ({ path: entry, kind: 'page', oid: entry })) }
        : { slug: 'demo', name: 'Demo' };
    return route.fulfill({ json });
  });
  await page.goto(origin + '/spaces/demo/a.md');
  await expect(page.locator('article img[alt="图"]')).toHaveCount(1);
  await page.locator('article a', { hasText: '去标题' }).click();
  await expect(target(page)).toHaveText('多包结构');
  await page.goBack();
  await expect(page.locator('article h1')).toHaveText('A');
  const popupPromise = page.waitForEvent('popup');
  await page.locator('article a', { hasText: '外链' }).click();
  await expect(await popupPromise).toHaveURL('https://example.com/docs');
  await expect(page.locator('article h1')).toHaveText('A');
});
