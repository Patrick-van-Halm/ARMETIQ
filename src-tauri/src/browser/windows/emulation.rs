use super::super::EmulatedViewport;
use super::{Browser, Request, browser_error, tabs};
use serde_json::{Value, json};
use std::time::Duration;
use tokio::sync::oneshot;
use webview2_com::{
    CallDevToolsProtocolMethodCompletedHandler, Microsoft::Web::WebView2::Win32::ICoreWebView2,
};
use windows_core::HSTRING;
use wry::WebViewExtWindows;

#[derive(Clone)]
pub(in crate::browser) enum Target {
    User(u32),
    Agent {
        tab_id: u32,
        url: String,
        navigation_id: u64,
    },
}

impl Target {
    fn with_tab<T>(
        &self,
        project: &tabs::Project,
        job: impl FnOnce(&Browser) -> Result<T, String>,
    ) -> Result<T, String> {
        match self {
            Self::User(tab_id) => project.with_selected_tab(*tab_id, job),
            Self::Agent {
                tab_id,
                url,
                navigation_id,
            } => project.with_agent_tab(*tab_id, |tab| {
                {
                    let state = tab.session.state.borrow();
                    if state.loading
                        || state.error.is_some()
                        || state.navigation_id != Some(*navigation_id)
                        || state.url != *url
                    {
                        return Err("The approved browser page has changed or is not ready.".into());
                    }
                }
                job(tab)
            }),
        }
    }
}

pub(in crate::browser) async fn apply(
    request: Request,
    target: Target,
    viewport: Option<EmulatedViewport>,
    user_agent: Option<String>,
) -> Result<(), String> {
    let _render = match target {
        Target::Agent { .. } => Some(request.render(super::View::Agent).await?),
        Target::User(_) => None,
    };
    let (method, params) = match viewport {
        Some(viewport)
            if (200..=7680).contains(&viewport.width)
                && (200..=7680).contains(&viewport.height)
                && (0.001..=1.0).contains(&viewport.scale)
                && (!matches!(target, Target::Agent { .. }) || viewport.scale == 1.0) =>
        {
            (
                "Emulation.setDeviceMetricsOverride",
                json!({
                    "width": viewport.width,
                    "height": viewport.height,
                    "screenWidth": viewport.width,
                    "screenHeight": viewport.height,
                    "deviceScaleFactor": 0,
                    "mobile": viewport.mobile,
                    "scale": viewport.scale,
                    // Leave the native child at the pane's fitted size.
                    "dontSetVisibleSize": true,
                }),
            )
        }
        Some(_) => return Err("The browser preview size or scale is invalid.".into()),
        None => ("Emulation.clearDeviceMetricsOverride", json!({})),
    };
    if user_agent.as_ref().is_some_and(|value| {
        value.len() > 512
            || value.trim().is_empty()
            || !value.bytes().all(|byte| (b' '..=b'~').contains(&byte))
    }) {
        return Err("Enter a user agent with 1 to 512 printable ASCII characters.".into());
    }

    let (tx, rx) = oneshot::channel();
    let metrics_target = target.clone();
    request
        .on_main(move |_, project| {
            metrics_target.with_tab(project, |tab| {
                let session = tab.session.clone();
                let shape =
                    |viewport: EmulatedViewport| (viewport.width, viewport.height, viewport.mobile);
                // Fitting the same preview into a resized pane does not change the agent's page.
                if matches!(metrics_target, Target::User(_))
                    && viewport.map(shape) != session.viewport.get().map(shape)
                {
                    session.require_user_input()?;
                }
                send(&tab.view.webview(), method, params, move |result| {
                    if result.is_ok() {
                        session.viewport.set(viewport);
                    }
                    let _ = tx.send(result);
                })
            })
        })
        .await?;
    wait(rx).await?;

    let (tx, rx) = oneshot::channel();
    request
        .on_main(move |_, project| {
            target.with_tab(project, |tab| {
                if !tab.shown() {
                    project.place_tab(tab, false)?;
                }
                if *tab.session.user_agent.borrow() == user_agent {
                    let _ = tx.send(Ok(()));
                    return Ok(());
                }
                if matches!(target, Target::User(_)) {
                    tab.session.require_user_input()?;
                }
                let core = tab.view.webview();
                let reload = core.clone();
                let session = tab.session.clone();
                let approved_target = target.clone();
                // The Settings2 setter cannot reset with an empty string and can affect shared workers.
                let params = json!({ "userAgent": user_agent.as_deref().unwrap_or_default() });
                send(
                    &core,
                    "Emulation.setUserAgentOverride",
                    params,
                    move |result| {
                        let result = result.and_then(|()| {
                            session.user_agent.replace(user_agent);
                            let has_page = !session.state.borrow().url.is_empty();
                            if has_page {
                                let reload_page =
                                    || unsafe { reload.Reload() }.map_err(browser_error);
                                if matches!(approved_target, Target::Agent { .. }) {
                                    let project = session.project.upgrade().ok_or(
                                        "The approved browser page has changed or is not ready.",
                                    )?;
                                    approved_target.with_tab(&project, |_| reload_page())?;
                                } else {
                                    // A user tab can be deselected or locked while the override is applied.
                                    session.require_user_input()?;
                                    reload_page()?;
                                }
                            }
                            Ok(())
                        });
                        let _ = tx.send(result);
                    },
                )
            })
        })
        .await?;
    wait(rx).await
}

fn send(
    core: &ICoreWebView2,
    method: &str,
    params: Value,
    done: impl FnOnce(Result<(), String>) + 'static,
) -> Result<(), String> {
    let handler = CallDevToolsProtocolMethodCompletedHandler::create(Box::new(move |status, _| {
        done(status.map_err(browser_error));
        Ok(())
    }));
    // This WebView2 interface and its callback stay on the owning UI thread.
    unsafe {
        core.CallDevToolsProtocolMethod(
            &HSTRING::from(method),
            &HSTRING::from(params.to_string()),
            &handler,
        )
    }
    .map_err(browser_error)
}

async fn wait(rx: oneshot::Receiver<Result<(), String>>) -> Result<(), String> {
    tokio::time::timeout(Duration::from_secs(5), rx)
        .await
        .map_err(|_| "The browser did not respond in time. Retry once, or call read or screenshot to check the page.".to_string())?
        .map_err(browser_error)?
}
