use crate::{acl, checked, context, owned};
use std::{
    env,
    ffi::{OsStr, c_void},
    io,
    mem::{size_of, size_of_val},
    os::windows::{
        ffi::OsStrExt,
        io::{AsRawHandle, OwnedHandle},
    },
    path::Path,
    ptr::{null, null_mut},
    sync::OnceLock,
    thread,
    time::Duration,
};
use windows_sys::{
    Win32::{
        Foundation::{DUPLICATE_SAME_ACCESS, DuplicateHandle, FILETIME, HANDLE, WAIT_OBJECT_0},
        Security::{
            FreeSid,
            Isolation::{CreateAppContainerProfile, DeleteAppContainerProfile},
            PSID, SECURITY_CAPABILITIES,
        },
        System::{
            Com::CoCreateGuid,
            Console::{
                CTRL_BREAK_EVENT, CTRL_C_EVENT, GetStdHandle, STD_ERROR_HANDLE, STD_INPUT_HANDLE,
                STD_OUTPUT_HANDLE, SetConsoleCtrlHandler,
            },
            Diagnostics::ToolHelp::{
                CreateToolhelp32Snapshot, PROCESSENTRY32W, Process32FirstW, Process32NextW,
                TH32CS_SNAPPROCESS,
            },
            Environment::{FreeEnvironmentStringsW, GetEnvironmentStringsW},
            JobObjects::{
                CreateJobObjectW, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
                JOBOBJECT_BASIC_ACCOUNTING_INFORMATION, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
                JobObjectBasicAccountingInformation, JobObjectExtendedLimitInformation,
                QueryInformationJobObject, SetInformationJobObject, TerminateJobObject,
            },
            Threading::{
                CREATE_NO_WINDOW, CREATE_UNICODE_ENVIRONMENT, CreateEventW, CreateProcessW,
                DeleteProcThreadAttributeList, EXTENDED_STARTUPINFO_PRESENT, GetCurrentProcess,
                GetCurrentProcessId, GetExitCodeProcess, GetProcessTimes, INFINITE,
                InitializeProcThreadAttributeList, LPPROC_THREAD_ATTRIBUTE_LIST, OpenProcess,
                PROC_THREAD_ATTRIBUTE_HANDLE_LIST, PROC_THREAD_ATTRIBUTE_JOB_LIST,
                PROC_THREAD_ATTRIBUTE_SECURITY_CAPABILITIES, PROCESS_INFORMATION,
                PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_SYNCHRONIZE, STARTF_USESTDHANDLES,
                STARTUPINFOEXW, SetEvent, UpdateProcThreadAttribute, WaitForMultipleObjects,
                WaitForSingleObject,
            },
        },
    },
    core::GUID,
};

// The callback can run concurrently with teardown, so its event lives until process exit.
static STOP: OnceLock<OwnedHandle> = OnceLock::new();

unsafe extern "system" fn on_console_event(event: u32) -> i32 {
    if matches!(event, CTRL_C_EVENT | CTRL_BREAK_EVENT)
        && let Some(stop) = STOP.get()
    {
        return unsafe { SetEvent(stop.as_raw_handle()) };
    }
    0
}

fn install_console_stop() -> io::Result<HANDLE> {
    let event = unsafe { owned(CreateEventW(null(), 1, 0, null()))? };
    let event = STOP.get_or_init(|| event);
    unsafe {
        checked(SetConsoleCtrlHandler(Some(on_console_event), 1))?;
        checked(SetConsoleCtrlHandler(None, 0))?;
    }
    Ok(event.as_raw_handle())
}

struct Profile {
    name: Vec<u16>,
    sid: PSID,
}
impl Drop for Profile {
    fn drop(&mut self) {
        unsafe {
            let result = DeleteAppContainerProfile(self.name.as_ptr());
            if result < 0 {
                eprintln!(
                    "armetiq-sandboxed: could not delete AppContainer profile: HRESULT {result:#010x}"
                );
            }
            FreeSid(self.sid);
        }
    }
}

fn app_container() -> io::Result<Profile> {
    fn hresult(code: i32) -> io::Result<()> {
        if code < 0 {
            Err(io::Error::from_raw_os_error(code))
        } else {
            Ok(())
        }
    }
    let mut guid = GUID::default();
    unsafe { hresult(CoCreateGuid(&mut guid))? };
    let tail = u64::from_be_bytes(guid.data4);
    let name = format!(
        "armetiq-sandboxed-{:08x}{:04x}{:04x}{tail:016x}",
        guid.data1, guid.data2, guid.data3
    );
    let name = acl::wide(OsStr::new(&name));
    let mut sid = null_mut();
    unsafe {
        hresult(CreateAppContainerProfile(
            name.as_ptr(),
            name.as_ptr(),
            name.as_ptr(),
            null(),
            0,
            &mut sid,
        ))?
    };
    Ok(Profile { name, sid })
}

fn creation_time(process: HANDLE) -> io::Result<u64> {
    let mut creation = FILETIME::default();
    let mut exit = FILETIME::default();
    let mut kernel = FILETIME::default();
    let mut user = FILETIME::default();
    unsafe {
        checked(GetProcessTimes(
            process,
            &mut creation,
            &mut exit,
            &mut kernel,
            &mut user,
        ))?
    };
    Ok((u64::from(creation.dwHighDateTime) << 32) | u64::from(creation.dwLowDateTime))
}

fn parent() -> io::Result<OwnedHandle> {
    let snapshot = unsafe { owned(CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0))? };
    let mut entry = PROCESSENTRY32W {
        dwSize: size_of::<PROCESSENTRY32W>() as u32,
        ..Default::default()
    };
    unsafe {
        checked(Process32FirstW(snapshot.as_raw_handle(), &mut entry))?;
        let current = GetCurrentProcessId();
        while entry.th32ProcessID != current {
            checked(Process32NextW(snapshot.as_raw_handle(), &mut entry))?;
        }
        let parent = owned(OpenProcess(
            PROCESS_SYNCHRONIZE | PROCESS_QUERY_LIMITED_INFORMATION,
            0,
            entry.th32ParentProcessID,
        ))?;
        if creation_time(parent.as_raw_handle())? > creation_time(GetCurrentProcess())? {
            return Err(io::Error::other("launching process is gone"));
        }
        Ok(parent)
    }
}

fn job() -> io::Result<OwnedHandle> {
    let job = unsafe { owned(CreateJobObjectW(null(), null()))? };
    let mut limits = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
    limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
    unsafe {
        checked(SetInformationJobObject(
            job.as_raw_handle(),
            JobObjectExtendedLimitInformation,
            std::ptr::from_ref(&limits).cast(),
            size_of_val(&limits) as u32,
        ))?
    };
    Ok(job)
}

fn drain_job(job: HANDLE) -> io::Result<()> {
    // Kill-on-close covers forced launcher death. A normal return must also wait
    // for the active count to reach zero before the caller can grade the tree.
    unsafe { checked(TerminateJobObject(job, 125))? };
    loop {
        let mut accounting = JOBOBJECT_BASIC_ACCOUNTING_INFORMATION::default();
        unsafe {
            checked(QueryInformationJobObject(
                job,
                JobObjectBasicAccountingInformation,
                std::ptr::from_mut(&mut accounting).cast(),
                size_of_val(&accounting) as u32,
                null_mut(),
            ))?;
        }
        if accounting.ActiveProcesses == 0 {
            return Ok(());
        }
        thread::sleep(Duration::from_millis(10));
    }
}

fn inherit_std(which: u32) -> io::Result<OwnedHandle> {
    unsafe {
        let source = GetStdHandle(which);
        if source.is_null() || source == windows_sys::Win32::Foundation::INVALID_HANDLE_VALUE {
            return Err(io::Error::other("missing redirected standard handle"));
        }
        let self_process = GetCurrentProcess();
        let mut duplicate = null_mut();
        checked(DuplicateHandle(
            self_process,
            source,
            self_process,
            &mut duplicate,
            0,
            1,
            DUPLICATE_SAME_ACCESS,
        ))?;
        owned(duplicate)
    }
}

struct Attributes(Vec<usize>);
impl Attributes {
    fn new(count: u32) -> io::Result<Self> {
        let mut bytes = 0;
        unsafe { InitializeProcThreadAttributeList(null_mut(), count, 0, &mut bytes) };
        let mut storage = vec![0; bytes.div_ceil(size_of::<usize>())];
        let list = storage.as_mut_ptr().cast();
        unsafe {
            checked(InitializeProcThreadAttributeList(
                list, count, 0, &mut bytes,
            ))?
        };
        Ok(Self(storage))
    }

    fn pointer(&mut self) -> LPPROC_THREAD_ATTRIBUTE_LIST {
        self.0.as_mut_ptr().cast()
    }

    fn set<T>(&mut self, kind: u32, value: &T) -> io::Result<()> {
        unsafe {
            checked(UpdateProcThreadAttribute(
                self.pointer(),
                0,
                kind as usize,
                std::ptr::from_ref(value).cast::<c_void>(),
                size_of_val(value),
                null_mut(),
                null(),
            ))
        }
    }
}
impl Drop for Attributes {
    fn drop(&mut self) {
        unsafe { DeleteProcThreadAttributeList(self.pointer()) };
    }
}

// CreateProcessW takes one command line, so escape for the standard Windows argv parser.
fn push_arg(command: &mut Vec<u16>, arg: &OsStr) {
    const SLASH: u16 = b'\\' as u16;
    const QUOTE: u16 = b'"' as u16;
    if !command.is_empty() {
        command.push(b' ' as u16);
    }
    command.push(QUOTE);
    let mut slashes = 0;
    for unit in arg.encode_wide() {
        if unit == SLASH {
            slashes += 1;
            continue;
        }
        let count = if unit == QUOTE {
            slashes * 2 + 1
        } else {
            slashes
        };
        command.extend(std::iter::repeat_n(SLASH, count));
        command.push(unit);
        slashes = 0;
    }
    command.extend(std::iter::repeat_n(SLASH, slashes * 2));
    command.push(QUOTE);
}

pub(crate) fn run() -> io::Result<u32> {
    let mut args = env::args_os().skip(1);
    let missing = || {
        io::Error::new(
            io::ErrorKind::InvalidInput,
            "usage: armetiq-sandboxed.exe <absolute attempt root> <absolute executable within root> [args...] or --validate <absolute attempt root>",
        )
    };
    let root = args.next().ok_or_else(missing)?;
    let program = args.next().ok_or_else(missing)?;
    if root == "--validate" {
        if args.next().is_some() {
            return Err(missing());
        }
        context(
            acl::validate_tree(Path::new(&program)),
            "validate attempt tree",
        )?;
        return Ok(0);
    }
    let parent = context(parent(), "watch launching process")?;
    let (root, program, cwd) =
        acl::paths(Path::new(&root), Path::new(&program), &env::current_dir()?)?;
    let stop = context(install_console_stop(), "install console stop handler")?;
    let stdin = inherit_std(STD_INPUT_HANDLE)?;
    let stdout = inherit_std(STD_OUTPUT_HANDLE)?;
    let stderr = inherit_std(STD_ERROR_HANDLE)?;
    let std_handles = [
        stdin.as_raw_handle(),
        stdout.as_raw_handle(),
        stderr.as_raw_handle(),
    ];
    let profile = context(app_container(), "create AppContainer profile")?;
    // Drop the job (killing all members) before deleting the profile on any exit path.
    let job = context(job(), "create kill-on-close job")?;
    let jobs = [job.as_raw_handle()];
    let capabilities = SECURITY_CAPABILITIES {
        AppContainerSid: profile.sid,
        ..Default::default()
    };
    // Node's WSAStartup fails in a capability-free LPAC; use a standard AppContainer.
    let mut attributes = Attributes::new(3)?;
    attributes.set(PROC_THREAD_ATTRIBUTE_HANDLE_LIST, &std_handles)?;
    attributes.set(PROC_THREAD_ATTRIBUTE_SECURITY_CAPABILITIES, &capabilities)?;
    attributes.set(PROC_THREAD_ATTRIBUTE_JOB_LIST, &jobs)?;
    acl::grant_tree(&root, profile.sid)?;

    let mut command = Vec::new();
    push_arg(&mut command, program.as_os_str());
    for arg in args {
        push_arg(&mut command, &arg);
    }
    command.push(0);
    let mut startup = STARTUPINFOEXW::default();
    startup.StartupInfo.cb = size_of::<STARTUPINFOEXW>() as u32;
    startup.StartupInfo.dwFlags = STARTF_USESTDHANDLES;
    [
        startup.StartupInfo.hStdInput,
        startup.StartupInfo.hStdOutput,
        startup.StartupInfo.hStdError,
    ] = std_handles;
    startup.lpAttributeList = attributes.pointer();
    let mut process = PROCESS_INFORMATION::default();
    let application = acl::wide(program.as_os_str());
    let working_directory = acl::wide(cwd.as_os_str());
    if unsafe { WaitForSingleObject(stop, 0) } == WAIT_OBJECT_0 {
        return Ok(0xc000013a); // STATUS_CONTROL_C_EXIT
    }
    if unsafe { WaitForSingleObject(parent.as_raw_handle(), 0) } == WAIT_OBJECT_0 {
        return Err(io::Error::other("launching process exited"));
    }
    let environment = unsafe { GetEnvironmentStringsW() };
    if environment.is_null() {
        return Err(io::Error::last_os_error());
    }
    let launched = unsafe {
        let result = checked(CreateProcessW(
            application.as_ptr(),
            command.as_mut_ptr(),
            null(),
            null(),
            1,
            EXTENDED_STARTUPINFO_PRESENT | CREATE_NO_WINDOW | CREATE_UNICODE_ENVIRONMENT,
            environment.cast(),
            working_directory.as_ptr(),
            &startup.StartupInfo,
            &mut process,
        ));
        FreeEnvironmentStringsW(environment);
        result
    };
    context(launched, "launch AppContainer")?;
    let child = owned(process.hProcess)?;
    drop(owned(process.hThread)?);
    let handles = [child.as_raw_handle(), parent.as_raw_handle(), stop];
    let outcome = match unsafe {
        WaitForMultipleObjects(handles.len() as u32, handles.as_ptr(), 0, INFINITE)
    } {
        WAIT_OBJECT_0 => {
            let mut code = 0;
            unsafe { checked(GetExitCodeProcess(child.as_raw_handle(), &mut code)) }.map(|()| code)
        }
        result if result == WAIT_OBJECT_0 + 1 => Err(io::Error::other("launching process exited")),
        result if result == WAIT_OBJECT_0 + 2 => Ok(0xc000013a),
        _ => Err(io::Error::last_os_error()),
    };
    context(drain_job(job.as_raw_handle()), "drain sandbox job")?;
    outcome
}
