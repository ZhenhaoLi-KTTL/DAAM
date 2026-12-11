//! Connect the Tauri process lifetime to the Python launcher contract.

use std::ffi::OsStr;
use std::fs::File;
use std::io::{self, BufRead, BufReader, Read};
use std::path::PathBuf;
use std::sync::{mpsc, Arc, PoisonError, RwLock};
use std::thread;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};

use crate::bootstrap::Settings;
use crate::shutdown::{self, ShutdownReason};
use crate::win_process;

const PROTOCOL: &str = "m0-v1";
const READY_TIMEOUT: Duration = Duration::from_secs(10);
const SHUTDOWN_TIMEOUT: Duration = Duration::from_secs(2);
const MAX_READY: u64 = 1024;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Ready {
    event: String,
    host: String,
    port: u16,
    pid: u32,
    protocol_version: String,
}

#[derive(Clone, Serialize)]
pub(crate) struct RuntimeConfig {
    http_base_url: String,
    ws_url: String,
    port: u16,
    auth_token: String,
    data_dir: PathBuf,
    dev_mode: bool,
    protocol_version: &'static str,
}

impl RuntimeConfig {
    pub(crate) fn export_diagnostics(&self) -> io::Result<String> {
        shutdown::export_diagnostics(self.port, &self.auth_token)
    }
}

#[derive(Clone, Default)]
pub(crate) struct PublishedConfig(Arc<RwLock<Option<RuntimeConfig>>>);

impl PublishedConfig {
    pub(crate) fn get(&self) -> Option<RuntimeConfig> {
        self.0.read().unwrap_or_else(PoisonError::into_inner).clone()
    }

    fn set(&self, config: Option<RuntimeConfig>) {
        *self.0.write().unwrap_or_else(PoisonError::into_inner) = config;
    }
}

#[derive(Clone, Copy, Serialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum RestartReason {
    Restart,
    SafeMode,
}

#[derive(Clone, Serialize)]
pub(crate) struct RuntimeRestarted {
    pub(crate) reason: RestartReason,
}

pub(crate) struct Runtime {
    settings: Settings,
    backend: Option<Backend>,
    published: PublishedConfig,
    closing: bool,
}

impl Runtime {
    pub(crate) fn start(settings: Settings, safe_mode: bool) -> io::Result<Self> {
        let backend = Backend::start(&settings, safe_mode)?;
        let published = PublishedConfig::default();
        published.set(Some(backend.configuration.clone()));
        Ok(Self {
            settings,
            backend: Some(backend),
            published,
            closing: false,
        })
    }

    pub(crate) fn published_config(&self) -> PublishedConfig {
        self.published.clone()
    }

    pub(crate) fn restart(
        &mut self,
        reason: RestartReason,
    ) -> io::Result<(RuntimeRestarted, Option<io::Error>)> {
        if self.closing {
            return Err(io::Error::other("DAAM is exiting"));
        }
        let mut previous = None;
        if let Some(backend) = self.backend.take() {
            previous = Some(if backend.safe_mode {
                RestartReason::SafeMode
            } else {
                RestartReason::Restart
            });
            if let Err(error) = backend.stop(ShutdownReason::Restart) {
                self.published.set(None);
                return Err(error);
            }
        }
        // Publish only a ready replacement, keeping config reads independent of lifecycle I/O.
        let replacement = start_replacement(reason, previous, |mode| {
            Backend::start(&self.settings, matches!(mode, RestartReason::SafeMode))
        });
        match replacement {
            Ok((backend, reason, warning)) => {
                self.published.set(Some(backend.configuration.clone()));
                self.backend = Some(backend);
                Ok((RuntimeRestarted { reason }, warning))
            }
            Err(error) => {
                self.published.set(None);
                Err(error)
            }
        }
    }

    pub(crate) fn close(&mut self) -> io::Result<()> {
        self.closing = true;
        self.published.set(None);
        if let Some(backend) = self.backend.take() {
            backend.stop(ShutdownReason::AppExit)?;
        }
        Ok(())
    }
}

fn start_replacement<T>(
    requested: RestartReason,
    previous: Option<RestartReason>,
    mut start: impl FnMut(RestartReason) -> io::Result<T>,
) -> io::Result<(T, RestartReason, Option<io::Error>)> {
    match start(requested) {
        Ok(backend) => Ok((backend, requested, None)),
        Err(error) => {
            let Some(previous) = previous else {
                return Err(error);
            };
            match start(previous) {
                Ok(backend) => Ok((backend, previous, Some(error))),
                Err(recovery) => Err(io::Error::other(format!(
                    "DAAM backend restart failed: {error}. Recovery failed: {recovery}"
                ))),
            }
        }
    }
}

struct Backend {
    job: win_process::Job,
    configuration: RuntimeConfig,
    safe_mode: bool,
}

impl Backend {
    fn start(settings: &Settings, safe_mode: bool) -> io::Result<Self> {
        let token = win_process::token()?;
        let log = settings.data_dir.join("logs");
        let (job, stdout) = win_process::start(
            &settings.python_exe,
            &settings.repo_root,
            &log,
            &[
                ("DAAM_AUTH_TOKEN", OsStr::new(&token)),
                ("DAAM_DATA_DIR", settings.data_dir.as_os_str()),
                (
                    "DAAM_DEV_MODE",
                    OsStr::new(if settings.dev_mode { "1" } else { "0" }),
                ),
                (
                    "DAAM_SAFE_MODE",
                    OsStr::new(if safe_mode { "1" } else { "0" }),
                ),
                ("NO_PROXY", OsStr::new("127.0.0.1,localhost,::1")),
            ],
        )?;
        let ready = await_ready(stdout)?;
        if !job.contains(ready.pid)? {
            return Err(io::Error::other(
                "Python interpreter is outside the DAAM Job Object",
            ));
        }
        let address = format!("127.0.0.1:{}", ready.port);
        Ok(Self {
            job,
            configuration: RuntimeConfig {
                http_base_url: format!("http://{address}"),
                ws_url: format!("ws://{address}/ws"),
                port: ready.port,
                auth_token: token,
                data_dir: settings.data_dir.clone(),
                dev_mode: settings.dev_mode,
                protocol_version: PROTOCOL,
            },
            safe_mode,
        })
    }

    fn stop(self, reason: ShutdownReason) -> io::Result<()> {
        let deadline = Instant::now() + SHUTDOWN_TIMEOUT;
        let graceful = shutdown::request_shutdown(
            self.configuration.port,
            &self.configuration.auth_token,
            reason,
            deadline,
        )
        .and_then(|()| self.wait_for_job(deadline));
        if graceful.is_err() {
            // Confirm the old process tree released its sockets before reuse of a dev port.
            self.job.terminate()?;
            self.wait_for_job(Instant::now() + SHUTDOWN_TIMEOUT)?;
            eprintln!("DAAM used Job Object cleanup for the backend");
        }
        Ok(())
    }

    fn wait_for_job(&self, deadline: Instant) -> io::Result<()> {
        loop {
            if self.job.active_processes()? == 0 {
                return Ok(());
            }
            let left = deadline.saturating_duration_since(Instant::now());
            if left.is_zero() {
                return Err(io::Error::new(
                    io::ErrorKind::TimedOut,
                    "DAAM backend did not exit in time",
                ));
            }
            thread::sleep(left.min(Duration::from_millis(10)));
        }
        // Dropping the last Job handle also tears down the tree on failure.
    }
}

fn await_ready(stdout: File) -> io::Result<Ready> {
    let (send, receive) = mpsc::sync_channel(1);
    thread::Builder::new()
        .name("daam-backend-stdout".into())
        .spawn(move || {
            let mut reader = BufReader::new(stdout);
            let mut line = Vec::new();
            let result = reader
                .by_ref()
                .take(MAX_READY)
                .read_until(b'\n', &mut line)
                .and_then(|_| parse_ready(&line));
            let _ = send.send(result);
            let _ = io::copy(&mut reader, &mut io::sink());
        })?;
    receive
        .recv_timeout(READY_TIMEOUT)
        .map_err(|_| io::Error::new(io::ErrorKind::TimedOut, "DAAM backend readiness timed out"))?
}

fn parse_ready(line: &[u8]) -> io::Result<Ready> {
    let invalid = || io::Error::new(io::ErrorKind::InvalidData, "invalid DAAM readiness event");
    if !line.ends_with(b"\n") {
        return Err(invalid());
    }
    let ready: Ready = serde_json::from_slice(line).map_err(|_| invalid())?;
    if ready.event != "ready"
        || ready.host != "127.0.0.1"
        || ready.port == 0
        || ready.pid == 0
        || ready.protocol_version != PROTOCOL
    {
        return Err(invalid());
    }
    Ok(ready)
}

#[cfg(all(test, feature = "custom-protocol"))]
mod lifecycle;

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::path::Path;

    #[test]
    fn ready_must_match_the_frozen_protocol() {
        let good = b"{\"event\":\"ready\",\"host\":\"127.0.0.1\",\"port\":18765,\"pid\":42,\"protocol_version\":\"m0-v1\"}\n";
        assert_eq!(parse_ready(good).unwrap().port, 18765);
        assert!(parse_ready(&good[..good.len() - 1]).is_err());
        for (old, new) in [("127.0.0.1", "0.0.0.0"), ("18765", "0"), ("m0-v1", "m1-v1")] {
            let frame = std::str::from_utf8(good).unwrap().replace(old, new);
            assert!(parse_ready(frame.as_bytes()).is_err());
        }
    }

    #[test]
    fn tray_restart_payload_contains_only_the_reason() {
        for (reason, value) in [
            (RestartReason::Restart, "restart"),
            (RestartReason::SafeMode, "safe_mode"),
        ] {
            assert_eq!(
                serde_json::to_value(RuntimeRestarted { reason }).unwrap(),
                serde_json::json!({"reason": value})
            );
        }
    }

    #[test]
    fn failed_restart_recovers_the_previous_mode_and_reports_the_original_error() {
        let mut attempted = Vec::new();
        let (backend, actual, warning) = start_replacement(
            RestartReason::SafeMode,
            Some(RestartReason::Restart),
            |mode| {
                attempted.push(matches!(mode, RestartReason::SafeMode));
                if attempted.len() == 1 {
                    return Err(io::Error::other("replacement did not start"));
                }
                Ok("ready backend")
            },
        )
        .unwrap();
        assert_eq!(attempted, [true, false]);
        assert_eq!(backend, "ready backend");
        assert_eq!(
            serde_json::to_value(RuntimeRestarted { reason: actual }).unwrap(),
            serde_json::json!({"reason": "restart"})
        );
        assert_eq!(warning.unwrap().to_string(), "replacement did not start");
    }

    #[test]
    fn recovery_cannot_publish_a_failed_backend_and_tray_can_retry() {
        let error = start_replacement::<()>(
            RestartReason::Restart,
            Some(RestartReason::SafeMode),
            |mode| match mode {
                RestartReason::Restart => Err(io::Error::other("start failed")),
                RestartReason::SafeMode => Err(io::Error::other("fallback failed")),
            },
        )
        .err()
        .unwrap();
        assert!(error.to_string().contains("start failed"));
        assert!(error.to_string().contains("fallback failed"));
        let (backend, reason, warning) =
            start_replacement(RestartReason::SafeMode, None, |_| Ok("ready backend")).unwrap();
        assert_eq!(backend, "ready backend");
        assert!(matches!(reason, RestartReason::SafeMode));
        assert!(warning.is_none());
    }

    #[test]
    #[ignore = "requires the checkout's uv environment and DAAM_KEYRING_BACKEND=memory"]
    fn windows_job_reclaims_backend_when_owner_drops() -> io::Result<()> {
        assert_eq!(
            std::env::var("DAAM_KEYRING_BACKEND").as_deref(),
            Ok("memory")
        );
        assert_eq!(std::env::var("DAAM_LLM_MODE").as_deref(), Ok("replay"));
        let repo = Path::new(env!("CARGO_MANIFEST_DIR"))
            .ancestors()
            .nth(3)
            .unwrap();
        let scratch = repo.join(".tmp_run");
        let unique = format!("tauri-lifecycle-{}", &win_process::token()?[..16]);
        fs::create_dir_all(&scratch)?;
        let scratch = scratch.canonicalize()?;
        assert_eq!(scratch.parent(), Some(repo.canonicalize()?.as_path()));
        let directory = scratch.join(unique);
        fs::create_dir(&directory)?;
        let directory = directory.canonicalize()?;
        assert_eq!(directory.parent(), Some(scratch.as_path()));
        struct Cleanup(PathBuf);
        impl Drop for Cleanup {
            fn drop(&mut self) {
                if self.0.canonicalize().as_ref().ok() == Some(&self.0) {
                    let _ = fs::remove_dir_all(&self.0);
                }
            }
        }
        let _cleanup = Cleanup(directory.clone());
        let settings = Settings {
            repo_root: repo.to_owned(),
            python_exe: repo.join(".venv/Scripts/python.exe"),
            data_dir: directory,
            dev_mode: false,
            allow_multi_instance: false,
        };

        let backend = Backend::start(&settings, false)?;
        let members = backend.job.process_handles()?;
        assert!(!members.is_empty());
        drop(backend);
        win_process::wait_for_exit(&members)?;
        println!(
            "PASS Job close reclaimed {} processes without HTTP shutdown",
            members.len()
        );
        Ok(())
    }
}
