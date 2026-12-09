//! Create the backend inside a kill-on-close job before its first instruction.

use std::env;
use std::ffi::{OsStr, OsString};
use std::fs::{self, File};
use std::io;
use std::os::windows::ffi::OsStrExt;
use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
use std::path::Path;
use std::ptr::{null, null_mut};

use windows_sys::Win32::Foundation::{
    SetHandleInformation, GENERIC_READ, HANDLE, HANDLE_FLAG_INHERIT, INVALID_HANDLE_VALUE,
};
use windows_sys::Win32::Security::Cryptography::{
    BCryptGenRandom, BCRYPT_USE_SYSTEM_PREFERRED_RNG,
};
use windows_sys::Win32::Security::SECURITY_ATTRIBUTES;
use windows_sys::Win32::Storage::FileSystem::{
    CreateFileW, FILE_APPEND_DATA, FILE_ATTRIBUTE_NORMAL, FILE_SHARE_DELETE, FILE_SHARE_READ,
    FILE_SHARE_WRITE, OPEN_ALWAYS, OPEN_EXISTING,
};
use windows_sys::Win32::System::JobObjects::{
    CreateJobObjectW, IsProcessInJob, JobObjectBasicAccountingInformation,
    JobObjectExtendedLimitInformation, QueryInformationJobObject, SetInformationJobObject,
    TerminateJobObject,
    JOBOBJECT_BASIC_ACCOUNTING_INFORMATION, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
    JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
};
use windows_sys::Win32::System::Pipes::CreatePipe;
use windows_sys::Win32::System::Threading::{
    CreateProcessW, DeleteProcThreadAttributeList, InitializeProcThreadAttributeList, OpenProcess,
    UpdateProcThreadAttribute, CREATE_NO_WINDOW, CREATE_UNICODE_ENVIRONMENT,
    EXTENDED_STARTUPINFO_PRESENT, LPPROC_THREAD_ATTRIBUTE_LIST, PROCESS_INFORMATION,
    PROCESS_QUERY_LIMITED_INFORMATION, PROC_THREAD_ATTRIBUTE_HANDLE_LIST,
    PROC_THREAD_ATTRIBUTE_JOB_LIST, STARTF_USESTDHANDLES, STARTUPINFOEXW,
};

const LOG_ROTATE_BYTES: u64 = 25 * 1024 * 1024;

pub(crate) struct Job(OwnedHandle);

impl Job {
    fn new() -> io::Result<Self> {
        // The job itself is deliberately not inheritable.
        let handle = owned(unsafe { CreateJobObjectW(null(), null()) })?;
        let mut limits = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
        limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        check(unsafe {
            SetInformationJobObject(
                handle.as_raw_handle(),
                JobObjectExtendedLimitInformation,
                (&limits as *const JOBOBJECT_EXTENDED_LIMIT_INFORMATION).cast(),
                size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
            )
        })?;
        Ok(Self(handle))
    }

    pub(crate) fn terminate(&self) -> io::Result<()> {
        check(unsafe { TerminateJobObject(self.0.as_raw_handle(), 1) })
    }

    pub(crate) fn active_processes(&self) -> io::Result<u32> {
        let mut info = JOBOBJECT_BASIC_ACCOUNTING_INFORMATION::default();
        check(unsafe {
            QueryInformationJobObject(
                self.0.as_raw_handle(),
                JobObjectBasicAccountingInformation,
                (&mut info as *mut JOBOBJECT_BASIC_ACCOUNTING_INFORMATION).cast(),
                size_of::<JOBOBJECT_BASIC_ACCOUNTING_INFORMATION>() as u32,
                null_mut(),
            )
        })?;
        Ok(info.ActiveProcesses)
    }

    pub(crate) fn contains(&self, pid: u32) -> io::Result<bool> {
        let process = owned(unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid) })?;
        let mut member = 0;
        check(unsafe {
            IsProcessInJob(process.as_raw_handle(), self.0.as_raw_handle(), &mut member)
        })?;
        Ok(member != 0)
    }
}

struct Attributes<'a> {
    storage: Vec<usize>,
    _values: [&'a [HANDLE]; 2],
}

impl<'a> Attributes<'a> {
    fn new(jobs: &'a [HANDLE], stdio: &'a [HANDLE]) -> io::Result<Self> {
        let mut length = 0;
        // The size-only call returns failure while reporting the required capacity.
        unsafe { InitializeProcThreadAttributeList(null_mut(), 2, 0, &mut length) };
        if length == 0 {
            return Err(io::Error::last_os_error());
        }
        let mut storage = vec![0usize; length.div_ceil(size_of::<usize>())];
        check(unsafe {
            InitializeProcThreadAttributeList(storage.as_mut_ptr().cast(), 2, 0, &mut length)
        })?;
        let mut attributes = Self {
            storage,
            _values: [jobs, stdio],
        };
        for (key, values) in [
            (PROC_THREAD_ATTRIBUTE_JOB_LIST, jobs),
            (PROC_THREAD_ATTRIBUTE_HANDLE_LIST, stdio),
        ] {
            check(unsafe {
                UpdateProcThreadAttribute(
                    attributes.pointer(),
                    0,
                    key as usize,
                    values.as_ptr().cast(),
                    size_of_val(values),
                    null_mut(),
                    null_mut(),
                )
            })?;
        }
        Ok(attributes)
    }

    fn pointer(&mut self) -> LPPROC_THREAD_ATTRIBUTE_LIST {
        self.storage.as_mut_ptr().cast()
    }
}

impl Drop for Attributes<'_> {
    fn drop(&mut self) {
        unsafe { DeleteProcThreadAttributeList(self.pointer()) };
    }
}

pub(crate) fn start(
    python: &Path,
    repo: &Path,
    log_dir: &Path,
    overrides: &[(&str, &OsStr)],
) -> io::Result<(Job, File)> {
    fs::create_dir_all(log_dir)?;
    let log = log_dir.join("backend.log");
    if log
        .metadata()
        .is_ok_and(|file| file.len() >= LOG_ROTATE_BYTES)
    {
        // An external reader may still have the file open without delete sharing.
        if let Err(error) = fs::rename(&log, log_dir.join("backend.log.bak")) {
            eprintln!("DAAM kept the current backend.log because rotation failed: {error}");
        }
    }
    let job = Job::new()?;
    let inherit = SECURITY_ATTRIBUTES {
        nLength: size_of::<SECURITY_ATTRIBUTES>() as u32,
        lpSecurityDescriptor: null_mut(),
        bInheritHandle: 1,
    };
    let stdin = owned(unsafe {
        CreateFileW(
            wide(OsStr::new("NUL")).as_ptr(),
            GENERIC_READ,
            FILE_SHARE_READ | FILE_SHARE_WRITE,
            &inherit,
            OPEN_EXISTING,
            FILE_ATTRIBUTE_NORMAL,
            null_mut(),
        )
    })?;
    let stderr = owned(unsafe {
        CreateFileW(
            wide(log.as_os_str()).as_ptr(),
            FILE_APPEND_DATA,
            FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
            &inherit,
            OPEN_ALWAYS,
            FILE_ATTRIBUTE_NORMAL,
            null_mut(),
        )
    })?;
    let (mut read, mut write) = (null_mut(), null_mut());
    check(unsafe { CreatePipe(&mut read, &mut write, &inherit, 0) })?;
    let (read, write) = (owned(read)?, owned(write)?);
    check(unsafe { SetHandleInformation(read.as_raw_handle(), HANDLE_FLAG_INHERIT, 0) })?;
    let jobs = [job.0.as_raw_handle()];
    let stdio = [
        stdin.as_raw_handle(),
        write.as_raw_handle(),
        stderr.as_raw_handle(),
    ];
    let mut attributes = Attributes::new(&jobs, &stdio)?;
    let mut startup = STARTUPINFOEXW::default();
    startup.StartupInfo.cb = size_of::<STARTUPINFOEXW>() as u32;
    startup.StartupInfo.dwFlags = STARTF_USESTDHANDLES;
    startup.StartupInfo.hStdInput = stdio[0];
    startup.StartupInfo.hStdOutput = stdio[1];
    startup.StartupInfo.hStdError = stdio[2];
    startup.lpAttributeList = attributes.pointer();

    let mut args = OsString::from("\"");
    args.push(python);
    args.push("\" -m backend.launcher");
    let mut args = wide(&args);
    let mut process = PROCESS_INFORMATION::default();
    let environment = environment_block(overrides);
    // All pointers remain valid through this call. Only the listed stdio handles are inherited.
    check(unsafe {
        CreateProcessW(
            wide(python.as_os_str()).as_ptr(),
            args.as_mut_ptr(),
            null(),
            null(),
            1,
            CREATE_NO_WINDOW | CREATE_UNICODE_ENVIRONMENT | EXTENDED_STARTUPINFO_PRESENT,
            environment.as_ptr().cast(),
            wide(repo.as_os_str()).as_ptr(),
            &startup.StartupInfo,
            &mut process,
        )
    })?;
    drop(owned(process.hProcess)?);
    drop(owned(process.hThread)?);
    Ok((job, File::from(read)))
}

pub(crate) fn token() -> io::Result<String> {
    let mut bytes = [0u8; 32];
    let status = unsafe {
        BCryptGenRandom(
            null_mut(),
            bytes.as_mut_ptr(),
            bytes.len() as u32,
            BCRYPT_USE_SYSTEM_PREFERRED_RNG,
        )
    };
    if status < 0 {
        return Err(io::Error::other(
            "Windows could not generate the DAAM token",
        ));
    }
    const HEX: &[u8] = b"0123456789abcdef";
    Ok(bytes
        .into_iter()
        .flat_map(|byte| {
            [
                char::from(HEX[(byte >> 4) as usize]),
                char::from(HEX[(byte & 15) as usize]),
            ]
        })
        .collect())
}

fn environment_block(overrides: &[(&str, &OsStr)]) -> Vec<u16> {
    let mut vars: Vec<_> = env::vars_os()
        .filter(|(key, _)| {
            !overrides
                .iter()
                .any(|(name, _)| key.eq_ignore_ascii_case(name))
        })
        .collect();
    vars.extend(
        overrides
            .iter()
            .map(|(key, value)| (OsString::from(key), value.to_os_string())),
    );
    vars.sort_by_cached_key(|(key, _)| key.to_string_lossy().to_uppercase());
    let mut block = Vec::new();
    for (mut key, value) in vars {
        key.push("=");
        key.push(value);
        block.extend(wide(&key));
    }
    block.push(0);
    block
}

fn wide(value: &OsStr) -> Vec<u16> {
    value.encode_wide().chain([0]).collect()
}

fn owned(raw: HANDLE) -> io::Result<OwnedHandle> {
    if raw.is_null() || raw == INVALID_HANDLE_VALUE {
        return Err(io::Error::last_os_error());
    }
    // Callers transfer a fresh, owned Win32 handle.
    Ok(unsafe { OwnedHandle::from_raw_handle(raw) })
}

fn check(result: i32) -> io::Result<()> {
    if result == 0 {
        Err(io::Error::last_os_error())
    } else {
        Ok(())
    }
}

#[cfg(test)]
impl Job {
    pub(crate) fn process_handles(&self) -> io::Result<Vec<OwnedHandle>> {
        use windows_sys::Win32::System::JobObjects::JobObjectBasicProcessIdList;
        use windows_sys::Win32::System::Threading::PROCESS_SYNCHRONIZE;

        #[repr(C)]
        struct JobProcesses {
            assigned: u32,
            returned: u32,
            pids: [usize; 16],
        }
        let mut info = JobProcesses {
            assigned: 0,
            returned: 0,
            pids: [0; 16],
        };
        check(unsafe {
            QueryInformationJobObject(
                self.0.as_raw_handle(),
                JobObjectBasicProcessIdList,
                (&mut info as *mut JobProcesses).cast(),
                size_of::<JobProcesses>() as u32,
                null_mut(),
            )
        })?;
        assert_eq!(info.assigned, info.returned);
        info.pids[..info.returned as usize]
            .iter()
            .map(|pid| owned(unsafe { OpenProcess(PROCESS_SYNCHRONIZE, 0, *pid as u32) }))
            .collect()
    }
}

#[cfg(test)]
pub(crate) fn wait_for_exit(processes: &[OwnedHandle]) -> io::Result<()> {
    use windows_sys::Win32::Foundation::WAIT_OBJECT_0;
    use windows_sys::Win32::System::Threading::WaitForSingleObject;

    for process in processes {
        if unsafe { WaitForSingleObject(process.as_raw_handle(), 2_000) } != WAIT_OBJECT_0 {
            return Err(io::Error::other("a DAAM Job member did not exit"));
        }
    }
    Ok(())
}
