use serde::{Deserialize, Serialize};
#[cfg(any(windows, test))]
use tauri::Url;
use tauri::WebviewWindow;

#[cfg(windows)]
mod windows;
#[cfg(windows)]
pub(crate) use windows::cleanup::{remove_session, retry_pending};

#[cfg(not(windows))]
pub(crate) fn remove_session(
    _: &tauri::AppHandle,
    _: &std::path::Path,
    _: &std::path::Path,
    _: &str,
) {
}

#[derive(Clone, Serialize)]
#[cfg_attr(not(windows), allow(dead_code))]
pub struct TabInfo {
    id: u32,
    title: String,
    url: String,
    loading: bool,
    active: bool,
    agent: bool,
    /// The agent opened this tab, so it may lock it.
    own: bool,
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
    target: String,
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
}

#[cfg(not(windows))]
const UNAVAILABLE: &str = "The built-in browser is available on Windows only.";

#[tauri::command]
pub async fn browser_status(
    window: WebviewWindow,
    research: Option<bool>,
    agent: Option<bool>,
    profile: Option<String>,
) -> Result<BrowserState, String> {
    #[cfg(windows)]
    return windows::Request::new(window, profile)?
        .on_main(move |_, project| Ok(windows::status(project, View::of(research, agent))))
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
    profile: Option<String>,
) -> Result<String, String> {
    #[cfg(windows)]
    {
        let target = destination(&input, search.unwrap_or_default())?;
        return windows::Request::new(window, profile)?
            .on_main(move |window, project| {
                windows::navigate(
                    window,
                    project,
                    &target,
                    research.unwrap_or_default(),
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
        windows::Request::new(window, None)?,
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
    profile: Option<String>,
) -> Result<(), String> {
    #[cfg(windows)]
    return windows::emulation::apply(
        windows::Request::new(window, profile)?,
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
    profile: Option<String>,
) -> Result<String, String> {
    #[cfg(windows)]
    return windows::devtools::read(
        windows::Request::new(window, profile)?,
        url,
        navigation_id,
        kind,
    )
    .await;
    #[cfg(not(windows))]
    Err(UNAVAILABLE.into())
}

#[tauri::command]
pub async fn browser_page(
    window: WebviewWindow,
    navigation_id: Option<u64>,
    research: Option<bool>,
    agent: Option<bool>,
    profile: Option<String>,
) -> Result<Page, String> {
    #[cfg(windows)]
    return windows::page(
        windows::Request::new(window, profile)?,
        navigation_id,
        View::of(research, agent),
    )
    .await;
    #[cfg(not(windows))]
    Err(UNAVAILABLE.into())
}

#[tauri::command]
pub async fn browser_capture(
    window: WebviewWindow,
    research: bool,
    agent: Option<bool>,
    profile: Option<String>,
) -> Result<BrowserCapture, String> {
    #[cfg(windows)]
    return windows::annotate::capture(
        windows::Request::new(window, profile)?,
        View::of(Some(research), agent),
    )
    .await;
    #[cfg(not(windows))]
    Err(UNAVAILABLE.into())
}

#[tauri::command]
pub async fn browser_inspect(
    window: WebviewWindow,
    research: bool,
    boxes: Vec<InspectBox>,
    target: String,
) -> Result<Vec<Option<InspectedElement>>, String> {
    #[cfg(windows)]
    return windows::annotate::inspect(
        windows::Request::new(window, None)?,
        View::of(Some(research), None),
        boxes,
        target,
    )
    .await;
    #[cfg(not(windows))]
    Err(UNAVAILABLE.into())
}

fn validate_profile(key: &str) -> Result<(), String> {
    if key.len() > 4096 || key.chars().any(char::is_control) {
        return Err("The browser profile name is invalid.".into());
    }
    Ok(())
}

/// Selects the project whose browser profile, sign-ins and open page the Browser tab uses.
#[tauri::command]
pub async fn browser_profile(
    window: WebviewWindow,
    key: String,
    running_profiles: Option<Vec<String>>,
) -> Result<(), String> {
    validate_profile(&key)?;
    if let Some(running) = &running_profiles {
        for profile in running {
            validate_profile(profile)?;
        }
    }
    #[cfg(windows)]
    return windows::on_main(window, move |window| {
        windows::tabs::select_profile(window, key, running_profiles)
    })
    .await;
    #[cfg(not(windows))]
    Err(UNAVAILABLE.into())
}

/// Loads the saved user tab session once for the current workspace.
#[tauri::command]
pub async fn browser_restore(
    window: WebviewWindow,
    key: String,
    fallback: String,
) -> Result<(), String> {
    #[cfg(windows)]
    return windows::on_main(window, move |window| {
        windows::tabs::current().restore_session(window, &key, &fallback)
    })
    .await;
    #[cfg(not(windows))]
    Err(UNAVAILABLE.into())
}

/// Reopens the most recently closed user tab in this workspace.
#[tauri::command]
pub async fn browser_reopen(window: WebviewWindow) -> Result<bool, String> {
    #[cfg(windows)]
    return windows::on_main(window, |window| windows::tabs::current().reopen(window)).await;
    #[cfg(not(windows))]
    Err(UNAVAILABLE.into())
}

/// Highlights matching text in the selected tab without giving the page access to the query.
#[tauri::command]
pub async fn browser_find(
    window: WebviewWindow,
    tab_id: u32,
    action: String,
    query: Option<String>,
) -> Result<Option<i32>, String> {
    #[cfg(windows)]
    return windows::find::run(window, tab_id, action, query).await;
    #[cfg(not(windows))]
    Err(UNAVAILABLE.into())
}

/// Opens an HTTP(S) page through the OS association, without going through a command shell.
#[tauri::command]
pub fn browser_open_external(url: String) -> Result<(), String> {
    #[cfg(windows)]
    {
        use windows_sys::Win32::UI::Shell::ShellExecuteW;
        let address = Url::parse(&url)
            .ok()
            .filter(|url| {
                web_url(url)
                    && url.host_str().is_some()
                    && url.username().is_empty()
                    && url.password().is_none()
            })
            .ok_or("Only HTTP and HTTPS addresses without credentials can be opened.")?;
        let verb: Vec<u16> = "open".encode_utf16().chain([0]).collect();
        let target: Vec<u16> = address.as_str().encode_utf16().chain([0]).collect();
        // Both strings are null-terminated and the parsed URL cannot contain a literal null.
        let result = unsafe {
            ShellExecuteW(
                std::ptr::null_mut(),
                verb.as_ptr(),
                target.as_ptr(),
                std::ptr::null(),
                std::ptr::null(),
                1,
            )
        };
        if result as isize > 32 {
            return Ok(());
        }
        Err("Could not open the page in the system browser.".into())
    }
    #[cfg(not(windows))]
    Err(UNAVAILABLE.into())
}

/// Lists the user's Browser tabs for the current project.
#[tauri::command]
pub async fn browser_tabs(
    window: WebviewWindow,
    profile: Option<String>,
) -> Result<Vec<TabInfo>, String> {
    #[cfg(windows)]
    return windows::Request::new(window, profile)?
        .on_main(|_, project| Ok(project.list()))
        .await;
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
    profile: Option<String>,
) -> Result<Vec<TabInfo>, String> {
    #[cfg(windows)]
    return windows::Request::new(window, profile)?
        .on_main(move |window, project| {
            let id = || id.ok_or_else(|| "Name the tab by its number.".to_string());
            let agent = agent.unwrap_or_default();
            match action {
                TabAction::New if agent => project.agent_open(window, None, true).map(drop),
                TabAction::New => project.open(window, None, true).map(drop),
                TabAction::Switch => project.switch(window, id()?, agent),
                TabAction::Close => project.close(window, id()?, agent),
            }?;
            Ok(project.list())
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
    profile: Option<String>,
) -> Result<(), String> {
    #[cfg(windows)]
    {
        let scoped = profile.is_some();
        return windows::Request::new(window, profile)?
            .on_main(move |window, project| project.set_lock(window, action, owner, scoped))
            .await;
    }
    #[cfg(not(windows))]
    Err(UNAVAILABLE.into())
}

/// Numbers the interactive elements in view so the agent can name them by index.
#[tauri::command]
pub async fn browser_elements(
    window: WebviewWindow,
    profile: Option<String>,
) -> Result<String, String> {
    #[cfg(windows)]
    return windows::interact::elements(&windows::Request::new(window, profile)?).await;
    #[cfg(not(windows))]
    Err(UNAVAILABLE.into())
}

#[tauri::command]
pub async fn browser_interact(
    window: WebviewWindow,
    interaction: Interaction,
    profile: Option<String>,
) -> Result<String, String> {
    #[cfg(windows)]
    return windows::interact::run(windows::Request::new(window, profile)?, interaction).await;
    #[cfg(not(windows))]
    Err(UNAVAILABLE.into())
}

#[tauri::command]
pub async fn browser_search_results(
    window: WebviewWindow,
    navigation_id: u64,
    profile: Option<String>,
) -> Result<Vec<SearchResult>, String> {
    #[cfg(windows)]
    return windows::search_results(windows::Request::new(window, profile)?, navigation_id).await;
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
            .filter(web_url)
            .ok_or_else(|| ADDRESS_ERROR.into());
    }
    if !input.chars().any(char::is_whitespace)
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
        return destination(&format!("https://{input}"), false);
    }
    if !host.is_empty()
        && input[host.len()..].starts_with(':')
        && host
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '+' | '-' | '.'))
    {
        return Err(ADDRESS_ERROR.into());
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
const ADDRESS_ERROR: &str = "Enter an HTTP or HTTPS address.";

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
    fn local_addresses_open_over_http() {
        for input in [
            "localhost:3000",
            "192.168.178.1",
            "127.0.0.1:8080",
            "[::1]:8000",
            "169.254.169.254",
            "devbox:8080",
        ] {
            let url = destination(input, false).unwrap();
            assert_eq!(url.scheme(), "http", "{input}");
        }
        for input in [
            "http://ipc.localhost",
            "http://user@localhost",
            "https://agent.dev.local.",
        ] {
            assert!(destination(input, false).is_ok(), "{input}");
        }
        assert!(local_url(&destination("router.lan", false).unwrap()));
        assert_eq!(
            destination("devbox", false).unwrap().host_str(),
            Some("duckduckgo.com")
        );
    }

    #[test]
    fn address_bar_searches_and_rejects_non_web_schemes() {
        let search = destination("Rust & Markdown", false).unwrap();
        assert_eq!(search.host_str(), Some("duckduckgo.com"));
        assert_eq!(search.query_pairs().next().unwrap().1, "Rust & Markdown");
        assert_eq!(
            destination("example.com/docs", false).unwrap().as_str(),
            "https://example.com/docs"
        );
        let forced = destination("example.com", true).unwrap();
        assert_eq!(forced.host_str(), Some("duckduckgo.com"));
        for input in ["file:///C:/", "javascript:alert(1)", "data:text/html,x"] {
            assert!(destination(input, false).is_err(), "{input}");
        }
    }
}
