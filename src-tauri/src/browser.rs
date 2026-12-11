use serde::{Deserialize, Serialize};
#[cfg(any(windows, test))]
use tauri::Url;
use tauri::WebviewWindow;

#[cfg(windows)]
mod research_proxy;
#[cfg(windows)]
mod windows;

#[derive(Clone, Serialize)]
#[cfg_attr(not(windows), allow(dead_code))]
pub struct TabInfo {
    id: u32,
    title: String,
    url: String,
    loading: bool,
    active: bool,
    agent: bool,
    locked: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum TabAction {
    New,
    Switch,
    Close,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TabLockAction {
    Lock,
    Release,
    TakeOver,
    Clear,
}

/// Which browser a command acts on: the tab the user sees, the agent's tab, or the research view.
#[derive(Clone, Copy, PartialEq, Eq)]
#[cfg_attr(not(windows), allow(dead_code))]
pub enum View {
    User,
    Agent,
    Research,
}

impl View {
    fn of(research: Option<bool>, agent: Option<bool>) -> Self {
        if research.unwrap_or_default() {
            Self::Research
        } else if agent.unwrap_or_default() {
            Self::Agent
        } else {
            Self::User
        }
    }
}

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

#[derive(Clone, Copy, Deserialize)]
#[cfg_attr(not(windows), allow(dead_code))]
pub struct EmulatedViewport {
    width: u32,
    height: u32,
    mobile: bool,
    scale: f64,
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

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum InteractAction {
    Click,
    Type,
    Press,
    Scroll,
    Select,
    Show,
}

#[derive(Deserialize)]
#[cfg_attr(not(windows), allow(dead_code))]
pub struct Interaction {
    action: InteractAction,
    target: Option<String>,
    index: Option<u32>,
    x: Option<f64>,
    y: Option<f64>,
    text: Option<String>,
    pages: Option<f64>,
    // For show: the tab to bring into view; the agent's tab when absent.
    tab: Option<u32>,
    // Set only by the sign-in prompt after the user approves it; agent input never carries it.
    #[serde(default)]
    confirmed: bool,
}

#[cfg(not(windows))]
const UNAVAILABLE: &str = "The built-in browser is available on Windows only.";

#[tauri::command]
pub async fn browser_status(
    window: WebviewWindow,
    research: Option<bool>,
    agent: Option<bool>,
) -> Result<BrowserState, String> {
    #[cfg(windows)]
    return windows::on_main(window, move |_| {
        Ok(windows::status(View::of(research, agent)))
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
    new_tab: Option<bool>,
    agent: Option<bool>,
) -> Result<String, String> {
    #[cfg(windows)]
    {
        // Only the isolated research browser is limited to public sites.
        let any_address = !research.unwrap_or_default();
        let target = destination(&input, search.unwrap_or_default(), any_address)?;
        let proxy = if research.unwrap_or_default() {
            if target.scheme() != "https" || target.port_or_known_default() != Some(443) {
                return Err("Rendered research requires an HTTPS address on port 443.".into());
            }
            Some(research_proxy::port().await?)
        } else {
            None
        };
        return windows::on_main(window, move |window| {
            windows::navigate(
                window,
                &target,
                proxy,
                new_tab.unwrap_or_default(),
                agent.unwrap_or_default(),
            )?;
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
pub async fn browser_emulate(
    window: WebviewWindow,
    tab_id: u32,
    viewport: Option<EmulatedViewport>,
    user_agent: Option<String>,
) -> Result<(), String> {
    #[cfg(windows)]
    return windows::emulation::apply(
        window,
        windows::emulation::Target::User(tab_id),
        viewport,
        user_agent,
    )
    .await;
    #[cfg(not(windows))]
    Err(UNAVAILABLE.into())
}

#[tauri::command]
pub async fn browser_emulate_agent(
    window: WebviewWindow,
    tab_id: u32,
    url: String,
    navigation_id: u64,
    viewport: Option<EmulatedViewport>,
    user_agent: Option<String>,
) -> Result<(), String> {
    #[cfg(windows)]
    return windows::emulation::apply(
        window,
        windows::emulation::Target::Agent {
            tab_id,
            url,
            navigation_id,
        },
        viewport,
        user_agent,
    )
    .await;
    #[cfg(not(windows))]
    Err(UNAVAILABLE.into())
}

#[tauri::command]
pub async fn browser_devtools(window: WebviewWindow) -> Result<(), String> {
    #[cfg(windows)]
    return windows::on_main(window, |_| windows::devtools::open()).await;
    #[cfg(not(windows))]
    Err(UNAVAILABLE.into())
}

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum DiagnosticsKind {
    Console,
    Network,
    Memory,
    Sources,
    Performance,
}

#[tauri::command]
pub async fn browser_diagnostics(
    window: WebviewWindow,
    url: String,
    navigation_id: u64,
    kind: DiagnosticsKind,
) -> Result<String, String> {
    #[cfg(windows)]
    return windows::devtools::read(window, url, navigation_id, kind).await;
    #[cfg(not(windows))]
    Err(UNAVAILABLE.into())
}

#[tauri::command]
pub async fn browser_page(
    window: WebviewWindow,
    navigation_id: Option<u64>,
    research: Option<bool>,
    agent: Option<bool>,
) -> Result<Page, String> {
    #[cfg(windows)]
    return windows::page(window, navigation_id, View::of(research, agent)).await;
    #[cfg(not(windows))]
    Err(UNAVAILABLE.into())
}

#[tauri::command]
pub async fn browser_capture(
    window: WebviewWindow,
    research: bool,
    agent: Option<bool>,
) -> Result<BrowserCapture, String> {
    #[cfg(windows)]
    return windows::annotate::capture(window, View::of(Some(research), agent)).await;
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
    return windows::annotate::inspect(window, View::of(Some(research), None), boxes).await;
    #[cfg(not(windows))]
    Err(UNAVAILABLE.into())
}

/// Selects the project whose browser profile, sign-ins and open page the Browser tab uses.
#[tauri::command]
pub async fn browser_profile(window: WebviewWindow, key: String) -> Result<(), String> {
    if key.len() > 4096 || key.chars().any(char::is_control) {
        return Err("The browser profile name is invalid.".into());
    }
    #[cfg(windows)]
    return windows::on_main(window, move |window| {
        windows::tabs::select_profile(window, key)
    })
    .await;
    #[cfg(not(windows))]
    Err(UNAVAILABLE.into())
}

/// Lists the user's Browser tabs for the current project.
#[tauri::command]
pub async fn browser_tabs(
    window: WebviewWindow,
) -> Result<Vec<TabInfo>, String> {
    #[cfg(windows)]
    return windows::on_main(window, move |_| Ok(windows::tabs::list())).await;
    #[cfg(not(windows))]
    Err(UNAVAILABLE.into())
}

/// Opens a blank tab, or switches or closes a tab by number; returns the tabs afterwards.
/// The agent switches only the tab it works in, not the one the user sees.
#[tauri::command]
pub async fn browser_tab(
    window: WebviewWindow,
    action: TabAction,
    id: Option<u32>,
    agent: Option<bool>,
) -> Result<Vec<TabInfo>, String> {
    #[cfg(windows)]
    return windows::on_main(window, move |window| {
        let id = || id.ok_or_else(|| "Name the tab by its number.".to_string());
        let agent = agent.unwrap_or_default();
        match action {
            TabAction::New => windows::tabs::open(window, None, true).map(drop),
            TabAction::Switch => windows::tabs::switch(window, id()?, agent),
            TabAction::Close => windows::tabs::close(window, id()?, agent),
        }?;
        Ok(windows::tabs::list())
    })
    .await;
    #[cfg(not(windows))]
    Err(UNAVAILABLE.into())
}

/// Manages native user input on a dedicated agent tab.
#[tauri::command]
pub async fn browser_tab_lock(
    window: WebviewWindow,
    action: TabLockAction,
    owner: Option<String>,
) -> Result<(), String> {
    #[cfg(windows)]
    return windows::on_main(window, move |window| {
        windows::tabs::set_lock(window, action, owner)
    })
    .await;
    #[cfg(not(windows))]
    Err(UNAVAILABLE.into())
}

/// Numbers the interactive elements in view so the agent can name them by index.
#[tauri::command]
pub async fn browser_elements(window: WebviewWindow) -> Result<String, String> {
    #[cfg(windows)]
    return windows::interact::elements(window).await;
    #[cfg(not(windows))]
    Err(UNAVAILABLE.into())
}

#[tauri::command]
pub async fn browser_interact(
    window: WebviewWindow,
    interaction: Interaction,
) -> Result<String, String> {
    #[cfg(windows)]
    return windows::interact::run(window, interaction).await;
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
fn destination(input: &str, search: bool, any_address: bool) -> Result<Url, String> {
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
            .filter(|url| public_url(url) || (any_address && web_url(url)))
            .ok_or_else(|| address_error(any_address).into());
    }
    if any_address
        && !input.chars().any(char::is_whitespace)
        // aislop-ignore-next-line ai-slop/hardcoded-url -- HTTP is the default scheme for scheme-less local addresses, not a deployment URL.
        && let Ok(url) = Url::parse(&format!("http://{input}"))
        && (local_url(&url) || url.port().is_some())
    {
        return Ok(url);
    }
    let host = input.split(['/', '?', '#', ':']).next().unwrap_or_default();
    if !input.chars().any(char::is_whitespace)
        && (host.contains('.') || host.eq_ignore_ascii_case("localhost"))
    {
        return destination(&format!("https://{input}"), false, any_address);
    }
    if !host.is_empty()
        && input[host.len()..].starts_with(':')
        && host
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '+' | '-' | '.'))
    {
        return Err(address_error(any_address).into());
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
fn web_host(url: &Url) -> Option<&str> {
    if matches!(url.scheme(), "http" | "https")
        && url.username().is_empty()
        && url.password().is_none()
    {
        url.host_str()
    } else {
        None
    }
}

#[cfg(any(windows, test))]
fn address_error(any_address: bool) -> &'static str {
    if any_address {
        "Enter an HTTP or HTTPS address."
    } else {
        "Only public HTTP and HTTPS addresses can be opened."
    }
}

#[cfg(any(windows, test))]
fn web_url(url: &Url) -> bool {
    matches!(url.scheme(), "http" | "https")
}

/// A non-public address typed without a scheme, which opens over HTTP: localhost, an IP or a
/// dotted internal name. A single word stays a search.
#[cfg(any(windows, test))]
fn local_url(url: &Url) -> bool {
    let Some(host) = web_host(url) else {
        return false;
    };
    let host = host.trim_end_matches('.');
    !public_url(url) && (host == "localhost" || host.contains(['.', ':']))
}

#[cfg(any(windows, test))]
fn public_url(url: &Url) -> bool {
    let Some(host) = web_host(url) else {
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
    use super::{destination, local_url};

    #[test]
    fn browser_tabs_open_local_addresses_that_research_refuses() {
        for input in [
            "localhost:3000",
            "192.168.178.1",
            "127.0.0.1:8080",
            "[::1]:8000",
            "169.254.169.254",
            "devbox:8080",
        ] {
            let url = destination(input, false, true).unwrap();
            assert_eq!(url.scheme(), "http", "{input}");
            assert!(destination(url.as_str(), false, false).is_err(), "{input}");
        }
        for input in ["http://ipc.localhost", "http://user@localhost"] {
            assert!(destination(input, false, true).is_ok(), "{input}");
        }
        assert!(local_url(&destination("router.lan", false, true).unwrap()));
        assert_eq!(
            destination("devbox", false, true).unwrap().host_str(),
            Some("duckduckgo.com")
        );
    }

    #[test]
    fn address_bar_searches_and_opens_public_addresses_without_leaking_invalid_urls() {
        let search = destination("Rust & Markdown", false, false).unwrap();
        assert_eq!(search.host_str(), Some("duckduckgo.com"));
        assert_eq!(search.query_pairs().next().unwrap().1, "Rust & Markdown");
        assert_eq!(
            destination("example.com/docs", false, false)
                .unwrap()
                .as_str(),
            "https://example.com/docs"
        );
        let forced = destination("example.com", true, false).unwrap();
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
            assert!(destination(input, false, false).is_err(), "{input}");
        }
    }
}
