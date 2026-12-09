//! Resolve the machine-local launcher configuration without storing credentials.

use std::env;
use std::ffi::OsStr;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Deserializer};

fn present<'de, D: Deserializer<'de>, T: Deserialize<'de>>(
    value: D,
) -> Result<Option<T>, D::Error> {
    T::deserialize(value).map(Some)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Bootstrap {
    schema_version: u8,
    repo_root: PathBuf,
    python_exe: PathBuf,
    data_dir: Option<String>,
    #[serde(default, deserialize_with = "present")]
    dev_mode: Option<bool>,
}

#[derive(Clone)]
pub(crate) struct Settings {
    pub(crate) repo_root: PathBuf,
    pub(crate) python_exe: PathBuf,
    pub(crate) data_dir: PathBuf,
    pub(crate) dev_mode: bool,
    pub(crate) allow_multi_instance: bool,
}

impl Settings {
    pub(crate) fn load() -> io::Result<Self> {
        let dev_build = tauri::is_dev();
        let explicit_data = env::var_os("DAAM_DATA_DIR")
            .filter(|value| !value.is_empty())
            .map(PathBuf::from);
        let local_data = env::var_os("LOCALAPPDATA").map(|value| PathBuf::from(value).join("DAAM"));
        let hint = Path::new(env!("CARGO_MANIFEST_DIR"))
            .ancestors()
            .nth(3)
            .expect("DAAM layout");
        let path = locate(
            env::var_os("DAAM_BOOTSTRAP_PATH")
                .filter(|value| !value.is_empty())
                .map(PathBuf::from),
            explicit_data.as_deref().or(local_data.as_deref()),
            dev_build.then_some(hint),
        )?;
        let bootstrap = parse_bootstrap(&path, &fs::read(&path)?)?;
        let repo_root = bootstrap.repo_root;
        let python_exe = repo_root.join(bootstrap.python_exe);
        if !python_exe.is_file() || !repo_root.join("backend/launcher.py").is_file() {
            return Err(io::Error::new(
                io::ErrorKind::NotFound,
                "bootstrap does not point to DAAM and python.exe",
            ));
        }
        let data_dir = explicit_data
            .or_else(|| bootstrap.data_dir.map(|path| repo_root.join(path)))
            .or(local_data)
            .ok_or_else(|| io::Error::other("DAAM data directory is missing"))?;
        let (dev_mode, allow_multi_instance) = development_flags(
            dev_build,
            bootstrap.dev_mode.unwrap_or(false),
            env::var_os("DAAM_DEV_MODE").as_deref(),
            env::var_os("DAAM_ALLOW_MULTI_INSTANCE").as_deref(),
        );
        Ok(Self {
            repo_root,
            python_exe,
            data_dir: std::path::absolute(data_dir)?,
            dev_mode,
            allow_multi_instance,
        })
    }
}

fn parse_bootstrap(path: &Path, contents: &[u8]) -> io::Result<Bootstrap> {
    let contents = contents.strip_prefix(b"\xef\xbb\xbf").unwrap_or(contents);
    let bootstrap: Bootstrap = serde_json::from_slice(contents).map_err(|error| {
        io::Error::new(
            io::ErrorKind::InvalidData,
            format!(
                "invalid DAAM bootstrap at {} (line {}, column {})",
                path.display(),
                error.line(),
                error.column(),
            ),
        )
    })?;
    if bootstrap.schema_version != 1 || !bootstrap.repo_root.is_absolute() {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "invalid DAAM bootstrap version or repo_root",
        ));
    }
    if bootstrap.python_exe.file_name().and_then(|name| name.to_str()) != Some("python.exe") {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "bootstrap python_exe must name python.exe",
        ));
    }
    if bootstrap.data_dir.as_ref().is_some_and(|path| path.trim().is_empty()) {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "bootstrap data_dir must be null or a non-blank path",
        ));
    }
    Ok(bootstrap)
}

fn development_flags(
    dev_build: bool,
    bootstrap_dev: bool,
    env_dev: Option<&OsStr>,
    env_multi: Option<&OsStr>,
) -> (bool, bool) {
    let dev_mode = dev_build && env_dev.map_or(bootstrap_dev, |value| value == "1");
    (dev_mode, dev_mode && env_multi.is_some_and(|value| value == "1"))
}

fn locate(
    explicit: Option<PathBuf>,
    data: Option<&Path>,
    dev_repo: Option<&Path>,
) -> io::Result<PathBuf> {
    if let Some(path) = explicit {
        return Ok(path);
    }
    for directory in [data, dev_repo].into_iter().flatten() {
        let path = directory.join("bootstrap.json");
        if path.try_exists()? {
            return Ok(path);
        }
    }
    Err(io::Error::new(
        io::ErrorKind::NotFound,
        "DAAM bootstrap.json was not found",
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn fixture() -> serde_json::Value {
        json!({
            "schema_version": 1,
            "repo_root": r"C:\DAAM",
            "python_exe": ".venv/Scripts/python.exe",
        })
    }

    #[test]
    fn data_dir_can_be_omitted_or_null() -> io::Result<()> {
        let mut input = fixture();
        let path = Path::new("bootstrap.json");
        assert!(parse_bootstrap(path, input.to_string().as_bytes())?.data_dir.is_none());
        input["data_dir"] = serde_json::Value::Null;
        assert!(parse_bootstrap(path, input.to_string().as_bytes())?.data_dir.is_none());
        Ok(())
    }

    #[test]
    fn data_dir_cannot_be_empty_or_whitespace() {
        let mut input = fixture();
        for value in ["", " \t\u{3000}"] {
            input["data_dir"] = json!(value);
            let result = parse_bootstrap(Path::new("bootstrap.json"), input.to_string().as_bytes());
            assert!(result.err().unwrap().to_string().contains("data_dir"));
        }
    }

    #[test]
    fn accepts_utf8_bom() -> io::Result<()> {
        let mut input = b"\xef\xbb\xbf".to_vec();
        input.extend_from_slice(fixture().to_string().as_bytes());
        assert_eq!(parse_bootstrap(Path::new("bootstrap.json"), &input)?.schema_version, 1);
        Ok(())
    }

    #[test]
    fn rejects_gui_python_executable() {
        let mut input = fixture();
        let python = input["python_exe"].as_str().unwrap().replace(".exe", "w.exe");
        input["python_exe"] = json!(python);
        let result = parse_bootstrap(Path::new("bootstrap.json"), input.to_string().as_bytes());
        assert!(result.err().unwrap().to_string().contains("must name python.exe"));
    }

    #[test]
    fn daam_bootstrap_path_takes_precedence() -> io::Result<()> {
        let explicit = PathBuf::from(r"C:\custom\explicit.json");
        let data = Path::new(r"C:\data");
        let repo = Path::new(r"C:\DAAM");
        assert_eq!(locate(Some(explicit.clone()), Some(data), Some(repo))?, explicit);
        Ok(())
    }

    #[test]
    fn only_dev_builds_can_enable_dev_options() {
        let enabled = Some(OsStr::new("1"));
        let disabled = Some(OsStr::new("0"));
        assert_eq!(development_flags(false, true, None, enabled), (false, false));
        assert_eq!(development_flags(false, false, enabled, enabled), (false, false));
        assert_eq!(development_flags(true, false, enabled, enabled), (true, true));
        assert_eq!(development_flags(true, true, None, None), (true, false));
        assert_eq!(development_flags(true, true, disabled, enabled), (false, false));
    }
}
