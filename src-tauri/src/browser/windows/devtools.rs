//! Native inspector and a fixed set of read-only diagnostics for agent tabs.

use super::{Request, Session, View, browser_error, tabs, with_view};
use crate::browser::DiagnosticsKind as Kind;
use serde_json::Value;
use std::{
    collections::{HashMap, VecDeque},
    rc::Rc,
    sync::atomic::Ordering,
    time::Duration,
};
use tauri::Url;
use tokio::sync::oneshot;
use webview2_com::{
    CallDevToolsProtocolMethodCompletedHandler, DevToolsProtocolEventReceivedEventHandler,
    Microsoft::Web::WebView2::Win32::ICoreWebView2, take_pwstr,
};
use windows_core::{HSTRING, PWSTR};
use wry::WebViewExtWindows;

const MAX_LINES: usize = 40;
const MAX_LINE_CHARS: usize = 480;
const MAX_REPORT_BYTES: usize = 5_000;

#[derive(Default)]
pub(super) struct Diagnostics {
    console: VecDeque<String>,
    network: VecDeque<String>,
    requests: HashMap<String, (String, f64)>,
}

pub(in crate::browser) fn open() -> Result<(), String> {
    with_view(&tabs::current(), View::User, |view, session| {
        session.require_user_input()?;
        // Only the normal browser enables the native inspector; Research remains read-only.
        unsafe { view.webview().OpenDevToolsWindow() }.map_err(browser_error)
    })
}

fn current(session: &Session, url: &str, navigation_id: u64) -> Result<u64, String> {
    let state = session.state.borrow();
    if state.url != url
        || state.navigation_id != Some(navigation_id)
        || state.loading
        || state.error.is_some()
    {
        return Err("The browser page changed. Ask to inspect the new page.".into());
    }
    Ok(session.revision.load(Ordering::Relaxed))
}

pub(in crate::browser) async fn read(
    request: Request,
    url: String,
    navigation_id: u64,
    kind: Kind,
) -> Result<String, String> {
    let _render = request.render(View::Agent).await?;
    let method = match kind {
        Kind::Console | Kind::Network => {
            return request
                .on_main(move |_, project| {
                    with_view(project, View::Agent, |_, session| {
                        current(session, &url, navigation_id)?;
                        let data = session.diagnostics.borrow();
                        let (entries, empty) = if matches!(kind, Kind::Console) {
                            (&data.console, "No console messages on this page.")
                        } else {
                            (&data.network, "No network activity recorded on this page.")
                        };
                        Ok(if entries.is_empty() {
                            empty.into()
                        } else {
                            report(entries.iter().map(String::as_str))
                        })
                    })
                })
                .await;
        }
        Kind::Memory => "Runtime.getHeapUsage",
        Kind::Sources => "Page.getResourceTree",
        Kind::Performance => "Performance.getMetrics",
    };
    let (tx, rx) = oneshot::channel();
    let (url, revision) = request
        .on_main(move |_, project| {
            with_view(project, View::Agent, |view, session| {
                let revision = current(session, &url, navigation_id)?;
                let mut tx = Some(tx);
                let handler = CallDevToolsProtocolMethodCompletedHandler::create(Box::new(
                    move |status, result| {
                        if let Some(tx) = tx.take() {
                            let _ = tx.send(status.map(|()| result).map_err(browser_error));
                        }
                        Ok(())
                    },
                ));
                // Fixed read-only methods only, called on the WebView's owning thread.
                unsafe { call(&view.webview(), method, &handler) }.map_err(browser_error)?;
                Ok((url, revision))
            })
        })
        .await?;
    let payload = tokio::time::timeout(Duration::from_secs(5), rx)
        .await
        .map_err(|_| "Reading browser diagnostics timed out.")?
        .map_err(browser_error)??;
    request
        .on_main(move |_, project| {
            with_view(project, View::Agent, |_, session| {
                if current(session, &url, navigation_id)? != revision {
                    return Err("The browser tab changed. Ask to inspect the new tab.".into());
                }
                Ok(())
            })
        })
        .await?;
    let data: Value = serde_json::from_str(&payload).map_err(browser_error)?;
    Ok(match kind {
        Kind::Memory => heap_usage(&data),
        Kind::Sources => sources(&data),
        Kind::Performance => performance(&data),
        Kind::Console | Kind::Network => unreachable!("handled before querying the protocol"),
    })
}

pub(super) fn register(core: &ICoreWebView2, session: &Rc<Session>) -> windows_core::Result<()> {
    type Capture = fn(&mut Diagnostics, &Value);
    let events: [(&str, Capture); 5] = [
        ("Runtime.consoleAPICalled", record_console),
        ("Runtime.exceptionThrown", record_exception),
        ("Network.requestWillBeSent", record_request),
        ("Network.responseReceived", record_response),
        ("Network.loadingFailed", record_failure),
    ];
    for (event, capture) in events {
        let session = Rc::downgrade(session);
        let handler =
            DevToolsProtocolEventReceivedEventHandler::create(Box::new(move |_, args| {
                let (Some(args), Some(session)) = (args, session.upgrade()) else {
                    return Ok(());
                };
                let mut json = PWSTR::null();
                // WebView2 creates the event on its owning UI thread.
                unsafe { args.ParameterObjectAsJson(&mut json)? };
                let json = take_pwstr(json);
                if json.len() <= 512 * 1024
                    && let Ok(data) = serde_json::from_str(&json)
                {
                    capture(&mut session.diagnostics.borrow_mut(), &data);
                }
                Ok(())
            }));
        unsafe {
            core.GetDevToolsProtocolEventReceiver(&HSTRING::from(event))?
                .add_DevToolsProtocolEventReceived(&handler, &mut 0)?;
        }
    }
    for domain in ["Runtime.enable", "Network.enable", "Performance.enable"] {
        let handler = CallDevToolsProtocolMethodCompletedHandler::create(Box::new(|_, _| Ok(())));
        unsafe { call(core, domain, &handler)? };
    }
    Ok(())
}

unsafe fn call(
    core: &ICoreWebView2,
    method: &str,
    handler: &webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2CallDevToolsProtocolMethodCompletedHandler,
) -> windows_core::Result<()> {
    unsafe {
        core.CallDevToolsProtocolMethod(&HSTRING::from(method), &HSTRING::from("{}"), handler)
    }
}

fn report<'a>(lines: impl DoubleEndedIterator<Item = &'a str>) -> String {
    let mut bytes = 0;
    let mut kept = Vec::new();
    for line in lines.rev() {
        bytes += line.len() + 1;
        if bytes > MAX_REPORT_BYTES {
            kept.push("Earlier entries omitted.");
            break;
        }
        kept.push(line);
    }
    kept.reverse();
    kept.join("\n")
}

fn push(entries: &mut VecDeque<String>, line: String) {
    if entries.len() == MAX_LINES {
        entries.pop_front();
    }
    entries.push_back(line);
}

fn describe(argument: &Value) -> Option<String> {
    argument["value"]
        .as_str()
        .or_else(|| argument["unserializableValue"].as_str())
        .or_else(|| argument["description"].as_str())
        .map(str::to_owned)
        .or_else(|| argument.get("value").map(Value::to_string))
        .or_else(|| argument["type"].as_str().map(str::to_owned))
}

fn record_console(data: &mut Diagnostics, event: &Value) {
    if let (Some(level), Some(args)) = (event["type"].as_str(), event["args"].as_array()) {
        let level = if level == "warning" { "warn" } else { level };
        let parts = args.iter().take(12).filter_map(describe);
        push(&mut data.console, line(level, parts));
    }
}

fn record_exception(data: &mut Diagnostics, event: &Value) {
    let details = &event["exceptionDetails"];
    if let Some(message) =
        describe(&details["exception"]).or_else(|| details["text"].as_str().map(str::to_owned))
    {
        push(&mut data.console, line("exception", [message]));
    }
}

fn line(level: &str, parts: impl IntoIterator<Item = impl AsRef<str>>) -> String {
    let mut remaining = MAX_LINE_CHARS;
    let mut result = format!("[{level}]");
    for part in parts {
        if remaining == 0 {
            break;
        }
        result.push(' ');
        for ch in part.as_ref().chars().take(remaining) {
            result.push(if ch.is_control() { ' ' } else { ch });
            remaining -= 1;
        }
    }
    result
}

fn diagnostic_url(raw: &str) -> Option<String> {
    let mut url = Url::parse(raw).ok()?;
    if !matches!(url.scheme(), "http" | "https") {
        return None;
    }
    url.set_username("").ok()?;
    url.set_password(None).ok()?;
    url.set_query(None);
    url.set_fragment(None);
    Some(url.as_str().chars().take(MAX_LINE_CHARS).collect())
}

fn record_request(data: &mut Diagnostics, event: &Value) {
    if let (Some(id), Some(raw), Some(time)) = (
        event["requestId"].as_str(),
        event["request"]["url"].as_str().and_then(diagnostic_url),
        event["timestamp"].as_f64(),
    ) {
        if data.requests.len() >= 128 {
            data.requests.clear();
        }
        if let Some(redirect) = event["redirectResponse"]["status"].as_i64()
            && let Some((previous, _)) = data.requests.get(id)
        {
            push(&mut data.network, format!("{redirect} {previous}"));
        }
        data.requests.insert(id.to_owned(), (raw, time));
    }
}

fn record_response(data: &mut Diagnostics, event: &Value) {
    let previous = event["requestId"]
        .as_str()
        .and_then(|id| data.requests.remove(id));
    let response = &event["response"];
    if let (Some(status), Some(url)) = (
        response["status"].as_i64(),
        response["url"].as_str().and_then(diagnostic_url),
    ) {
        let timing = match (previous, event["timestamp"].as_f64()) {
            (Some((_, start)), Some(end)) => {
                format!(" ({:.0} ms)", (end - start).max(0.0) * 1000.0)
            }
            _ => String::new(),
        };
        push(&mut data.network, format!("{status} {url}{timing}"));
    }
}

fn record_failure(data: &mut Diagnostics, event: &Value) {
    if let Some((url, _)) = event["requestId"]
        .as_str()
        .and_then(|id| data.requests.remove(id))
    {
        let error = event["errorText"].as_str().filter(|text| {
            text.starts_with("net::ERR_")
                && text.chars().all(|c| {
                    c.is_ascii_uppercase() || c.is_ascii_lowercase() || c == ':' || c == '_'
                })
        });
        let error = error.unwrap_or("Request did not complete");
        push(&mut data.network, format!("Failed {url}: {error}"));
    }
}

fn heap_usage(data: &Value) -> String {
    match (data["usedSize"].as_f64(), data["totalSize"].as_f64()) {
        (Some(used), Some(total)) => {
            format!("Used JS heap: {used:.0} bytes\nTotal JS heap: {total:.0} bytes")
        }
        _ => "JavaScript heap usage is unavailable.".into(),
    }
}

fn sources(data: &Value) -> String {
    let mut pending = vec![&data["frameTree"]];
    let mut lines = Vec::new();
    for _ in 0..32 {
        let Some(frame) = pending.pop() else { break };
        if let Some(children) = frame["childFrames"].as_array() {
            pending.extend(children.iter().take(32));
        }
        if let Some(resources) = frame["resources"].as_array() {
            for resource in resources {
                let kind = resource["type"].as_str().unwrap_or_default();
                if matches!(kind, "Script" | "Stylesheet")
                    && let Some(url) = resource["url"].as_str().and_then(diagnostic_url)
                {
                    let entry = format!("{kind} {url}");
                    if !lines.contains(&entry) {
                        lines.push(entry);
                    }
                    if lines.len() == MAX_LINES {
                        return report(lines.iter().map(String::as_str));
                    }
                }
            }
        }
    }
    if lines.is_empty() {
        "No external scripts or stylesheets found on this page.".into()
    } else {
        report(lines.iter().map(String::as_str))
    }
}

fn performance(data: &Value) -> String {
    let Some(metrics) = data["metrics"].as_array() else {
        return "Performance metrics are unavailable.".into();
    };
    let lines: Vec<_> = metrics
        .iter()
        .filter_map(|metric| {
            let name = metric["name"].as_str()?;
            let value = metric["value"].as_f64()?;
            match name {
                "TaskDuration" | "ScriptDuration" | "LayoutDuration" | "RecalcStyleDuration" => {
                    Some(format!("{name}: {:.2} ms", value * 1000.0))
                }
                "Nodes" | "Documents" => Some(format!("{name}: {value:.0}")),
                _ => None,
            }
        })
        .collect();
    if lines.is_empty() {
        "Performance metrics are unavailable.".into()
    } else {
        lines.join("\n")
    }
}
