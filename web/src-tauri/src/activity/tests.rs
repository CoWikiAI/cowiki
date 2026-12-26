use super::*;

/// Manual smoke test only. Keep an unlocked, non-sensitive test window
/// frontmost. Labels never appear in assertions, output or the database.
#[cfg(target_os = "macos")]
#[test]
#[ignore = "requires a logged-in Mac with a foreground test window"]
fn macos_sample_without_persisting_a_real_name() {
    let label = current_app(0.).expect("unlocked foreground test app");
    assert!(!label.trim().is_empty());
    assert!(current_app(120.).is_none());
    let idle = idle_seconds();
    assert_eq!(foreground().is_some(), idle < 120.);
    let dir = tempfile::tempdir().unwrap();
    let recorder = Recorder::new(dir.path().to_owned());
    let t = now();
    let generation = recorder.start(t).unwrap();
    for at in [t, t + 5] {
        let observed = current_app(0.)
            .filter(|s| s == &label)
            .map(|_| "Test".to_owned());
        recorder.observe(generation, at, observed).unwrap();
    }
    recorder.pause();
    let db = open(dir.path()).unwrap();
    assert_eq!(
        read(&db, t, t + 10).unwrap(),
        vec![Span::new(t, t + 5, "Test")]
    );
}

#[test]
fn timed_recording_expires_before_reading_after_wake_and_only_stops_its_own_session() {
    let temp = tempfile::tempdir().unwrap();
    let recorder = Recorder::new(temp.path().to_owned());
    let id = recorder.start(100).unwrap();
    assert!(recorder.may_sample(id, 109, Some(110)));
    assert!(!recorder.may_sample(id, 110, Some(110)));
    assert!(!recorder.is_current(id));
    let next = recorder.start(120).unwrap();
    assert!(!recorder.may_sample(id, 999, Some(110)));
    assert!(recorder.may_sample(next, 999, None));
    assert!(!recorder.may_sample(next, 999, Some(140)));
    assert!(!recorder.is_current(next));
}

#[test]
fn two_days_of_five_second_ticks_exclude_idle_and_sleep() {
    let temp = tempfile::tempdir().unwrap();
    let mut db = open(temp.path()).unwrap();
    db.execute_batch("PRAGMA journal_mode=MEMORY; PRAGMA synchronous=OFF;")
        .unwrap();
    let mut clock = Clock::default();
    for t in (0..172800).step_by(5) {
        let hour = t / 3600;
        if hour % 24 < 8 {
            continue;
        }
        let app = (t % 3600 < 3000).then(|| format!("app-{}", t / 60 % 3));
        if let Some(span) = clock.tick(t, app) {
            save(&mut db, &[span], t).unwrap();
        }
    }
    let rows = read(&db, 0, 172800).unwrap();
    assert_eq!(rows.len(), 32 * 50);
    assert!(rows.windows(2).all(|w| w[0].end <= w[1].start));
    assert_eq!(rows.iter().map(|r| r.end - r.start).sum::<i64>(), 32 * 2995);
    assert_eq!(
        db.query_row("PRAGMA quick_check", [], |r| r.get::<_, String>(0))
            .unwrap(),
        "ok"
    );
}

#[test]
fn stop_or_restart_rejects_late_samples() {
    let temp = tempfile::tempdir().unwrap();
    let recorder = Recorder::new(temp.path().to_owned());
    assert!(!recorder.is_current(0));
    let id = recorder.start(300).unwrap();
    recorder.observe(id, 300, Some("Code".to_owned())).unwrap();
    recorder.observe(id, 305, Some("Code".to_owned())).unwrap();
    recorder.pause();
    assert!(!recorder.is_current(id));
    recorder.observe(id, 310, Some("Code".to_owned())).unwrap();
    let next = recorder.start(315).unwrap();
    recorder.observe(id, 312, Some("Mail".to_owned())).unwrap();
    recorder
        .observe(next, 315, Some("Mail".to_owned()))
        .unwrap();
    assert_eq!(
        read(&open(temp.path()).unwrap(), 0, 400).unwrap(),
        vec![Span::new(300, 305, "Code")]
    );
}

#[test]
fn import_intersects_afk_and_keeps_only_opted_in_public_hosts() {
    let input = br#"{"buckets":{
      "aw-watcher-window_mac":{"type":"currentwindow","hostname":"mac","events":[
        {"timestamp":"2026-12-23T00:00:00Z","duration":180.0,"data":{"app":"Google Chrome","title":"secret"}},
        {"timestamp":"2026-12-23T00:03:00Z","duration":60,"data":{"app":"Code"}}]},
      "aw-watcher-afk_mac":{"type":"afkstatus","hostname":"mac","events":[
        {"timestamp":"2026-12-23T00:00:20+00:00","duration":200,"data":{"status":"not-afk"}}]},
      "aw-watcher-web-chrome_mac":{"type":"web.tab.current","hostname":"mac","events":[
        {"timestamp":"2026-12-23T00:00:00Z","duration":30,"data":{"url":"https://private.test/secret","incognito":true}},
        {"timestamp":"2026-12-23T00:00:30Z","duration":60,"data":{"url":"https://unknown.test/secret"}},
        {"timestamp":"2026-12-23T00:01:30Z","duration":150,"data":{"url":"https://www.example.org/secret?q=abc","incognito":false}}]}
    }}"#;
    let data = import::parse(input, true).unwrap();
    let raw = serde_json::to_string(&data).unwrap();
    assert!(!raw.contains("secret") && !raw.contains("private") && !raw.contains("unknown"));
    assert_eq!(data.iter().map(|s| s.end - s.start).sum::<i64>(), 200);
    let sites: Vec<_> = data.iter().filter(|s| s.site.is_some()).collect();
    assert_eq!(sites.len(), 1);
    assert_eq!(sites[0].end - sites[0].start, 90);
    assert_eq!(sites[0].site.as_deref(), Some("www.example.org"));
    assert!(import::parse(input, false)
        .unwrap()
        .iter()
        .all(|s| s.site.is_none()));
    let mixed = String::from_utf8(input.to_vec()).unwrap().replace(
        "\"afkstatus\",\"hostname\":\"mac\"",
        "\"afkstatus\",\"hostname\":\"elsewhere\"",
    );
    assert!(import::parse(mixed.as_bytes(), true).is_err());
}

#[test]
fn tracks_only_adjacent_active_samples() {
    let mut clock = Clock::default();
    assert!(clock.tick(101, Some("Code".into())).is_none());
    assert_eq!(
        clock.tick(106, Some("Mail".into())),
        Some(Span::new(101, 106, "Code"))
    );
    assert!(clock.tick(111, None).is_none()); // locked/idle
    assert!(clock.tick(126, Some("Mail".into())).is_none());
    assert!(clock.tick(200, Some("Mail".into())).is_none()); // sleep
    assert!(clock.tick(150, Some("Mail".into())).is_none()); // clock reversal
    assert!(!active(120.1, false, true));
    assert!(!active(1.0, true, true));
    assert!(!active(1.0, false, false));
    assert!(active(1.0, false, true));
}

#[test]
fn import_only_fills_holes_even_for_out_of_order_rows() {
    let tmp = tempfile::tempdir().unwrap();
    let mut db = open(tmp.path()).unwrap();
    save(
        &mut db,
        &[Span::new(80, 100, "Mail"), Span::new(20, 30, "Code")],
        100,
    )
    .unwrap();
    let inserted = save(&mut db, &[Span::new(1, 1000, "Finder")], 100).unwrap();
    assert_eq!(inserted, 69);
    expire(&db, RETENTION + 25).unwrap();
    assert_eq!(
        read(&db, 0, 100).unwrap(),
        vec![
            Span::new(25, 30, "Code"),
            Span::new(30, 80, "Finder"),
            Span::new(80, 100, "Mail")
        ]
    );
}

#[test]
fn private_store_deduplicates_and_expires() {
    let temp = tempfile::tempdir().unwrap();
    let mut db = open(temp.path()).unwrap();
    let now = 1800000000;
    let store = |db: &mut Connection| {
        save(
            db,
            &[
                Span::new(now - 40, now - 35, "Code"),
                Span::new(now - 35, now - 30, "Code"),
                Span::new(now - 38, now - 20, "Safari"),
                Span::new(1, 6, "old"),
            ],
            now,
        )
        .unwrap();
    };
    store(&mut db);
    store(&mut db);
    drop(db);
    let db = open(temp.path()).unwrap();
    assert_eq!(
        read(&db, 0, now).unwrap(),
        vec![
            Span::new(now - 40, now - 30, "Code"),
            Span::new(now - 30, now - 20, "Safari")
        ]
    );
    assert_eq!(read(&db, now - 30, now - 10).unwrap().len(), 1);
    clear(&db).unwrap();
    assert!(read(&db, 0, now).unwrap().is_empty());
}
