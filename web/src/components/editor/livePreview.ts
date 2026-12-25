import { Decoration, EditorView, ViewPlugin, WidgetType } from '@codemirror/view';
import type { DecorationSet, ViewUpdate } from '@codemirror/view';
import { EditorSelection, EditorState, Facet, StateField } from '@codemirror/state';
import type { Range } from '@codemirror/state';
import { syntaxTree } from '@codemirror/language';
import type { SyntaxNode } from '@lezer/common';

import { CALLOUT_LINE, calloutOf } from '@/lib/callouts';
import {
  parseGfmTable,
  tableCellOffset,
  tokenizeCell,
  type InlineToken,
  type ParsedTable,
} from './gfmTable';

/** Editor-level callbacks the host app provides (wikilink navigation). */
export interface LivePreviewConfig {
  onWikilink?: (target: string) => void;
  /** Resolve a local attachment (relative path or `![[name]]`) to a displayable URL. */
  loadImage?: (src: string) => Promise<string>;
}

const REMOTE_IMAGE = /^(https?:|data:|blob:)/i;
const IMAGE_EXTENSION = /\.(png|jpe?g|gif|webp|svg|bmp|avif|ico|tiff?)$/i;

export const livePreviewConfig = Facet.define<LivePreviewConfig, LivePreviewConfig>({
  combine: (values) => values[0] ?? {},
});

// ── Widgets ──────────────────────────────────────────────────────────

class BulletWidget extends WidgetType {
  toDOM() {
    const span = document.createElement('span');
    span.className = 'cm-lp-bullet';
    span.setAttribute('aria-hidden', 'true');
    return span;
  }
  eq() { return true; }
}

type CheckboxVisualState = 'todo' | 'done' | 'doing' | 'cancelled';

function taskStateOf(marker: string): CheckboxVisualState {
  if (/x/i.test(marker)) return 'done';
  if (marker.includes('/')) return 'doing';
  if (marker.includes('-')) return 'cancelled';
  return 'todo';
}

class CheckboxWidget extends WidgetType {
  visual: CheckboxVisualState;
  constructor(visual: CheckboxVisualState) { super(); this.visual = visual; }
  toDOM() {
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.checked = this.visual === 'done' || this.visual === 'cancelled';
    box.className = 'cm-lp-checkbox';
    if (this.visual !== 'todo' && this.visual !== 'done') {
      box.dataset.taskState = this.visual;
    }
    return box;
  }
  eq(other: CheckboxWidget) { return other.visual === this.visual; }
  ignoreEvent() { return false; }
}

/** A callout's icon, the same mask the reader draws (index.css, ".callout-icon"). */
class CalloutIconWidget extends WidgetType {
  icon: string;
  constructor(icon: string) { super(); this.icon = icon; }
  toDOM() {
    const span = document.createElement('span');
    span.className = 'callout-icon cm-lp-callout-icon';
    span.dataset.icon = this.icon;
    span.setAttribute('aria-hidden', 'true');
    return span;
  }
  eq(other: CalloutIconWidget) { return other.icon === this.icon; }
}

/** A callout written without a title shows its type ("Tip"), as the reader does. */
class CalloutTitleWidget extends WidgetType {
  title: string;
  constructor(title: string) { super(); this.title = title; }
  toDOM() {
    const span = document.createElement('span');
    span.className = 'callout-title cm-lp-callout-title';
    span.textContent = this.title;
    return span;
  }
  eq(other: CalloutTitleWidget) { return other.title === this.title; }
}

class HrWidget extends WidgetType {
  toDOM() {
    const div = document.createElement('div');
    div.className = 'cm-lp-hr';
    return div;
  }
  eq() { return true; }
}

class ImageWidget extends WidgetType {
  src: string;
  alt: string;
  constructor(src: string, alt: string) { super(); this.src = src; this.alt = alt; }
  toDOM(view: EditorView) {
    const img = document.createElement('img');
    img.alt = this.alt;
    img.className = 'cm-lp-image';
    const loadImage = view.state.facet(livePreviewConfig).loadImage;
    if (REMOTE_IMAGE.test(this.src) || !loadImage) {
      img.src = this.src;
    } else {
      img.dataset.lpPending = 'true';
      loadImage(this.src).then(
        (url) => { img.src = url; delete img.dataset.lpPending; },
        () => { img.alt = `Attachment not found: ${this.src}`; img.dataset.lpMissing = 'true'; },
      );
    }
    return img;
  }
  eq(other: ImageWidget) { return other.src === this.src && other.alt === this.alt; }
}

function appendInlineTokens(parent: HTMLElement, tokens: InlineToken[]) {
  for (const token of tokens) {
    switch (token.kind) {
      case 'text':
        parent.appendChild(document.createTextNode(token.text));
        break;
      case 'code': {
        const code = document.createElement('code');
        code.textContent = token.text;
        parent.appendChild(code);
        break;
      }
      case 'strong': {
        const strong = document.createElement('strong');
        appendInlineTokens(strong, token.children);
        parent.appendChild(strong);
        break;
      }
      case 'em': {
        const em = document.createElement('em');
        appendInlineTokens(em, token.children);
        parent.appendChild(em);
        break;
      }
      case 'del': {
        const del = document.createElement('del');
        appendInlineTokens(del, token.children);
        parent.appendChild(del);
        break;
      }
      case 'wikilink': {
        const a = document.createElement('a');
        a.className = 'wikilink cm-lp-wikilink';
        a.dataset.lpWikilink = token.target;
        a.textContent = token.label;
        parent.appendChild(a);
        break;
      }
      case 'link': {
        const a = document.createElement('a');
        a.className = 'cm-lp-link';
        if (/^https?:\/\//i.test(token.href)) {
          a.href = token.href;
          a.dataset.lpHref = token.href;
        }
        a.textContent = token.label;
        parent.appendChild(a);
        break;
      }
    }
  }
}

/** Rendered GFM table when the caret is outside the table; clicking a cell reveals source there. */
class TableWidget extends WidgetType {
  raw: string;
  parsed: ParsedTable;
  tight: boolean;
  constructor(raw: string, parsed: ParsedTable, tight: boolean) {
    super();
    this.raw = raw;
    this.parsed = parsed;
    this.tight = tight;
  }
  toDOM(view: EditorView) {
    const wrap = document.createElement('div');
    wrap.className = this.tight ? 'cm-lp-table-widget prose cm-lp-tight' : 'cm-lp-table-widget prose';

    const table = document.createElement('table');
    const thead = document.createElement('thead');
    const headRow = document.createElement('tr');
    this.parsed.headers.forEach((cell, col) => {
      const th = document.createElement('th');
      th.dataset.tableSection = 'head';
      th.dataset.tableRow = '0';
      th.dataset.tableCol = String(col);
      const align = this.parsed.alignments[col];
      if (align) th.style.textAlign = align;
      appendInlineTokens(th, tokenizeCell(cell));
      headRow.appendChild(th);
    });
    thead.appendChild(headRow);
    table.appendChild(thead);

    if (this.parsed.rows.length > 0) {
      const tbody = document.createElement('tbody');
      this.parsed.rows.forEach((row, rowIndex) => {
        const tr = document.createElement('tr');
        row.forEach((cell, col) => {
          const td = document.createElement('td');
          td.dataset.tableSection = 'body';
          td.dataset.tableRow = String(rowIndex);
          td.dataset.tableCol = String(col);
          const align = this.parsed.alignments[col];
          if (align) td.style.textAlign = align;
          appendInlineTokens(td, tokenizeCell(cell));
          tr.appendChild(td);
        });
        tbody.appendChild(tr);
      });
      table.appendChild(tbody);
    }

    wrap.appendChild(table);
    wrap.addEventListener('mousedown', (event) => {
      if (event.button !== 0) return;
      const target = event.target as HTMLElement | null;
      const link = target?.closest('.cm-lp-link[data-lp-href]') as HTMLElement | null;
      if (link) {
        event.preventDefault();
        event.stopPropagation();
        const href = link.getAttribute('data-lp-href')!;
        if (/^https?:\/\//i.test(href)) window.open(href, '_blank', 'noopener');
        return;
      }
      const wiki = target?.closest('.cm-lp-wikilink[data-lp-wikilink]') as HTMLElement | null;
      if (wiki) {
        event.preventDefault();
        event.stopPropagation();
        view.state.facet(livePreviewConfig).onWikilink?.(wiki.getAttribute('data-lp-wikilink')!);
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      const basePos = view.posAtDOM(wrap);
      const cell = target?.closest('th, td') as HTMLElement | null;
      const rel = cell
        ? tableCellOffset(
          this.raw,
          cell.dataset.tableSection === 'head' ? 'head' : 'body',
          Number(cell.dataset.tableRow ?? 0),
          Number(cell.dataset.tableCol ?? 0),
        )
        : 0;
      const anchor = Math.max(0, Math.min(basePos + rel, view.state.doc.length));
      view.focus();
      view.dispatch({ selection: { anchor } });
    });
    return wrap;
  }
  eq(other: TableWidget) { return other.raw === this.raw && other.tight === this.tight; }
  ignoreEvent() { return true; }
}

// ── Decoration builder ───────────────────────────────────────────────

const hide = Decoration.replace({});
const LIST = new Set(['BulletList', 'OrderedList']);
const NO_GAPS = new Set(['FencedCode', 'CodeBlock', 'Frontmatter', 'Table', 'HTMLBlock']);
/** Blocks after which plain text on the next line starts a new tight block. */
const BLOCK_ENDS_BEFORE_TEXT = new Set([
  'ATXHeading1', 'ATXHeading2', 'ATXHeading3', 'ATXHeading4', 'ATXHeading5', 'ATXHeading6',
  'SetextHeading1', 'SetextHeading2', 'HorizontalRule',
  'FencedCode', 'CodeBlock', 'Frontmatter', 'Table', 'HTMLBlock',
]);

interface Built {
  decorations: DecorationSet;
  /** List markers the caret steps over and Backspace removes whole. */
  atomic: DecorationSet;
}

// A pointer can place the caret in paragraph spacing without opening a new
// row. Remember that gap across redraws so text and table decorations agree.
const clickedGap = StateField.define<number | null>({
  create: () => null,
  update(previous, tr) {
    if (tr.docChanged) return null;
    if (!tr.selection) return previous;
    if (!tr.isUserEvent('select.pointer') || !tr.selection.main.empty) return null;
    const line = tr.newDoc.lineAt(tr.selection.main.head);
    if (line.number === 1 || line.number === tr.newDoc.lines || line.text.trim()) return null;
    // Reclicking an already active typing line must not shrink it either.
    const caret = tr.startState.selection.main;
    if (caret.empty && caret.head >= line.from && caret.head <= line.to) return previous;
    return line.number;
  },
});

/**
 * The editor draws a page the way the reader does (see the `--doc-*` tokens in
 * index.css): block markers never appear or move with the caret, a blank line
 * is the reader's gap between blocks, and list items hang at the same indent.
 */
function buildDecorations(view: EditorView): Built {
  const decos: Range<Decoration>[] = [];
  const atomic: Range<Decoration>[] = [];
  const skipInline: Array<[number, number]> = [];
  const extTaskMarkers = new Set<number>();
  const { state } = view;
  const doc = state.doc;
  const tree = syntaxTree(state);

  const markSkip = (a: number, b: number) => {
    if (b > a) skipInline.push([a, b]);
  };
  const overlapsSkip = (a: number, b: number) => skipInline.some(([s, e]) => a < e && b > s);

  /** True when a selection endpoint or range touches [from, to]. */
  const reveal = (from: number, to: number) =>
    state.selection.ranges.some((r) => r.from <= to && r.to >= from);
  /** True only when the caret sits strictly inside (from, to) or a selection crosses it. */
  const revealStrict = (from: number, to: number) =>
    state.selection.ranges.some((r) => (r.empty ? r.from > from && r.from < to : r.from < to && r.to > from));
  /** Reveal across the whole line(s) the range sits on (for block markup). */
  const revealLine = (from: number, to: number) =>
    reveal(doc.lineAt(from).from, doc.lineAt(Math.min(to, doc.length)).to);

  const decoratedLines = new Set<string>();
  const lineDeco = (pos: number, className: string) => {
    const line = doc.lineAt(pos);
    const key = `${line.from}:${className}`;
    if (decoratedLines.has(key)) return;
    decoratedLines.add(key);
    decos.push(Decoration.line({ class: className }).range(line.from));
  };
  const eachLine = (from: number, to: number, fn: (lineFrom: number, first: boolean, last: boolean) => void) => {
    let pos = from;
    while (pos <= to) {
      const line = doc.lineAt(pos);
      fn(line.from, line.from <= from, line.to >= to);
      if (line.to >= to) break;
      pos = line.to + 1;
    }
  };
  const withSpace = (to: number) => (to < doc.length && state.sliceDoc(to, to + 1) === ' ' ? to + 1 : to);
  /** Hide a mark, swallowing one following space (e.g. `# `, `> `). */
  const hideMark = (from: number, to: number) => { decos.push(hide.range(from, withSpace(to))); };
  const hideMarker = (from: number, to: number) => {
    if (to <= from) return;
    decos.push(hide.range(from, to));
    atomic.push(hide.range(from, to));
  };
  const hideChildMarks = (node: SyntaxNode, markName: string) => {
    for (let child = node.firstChild; child; child = child.nextSibling) {
      if (child.name === markName) decos.push(hide.range(child.from, child.to));
    }
  };
  const inside = (node: SyntaxNode | null, names: Set<string>) => {
    for (let at = node; at; at = at.parent) if (names.has(at.name)) return true;
    return false;
  };

  // Give keyboard-activated empty lines their typing height up front so the
  // caret and surrounding blocks stay steady on the first key or Backspace.
  const topBlocks: SyntaxNode[] = [];
  const blockEndByLine = new Map<number, SyntaxNode>();
  for (let block = tree.topNode.firstChild; block; block = block.nextSibling) {
    topBlocks.push(block);
    blockEndByLine.set(doc.lineAt(block.to).number, block);
  }

  const activeEmptyLines = new Set<number>();
  const activeEmptyTopLevel = new Set<number>();
  let firstActiveEmptyTopLevel = Infinity;
  for (const range of state.selection.ranges) {
    if (!range.empty) continue;
    const line = doc.lineAt(range.from);
    if (line.to < range.to || line.number === state.field(clickedGap)) continue;
    const isEmptyLine = /^\s*$/.test(line.text);
    const indent = /^\s*/.exec(line.text)![0].length;
    const at = tree.resolveInner(line.from + indent, 1);
    const isBlankQuote = !isEmptyLine && /^\s*(>\s*)+$/.test(line.text) && inside(at, new Set(['Blockquote']));
    if ((isEmptyLine || isBlankQuote) && !inside(at, NO_GAPS)) {
      activeEmptyLines.add(line.number);
      if (isEmptyLine) {
        activeEmptyTopLevel.add(line.number);
        if (line.number < firstActiveEmptyTopLevel) firstActiveEmptyTopLevel = line.number;
      }
    }
  }

  // Gaps between top-level blocks: the first block has none above it; a block
  // written on the line right under the previous one gets the reader's gap.
  // When an active empty line sits immediately above a non-paragraph block,
  // reserve that block's tight gap now so typing on the empty line does not
  // shift the block below.
  let previous: SyntaxNode | null = null;
  for (const block of topBlocks) {
    const startLine = doc.lineAt(block.from).number;
    const tightAfterBlock = previous !== null && startLine === doc.lineAt(previous.to).number + 1;
    const tightAfterActiveEmpty = activeEmptyTopLevel.has(startLine - 1) && block.name !== 'Paragraph';
    if (!previous && firstActiveEmptyTopLevel > startLine) {
      lineDeco(block.from, 'cm-lp-first');
    } else if (tightAfterBlock || tightAfterActiveEmpty) {
      lineDeco(block.from, 'cm-lp-tight');
    }
    previous = block;
  }

  // Trailing empty lines at EOF sit below every content line (and below any
  // active empty typing line). Markdown readers ignore trailing newlines;
  // collapsing inactive trailing blank lines keeps the editor's bottom edge
  // aligned with the reader (preventing layout shift below inline journals)
  // while leaving the real line intact for ArrowDown and focusEnd.
  let trailingBlankFrom = doc.lines + 1;
  if (doc.lines > 1) {
    let n = doc.lines;
    while (n > 1 && /^\s*$/.test(doc.line(n).text) && !activeEmptyLines.has(n)) {
      trailingBlankFrom = n;
      n--;
    }
    if (n === 1 && /^\s*$/.test(doc.line(1).text) && !activeEmptyLines.has(1)) {
      trailingBlankFrom = doc.lines + 1;
    }
  }

  for (const { from, to } of view.visibleRanges) {
    // Blank lines, and list items hanging at their indent.
    for (let pos = from; pos <= to;) {
      const line = doc.lineAt(pos);
      const text = line.text;
      const indent = /^\s*/.exec(text)![0].length;
      const at = tree.resolveInner(line.from + indent, 1);
      const isEmptyLine = /^\s*$/.test(text);
      const isBlankQuote = !isEmptyLine && /^\s*(>\s*)+$/.test(text) && inside(at, new Set(['Blockquote']));
      if (isEmptyLine || isBlankQuote) {
        if (!inside(at, NO_GAPS)) {
          if (activeEmptyLines.has(line.number)) {
            if (isEmptyLine) {
              const prevBlock = blockEndByLine.get(line.number - 1);
              if (prevBlock && BLOCK_ENDS_BEFORE_TEXT.has(prevBlock.name)) {
                lineDeco(line.from, 'cm-lp-tight');
              }
            }
          } else if (isEmptyLine && line.number >= trailingBlankFrom) {
            lineDeco(line.from, 'cm-lp-blank-tail');
          } else {
            lineDeco(line.from, 'cm-lp-blank');
          }
        }
      } else if (!inside(at, NO_GAPS)) {
        let item: SyntaxNode | null = null;
        let depth = -1;
        for (let node: SyntaxNode | null = at; node; node = node.parent) {
          if (!item && node.name === 'ListItem') item = node;
          if (item && LIST.has(node.name)) depth++;
        }
        if (item) {
          const first = item.from >= line.from && item.from <= line.to;
          const style = `padding-left: calc(var(--doc-indent) * ${depth + 1})`
            + (first ? '; text-indent: calc(var(--doc-indent) * -1)' : '');
          decos.push(Decoration.line({ attributes: { style } }).range(line.from));
          hideMarker(line.from, first ? item.from : line.from + indent);
        }
      }
      if (line.to >= to) break;
      pos = line.to + 1;
    }

    tree.iterate({
      from, to,
      enter: (nodeRef) => {
        const name = nodeRef.name;
        const nFrom = nodeRef.from;
        const nTo = nodeRef.to;

        // Headings: size the whole line; `# ` hides, or moves to the margin
        // while the caret is on the heading.
        const headingLevel = name.startsWith('ATXHeading') ? Number(name.slice(10)) : 0;
        if (headingLevel) {
          lineDeco(nFrom, `cm-lp-h${headingLevel}`);
          const mark = nodeRef.node.getChild('HeaderMark');
          if (mark && mark.from === doc.lineAt(nFrom).from) {
            markSkip(mark.from, withSpace(mark.to));
            if (revealLine(nFrom, nTo)) decos.push(Decoration.mark({ class: 'cm-lp-hmark' }).range(mark.from, withSpace(mark.to)));
            else hideMark(mark.from, mark.to);
          }
          return;
        }
        if (name === 'SetextHeading1' || name === 'SetextHeading2') {
          lineDeco(nFrom, name === 'SetextHeading1' ? 'cm-lp-h1' : 'cm-lp-h2');
          return;
        }

        switch (name) {
          case 'Emphasis':
          case 'StrongEmphasis':
            if (!reveal(nFrom, nTo)) hideChildMarks(nodeRef.node, 'EmphasisMark');
            return;

          case 'Strikethrough':
            if (!reveal(nFrom, nTo)) hideChildMarks(nodeRef.node, 'StrikethroughMark');
            return;

          case 'InlineCode':
            markSkip(nFrom, nTo);
            if (!reveal(nFrom, nTo)) hideChildMarks(nodeRef.node, 'CodeMark');
            return;

          case 'Link': {
            if (extTaskMarkers.has(nFrom)) return false;
            const node = nodeRef.node;
            const url = node.getChild('URL');
            if (!url && /^\[(?:assignee|assigned-by)::[ \t]*@[a-z0-9][a-z0-9_-]{0,38}\]$/i.test(state.sliceDoc(nFrom, nTo))) {
              return false;
            }
            markSkip(nFrom, nTo);
            if (reveal(nFrom, nTo)) return;
            // `[!tip]` opening a callout is not a link (see Blockquote).
            if (state.sliceDoc(nFrom, nFrom + 2) === '[!' && inside(nodeRef.node, new Set(['Blockquote']))) return false;
            const marks = node.getChildren('LinkMark');
            // `[text](url)` → keep `text`, hide the brackets and the URL tail.
            if (marks.length >= 2) {
              const textFrom = marks[0].to;
              const textTo = marks[1].from;
              decos.push(hide.range(nFrom, textFrom));
              decos.push(hide.range(textTo, nTo));
              if (textTo > textFrom) {
                decos.push(Decoration.mark({
                  class: 'cm-lp-link',
                  attributes: url ? { 'data-lp-href': state.sliceDoc(url.from, url.to) } : {},
                }).range(textFrom, textTo));
              }
            }
            return false;
          }

          case 'Image': {
            markSkip(nFrom, nTo);
            if (revealLine(nFrom, nTo)) return;
            const node = nodeRef.node;
            const url = node.getChild('URL');
            if (url) {
              const marks = node.getChildren('LinkMark');
              const alt = marks.length >= 2 ? state.sliceDoc(marks[0].to, marks[1].from) : '';
              decos.push(Decoration.replace({
                widget: new ImageWidget(state.sliceDoc(url.from, url.to), alt),
              }).range(nFrom, nTo));
            }
            return false;
          }

          case 'WikiLink': {
            const embedded = nFrom > 0 && state.sliceDoc(nFrom - 1, nFrom) === '!';
            markSkip(embedded ? nFrom - 1 : nFrom, nTo);
            if (reveal(embedded ? nFrom - 1 : nFrom, nTo)) return;
            const inner = state.sliceDoc(nFrom + 2, nTo - 2);
            const pipe = inner.indexOf('|');
            const target = (pipe >= 0 ? inner.slice(0, pipe) : inner).trim();
            const page = target.split('#')[0].trim();
            if (embedded && IMAGE_EXTENSION.test(page)) {
              const alias = pipe >= 0 ? inner.slice(pipe + 1).trim() : '';
              decos.push(Decoration.replace({
                widget: new ImageWidget(page, /^\d+(x\d+)?$/.test(alias) ? '' : alias),
              }).range(nFrom - 1, nTo));
              return false;
            }
            if (embedded) decos.push(hide.range(nFrom - 1, nFrom));
            // Hide `[[` plus, for aliased links, the `target|` part.
            decos.push(hide.range(nFrom, nFrom + 2 + (pipe >= 0 ? pipe + 1 : 0)));
            decos.push(hide.range(nTo - 2, nTo));
            const textFrom = nFrom + 2 + (pipe >= 0 ? pipe + 1 : 0);
            if (nTo - 2 > textFrom) {
              const isCardLink = !embedded && target.toLowerCase() === 'card';
              decos.push(Decoration.mark({
                class: isCardLink ? 'cm-lp-wikilink cm-lp-card-tag' : 'cm-lp-wikilink',
                attributes: { 'data-lp-wikilink': target },
              }).range(textFrom, nTo - 2));
            }
            return false;
          }

          case 'Blockquote': {
            eachLine(nFrom, nTo, (lineFrom) => lineDeco(lineFrom, 'cm-lp-quote'));
            // A callout (`> [!tip] Title`): coloured rule, then the reader's
            // icon and bold title; `[!tip]` shows again while the caret is on it.
            const first = doc.lineAt(nFrom);
            const callout = CALLOUT_LINE.exec(first.text);
            if (callout) {
              const { icon, family } = calloutOf(callout[3]);
              eachLine(nFrom, nTo, (lineFrom) => lineDeco(lineFrom, `cm-lp-callout-${family}`));
              const markFrom = first.from + callout[1].length;
              const markTo = withSpace(markFrom + callout[2].length);
              if (revealLine(first.from, first.to)) {
                decos.push(Decoration.mark({ class: 'cm-lp-callout-mark' }).range(markFrom, markTo));
              } else {
                decos.push(Decoration.replace({ widget: new CalloutIconWidget(icon) }).range(markFrom, markTo));
              }
              if (first.to > markTo) decos.push(Decoration.mark({ class: 'callout-title cm-lp-callout-title' }).range(markTo, first.to));
              else decos.push(Decoration.widget({ widget: new CalloutTitleWidget(calloutOf(callout[3]).title), side: 1 }).range(first.to));
            }
            return;
          }

          case 'QuoteMark':
            hideMark(nFrom, nTo);
            return;

          case 'ListMark': {
            const text = state.sliceDoc(nFrom, nTo);
            const end = withSpace(nTo);
            const hasSpace = end > nTo;
            const line = doc.lineAt(nFrom);
            const afterMark = state.sliceDoc(end, line.to);
            const isGfmTask = state.sliceDoc(end, end + 1) === '[' && nodeRef.node.nextSibling?.name === 'Task';
            const extTask = !isGfmTask ? /^\[([ xX/-])\][ \t]/.exec(afterMark) : null;
            markSkip(nFrom, end);
            if (/^[-*+]$/.test(text)) {
              // A task's checkbox stands in for its bullet.
              if (isGfmTask || extTask) {
                hideMarker(nFrom, end);
                if (extTask) {
                  const boxEnd = end + extTask[0].length;
                  const visual = taskStateOf(extTask[0]);
                  extTaskMarkers.add(end);
                  markSkip(end, boxEnd);
                  decos.push(Decoration.replace({ widget: new CheckboxWidget(visual) }).range(end, boxEnd));
                  atomic.push(hide.range(end, boxEnd));
                  if (visual === 'cancelled' && line.to > boxEnd) {
                    decos.push(Decoration.mark({ class: 'cm-lp-task-cancelled' }).range(boxEnd, line.to));
                  }
                }
              } else {
                // While typing `-` / `- ` on a fresh item or an in-progress `- [` / `- []` / `- [ ]`
                // task prefix, keep the raw marker visible so `- [ ] ` turns directly into a
                // checkbox without flashing a bullet dot in between.
                const listItem = nodeRef.node.parent;
                const hasListSiblings = Boolean(listItem?.prevSibling || listItem?.nextSibling);
                const typingTaskPrefix = /^\[[ xX/-]?\]?$/.test(afterMark);
                const typingFreshBullet = !hasSpace || (afterMark === '' && !hasListSiblings);
                if (revealLine(line.from, line.to) && (typingTaskPrefix || typingFreshBullet)) {
                  decos.push(Decoration.mark({ class: 'cm-lp-raw-mark' }).range(nFrom, end));
                } else {
                  decos.push(Decoration.replace({ widget: new BulletWidget() }).range(nFrom, end));
                  atomic.push(hide.range(nFrom, end));
                }
              }
            } else if (!hasSpace && revealLine(line.from, line.to)) {
              // Keep `1.` inline until a trailing space exists: WebKit turns a
              // space typed at the end of an `inline-block` span into U+00A0
              // (NBSP), which breaks CommonMark ordered-list parsing on macOS.
              decos.push(Decoration.mark({ class: 'cm-lp-raw-mark' }).range(nFrom, nTo));
            } else {
              decos.push(Decoration.mark({ class: 'cm-lp-ol-mark' }).range(nFrom, nTo));
              if (end > nTo) hideMarker(nTo, end);
              if (extTask) {
                const boxEnd = end + extTask[0].length;
                const visual = taskStateOf(extTask[0]);
                extTaskMarkers.add(end);
                markSkip(end, boxEnd);
                decos.push(Decoration.replace({ widget: new CheckboxWidget(visual) }).range(end, boxEnd));
                atomic.push(hide.range(end, boxEnd));
                if (visual === 'cancelled' && line.to > boxEnd) {
                  decos.push(Decoration.mark({ class: 'cm-lp-task-cancelled' }).range(boxEnd, line.to));
                }
              }
            }
            return;
          }

          case 'TaskMarker': {
            const boxEnd = withSpace(nTo);
            const visual = taskStateOf(state.sliceDoc(nFrom, nTo));
            markSkip(nFrom, boxEnd);
            decos.push(Decoration.replace({ widget: new CheckboxWidget(visual) }).range(nFrom, boxEnd));
            atomic.push(hide.range(nFrom, boxEnd));
            return;
          }

          case 'HorizontalRule':
            lineDeco(nFrom, 'cm-lp-rule');
            if (!revealLine(nFrom, nTo)) {
              decos.push(Decoration.replace({ widget: new HrWidget() }).range(nFrom, nTo));
            }
            return;

          case 'FencedCode': {
            markSkip(nFrom, nTo);
            const marks = nodeRef.node.getChildren('CodeMark');
            const closed = marks.length > 1 && doc.lineAt(marks[marks.length - 1].from).from !== doc.lineAt(nFrom).from;
            const shown = revealLine(nFrom, nTo);
            eachLine(nFrom, nTo, (lineFrom, first, last) => {
              lineDeco(lineFrom, 'cm-lp-code');
              if (first || (last && closed)) {
                lineDeco(lineFrom, 'cm-lp-fence');
                lineDeco(lineFrom, first ? 'cm-lp-fence-open' : 'cm-lp-fence-close');
                if (shown) lineDeco(lineFrom, 'cm-lp-fence-shown');
              }
            });
            return;
          }

          case 'Frontmatter':
            markSkip(nFrom, nTo);
            eachLine(nFrom, nTo, (lineFrom) => lineDeco(lineFrom, 'cm-lp-frontmatter'));
            return;

          case 'Table':
            markSkip(nFrom, nTo);
            eachLine(nFrom, nTo, (lineFrom) => lineDeco(lineFrom, 'cm-lp-table'));
            return;
        }
      },
    });

    // Inline Obsidian / Logseq syntax outside code, links, frontmatter, and tables:
    // `%%comment%%`, `{{cloze ...}}`, `==highlight==`, `#card`, `#flashcards`, and `#tag`.
    for (let pos = from; pos <= to;) {
      const line = doc.lineAt(pos);
      if (line.text.length > 0) {
        const at = tree.resolveInner(line.from, 1);
        if (!inside(at, NO_GAPS)) {
          decorateInlineExtensions(line.text, line.from, reveal, revealStrict, overlapsSkip, markSkip, decos);
        }
      }
      if (line.to >= to) break;
      pos = line.to + 1;
    }
  }

  return { decorations: Decoration.set(decos, true), atomic: Decoration.set(atomic, true) };
}

const INLINE_COMMENT = /%%[^%\n]+%%/g;
const INLINE_TASK_ID = /[ \t]?<!-- cowiki-task:[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12} -->/gi;
const INLINE_ASSIGNED_BY = /(^|[ \t])(\[assigned-by::[ \t]*@[a-z0-9][a-z0-9_-]{0,38}\])(?=[ \t]|$)/gi;
const INLINE_ASSIGNEE = /(^|[ \t])(\[assignee::[ \t]*)(@[a-z0-9][a-z0-9_-]{0,38})(\])(?=[ \t]|$)/gi;
const INLINE_MENTION = /(^|[\s([（【「、，：；])(@[a-z0-9][a-z0-9_-]{0,38})(?![a-z0-9_-]|\.[a-z0-9])/gi;
const INLINE_CLOZE = /\{\{cloze:?\s+((?:(?!\}\})[^\n])+?)\}\}/g;
const INLINE_HIGHLIGHT = /==([^=\n]+?)==/g;
const INLINE_TAG = /(^|[\s，。？！：；、（）【】《》“”‘’])(#[\p{L}][\p{L}\p{N}_/-]*)/gu;
const FLASHCARD_TAG = /^#(?:card|flashcards?)(?:\/.*)?$/i;

function decorateInlineExtensions(
  text: string,
  lineFrom: number,
  reveal: (from: number, to: number) => boolean,
  revealStrict: (from: number, to: number) => boolean,
  overlapsSkip: (from: number, to: number) => boolean,
  markSkip: (from: number, to: number) => void,
  decos: Range<Decoration>[],
) {
  for (const match of text.matchAll(INLINE_TASK_ID)) {
    const start = lineFrom + match.index;
    const end = start + match[0].length;
    if (overlapsSkip(start, end)) continue;
    markSkip(start, end);
    if (revealStrict(start, end)) decos.push(Decoration.mark({ class: 'cm-lp-comment' }).range(start, end));
    else decos.push(hide.range(start, end));
  }

  for (const match of text.matchAll(INLINE_ASSIGNED_BY)) {
    const lead = match[1];
    const start = lineFrom + match.index;
    const fieldStart = start + lead.length;
    const end = fieldStart + match[2].length;
    if (overlapsSkip(fieldStart, end)) continue;
    markSkip(fieldStart, end);
    if (revealStrict(fieldStart, end)) {
      decos.push(Decoration.mark({ class: 'cm-lp-mark-dim' }).range(fieldStart, end));
    } else {
      decos.push(hide.range(start, end));
    }
  }

  for (const match of text.matchAll(INLINE_ASSIGNEE)) {
    const lead = match[1];
    const prefix = match[2];
    const handle = match[3];
    const start = lineFrom + match.index + lead.length;
    const handleStart = start + prefix.length;
    const handleEnd = handleStart + handle.length;
    const end = handleEnd + match[4].length;
    if (overlapsSkip(start, end)) continue;
    markSkip(start, end);
    if (reveal(start, end)) {
      decos.push(Decoration.mark({ class: 'cm-lp-mark-dim' }).range(start, handleStart));
      decos.push(Decoration.mark({ class: 'cm-lp-assignee' }).range(handleStart, handleEnd));
      decos.push(Decoration.mark({ class: 'cm-lp-mark-dim' }).range(handleEnd, end));
    } else {
      decos.push(hide.range(start, handleStart));
      decos.push(Decoration.mark({ class: 'cm-lp-assignee' }).range(handleStart, handleEnd));
      decos.push(hide.range(handleEnd, end));
    }
  }

  for (const match of text.matchAll(INLINE_COMMENT)) {
    const start = lineFrom + match.index;
    const end = start + match[0].length;
    if (overlapsSkip(start, end)) continue;
    markSkip(start, end);
    if (reveal(start, end)) decos.push(Decoration.mark({ class: 'cm-lp-comment' }).range(start, end));
    else decos.push(hide.range(start, end));
  }

  for (const match of text.matchAll(INLINE_CLOZE)) {
    const start = lineFrom + match.index;
    const end = start + match[0].length;
    if (overlapsSkip(start, end)) continue;
    markSkip(start, end);
    const inner = match[1];
    const openEnd = start + match[0].indexOf(inner);
    const closeStart = end - 2;
    if (reveal(start, end)) {
      decos.push(Decoration.mark({ class: 'cm-lp-mark-dim' }).range(start, openEnd));
      decos.push(Decoration.mark({ class: 'cm-lp-cloze' }).range(openEnd, closeStart));
      decos.push(Decoration.mark({ class: 'cm-lp-mark-dim' }).range(closeStart, end));
    } else {
      decos.push(hide.range(start, openEnd));
      decos.push(Decoration.mark({ class: 'cm-lp-cloze' }).range(openEnd, closeStart));
      decos.push(hide.range(closeStart, end));
    }
  }

  for (const match of text.matchAll(INLINE_HIGHLIGHT)) {
    const start = lineFrom + match.index;
    const end = start + match[0].length;
    if (overlapsSkip(start, end)) continue;
    markSkip(start, end);
    if (reveal(start, end)) {
      decos.push(Decoration.mark({ class: 'cm-lp-mark-dim' }).range(start, start + 2));
      decos.push(Decoration.mark({ class: 'cm-lp-highlight' }).range(start + 2, end - 2));
      decos.push(Decoration.mark({ class: 'cm-lp-mark-dim' }).range(end - 2, end));
    } else {
      decos.push(hide.range(start, start + 2));
      decos.push(Decoration.mark({ class: 'cm-lp-highlight' }).range(start + 2, end - 2));
      decos.push(hide.range(end - 2, end));
    }
  }

  for (const match of text.matchAll(INLINE_TAG)) {
    const lead = match[1];
    const tag = match[2];
    const start = lineFrom + match.index + lead.length;
    const end = start + tag.length;
    if (overlapsSkip(start, end)) continue;
    decos.push(Decoration.mark({
      class: FLASHCARD_TAG.test(tag) ? 'cm-lp-card-tag' : 'cm-lp-tag',
    }).range(start, end));
  }

  for (const match of text.matchAll(INLINE_MENTION)) {
    const lead = match[1];
    const mention = match[2];
    const start = lineFrom + match.index + lead.length;
    const end = start + mention.length;
    if (overlapsSkip(start, end)) continue;
    decos.push(Decoration.mark({ class: 'cm-lp-mention' }).range(start, end));
  }
}

/**
 * Block-level replace decorations for GFM tables must come from a StateField
 * (CodeMirror forbids multi-line replacements from a ViewPlugin). While the
 * caret stays outside a table, it renders identically to `.prose table`.
 */
function buildTableDecorations(state: EditorState): DecorationSet {
  const doc = state.doc;
  const tree = syntaxTree(state);
  const decos: Range<Decoration>[] = [];
  const revealLine = (from: number, to: number) => {
    const start = doc.lineAt(from).from;
    const end = doc.lineAt(Math.min(to, doc.length)).to;
    return state.selection.ranges.some((r) => r.from <= end && r.to >= start);
  };

  let previous: SyntaxNode | null = null;
  for (let block = tree.topNode.firstChild; block; block = block.nextSibling) {
    if (block.name === 'Table') {
      const lineFrom = doc.lineAt(block.from).from;
      const lineTo = doc.lineAt(Math.min(block.to, doc.length)).to;
      if (!revealLine(block.from, block.to)) {
        const startLine = doc.lineAt(block.from).number;
        const activeEmptyBefore = state.selection.ranges.some((r) => {
          if (!r.empty) return false;
          const line = doc.lineAt(r.from);
          return line.number === startLine - 1 && line.number !== state.field(clickedGap) && /^\s*$/.test(line.text);
        });
        const tight = (previous !== null && startLine === doc.lineAt(previous.to).number + 1) || activeEmptyBefore;
        const raw = state.sliceDoc(lineFrom, lineTo);
        const parsed = parseGfmTable(raw);
        if (parsed) {
          decos.push(Decoration.replace({
            widget: new TableWidget(raw, parsed, tight),
            block: true,
          }).range(lineFrom, lineTo));
        }
      }
    }
    previous = block;
  }
  return Decoration.set(decos, true);
}

export const livePreviewTables = StateField.define<DecorationSet>({
  create(state) {
    return buildTableDecorations(state);
  },
  update(value, tr) {
    if (tr.docChanged || tr.selection || syntaxTree(tr.state) !== syntaxTree(tr.startState)) {
      return buildTableDecorations(tr.state);
    }
    return value;
  },
  provide: (field) => EditorView.decorations.from(field),
});

// ── Click handling ───────────────────────────────────────────────────

/** Toggle the `[ ]`/`[x]`/`[/]`/`[-]` marker that starts at the widget's position. */
function toggleCheckbox(view: EditorView, pos: number): boolean {
  const text = view.state.sliceDoc(pos, pos + 3);
  const m = /^\[( |x|X|\/|-)\]$/.exec(text);
  if (!m) return false;
  const next = m[1] === ' ' || m[1] === '/' ? '[x]' : '[ ]';
  view.dispatch({
    changes: { from: pos, to: pos + 3, insert: next },
  });
  return true;
}

// ── Plugin ───────────────────────────────────────────────────────────

export const livePreview = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    atomic: DecorationSet;
    constructor(view: EditorView) {
      ({ decorations: this.decorations, atomic: this.atomic } = buildDecorations(view));
    }
    update(update: ViewUpdate) {
      if (
        update.docChanged
        || update.selectionSet
        || update.viewportChanged
        || syntaxTree(update.state) !== syntaxTree(update.startState)
      ) {
        ({ decorations: this.decorations, atomic: this.atomic } = buildDecorations(update.view));
      }
    }
  },
  {
    decorations: (v) => v.decorations,
    provide: (plugin) => [
      clickedGap,
      EditorView.atomicRanges.of((view) => view.plugin(plugin)?.atomic ?? Decoration.none),
    ],
    eventHandlers: {
      mousedown(event, view) {
        const target = event.target as HTMLElement;
        if (target.classList.contains('cm-lp-checkbox')) {
          return toggleCheckbox(view, view.posAtDOM(target));
        }
        const link = target.closest('.cm-lp-link[data-lp-href]') as HTMLElement | null;
        if (link) {
          const href = link.getAttribute('data-lp-href')!;
          if (/^https?:\/\//.test(href)) window.open(href, '_blank', 'noopener');
          return true;
        }
        const wiki = target.closest('.cm-lp-wikilink[data-lp-wikilink]') as HTMLElement | null;
        if (wiki) {
          view.state.facet(livePreviewConfig).onWikilink?.(wiki.getAttribute('data-lp-wikilink')!);
          return true;
        }
        return false;
      },
    },
  },
);

/** Hidden block markup at the start of a line: indentation, `- `, `1. `, `- [ ] `, `> `. */
const LINE_MARKUP = /^(?:\s*(?:[-*+]|\d+[.)])(?:\s+\[[ xX/-]\])?\s+|\s*(?:>\s?)+)/;

/**
 * The caret never sits inside hidden list or quote markup: Home and clicks at
 * the left edge land after the bullet, so Backspace there removes the bullet
 * (markdownKeymap) instead of joining the item to the line above.
 */
export const caretAfterMarkup = EditorState.transactionFilter.of((tr) => {
  if (!tr.selection) return tr;
  const state = tr.state;
  let changed = false;
  const ranges = tr.selection.ranges.map((range) => {
    if (!range.empty) return range;
    const line = state.doc.lineAt(range.head);
    const markup = LINE_MARKUP.exec(line.text)?.[0];
    if (!markup || range.head >= line.from + markup.length) return range;
    const node = syntaxTree(state).resolveInner(line.from + markup.length, -1);
    let marked = false;
    for (let at: SyntaxNode | null = node; at; at = at.parent) {
      if (at.name === 'ListItem' || at.name === 'Blockquote') { marked = true; break; }
      if (at.name === 'FencedCode' || at.name === 'CodeBlock') break;
    }
    if (!marked) return range;
    changed = true;
    return EditorSelection.cursor(line.from + markup.length);
  });
  if (!changed) return tr;
  return [tr, { selection: EditorSelection.create(ranges, tr.selection.mainIndex), sequential: true }];
});

