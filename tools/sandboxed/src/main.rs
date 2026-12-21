#[cfg(windows)]
mod acl;
#[cfg(windows)]
mod launch;

#[cfg(windows)]
use std::{
    io,
    os::windows::io::{FromRawHandle, OwnedHandle},
};
#[cfg(windows)]
use windows_sys::Win32::Foundation::{HANDLE, INVALID_HANDLE_VALUE};

#[cfg(windows)]
fn main() {
    match launch::run() {
        Ok(code) => std::process::exit(code as i32),
        Err(error) => {
            eprintln!("armetiq-sandboxed: {error}");
            std::process::exit(125);
        }
    }
}

#[cfg(not(windows))]
fn main() {
    eprintln!("armetiq-sandboxed requires Windows");
    std::process::exit(125);
}

#[cfg(windows)]
fn owned(handle: HANDLE) -> io::Result<OwnedHandle> {
    if handle.is_null() || handle == INVALID_HANDLE_VALUE {
        Err(io::Error::last_os_error())
    } else {
        Ok(unsafe { OwnedHandle::from_raw_handle(handle) })
    }
}

#[cfg(windows)]
fn checked(success: i32) -> io::Result<()> {
    if success == 0 {
        Err(io::Error::last_os_error())
    } else {
        Ok(())
    }
}

#[cfg(windows)]
fn context<T>(result: io::Result<T>, step: &str) -> io::Result<T> {
    result.map_err(|error| io::Error::new(error.kind(), format!("{step}: {error}")))
}
