use serde::{Deserialize, Serialize};
#[cfg(any(windows, test))]
use tauri::Url;
use tauri::WebviewWindow;

#[cfg(windows)]
mod research_proxy;
#[cfg(windows)]
mod windows;

#[derive(Default, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BrowserState {
    url: String,
    title: String,
    loading: bool,
    error: Option<String>,
    can_go_back: bool,
    can_go_forward: bool,
    navigation_id: Option<u64>,
    requested_url: String,
}

#[derive(Deserialize)]
pub struct Bounds {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum History {
    Back,
    Forward,
    Reload,
}

#[derive(Serialize)]
pub struct Page {
    url: String,
    title: String,
    html: String,
    truncated: bool,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchResult {
    title_html: String,
    url: String,
    snippet_html: String,
}

#[derive(Serialize)]
pub struct BrowserCapture {
    image: String,
    width: f64,
    height: f64,
    url: String,
    title: String,
}

#[derive(Deserialize, Serialize)]
pub struct InspectBox {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
}

#[derive(Deserialize, Serialize)]
pub struct InspectedElement {
    selector: String,
    tag: String,
    text: String,
    html: String,
    styles: std::collections::BTreeMap<String, String>,
    rect: InspectBox,
}

#[cfg(not(windows))]
const UNAVAILABLE: &str = "The built-in browser is available on Windows only.";

#[tauri::command]
pub async fn browser_status(
    window: WebviewWindow,
    research: Option<bool>,
) -> Result<BrowserState, String> {
    #[cfg(windows)]
    return windows::on_main(window, move |_| {
        Ok(windows::status(research.unwrap_or_default()))
    })
    .await;
    #[cfg(not(windows))]
    Err(UNAVAILABLE.into())
}

#[tauri::command]
pub async fn browser_layout(
    window: WebviewWindow,
    bounds: Option<Bounds>,
    research: Option<bool>,
) -> Result<(), String> {
    #[cfg(windows)]
    return windows::on_main(window, move |_| {
        windows::layout(bounds, research.unwrap_or_default())
    })
    .await;
    #[cfg(not(windows))]
    Err(UNAVAILABLE.into())
}

#[tauri::command]
pub async fn browser_navigate(
    window: WebviewWindow,
    input: String,
    search: Option<bool>,
    research: Option<bool>,
) -> Result<String, String> {
    #[cfg(windows)]
    {
        let target = destination(&input, search.unwrap_or_default())?;
        let proxy = if research.unwrap_or_default() {
            if target.scheme() != "https" || target.port_or_known_default() != Some(443) {
                return Err("Rendered research requires an HTTPS address on port 443.".into());
            }
            Some(research_proxy::port().await?)
        } else {
            None
        };
        return windows::on_main(window, move |window| {
            windows::navigate(window, &target, proxy)?;
            Ok(target.into())
        })
        .await;
    }
    #[cfg(not(windows))]
    Err(UNAVAILABLE.into())
}

#[tauri::command]
pub async fn browser_history(window: WebviewWindow, action: History) -> Result<(), String> {
    #[cfg(windows)]
    return windows::on_main(window, move |_| windows::history(action)).await;
    #[cfg(not(windows))]
    Err(UNAVAILABLE.into())
}

#[tauri::command]
pub async fn browser_page(
    window: WebviewWindow,
    navigation_id: Option<u64>,
    research: Option<bool>,
) -> Result<Page, String> {
    #[cfg(windows)]
    return windows::page(window, navigation_id, research.unwrap_or_default()).await;
    #[cfg(not(windows))]
    Err(UNAVAILABLE.into())
}

#[tauri::command]
pub async fn browser_capture(
    window: WebviewWindow,
    research: bool,
) -> Result<BrowserCapture, String> {
    #[cfg(windows)]
    return windows::annotate::capture(window, research).await;
    #[cfg(not(windows))]
    Err(UNAVAILABLE.into())
}

#[tauri::command]
pub async fn browser_inspect(
    window: WebviewWindow,
    research: bool,
    boxes: Vec<InspectBox>,
) -> Result<Vec<Option<InspectedElement>>, String> {
    #[cfg(windows)]
    return windows::annotate::inspect(window, research, boxes).await;
    #[cfg(not(windows))]
    Err(UNAVAILABLE.into())
}

#[tauri::command]
pub async fn browser_search_results(
    window: WebviewWindow,
    navigation_id: u64,
) -> Result<Vec<SearchResult>, String> {
    #[cfg(windows)]
    return windows::search_results(window, navigation_id).await;
    #[cfg(not(windows))]
    Err(UNAVAILABLE.into())
}

#[cfg(any(windows, test))]
fn destination(input: &str, search: bool) -> Result<Url, String> {
    let input = input.trim();
    if input.is_empty() || input.len() > 4096 || input.chars().any(char::is_control) {
        return Err("Enter a web address or a search up to 4,096 bytes.".into());
    }
    if search {
        return Ok(search_url(input));
    }
    if input.starts_with("//") || (!input.chars().any(char::is_whitespace) && input.contains("://"))
    {
        let input = if input.starts_with("//") {
            format!("https:{input}")
        } else {
            input.into()
        };
        return Url::parse(&input)
            .ok()
            .filter(public_url)
            .ok_or_else(|| "Only public HTTP and HTTPS addresses can be opened.".into());
    }
    let host = input.split(['/', '?', '#', ':']).next().unwrap_or_default();
    if !input.chars().any(char::is_whitespace)
        && (host.contains('.') || host.eq_ignore_ascii_case("localhost"))
    {
        return destination(&format!("https://{input}"), false);
    }
    if !host.is_empty()
        && input[host.len()..].starts_with(':')
        && host
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '+' | '-' | '.'))
    {
        return Err("Only public HTTP and HTTPS addresses can be opened.".into());
    }
    Ok(search_url(input))
}

#[cfg(any(windows, test))]
fn search_url(query: &str) -> Url {
    // aislop-ignore-next-line ai-slop/hardcoded-url -- DuckDuckGo's public search address is product behavior, not deployment configuration.
    let mut url = Url::parse("https://duckduckgo.com/").expect("search URL is valid");
    url.query_pairs_mut().append_pair("q", query);
    url
}

// This filters destinations, not DNS answers or browser subresources.
#[cfg(any(windows, test))]
fn public_url(url: &Url) -> bool {
    if !matches!(url.scheme(), "http" | "https")
        || !url.username().is_empty()
        || url.password().is_some()
    {
        return false;
    }
    let Some(host) = url.host_str() else {
        return false;
    };
    if let Ok(ip) = host.trim_matches(['[', ']']).parse() {
        return public_ip(ip);
    }
    let host = host.trim_end_matches('.');
    host.contains('.')
        && ![
            ".localhost",
            ".local",
            ".internal",
            ".home.arpa",
            ".lan",
            ".onion",
        ]
        .iter()
        .any(|suffix| host.ends_with(suffix))
}

#[cfg(any(windows, test))]
fn public_ip(ip: std::net::IpAddr) -> bool {
    match ip {
        std::net::IpAddr::V4(ip) => !matches!(
            ip.octets(),
            [0 | 10 | 127 | 224..=255, ..]
                | [100, 64..=127, ..]
                | [169, 254, ..]
                | [172, 16..=31, ..]
                | [192, 0 | 168, ..]
                | [198, 18 | 19, ..]
        ),
        std::net::IpAddr::V6(ip) => {
            let prefix = ip.segments()[0];
            (0x2000..=0x3fff).contains(&prefix) && prefix != 0x2002
        }
    }
}

#[cfg(test)]
mod tests {
    use super::destination;

    #[test]
    fn address_bar_searches_and_opens_public_addresses_without_leaking_invalid_urls() {
        let search = destination("Rust & Markdown", false).unwrap();
        assert_eq!(search.host_str(), Some("duckduckgo.com"));
        assert_eq!(search.query_pairs().next().unwrap().1, "Rust & Markdown");
        assert_eq!(
            destination("example.com/docs", false).unwrap().as_str(),
            "https://example.com/docs"
        );
        let forced = destination("example.com", true).unwrap();
        assert_eq!(forced.host_str(), Some("duckduckgo.com"));
        for input in [
            "file:///C:/",
            "javascript:alert(1)",
            "//user@example.com",
            "http://2130706433",
            "localhost:1420",
            "http://[::ffff:127.0.0.1]",
            // aislop-ignore-next-line ai-slop/hardcoded-url -- This test address covers internal suffixes with a trailing dot.
            "https://agent.dev.local.",
            "http://ipc.localhost",
        ] {
            assert!(destination(input, false).is_err(), "{input}");
        }
    }
}
