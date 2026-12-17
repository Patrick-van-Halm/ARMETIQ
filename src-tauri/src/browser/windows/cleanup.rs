use super::{profile_path, tab_session, tabs};
use std::{fs, io, path::Path, time::Duration};

// Called only after the session directory was removed. The host lock may still be
// held, so never wait for the UI thread or WebView2 shutdown here.
pub(crate) fn remove_session(app: &tauri::AppHandle, data: &Path, root: &Path, id: &str) {
    // Same key as sessionBrowserProfile; linked checkouts use the main root.
    let key = format!("session:{id}:{}", root.display());
    let profile = tabs::profile_dir(&key);
    let saved = tab_session::path(data, &profile);
    if matches!(saved.try_exists(), Ok(false))
        && matches!(
            profile_path(&data.join("webview"), &profile).try_exists(),
            Ok(false)
        )
    {
        return;
    }
    // Keep a retry marker across shutdown, never the URLs or the workspace path.
    let marker = saved.with_extension("delete");
    if let Err(error) =
        fs::create_dir_all(data.join("browser-sessions")).and_then(|()| fs::write(&marker, []))
    {
        eprintln!("Could not queue browser cleanup: {error}");
    }
    let data = data.to_owned();
    if let Err(error) = app.run_on_main_thread(move || {
        tabs::forget(key);
        tauri::async_runtime::spawn_blocking(move || cleanup(&data, &profile));
    }) {
        eprintln!("Could not close the deleted session's browser: {error}");
    }
}

pub(crate) fn retry_pending(data: &Path) {
    let Ok(entries) = fs::read_dir(data.join("browser-sessions")) else {
        return;
    };
    for entry in entries.flatten() {
        let name = entry.file_name();
        if let Some(profile) = name.to_str().and_then(|name| name.strip_suffix(".delete"))
            && profile.len() == 16
            && profile.bytes().all(|byte| byte.is_ascii_hexdigit())
        {
            cleanup(data, profile);
        }
    }
}

fn if_present(result: io::Result<()>) -> io::Result<()> {
    match result {
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(()),
        result => result,
    }
}

fn cleanup(data: &Path, profile: &str) {
    let saved = tab_session::path(data, profile);
    let directory = profile_path(&data.join("webview"), profile);
    // WebView2 releases its files asynchronously after the last view closes.
    for delay in [0, 100, 250, 500, 1000, 2000] {
        std::thread::sleep(Duration::from_millis(delay));
        let tabs = if_present(fs::remove_file(&saved));
        let storage = if_present(fs::remove_dir_all(&directory));
        if tabs
            .and(storage)
            .and_then(|()| if_present(fs::remove_file(saved.with_extension("delete"))))
            .is_ok()
        {
            return;
        }
    }
    eprintln!("Browser cleanup for {profile} is pending until next launch.");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn retry_removes_only_the_deleted_profiles_data() {
        let temp = tempfile::tempdir().unwrap();
        let data = temp.path();
        let deleted = tabs::profile_dir("session:first:root");
        let kept = tabs::profile_dir("session:second:root");
        let storage = |key: &str| profile_path(&data.join("webview"), key);
        fs::create_dir(data.join("browser-sessions")).unwrap();
        for profile in [&deleted, &kept] {
            fs::create_dir_all(storage(profile)).unwrap();
            fs::write(storage(profile).join("cache"), []).unwrap();
            fs::write(tab_session::path(data, profile), []).unwrap();
        }
        let marker = tab_session::path(data, &deleted).with_extension("delete");
        fs::write(&marker, []).unwrap();
        retry_pending(data);
        assert!(!marker.exists());
        assert!(!storage(&deleted).exists());
        assert!(!tab_session::path(data, &deleted).exists());
        assert!(storage(&kept).join("cache").exists());
        assert!(tab_session::path(data, &kept).exists());
    }
}
