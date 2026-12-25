import { test, expect, type Page } from '@playwright/test';
import { createServer, type ViteDevServer } from 'vite';
import { fileURLToPath } from 'node:url';

// Click to edit must not move the page (DESIGN_SYSTEM.md, "Editing"): the
// reader and the editor lay out every kind of block at the same place.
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

const BODY = `# Parity Title

Alpha paragraph with **bold** and a [[Linked page|link]] in it.
Bravo second line of the same paragraph.

## Charlie heading

Delta para after heading.
## Echo tight heading
Foxtrot para right under a heading.

- Golf bullet
- Hotel bullet that is long enough to wrap around the column width so we can check hanging indentation lines in both views really wrapwordhere
  - India nested
    Juliet continuation
- [ ] Kilo task
- [x] Lima done

1. Mike one
2. November two

> Oscar quote
>
> Papa quote

> [!tip] Whiskey callout
> Xray inside

\`\`\`js
const Quebec = 'code';
\`\`\`

Romeo after code.

---

Sierra after rule.

### Tango h3
Uniform \`inline code\` here.

| Victor col | Yankee col |
| --- | ---: |
| Foxcell one | \`codecell\` |
| Golfcell two | **boldcell** |

Zulu after table.
`;
const MARKERS = ['Parity', 'Alpha', 'Bravo', 'Charlie', 'Delta', 'Echo', 'Foxtrot', 'Golf', 'Hotel', 'wrapwordhere', 'India', 'Juliet', 'Kilo', 'Lima', 'Mike', 'November', 'Oscar', 'Papa', 'Whiskey', 'Xray', 'Quebec', 'Romeo', 'Sierra', 'Tango', 'Uniform', 'Victor', 'Foxcell', 'Zulu'];

async function setup(page: Page, body: string, more: Array<[string, string]> = []) {
  const space = { name: 'Personal', slug: 'personal', id: 'personal', visibility: 'private', role: 'owner', localPath: '/fixture/personal' };
  const files = new Map([['Doc', body], ...more]);
  const meta = (slug: string) => ({ slug, path: slug + '.md', title: slug, summary: '', branch: 'main', kind: 'page', children: [] });
  await page.route('**/*', (route) => route.request().url().startsWith(origin) ? route.continue() : route.abort());
  await page.exposeFunction('fixtureInvoke', async (cmd: string, args: { pageSlug: string; content: string }) => {
    switch (cmd) {
      case 'local_list_spaces': return [space];
      case 'local_list_pages': return Array.from(files.keys(), meta);
      case 'local_get_page': return { ...meta(args.pageSlug), body: files.get(args.pageSlug), edited_by: 'wfnuser', edited_at: 1700000000 };
      case 'local_write_page': files.set(args.pageSlug, args.content); return;
      case 'local_read_space_config': return { features: { modules: { journal: true }, journal: { format: 'YYYY-MM-DD', folder: 'Daily', template: null } } };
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
}

/** Position of each marker's first character relative to the page column. */
async function positions(page: Page, rootSelector: string, markers = MARKERS) {
  return page.evaluate(({ rootSelector, markers }) => {
    const root = document.querySelector(rootSelector)!;
    const column = root.querySelector('.page-column')!.getBoundingClientRect();
    const out: Record<string, [number, number]> = {};
    for (const marker of markers) {
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const index = node.textContent!.indexOf(marker);
        if (index < 0) continue;
        const range = document.createRange();
        range.setStart(node, index);
        range.setEnd(node, index + 1);
        const rect = range.getClientRects()[0];
        out[marker] = [Math.round((rect.left - column.left) * 10) / 10, Math.round((rect.top - column.top) * 10) / 10];
        break;
      }
    }
    return out;
  }, { rootSelector, markers });
}

test('clicking to edit leaves every line where it was', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await setup(page, BODY);
  await page.goto(origin + '/personal/Doc');
  await page.locator('article').getByText('Delta para').waitFor();
  const readConst = page.locator('article pre code .tok-keyword').first();
  await expect(readConst).toHaveText('const');
  const read = await positions(page, 'main');
  const readCalloutColor = await page.locator('article .callout-title').evaluate((element) => getComputedStyle(element).color);
  const readKeywordColor = await readConst.evaluate((element) => getComputedStyle(element).color);
  const before = await page.getByText('Delta para').boundingBox();
  await page.getByText('Delta para').click({ position: { x: 10, y: 8 } });
  await expect(page.locator('.cm-content')).toBeVisible();
  const edit = await positions(page, 'main');
  const editCalloutColor = await page.locator('.cm-lp-callout-title').evaluate((element) => {
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    const text = walker.nextNode();
    return getComputedStyle(text?.parentElement ?? element).color;
  });
  expect(editCalloutColor).toBe(readCalloutColor);
  await expect.poll(() => page.locator('.cm-lp-code').filter({ hasText: 'const Quebec' }).evaluate((element) => {
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (node.textContent?.trim() === 'const') return getComputedStyle(node.parentElement!).color;
    }
    return '';
  })).toBe(readKeywordColor);
  for (const marker of MARKERS) {
    expect(edit[marker], marker).toBeTruthy();
    expect(Math.abs(edit[marker][0] - read[marker][0]), `${marker} moved sideways`).toBeLessThan(0.6);
    expect(Math.abs(edit[marker][1] - read[marker][1]), `${marker} moved down`).toBeLessThan(1);
  }
  // The clicked line stays at the same place on screen.
  const after = await page.locator('.cm-line', { hasText: 'Delta para' }).boundingBox();
  expect(Math.abs(after!.y - before!.y)).toBeLessThan(1);

  // And back: Esc returns to the reader at the editor's scroll position.
  await page.locator('main [style*="overflow: auto"]').first().evaluate((element) => { element.scrollTop = 120; });
  const editorTop = await page.locator('.cm-line', { hasText: 'Romeo' }).boundingBox();
  await page.keyboard.press('Escape');
  await expect(page.locator('.cm-content')).toHaveCount(0);
  const readerTop = await page.locator('article').getByText('Romeo').boundingBox();
  expect(Math.abs(readerTop!.y - editorTop!.y)).toBeLessThan(1);
});

test('list and heading markup never shifts the text', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await setup(page, BODY);
  await page.goto(origin + '/personal/Doc');
  await page.getByText('Charlie heading').click();
  // `## ` sits in the margin while the caret is on the heading.
  const mark = await page.locator('.cm-lp-hmark').boundingBox();
  const line = await page.locator('.cm-line', { hasText: 'Charlie' }).boundingBox();
  expect(mark!.x + mark!.width).toBeLessThanOrEqual(line!.x + 0.5);
  // Code fences show only while the caret is in the block.
  await expect(page.locator('.cm-lp-fence-shown')).toHaveCount(0);
  await page.locator('.cm-line', { hasText: 'Quebec' }).click();
  await expect(page.locator('.cm-lp-fence-shown')).toHaveCount(2);
  // Tables stay rendered while the caret is outside, reveal raw pipes when clicked,
  // and render again once the caret leaves.
  await expect(page.locator('.cm-lp-table-widget table')).toHaveCount(1);
  await page.locator('.cm-lp-table-widget td', { hasText: 'Foxcell one' }).click();
  await expect(page.locator('.cm-lp-table-widget')).toHaveCount(0);
  await expect(page.locator('.cm-lp-table', { hasText: '| Foxcell one |' })).toBeVisible();
  await page.locator('.cm-line', { hasText: 'Zulu after table.' }).click();
  await expect(page.locator('.cm-lp-table-widget table')).toHaveCount(1);
  // Enter continues a list; Home then Backspace removes the new bullet.
  await page.locator('.cm-line', { hasText: 'Golf bullet' }).click();
  await page.keyboard.press('End');
  await page.keyboard.press('Enter');
  await page.keyboard.type('Zulu');
  await page.keyboard.press('Home');
  await page.keyboard.press('Backspace');
  const text = await page.locator('.cm-content').innerText();
  expect(text.slice(text.indexOf('Golf'), text.indexOf('Hotel'))).toBe('Golf bullet\nZulu\n');
  await page.locator('.cm-lp-checkbox').first().click();
  await expect(page.locator('.cm-lp-checkbox').first()).toBeChecked();
});

test('a journal day is written in place without moving', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.clock.setFixedTime(new Date('2026-11-24T15:00:00'));
  const day = '---\ntype: Journal\n---\n\n# Monday, November 23, 2026\n\n## Plan\n- Alpha item\n- Bravo item\n\n## Notes\nCharlie note\nDelta line\n';
  await setup(page, BODY, [['Daily/2026-11-23', day], ['Daily/2026-11-20', '# 2026-11-20\n\nEcho earlier day\n']]);
  await page.goto(origin);
  await page.getByRole('button', { name: 'Journals', exact: true }).click();
  const yesterday = page.getByRole('region', { name: 'Monday, November 23, 2026' });
  await expect(yesterday.getByRole('heading', { name: 'Nov 23rd, 2026' })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Tuesday, November 24, 2026' }).getByRole('button', { name: 'Write in this day' })).toBeVisible();
  await page.screenshot({ path: test.info().outputPath('journals.png') });
  const markers = ['Plan', 'Alpha', 'Bravo', 'Notes', 'Charlie', 'Delta', 'Echo'];
  const read = await positions(page, 'main', markers);
  await yesterday.getByText('Charlie note').click();
  await expect(yesterday.locator('.cm-content')).toBeVisible();
  const edit = await positions(page, 'main', markers);
  for (const marker of markers) {
    expect(Math.abs(edit[marker][0] - read[marker][0]), `${marker} moved sideways`).toBeLessThan(0.6);
    expect(Math.abs(edit[marker][1] - read[marker][1]), `${marker} moved down`).toBeLessThan(1);
  }
  await page.screenshot({ path: test.info().outputPath('journals-edit.png') });
});

test('clicking gaps above a heading and a rendered table keeps both blocks in place', async ({ page }) => {
  await setup(page, '## Plan\n\n## Notes\n\n| Column |\n| --- |\n| Value |\n');
  await page.goto(origin + '/personal/Doc');
  await page.locator('article').getByText('Plan').click();
  await expect(page.locator('.cm-lp-table-widget')).toBeVisible();

  const markers = ['Notes', 'Value'];
  const before = await positions(page, 'main', markers);
  for (const line of [1, 3]) {
    await page.locator('.cm-line').nth(line).click();
    const after = await positions(page, 'main', markers);
    for (const marker of markers) {
      expect(Math.abs(after[marker][1] - before[marker][1]), marker).toBeLessThan(1);
    }
  }
});

test('keyboard navigation to a blank line reserves typing height before the first keystroke', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await setup(page, '## Plan\n\n## Notes\n\n## Review\n');
  await page.goto(origin + '/personal/Doc');
  await page.locator('article').getByText('Review').click();
  await expect(page.locator('.cm-content')).toBeVisible();

  const measure = () => page.evaluate(() => {
    const lines = Array.from(document.querySelectorAll('.cm-line'));
    const plan = lines.find((line) => line.textContent?.includes('Plan'))!.getBoundingClientRect();
    const review = lines.find((line) => line.textContent?.includes('Review'))!.getBoundingClientRect();
    const notes = lines.find((line) => line.textContent?.includes('Notes'))!.getBoundingClientRect();
    const cursor = document.querySelector('.cm-cursor-primary')!.getBoundingClientRect();
    return {
      gapFromReview: cursor.top - review.bottom,
      planBottom: plan.bottom,
      cursorTop: cursor.top,
      cursorLeft: cursor.left,
      cursorHeight: cursor.height,
      notesTop: notes.top,
    };
  });

  // Move caret onto the trailing empty line right below `## Review` and wait for drawSelection() to paint it.
  await page.keyboard.press('ArrowDown');
  await expect.poll(async () => (await measure()).gapFromReview).toBeGreaterThan(0);
  const before = await measure();

  await page.keyboard.type('asdf');
  await expect(page.locator('.cm-line').nth(5)).toHaveText('asdf');
  await expect.poll(async () => (await measure()).cursorLeft).toBeGreaterThan(before.cursorLeft + 10);
  const after = await measure();

  expect(Math.abs(after.cursorHeight - before.cursorHeight), 'caret height jumped on first keystroke').toBeLessThan(1);
  expect(Math.abs(after.gapFromReview - before.gapFromReview), 'caret moved vertically on first keystroke').toBeLessThan(1);

  // Enter the middle line by keyboard. A pointer click instead keeps the
  // reader's compact gap until typing begins.
  await page.locator('.cm-line', { hasText: 'Plan' }).click();
  await page.keyboard.press('ArrowDown');
  await expect.poll(async () => {
    const m = await measure();
    return m.cursorTop > m.planBottom && m.cursorTop < m.notesTop;
  }).toBe(true);
  const midBefore = await measure();
  expect(Math.abs(midBefore.cursorHeight - after.cursorHeight), 'middle blank-line caret shrank').toBeLessThan(1);

  // Clicking a line already open for typing should not collapse it again.
  await page.locator('.cm-line').nth(1).click();
  expect(Math.abs((await measure()).notesTop - midBefore.notesTop)).toBeLessThan(1);

  await page.keyboard.type('1');
  await expect(page.locator('.cm-line').nth(1)).toHaveText('1');
  await expect.poll(async () => (await measure()).cursorLeft).toBeGreaterThan(midBefore.cursorLeft + 2);
  const midAfterType = await measure();
  expect(Math.abs(midAfterType.cursorHeight - midBefore.cursorHeight), 'middle blank-line caret height jumped on typing').toBeLessThan(1);
  expect(Math.abs(midAfterType.cursorTop - midBefore.cursorTop), 'middle blank-line caret jumped vertically on first keystroke').toBeLessThan(1);
  expect(Math.abs(midAfterType.notesTop - midBefore.notesTop), 'heading below middle blank line jumped on first keystroke').toBeLessThan(1);

  // Backspacing back to empty keeps the caret and heading below steady too.
  await page.keyboard.press('Backspace');
  await expect(page.locator('.cm-line').nth(1)).toHaveText('');
  await expect.poll(async () => (await measure()).cursorLeft).toBeLessThan(midAfterType.cursorLeft);
  const midAfterBackspace = await measure();
  expect(Math.abs(midAfterBackspace.cursorTop - midBefore.cursorTop), 'caret jumped vertically on Backspace to empty').toBeLessThan(1);
  expect(Math.abs(midAfterBackspace.notesTop - midBefore.notesTop), 'heading below jumped on Backspace to empty').toBeLessThan(1);

  // Clicking the heading below an active empty line lands cleanly on that heading (no accidental drag selection).
  await page.locator('.cm-line', { hasText: 'Notes' }).click();
  await expect.poll(async () => page.evaluate(() => window.getSelection()?.toString() ?? '')).toBe('');
});

test('typing on an empty journal section line does not jump on Home or on Esc back to reader', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.clock.setFixedTime(new Date('2026-12-22T15:00:00'));
  const today = '---\ntype: Journal\ntitle: "2026-12-22"\ndate: 2026-12-22\n---\n\n# Tuesday, December 22, 2026\n\n## Plan\n\n## Notes\n\n## Review\n';
  await setup(page, BODY, [['Daily/2026-12-22', today]]);
  await page.goto(origin);
  await page.getByRole('heading', { name: 'Plan' }).waitFor();

  await page.getByRole('heading', { name: 'Plan' }).click();
  await expect(page.locator('.cm-content')).toBeVisible();
  await page.keyboard.press('ArrowDown');

  const measure = () => page.evaluate(() => {
    const lines = Array.from(document.querySelectorAll('.cm-line'));
    const plan = lines.find((line) => line.textContent?.includes('Plan'))!.getBoundingClientRect();
    const notes = lines.find((line) => line.textContent?.includes('Notes'))!.getBoundingClientRect();
    const cursor = document.querySelector('.cm-cursor-primary')!.getBoundingClientRect();
    return {
      planBottom: plan.bottom,
      cursorTop: cursor.top,
      cursorLeft: cursor.left,
      cursorHeight: cursor.height,
      notesTop: notes.top,
    };
  });

  await expect.poll(async () => {
    const m = await measure();
    return m.cursorTop > m.planBottom;
  }).toBe(true);
  const before = await measure();

  await page.keyboard.type('1');
  await expect(page.locator('.cm-line').nth(1)).toHaveText('1');
  await expect.poll(async () => (await measure()).cursorLeft).toBeGreaterThan(before.cursorLeft + 2);
  const after = await measure();

  expect(Math.abs(after.cursorTop - before.cursorTop), 'journal blank-line caret jumped on typing 1').toBeLessThan(1);
  expect(Math.abs(after.cursorHeight - before.cursorHeight), 'journal blank-line caret height jumped').toBeLessThan(1);
  expect(Math.abs(after.notesTop - before.notesTop), 'journal Notes heading jumped on typing 1').toBeLessThan(1);

  // Exiting edit mode keeps the typed line, headings, and Recently edited in the exact same place.
  const editPos = await positions(page, 'main', ['Plan', '1', 'Notes', 'Review', 'Recently edited']);
  await page.keyboard.press('Escape');
  await expect(page.locator('.cm-content')).toHaveCount(0);
  const readPos = await positions(page, 'main', ['Plan', '1', 'Notes', 'Review', 'Recently edited']);
  for (const marker of ['Plan', '1', 'Notes', 'Review', 'Recently edited']) {
    expect(Math.abs(readPos[marker][0] - editPos[marker][0]), `${marker} shifted sideways on Esc`).toBeLessThan(0.6);
    expect(Math.abs(readPos[marker][1] - editPos[marker][1]), `${marker} shifted vertically on Esc`).toBeLessThan(1);
  }
});

test('clicking Home journal to edit does not shift Recently edited for trailing newlines or any ending block', async ({ browser }) => {
  const cases: Array<{ label: string; body: string; target: string; checkArrowDown?: boolean }> = [
    {
      label: 'default heading template with trailing newline',
      body: '---\ntype: Journal\ntitle: "2026-12-22"\ndate: 2026-12-22\n---\n\n# Tuesday, December 22, 2026\n\n## Plan\n\n## Notes\n\n## Review\n',
      target: 'Review',
      checkArrowDown: true,
    },
    {
      label: 'heading with two trailing newlines',
      body: '# Tuesday, December 22, 2026\n\n## Plan\n\n## Notes\n\n## Review\n\n',
      target: 'Review',
    },
    {
      label: 'paragraph with trailing newline',
      body: '# Tuesday, December 22, 2026\n\n## Plan\n\n## Notes\n\nClosing paragraph\n',
      target: 'Closing paragraph',
    },
    {
      label: 'paragraph without trailing newline',
      body: '# Tuesday, December 22, 2026\n\n## Plan\n\n## Notes\n\nClosing paragraph',
      target: 'Closing paragraph',
    },
    {
      label: 'list without trailing newline',
      body: '# Tuesday, December 22, 2026\n\n## Plan\n\n## Notes\n\n- Alpha item\n- Bravo item',
      target: 'Bravo item',
    },
    {
      label: 'blockquote with trailing newline',
      body: '# Tuesday, December 22, 2026\n\n## Plan\n\n## Notes\n\n> Quoted line\n',
      target: 'Quoted line',
    },
    {
      label: 'horizontal rule with trailing newline',
      body: '# Tuesday, December 22, 2026\n\n## Plan\n\n## Notes\n\n---\n',
      target: 'Notes',
    },
  ];

  for (const item of cases) {
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    const page = await context.newPage();
    try {
      await page.clock.setFixedTime(new Date('2026-12-22T15:00:00'));
      await setup(page, BODY, [['Daily/2026-12-22', item.body]]);
      await page.goto(origin);
      await page.locator('.journal-day-body').getByText(item.target).waitFor();

      const readRecentTop = await page.locator('.home-recent').evaluate((el) => el.getBoundingClientRect().top);
      await page.locator('.journal-day-body').getByText(item.target).click();
      await expect(page.locator('.cm-content')).toBeVisible();

      const editRecentTop = await page.locator('.home-recent').evaluate((el) => el.getBoundingClientRect().top);
      expect(Math.abs(editRecentTop - readRecentTop), `${item.label}: Recently edited shifted on click`).toBeLessThan(1);

      if (item.checkArrowDown) {
        // Pressing ArrowDown from the final heading still enters the trailing empty line cleanly.
        await page.keyboard.press('ArrowDown');
        await page.keyboard.type('After review');
        await expect(page.locator('.cm-line').nth(5)).toHaveText('After review');
        // Undo typing and move back up onto Review: the trailing blank line collapses again.
        await page.keyboard.press('ControlOrMeta+z');
        await expect(page.locator('.cm-line').nth(5)).toHaveText('');
        await page.keyboard.press('ArrowUp');
        const backRecentTop = await page.locator('.home-recent').evaluate((el) => el.getBoundingClientRect().top);
        expect(Math.abs(backRecentTop - readRecentTop), `${item.label}: Recently edited did not stay steady after leaving trailing line`).toBeLessThan(1);
      }

      await page.keyboard.press('Escape');
      await expect(page.locator('.cm-content')).toHaveCount(0);
      const afterEscTop = await page.locator('.home-recent').evaluate((el) => el.getBoundingClientRect().top);
      expect(Math.abs(afterEscTop - readRecentTop), `${item.label}: Recently edited shifted on Esc`).toBeLessThan(1);
    } finally {
      await context.close();
    }
  }
});

test('clicking a journal heading below the viewport midpoint on Home does not jump scroll position', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 650 });
  await page.clock.setFixedTime(new Date('2026-12-22T15:00:00'));
  const items = Array.from({ length: 12 }, (_, i) => `- Task item ${i + 1}`).join('\n');
  const today = `# Tuesday, December 22, 2026\n\n## Plan\n\n${items}\n\n## Notes\n\nSome notes\n\n## Review\n`;
  await setup(page, BODY, [['Daily/2026-12-22', today]]);
  await page.goto(origin);
  await page.getByRole('heading', { name: 'Review' }).waitFor();

  const beforePos = await positions(page, 'main', ['Review', 'Recently edited']);
  const beforeScrollTop = await page.evaluate(() => document.querySelector('.scroll-pane')!.scrollTop);
  const beforeReviewViewportTop = await page.evaluate(() => Array.from(document.querySelectorAll('.journal-day-body h2')).at(-1)!.getBoundingClientRect().top);
  expect(beforeReviewViewportTop).toBeGreaterThan(350);

  await page.getByRole('heading', { name: 'Review' }).click();
  await expect(page.locator('.cm-content')).toBeVisible();

  const afterPos = await positions(page, 'main', ['Review', 'Recently edited']);
  const afterScrollTop = await page.evaluate(() => document.querySelector('.scroll-pane')!.scrollTop);

  expect(Math.abs(afterScrollTop - beforeScrollTop), 'Home scroll-pane jumped on click').toBeLessThan(1);
  expect(Math.abs(afterPos['Review'][1] - beforePos['Review'][1]), 'Clicked Review heading jumped vertically').toBeLessThan(1);
  expect(Math.abs(afterPos['Recently edited'][1] - beforePos['Recently edited'][1]), 'Recently edited shifted vertically').toBeLessThan(1);
});
