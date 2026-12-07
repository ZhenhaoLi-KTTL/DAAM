//! Resolve the machine-local launcher configuration without storing credentials.

use std::env;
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
    #[serde(default, deserialize_with = "present")]
    data_dir: Option<PathBuf>,
    #[serde(default, deserialize_with = "present")]
    dev_mode: Option<bool>,
}

pub(crate) struct Settings {
    pub(crate) repo_root: PathBuf,
    pub(crate) python_exe: PathBuf,
    pub(crate) data_dir: PathBuf,
    pub(crate) dev_mode: bool,
    pub(crate) allow_multi_instance: bool,
}

impl Settings {
    pub(crate) fn load() -> io::Result<Self> {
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
            tauri::is_dev().then_some(hint),
        )?;
        let contents = fs::read(&path)?;
        let contents = contents.strip_prefix(b"\xef\xbb\xbf").unwrap_or(&contents);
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
        let repo_root = bootstrap.repo_root;
        let python_exe = repo_root.join(bootstrap.python_exe);
        if python_exe.file_name().and_then(|name| name.to_str()) != Some("python.exe")
            || !python_exe.is_file()
            || !repo_root.join("backend/launcher.py").is_file()
        {
            return Err(io::Error::new(
                io::ErrorKind::NotFound,
                "bootstrap does not point to DAAM and python.exe",
            ));
        }
        let data_dir = explicit_data
            .or_else(|| bootstrap.data_dir.map(|path| repo_root.join(path)))
            .or(local_data)
            .ok_or_else(|| io::Error::other("DAAM data directory is missing"))?;
        let dev_mode =
            env::var_os("DAAM_DEV_MODE").map_or(bootstrap.dev_mode.unwrap_or(false), |v| v == "1");
        let allow_multi_instance =
            dev_mode && env::var_os("DAAM_ALLOW_MULTI_INSTANCE").is_some_and(|v| v == "1");
        Ok(Self {
            repo_root,
            python_exe,
            data_dir: std::path::absolute(data_dir)?,
            dev_mode,
            allow_multi_instance,
        })
    }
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
