import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import {
  canMovePath,
  dropFolderForRow,
  EDGE_SCROLL_MAX_STEP,
  EDGE_SCROLL_ZONE,
  edgeScrollStep,
  isWithinPath,
  moveDestination,
  parentPath,
} from '../src/lib/sidebar-tree.ts';

const spacePanel = readFileSync(
  new URL('../src/components/layout/SpacePanel.tsx', import.meta.url),
  'utf8',
);
const mainLayout = readFileSync(
  new URL('../src/pages/MainLayout.tsx', import.meta.url),
  'utf8',
);

test('a tree item moves into another folder without changing its name', () => {
  assert.equal(parentPath('Projects/brief.md'), 'Projects');
  assert.equal(parentPath('brief.md'), '');
  assert.equal(moveDestination('Projects/brief.md', 'Inbox'), 'Inbox/brief.md');
  assert.equal(moveDestination('Projects', 'Inbox'), 'Inbox/Projects');
  assert.equal(moveDestination('Inbox/brief.md', ''), 'brief.md');
});

test('a folder cannot be dropped onto itself or into its own subtree', () => {
  assert.equal(canMovePath('Projects/brief.md', 'Inbox'), true);
  assert.equal(canMovePath('Projects/brief.md', ''), true);
  assert.equal(canMovePath('Projects/brief.md', 'Projects'), false);
  assert.equal(canMovePath('Projects', 'Projects'), false);
  assert.equal(canMovePath('Projects', 'Projects/Archive'), false);
  assert.equal(canMovePath('Projects', 'Inbox'), true);
});

test('dropping on a page row targets the folder that page lives in', () => {
  assert.equal(dropFolderForRow('Archive', true), 'Archive');
  assert.equal(dropFolderForRow('Archive/old.md', false), 'Archive');
  assert.equal(dropFolderForRow('Welcome.md', false), '');
  // A page dragged onto a sibling stays put.
  assert.equal(canMovePath('Inbox/note.md', dropFolderForRow('Inbox/todo.md', false)), false);
  assert.equal(canMovePath('Inbox/note.md', dropFolderForRow('Welcome.md', false)), true);
});

test('a path is within itself and its descendants only', () => {
  assert.equal(isWithinPath('Projects', 'Projects'), true);
  assert.equal(isWithinPath('Projects/brief.md', 'Projects'), true);
  assert.equal(isWithinPath('Projects-old/brief.md', 'Projects'), false);
  assert.equal(isWithinPath('Inbox', 'Projects'), false);
});

test('dragging near a tree edge scrolls toward it, faster closer to the edge', () => {
  const [top, bottom] = [100, 700];
  assert.equal(edgeScrollStep(400, top, bottom), 0);
  assert.equal(edgeScrollStep(top + EDGE_SCROLL_ZONE, top, bottom), 0);
  assert.equal(edgeScrollStep(bottom - EDGE_SCROLL_ZONE, top, bottom), 0);
  const near = edgeScrollStep(bottom - 8, top, bottom);
  const far = edgeScrollStep(bottom - 40, top, bottom);
  assert.ok(near > far && far > 0);
  assert.equal(edgeScrollStep(bottom, top, bottom), EDGE_SCROLL_MAX_STEP);
  // Overshooting into the footer or header keeps scrolling at full speed.
  assert.equal(edgeScrollStep(bottom + 60, top, bottom), EDGE_SCROLL_MAX_STEP);
  assert.equal(edgeScrollStep(top - 60, top, bottom), -EDGE_SCROLL_MAX_STEP);
  assert.ok(edgeScrollStep(top + 4, top, bottom) < 0);
  // A very short tree keeps a dead zone in the middle.
  assert.equal(edgeScrollStep(150, 100, 200), 0);
});

test('the Knowledge tree offers right-click actions, copies, and folder drops', () => {
  assert.match(spacePanel, /ContextMenu/);
  assert.match(spacePanel, /Create copy/);
  assert.match(spacePanel, /Copy path/);
  assert.match(spacePanel, /TREE_DRAG_TYPE/);
  assert.match(spacePanel, /onMovePath/);
  assert.match(spacePanel, /Space actions/);
  assert.match(spacePanel, /Add page or folder/);
  assert.doesNotMatch(spacePanel, /Page options for/);
  assert.doesNotMatch(spacePanel, /Folder options for/);
  assert.doesNotMatch(spacePanel, /data-row-menu/);
  assert.match(mainLayout, /duplicatePath/);
  assert.match(mainLayout, /handleCopyPath/);
  assert.match(mainLayout, /handleMovePath/);
});
