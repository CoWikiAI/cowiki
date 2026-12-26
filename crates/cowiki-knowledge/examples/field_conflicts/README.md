# Check a policy field offline

This example explores a small part of [#169](https://github.com/CoWikiAI/cowiki/issues/169). It highlights different values for one named field in Markdown pages. You can also check a specific edit against verified references. The desktop app, MCP and Space files are unchanged.

## Try it

From the repository root, point the example at a local folder containing Markdown pages.

```bash
cargo run --manifest-path crates/cowiki-knowledge/Cargo.toml \
  --example field_conflicts -- /path/to/space "退款期限" "退款时限"
```

Supply one to eight names for **one field**. The caller decides which labels are equivalent. Use a specific name such as “Standard refund window” to avoid comparing unrelated rules that happen to use a generic “Limit” label.

For example, create a policy page with the following contents.

```markdown
---
type: Policy
verified: true
---

# 退款政策

退款期限：7 天
```

A separate page could contain the following text.

```markdown
# 售后说明

退款时限：14天
```

With both labels supplied, the report flags a possible conflict and cites lines 8 and 3 respectively. With only the first label, the second field is outside the comparison.

## Interpret the report

The example builds a disposable in-memory index using the local embedding provider even when remote embedding settings exist. By default it runs the production hybrid search once per label with default budgets, deduplicates hits and reads the corresponding Markdown from that same snapshot. The report groups claims by their declared OKF scope and unit.

| Outcome | Meaning |
| --- | --- |
| `possible_conflict` | A verified claim differs from a comparable claim on another page. Review both cited lines and their surrounding conditions. |
| `same_value` | Comparable claims across pages have the same normalized value. |
| `insufficient_evidence` | The group lacks a verified reference or a second comparable page. |

An empty `comparisons` array means the selection contained no eligible field. Treat it as unassessed. The report labels the default mode as `selection.mode = budgeted_search`. It can miss conflicts outside the retrieved passages. Each group's citations refer to the indexed snapshot. Recheck the file before acting.

## Comparing search with a scan

Pass `--scan` before the Space path to read every page in the disposable index once.

```bash
cargo run --manifest-path crates/cowiki-knowledge/Cargo.toml \
  --example field_conflicts -- --scan /path/to/space "退款期限" "退款时限"
```

The default mode checks the line ranges returned by hybrid search. The scan (`selection.mode = index_scan`) skips query ranking and reports `scannedPages` with `retrievedPassages` set to zero. Both modes use the same source snapshot, field matching, eligibility rules and line citations. A scan can find differences outside the search budget. It still misses unindexed files, other labels and free-form text, and reads the entire index even for a one-page change. This is an offline comparison only.

## Check a proposed edit

If the second page above is saved as `notes.md`, check its third line with the following command.

```bash
cargo run --manifest-path crates/cowiki-knowledge/Cargo.toml \
  --example field_conflicts -- --changed notes.md --lines 3-3 /path/to/space "退款期限" "退款时限"
```

The report identifies the selected page and inclusive range under `selection` with mode `changed`. It compares line 3 against line 8 of the verified policy and reports a possible conflict. Selecting only line 1 returns no comparisons because it contains a heading. Omit `--lines` to check the whole page.

- Use the exact Space-relative indexed path and the line numbers of the proposed file, starting at 1 and counting frontmatter. A missing page or invalid range fails the command. The path is matched against the disposable index and never opened separately.
- The scan checks every indexed page for eligible references. Only a **different**, human-verified page in the same scope and unit can serve as a reference, even if the changed page still carries a verification flag. A selected claim with no such reference yields `insufficient_evidence`.
- Only groups with a selected claim appear. A disagreement between other pages about an unrelated unit or scope cannot flag the edit. If verified references for the selected field disagree, review the citations before drawing conclusions.
- Supply the proposed worktree, field names and line range yourself. The example does not read Git diffs, assess deleted lines or submit an Agent Change.

## Boundaries

- Use a single-line paragraph or top-level unordered list item with an exact label followed by `:` or `：`. Plain labels and `**bold labels**` both work, including `- **退款期限**：7 天`. Matching ignores ASCII case. The example skips nested or multi-line items, ordered lists, headings, code, quotes and YAML metadata. It does not interpret conditions in neighboring paragraphs.
- Supported values include unsigned numbers and decimals, percentages, hours, days, months, years, valid ISO dates, enabled/disabled and allowed/forbidden values in English or Chinese. The example keeps different units separate.
- Only current active pages participate. Each comparison requires at least one page with `verified: true` or `trust_tier: human_verified`. Stale pages and redirect stubs are excluded.
- The example skips ambiguous governance metadata. Any page declaring `redirect_to` is excluded, even when its target cannot be resolved. Scope, status, expiry and trust tier must be nonempty strings when supplied. Use YAML booleans for `verified` and `generated`. A generated or agent-draft page cannot also be marked human-verified.
- General prose, inferred synonyms, exceptions and retired-policy regression detection are outside this experiment. It never selects a winning policy or applies a repair.

Run the offline tests with `cargo test --manifest-path crates/cowiki-knowledge/Cargo.toml --example field_conflicts`.
