//! Windows job objects: what a process group is on Unix.
//!
//! A child starts suspended, joins a job of its own and only then runs, so
//! everything it starts is in the job too. Ending the job ends them all, also
//! when Orchevia itself crashes: the system closes the job then.

use std::ffi::c_void;
use std::io;
use std::mem::size_of;
use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

use windows_sys::Win32::Foundation::{HANDLE, INVALID_HANDLE_VALUE};
use windows_sys::Win32::System::Diagnostics::ToolHelp::{
    CreateToolhelp32Snapshot, Thread32First, Thread32Next, TH32CS_SNAPTHREAD, THREADENTRY32,
};
use windows_sys::Win32::System::JobObjects::{
    AssignProcessToJobObject, CreateJobObjectW, JobObjectBasicAccountingInformation,
    JobObjectExtendedLimitInformation, QueryInformationJobObject, SetInformationJobObject,
    TerminateJobObject, JOBOBJECT_BASIC_ACCOUNTING_INFORMATION,
    JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
};
use windows_sys::Win32::System::Threading::{
    OpenProcess, OpenThread, ResumeThread, TerminateProcess, CREATE_NO_WINDOW, CREATE_SUSPENDED,
    PROCESS_SET_QUOTA, PROCESS_TERMINATE, THREAD_SUSPEND_RESUME,
};

/// No console window, and no code runs before the child is in its job.
pub(super) const CREATION_FLAGS: u32 = CREATE_NO_WINDOW | CREATE_SUSPENDED;

struct Job {
    job: OwnedHandle,
    /// Keeps Windows from giving the process id to another process.
    process: OwnedHandle,
}

static JOBS: Mutex<Vec<(u32, Arc<Job>)>> = Mutex::new(Vec::new());

/// Take the new handle that a call returned, or its error.
fn owned(handle: HANDLE) -> io::Result<OwnedHandle> {
    if handle.is_null() || handle == INVALID_HANDLE_VALUE {
        return Err(io::Error::last_os_error());
    }
    // SAFETY: the caller just got this valid handle and nobody else closes it.
    Ok(unsafe { OwnedHandle::from_raw_handle(handle) })
}

fn check(result: i32) -> io::Result<()> {
    if result == 0 {
        Err(io::Error::last_os_error())
    } else {
        Ok(())
    }
}

impl Job {
    fn new(pid: u32) -> io::Result<Self> {
        // SAFETY: takes numbers only.
        let process = owned(unsafe { OpenProcess(PROCESS_SET_QUOTA | PROCESS_TERMINATE, 0, pid) })?;
        // SAFETY: null asks for default security and no name.
        let job = owned(unsafe { CreateJobObjectW(std::ptr::null(), std::ptr::null()) })?;
        let new = Self { job, process };
        new.end_with_orchevia(true)?;
        // SAFETY: `new` keeps both handles open.
        check(unsafe {
            AssignProcessToJobObject(new.job.as_raw_handle(), new.process.as_raw_handle())
        })?;
        Ok(new)
    }

    /// Whether the processes end when the job's last handle closes.
    fn end_with_orchevia(&self, end: bool) -> io::Result<()> {
        let mut limits = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
        if end {
            limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        }
        // SAFETY: `limits` is the structure that this information class names,
        // with its size, and the call only reads it.
        check(unsafe {
            SetInformationJobObject(
                self.job.as_raw_handle(),
                JobObjectExtendedLimitInformation,
                std::ptr::from_ref(&limits).cast::<c_void>(),
                size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
            )
        })
    }

    fn stop(&self) -> bool {
        // SAFETY: `self` keeps the handle open.
        unsafe { TerminateJobObject(self.job.as_raw_handle(), 1) != 0 }
    }

    fn running(&self) -> bool {
        let mut counts = JOBOBJECT_BASIC_ACCOUNTING_INFORMATION::default();
        // SAFETY: `counts` is the structure that this information class names,
        // with its size, and lives during the call. The length is optional.
        let asked = unsafe {
            QueryInformationJobObject(
                self.job.as_raw_handle(),
                JobObjectBasicAccountingInformation,
                std::ptr::from_mut(&mut counts).cast::<c_void>(),
                size_of::<JOBOBJECT_BASIC_ACCOUNTING_INFORMATION>() as u32,
                std::ptr::null_mut(),
            )
        };
        asked != 0 && counts.ActiveProcesses > 0
    }
}

/// Let the threads of a process that started suspended run.
fn resume(pid: u32) -> io::Result<()> {
    // SAFETY: takes numbers only.
    let threads = owned(unsafe { CreateToolhelp32Snapshot(TH32CS_SNAPTHREAD, 0) })?;
    let mut entry = THREADENTRY32 {
        dwSize: size_of::<THREADENTRY32>() as u32,
        ..Default::default()
    };
    let mut resumed = false;
    // SAFETY: `threads` is an open snapshot, and `entry` has its size set.
    let mut more = unsafe { Thread32First(threads.as_raw_handle(), &mut entry) } != 0;
    while more {
        if entry.th32OwnerProcessID == pid {
            // SAFETY: takes numbers only.
            let thread =
                owned(unsafe { OpenThread(THREAD_SUSPEND_RESUME, 0, entry.th32ThreadID) })?;
            // SAFETY: `thread` is open and may be resumed.
            resumed |= unsafe { ResumeThread(thread.as_raw_handle()) } != u32::MAX;
        }
        // SAFETY: as for `Thread32First`.
        more = unsafe { Thread32Next(threads.as_raw_handle(), &mut entry) } != 0;
    }
    if resumed {
        Ok(())
    } else {
        Err(io::Error::other("the new process has no thread to start"))
    }
}

/// End one process. For a child that can neither run nor be left suspended.
fn end(pid: u32) {
    // SAFETY: takes numbers only.
    if let Ok(process) = owned(unsafe { OpenProcess(PROCESS_TERMINATE, 0, pid) }) {
        // SAFETY: `process` is open and may be ended.
        unsafe { TerminateProcess(process.as_raw_handle(), 1) };
    }
}

/// The known jobs. A panic elsewhere must not cost the way to stop them.
fn jobs() -> MutexGuard<'static, Vec<(u32, Arc<Job>)>> {
    JOBS.lock().unwrap_or_else(PoisonError::into_inner)
}

/// Give the suspended child `pid` a job and let it run. Without a job, nothing
/// could stop what it starts, so then it ends before it ran.
pub(super) fn adopt(pid: u32) -> io::Result<()> {
    let started = Job::new(pid).and_then(|job| {
        jobs().push((pid, Arc::new(job)));
        resume(pid)
    });
    started.map_err(|error| {
        end(pid);
        forget(pid, false);
        io::Error::new(
            error.kind(),
            format!(
                "Windows did not let Orchevia control this program, so it was not started: {error}"
            ),
        )
    })
}

fn find(pid: u32) -> Option<Arc<Job>> {
    let jobs = jobs();
    let (_, job) = jobs.iter().rev().find(|(id, _)| *id == pid)?;
    Some(Arc::clone(job))
}

/// End every process in the job of child `pid`. Windows has no polite request
/// that a program without a window would notice.
pub(super) fn stop(pid: u32) -> bool {
    find(pid).is_some_and(|job| job.stop())
}

pub(super) fn running(pid: u32) -> bool {
    find(pid).is_some_and(|job| job.running())
}

/// Forget the job of child `pid`. With `keep`, what still runs in it goes on.
pub(super) fn forget(pid: u32, keep: bool) {
    let job = {
        let mut jobs = jobs();
        let at = jobs.iter().rposition(|(id, _)| *id == pid);
        at.map(|at| jobs.remove(at).1)
    };
    if let (Some(job), true) = (job, keep) {
        if let Err(error) = job.end_with_orchevia(false) {
            eprintln!("[orchevia] could not leave process {pid} alone: {error}");
        }
    }
}
