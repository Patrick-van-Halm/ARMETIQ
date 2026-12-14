#[derive(serde::Deserialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum RunNotification {
    Attention,
    Finished,
    Failure,
}

#[tauri::command]
pub(crate) async fn notify_run(
    window: tauri::WebviewWindow,
    kind: RunNotification,
    context: Option<String>,
    notification_id: Option<String>,
) -> Result<(), String> {
    #[cfg(windows)]
    {
        use tauri::{Emitter, Manager};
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
            RunNotification::Failure => (
                "ARMETIQ could not finish",
                "Open ARMETIQ to review the error.",
                Sound::Default,
            ),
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
        let target = window.clone();
        Toast::new(app_id)
            .title(title)
            .text1(context.as_deref().unwrap_or(body))
            .on_activated(move |_| {
                let _ = target.unminimize();
                let _ = target.set_focus();
                let _ = target.emit("open-notification", &notification_id);
                Ok(())
            })
            .sound(Some(sound))
            .show()
            .map_err(|error| error.to_string())
    }
    #[cfg(not(windows))]
    {
        let _ = (window, kind, context, notification_id);
        Ok(())
    }
}
