use super::super::{BrowserCapture, InspectBox, InspectedElement, View};
use super::{ExtractGuard, Request, browser_error, extract_guarded, with_view};
use serde::Deserialize;
use std::{cell::Cell, sync::atomic::Ordering, time::Duration};
use tokio::sync::oneshot;
use webview2_com::CallDevToolsProtocolMethodCompletedHandler;
use windows_core::w;
use wry::WebViewExtWindows;

#[derive(Deserialize)]
struct Viewport {
    width: f64,
    height: f64,
}

#[derive(Deserialize)]
struct Screenshot {
    data: String,
}

const PAGE_CHANGED: &str = "The page changed while taking a screenshot. Try again.";
const MAX_PNG_BASE64: usize = 16 * 1024 * 1024;
const MAX_INSPECT_JSON: usize = 256 * 1024;

pub(in crate::browser) async fn capture(
    request: Request,
    view: View,
) -> Result<BrowserCapture, String> {
    let _render = request.render(view).await?;
    tokio::time::timeout(Duration::from_secs(10), capture_page(&request, view))
        .await
        .map_err(|_| "Taking a screenshot timed out.".to_string())?
}

async fn capture_page(request: &Request, view: View) -> Result<BrowserCapture, String> {
    let view_kind = view;
    let (size_tx, size_rx) = oneshot::channel();
    let (state, revision, expected) = request
        .on_main(move |_, project| {
            with_view(project, view, |view, session| {
                if view_kind == View::User {
                    session.require_user_input()?;
                }
                let state = session.state.borrow().clone();
                if state.loading {
                    return Err(
                        "Wait for the page to finish loading before taking a screenshot.".into(),
                    );
                }
                if let Some(error) = state.error {
                    return Err(error);
                }
                if state.url.is_empty() {
                    return Err("Open a page in the browser before taking a screenshot.".into());
                }
                let revision = session.revision.clone();
                let expected = revision.load(Ordering::Relaxed);
                let size_tx = Cell::new(Some(size_tx));
                view.evaluate_script_with_callback(
                    "({width: innerWidth, height: innerHeight})",
                    move |raw| {
                        if let Some(tx) = size_tx.take() {
                            let viewport = serde_json::from_str::<Viewport>(&raw)
                                .ok()
                                .filter(|size| size.width > 0.0 && size.height > 0.0)
                                .ok_or("Could not measure the browser viewport.");
                            let _ = tx.send(viewport);
                        }
                    },
                )
                .map_err(browser_error)?;
                Ok((state, revision, expected))
            })
        })
        .await?;
    if revision.load(Ordering::Relaxed) != expected {
        return Err(PAGE_CHANGED.into());
    }
    let viewport = size_rx.await.map_err(browser_error)??;

    let (image_tx, image_rx) = oneshot::channel();
    request
        .on_main(move |_, project| {
            with_view(project, view, |view, session| {
                if view_kind == View::User {
                    session.require_user_input()?;
                }
                if session.revision.load(Ordering::Relaxed) != expected
                    || revision.load(Ordering::Relaxed) != expected
                {
                    return Err(PAGE_CHANGED.into());
                }
                let handler = CallDevToolsProtocolMethodCompletedHandler::create(Box::new(
                    move |status, raw| {
                        let result = if revision.load(Ordering::Relaxed) != expected {
                            Err(PAGE_CHANGED.into())
                        } else {
                            status
                                .map_err(browser_error)
                                .and_then(|_| parse_screenshot(&raw))
                        };
                        let _ = image_tx.send(result);
                        Ok(())
                    },
                ));
                // The WebView2 interface is accessed only on its owning UI thread.
                unsafe {
                    view.webview().CallDevToolsProtocolMethod(
                        w!("Page.captureScreenshot"),
                        w!(r#"{"format":"png"}"#),
                        &handler,
                    )
                }
                .map_err(browser_error)
            })
        })
        .await?;

    Ok(BrowserCapture {
        target: expected.to_string(),
        image: image_rx.await.map_err(browser_error)??,
        width: viewport.width,
        height: viewport.height,
        url: state.url,
        title: state.title,
    })
}

fn parse_screenshot(raw: &str) -> Result<String, String> {
    if raw.len() > MAX_PNG_BASE64 + 64 {
        return Err("This screenshot is too large. Make the browser smaller and try again.".into());
    }
    let screenshot = serde_json::from_str::<Screenshot>(raw)
        .map_err(|_| "Could not read the browser screenshot.")?;
    if screenshot.data.len() > MAX_PNG_BASE64 {
        return Err("This screenshot is too large. Make the browser smaller and try again.".into());
    }
    Ok(format!("data:image/png;base64,{}", screenshot.data))
}

pub(in crate::browser) async fn inspect(
    request: Request,
    view: View,
    boxes: Vec<InspectBox>,
    target: String,
) -> Result<Vec<Option<InspectedElement>>, String> {
    if boxes.len() > 20 {
        return Err("Select no more than 20 areas to inspect at once.".into());
    }
    if boxes.iter().any(|area| {
        [area.x, area.y, area.width, area.height]
            .iter()
            .any(|value| !(0.0..=32768.0).contains(value))
    }) {
        return Err("Selection coordinates and sizes must be between 0 and 32,768 pixels.".into());
    }
    let count = boxes.len();
    let input = serde_json::to_string(&boxes).map_err(browser_error)?;
    let script =
        include_str!("../../browser_inspect.js").replacen("/* inspect boxes */ []", &input, 1);
    let target = target
        .parse()
        .map_err(|_| "The screenshot target is invalid.")?;
    extract_guarded(
        &request,
        view,
        None,
        Some(ExtractGuard::Screenshot(target)),
        script.into(),
        move |_, raw| {
            if raw.len() > MAX_INSPECT_JSON {
                return Err("The selected elements returned too much content.".into());
            }
            let elements: Vec<Option<InspectedElement>> = serde_json::from_str(raw)
                .map_err(|_| "Could not inspect the selected elements.")?;
            if elements.len() != count {
                return Err("Could not inspect all of the selected areas.".into());
            }
            Ok(elements)
        },
    )
    .await
}
