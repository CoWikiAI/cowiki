import assert from 'node:assert/strict';
import test from 'node:test';
import { EditorSelection, EditorState } from '@codemirror/state';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';

import {
  handleMarkdownBackspace,
  handleMarkdownEnter,
  handleMarkdownInput,
  indentListLines,
  insertMarkdownLink,
  outdentListLines,
  toggleInlineWrap,
  toggleTaskCheckboxLine,
} from '../src/components/editor/markdownEditing.ts';
import { Frontmatter, WikiLink } from '../src/components/editor/markdownExtensions.ts';

function makeState(doc: string, anchor = doc.length, head = anchor): EditorState {
  return EditorState.create({
    doc,
    selection: EditorSelection.range(anchor, head),
    extensions: [
      markdown({ base: markdownLanguage, extensions: [WikiLink, Frontmatter], addKeymap: false }),
    ],
  });
}

function runCommand(
  state: EditorState,
  cmd: (target: { state: EditorState; dispatch: (tr: ReturnType<EditorState['update']>) => void }) => boolean,
): { ran: boolean; doc: string; anchor: number; head: number; state: EditorState } {
  let next = state;
  const ran = cmd({
    state,
    dispatch: (tr) => { next = tr.state; },
  });
  return {
    ran,
    doc: next.doc.toString(),
    anchor: next.selection.main.anchor,
    head: next.selection.main.head,
    state: next,
  };
}

function runInput(state: EditorState, text: string) {
  let next = state;
  const fakeView = {
    state,
    dispatch(spec: Parameters<EditorState['update']>[0]) {
      next = state.update(spec).state;
    },
  };
  const { from, to } = state.selection.main;
  const ran = handleMarkdownInput(fakeView as never, from, to, text);
  return {
    ran,
    doc: next.doc.toString(),
    anchor: next.selection.main.anchor,
    head: next.selection.main.head,
    state: next,
  };
}

test('Enter continues ordered lists (1. -> 2. -> 3.) and renumbers siblings reliably', () => {
  let res = runCommand(makeState('1. first'), handleMarkdownEnter);
  assert.equal(res.ran, true);
  assert.equal(res.doc, '1. first\n2. ');
  assert.equal(res.head, res.doc.length);

  // Works right below a paragraph even when starting at 2.
  res = runCommand(makeState('Intro\n2. second'), handleMarkdownEnter);
  assert.equal(res.ran, true);
  assert.equal(res.doc, 'Intro\n2. second\n3. ');

  // Works with Chinese text and `1)` delimiter.
  res = runCommand(makeState('1. 第一项'), handleMarkdownEnter);
  assert.equal(res.doc, '1. 第一项\n2. ');
  res = runCommand(makeState('1) alpha'), handleMarkdownEnter);
  assert.equal(res.doc, '1) alpha\n2) ');

  // Inserting in the middle renumbers all following sibling items, even skipping nested children.
  const nested = '1. one\n   - child\n2. two\n3. three';
  res = runCommand(makeState(nested, '1. one'.length), handleMarkdownEnter);
  assert.equal(res.doc, '1. one\n2. \n   - child\n3. two\n4. three');

  // Out-of-sequence siblings also normalize cleanly.
  res = runCommand(makeState('1. one\n1. two', '1. one'.length), handleMarkdownEnter);
  assert.equal(res.doc, '1. one\n2. \n3. two');
});

test('Enter on an empty 2nd list item exits cleanly without inserting a loose blank line', () => {
  for (const [doc, expected] of [
    ['1. first\n2. ', '1. first\n'],
    ['- first\n- ', '- first\n'],
    ['- [ ] first\n- [ ] ', '- [ ] first\n'],
    ['> quote\n> ', '> quote\n'],
  ]) {
    const res = runCommand(makeState(doc), handleMarkdownEnter);
    assert.equal(res.ran, true);
    assert.equal(res.doc, expected);
  }

  // Empty nested ordered item outdents to parent list level and continues parent numbering.
  const nested = '1. outer\n   1. inner\n   2. ';
  const out = runCommand(makeState(nested), handleMarkdownEnter);
  assert.equal(out.doc, '1. outer\n   1. inner\n2. ');
});

test('Enter preserves checklist markers across [ ], [x], [/], [-] and ordered tasks', () => {
  assert.equal(runCommand(makeState('- [ ] open'), handleMarkdownEnter).doc, '- [ ] open\n- [ ] ');
  assert.equal(runCommand(makeState('- [x] done'), handleMarkdownEnter).doc, '- [x] done\n- [ ] ');
  assert.equal(runCommand(makeState('- [/] doing'), handleMarkdownEnter).doc, '- [/] doing\n- [ ] ');
  assert.equal(runCommand(makeState('- [-] dropped'), handleMarkdownEnter).doc, '- [-] dropped\n- [ ] ');
  assert.equal(runCommand(makeState('1. [ ] step'), handleMarkdownEnter).doc, '1. [ ] step\n2. [ ] ');
});

test('Backspace removes list markers cleanly without leaving stray spaces', () => {
  assert.equal(runCommand(makeState('1. first\n2. '), handleMarkdownBackspace).doc, '1. first\n');
  assert.equal(runCommand(makeState('- first\n- '), handleMarkdownBackspace).doc, '- first\n');
  assert.equal(runCommand(makeState('- [ ] first\n- [ ] '), handleMarkdownBackspace).doc, '- [ ] first\n');
  // Non-empty task downgrades checkbox -> bullet -> plain text.
  let res = runCommand(makeState('- [ ] buy milk', '- [ ] '.length), handleMarkdownBackspace);
  assert.equal(res.doc, '- buy milk');
  assert.equal(res.head, '- '.length);
  res = runCommand(res.state, handleMarkdownBackspace);
  assert.equal(res.doc, 'buy milk');
  assert.equal(res.head, 0);
});

test('Tab and Shift-Tab nest ordered lists to CommonMark column width and renumber both levels', () => {
  const initial = '1. first\n2. second\n3. third';
  const cursorOnSecond = '1. first\n2. second'.length;
  const indented = runCommand(makeState(initial, cursorOnSecond), indentListLines);
  assert.equal(indented.ran, true);
  assert.equal(indented.doc, '1. first\n   1. second\n2. third');

  // Pressing Enter on the nested item continues nested numbering without disturbing outer `2. third`.
  const continued = runCommand(indented.state, handleMarkdownEnter);
  assert.equal(continued.doc, '1. first\n   1. second\n   2. \n2. third');

  // Pressing Shift-Tab on `   2. ` returns to outer `2. ` and bumps `2. third` -> `3. third`.
  const outdented = runCommand(continued.state, outdentListLines);
  assert.equal(outdented.doc, '1. first\n   1. second\n2. \n3. third');
});

test('checklist shortcuts expand [] / [ ] / - [] smoothly and wrap selections on markdown pairs', () => {
  assert.equal(runInput(makeState('[]'), ' ').doc, '- [ ] ');
  assert.equal(runInput(makeState('[ ]'), ' ').doc, '- [ ] ');
  assert.equal(runInput(makeState('[x]'), ' ').doc, '- [x] ');
  assert.equal(runInput(makeState('  [/]'), ' ').doc, '  - [/] ');
  assert.equal(runInput(makeState('- []'), ' ').doc, '- [ ] ');
  assert.equal(runInput(makeState('1. []'), ' ').doc, '1. [ ] ');

  // WebKit NBSP (U+00A0) after Markdown markers normalizes to ASCII space.
  assert.equal(runInput(makeState('1.'), '\u00a0').doc, '1. ');
  assert.equal(runInput(makeState('[]'), '\u00a0').doc, '- [ ] ');
  assert.equal(runInput(makeState('- [ ]'), '\u00a0').doc, '- [ ] ');

  // Selection wrapping keeps the inner text selected.
  const wrapped = runInput(makeState('hello world', 0, 5), '*');
  assert.equal(wrapped.ran, true);
  assert.equal(wrapped.doc, '*hello* world');
  assert.equal(wrapped.anchor, 1);
  assert.equal(wrapped.head, 6);

  // Never runs inside fenced code blocks.
  const fenced = runInput(makeState('```md\n[]\n```', '```md\n[]'.length), ' ');
  assert.equal(fenced.ran, false);
});

test('formatting shortcuts and Mod-Enter checkbox toggle work cleanly', () => {
  let res = runCommand(makeState('hello', 0, 5), toggleInlineWrap('**'));
  assert.equal(res.doc, '**hello**');
  res = runCommand(res.state, toggleInlineWrap('**'));
  assert.equal(res.doc, 'hello');

  res = runCommand(makeState('**hello**', 2, 7), toggleInlineWrap('*'));
  assert.equal(res.doc, '***hello***');

  res = runCommand(makeState('note', 0, 4), toggleInlineWrap('=='));
  assert.equal(res.doc, '==note==');

  res = runCommand(makeState('CoWiki', 0, 6), insertMarkdownLink);
  assert.equal(res.doc, '[CoWiki]()');
  assert.equal(res.head, '[CoWiki]('.length);

  res = runCommand(makeState('https://example.com', 0, 19), insertMarkdownLink);
  assert.equal(res.doc, '[](https://example.com)');
  assert.equal(res.head, 1);

  // Mod-Enter cycles plain -> `- [ ]` -> `- [x]` -> `- [ ]`.
  res = runCommand(makeState('Write tests'), toggleTaskCheckboxLine);
  assert.equal(res.doc, '- [ ] Write tests');
  res = runCommand(res.state, toggleTaskCheckboxLine);
  assert.equal(res.doc, '- [x] Write tests');
  res = runCommand(res.state, toggleTaskCheckboxLine);
  assert.equal(res.doc, '- [ ] Write tests');
});
