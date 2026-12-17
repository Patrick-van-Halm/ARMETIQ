use super::{browser_error, on_main, tabs};
use std::time::Duration;
use tauri::{Emitter, Manager, WebviewWindow};
use tokio::sync::oneshot;
use webview2_com::{
    AcceleratorKeyPressedEventHandler, FindStartCompletedHandler,
    Microsoft::Web::WebView2::Win32::{
        COREWEBVIEW2_KEY_EVENT_KIND_KEY_DOWN, ICoreWebView2_2, ICoreWebView2_28,
        ICoreWebView2Controller, ICoreWebView2Environment15,
    },
};
use windows_core::{HSTRING, Interface};
use wry::WebViewExtWindows;

pub(super) fn wire_shortcut(
    controller: &ICoreWebView2Controller,
    session: &std::rc::Rc<super::Session>,
) -> windows_core::Result<()> {
    use windows_sys::Win32::UI::Input::KeyboardAndMouse::{
        GetKeyState, VK_CONTROL, VK_MENU, VK_SHIFT,
    };
    let session = session.clone();
    let mut token = 0;
    // WebView2 delivers browser-focused shortcuts on the UI thread, not to the app DOM.
    unsafe {
        controller.add_AcceleratorKeyPressed(
            &AcceleratorKeyPressedEventHandler::create(Box::new(move |_, args| {
                let Some(args) = args else { return Ok(()) };
                if tabs::current().active_id() != session.id || session.require_user_input().is_err() {
                    return Ok(());
                }
                let mut kind = COREWEBVIEW2_KEY_EVENT_KIND_KEY_DOWN;
                let mut key = 0;
                args.KeyEventKind(&mut kind)?;
                args.VirtualKey(&mut key)?;
                if kind != COREWEBVIEW2_KEY_EVENT_KIND_KEY_DOWN
                    || GetKeyState(i32::from(VK_CONTROL)) >= 0
                    || GetKeyState(i32::from(VK_MENU)) < 0
                {
                    return Ok(());
                }
                let shift = GetKeyState(i32::from(VK_SHIFT)) < 0;
                let action = match (key, shift) {
                    (0x46, false) => "find",
                    (0x54, true) => "reopen",
                    _ => return Ok(()),
                };
                args.SetHandled(true)?;
                let app = session.app.clone();
                let tab_id = session.id;
                let _ = session.app.run_on_main_thread(move || {
                    if tabs::current().active_id() != tab_id {
                        return;
                    }
                    if action == "find"
                        && let Some(view) = app.get_webview_window("main")
                    {
                        let _ = view.with_webview(|webview| {
                            let _ = webview.controller().MoveFocus(webview2_com::Microsoft::Web::WebView2::Win32::COREWEBVIEW2_MOVE_FOCUS_REASON_PROGRAMMATIC);
                        });
                    }
                    let _ = app.emit_to("main", "browser-shortcut", action);
                });
                Ok(())
            })),
            &mut token,
        )
    }
}

pub(in crate::browser) async fn run(
    window: WebviewWindow,
    tab_id: u32,
    action: String,
    query: Option<String>,
) -> Result<Option<i32>, String> {
    let (tx, rx) = oneshot::channel();
    on_main(window, move |_| {
        let job = |tab: &super::Browser| {
            if action != "stop" {
                tab.session.require_user_input()?;
            }
            // Native find highlights matches without executing script in the page.
            unsafe {
                let core = tab.view.webview();
                let find = core
                    .cast::<ICoreWebView2_28>()
                    .and_then(|core| core.Find())
                    .map_err(|_| "Update Microsoft Edge WebView2 to use Find in page.")?;
                match action.as_str() {
                    "start" => {
                        let term = query
                            .filter(|text| {
                                !text.is_empty() && text.len() <= 1024 && !text.contains('\0')
                            })
                            .ok_or("Enter a shorter search term.")?;
                        let options = core
                            .cast::<ICoreWebView2_2>()
                            .and_then(|core| core.Environment())
                            .and_then(|env| env.cast::<ICoreWebView2Environment15>())
                            .and_then(|env| env.CreateFindOptions())
                            .map_err(browser_error)?;
                        options
                            .SetFindTerm(&HSTRING::from(term))
                            .map_err(browser_error)?;
                        let session = find.clone();
                        find.Start(
                            &options,
                            &FindStartCompletedHandler::create(Box::new(move |result| {
                                let mut count = 0;
                                let result = result
                                    .and_then(|()| session.MatchCount(&mut count))
                                    .map(|()| Some(count))
                                    .map_err(browser_error);
                                let _ = tx.send(result);
                                Ok(())
                            })),
                        )
                        .map_err(browser_error)?;
                    }
                    "next" | "previous" | "stop" => {
                        match action.as_str() {
                            "next" => find.FindNext(),
                            "previous" => find.FindPrevious(),
                            _ => find.Stop(),
                        }
                        .map_err(browser_error)?;
                        let _ = tx.send(Ok(None));
                    }
                    _ => return Err("Unknown find action.".into()),
                }
            }
            Ok(())
        };
        if action == "stop" {
            tabs::current().with_open_tab(tab_id, job)
        } else {
            tabs::current().with_selected_tab(tab_id, job)
        }
    })
    .await?;
    tokio::time::timeout(Duration::from_secs(5), rx)
        .await
        .map_err(browser_error)?
        .map_err(browser_error)?
}
