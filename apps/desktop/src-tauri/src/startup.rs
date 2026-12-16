//! This launch only. The splash and its report must work before the core can answer.
use serde::Serialize;
use serde_json::{json, Value};
use std::fs::OpenOptions;
use std::io::{self, Write};
use std::path::Path;
use std::sync::{LazyLock, Mutex};
use std::time::Instant;
use tauri::AppHandle;
use tauri_plugin_dialog::DialogExt;

#[derive(Clone, Copy, Serialize, PartialEq, Debug)]
#[serde(rename_all = "camelCase")]
pub enum Step {
    Checking,
    Files,
    #[cfg(target_os = "macos")]
    Unlock,
    #[cfg(target_os = "macos")]
    Encryption,
    #[cfg(target_os = "macos")]
    Storage,
    Environment,
    Starting,
    SignIn,
    Memory,
    Requests,
    Search,
    Drafts,
    Ready,
    Window,
}

#[derive(Clone, Copy, Serialize, PartialEq, Debug)]
#[serde(rename_all = "camelCase")]
pub enum Issue {
    Busy,
    MissingFiles,
    Key,
    Profile,
    #[cfg(target_os = "macos")]
    Locked,
    #[cfg(target_os = "macos")]
    Encryption,
    #[cfg(target_os = "macos")]
    Storage,
    #[cfg(target_os = "macos")]
    Keychain,
    Launch,
    Version,
    Space,
    Access,
    Core,
    Retrying,
    TimedOut,
    Restarts,
    Window,
}

#[derive(Serialize)]
struct Event {
    ms: u64,
    step: Step,
    issue: Option<Issue>,
    exit: Option<i32>,
}

struct Startup {
    start: Instant,
    events: Vec<Event>,
    stopped: bool,
    opened: bool,
}

impl Startup {
    fn new() -> Self {
        Self {
            start: Instant::now(),
            events: vec![Event {
                ms: 0,
                step: Step::Checking,
                issue: None,
                exit: None,
            }],
            stopped: false,
            opened: false,
        }
    }

    fn current(&self) -> &Event {
        self.events.last().unwrap()
    }

    fn elapsed(&self) -> u64 {
        self.start.elapsed().as_millis() as u64
    }

    fn push(&mut self, step: Step, issue: Option<Issue>, exit: Option<i32>) {
        if self.stopped || self.opened {
            return;
        }
        if self.events.len() >= 128 {
            self.events.remove(0);
        }
        self.events.push(Event {
            ms: self.elapsed(),
            step,
            issue,
            exit,
        });
    }

    // Never relay arbitrary stderr, even on failure.
    fn signal(&mut self, line: &[u8]) {
        let step = match line {
            b"uuli: launch signIn" => Step::SignIn,
            b"uuli: launch memory" => Step::Memory,
            b"uuli: launch requests" => Step::Requests,
            b"uuli: launch search" => Step::Search,
            b"uuli: launch drafts" => Step::Drafts,
            b"uuli: launch ready" => Step::Ready,
            _ => {
                let issue = match line {
                    b"uuli: launch error version" => Issue::Version,
                    b"uuli: launch error space" => Issue::Space,
                    b"uuli: launch error access" => Issue::Access,
                    b"uuli: launch error core" | b"uuli: startup failed" => Issue::Core,
                    _ => return,
                };
                self.push(self.current().step, Some(issue), None);
                return;
            }
        };
        self.push(step, None, None);
    }

    fn status(&self) -> Value {
        let last = self.current();
        // A retry or timeout describes what happened next, not why startup failed.
        let issue = match last.issue {
            Some(Issue::Retrying | Issue::TimedOut | Issue::Restarts | Issue::Core) => self
                .events
                .iter()
                .rev()
                .filter_map(|event| event.issue)
                .find(|issue| matches!(issue, Issue::Version | Issue::Space | Issue::Access))
                .or(last.issue),
            other => other,
        };
        json!({"step":last.step, "issue":issue, "stopped":self.stopped,
            "seconds": self.elapsed().saturating_sub(last.ms)/1000})
    }

    fn report(&self, (major, minor, patch): (u64, u64, u64)) -> Value {
        let version = format!("{major}.{minor}.{patch}");
        json!({"format":1, "appVersion":version, "os":std::env::consts::OS,
            "arch":std::env::consts::ARCH, "elapsedMs":self.elapsed(),
            "stopped":self.stopped, "events":self.events})
    }
}

static START: LazyLock<Mutex<Startup>> = LazyLock::new(|| Mutex::new(Startup::new()));

pub fn step(step: Step) {
    START.lock().unwrap().push(step, None, None);
}

pub fn signal(line: &[u8]) {
    START.lock().unwrap().signal(line);
}

pub fn retry(exit: Option<i32>) {
    let mut state = START.lock().unwrap();
    let last = state.current().step;
    state.push(last, Some(Issue::Retrying), exit);
}

pub fn stop(issue: Issue) {
    let mut state = START.lock().unwrap();
    let last = state.current().step;
    state.push(last, Some(issue), None);
    state.stopped = true;
}

pub fn stopped() -> bool {
    START.lock().unwrap().stopped
}

pub fn opened() {
    START.lock().unwrap().opened = true;
}

// Only the local loading window holds these commands.
#[tauri::command]
pub fn launch_update(app: AppHandle, action: String, version: Option<String>) -> Value {
    let status = START.lock().unwrap().status();
    if status["stopped"] == true {
        if action == "quit" {
            app.exit(1);
        }
        return json!({"phase":"waiting","startup":status});
    }
    #[cfg(target_os = "macos")]
    let mut state = crate::update::launch_update(action, version);
    #[cfg(not(target_os = "macos"))]
    let mut state = {
        let _ = version;
        json!({"phase":"waiting"})
    };
    state["startup"] = status;
    state
}

fn write_new(path: &Path, report: &Value) -> io::Result<()> {
    let mut options = OpenOptions::new();
    options.create_new(true).write(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    options
        .open(path)?
        .write_all(&serde_json::to_vec_pretty(report)?)
}

// The snapshot is taken before the dialog. A slow launch can finish while it is open.
#[tauri::command]
pub async fn startup_export(app: AppHandle) -> &'static str {
    let version = &app.package_info().version;
    let report = START
        .lock()
        .unwrap()
        .report((version.major, version.minor, version.patch));
    #[cfg(target_os = "macos")]
    let report = {
        let mut snapshot = report;
        snapshot["macOS"] = json!(crate::server::macos_version());
        snapshot
    };
    let Some(file) = app
        .dialog()
        .file()
        .set_file_name("Uuli-startup.json")
        .add_filter("Startup report", &["json"])
        .blocking_save_file()
    else {
        return "cancelled";
    };
    let Ok(path) = file.into_path() else {
        return "failed";
    };
    match write_new(&path, &report) {
        Ok(()) => "saved",
        Err(e) if e.kind() == io::ErrorKind::AlreadyExists => "exists",
        Err(_) => "failed",
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_known_steps_and_failure_codes_reach_the_splash_and_report() {
        let mut state = Startup::new();
        state.signal(b"uuli: launch memory");
        state.signal(b"uuli: launch error version");
        state.signal(b"uuli: launch drafts /Users/private");
        state.signal(b"uuli: launch error private@example.invalid");
        assert_eq!(state.status()["step"], "memory");
        assert_eq!(state.status()["issue"], "version");
        state.push(Step::Memory, Some(Issue::Retrying), Some(2));
        assert_eq!(state.status()["issue"], "version");
        state.push(Step::Starting, None, None);
        state.signal(b"uuli: launch search");
        state.push(Step::Search, Some(Issue::Restarts), None);
        state.stopped = true;
        assert_eq!(state.status()["issue"], "version");
        state.signal(b"uuli: launch ready");
        assert_eq!(state.status()["step"], "search");
        let report = state.report((1, 3, 9));
        assert_eq!(report["appVersion"], "1.3.9");
        assert_eq!(report["events"][3]["exit"], 2);
        assert_eq!(report["events"].as_array().unwrap().len(), 7);
        assert!(!report.to_string().contains("private"));
        let path = std::env::temp_dir().join(format!(
            "uuli-test-{}.json",
            crate::server::new_key().unwrap()
        ));
        write_new(&path, &report).unwrap();
        assert_eq!(
            write_new(&path, &json!({})).unwrap_err().kind(),
            io::ErrorKind::AlreadyExists
        );
        assert_eq!(
            serde_json::from_slice::<Value>(&std::fs::read(&path).unwrap()).unwrap(),
            report
        );
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(
                std::fs::metadata(&path).unwrap().permissions().mode() & 0o777,
                0o600
            );
        }
        std::fs::remove_file(path).unwrap();
    }
}
