import { completionStatus, closeBrackets, closeBracketsKeymap } from '@codemirror/autocomplete';
import { ensureSyntaxTree, syntaxTree } from '@codemirror/language';
import { EditorSelection, EditorState, Prec } from '@codemirror/state';
import type { ChangeSpec, Extension } from '@codemirror/state';
import { EditorView, keymap } from '@codemirror/view';
import type { SyntaxNode } from '@lezer/common';

const RAW_BLOCKS = new Set(['FencedCode', 'CodeBlock', 'Frontmatter', 'HTMLBlock']);

const QUOTE_PREFIX = /^([ \t]*(?:>[ \t]?)+)(.*)$/;
const ORDERED_TASK = /^([ \t]*)(\d+)([.)])([ \t]+)\[([ xX/-])\](?:([ \t]+)(.*)|()$)$/;
const UNORDERED_TASK = /^([ \t]*)([-*+])([ \t]+)\[([ xX/-])\](?:([ \t]+)(.*)|()$)$/;
const ORDERED_ITEM = /^([ \t]*)(\d+)([.)])([ \t]+)(.*)$/;
const UNORDERED_ITEM = /^([ \t]*)([-*+])([ \t]+)(.*)$/;

export interface ParsedLine {
  quotePrefix: string;
  indent: string;
  kind: 'ordered-task' | 'unordered-task' | 'ordered' | 'unordered' | 'quote';
  marker: string;
  num?: number;
  delim?: string;
  bullet?: string;
  taskState?: string;
  spaceAfter: string;
  prefixLen: number;
  content: string;
}

export function indentWidth(text: string): number {
  let width = 0;
  for (const ch of text) {
    width += ch === '\t' ? 4 : 1;
  }
  return width;
}

/** Parse list / task / blockquote markup at the start of a single line. */
export function parseMarkdownLine(lineText: string): ParsedLine | null {
  let quotePrefix = '';
  let rest = lineText;
  const quoteMatch = QUOTE_PREFIX.exec(lineText);
  if (quoteMatch) {
    quotePrefix = quoteMatch[1];
    rest = quoteMatch[2];
  }

  let match: RegExpExecArray | null;
  if ((match = ORDERED_TASK.exec(rest))) {
    const [, indent, digits, delim, gap, taskState, afterSpace, content] = match;
    const marker = `${digits}${delim}${gap}[${taskState}]`;
    const spaceAfter = afterSpace ?? '';
    return {
      quotePrefix,
      indent,
      kind: 'ordered-task',
      marker,
      num: Number.parseInt(digits, 10),
      delim,
      taskState,
      spaceAfter,
      prefixLen: quotePrefix.length + indent.length + marker.length + spaceAfter.length,
      content: content ?? '',
    };
  }
  if ((match = UNORDERED_TASK.exec(rest))) {
    const [, indent, bullet, gap, taskState, afterSpace, content] = match;
    const marker = `${bullet}${gap}[${taskState}]`;
    const spaceAfter = afterSpace ?? '';
    return {
      quotePrefix,
      indent,
      kind: 'unordered-task',
      marker,
      bullet,
      taskState,
      spaceAfter,
      prefixLen: quotePrefix.length + indent.length + marker.length + spaceAfter.length,
      content: content ?? '',
    };
  }
  if ((match = ORDERED_ITEM.exec(rest))) {
    const [, indent, digits, delim, spaceAfter, content] = match;
    const marker = `${digits}${delim}`;
    return {
      quotePrefix,
      indent,
      kind: 'ordered',
      marker,
      num: Number.parseInt(digits, 10),
      delim,
      spaceAfter,
      prefixLen: quotePrefix.length + indent.length + marker.length + spaceAfter.length,
      content,
    };
  }
  if ((match = UNORDERED_ITEM.exec(rest))) {
    const [, indent, bullet, spaceAfter, content] = match;
    return {
      quotePrefix,
      indent,
      kind: 'unordered',
      marker: bullet,
      bullet,
      spaceAfter,
      prefixLen: quotePrefix.length + indent.length + bullet.length + spaceAfter.length,
      content,
    };
  }
  if (quotePrefix) {
    return {
      quotePrefix,
      indent: '',
      kind: 'quote',
      marker: quotePrefix.trimEnd(),
      spaceAfter: '',
      prefixLen: quotePrefix.length,
      content: rest,
    };
  }
  return null;
}

function isOrdered(parsed: ParsedLine | null): parsed is ParsedLine & { num: number; delim: string } {
  return parsed !== null && (parsed.kind === 'ordered' || parsed.kind === 'ordered-task');
}

function isList(parsed: ParsedLine | null): parsed is ParsedLine {
  return parsed !== null && parsed.kind !== 'quote';
}

function isTask(parsed: ParsedLine | null): boolean {
  return parsed !== null && (parsed.kind === 'ordered-task' || parsed.kind === 'unordered-task');
}

function isInBlock(state: EditorState, pos: number, names: Set<string>): boolean {
  const tree = ensureSyntaxTree(state, pos, 50) ?? syntaxTree(state);
  for (let node: SyntaxNode | null = tree.resolveInner(pos, -1); node; node = node.parent) {
    if (names.has(node.name)) return true;
  }
  return false;
}

const RAW_OR_TABLE = new Set([...RAW_BLOCKS, 'Table']);

function normalizeQuotePrefix(quotePrefix: string): string {
  return quotePrefix.endsWith(' ') || quotePrefix.endsWith('\t') ? quotePrefix : `${quotePrefix} `;
}

function stripOneQuoteLevel(quotePrefix: string): string {
  const trimmed = quotePrefix.replace(/>[ \t]?$/, '');
  return trimmed;
}

function itemContentColumn(parsed: ParsedLine): number {
  const base = indentWidth(parsed.indent);
  if (parsed.kind === 'ordered' || parsed.kind === 'ordered-task') {
    return base + String(parsed.num).length + 1 + Math.max(1, parsed.spaceAfter.length);
  }
  return base + 2;
}

function findPrevListAtIndent(
  state: EditorState,
  fromLineNum: number,
  quotePrefix: string,
  targetCols: number,
): ParsedLine | null {
  for (let lineNum = fromLineNum - 1; lineNum >= 1; lineNum -= 1) {
    const text = state.doc.line(lineNum).text;
    if (/^\s*$/.test(text)) return null;
    const parsed = parseMarkdownLine(text);
    if (!isList(parsed) || parsed.quotePrefix !== quotePrefix) return null;
    const cols = indentWidth(parsed.indent);
    if (cols < targetCols) return null;
    if (cols === targetCols) return parsed;
  }
  return null;
}

function findParentList(
  state: EditorState,
  fromLineNum: number,
  quotePrefix: string,
  curCols: number,
): ParsedLine | null {
  for (let lineNum = fromLineNum - 1; lineNum >= 1; lineNum -= 1) {
    const text = state.doc.line(lineNum).text;
    if (/^\s*$/.test(text)) return null;
    const parsed = parseMarkdownLine(text);
    if (!isList(parsed) || parsed.quotePrefix !== quotePrefix) return null;
    if (indentWidth(parsed.indent) < curCols) return parsed;
  }
  return null;
}

/** Collect number rewrites for contiguous sibling ordered items starting at `startLineNum`. */
function collectRenumberChanges(
  state: EditorState,
  startLineNum: number,
  quotePrefix: string,
  targetCols: number,
  delim: string,
  startNumber: number,
  changes: ChangeSpec[],
) {
  let expected = startNumber;
  for (let lineNum = startLineNum; lineNum <= state.doc.lines; lineNum += 1) {
    const line = state.doc.line(lineNum);
    if (/^\s*$/.test(line.text)) break;
    const parsed = parseMarkdownLine(line.text);
    if (!parsed || parsed.quotePrefix !== quotePrefix) break;
    if (!isList(parsed)) break;
    const cols = indentWidth(parsed.indent);
    if (cols > targetCols) continue;
    if (cols < targetCols) break;
    if (!isOrdered(parsed) || parsed.delim !== delim) break;
    if (parsed.num !== expected) {
      const digitsFrom = line.from + parsed.quotePrefix.length + parsed.indent.length;
      const digitsTo = digitsFrom + String(parsed.num).length;
      changes.push({ from: digitsFrom, to: digitsTo, insert: String(expected) });
    }
    expected += 1;
  }
}

function nextMarkerFor(parsed: ParsedLine, nextNum?: number): string {
  const quote = parsed.quotePrefix ? normalizeQuotePrefix(parsed.quotePrefix) : '';
  switch (parsed.kind) {
    case 'ordered-task':
      return `${quote}${parsed.indent}${nextNum ?? (parsed.num! + 1)}${parsed.delim} [ ] `;
    case 'ordered':
      return `${quote}${parsed.indent}${nextNum ?? (parsed.num! + 1)}${parsed.delim} `;
    case 'unordered-task':
      return `${quote}${parsed.indent}${parsed.bullet} [ ] `;
    case 'unordered':
      return `${quote}${parsed.indent}${parsed.bullet} `;
    case 'quote':
      return quote;
  }
}

/**
 * Smart Enter for Markdown lists, tasks, and blockquotes:
 * - Continues `1. `, `- `, `- [ ] `, `- [/] `, `> ` reliably (even below paragraphs or on long docs)
 * - Renumbers following ordered siblings automatically
 * - Exits or outdents cleanly on an empty item without inserting a loose blank line
 */
export function handleMarkdownEnter(target: { state: EditorState; dispatch: (tr: ReturnType<EditorState['update']>) => void }): boolean {
  const { state, dispatch } = target;
  if (completionStatus(state) === 'active') return false;
  if (state.selection.ranges.length !== 1) return false;
  const range = state.selection.main;
  const fromLine = state.doc.lineAt(range.from);
  const toLine = state.doc.lineAt(range.to);
  if (fromLine.number !== toLine.number) return false;
  if (isInBlock(state, range.from, RAW_OR_TABLE)) return false;

  const parsed = parseMarkdownLine(fromLine.text);
  if (!parsed) return false;

  // Let default Enter split normally if the cursor sits before the prefix end.
  const prefixEnd = fromLine.from + parsed.prefixLen;
  if (range.from < prefixEnd) return false;

  // Blockquote line (without an inner list item).
  if (parsed.kind === 'quote') {
    const before = fromLine.text.slice(parsed.prefixLen, range.from - fromLine.from);
    const after = fromLine.text.slice(range.to - fromLine.from);
    if (!before.trim() && !after.trim()) {
      const reduced = stripOneQuoteLevel(parsed.quotePrefix);
      dispatch(state.update({
        changes: { from: fromLine.from, to: fromLine.to, insert: reduced },
        selection: EditorSelection.cursor(fromLine.from + reduced.length),
        scrollIntoView: true,
        userEvent: 'input',
      }));
      return true;
    }
    const insert = `\n${normalizeQuotePrefix(parsed.quotePrefix)}`;
    dispatch(state.update({
      changes: { from: range.from, to: range.to, insert },
      selection: EditorSelection.cursor(range.from + insert.length),
      scrollIntoView: true,
      userEvent: 'input',
    }));
    return true;
  }

  const before = fromLine.text.slice(parsed.prefixLen, range.from - fromLine.from);
  const after = fromLine.text.slice(range.to - fromLine.from);
  const isEmpty = !before.trim() && !after.trim();
  const curCols = indentWidth(parsed.indent);

  if (isEmpty) {
    const changes: ChangeSpec[] = [];
    if (curCols > 0) {
      const parent = findParentList(state, fromLine.number, parsed.quotePrefix, curCols);
      if (parent) {
        const parentCols = indentWidth(parent.indent);
        const parentPrev = findPrevListAtIndent(state, fromLine.number, parsed.quotePrefix, parentCols) ?? parent;
        const replacement = nextMarkerFor(parentPrev, isOrdered(parentPrev) ? parentPrev.num + 1 : undefined);
        changes.push({ from: fromLine.from, to: fromLine.to, insert: replacement });
        if (isOrdered(parentPrev)) {
          collectRenumberChanges(
            state,
            fromLine.number + 1,
            parsed.quotePrefix,
            parentCols,
            parentPrev.delim,
            parentPrev.num + 2,
            changes,
          );
        }
        if (isOrdered(parsed)) {
          collectRenumberChanges(
            state,
            fromLine.number + 1,
            parsed.quotePrefix,
            curCols,
            parsed.delim,
            1,
            changes,
          );
        }
        dispatch(state.update({
          changes,
          selection: EditorSelection.cursor(fromLine.from + replacement.length),
          scrollIntoView: true,
          userEvent: 'input',
        }));
        return true;
      }
    }
    // Top-level empty item (or un-nested indented item): exit list cleanly.
    const insert = parsed.quotePrefix ? normalizeQuotePrefix(parsed.quotePrefix) : '';
    changes.push({ from: fromLine.from, to: fromLine.to, insert });
    dispatch(state.update({
      changes,
      selection: EditorSelection.cursor(fromLine.from + insert.length),
      scrollIntoView: true,
      userEvent: 'input',
    }));
    return true;
  }

  // Non-empty list item: insert next list marker and renumber ordered siblings.
  const nextMarker = nextMarkerFor(parsed);
  const changes: ChangeSpec[] = [{ from: range.from, to: range.to, insert: `\n${nextMarker}` }];
  if (isOrdered(parsed)) {
    collectRenumberChanges(
      state,
      fromLine.number + 1,
      parsed.quotePrefix,
      curCols,
      parsed.delim,
      parsed.num + 2,
      changes,
    );
  }
  dispatch(state.update({
    changes,
    selection: EditorSelection.cursor(range.from + 1 + nextMarker.length),
    scrollIntoView: true,
    userEvent: 'input',
  }));
  return true;
}

/**
 * Smart Backspace at the start of a list item or blockquote:
 * - On an empty task item, clears or outdents cleanly (never leaves stray spaces)
 * - On a non-empty task item at content start, downgrades checkbox to bullet/number
 * - On a bullet or ordered item at content start, outdents if indented else removes marker cleanly
 */
export function handleMarkdownBackspace(target: { state: EditorState; dispatch: (tr: ReturnType<EditorState['update']>) => void }): boolean {
  const { state, dispatch } = target;
  if (state.selection.ranges.length !== 1 || !state.selection.main.empty) return false;
  const pos = state.selection.main.head;
  if (isInBlock(state, pos, RAW_OR_TABLE)) return false;

  const line = state.doc.lineAt(pos);
  const parsed = parseMarkdownLine(line.text);
  if (!parsed) return false;

  const prefixEnd = line.from + parsed.prefixLen;
  if (pos !== prefixEnd) return false;

  if (parsed.kind === 'quote') {
    const reduced = stripOneQuoteLevel(parsed.quotePrefix);
    dispatch(state.update({
      changes: { from: line.from, to: prefixEnd, insert: reduced },
      selection: EditorSelection.cursor(line.from + reduced.length),
      scrollIntoView: true,
      userEvent: 'delete.backward',
    }));
    return true;
  }

  const curCols = indentWidth(parsed.indent);

  // Task item with text: downgrade `- [ ] text` -> `- text` (or `1. [ ] text` -> `1. text`).
  if (isTask(parsed) && parsed.content.trim().length > 0) {
    const quote = parsed.quotePrefix;
    const replacement = parsed.kind === 'ordered-task'
      ? `${quote}${parsed.indent}${parsed.num}${parsed.delim} `
      : `${quote}${parsed.indent}${parsed.bullet} `;
    dispatch(state.update({
      changes: { from: line.from, to: prefixEnd, insert: replacement },
      selection: EditorSelection.cursor(line.from + replacement.length),
      scrollIntoView: true,
      userEvent: 'delete.backward',
    }));
    return true;
  }

  // Indented list item (empty or at content start): outdent one level.
  if (curCols > 0) {
    return outdentListLines(target);
  }

  // Top-level list item at content start: remove the marker completely (no stray spaces).
  const changes: ChangeSpec[] = [
    { from: line.from + parsed.quotePrefix.length, to: prefixEnd, insert: '' },
  ];
  if (isOrdered(parsed)) {
    const prev = findPrevListAtIndent(state, line.number, parsed.quotePrefix, 0);
    const nextStart = isOrdered(prev) && prev.delim === parsed.delim ? prev.num + 1 : 1;
    collectRenumberChanges(
      state,
      line.number + 1,
      parsed.quotePrefix,
      0,
      parsed.delim,
      nextStart,
      changes,
    );
  }
  dispatch(state.update({
    changes,
    selection: EditorSelection.cursor(line.from + parsed.quotePrefix.length),
    scrollIntoView: true,
    userEvent: 'delete.backward',
  }));
  return true;
}

/** Smart Tab on list items: nest cleanly for CommonMark and renumber ordered lists. */
export function indentListLines(target: { state: EditorState; dispatch: (tr: ReturnType<EditorState['update']>) => void }): boolean {
  const { state, dispatch } = target;
  if (completionStatus(state) === 'active') return false;
  if (state.selection.ranges.length !== 1) return false;
  const range = state.selection.main;
  if (isInBlock(state, range.from, RAW_OR_TABLE)) return false;

  const firstLine = state.doc.lineAt(range.from);
  const lastLine = state.doc.lineAt(range.to);
  const parsedFirst = parseMarkdownLine(firstLine.text);
  if (!isList(parsedFirst)) return false;

  // Ensure every non-empty line in a multi-line selection is a list item.
  const lineEntries: Array<{ line: ReturnType<EditorState['doc']['line']>; parsed: ParsedLine }> = [];
  for (let n = firstLine.number; n <= lastLine.number; n += 1) {
    const line = state.doc.line(n);
    if (/^\s*$/.test(line.text)) continue;
    const parsed = parseMarkdownLine(line.text);
    if (!isList(parsed) || parsed.quotePrefix !== parsedFirst.quotePrefix) return false;
    lineEntries.push({ line, parsed });
  }
  if (lineEntries.length === 0) return false;

  const curCols = indentWidth(parsedFirst.indent);
  // Look at the immediately preceding non-empty list item to match its CommonMark content column.
  let step = 2;
  for (let n = firstLine.number - 1; n >= 1; n -= 1) {
    const prevText = state.doc.line(n).text;
    if (/^\s*$/.test(prevText)) break;
    const prev = parseMarkdownLine(prevText);
    if (!isList(prev) || prev.quotePrefix !== parsedFirst.quotePrefix) break;
    const prevCols = indentWidth(prev.indent);
    if (prevCols === curCols) {
      step = Math.max(2, itemContentColumn(prev) - curCols);
      break;
    }
    if (prevCols < curCols) {
      step = 2;
      break;
    }
  }

  const addSpaces = ' '.repeat(step);
  const newCols = curCols + step;
  const changes: ChangeSpec[] = [];

  // Single-line ordered list indent: reset number to continue any nested sibling (else 1)
  // and renumber both the old outer list and the nested list.
  if (lineEntries.length === 1 && isOrdered(parsedFirst)) {
    const prevNested = findPrevListAtIndent(state, firstLine.number, parsedFirst.quotePrefix, newCols);
    const nextNestedNum = isOrdered(prevNested) && prevNested.delim === parsedFirst.delim
      ? prevNested.num + 1
      : 1;
    const oldDigitsFrom = firstLine.from + parsedFirst.quotePrefix.length + parsedFirst.indent.length;
    const oldDigitsTo = oldDigitsFrom + String(parsedFirst.num).length;
    changes.push({ from: firstLine.from + parsedFirst.quotePrefix.length, insert: addSpaces });
    if (nextNestedNum !== parsedFirst.num) {
      changes.push({ from: oldDigitsFrom, to: oldDigitsTo, insert: String(nextNestedNum) });
    }
    // Renumber remaining items at old outer level.
    const prevOuter = findPrevListAtIndent(state, firstLine.number, parsedFirst.quotePrefix, curCols);
    const nextOuterNum = isOrdered(prevOuter) && prevOuter.delim === parsedFirst.delim
      ? prevOuter.num + 1
      : 1;
    collectRenumberChanges(
      state,
      firstLine.number + 1,
      parsedFirst.quotePrefix,
      curCols,
      parsedFirst.delim,
      nextOuterNum,
      changes,
    );
    // Renumber any immediately following nested siblings at the new level.
    collectRenumberChanges(
      state,
      firstLine.number + 1,
      parsedFirst.quotePrefix,
      newCols,
      parsedFirst.delim,
      nextNestedNum + 1,
      changes,
    );
    const delta = addSpaces.length + (String(nextNestedNum).length - String(parsedFirst.num).length);
    const nextAnchor = Math.max(firstLine.from, range.anchor + delta);
    const nextHead = Math.max(firstLine.from, range.head + delta);
    dispatch(state.update({
      changes,
      selection: EditorSelection.range(nextAnchor, nextHead),
      scrollIntoView: true,
      userEvent: 'input.indent',
    }));
    return true;
  }

  for (const { line, parsed } of lineEntries) {
    changes.push({ from: line.from + parsed.quotePrefix.length, insert: addSpaces });
  }
  const changeSet = state.changes(changes);
  dispatch(state.update({
    changes: changeSet,
    selection: range.map(changeSet, 1),
    scrollIntoView: true,
    userEvent: 'input.indent',
  }));
  return true;
}

/** Smart Shift-Tab on list items: outdent cleanly and renumber ordered siblings. */
export function outdentListLines(target: { state: EditorState; dispatch: (tr: ReturnType<EditorState['update']>) => void }): boolean {
  const { state, dispatch } = target;
  if (completionStatus(state) === 'active') return false;
  if (state.selection.ranges.length !== 1) return false;
  const range = state.selection.main;
  if (isInBlock(state, range.from, RAW_OR_TABLE)) return false;

  const firstLine = state.doc.lineAt(range.from);
  const lastLine = state.doc.lineAt(range.to);
  const parsedFirst = parseMarkdownLine(firstLine.text);
  if (!isList(parsedFirst)) return false;

  const lineEntries: Array<{ line: ReturnType<EditorState['doc']['line']>; parsed: ParsedLine }> = [];
  for (let n = firstLine.number; n <= lastLine.number; n += 1) {
    const line = state.doc.line(n);
    if (/^\s*$/.test(line.text)) continue;
    const parsed = parseMarkdownLine(line.text);
    if (!isList(parsed) || parsed.quotePrefix !== parsedFirst.quotePrefix) return false;
    lineEntries.push({ line, parsed });
  }
  if (lineEntries.length === 0) return false;

  const curCols = indentWidth(parsedFirst.indent);
  if (curCols === 0) return true; // Keep focus in editor; already top-level.

  const parent = findParentList(state, firstLine.number, parsedFirst.quotePrefix, curCols);
  const targetIndent = parent ? parent.indent : ' '.repeat(Math.max(0, curCols - 2));
  const targetCols = indentWidth(targetIndent);
  const changes: ChangeSpec[] = [];

  if (lineEntries.length === 1 && isOrdered(parsedFirst)) {
    const prevTarget = findPrevListAtIndent(state, firstLine.number, parsedFirst.quotePrefix, targetCols);
    const nextNum = isOrdered(prevTarget) && prevTarget.delim === parsedFirst.delim
      ? prevTarget.num + 1
      : 1;
    const indentFrom = firstLine.from + parsedFirst.quotePrefix.length;
    const indentTo = indentFrom + parsedFirst.indent.length;
    const digitsTo = indentTo + String(parsedFirst.num).length;
    changes.push({ from: indentFrom, to: digitsTo, insert: `${targetIndent}${nextNum}` });
    collectRenumberChanges(
      state,
      firstLine.number + 1,
      parsedFirst.quotePrefix,
      targetCols,
      parsedFirst.delim,
      nextNum + 1,
      changes,
    );
    collectRenumberChanges(
      state,
      firstLine.number + 1,
      parsedFirst.quotePrefix,
      curCols,
      parsedFirst.delim,
      1,
      changes,
    );
    const oldPrefix = parsedFirst.indent.length + String(parsedFirst.num).length;
    const newPrefix = targetIndent.length + String(nextNum).length;
    const delta = newPrefix - oldPrefix;
    const minPos = indentFrom + targetIndent.length + String(nextNum).length + 2;
    const nextAnchor = Math.max(minPos, range.anchor + delta);
    const nextHead = Math.max(minPos, range.head + delta);
    dispatch(state.update({
      changes,
      selection: EditorSelection.range(nextAnchor, nextHead),
      scrollIntoView: true,
      userEvent: 'input.dedent',
    }));
    return true;
  }

  const removeCols = curCols - targetCols;
  for (const { line, parsed } of lineEntries) {
    const indentFrom = line.from + parsed.quotePrefix.length;
    const nextCols = Math.max(0, indentWidth(parsed.indent) - removeCols);
    changes.push({
      from: indentFrom,
      to: indentFrom + parsed.indent.length,
      insert: ' '.repeat(nextCols),
    });
  }
  const changeSet = state.changes(changes);
  dispatch(state.update({
    changes: changeSet,
    selection: range.map(changeSet, 1),
    scrollIntoView: true,
    userEvent: 'input.dedent',
  }));
  return true;
}

/** Toggle inline Markdown wrap (`**`, `*`, `` ` ``, `~~`, `==`). */
export function toggleInlineWrap(marker: string) {
  return (target: { state: EditorState; dispatch: (tr: ReturnType<EditorState['update']>) => void }): boolean => {
    const { state, dispatch } = target;
    const m = marker.length;
    let handled = false;
    const tr = state.changeByRange((range) => {
      if (isInBlock(state, range.from, RAW_BLOCKS)) return { range };
      handled = true;
      const before = state.sliceDoc(Math.max(0, range.from - m), range.from);
      const after = state.sliceDoc(range.to, Math.min(state.doc.length, range.to + m));
      // Avoid unwrapping `**` when toggling single `*`.
      const isDoubleStarCollision = marker === '*'
        && state.sliceDoc(Math.max(0, range.from - 2), range.from) === '**'
        && state.sliceDoc(range.to, Math.min(state.doc.length, range.to + 2)) === '**'
        && state.sliceDoc(Math.max(0, range.from - 3), range.from) !== '***';
      if (before === marker && after === marker && !isDoubleStarCollision) {
        return {
          changes: [
            { from: range.from - m, to: range.from, insert: '' },
            { from: range.to, to: range.to + m, insert: '' },
          ],
          range: EditorSelection.range(range.from - m, range.to - m),
        };
      }
      const selected = state.sliceDoc(range.from, range.to);
      if (selected.length >= 2 * m && selected.startsWith(marker) && selected.endsWith(marker)) {
        const inner = selected.slice(m, -m);
        return {
          changes: { from: range.from, to: range.to, insert: inner },
          range: EditorSelection.range(range.from, range.from + inner.length),
        };
      }
      if (range.empty) {
        return {
          changes: { from: range.from, to: range.to, insert: marker + marker },
          range: EditorSelection.cursor(range.from + m),
        };
      }
      return {
        changes: { from: range.from, to: range.to, insert: marker + selected + marker },
        range: EditorSelection.range(range.from + m, range.to + m),
      };
    });
    if (!handled) return false;
    dispatch(state.update(tr, { scrollIntoView: true, userEvent: 'input' }));
    return true;
  };
}

/** Insert or wrap selection as a Markdown link `[label](url)` (Mod-k). */
export function insertMarkdownLink(target: { state: EditorState; dispatch: (tr: ReturnType<EditorState['update']>) => void }): boolean {
  const { state, dispatch } = target;
  if (isInBlock(state, state.selection.main.from, RAW_BLOCKS)) return false;
  const tr = state.changeByRange((range) => {
    const selected = state.sliceDoc(range.from, range.to);
    if (/^https?:\/\/\S+$/i.test(selected)) {
      return {
        changes: { from: range.from, to: range.to, insert: `[](${selected})` },
        range: EditorSelection.cursor(range.from + 1),
      };
    }
    if (!range.empty) {
      return {
        changes: { from: range.from, to: range.to, insert: `[${selected}]()` },
        range: EditorSelection.cursor(range.from + selected.length + 3),
      };
    }
    return {
      changes: { from: range.from, to: range.to, insert: '[]()' },
      range: EditorSelection.cursor(range.from + 1),
    };
  });
  dispatch(state.update(tr, { scrollIntoView: true, userEvent: 'input' }));
  return true;
}

/** Toggle task checkbox on the current line(s) (Mod-Enter): plain/bullet -> `- [ ]`, open -> `[x]`, checked -> `[ ]`. */
export function toggleTaskCheckboxLine(target: { state: EditorState; dispatch: (tr: ReturnType<EditorState['update']>) => void }): boolean {
  const { state, dispatch } = target;
  const range = state.selection.main;
  if (isInBlock(state, range.from, RAW_BLOCKS)) return false;
  const first = state.doc.lineAt(range.from);
  const last = state.doc.lineAt(range.to);
  const changes: ChangeSpec[] = [];
  let headDelta = 0;
  let anchorDelta = 0;

  for (let n = first.number; n <= last.number; n += 1) {
    const line = state.doc.line(n);
    const parsed = parseMarkdownLine(line.text);
    let from: number;
    let to: number;
    let insert: string;

    if (parsed && (parsed.kind === 'unordered-task' || parsed.kind === 'ordered-task')) {
      const boxStart = line.from + parsed.quotePrefix.length + parsed.indent.length + parsed.marker.length - 3;
      const nextState = parsed.taskState === ' ' || parsed.taskState === '/' ? 'x' : ' ';
      from = boxStart;
      to = boxStart + 3;
      insert = `[${nextState}]`;
    } else if (parsed && (parsed.kind === 'unordered' || parsed.kind === 'ordered')) {
      from = line.from + parsed.prefixLen;
      to = from;
      insert = '[ ] ';
    } else if (parsed && parsed.kind === 'quote') {
      from = line.from + parsed.prefixLen;
      to = from;
      insert = '- [ ] ';
    } else {
      const lead = /^[ \t]*/.exec(line.text)![0].length;
      from = line.from + lead;
      to = from;
      insert = '- [ ] ';
    }

    changes.push({ from, to, insert });
    const delta = insert.length - (to - from);
    if (n === state.doc.lineAt(range.head).number && range.head >= from) headDelta = delta;
    if (n === state.doc.lineAt(range.anchor).number && range.anchor >= from) anchorDelta = delta;
  }

  const changeSet = state.changes(changes);
  const nextAnchor = first.number === last.number
    ? Math.max(0, Math.min(changeSet.newLength, range.anchor + anchorDelta))
    : changeSet.mapPos(range.anchor, 1);
  const nextHead = first.number === last.number
    ? Math.max(0, Math.min(changeSet.newLength, range.head + headDelta))
    : changeSet.mapPos(range.head, 1);

  dispatch(state.update({
    changes: changeSet,
    selection: EditorSelection.range(nextAnchor, nextHead),
    scrollIntoView: true,
    userEvent: 'input',
  }));
  return true;
}

const SELECTION_WRAP_PAIRS: Record<string, string> = {
  '*': '*',
  '_': '_',
  '~': '~',
  '=': '=',
  '`': '`',
  '[': ']',
  '(': ')',
};

const START_CHECKBOX_SHORTCUT = /^([ \t]*(?:>[ \t]?)*)\[([ xX/-]?)\]$/;
const BULLET_EMPTY_BRACKETS = /^([ \t]*(?:>[ \t]?)*(?:[-*+]|\d+[.)])[ \t]+)\[\]$/;
const BLOCK_MARKER_PREFIX = /^[ \t]*(?:>[ \t]?)*(?:#{1,6}|>|[-*+]|\d+[.)]|(?:[-*+]|\d+[.)])[ \t]+\[[ xX/-]\])$/;

/**
 * Input handler for:
 * 1. Notion/AFFiNE checklist shortcut: `[] ` or `[x] ` at line start -> `- [ ] ` / `- [x] `
 * 2. Bullet + empty brackets: `- [] ` or `1. [] ` -> `- [ ] ` / `1. [ ] `
 * 3. WebKit NBSP normalization after Markdown block/list markers
 * 4. Selection wrapping when typing `*`, `_`, `~`, `=`, `` ` ``, `[`, `(`
 */
export function handleMarkdownInput(view: EditorView, from: number, to: number, text: string): boolean {
  const { state } = view;
  if (isInBlock(state, from, RAW_BLOCKS)) return false;

  // Selection wrapping (single-line selection only).
  if (from < to && text.length === 1 && Object.prototype.hasOwnProperty.call(SELECTION_WRAP_PAIRS, text)) {
    const selected = state.sliceDoc(from, to);
    if (!selected.includes('\n')) {
      const close = SELECTION_WRAP_PAIRS[text];
      view.dispatch({
        changes: { from, to, insert: `${text}${selected}${close}` },
        selection: EditorSelection.range(from + 1, to + 1),
        scrollIntoView: true,
        userEvent: 'input',
      });
      return true;
    }
  }

  // Smooth checklist expansion on space (and WebKit NBSP normalization after Markdown markers).
  if (from === to && (text === ' ' || text === '\u00a0')) {
    const line = state.doc.lineAt(from);
    const before = line.text.slice(0, from - line.from);
    const startMatch = START_CHECKBOX_SHORTCUT.exec(before);
    if (startMatch) {
      const prefix = startMatch[1];
      const boxChar = startMatch[2] || ' ';
      const replaceFrom = line.from + prefix.length;
      const insert = `- [${boxChar}] `;
      view.dispatch({
        changes: { from: replaceFrom, to: from, insert },
        selection: EditorSelection.cursor(replaceFrom + insert.length),
        scrollIntoView: true,
        userEvent: 'input',
      });
      return true;
    }
    const bulletEmpty = BULLET_EMPTY_BRACKETS.exec(before);
    if (bulletEmpty) {
      const replaceFrom = line.from + bulletEmpty[1].length;
      const insert = '[ ] ';
      view.dispatch({
        changes: { from: replaceFrom, to: from, insert },
        selection: EditorSelection.cursor(replaceFrom + insert.length),
        scrollIntoView: true,
        userEvent: 'input',
      });
      return true;
    }
    if (text === '\u00a0' && BLOCK_MARKER_PREFIX.test(before)) {
      view.dispatch({
        changes: { from, to, insert: ' ' },
        selection: EditorSelection.cursor(from + 1),
        scrollIntoView: true,
        userEvent: 'input',
      });
      return true;
    }
  }

  return false;
}

/** Complete Markdown editing ergonomics bundle for LivePreviewEditor. */
export const markdownEditing: Extension = [
  // Omit single-quote auto-closing so English contractions ("don't") stay natural;
  // include backtick so inline code pairs smoothly.
  EditorState.languageData.of(() => [{ closeBrackets: { brackets: ['(', '[', '{', '`', '"'] } }]),
  closeBrackets(),
  EditorView.inputHandler.of(handleMarkdownInput),
  Prec.high(keymap.of([
    ...closeBracketsKeymap,
    { key: 'Enter', run: handleMarkdownEnter },
    { key: 'Backspace', run: handleMarkdownBackspace },
    { key: 'Tab', run: indentListLines },
    { key: 'Shift-Tab', run: outdentListLines },
    { key: 'Mod-b', run: toggleInlineWrap('**') },
    { key: 'Mod-i', run: toggleInlineWrap('*') },
    { key: 'Mod-e', run: toggleInlineWrap('`') },
    { key: 'Mod-Shift-x', run: toggleInlineWrap('~~') },
    { key: 'Mod-Shift-h', run: toggleInlineWrap('==') },
    { key: 'Mod-k', run: insertMarkdownLink },
    { key: 'Mod-Enter', run: toggleTaskCheckboxLine },
  ])),
];
