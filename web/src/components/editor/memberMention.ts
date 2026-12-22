import { syntaxTree } from '@codemirror/language';
import type { Completion, CompletionContext, CompletionResult } from '@codemirror/autocomplete';
import { applyTaskAssignment, parseTaskLine, taskHandle } from '../../lib/tasks.ts';

export interface MentionMember {
  handle: string;
  name: string;
}

export interface MemberMentionSource {
  members: readonly MentionMember[];
  currentUserHandle: string | null;
}

const TRIGGER = /(?:^|[\s([（【「、，：；])@([a-z0-9_-]*)$/i;
const SKIP_NODES = new Set(['FencedCode', 'CodeBlock', 'InlineCode', 'Frontmatter', 'Link', 'WikiLink', 'URL']);

export interface AppliedMention {
  line: string;
  cursorOffset: number;
  mode: 'assign' | 'mention';
}

/**
 * Pure line rewrite when picking `@memberHandle` from the editor `@` popup:
 * - On an unassigned Markdown task line with `@query` at the end of the line,
 *   assign the task with `[assignee:: @handle] [assigned-by:: @me]` + task ID.
 * - Otherwise (prose, mid-sentence, already assigned task, or no actor handle),
 *   insert `@handle` inline.
 */
export function applyMemberMention(
  lineText: string,
  atOffset: number,
  toOffset: number,
  memberHandle: string,
  currentUserHandle: string | null,
): AppliedMention {
  const handle = taskHandle(memberHandle);
  if (!handle) {
    return { line: lineText, cursorOffset: toOffset, mode: 'mention' };
  }
  const actor = taskHandle(currentUserHandle);
  const before = lineText.slice(0, atOffset);
  const after = lineText.slice(toOffset);
  const withoutQuery = before + after;

  if (actor && after.trim() === '') {
    const cleanLine = withoutQuery.replace(/[ \t]+$/, '');
    const parsed = parseTaskLine(cleanLine);
    if (parsed && parsed.assignee === null) {
      const assigned = applyTaskAssignment(
        cleanLine,
        { ...parsed, path: '', line: 0, journalDate: null },
        handle,
        actor,
      );
      return { line: assigned, cursorOffset: assigned.length, mode: 'assign' };
    }
  }

  const needsSpace = after.length === 0 || !/^[\s,.;:!?)\]）】，。；：！？]/.test(after);
  const insert = `@${handle}${needsSpace ? ' ' : ''}`;
  return {
    line: `${before}${insert}${after}`,
    cursorOffset: atOffset + insert.length,
    mode: 'mention',
  };
}

function insideSkippedSyntax(ctx: CompletionContext, pos: number): boolean {
  const tree = syntaxTree(ctx.state);
  for (let node: ReturnType<typeof tree.resolveInner> | null = tree.resolveInner(pos, -1); node; node = node.parent) {
    if (SKIP_NODES.has(node.name)) return true;
  }
  return false;
}

export function createMemberMentionCompletion(
  getSource: () => MemberMentionSource | null | undefined,
): (ctx: CompletionContext) => CompletionResult | null {
  return (ctx: CompletionContext): CompletionResult | null => {
    const source = getSource();
    if (!source || source.members.length === 0) return null;

    const match = ctx.matchBefore(TRIGGER);
    if (!match) return null;

    const query = match.text.slice(match.text.lastIndexOf('@') + 1);
    const atPos = match.to - (1 + query.length);
    if (insideSkippedSyntax(ctx, atPos)) return null;

    const needle = query.toLowerCase();
    const matches = source.members.filter((member) => (
      member.handle.toLowerCase().includes(needle)
      || member.name.toLowerCase().includes(needle)
    ));
    if (matches.length === 0) return null;

    const line = ctx.state.doc.lineAt(atPos);
    const atOffset = atPos - line.from;
    const toOffset = ctx.pos - line.from;
    const cleanLine = (line.text.slice(0, atOffset) + line.text.slice(toOffset)).replace(/[ \t]+$/, '');
    const parsed = line.text.slice(toOffset).trim() === '' ? parseTaskLine(cleanLine) : null;
    const willAssign = Boolean(source.currentUserHandle && parsed && parsed.assignee === null);

    const options: Completion[] = matches.map((member) => ({
      label: `@${member.handle}`,
      detail: member.name !== member.handle
        ? (willAssign ? `${member.name} · assign` : member.name)
        : (willAssign ? 'assign' : undefined),
      type: 'variable',
      apply: (view, _completion, from, to) => {
        const currentLine = view.state.doc.lineAt(from);
        const result = applyMemberMention(
          currentLine.text,
          from - currentLine.from,
          to - currentLine.from,
          member.handle,
          source.currentUserHandle,
        );
        view.dispatch({
          changes: { from: currentLine.from, to: currentLine.to, insert: result.line },
          selection: { anchor: currentLine.from + result.cursorOffset },
        });
      },
    }));

    return {
      from: atPos,
      options,
      filter: false,
      validFor: /^@[a-z0-9_-]*$/i,
    };
  };
}
