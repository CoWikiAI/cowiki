import assert from 'node:assert/strict';
import test from 'node:test';

import { localSpaceIdentityFromPath } from '../src/local-space.ts';
import { isEmojiGlyph, normalizeSpaceIcon, spaceAvatarGlyph } from '../src/lib/space-avatar.ts';

test('a selected macOS folder becomes the local Space name and slug', () => {
  assert.deepEqual(
    localSpaceIdentityFromPath('/Users/octo/Documents/Research Notes/'),
    { name: 'Research Notes', slug: 'research-notes' },
  );
});

test('a selected Windows folder uses the final path segment', () => {
  assert.deepEqual(
    localSpaceIdentityFromPath('C:\\Users\\octo\\My Wiki'),
    { name: 'My Wiki', slug: 'my-wiki' },
  );
});

test('folder names without ASCII letters still receive a usable slug', () => {
  assert.deepEqual(
    localSpaceIdentityFromPath('/Users/octo/Documents/中文笔记'),
    { name: '中文笔记', slug: 'local-space' },
  );
});

test('space avatar uses explicit emoji icon when provided and keeps grapheme clusters intact', () => {
  assert.deepEqual(spaceAvatarGlyph('Research Notes', '📚'), { text: '📚', isEmoji: true });
  assert.deepEqual(spaceAvatarGlyph('DevOps', '🛠️ extra'), { text: '🛠️', isEmoji: true });
  assert.deepEqual(spaceAvatarGlyph('Research Notes', 'a'), { text: 'A', isEmoji: false });
  assert.equal(isEmojiGlyph('📚'), true);
  assert.equal(isEmojiGlyph('a'), false);
  assert.equal(normalizeSpaceIcon('  🚀  '), '🚀');
  assert.equal(normalizeSpaceIcon('   '), null);
  const joined = '🧑🏿‍❤️‍💋‍🧑🏽';
  assert.equal(normalizeSpaceIcon(joined), joined);
  assert.equal(normalizeSpaceIcon('📚\n'), null);
  assert.equal(normalizeSpaceIcon('📚' + '\u0301'.repeat(31)), null);
  assert.equal(normalizeSpaceIcon('📚' + '\u0301'.repeat(30)), '📚' + '\u0301'.repeat(30));
});

test('space avatar falls back to leading emoji in name or uppercase initial', () => {
  assert.deepEqual(spaceAvatarGlyph('🚀 Launch Wiki', null), { text: '🚀', isEmoji: true });
  assert.deepEqual(spaceAvatarGlyph('research notes', null), { text: 'R', isEmoji: false });
  assert.deepEqual(spaceAvatarGlyph('中文笔记', null), { text: '中', isEmoji: false });
  assert.deepEqual(spaceAvatarGlyph('', null), { text: 'S', isEmoji: false });
});
