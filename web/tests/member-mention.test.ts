import assert from 'node:assert/strict';
import test from 'node:test';
import { EditorState } from '@codemirror/state';
import { CompletionContext } from '@codemirror/autocomplete';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';

import {
  applyMemberMention,
  createMemberMentionCompletion,
} from '../src/components/editor/memberMention.ts';
import { Frontmatter, WikiLink } from '../src/components/editor/markdownExtensions.ts';

const MEMBERS = [
  { handle: 'alice', name: 'Alice Chen' },
  { handle: 'bob', name: 'Bob Lin' },
  { handle: 'wfnuser', name: 'Qinghao' },
];

function stateWith(doc: string): EditorState {
  return EditorState.create({
    doc,
    extensions: [
      markdown({ base: markdownLanguage, extensions: [WikiLink, Frontmatter], addKeymap: false }),
    ],
  });
}

test('picking a teammate at the end of an unassigned task assigns it with metadata', () => {
  const line = '- [ ] Ship Thin Cloud @bo';
  const result = applyMemberMention(line, line.indexOf('@'), line.length, 'bob', 'alice');
  assert.equal(result.mode, 'assign');
  assert.match(
    result.line,
    /^- \[ \] Ship Thin Cloud \[assignee:: @bob\] \[assigned-by:: @alice\] <!-- cowiki-task:[a-f0-9-]+ -->$/,
  );
  assert.equal(result.cursorOffset, result.line.length);
});

test('picking a teammate in prose, mid-task, or on an already assigned task inserts @handle inline', () => {
  const prose = 'Please check this @bo';
  const r1 = applyMemberMention(prose, prose.indexOf('@'), prose.length, 'bob', 'alice');
  assert.equal(r1.mode, 'mention');
  assert.equal(r1.line, 'Please check this @bob ');
  assert.equal(r1.cursorOffset, r1.line.length);

  const midTask = '- [ ] Ask @bo to review slides';
  const r2 = applyMemberMention(midTask, midTask.indexOf('@'), midTask.indexOf('@') + 3, 'bob', 'alice');
  assert.equal(r2.mode, 'mention');
  assert.equal(r2.line, '- [ ] Ask @bob to review slides');

  const assigned = '- [ ] Ship v2 [assignee:: @bob] cc @al';
  const r3 = applyMemberMention(assigned, assigned.lastIndexOf('@'), assigned.length, 'alice', 'alice');
  assert.equal(r3.mode, 'mention');
  assert.equal(r3.line, '- [ ] Ship v2 [assignee:: @bob] cc @alice ');

  const blankTask = '- [ ] @bo';
  const r4 = applyMemberMention(blankTask, blankTask.indexOf('@'), blankTask.length, 'bob', 'alice');
  assert.equal(r4.mode, 'mention');
  assert.equal(r4.line, '- [ ] @bob ');
});

test('member completion matches display names as well as handles and skips code/emails/local Spaces', () => {
  const complete = createMemberMentionCompletion(() => ({ members: MEMBERS, currentUserHandle: 'alice' }));

  // Matches display name "Qinghao" -> @wfnuser, and leaves validFor unset so
  // custom filter:false re-queries on every character typed after '@'.
  const s1 = stateWith('Ping @qing');
  const res1 = complete(new CompletionContext(s1, s1.doc.length, false));
  assert.ok(res1);
  assert.equal(res1.filter, false);
  assert.equal(res1.validFor, undefined);
  assert.deepEqual(res1.options.map((o) => o.label), ['@wfnuser']);

  // Unmatched query returns null so the popup closes.
  const sNone = stateWith('Ping @nobody');
  assert.equal(complete(new CompletionContext(sNone, sNone.doc.length, false)), null);

  // Task line indicates "assign" in detail
  const s2 = stateWith('- [ ] Review PR @bo');
  const res2 = complete(new CompletionContext(s2, s2.doc.length, false));
  assert.ok(res2);
  assert.equal(res2.options[0].label, '@bob');
  assert.match(res2.options[0].detail ?? '', /assign/);

  // Skips email addresses and inline code
  const sEmail = stateWith('contact foo@bo');
  assert.equal(complete(new CompletionContext(sEmail, sEmail.doc.length, false)), null);

  const sCode = stateWith('Run `@bo`');
  assert.equal(complete(new CompletionContext(sCode, sCode.doc.length - 1, false)), null);

  // Pure local Spaces (null source) never trigger
  const localComplete = createMemberMentionCompletion(() => null);
  assert.equal(localComplete(new CompletionContext(s1, s1.doc.length, false)), null);
});
