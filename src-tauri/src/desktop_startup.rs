use crate::{
    api_map_watch, app_data, branch_watch, desktop_preferences, installer, remote_server,
    session_pool, updates, window_lifecycle,
};
use tauri::Manager;

pub(crate) fn setup_desktop(app: &mut tauri::App) -> Result<(), Box<dyn std::error::Error>> {
    let handle = app.handle().clone();
    let data = app_data(&handle)?;
    remote_server::init(data.clone());
    remote_server::connecting::watch(&handle);
    let webview_data = data.join("webview").join("main");
    let cleanup = data.clone();
    std::thread::spawn(move || {
        #[cfg(windows)]
        crate::browser::retry_pending(&cleanup);
        installer::remove_old_engines(&cleanup);
    });
    app.manage(api_map_watch::ApiMapWatch::default());
    app.manage(branch_watch::BranchWatch::default());
    app.manage(updates::Updates::new(
        handle.package_info().version.to_string(),
    ));
    if desktop_preferences::load_desktop_preferences(handle.clone()).is_ok_and(|settings| {
        !matches!(
            settings.get("desktop:startup").map(String::as_str),
            Some("project" | "fresh")
        )
    }) {
        session_pool::warm_restore(&handle);
    }
    let window = app
        .config()
        .app
        .windows
        .iter()
        .find(|window| window.label == "main")
        .ok_or("Missing main window configuration")?;
    // Native UI checks run the window off-screen and unfocused so they don't interrupt the user.
    // Minimizing would hide the WebView and stop rendering.
    let background =
        cfg!(debug_assertions) && std::env::var_os("ARMETIQ_BACKGROUND_WINDOW").is_some();
    let mut builder = tauri::WebviewWindowBuilder::from_config(app, window)?
        .data_directory(webview_data)
        .incognito(true);
    if background {
        builder = builder.visible(false).focused(false).skip_taskbar(true);
    }
    let main = builder.build()?;
    window_lifecycle::setup(&main, &data, background);
    if background {
        show_off_screen(&main)?;
    }
    updates::start(handle);
    Ok(())
}

/// Shows the hidden window off-screen without taking focus. The builder ignores an
/// off-screen position, and `show()` would activate the window.
#[cfg(windows)]
fn show_off_screen(window: &tauri::WebviewWindow) -> Result<(), Box<dyn std::error::Error>> {
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        HWND_BOTTOM, SWP_NOACTIVATE, SWP_NOSIZE, SWP_SHOWWINDOW, SetWindowPos,
    };
    let hwnd = window.hwnd()?.0;
    // SAFETY: `hwnd` is the live window Tauri just created on this thread.
    let moved = unsafe {
        SetWindowPos(
            hwnd,
            HWND_BOTTOM,
            -20_000,
            -20_000,
            0,
            0,
            SWP_NOSIZE | SWP_NOACTIVATE | SWP_SHOWWINDOW,
        )
    };
    if moved == 0 {
        return Err(std::io::Error::last_os_error().into());
    }
    Ok(())
}

#[cfg(not(windows))]
fn show_off_screen(window: &tauri::WebviewWindow) -> Result<(), Box<dyn std::error::Error>> {
    window.set_position(tauri::PhysicalPosition::new(-20_000, -20_000))?;
    Ok(window.show()?)
}
