//! Connect the Tauri process lifetime to the Python launcher contract.

use std::ffi::OsStr;
use std::fs::File;
use std::io::{self, BufRead, BufReader, Read};
use std::path::PathBuf;
use std::sync::mpsc;
use std::thread;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};

use crate::bootstrap::Settings;
use crate::{shutdown, win_process};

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

pub(crate) struct Backend {
    job: win_process::Job,
    configuration: RuntimeConfig,
}

impl Backend {
    pub(crate) fn start(settings: &Settings) -> io::Result<Self> {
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
        })
    }

    pub(crate) fn config(&self) -> &RuntimeConfig {
        &self.configuration
    }

    pub(crate) fn stop(self) -> io::Result<()> {
        let deadline = Instant::now() + SHUTDOWN_TIMEOUT;
        shutdown::request_shutdown(
            self.configuration.port,
            &self.configuration.auth_token,
            deadline,
        )?;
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
    #[ignore = "requires this checkout's uv environment and DAAM_KEYRING_BACKEND=memory"]
    fn windows_job_owns_backend_through_exit_and_forced_cleanup() -> io::Result<()> {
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
        let directory = scratch.join(unique);
        fs::create_dir_all(&directory)?;
        let scratch = scratch.canonicalize()?;
        let directory = directory.canonicalize()?;
        assert_eq!(scratch.parent(), Some(repo.canonicalize()?.as_path()));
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

        for cycle in 1..=10 {
            let backend = Backend::start(&settings)?;
            let members = backend.job.process_handles()?;
            assert!(!members.is_empty());
            let start = Instant::now();
            backend.stop()?;
            win_process::wait_for_exit(&members)?;
            println!(
                "PASS graceful cycle {cycle}: {} processes exited in {} ms",
                members.len(),
                start.elapsed().as_millis()
            );
        }

        let backend = Backend::start(&settings)?;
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
