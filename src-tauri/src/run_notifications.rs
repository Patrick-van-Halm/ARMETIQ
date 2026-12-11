#[derive(serde::Deserialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum RunNotification {
    Attention,
    Finished,
}

#[tauri::command]
pub(crate) async fn notify_run(
    window: tauri::WebviewWindow,
    kind: RunNotification,
) -> Result<(), String> {
    #[cfg(windows)]
    {
        use tauri::Manager;
        use tauri_winrt_notification::{Sound, Toast};

        let (title, body, sound) = match kind {
            RunNotification::Attention => {
                let _ = window.request_user_attention(Some(tauri::UserAttentionType::Critical));
                (
                    "ARMETIQ needs your input",
                    "Open ARMETIQ to respond and continue.",
                    Sound::Reminder,
                )
            }
            RunNotification::Finished => (
                "ARMETIQ finished",
                "Open ARMETIQ to see the result.",
                Sound::Default,
            ),
        };
        // The installer registers ARMETIQ's app ID; debug checkouts have no Start menu entry.
        let app_id = if tauri::is_dev() {
            Toast::POWERSHELL_APP_ID
        } else {
            &window.config().identifier
        };
        Toast::new(app_id)
            .title(title)
            .text1(body)
            .sound(Some(sound))
            .show()
            .map_err(|error| error.to_string())
    }
    #[cfg(not(windows))]
    {
        let _ = (window, kind);
        Ok(())
    }
}
