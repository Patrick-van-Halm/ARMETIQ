#[cfg(any(windows, target_os = "macos", target_os = "linux"))]
fn entry(account: &str) -> Result<keyring::Entry, String> {
    keyring::Entry::new("ARMETIQ SSH", account)
        .map_err(|_| "Could not open the system credential store.".into())
}

#[cfg(any(windows, target_os = "macos", target_os = "linux"))]
pub(super) fn load(account: &str) -> Result<String, String> {
    entry(account)?.get_password().map_err(|error| match error {
        keyring::Error::NoEntry => "No saved password was found. Enter it again.".into(),
        _ => "Could not read the saved SSH password. Unlock the system credential store or enter the password again.".into(),
    })
}

#[cfg(any(windows, target_os = "macos", target_os = "linux"))]
pub(super) fn update(account: &str, password: Option<&str>) -> Result<(), String> {
    let entry = entry(account)?;
    match password {
        Some(password) => entry.set_password(password).map_err(|_| {
            "Could not store the SSH password. Unlock the system credential store or uncheck Store credentials.".into()
        }),
        None => match entry.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(_) => Err("Could not remove the saved SSH password. Unlock the system credential store and try again.".into()),
        },
    }
}

#[cfg(not(any(windows, target_os = "macos", target_os = "linux")))]
pub(super) fn load(_: &str) -> Result<String, String> {
    Err("SSH password storage is unavailable on this system.".into())
}

#[cfg(not(any(windows, target_os = "macos", target_os = "linux")))]
pub(super) fn update(_: &str, _: Option<&str>) -> Result<(), String> {
    Err("SSH password storage is unavailable on this system.".into())
}
