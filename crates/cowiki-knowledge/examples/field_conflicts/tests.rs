use super::*;
use std::fs;

fn check(a: &str, b: &str, fields: &[&str]) -> Report {
    let space = tempfile::tempdir().unwrap();
    fs::write(space.path().join("a.md"), a).unwrap();
    fs::write(space.path().join("b.md"), b).unwrap();
    let labels = || fields.iter().map(|s| s.to_string()).collect();
    let report = inspect(space.path(), labels(), Selection::BudgetedSearch).unwrap();
    let scan = inspect(space.path(), labels(), Selection::IndexScan).unwrap();
    let edit = inspect(
        space.path(),
        labels(),
        Selection::Changed {
            page: "b.md".into(),
            lines: None,
        },
    )
    .unwrap();
    assert_eq!(flagged(&report), flagged(&scan), "{a} / {b}");
    assert_eq!(flagged(&edit), flagged(&scan), "{a} / {b}");
    assert_eq!(fs::read_to_string(space.path().join("a.md")).unwrap(), a);
    assert_eq!(fs::read_to_string(space.path().join("b.md")).unwrap(), b);
    assert_eq!(fs::read_dir(space.path()).unwrap().count(), 2);
    report
}

fn flagged(report: &Report) -> bool {
    report
        .comparisons
        .iter()
        .any(|c| c.outcome == Outcome::PossibleConflict)
}

fn policy(text: &str) -> String {
    format!("---\ntype: Policy\nverified: true\n---\n\n# Rules\n\n{text}\n")
}

#[test]
fn requires_explicit_equivalence_and_cites_exact_original_lines() {
    let a = policy("退款期限：7 天").replace('\n', "\r\n");
    let b = "# 售后说明\n\n退款时限：14天\n";
    assert!(!flagged(&check(&a, b, &["退款期限"])));
    let report = check(&a, b, &["退款期限", "退款时限"]);
    assert!(flagged(&report));
    let group = &report.comparisons[0];
    assert_eq!(group.kind, "days");
    assert_eq!(group.claims.len(), 2);
    assert_eq!(group.claims[0].citation, "a.md#L8-L8");
    assert_eq!(group.claims[1].citation, "b.md#L3-L3");
    assert_eq!(group.claims[0].value, "7 天");
    assert_eq!(group.claims[1].value, "14天");
}

#[test]
fn utf8_bom_preserves_verification_and_retirement() {
    let reference = policy("退款期限：7 天");
    let retired = "\u{feff}---\nstatus: retired\n---\n\n退款期限：14 天";
    assert!(!flagged(&check(&reference, retired, &["退款期限"])));

    let verified = format!("\u{feff}{reference}").replace('\n', "\r\n");
    let report = check(&verified, "退款期限：14 天", &["退款期限"]);
    assert!(flagged(&report));
    assert_eq!(report.comparisons[0].claims[0].citation, "a.md#L8-L8");
}

#[test]
fn compares_only_supported_values_with_compatible_units() {
    for (field, first, second, conflict) in [
        ("退款期限", "7 天", "14天", true),
        ("退款期限", "7 天", "07 days", false),
        ("退款期限", "1 day", "24 hours", false),
        ("折扣上限", "20%", "25％", true),
        ("折扣上限", "20%", "20", false),
        ("费率", "01.500%", "1.5％", false),
        ("费率", "1.50%", "1.51%", true),
        ("费率", "1%", "1.2.3%", false),
        ("保修时长", "1 year", "2 年", true),
        ("保修时长", "1 year", "12 months", false),
        ("截止日期", "2026-02-01", "2026-03-01", true),
        ("截止日期", "2026-02-01", "2026-02-30", false),
        ("访客权限", "允许", "不允许", true),
        ("访客权限", "禁止", "not allowed", false),
        ("Account access", "allowed", "forbidden", true),
        ("Backups", "Enabled", "disabled", true),
        ("Backups", "Enabled", "启用", false),
        ("Retries", "3", "4", true),
        ("Retries", "3", "4 if the network is down", false),
    ] {
        let a = policy(&format!("{field}: {first}"));
        let b = format!("# Notes\n\n{field}: {second}");
        assert_eq!(
            flagged(&check(&a, &b, &[field])),
            conflict,
            "{field} {first} vs {second}"
        );
    }
}

#[test]
fn skips_other_scopes_old_policies_examples_and_unverified_pairs() {
    let a = policy("保留期限：7天");
    for meta in [
        "scope: other",
        "status: retired",
        "status: deprecated",
        "stale_after: '2000-01-01'",
        "redirect_to: a.md",
        "stale_after: not-a-date",
        "scope: test\nscope: default",
    ] {
        let b = format!("---\ntype: Note\n{meta}\n---\n\n# Notes\n\n保留期限：14天");
        assert!(!flagged(&check(&a, &b, &["保留期限"])), "{meta}");
    }
    for body in [
        "```text\n保留期限：14天\n```",
        "`保留期限：14天`",
        "> 保留期限：14天",
        "    保留期限：14天",
        "<!--\n保留期限：14天\n-->",
        "其他保留期限：14天",
    ] {
        assert!(!flagged(&check(&a, body, &["保留期限"])), "{body}");
    }
    assert!(!flagged(&check(
        "保留期限：7天",
        "保留期限：14天",
        &["保留期限"]
    )));
    assert!(!flagged(&check(
        &policy("保留期限：7天\n\n保留期限：14天"),
        "Other",
        &["保留期限"]
    )));
}

#[test]
fn distinguishes_matched_values_from_a_missing_comparison() {
    let a = policy("备份周期：24 小时");
    let single = check(&a, "No comparable fact.", &["备份周期"]);
    assert_eq!(single.comparisons[0].outcome, Outcome::InsufficientEvidence);
    let equal = check(&a, "# Notes\n\n备份周期: 24 hours", &["备份周期"]);
    assert_eq!(equal.comparisons[0].outcome, Outcome::SameValue);
}

#[test]
fn malformed_governance_cannot_fall_back_to_a_verified_default_scope() {
    let reference = policy("保留期限：7天");
    for meta in [
        "scope: [trial]",
        "scope: ' '",
        "status: [retired]",
        "stale_after: [2000-01-01]",
        "redirect_to:",
        "redirect_to: null",
        "redirect_to: [new.md]",
        "redirect_to: https://example.invalid/current",
        "verified: [true]",
        "generated: 1",
        "trust_tier: invalid",
    ] {
        let other = format!("---\ntype: Note\n{meta}\n---\n\n保留期限：14天");
        assert!(
            !flagged(&check(&reference, &other, &["保留期限"])),
            "{meta}"
        );
    }
}

#[test]
fn contradictory_trust_flags_cannot_establish_a_verified_reference() {
    for meta in [
        "verified: true\ngenerated: true",
        "verified: true\ntrust_tier: agent_draft",
        "trust_tier: human_verified\ngenerated: true",
    ] {
        let reference = format!("---\ntype: Policy\n{meta}\n---\n\n保留期限：7天");
        assert!(
            !flagged(&check(&reference, "保留期限：14天", &["保留期限"])),
            "{meta}"
        );
    }
    let human = "---\ntype: Policy\ntrust_tier: human_verified\n---\n\n保留期限：7天";
    assert!(flagged(&check(human, "保留期限：14天", &["保留期限"])));
}

#[test]
fn cites_bold_labels_and_top_level_bullets_at_the_original_line() {
    let reference = policy("**退款期限**：7 天").replace('\n', "\r\n");
    for label in ["- 退款期限", "* **退款期限**", "+ 退款期限"] {
        let other = format!("# 售后\r\n\r\n{label}：14 天\r\n- 受理渠道：门店\r\n");
        let report = check(&reference, &other, &["退款期限"]);
        assert!(flagged(&report), "{label}");
        let claims = &report.comparisons[0].claims;
        assert_eq!(claims.len(), 2);
        assert_eq!(claims[0].citation, "a.md#L8-L8");
        assert_eq!(claims[1].citation, "b.md#L3-L3");
        assert_eq!(claims[1].field, "退款期限");
        assert_eq!(claims[1].value, "14 天");
    }
}

#[test]
fn skips_nested_examples_and_qualified_items() {
    for body in [
        "> - **退款期限**：14 天",
        "    - 退款期限：14 天",
        "- 例外\n  - 退款期限：14 天",
        "- 退款期限：14 天\n  仅限会员",
        "- 退款期限：14 天\n  - 仅限会员",
        "1. 退款期限：14 天",
        "- [ ] 退款期限：14 天",
        "```md\n- **退款期限**：14 天\n```",
        "[**退款期限**](terms.md)：14 天",
        "**退款期限：14 天**",
    ] {
        assert!(field_lines(body, &["退款期限".into()]).is_empty(), "{body}");
    }
}

#[test]
fn scan_includes_a_conflict_beyond_the_retrieval_budget() {
    let space = tempfile::tempdir().unwrap();
    for i in 0..50 {
        let value = if i == 49 { 14 } else { 7 };
        fs::write(
            space.path().join(format!("policy-{i:03}.md")),
            policy(&format!("- **退款期限**：{value} 天")),
        )
        .unwrap();
    }
    let report = inspect(space.path(), vec!["退款期限".into()], Selection::IndexScan).unwrap();
    assert_eq!(report.scanned_pages, Some(50));
    assert_eq!(report.retrieved_passages, 0);
    assert!(flagged(&report));
    let claims = &report.comparisons[0].claims;
    assert_eq!(claims.len(), 50);
    assert_eq!(claims[49].citation, "policy-049.md#L8-L8");
    assert_eq!(claims[49].value, "14 天");

    let review = changed(space.path(), "policy-049.md", Some("8-8")).unwrap();
    assert_eq!(review.scanned_pages, Some(50));
    assert_eq!(review.retrieved_passages, 0);
    assert!(flagged(&review));
    assert_eq!(review.comparisons[0].claims.len(), 50);
}

#[test]
fn another_page_must_participate_when_the_reference_contains_two_values() {
    let reference = policy("期限：7 天\n\n期限：14 天");
    assert!(!flagged(&check(&reference, "无", &["期限"])));
    assert!(flagged(&check(&reference, "期限：7 天", &["期限"])));
}

fn changed(root: &Path, page: &str, lines: Option<&str>) -> Result<Report, String> {
    let mut args = vec!["--changed", page];
    if let Some(lines) = lines {
        args.extend(["--lines", lines]);
    }
    args.extend([root.to_str().unwrap(), "退款期限", "退款时限"]);
    run(args.into_iter().map(String::from))
}

#[test]
fn changed_lines_skip_old_disagreements_and_cite_both_sides() {
    let space = tempfile::tempdir().unwrap();
    let root = space.path();
    let page = "售后 说明.md";
    let proposed = "# Notes\r\n\r\n退款时限：14 天\r\n\r\n- **退款期限**：7 天\r\n";
    fs::write(root.join(page), proposed).unwrap();
    fs::write(
        root.join("a.md"),
        policy("退款期限：7 天\n\n退款期限：8 小时"),
    )
    .unwrap();
    fs::write(root.join("b.md"), policy("退款期限：12 小时")).unwrap();
    fs::write(root.join("other.md"), "退款时限：21 天").unwrap();

    let same = changed(root, page, Some("5-5")).unwrap();
    assert_eq!(same.comparisons.len(), 1);
    assert_eq!(same.comparisons[0].outcome, Outcome::SameValue);
    assert_eq!(same.comparisons[0].claims.len(), 2);

    let report = changed(root, page, Some("2-3")).unwrap();
    assert_eq!(report.scanned_pages, Some(4));
    assert_eq!(report.retrieved_passages, 0);
    assert_eq!(report.comparisons.len(), 1);
    assert!(flagged(&report));
    let claims = &report.comparisons[0].claims;
    assert_eq!(claims.len(), 2);
    assert_eq!(claims[0].citation, "a.md#L8-L8");
    assert_eq!(claims[1].citation, "售后 说明.md#L3-L3");
    let json = serde_json::to_value(&report).unwrap();
    assert_eq!(json["selection"]["mode"], "changed");
    assert_eq!(json["selection"]["page"], page);
    assert_eq!(json["selection"]["lines"]["end"], 3);
    assert!(changed(root, page, Some("1-1"))
        .unwrap()
        .comparisons
        .is_empty());
    assert!(flagged(&changed(root, page, None).unwrap()));
    assert_eq!(fs::read_to_string(root.join(page)).unwrap(), proposed);
}

#[test]
fn changed_page_cannot_verify_itself_or_borrow_ineligible_references() {
    let space = tempfile::tempdir().unwrap();
    let root = space.path();
    fs::write(
        root.join("edit.md"),
        policy("退款期限：7 天\n\n退款期限：14 天"),
    )
    .unwrap();
    for header in [
        "verified: false",
        "verified: true\nscope: other",
        "verified: true\nstatus: retired",
        "verified: true\nstale_after: 2000-01-01",
        "verified: true\ngenerated: true",
        "verified: true\nredirect_to: edit.md",
    ] {
        fs::write(
            root.join("reference.md"),
            format!("---\ntype: Policy\n{header}\n---\n\n退款期限：21 天"),
        )
        .unwrap();
        let report = changed(root, "edit.md", None).unwrap();
        assert_eq!(report.comparisons.len(), 1, "{header}");
        assert_eq!(
            report.comparisons[0].outcome,
            Outcome::InsufficientEvidence,
            "{header}"
        );
    }
}

#[test]
fn rejects_missing_pages_and_invalid_or_out_of_bounds_ranges() {
    let space = tempfile::tempdir().unwrap();
    let root = space.path();
    fs::write(root.join("edit.md"), "退款期限：7 天\n").unwrap();
    for lines in ["", "0-1", "2-1", "1-2", "1", "1-x", "1-2-3"] {
        assert!(changed(root, "edit.md", Some(lines)).is_err(), "{lines}");
    }
    for page in [
        "missing.md",
        "../edit.md",
        root.join("edit.md").to_str().unwrap(),
    ] {
        assert!(
            changed(root, page, None)
                .unwrap_err()
                .contains("not indexed"),
            "{page}"
        );
    }
}
