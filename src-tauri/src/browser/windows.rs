pub(super) mod annotate;

use super::{Bounds, BrowserState, History, Page, SearchResult, public_url};
use serde::Deserialize;
use std::{
    cell::{Cell, RefCell},
    rc::Rc,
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
        ICoreWebView2Settings4,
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
    static BROWSER: RefCell<Option<Browser>> = const { RefCell::new(None) };
    static RESEARCH: RefCell<Option<Browser>> = const { RefCell::new(None) };
}

fn slot(research: bool) -> &'static std::thread::LocalKey<RefCell<Option<Browser>>> {
    if research { &RESEARCH } else { &BROWSER }
}

struct Browser {
    view: WebView,
    session: Rc<Session>,
}

struct Session {
    app: tauri::AppHandle,
    state: RefCell<BrowserState>,
    revision: Arc<AtomicU64>,
    research: bool,
}

impl Session {
    fn update(&self, update: impl FnOnce(&mut BrowserState)) {
        let snapshot = {
            let mut state = self.state.borrow_mut();
            update(&mut state);
            state.clone()
        };
        let event = if self.research {
            "research-browser-state"
        } else {
            "browser-state"
        };
        let _ = self.app.emit_to("main", event, snapshot);
    }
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

pub fn status(research: bool) -> BrowserState {
    slot(research).with_borrow(|browser| {
        browser
            .as_ref()
            .map_or_else(BrowserState::default, |browser| {
                browser.session.state.borrow().clone()
            })
    })
}

fn with_view<T>(
    research: bool,
    job: impl FnOnce(&WebView, &Session) -> Result<T, String>,
) -> Result<T, String> {
    slot(research).with_borrow(|browser| {
        let browser = browser
            .as_ref()
            .ok_or("Open a page in the browser first.")?;
        job(&browser.view, &browser.session)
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
    slot(!research).with_borrow(|slot| {
        slot.as_ref().map_or(Ok(()), |browser| {
            browser.view.set_visible(false).map_err(browser_error)
        })
    })?;
    slot(research).with_borrow(|slot| {
        let Some(browser) = slot else {
            return Ok(());
        };
        if let Some(bounds) = bounds {
            browser
                .view
                .set_bounds(Rect {
                    position: LogicalPosition::new(bounds.x, bounds.y).into(),
                    size: LogicalSize::new(bounds.width, bounds.height).into(),
                })
                .map_err(browser_error)?;
            browser.view.set_visible(true).map_err(browser_error)
        } else {
            browser.view.set_visible(false).map_err(browser_error)
        }
    })
}

pub fn navigate(window: &WebviewWindow, url: &Url, proxy: Option<u16>) -> Result<(), String> {
    let research = proxy.is_some();
    let slot = slot(research);
    if slot.with_borrow(Option::is_none) {
        let browser = Browser::new(window, proxy)?;
        slot.with_borrow_mut(|slot| *slot = Some(browser));
    }
    with_view(research, |view, _| {
        view.load_url(url.as_str()).map_err(browser_error)
    })
}

pub fn history(action: History) -> Result<(), String> {
    with_view(false, |view, _| {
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
    window: WebviewWindow,
    navigation_id: Option<u64>,
    research: bool,
) -> Result<Page, String> {
    extract(
        window,
        research,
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
    window: WebviewWindow,
    navigation_id: u64,
) -> Result<Vec<SearchResult>, String> {
    extract(
        window,
        true,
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
                        && Url::parse(&item.url).is_ok_and(|url| public_url(&url))
                })
                .collect())
        },
    )
    .await
}

async fn extract<T: Send + 'static>(
    window: WebviewWindow,
    research: bool,
    navigation_id: Option<u64>,
    script: std::borrow::Cow<'static, str>,
    parse: impl Fn(&BrowserState, &str) -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    let (tx, rx) = oneshot::channel();
    on_main(window, move |_| {
        with_view(research, |view, session| {
            let state = session.state.borrow().clone();
            if state.loading || state.error.is_some() || state.url.is_empty() {
                return Err("Wait for a page to finish loading before reading it.".into());
            }
            if navigation_id.is_some() && navigation_id != state.navigation_id {
                return Err("The browser moved to a different page.".into());
            }
            let revision = session.revision.clone();
            let expected = revision.load(Ordering::Relaxed);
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

impl Browser {
    fn new(window: &WebviewWindow, proxy: Option<u16>) -> Result<Self, String> {
        let research = proxy.is_some();
        let arguments = proxy.map_or_else(String::new, |port| format!(
            "--proxy-server=http://127.0.0.1:{port} --proxy-bypass-list=<-loopback> --disable-quic --force-webrtc-ip-handling-policy=disable_non_proxied_udp --auth-schemes=basic"
        ));
        let data = window
            .app_handle()
            .path()
            .app_data_dir()
            .map_err(browser_error)?
            .join("webview")
            .join(if research {
                "research-browser"
            } else {
                "browser"
            });
        let mut context = wry::WebContext::new(Some(data));
        // A raw child has no Tauri IPC, command permissions, host objects or application storage.
        let view = WebViewBuilder::new_with_web_context(&mut context)
            .with_incognito(true)
            .with_visible(false)
            .with_devtools(false)
            .with_default_context_menus(false)
            .with_browser_accelerator_keys(false)
            .with_general_autofill_enabled(false)
            .with_additional_browser_args(&arguments)
            .with_permission_handler(|_| wry::PermissionResponse::Deny)
            .with_download_started_handler(|_, _| false)
            .build_as_child(window)
            .map_err(browser_error)?;
        if research {
            use windows_sys::Win32::UI::Input::KeyboardAndMouse::{EnableWindow, IsWindowEnabled};
            // Disable the child host and all descendants before the view can be shown.
            unsafe {
                EnableWindow(view.hwnd().0, 0);
                if IsWindowEnabled(view.hwnd().0) != 0 {
                    return Err("Could not make the research browser read-only.".into());
                }
            }
        }
        let session = Rc::new(Session {
            app: window.app_handle().clone(),
            state: RefCell::new(BrowserState::default()),
            revision: Arc::new(AtomicU64::new(0)),
            research,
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
            register_restrictions(&core, research).map_err(browser_error)?;
            register_status_events(&core, &session).map_err(browser_error)?;
        }
        Ok(Self { view, session })
    }
}

unsafe fn register_restrictions(core: &ICoreWebView2, research: bool) -> windows_core::Result<()> {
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
                    if !research
                        && user.as_bool()
                        && Url::parse(&uri).is_ok_and(|url| public_url(&url))
                    {
                        core.Navigate(&HSTRING::from(uri))?;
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
                let target = Url::parse(&uri).ok();
                let allowed = target.as_ref().is_some_and(|url| {
                    public_url(url) && (!start.research || url.scheme() == "https")
                });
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
                        state.error = Some(
                            "This page tried to open a non-public or unsupported address.".into(),
                        );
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
                let (mut url, mut title) = (PWSTR::null(), PWSTR::null());
                core.Source(&mut url)?;
                let url = take_pwstr(url);
                core.DocumentTitle(&mut title)?;
                let title = take_pwstr(title);
                completed.update(|state| {
                    state.loading = false;
                    if success.as_bool() && Url::parse(&url).is_ok_and(|url| public_url(&url)) {
                        state.url = url;
                        state.title = title.chars().take(256).collect();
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
                if Url::parse(&url).is_ok_and(|url| public_url(&url)) {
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
