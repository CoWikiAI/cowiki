//! ActivityWatch bucket exports are untrusted. Discard everything except
//! bounded intervals, application labels and explicitly opted-in hostnames
//! before the data crosses IPC or goes into SQLite.
use super::{now, open, save, Recorder, Span};
use serde::Deserialize;
use std::collections::BTreeMap;
use std::io::Read;
use time::{format_description::well_known::Rfc3339, OffsetDateTime};

#[derive(Deserialize)]
struct Export {
    buckets: BTreeMap<String, Bucket>,
}
#[derive(Deserialize)]
struct Bucket {
    #[serde(rename = "type")]
    kind: String,
    #[serde(default)]
    hostname: String,
    events: Vec<Event>,
}
#[derive(Deserialize)]
struct Event {
    timestamp: String,
    duration: f64,
    data: serde_json::Value,
}

fn browser(name: &str) -> Option<&'static str> {
    match name.to_ascii_lowercase().as_str() {
        "google chrome" | "google-chrome" | "chrome.exe" | "chrome" => Some("chrome"),
        "firefox" | "firefox.exe" => Some("firefox"),
        _ => None,
    }
}

fn host(data: &serde_json::Value) -> Option<String> {
    if data["incognito"].as_bool() != Some(false) {
        return None;
    }
    let url = url::Url::parse(data["url"].as_str()?).ok()?;
    if !matches!(url.scheme(), "https" | "http") {
        return None;
    }
    let name = url.domain()?;
    (name.contains('.') && !name.ends_with(".local") && name.len() <= 253).then(|| name.to_owned())
}

// Each track is reduced to disjoint spans before intersecting it with another.
// A corrupt/duplicated bucket must not multiply the amount of work or time.
fn ordered(rows: &mut Vec<Span>) {
    rows.sort_by_key(|s| s.start);
    let mut cursor = i64::MIN;
    rows.retain_mut(|s| {
        s.start = s.start.max(cursor);
        cursor = cursor.max(s.end);
        s.end > s.start
    });
}

fn intersect(windows: Vec<Span>, other: &[Span], sites: bool) -> Vec<Span> {
    let mut output = Vec::new();
    let mut index = 0;
    for mut window in windows {
        while index < other.len() && other[index].end <= window.start {
            index += 1
        }
        for row in &other[index..] {
            if row.start >= window.end {
                break;
            }
            if sites && browser(&window.app) != Some(&row.app) {
                continue;
            }
            let start = row.start.max(window.start);
            let end = row.end.min(window.end);
            if sites && window.start < start {
                output.push(Span::new(window.start, start, &window.app));
            }
            output.push(Span {
                start,
                end,
                app: window.app.clone(),
                site: row.site.clone(),
            });
            window.start = end;
        }
        if sites && window.start < window.end {
            output.push(window)
        }
    }
    output
}

pub(super) fn parse(bytes: &[u8], include_sites: bool) -> Result<Vec<Span>, String> {
    let export: Export = serde_json::from_slice(bytes).map_err(|_| "format")?;
    let mut device = None;
    let (mut windows, mut active, mut sites) = (Vec::new(), Vec::new(), Vec::new());
    for (id, bucket) in export.buckets {
        let tab = bucket.kind == "web.tab.current";
        if !(matches!(bucket.kind.as_str(), "currentwindow" | "afkstatus")
            || (include_sites && tab))
        {
            continue;
        }
        if bucket.hostname.is_empty() || bucket.hostname == "unknown" {
            if tab {
                continue;
            }
            return Err("device".into());
        }
        if device.get_or_insert(bucket.hostname.clone()) != &bucket.hostname {
            return Err("device".into());
        }
        for event in bucket.events {
            if !(0.0..=31. * 86400.).contains(&event.duration) {
                continue;
            }
            let Ok(time) = OffsetDateTime::parse(&event.timestamp, &Rfc3339) else {
                continue;
            };
            let start = time.unix_timestamp();
            let end = start + (event.duration + time.nanosecond() as f64 / 1e9).floor() as i64;
            if start >= end {
                continue;
            }
            let data = event.data;
            match bucket.kind.as_str() {
                "currentwindow" => {
                    if let Some(app) = data["app"].as_str().map(str::trim).filter(|s| {
                        !s.is_empty()
                            && s.len() <= 128
                            && !s.contains(['/', '\\'])
                            && !s.chars().any(char::is_control)
                    }) {
                        windows.push(Span::new(start, end, app));
                    }
                }
                "afkstatus" if data["status"] == "not-afk" => {
                    active.push(Span::new(start, end, ""))
                }
                "web.tab.current" => {
                    let Some(app) = ["chrome", "firefox"]
                        .into_iter()
                        .find(|b| id.starts_with(&format!("aw-watcher-web-{b}")))
                    else {
                        continue;
                    };
                    if let Some(site) = host(&data) {
                        sites.push(Span {
                            start,
                            end,
                            app: app.into(),
                            site: Some(site),
                        });
                    }
                }
                _ => {}
            }
        }
    }
    ordered(&mut windows);
    ordered(&mut active);
    ordered(&mut sites);
    let rows = intersect(windows, &active, false);
    if rows.is_empty() {
        return Err("empty".into());
    }
    Ok(intersect(rows, &sites, true))
}

pub(super) fn choose(recorder: &Recorder, include_sites: bool) -> Result<Option<i64>, String> {
    let id = recorder.session.lock().unwrap().generation;
    let Some(path) = rfd::FileDialog::new()
        .add_filter("ActivityWatch", &["json"])
        .pick_file()
    else {
        return Ok(None);
    };
    const LIMIT: u64 = 64 * 1024 * 1024;
    let file = std::fs::File::open(path).map_err(|_| "file")?;
    if !file.metadata().map_err(|_| "file")?.is_file() {
        return Err("file".into());
    }
    let mut bytes = Vec::new();
    file.take(LIMIT + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| "file")?;
    if bytes.len() > LIMIT as usize {
        return Err("large".into());
    }
    let rows = parse(&bytes, include_sites)?;
    let session = recorder.session.lock().unwrap();
    if session.generation != id {
        return Err("cancelled".into());
    }
    let mut db = open(&recorder.dir)?;
    save(&mut db, &rows, now())
        .map(Some)
        .map_err(|_| "save".into())
}
