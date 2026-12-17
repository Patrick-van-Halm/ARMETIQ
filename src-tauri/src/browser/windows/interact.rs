//! Sends trusted mouse and keyboard input to the agent's Browser tab through DevTools.

use super::super::{InteractAction, Interaction, View};
use super::{ExtractGuard, Request, browser_error, extract, extract_guarded, status, with_view};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{
    sync::atomic::Ordering,
    time::{Duration, Instant},
};
use tokio::sync::oneshot;
use webview2_com::CallDevToolsProtocolMethodCompletedHandler;
use windows_core::HSTRING;
use wry::WebViewExtWindows;

// Reports milliseconds since the DOM last changed; the first call starts watching.
const QUIET_SCRIPT: &str = "(() => { const k = Symbol.for('armetiq.browser-quiet'); if (!window[k]) { const state = { last: performance.now() }; new MutationObserver(() => { state.last = performance.now(); }).observe(document, { subtree: true, childList: true, attributes: true, characterData: true }); window[k] = state; return 0; } return performance.now() - window[k].last; })()";

// Focus can sit inside shadow roots and frames, so follow it down before selecting the text.
const CLEAR_SCRIPT: &str = "(() => { let el = document.activeElement; for (let i = 0; i < 20 && el; i++) { const inner = el.shadowRoot?.activeElement ?? (() => { try { return el.contentDocument?.activeElement; } catch { return null; } })(); if (!inner || inner === el) break; el = inner; } if (el?.select) el.select(); else if (el?.isContentEditable) el.ownerDocument.execCommand('selectAll'); return true; })()";

// The browser hands these interactions to the user instead of retrying them.
const SIGN_IN: &str = "Sign-in required: ";

const PAGE_CHANGED: &str =
    "The page changed before the action finished. Check the page and try again.";

// Key name, Windows virtual-key code and the text the key inserts.
const KEYS: &[(&str, u32, &str)] = &[
    ("Enter", 13, "\r"),
    ("Tab", 9, ""),
    ("Escape", 27, ""),
    ("Backspace", 8, ""),
    ("Delete", 46, ""),
    ("ArrowUp", 38, ""),
    ("ArrowDown", 40, ""),
    ("ArrowLeft", 37, ""),
    ("ArrowRight", 39, ""),
    ("PageUp", 33, ""),
    ("PageDown", 34, ""),
    ("Home", 36, ""),
    ("End", 35, ""),
    ("Space", 32, " "),
];

#[derive(Deserialize)]
struct Point {
    x: f64,
    y: f64,
    label: String,
    // Viewport height in CSS pixels, so scrolling can move by pages.
    #[serde(default)]
    page: f64,
}

#[derive(Deserialize)]
#[serde(untagged)]
enum Located {
    Point(Point),
    SignIn {
        #[serde(rename = "signIn")]
        sign_in: String,
    },
    Missing {
        error: String,
    },
}

#[derive(Debug, PartialEq)]
struct KeyPress {
    key: String,
    code: String,
    vk: u32,
    text: String,
    modifiers: u32,
}

/// Parses "Enter", "a" or a combination such as "Control+Shift+K".
fn parse_key(spec: &str) -> Result<KeyPress, String> {
    let unsupported = || {
        let names: Vec<_> = KEYS.iter().map(|(name, ..)| *name).collect();
        format!(
            "Press supports {}, a letter or digit, and combinations with Control, Shift, Alt or Meta such as Control+A.",
            names.join(", ")
        )
    };
    let parts: Vec<&str> = spec.split('+').map(str::trim).collect();
    let (name, held) = parts.split_last().ok_or_else(unsupported)?;
    let mut modifiers = 0;
    for modifier in held {
        modifiers |= match modifier.to_ascii_lowercase().as_str() {
            "alt" => 1,
            "control" | "ctrl" => 2,
            "meta" | "cmd" | "win" => 4,
            "shift" => 8,
            _ => return Err(unsupported()),
        };
    }
    // A shortcut runs a command instead of inserting text.
    let shortcut = modifiers & 7 != 0;
    if let Some(&(key, vk, text)) = KEYS.iter().find(|(key, ..)| key.eq_ignore_ascii_case(name)) {
        return Ok(KeyPress {
            key: if key == "Space" { " " } else { key }.into(),
            code: key.into(),
            vk,
            text: if shortcut { "" } else { text }.into(),
            modifiers,
        });
    }
    let mut chars = name.chars();
    if let (Some(c), None) = (chars.next(), chars.next())
        && c.is_ascii_alphanumeric()
    {
        let upper = c.to_ascii_uppercase();
        let key = if modifiers & 8 != 0 {
            upper
        } else {
            c.to_ascii_lowercase()
        };
        return Ok(KeyPress {
            key: key.into(),
            code: if c.is_ascii_digit() {
                format!("Digit{c}")
            } else {
                format!("Key{upper}")
            },
            vk: upper.into(),
            text: if shortcut { String::new() } else { key.into() },
            modifiers,
        });
    }
    Err(unsupported())
}

fn target_script(input: &Value) -> String {
    include_str!("../../browser_target.js").replacen(
        "/* interaction target */ {}",
        &input.to_string(),
        1,
    )
}

/// Numbers the visible interactive elements so later actions can name them by index.
pub(in crate::browser) async fn elements(request: &Request) -> Result<String, String> {
    let _render = request.render(View::Agent).await?;
    #[derive(Deserialize)]
    struct Listed {
        text: String,
    }
    let script = target_script(&json!({ "mode": "list" }));
    extract(request, View::Agent, None, script.into(), |_, raw| {
        serde_json::from_str::<Listed>(raw)
            .map(|listed| listed.text.chars().take(12_000).collect())
            .map_err(|_| "Could not list the page's elements.".into())
    })
    .await
}

pub(in crate::browser) async fn run(
    scope: Request,
    request: Interaction,
) -> Result<String, String> {
    let scope = &scope;
    let Interaction {
        action,
        target,
        index,
        x,
        y,
        text,
        pages,
        tab,
    } = request;
    let target = target
        .map(|target| target.trim().to_owned())
        .filter(|target| !target.is_empty());
    let text = text.unwrap_or_default();
    if target
        .as_ref()
        .is_some_and(|target| target.chars().count() > 500)
        || text.chars().count() > 4000
    {
        return Err("The target or text is too long.".into());
    }
    if index.is_some_and(|index| !(1..=1000).contains(&index)) {
        return Err("Use an element number from the latest list.".into());
    }
    let point = match (x, y) {
        (Some(x), Some(y)) if [x, y].iter().all(|value| (0.0..=32768.0).contains(value)) => {
            Some((x, y))
        }
        (None, None) => None,
        _ => return Err("Give both x and y in screenshot pixels between 0 and 32,768.".into()),
    };
    let named = index.is_some() || target.is_some() || point.is_some();
    let show = matches!(action, InteractAction::Show);
    if show {
        scope
            .on_main(move |window, project| project.show(window, tab))
            .await?;
        if !named {
            return Ok("Showed the tab to the user.".into());
        }
    }
    let _render = scope.render(View::Agent).await?;
    let expected = revision(scope).await?;
    let select = matches!(action, InteractAction::Select);
    if select && (text.is_empty() || (index.is_none() && target.is_none())) {
        return Err("Name the dropdown by index or target, and the option in text.".into());
    }
    let scroll = matches!(action, InteractAction::Scroll);
    // Every action except scrolling and showing is checked for a sign-in, including typing into the focused field.
    let input = json!({
        "mode": if select { "select" } else if show { "show" } else { "locate" },
        "target": target, "index": index, "option": text,
        "x": point.map(|p| p.0), "y": point.map(|p| p.1),
        "skipSignInCheck": scroll || show,
    });
    let located = locate(scope, expected, &input).await?;
    let place = (named || scroll).then_some(located);
    let summary = match action {
        InteractAction::Click => {
            let place =
                place.ok_or("Give an element index, target or screenshot coordinates to click.")?;
            click(scope, expected, &place).await?;
            format!(
                "Clicked {} at ({:.0}, {:.0}).",
                place.label, place.x, place.y
            )
        }
        InteractAction::Type => {
            if text.is_empty() {
                return Err("Supply the text to type.".into());
            }
            if let Some(place) = &place {
                click(scope, expected, place).await?;
                // Like a person retyping a field: select its text so the new text replaces it.
                extract_guarded(
                    scope,
                    View::Agent,
                    None,
                    Some(ExtractGuard::Interaction(expected)),
                    CLEAR_SCRIPT.into(),
                    |_, _| Ok(()),
                )
                .await?;
            }
            send(scope, expected, "Input.insertText", json!({ "text": text })).await?;
            let count = text.chars().count();
            place.map_or_else(
                || format!("Typed {count} characters into the focused element."),
                |place| {
                    format!(
                        "Replaced the text in {} with {count} characters.",
                        place.label
                    )
                },
            )
        }
        InteractAction::Press => {
            let press = parse_key(&text)?;
            if let Some(place) = &place {
                click(scope, expected, place).await?;
            }
            let event = |kind: &str| {
                json!({
                    "type": kind, "key": press.key, "code": press.code, "text": press.text,
                    "unmodifiedText": press.text, "modifiers": press.modifiers,
                    "windowsVirtualKeyCode": press.vk, "nativeVirtualKeyCode": press.vk,
                })
            };
            let down = if press.text.is_empty() {
                "rawKeyDown"
            } else {
                "keyDown"
            };
            send(scope, expected, "Input.dispatchKeyEvent", event(down)).await?;
            send(scope, expected, "Input.dispatchKeyEvent", event("keyUp")).await?;
            format!("Pressed {}.", text.trim())
        }
        InteractAction::Scroll => {
            let place = place.ok_or("Could not find where to scroll.")?;
            let pages = pages.unwrap_or(1.0).clamp(-10.0, 10.0);
            if pages == 0.0 {
                return Err("Scroll by a nonzero number of pages.".into());
            }
            let page = if place.page > 0.0 { place.page } else { 600.0 };
            // A wheel event also reaches canvases, where it usually zooms.
            let wheel = json!({
                "type": "mouseWheel", "x": place.x, "y": place.y,
                "deltaX": 0, "deltaY": pages * page * 0.8,
            });
            send(scope, expected, "Input.dispatchMouseEvent", wheel).await?;
            format!(
                "Scrolled {} {} pages over {}.",
                if pages > 0.0 { "down" } else { "up" },
                pages.abs(),
                place.label
            )
        }
        InteractAction::Select => {
            let place = place.ok_or("Could not find the dropdown.")?;
            format!("Selected {}.", place.label)
        }
        InteractAction::Show => {
            let place = place.ok_or("Could not find that part of the page.")?;
            format!(
                "Showed the user {}, highlighted for a few seconds.",
                place.label
            )
        }
    };
    settle(scope).await;
    let state = scope
        .on_main(|_, project| Ok(status(project, View::Agent)))
        .await?;
    let mut reply = format!(
        "{summary}\nPage: {} | {}{}",
        state.title,
        state.url,
        if state.loading { " (loading)" } else { "" }
    );
    // A click can open a link in a new tab, which then becomes the agent's tab.
    let (count, list) = scope
        .on_main(|_, project| Ok((project.list().len(), project.describe())))
        .await?;
    if count > 1 {
        reply.push('\n');
        reply.push_str(&list);
    }
    if !state.loading
        && let Ok(list) = elements(scope).await
    {
        reply.push('\n');
        reply.push_str(&list);
    }
    Ok(reply)
}

/// Waits until the page stops loading and its DOM is quiet, so the reply shows the result.
/// Pages that animate their DOM continuously reach the time limit instead.
async fn settle(scope: &Request) {
    let start = Instant::now();
    tokio::time::sleep(Duration::from_millis(150)).await;
    while start.elapsed() < Duration::from_secs(3) {
        let loading = scope
            .on_main(|_, project| Ok(status(project, View::Agent).loading))
            .await
            .unwrap_or(false);
        if !loading {
            let quiet = extract(scope, View::Agent, None, QUIET_SCRIPT.into(), |_, raw| {
                raw.trim().parse::<f64>().map_err(|_| String::new())
            })
            .await;
            if quiet.is_err() || quiet.is_ok_and(|ms| ms >= 400.0) {
                return;
            }
        }
        tokio::time::sleep(Duration::from_millis(150)).await;
    }
}

async fn revision(scope: &Request) -> Result<u64, String> {
    scope
        .on_main(|_, project| {
            with_view(project, View::Agent, |_, session| {
                let state = session.state.borrow();
                if state.loading || state.error.is_some() || state.url.is_empty() {
                    return Err("Wait for a page to finish loading before using it.".into());
                }
                Ok(session.revision.load(Ordering::Relaxed))
            })
        })
        .await
}

async fn locate(scope: &Request, expected: u64, input: &Value) -> Result<Point, String> {
    let located = extract_guarded(
        scope,
        View::Agent,
        None,
        Some(ExtractGuard::Interaction(expected)),
        target_script(input).into(),
        |_, raw| {
            serde_json::from_str::<Located>(raw)
                .map_err(|_| "Could not find that element on the page.".into())
        },
    )
    .await?;
    match located {
        Located::Point(point)
            if [point.x, point.y]
                .iter()
                .all(|value| (0.0..=32768.0).contains(value)) =>
        {
            Ok(Point {
                label: point.label.chars().take(120).collect(),
                ..point
            })
        }
        Located::Point(_) => Err("That element has no clickable position.".into()),
        Located::SignIn { sign_in } => Err(format!(
            "{SIGN_IN}{}.",
            sign_in.chars().take(200).collect::<String>()
        )),
        Located::Missing { error } => Err(error.chars().take(4000).collect()),
    }
}

async fn click(scope: &Request, expected: u64, place: &Point) -> Result<(), String> {
    let (x, y) = (place.x, place.y);
    send(
        scope,
        expected,
        "Input.dispatchMouseEvent",
        json!({ "type": "mouseMoved", "x": x, "y": y }),
    )
    .await?;
    for kind in ["mousePressed", "mouseReleased"] {
        let event = json!({ "type": kind, "x": x, "y": y, "button": "left", "clickCount": 1 });
        send(scope, expected, "Input.dispatchMouseEvent", event).await?;
    }
    Ok(())
}

async fn send(
    scope: &Request,
    expected: u64,
    method: &'static str,
    params: Value,
) -> Result<(), String> {
    let (tx, rx) = oneshot::channel();
    let params = params.to_string();
    scope
        .on_main(move |_, project| {
            with_view(project, View::Agent, |view, session| {
                if session.revision.load(Ordering::Relaxed) != expected {
                    return Err(PAGE_CHANGED.into());
                }
                let handler = CallDevToolsProtocolMethodCompletedHandler::create(Box::new(
                    move |status, _| {
                        let _ = tx.send(status.map_err(browser_error));
                        Ok(())
                    },
                ));
                // The WebView2 interface is accessed only on its owning UI thread.
                unsafe {
                    view.webview().CallDevToolsProtocolMethod(
                        &HSTRING::from(method),
                        &HSTRING::from(params),
                        &handler,
                    )
                }
                .map_err(browser_error)
            })
        })
        .await?;
    tokio::time::timeout(Duration::from_secs(5), rx)
        .await
        .map_err(|_| "The browser did not respond in time. Retry once, or call read or screenshot to check the page.".to_string())?
        .map_err(browser_error)?
}

#[cfg(test)]
mod tests {
    use super::parse_key;

    #[test]
    fn parses_named_keys_characters_and_shortcuts() {
        let enter = parse_key("enter").unwrap();
        assert_eq!(
            (enter.key.as_str(), enter.vk, enter.text.as_str()),
            ("Enter", 13, "\r")
        );
        let select_all = parse_key("Control+a").unwrap();
        assert_eq!(
            (
                select_all.code.as_str(),
                select_all.vk,
                select_all.modifiers
            ),
            ("KeyA", 65, 2)
        );
        assert!(select_all.text.is_empty());
        let back_tab = parse_key("Shift+Tab").unwrap();
        assert_eq!((back_tab.vk, back_tab.modifiers), (9, 8));
        assert_eq!(parse_key("7").unwrap().text, "7");
        assert!(parse_key("Hyper+A").is_err() && parse_key("F13").is_err());
    }
}
