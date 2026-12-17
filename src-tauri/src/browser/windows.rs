pub(super) mod annotate;
pub(crate) mod cleanup;
pub(super) mod devtools;
mod downloads;
pub(super) mod emulation;
pub(super) mod find;
pub(super) mod interact;
mod render;
mod tab_session;
pub(super) mod tabs;

use super::{Bounds, BrowserState, EmulatedViewport, History, Page, SearchResult, View, web_url};
use serde::Deserialize;
use std::{
    cell::{Cell, RefCell},
    rc::{Rc, Weak},
    sync::{
        Arc,
        atomic::{AtomicU64, Ordering},
    },
    time::Duration,
};
use tauri::{Emitter, Manager, Url, WebviewWindow};
use tokio::sync::oneshot;
use webview2_com::{
    DocumentTitleChangedEventHandler, HistoryChangedEventHandler,
    LaunchingExternalUriSchemeEventHandler,
    Microsoft::Web::WebView2::Win32::{
        ICoreWebView2, ICoreWebView2_18, ICoreWebView2_25, ICoreWebView2Controller4,
        ICoreWebView2NavigationCompletedEventArgs2, ICoreWebView2Settings4,
    },
    NavigationCompletedEventHandler, NavigationStartingEventHandler,
    NewWindowRequestedEventHandler, SaveAsUIShowingEventHandler, SourceChangedEventHandler,
    take_pwstr,
};
use windows_core::{HSTRING, Interface, PWSTR};
use wry::{
    Rect, WebView, WebViewBuilder, WebViewBuilderExtWindows, WebViewExtWindows,
    dpi::{LogicalPosition, LogicalSize},
};

thread_local! {
    static RESEARCH: RefCell<Option<Browser>> = const { RefCell::new(None) };
}

const DEFAULT_SIZE: (f64, f64) = (1280.0, 800.0);

#[derive(Clone, Copy, PartialEq)]
struct Placement {
    rendering: bool,
    position: Option<(f64, f64)>,
    size: (f64, f64),
}

struct Browser {
    view: WebView,
    placement: Cell<Option<Placement>>,
    render_users: Cell<u32>,
    research_owner: RefCell<Option<String>>,
    session: Rc<Session>,
}

struct Session {
    app: tauri::AppHandle,
    project: Weak<tabs::Project>,
    // The user's tab number; 0 for the research browser.
    id: u32,
    state: RefCell<BrowserState>,
    revision: Arc<AtomicU64>,
    diagnostics: RefCell<devtools::Diagnostics>,
    user_agent: RefCell<Option<String>>,
    viewport: Cell<Option<EmulatedViewport>>,
    research: bool,
    dedicated: bool,
    lock_owner: RefCell<Option<String>>,
}

impl Session {
    fn viewable(&self, url: &Url) -> bool {
        downloads::viewable(url, self.research)
    }

    fn require_user_input(&self) -> Result<(), String> {
        if self.lock_owner.borrow().is_some() {
            return Err("The agent is using this tab. Choose Take control to use it.".into());
        }
        Ok(())
    }

    fn update(&self, update: impl FnOnce(&mut BrowserState)) {
        let snapshot = {
            let mut state = self.state.borrow_mut();
            update(&mut state);
            state.clone()
        };
        if self.research {
            let _ = self.app.emit_to("main", "research-browser-state", snapshot);
            return;
        }
        if let Some(project) = self.project.upgrade() {
            project.publish_state(self, snapshot);
        }
    }
}

fn profile_path(webview: &std::path::Path, profile: &str) -> std::path::PathBuf {
    webview.join("browser-profiles").join(profile)
}

fn browser_error(error: impl std::fmt::Display) -> String {
    format!("Browser could not complete the request: {error}")
}

fn schedule(
    window: WebviewWindow,
    job: impl FnOnce(&WebviewWindow) + Send + 'static,
) -> Result<(), String> {
    if window.label() != "main" {
        return Err("Browser is only available in the main ARMETIQ window.".into());
    }
    let handle = window.clone();
    window
        .run_on_main_thread(move || job(&handle))
        .map_err(browser_error)
}

pub async fn on_main<T: Send + 'static>(
    window: WebviewWindow,
    job: impl FnOnce(&WebviewWindow) -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    let (tx, rx) = oneshot::channel();
    schedule(window, move |window| {
        let _ = tx.send(job(window));
    })?;
    rx.await.map_err(browser_error)?
}

/// The project key travels with every main-thread step, not with the visible browser.
pub(super) struct Request {
    window: WebviewWindow,
    profile: Option<String>,
}

impl Request {
    pub(super) fn new(window: WebviewWindow, profile: Option<String>) -> Result<Self, String> {
        if let Some(profile) = &profile {
            super::validate_profile(profile)?;
        }
        Ok(Self { window, profile })
    }

    pub(super) async fn on_main<T: Send + 'static>(
        &self,
        job: impl FnOnce(&WebviewWindow, &Rc<tabs::Project>) -> Result<T, String> + Send + 'static,
    ) -> Result<T, String> {
        let profile = self.profile.clone();
        on_main(self.window.clone(), move |window| {
            job(window, &tabs::project(profile.as_deref()))
        })
        .await
    }
}

pub fn status(project: &tabs::Project, view: View) -> BrowserState {
    if view != View::Research {
        return project.status(view == View::Agent);
    }
    RESEARCH.with_borrow(|browser| {
        browser
            .as_ref()
            .map_or_else(BrowserState::default, |browser| {
                browser.session.state.borrow().clone()
            })
    })
}

fn with_view<T>(
    project: &tabs::Project,
    view: View,
    job: impl FnOnce(&WebView, &Session) -> Result<T, String>,
) -> Result<T, String> {
    with_browser(project, view, |tab| job(&tab.view, &tab.session))
}

fn with_browser<T>(
    project: &tabs::Project,
    view: View,
    job: impl FnOnce(&Browser) -> Result<T, String>,
) -> Result<T, String> {
    if view != View::Research {
        return project.with_tab(view == View::Agent, job);
    }
    RESEARCH.with_borrow(|browser| {
        let browser = browser
            .as_ref()
            .ok_or("Open a page in the browser first.")?;
        job(browser)
    })
}

pub fn layout(bounds: Option<Bounds>, research: bool) -> Result<(), String> {
    if let Some(bounds) = &bounds
        && (![bounds.x, bounds.y, bounds.width, bounds.height]
            .into_iter()
            .all(|value| (0.0..=32768.0).contains(&value))
            || bounds.width == 0.0
            || bounds.height == 0.0)
    {
        return Err("The browser pane size is invalid.".into());
    }
    let research_bounds = if research {
        // The research view covers the pane, so no user tab may show over it.
        tabs::current().set_bounds(None)?;
        bounds
    } else {
        tabs::current().set_bounds(
            bounds
                .as_ref()
                .map(|bounds| (bounds.x, bounds.y, bounds.width, bounds.height)),
        )?;
        None
    };
    RESEARCH.with_borrow(|slot| {
        let Some(browser) = slot else {
            return Ok(());
        };
        match research_bounds {
            Some(bounds) => {
                browser.place(Some((bounds.x, bounds.y)), (bounds.width, bounds.height))
            }
            None => {
                let size = browser.placement.get().map_or(DEFAULT_SIZE, |p| p.size);
                browser.place(None, size)
            }
        }
    })
}

pub fn navigate(
    window: &WebviewWindow,
    project: &Rc<tabs::Project>,
    url: &Url,
    research: bool,
    new_tab: bool,
    agent: bool,
) -> Result<(), String> {
    if !research && agent {
        return project.agent_open(window, Some(url), new_tab).map(drop);
    }
    if !research {
        return project.open(window, Some(url), new_tab).map(drop);
    }
    if RESEARCH.with_borrow(Option::is_none) {
        let browser = Browser::new(window, 0, false, None)?;
        browser.place(None, DEFAULT_SIZE)?;
        RESEARCH.with_borrow_mut(|slot| *slot = Some(browser));
    }
    with_browser(project, View::Research, |browser| {
        browser.research_owner.replace(Some(project.key.clone()));
        browser.refresh_placement()?;
        browser.view.load_url(url.as_str()).map_err(browser_error)
    })
}

pub fn history(action: History) -> Result<(), String> {
    with_view(&tabs::current(), View::User, |view, session| {
        session.require_user_input()?;
        let core = view.webview();
        // WebView2 is only accessed on the owning UI thread.
        unsafe {
            match action {
                History::Back => core.GoBack(),
                History::Forward => core.GoForward(),
                History::Reload => core.Reload(),
            }
        }
        .map_err(browser_error)
    })
}

#[derive(Deserialize)]
struct Extracted {
    html: String,
    truncated: bool,
}

pub async fn page(
    request: Request,
    navigation_id: Option<u64>,
    view: View,
) -> Result<Page, String> {
    let _render = request.render(view).await?;
    extract(
        &request,
        view,
        navigation_id,
        include_str!("../browser_page.js").into(),
        |state, raw| {
            serde_json::from_str::<Extracted>(raw)
                .map(|body| Page {
                    url: state.url.clone(),
                    title: state.title.clone(),
                    html: body.html,
                    truncated: body.truncated,
                })
                .map_err(|_| "Could not read HTML from the current page.".into())
        },
    )
    .await
}

pub async fn search_results(
    request: Request,
    navigation_id: u64,
) -> Result<Vec<SearchResult>, String> {
    let _render = request.render(View::Research).await?;
    extract(
        &request,
        View::Research,
        Some(navigation_id),
        include_str!("../browser_search_results.js").into(),
        |state, raw| {
            if !Url::parse(&state.url).is_ok_and(|url| {
                url.scheme() == "https"
                    && matches!(
                        url.host_str(),
                        Some("duckduckgo.com" | "www.duckduckgo.com")
                    )
                    && url.query_pairs().any(|(key, _)| key == "q")
            }) {
                return Err("The browser left the DuckDuckGo results page.".into());
            }
            #[derive(Deserialize)]
            struct Results {
                results: Vec<SearchResult>,
            }
            let result: Results =
                serde_json::from_str(raw).map_err(|_| "Could not read the search results.")?;
            Ok(result
                .results
                .into_iter()
                .take(10)
                .filter(|item| {
                    !item.title_html.is_empty()
                        && item.title_html.len() <= 4096
                        && item.snippet_html.len() <= 16384
                        && item.url.len() <= 2048
                        && Url::parse(&item.url).is_ok_and(|url| web_url(&url))
                })
                .collect())
        },
    )
    .await
}

async fn extract<T: Send + 'static>(
    request: &Request,
    view: View,
    navigation_id: Option<u64>,
    script: std::borrow::Cow<'static, str>,
    parse: impl Fn(&BrowserState, &str) -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    extract_guarded(request, view, navigation_id, None, script, parse).await
}

enum ExtractGuard {
    Screenshot(u64),
    Interaction(u64),
}

async fn extract_guarded<T: Send + 'static>(
    request: &Request,
    view: View,
    navigation_id: Option<u64>,
    guard: Option<ExtractGuard>,
    script: std::borrow::Cow<'static, str>,
    parse: impl Fn(&BrowserState, &str) -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    let (tx, rx) = oneshot::channel();
    request
        .on_main(move |_, project| {
            with_view(project, view, |view, session| {
                let expected = session.revision.load(Ordering::Relaxed);
                match guard {
                    Some(ExtractGuard::Screenshot(target)) => {
                        session.require_user_input()?;
                        if expected != target {
                            return Err("The annotated screenshot is from a different page.".into());
                        }
                    }
                    Some(ExtractGuard::Interaction(target)) if expected != target => {
                        return Err(
                            "The page changed while performing the action. Try again.".into()
                        );
                    }
                    _ => {}
                }
                let state = session.state.borrow().clone();
                if state.loading {
                    return Err("Wait for a page to finish loading before reading it.".into());
                }
                if let Some(error) = state.error {
                    return Err(error);
                }
                if state.url.is_empty() {
                    return Err("Open a page in the browser before reading it.".into());
                }
                if navigation_id.is_some() && navigation_id != state.navigation_id {
                    return Err("The browser moved to a different page.".into());
                }
                let revision = session.revision.clone();
                let tx = Cell::new(Some(tx));
                view.evaluate_script_with_callback(&script, move |raw| {
                    let result = if revision.load(Ordering::Relaxed) != expected {
                        Err("The page changed while it was being read. Try again.".into())
                    } else if raw.len() > 2_000_000 {
                        Err("The page returned too much content.".into())
                    } else {
                        parse(&state, &raw)
                    };
                    if let Some(tx) = tx.take() {
                        let _ = tx.send(result);
                    }
                })
                .map_err(browser_error)
            })
        })
        .await?;
    tokio::time::timeout(Duration::from_secs(10), rx)
        .await
        .map_err(|_| "Reading the page timed out.".to_string())?
        .map_err(browser_error)?
}

fn set_input_enabled(view: &WebView, enabled: bool) -> Result<(), String> {
    use windows_sys::Win32::UI::{
        Input::KeyboardAndMouse::{EnableWindow, IsWindowEnabled},
        WindowsAndMessaging::IsWindow,
    };
    let hwnd = view.hwnd().0;
    // The Wry child host and its descendants stop receiving user input. CDP uses the controller.
    unsafe {
        if IsWindow(hwnd) != 0 {
            EnableWindow(hwnd, i32::from(enabled));
            if (IsWindowEnabled(hwnd) != 0) == enabled {
                return Ok(());
            }
        }
    }
    Err("Could not change user input for the browser tab.".into())
}

impl Browser {
    fn shown(&self) -> bool {
        self.placement.get().is_some_and(|p| p.position.is_some())
    }

    fn refresh_placement(&self) -> Result<(), String> {
        if let Some(placement) = self.placement.get() {
            self.place(placement.position, placement.size)?;
        }
        Ok(())
    }

    fn rendering(&self) -> bool {
        self.placement.get().is_some_and(|p| p.rendering)
    }

    fn place(&self, position: Option<(f64, f64)>, size: (f64, f64)) -> Result<(), String> {
        let shown = position.is_some();
        let (width, height) = match (position, self.session.viewport.get()) {
            (None, Some(viewport)) => (f64::from(viewport.width), f64::from(viewport.height)),
            _ => size,
        };
        // Hiding WebView2 stops animation frames. Keep it painting left of the client area.
        let (x, y) = position.unwrap_or((-width - 1.0, 0.0));
        // Keep the agent's target live between actions, including while its project is parked.
        // Only on-screen tabs receive input; other idle tabs can still stop painting.
        let rendering = shown
            || self
                .research_owner
                .borrow()
                .as_deref()
                .is_some_and(tabs::running)
            || self
                .session
                .project
                .upgrade()
                .is_some_and(|project| project.renders_for_agent(self.session.id));
        let placement = Placement {
            rendering,
            position,
            size: (width, height),
        };
        if self.placement.get() == Some(placement) {
            return Ok(());
        }
        if !self.session.research {
            let enabled = shown && self.session.lock_owner.borrow().is_none();
            set_input_enabled(&self.view, enabled)?;
        }
        self.view
            .set_bounds(Rect {
                position: LogicalPosition::new(x, y).into(),
                size: LogicalSize::new(width, height).into(),
            })
            .map_err(browser_error)?;
        if self.rendering() != rendering && self.render_users.get() == 0 {
            self.view.set_visible(rendering).map_err(browser_error)?;
        }
        self.placement.set(Some(placement));
        Ok(())
    }

    fn new(
        window: &WebviewWindow,
        id: u32,
        dedicated: bool,
        project: Option<&Rc<tabs::Project>>,
    ) -> Result<Self, String> {
        let research = project.is_none();
        let data = crate::app_data(window.app_handle())?.join("webview");
        let data = match project {
            None => data.join("research-browser"),
            Some(project) => profile_path(&data, &tabs::profile_dir(&project.key)),
        };
        let mut context = wry::WebContext::new(Some(data));
        // A raw child has no Tauri IPC, command permissions, host objects or application storage.
        let view = WebViewBuilder::new_with_web_context(&mut context)
            .with_incognito(research)
            .with_visible(false)
            .with_devtools(!research)
            .with_default_context_menus(false)
            .with_browser_accelerator_keys(false)
            .with_general_autofill_enabled(false)
            .with_permission_handler(|_| wry::PermissionResponse::Deny)
            .build_as_child(window)
            .map_err(browser_error)?;
        if research {
            set_input_enabled(&view, false)
                .map_err(|_| "Could not make the research browser read-only.")?;
        }
        let session = Rc::new(Session {
            app: window.app_handle().clone(),
            project: project.map_or_else(Weak::new, Rc::downgrade),
            id,
            state: RefCell::new(BrowserState::default()),
            // Each tab counts from its own base, so a check never mistakes another tab for this one.
            revision: Arc::new(AtomicU64::new(u64::from(id) << 40)),
            diagnostics: RefCell::default(),
            user_agent: RefCell::default(),
            viewport: Cell::default(),
            research,
            dedicated,
            lock_owner: RefCell::default(),
        });
        // WebView2 interfaces below belong to the current UI thread and are not sent elsewhere.
        unsafe {
            let core = view.webview();
            let settings = core.Settings().map_err(browser_error)?;
            settings
                .SetIsWebMessageEnabled(false)
                .map_err(browser_error)?;
            settings
                .SetAreHostObjectsAllowed(false)
                .map_err(browser_error)?;
            settings
                .cast::<ICoreWebView2Settings4>()
                .and_then(|settings| settings.SetIsPasswordAutosaveEnabled(false))
                .map_err(browser_error)?;
            view.controller()
                .cast::<ICoreWebView2Controller4>()
                .and_then(|controller| controller.SetAllowExternalDrop(false))
                .map_err(browser_error)?;
            if research {
                settings
                    .SetAreDefaultScriptDialogsEnabled(false)
                    .map_err(browser_error)?;
                research_restrictions(&core).map_err(browser_error)?;
            }
            register_restrictions(
                &core,
                project.map(|project| project.key.clone()),
                id,
                window.app_handle(),
            )
            .map_err(browser_error)?;
            register_status_events(&core, &session).map_err(browser_error)?;
            downloads::register(&core, &session).map_err(browser_error)?;
            if !research {
                // Diagnostics are optional; a protocol registration failure cannot stop browsing.
                let _ = devtools::register(&core, &session);
                let _ = find::wire_shortcut(&view.controller(), &session);
            }
        }
        Ok(Self {
            view,
            session,
            placement: Cell::new(None),
            render_users: Cell::new(0),
            research_owner: RefCell::new(None),
        })
    }
}

unsafe fn register_restrictions(
    core: &ICoreWebView2,
    profile: Option<String>,
    opener: u32,
    app: &tauri::AppHandle,
) -> windows_core::Result<()> {
    let app = app.clone();
    let mut token = 0;
    unsafe {
        core.add_NewWindowRequested(
            &NewWindowRequestedEventHandler::create(Box::new(move |core, args| {
                if let (Some(core), Some(args)) = (core, args) {
                    args.SetHandled(true)?;
                    let (mut uri, mut user) = (PWSTR::null(), false.into());
                    args.Uri(&mut uri)?;
                    let uri = take_pwstr(uri);
                    args.IsUserInitiated(&mut user)?;
                    // Sites often open a fetched PDF as a blob after an await, which drops the user gesture.
                    let target = Url::parse(&uri).ok().filter(|url| {
                        profile.is_some()
                            && url.scheme() != "file"
                            && downloads::viewable(url, false)
                            && (user.as_bool() || url.scheme() == "blob")
                    });
                    // A blob belongs to its page, so it stays in this tab; other links open a new tab.
                    if let Some(url) = target.as_ref().filter(|url| url.scheme() == "blob") {
                        core.Navigate(&HSTRING::from(url.as_str()))?;
                    } else if let (Some(url), Some(profile)) = (target, profile.clone()) {
                        let app = app.clone();
                        // Building a WebView inside another's event handler would re-enter it,
                        // so the tab opens from a later main-thread task.
                        tauri::async_runtime::spawn(async move {
                            let main = app.clone();
                            let _ = main.run_on_main_thread(move || {
                                let Some(window) = app.get_webview_window("main") else {
                                    return;
                                };
                                let _ = tabs::popup(&window, &profile, opener, &url);
                            });
                        });
                    }
                }
                Ok(())
            })),
            &mut token,
        )?;
        core.cast::<ICoreWebView2_18>()?
            .add_LaunchingExternalUriScheme(
                &LaunchingExternalUriSchemeEventHandler::create(Box::new(|_, args| {
                    if let Some(args) = args {
                        args.SetCancel(true)?;
                    }
                    Ok(())
                })),
                &mut token,
            )?;
        core.cast::<ICoreWebView2_25>()?.add_SaveAsUIShowing(
            &SaveAsUIShowingEventHandler::create(Box::new(|_, args| {
                if let Some(args) = args {
                    args.SetCancel(true)?;
                }
                Ok(())
            })),
            &mut token,
        )?;
    }
    Ok(())
}

unsafe fn research_restrictions(core: &ICoreWebView2) -> windows_core::Result<()> {
    use webview2_com::{
        BasicAuthenticationRequestedEventHandler, ClientCertificateRequestedEventHandler,
        Microsoft::Web::WebView2::Win32::{ICoreWebView2_5, ICoreWebView2_10},
    };
    let mut token = 0;
    unsafe {
        core.cast::<ICoreWebView2_10>()?
            .add_BasicAuthenticationRequested(
                &BasicAuthenticationRequestedEventHandler::create(Box::new(|_, args| {
                    if let Some(args) = args {
                        args.SetCancel(true)?;
                    }
                    Ok(())
                })),
                &mut token,
            )?;
        core.cast::<ICoreWebView2_5>()?
            .add_ClientCertificateRequested(
                &ClientCertificateRequestedEventHandler::create(Box::new(|_, args| {
                    if let Some(args) = args {
                        args.SetCancel(true)?;
                    }
                    Ok(())
                })),
                &mut token,
            )?;
    }
    Ok(())
}

unsafe fn register_status_events(
    core: &ICoreWebView2,
    session: &Rc<Session>,
) -> windows_core::Result<()> {
    let mut token = 0;
    let (start, completed, source, history, title) = (
        session.clone(),
        session.clone(),
        session.clone(),
        session.clone(),
        session.clone(),
    );
    unsafe {
        core.add_NavigationStarting(
            &NavigationStartingEventHandler::create(Box::new(move |_, args| {
                let Some(args) = args else {
                    return Ok(());
                };
                let (mut uri, mut id) = (PWSTR::null(), 0);
                args.Uri(&mut uri)?;
                let uri = take_pwstr(uri);
                args.NavigationId(&mut id)?;
                if uri == "about:blank" && start.state.borrow().url.is_empty() {
                    return Ok(());
                }
                start.revision.fetch_add(1, Ordering::Relaxed);
                start.diagnostics.take();
                let target = Url::parse(&uri).ok();
                let allowed = target.as_ref().is_some_and(|url| start.viewable(url));
                if !allowed {
                    args.SetCancel(true)?;
                }
                start.update(|state| {
                    if state.navigation_id != Some(id) {
                        state.navigation_id = Some(id);
                        state.requested_url = target.map_or_else(|| uri.clone(), Into::into);
                    }
                    state.loading = allowed;
                    if allowed {
                        state.url = uri;
                        state.title.clear();
                        state.error = None;
                    } else {
                        state.error =
                            Some("This page tried to open an unsupported address.".into());
                    }
                });
                Ok(())
            })),
            &mut token,
        )?;
        core.add_NavigationCompleted(
            &NavigationCompletedEventHandler::create(Box::new(move |core, args| {
                let (Some(core), Some(args)) = (core, args) else {
                    return Ok(());
                };
                let (mut id, mut success) = (0, false.into());
                args.NavigationId(&mut id)?;
                {
                    let state = completed.state.borrow();
                    if state.navigation_id != Some(id) || !state.loading {
                        return Ok(());
                    }
                }
                args.IsSuccess(&mut success)?;
                let mut status = 0;
                if !success.as_bool()
                    && let Ok(response) = args.cast::<ICoreWebView2NavigationCompletedEventArgs2>()
                {
                    let _ = response.HttpStatusCode(&mut status);
                }
                // An HTTP error can still have a page, such as a site's custom 404.
                let http_error = (400..600).contains(&status);
                let (mut url, mut title) = (PWSTR::null(), PWSTR::null());
                let has_source = core.Source(&mut url).is_ok();
                let url = take_pwstr(url);
                let _ = core.DocumentTitle(&mut title);
                let title = take_pwstr(title);
                completed.update(|state| {
                    state.loading = false;
                    if (success.as_bool() || (http_error && !completed.research))
                        && has_source
                        && Url::parse(&url).is_ok_and(|url| completed.viewable(&url))
                    {
                        state.url = url;
                        state.title = title.chars().take(256).collect();
                    } else if http_error {
                        state.error =
                            Some(format!("This page could not be loaded (HTTP {status})."));
                    } else {
                        state.error = Some("This page could not be loaded.".into());
                    }
                });
                Ok(())
            })),
            &mut token,
        )?;
        core.add_SourceChanged(
            &SourceChangedEventHandler::create(Box::new(move |core, _| {
                let Some(core) = core else {
                    return Ok(());
                };
                let mut url = PWSTR::null();
                core.Source(&mut url)?;
                let url = take_pwstr(url);
                if Url::parse(&url).is_ok_and(|url| source.viewable(&url)) {
                    source.revision.fetch_add(1, Ordering::Relaxed);
                    source.update(|state| state.url = url);
                }
                Ok(())
            })),
            &mut token,
        )?;
        core.add_HistoryChanged(
            &HistoryChangedEventHandler::create(Box::new(move |core, _| {
                let Some(core) = core else {
                    return Ok(());
                };
                let (mut back, mut forward) = (false.into(), false.into());
                core.CanGoBack(&mut back)?;
                core.CanGoForward(&mut forward)?;
                history.update(|state| {
                    state.can_go_back = back.as_bool();
                    state.can_go_forward = forward.as_bool();
                });
                Ok(())
            })),
            &mut token,
        )?;
        core.add_DocumentTitleChanged(
            &DocumentTitleChangedEventHandler::create(Box::new(move |core, _| {
                let Some(core) = core else {
                    return Ok(());
                };
                let mut text = PWSTR::null();
                core.DocumentTitle(&mut text)?;
                let text = take_pwstr(text);
                title.update(|state| state.title = text.chars().take(256).collect());
                Ok(())
            })),
            &mut token,
        )?;
    }
    Ok(())
}
