//! Offline experiment for #169. Compare one explicitly named field across
//! retrieved passages, all indexed pages or a proposed edit. See README.md.
use cowiki_knowledge::{embeddings::LocalHashProjectionEmbedder, knowledge_index as index, okf};
use pulldown_cmark::{Event, Parser, Tag};
use rusqlite::{params, Connection};
use serde::Serialize;
use std::collections::{BTreeMap, BTreeSet};
use std::ops::RangeInclusive;
use std::path::Path;

const SPACE: &str = "offline";

#[derive(Debug, Serialize)]
struct Claim {
    citation: String,
    field: String,
    value: String,
    verified: bool,
    #[serde(skip)]
    path: String,
    #[serde(skip)]
    normalized: String,
}

#[derive(Debug, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
enum Outcome {
    InsufficientEvidence,
    SameValue,
    PossibleConflict,
}

fn compare(claims: &[Claim]) -> Outcome {
    let Some(reference) = claims.iter().find(|claim| claim.verified) else {
        return Outcome::InsufficientEvidence;
    };
    if !claims.iter().any(|claim| claim.path != reference.path) {
        return Outcome::InsufficientEvidence;
    }
    // Verification applies to the entire page. If a second value is on the
    // reference page itself, at least one of its values must disagree with
    // the other page. Avoid comparing every pair of pages in a full scan.
    if claims
        .iter()
        .any(|claim| claim.normalized != reference.normalized)
    {
        Outcome::PossibleConflict
    } else {
        Outcome::SameValue
    }
}

#[derive(Debug, Serialize)]
struct Comparison {
    scope: String,
    kind: String,
    outcome: Outcome,
    claims: Vec<Claim>,
}

#[derive(Debug, Serialize)]
#[serde(tag = "mode", rename_all = "snake_case")]
enum Selection {
    BudgetedSearch,
    IndexScan,
    Changed {
        page: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        lines: Option<RangeInclusive<usize>>,
    },
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct Report {
    selection: Selection,
    fields: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    scanned_pages: Option<usize>,
    retrieved_passages: usize,
    comparisons: Vec<Comparison>,
}

// Each kind is a separate comparison group. In particular, a threshold
// measured in hours is never compared numerically with a count of days.
fn parse_value(raw: &str) -> Option<(&'static str, String)> {
    let value = raw.to_ascii_lowercase();
    match value.as_str() {
        "允许" | "allowed" => return Some(("permission", "allowed".into())),
        "禁止" | "不允许" | "forbidden" | "not allowed" => {
            return Some(("permission", "forbidden".into()))
        }
        "启用" | "enabled" => return Some(("status", "enabled".into())),
        "禁用" | "disabled" => return Some(("status", "disabled".into())),
        _ if okf::valid_iso_date(raw) => return Some(("date", value)),
        _ => {}
    }
    let end = value
        .bytes()
        .take_while(|b| b.is_ascii_digit() || *b == b'.')
        .count();
    let numeric = &value[..end];
    // Normalize decimal strings exactly. A rounded floating-point comparison
    // could hide changes in small percentages or large limits.
    let (whole, fraction) = match numeric.split_once('.') {
        Some((whole, fraction))
            if !fraction.is_empty() && fraction.bytes().all(|b| b.is_ascii_digit()) =>
        {
            (whole, fraction.trim_end_matches('0'))
        }
        Some(_) => return None,
        None => (numeric, ""),
    };
    let mut number = whole.parse::<u64>().ok()?.to_string();
    if !fraction.is_empty() {
        number.push('.');
        number.push_str(fraction);
    }
    let kind = match value[end..].trim() {
        "" => "count",
        "天" | "day" | "days" => "days",
        "月" | "个月" | "month" | "months" => "months",
        "年" | "year" | "years" => "years",
        "小时" | "hour" | "hours" => "hours",
        "%" | "％" => "percent",
        _ => return None,
    };
    Some((kind, number))
}

// The general-purpose OKF reader tolerates malformed fields by applying
// defaults. A policy comparison must not turn an unreadable scope into
// "default", or an invalid lifecycle marker into an active page.
fn comparable_header(yaml: &str) -> bool {
    let Ok(map) = serde_yaml::from_str::<serde_yaml::Mapping>(yaml) else {
        return false;
    };
    // The index only retains resolved local redirects. An external or
    // malformed target still marks a stub, even when the indexed path is null.
    if map.contains_key("redirect_to") {
        return false;
    }
    for key in ["scope", "status", "stale_after", "trust_tier"] {
        if let Some(value) = map.get(key) {
            let Some(text) = value.as_str().map(str::trim).filter(|s| !s.is_empty()) else {
                return false;
            };
            if key == "trust_tier"
                && !okf::VALID_TRUST_TIERS
                    .iter()
                    .any(|tier| tier.eq_ignore_ascii_case(text))
            {
                return false;
            }
        }
    }
    // Require explicit YAML booleans when these flags are present.
    for key in ["verified", "generated"] {
        if map.get(key).is_some_and(|v| !v.is_bool()) {
            return false;
        }
    }
    let flag = |key: &str| map.get(key).and_then(|v| v.as_bool()) == Some(true);
    let tier = map
        .get("trust_tier")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim();
    let verified = flag("verified") || tier.eq_ignore_ascii_case("human_verified");
    !(verified && (flag("generated") || tier.eq_ignore_ascii_case("agent_draft")))
}

// Parse the original Markdown so a fenced example split across retrieval
// chunks cannot look like a real policy. Use whole paragraph or item ranges so
// a continuation, nested exception or code example cannot be dropped.
fn field_lines<'a>(markdown: &'a str, fields: &[String]) -> Vec<(usize, &'a str, &'a str)> {
    let Ok((header, body)) = okf::split_frontmatter(markdown) else {
        return Vec::new();
    };
    if header.is_some_and(|yaml| !comparable_header(yaml)) {
        return Vec::new();
    }
    let mut lines = Vec::new();
    let mut depth = 0;
    let mut bullet_list = false;
    let mut line = 1 + markdown[..markdown.len() - body.len()]
        .bytes()
        .filter(|b| *b == b'\n')
        .count();
    let mut offset = 0;
    for (event, range) in Parser::new(body).into_offset_iter() {
        let tag = match event {
            Event::Start(tag) => tag,
            Event::End(_) => {
                depth -= 1;
                continue;
            }
            _ => continue,
        };
        depth += 1;
        if depth == 1 {
            bullet_list = matches!(tag, Tag::List(None));
        }
        let text = body[range.clone()].trim();
        let text = match tag {
            Tag::Paragraph if depth == 1 => text,
            Tag::Item if depth == 2 && bullet_list => {
                let Some(rest) = text.strip_prefix(['-', '*', '+']) else {
                    continue;
                };
                rest.trim_start_matches([' ', '\t'])
            }
            _ => continue,
        };
        if text.contains('\n') {
            continue;
        }
        let Some((key, value)) = text.split_once([':', '：']) else {
            continue;
        };
        let key = key.trim();
        let key = key
            .strip_prefix("**")
            .and_then(|k| k.strip_suffix("**"))
            .unwrap_or(key);
        if fields.iter().any(|f| f.eq_ignore_ascii_case(key)) {
            line += body[offset..range.start]
                .bytes()
                .filter(|b| *b == b'\n')
                .count();
            offset = range.start;
            lines.push((line, key, value.trim()));
        }
    }
    lines
}

const USAGE: &str = "Usage: field_conflicts [--scan | --changed PAGE [--lines START-END]] <Space directory> <field> [equivalent field ...] (1–8 names)";

fn inspect(root: &Path, fields: Vec<String>, selection: Selection) -> Result<Report, String> {
    if !root.is_dir()
        || !(1..=8).contains(&fields.len())
        || fields.iter().any(|field| field.trim().is_empty())
    {
        return Err(USAGE.into());
    }
    let mut db = Connection::open_in_memory().map_err(|e| e.to_string())?;
    let embedder = LocalHashProjectionEmbedder::default();
    index::initialize(&mut db)?;
    index::rebuild_space_with_embedder(&mut db, SPACE, root, &embedder)?;
    let mut seen = BTreeSet::new();
    // Group only equivalent units within the same declared scope. Keep a
    // stable source order even when two aliases retrieve the same passage.
    type ClaimsByLocation = BTreeMap<(String, usize), Claim>;
    let mut groups: BTreeMap<(String, String), ClaimsByLocation> = BTreeMap::new();
    // Never open a caller-supplied page path. Match it exactly against the
    // in-memory snapshot, and require independent verification on other pages.
    let (changed, changed_lines) = match &selection {
        Selection::Changed { page, lines } => (Some(page.as_str()), lines.as_ref()),
        _ => (None, None),
    };
    let today = okf::utc_today_iso();
    let mut collect = |path: &str, md: &str, lines: RangeInclusive<usize>| {
        let md = md.strip_prefix('\u{feff}').unwrap_or(md);
        let meta = okf::parse_metadata(md);
        if changed.is_some_and(|page| page != path && !meta.is_human_verified())
            || meta.status != "active"
            || meta.is_stale_as_of(Some(&today))
            || meta
                .stale_after
                .as_deref()
                .is_some_and(|date| !okf::valid_iso_date(date))
            || meta.redirect_to.is_some()
        {
            return;
        }
        for (line, name, value) in field_lines(md, &fields) {
            if !lines.contains(&line) {
                continue;
            }
            let Some((kind, normalized)) = parse_value(value) else {
                continue;
            };
            groups
                .entry((meta.scope.clone(), kind.into()))
                .or_default()
                .insert(
                    (path.to_string(), line),
                    Claim {
                        citation: format!("{path}#L{line}-L{line}"),
                        field: name.into(),
                        value: value.into(),
                        normalized,
                        verified: meta.is_human_verified(),
                        path: path.to_string(),
                    },
                );
        }
    };
    let scanned_pages = if !matches!(selection, Selection::BudgetedSearch) {
        let mut stmt = db
            .prepare("SELECT path, body FROM indexed_pages WHERE space_id = ?1 ORDER BY path")
            .map_err(|e| e.to_string())?;
        let mut rows = stmt.query([SPACE]).map_err(|e| e.to_string())?;
        let mut count = 0;
        let mut found = false;
        while let Some(row) = rows.next().map_err(|e| e.to_string())? {
            let path: String = row.get(0).map_err(|e| e.to_string())?;
            let md: String = row.get(1).map_err(|e| e.to_string())?;
            let mut range = 1..=usize::MAX;
            if changed == Some(path.as_str()) {
                found = true;
                if let Some(lines) = changed_lines {
                    if *lines.end() > md.lines().count() {
                        return Err(format!("changed lines exceed the indexed page {path}"));
                    }
                    range = lines.clone();
                }
            }
            collect(&path, &md, range);
            count += 1;
        }
        if let Some(page) = changed {
            if !found {
                return Err(format!("changed page is not indexed in this Space: {page}"));
            }
            // A disagreement among existing references alone is unrelated
            // to this change. Keep only groups with a selected claim.
            groups.retain(|_, claims| claims.values().any(|claim| claim.path == page));
        }
        Some(count)
    } else {
        let mut source = db
            .prepare("SELECT body FROM indexed_pages WHERE space_id = ?1 AND path = ?2")
            .map_err(|e| e.to_string())?;
        for field in &fields {
            let hits = index::hybrid_search_with_embedder(
                &db,
                SPACE,
                root,
                field.trim(),
                &Default::default(),
                &embedder,
            )?;
            for hit in hits.evidence {
                if !seen.insert(hit.unit_id) {
                    continue;
                }
                let md: String = source
                    .query_row(params![SPACE, hit.page_path], |row| row.get(0))
                    .map_err(|e| e.to_string())?;
                collect(&hit.page_path, &md, hit.start_line..=hit.end_line);
            }
        }
        None
    };
    let comparisons = groups
        .into_iter()
        .map(|((scope, kind), group)| {
            let claims = group.into_values().collect::<Vec<_>>();
            Comparison {
                scope,
                kind,
                outcome: compare(&claims),
                claims,
            }
        })
        .collect();
    Ok(Report {
        selection,
        fields,
        scanned_pages,
        retrieved_passages: seen.len(),
        comparisons,
    })
}

fn run(args: impl Iterator<Item = String>) -> Result<Report, String> {
    let mut args = args.peekable();
    let selection = if args.next_if(|arg| arg == "--scan").is_some() {
        Selection::IndexScan
    } else if args.next_if(|arg| arg == "--changed").is_some() {
        let page = args.next().ok_or(USAGE)?;
        let lines = if args.next_if(|arg| arg == "--lines").is_some() {
            let value = args.next().ok_or(USAGE)?;
            let (start, end) = value.split_once('-').ok_or(USAGE)?;
            let start = start.parse::<usize>().map_err(|_| USAGE)?;
            let end = end.parse::<usize>().map_err(|_| USAGE)?;
            if start == 0 || start > end {
                return Err(USAGE.into());
            }
            Some(start..=end)
        } else {
            None
        };
        Selection::Changed { page, lines }
    } else {
        Selection::BudgetedSearch
    };
    let root = args.next().ok_or(USAGE)?;
    inspect(
        Path::new(&root),
        args.map(|s| s.trim().to_owned()).collect(),
        selection,
    )
}

fn main() -> Result<(), String> {
    let report = run(std::env::args().skip(1))?;
    println!(
        "{}",
        serde_json::to_string_pretty(&report).map_err(|e| e.to_string())?
    );
    Ok(())
}

#[cfg(test)]
mod tests;
