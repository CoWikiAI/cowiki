//! Profile-private screen time. A Space can neither start the recorder nor
//! choose its database. Sampling survives webview throttling while unfocused.
mod import;
mod store;
use rusqlite::Connection;
use std::{path::PathBuf, sync::Mutex};
use store::*;
use tauri::{Manager, State};

fn now() -> i64 {
    time::OffsetDateTime::now_utc().unix_timestamp()
}

#[derive(Default)]
struct Session {
    generation: u64,
    recording: Option<(Clock, Connection)>,
    failed: bool,
}

pub struct Recorder {
    dir: PathBuf,
    session: Mutex<Session>,
}

impl Recorder {
    pub fn new(dir: PathBuf) -> Self {
        Self {
            dir,
            session: Mutex::default(),
        }
    }

    #[cfg(any(target_os = "macos", test))]
    fn start(&self, at: i64) -> Result<u64, String> {
        let mut session = self.session.lock().unwrap();
        let db = open(&self.dir)?;
        expire(&db, at).map_err(|e| e.to_string())?;
        session.generation += 1;
        session.failed = false;
        session.recording = Some((Clock::default(), db));
        Ok(session.generation)
    }

    fn pause(&self) {
        let mut session = self.session.lock().unwrap();
        session.recording = None;
        session.failed = false;
        session.generation += 1;
    }

    #[cfg(any(target_os = "macos", test))]
    fn is_current(&self, id: u64) -> bool {
        let s = self.session.lock().unwrap();
        s.generation == id && s.recording.is_some()
    }

    // Check on the main thread immediately before reading NSWorkspace. Both the
    // webview timer and the queued read may resume long after the Mac wakes up.
    #[cfg(any(target_os = "macos", test))]
    fn may_sample(&self, id: u64, at: i64, until: Option<i64>) -> bool {
        let mut session = self.session.lock().unwrap();
        if session.generation != id || session.recording.is_none() {
            return false;
        }
        if until.is_some_and(|deadline| at >= deadline) {
            session.recording = None;
            session.generation += 1;
            return false;
        }
        true
    }

    #[cfg(any(target_os = "macos", test))]
    fn observe(&self, id: u64, at: i64, app: Option<String>) -> Result<(), String> {
        let mut session = self.session.lock().unwrap();
        if session.generation != id {
            return Ok(());
        }
        if let Some((clock, db)) = session.recording.as_mut() {
            if let Some(span) = clock.tick(at, app) {
                save(db, &[span], at).map_err(|e| e.to_string())?;
            }
        }
        Ok(())
    }
}

#[cfg(target_os = "macos")]
fn sample(app: tauri::AppHandle, id: u64, until: Option<i64>) {
    use std::time::Duration;
    let recorder = app.state::<Recorder>();
    #[cfg(debug_assertions)]
    let mut ticks = 0u64;
    while recorder.is_current(id) {
        let (tx, rx) = std::sync::mpsc::channel();
        let handle = app.clone();
        if app
            .run_on_main_thread(move || {
                let at = now();
                if handle.state::<Recorder>().may_sample(id, at, until) {
                    let _ = tx.send((at, foreground()));
                }
            })
            .is_err()
        {
            break;
        }
        // There is at most one queued main-thread read. If the Mac sleeps
        // while it is pending, Clock discards the gap when the UI resumes.
        let Ok((at, name)) = rx.recv() else {
            break;
        };
        if recorder.observe(id, at, name).is_err() {
            break;
        }
        // Opt-in debug heartbeat: verify the worker even while the user is
        // away. No window or application information leaves the database.
        #[cfg(debug_assertions)]
        if until.is_some() && std::env::var_os("COWIKI_TIME_HEALTH").is_some() {
            ticks += 1;
            if ticks == 1 || ticks.is_multiple_of(12) {
                let _ = std::fs::write(recorder.dir.join("last-tick"), format!("{at} {ticks}"));
            }
        }
        std::thread::sleep(Duration::from_secs(5));
    }
    let mut session = recorder.session.lock().unwrap();
    if session.generation == id {
        session.recording = None;
        session.failed = true;
    }
}

#[tauri::command]
pub fn activity_tracking(
    app: tauri::AppHandle,
    recorder: State<'_, Recorder>,
    enabled: bool,
    until: Option<i64>,
) -> Result<(), String> {
    recorder.pause();
    if !enabled {
        return Ok(());
    }
    #[cfg(target_os = "macos")]
    {
        let at = now();
        if until.is_some_and(|deadline| deadline <= at) {
            return Err("Recording period ended".into());
        }
        let id = recorder.start(at)?;
        std::thread::Builder::new()
            .name("screen-time".into())
            .spawn(move || sample(app, id, until))
            .map_err(|e| {
                recorder.pause();
                e.to_string()
            })?;
        Ok(())
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (app, until);
        Err("macOS required".into())
    }
}

#[derive(serde::Serialize)]
pub struct Snapshot {
    rows: Vec<Span>,
    failed: bool,
    recording: bool,
    active: bool,
}

#[tauri::command]
pub fn activity_read(
    recorder: State<'_, Recorder>,
    start: i64,
    end: i64,
) -> Result<Snapshot, String> {
    if end <= start || end.saturating_sub(start) > 9 * 86400 {
        return Err("invalid range".into());
    }
    let rows = if recorder.dir.exists() {
        let db = open(&recorder.dir)?;
        expire(&db, now()).map_err(|e| e.to_string())?;
        read(&db, start, end).map_err(|e| e.to_string())?
    } else {
        Vec::new()
    };
    let s = recorder.session.lock().unwrap();
    Ok(Snapshot {
        rows,
        failed: s.failed,
        recording: s.recording.is_some(),
        active: s.recording.as_ref().is_some_and(|(c, _)| c.0.is_some()),
    })
}

#[tauri::command]
pub async fn activity_import(
    app: tauri::AppHandle,
    include_sites: bool,
) -> Result<Option<i64>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        import::choose(&app.state::<Recorder>(), include_sites)
    })
    .await
    .map_err(|_| "import".to_owned())?
}

#[tauri::command]
pub fn activity_clear(recorder: State<'_, Recorder>) -> Result<(), String> {
    recorder.pause();
    if recorder.dir.exists() {
        clear(&open(&recorder.dir)?).map_err(|e| e.to_string())?
    }
    Ok(())
}

#[derive(Default)]
struct Clock(Option<(i64, String)>);

#[cfg(any(target_os = "macos", test))]
impl Clock {
    fn tick(&mut self, at: i64, app: Option<String>) -> Option<Span> {
        let old = self.0.take();
        self.0 = Some((at, app?));
        let (start, name) = old?;
        (at > start && at - start <= 10).then(|| Span::new(start, at, &name))
    }
}

#[cfg(any(target_os = "macos", test))]
fn active(idle: f64, locked: bool, on_console: bool) -> bool {
    (0.0..120.0).contains(&idle) && !locked && on_console
}

#[cfg(target_os = "macos")]
fn foreground() -> Option<String> {
    current_app(idle_seconds())
}

#[cfg(target_os = "macos")]
fn idle_seconds() -> f64 {
    use objc2_core_graphics::{CGEventSource, CGEventSourceStateID, CGEventType};
    CGEventSource::seconds_since_last_event_type(
        CGEventSourceStateID::CombinedSessionState,
        CGEventType(u32::MAX),
    )
}

#[cfg(target_os = "macos")]
fn current_app(idle: f64) -> Option<String> {
    use objc2_app_kit::NSWorkspace;
    use objc2_core_foundation::{CFBoolean, CFString, CFType};
    use objc2_core_graphics::CGSessionCopyCurrentDictionary;
    let session = CGSessionCopyCurrentDictionary()?;
    // SAFETY: Quartz returns a CF property-list dictionary with string keys.
    // Type-check each value before using it. A missing console session is idle.
    let values = unsafe { session.cast_unchecked::<CFString, CFType>() };
    let flag = |key: &str| {
        values
            .get(&CFString::from_str(key))?
            .downcast_ref::<CFBoolean>()
            .map(|v| v.as_bool())
    };
    if !active(
        idle,
        flag("CGSSessionScreenIsLocked").unwrap_or(false),
        flag("kCGSSessionOnConsoleKey")?,
    ) {
        return None;
    }
    let app = NSWorkspace::sharedWorkspace().frontmostApplication()?;
    let id = app.bundleIdentifier()?.to_string();
    if matches!(
        id.as_str(),
        "com.apple.loginwindow"
            | "com.apple.ScreenSaver.Engine"
            | "com.apple.ScreenSaver.Engine.legacy"
    ) {
        return None;
    }
    let label = app.localizedName()?.to_string();
    (!label.is_empty()).then_some(label)
}

#[cfg(test)]
mod tests;
