fn https_url(url: &str) -> Option<reqwest::Url> {
    if url.len() > 8192 {
        return None;
    }
    reqwest::Url::parse(url).ok().filter(|url| {
        url.scheme() == "https"
            && url.host_str().is_some()
            && url.username().is_empty()
            && url.password().is_none()
    })
}

pub fn valid_https_url(url: &str) -> bool {
    https_url(url).is_some()
}

pub fn open_https(url: &str) -> Result<(), String> {
    let _url = https_url(url).ok_or("Only HTTPS links without credentials can be opened.")?;
    #[cfg(windows)]
    {
        use windows_sys::Win32::UI::Shell::ShellExecuteW;
        let verb: Vec<u16> = "open".encode_utf16().chain([0]).collect();
        let target: Vec<u16> = _url.as_str().encode_utf16().chain([0]).collect();
        // The URL is passed directly to the default browser, not to a command shell.
        let result = unsafe {
            ShellExecuteW(
                std::ptr::null_mut(),
                verb.as_ptr(),
                target.as_ptr(),
                std::ptr::null(),
                std::ptr::null(),
                1,
            )
        };
        if result as isize > 32 {
            return Ok(());
        }
    }
    Err("Could not open the link in the system browser.".into())
}

/// Opens a link from an agent's reply in the system browser.
#[tauri::command]
pub fn open_external_link(url: String) -> Result<(), String> {
    open_https(&url)
}
