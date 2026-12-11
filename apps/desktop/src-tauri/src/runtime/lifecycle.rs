//! Run the production Tauri setup and exit loop against an isolated backend.

use std::collections::BTreeSet;
use std::ffi::OsStr;
use std::os::windows::io::OwnedHandle;
use std::path::PathBuf;
use std::sync::mpsc;
use std::time::{Duration, Instant};

use tauri::{AppHandle, Listener, Manager, RunEvent};

use super::{shutdown, win_process, PublishedConfig, RestartReason, RuntimeConfig, Settings};
use crate::{build_app, get_runtime_config, handle_run_event, perform_rescue, with_runtime, Rescue};
use crate::{RUNTIME_RESTARTED, TRAY_ID, WINDOW_LABELS};

struct ExitOnDrop(AppHandle);

impl Drop for ExitOnDrop {
    fn drop(&mut self) {
        self.0.exit(0);
    }
}

fn capture_backend(app: &AppHandle) -> Result<(RuntimeConfig, Vec<OwnedHandle>), String> {
    with_runtime(app, |runtime| {
        let backend = runtime
            .backend
            .as_ref()
            .ok_or_else(|| std::io::Error::other("backend missing"))?;
        let members = backend.job.process_handles()?;
        assert!(!members.is_empty());
        Ok((backend.configuration.clone(), members))
    })
}

fn exercise_tray(
    app: &AppHandle,
    cycle: u32,
) -> Result<Vec<OwnedHandle>, Box<dyn std::error::Error>> {
    assert!(app.tray_by_id(TRAY_ID).is_some());
    assert_eq!(app.webview_windows().len(), WINDOW_LABELS.len());
    let mut browsers = BTreeSet::new();
    for label in WINDOW_LABELS {
        let window = app.get_webview_window(label).expect("required webview");
        let (send, receive) = mpsc::sync_channel(1);
        window.with_webview(move |webview| {
            let mut pid = 0;
            // Tauri invokes this callback on the thread owning the WebView2 controller.
            let result = unsafe {
                webview
                    .controller()
                    .CoreWebView2()
                    .and_then(|view| view.BrowserProcessId(&mut pid))
            };
            let _ = send.send(result.map(|()| pid));
        })?;
        let pid = receive.recv_timeout(Duration::from_secs(2))??;
        assert_ne!(pid, 0);
        if browsers.insert(pid) {
            println!("WATCH WEBVIEW2 {pid}");
        }
        window.hide()?;
    }
    let reason = if cycle % 2 == 0 {
        RestartReason::SafeMode
    } else {
        RestartReason::Restart
    };
    let safe_mode = matches!(reason, RestartReason::SafeMode);
    let (original, original_members) = capture_backend(app)?;
    assert_eq!(
        shutdown::system_status(original.port, &original.auth_token)?["safe_mode"],
        !safe_mode
    );
    let (send, receive) = mpsc::sync_channel(1);
    app.once(RUNTIME_RESTARTED, move |event| {
        let _ = send.send(event.payload().to_owned());
    });
    assert!(perform_rescue(app, Rescue::Restart(reason))?.is_none());
    let event: serde_json::Value =
        serde_json::from_str(&receive.recv_timeout(Duration::from_secs(2))?)?;
    assert_eq!(
        event,
        serde_json::json!({"reason": if safe_mode { "safe_mode" } else { "restart" }})
    );
    win_process::wait_for_exit(&original_members)?;

    let (current, replacement_members) = capture_backend(app)?;
    assert!(
        current.auth_token != original.auth_token,
        "restart reused its token"
    );
    assert!(shutdown::system_status(current.port, &original.auth_token).is_err());
    let status = shutdown::system_status(current.port, &current.auth_token)?;
    assert_eq!(status["safe_mode"], safe_mode);
    assert_eq!(
        status["active_provider"],
        if safe_mode { "l0_template" } else { "replay" }
    );
    let diagnostics = PathBuf::from(with_runtime(app, |_| {
        let workbench = app.get_webview_window("workbench_window").unwrap();
        let config = get_runtime_config(workbench, app.state::<PublishedConfig>())
            .map_err(std::io::Error::other)?;
        assert_eq!(config.auth_token, current.auth_token);
        perform_rescue(app, Rescue::ExportDiagnostics)
            .map(|path| path.unwrap())
            .map_err(std::io::Error::other)
    })?);
    assert!(diagnostics.is_file());
    assert_eq!(
        diagnostics.parent().unwrap().canonicalize()?,
        current.data_dir.join("diagnostics").canonicalize()?
    );
    Ok(replacement_members)
}

#[test]
#[ignore = "run via scripts/test_m1_lifecycle.py with isolated state and real WebView2"]
fn production_windows_tray_and_backend_exit_together() -> Result<(), Box<dyn std::error::Error>> {
    assert_eq!(
        std::env::var("DAAM_KEYRING_BACKEND").as_deref(),
        Ok("memory")
    );
    assert_eq!(std::env::var("DAAM_LLM_MODE").as_deref(), Ok("replay"));
    let cycle = std::env::var("DAAM_LIFECYCLE_CYCLE")?.parse::<u32>()?;
    assert!((1..=10).contains(&cycle));
    assert_eq!(
        std::env::var("DAAM_SAFE_MODE").as_deref(),
        Ok(if cycle % 2 == 0 { "0" } else { "1" })
    );
    let mut settings = Settings::load()?;
    let scratch = settings.repo_root.join(".tmp_run").canonicalize()?;
    assert_eq!(
        scratch.parent(),
        Some(settings.repo_root.canonicalize()?.as_path())
    );
    assert_eq!(settings.data_dir.file_name(), Some(OsStr::new("data")));
    let workspace = settings.data_dir.parent().unwrap().canonicalize()?;
    assert_eq!(workspace.parent(), Some(scratch.as_path()));
    assert!(
        !settings.data_dir.exists(),
        "GUI test needs a fresh data directory"
    );
    assert!(!settings.dev_mode);
    // Each test has isolated state and must avoid activating an existing desktop instance.
    settings.allow_multi_instance = true;
    let app = build_app(settings)?;
    let (send, receive) = mpsc::sync_channel(1);
    let start = Instant::now();
    let exit_code = app.run_return(move |app, event| {
        if matches!(event, RunEvent::Ready) {
            let app = app.clone();
            let send = send.clone();
            std::thread::spawn(move || {
                let _exit = ExitOnDrop(app.clone());
                let result = exercise_tray(&app, cycle).map_err(|error| error.to_string());
                let _ = send.send(result);
            });
        }
        handle_run_event(app, event);
    });
    assert_eq!(exit_code, 0);
    let members = receive.recv_timeout(Duration::from_secs(2))??;
    win_process::wait_for_exit(&members)?;
    println!(
        "PASS cycle {cycle}: safe_mode={}, Tauri and backend Jobs exited in {} ms",
        cycle % 2 == 0,
        start.elapsed().as_millis()
    );
    Ok(())
}
