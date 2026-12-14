//! The user's Browser tabs: one WebView each, kept per project profile.
//! Agents work in their own tab, so they can browse while the user reads another tab or the pane is closed.

use super::super::{BrowserState, TabInfo, TabLockAction};
use super::{Browser, Session, browser_error, set_input_enabled, tab_session};
use std::cell::{Cell, RefCell};
use tab_session::{MAX_CLOSED, TabSession};
use tauri::{Emitter, Manager, Url, WebviewWindow};
use wry::{
    Rect,
    dpi::{LogicalPosition, LogicalSize},
};

// Each parked project keeps its tabs' WebView2 processes alive, so only a few are kept.
const MAX_PARKED: usize = 3;

struct Tabs {
    list: Vec<Browser>,
    active: Option<u32>,
    // The tab the agent chose; without one it acts in the tab the user sees.
    agent: Option<u32>,
    saved: Option<TabSession>,
    closed: Vec<String>,
}

const EMPTY: Tabs = Tabs {
    list: Vec::new(),
    active: None,
    agent: None,
    saved: None,
    closed: Vec::new(),
};

thread_local! {
    static TABS: RefCell<Tabs> = const { RefCell::new(EMPTY) };
    // Other projects' tabs wait here while their project is not open.
    static PARKED: RefCell<Vec<(String, Tabs)>> = const { RefCell::new(Vec::new()) };
    static PROFILE: RefCell<String> = const { RefCell::new(String::new()) };
    static NEXT_ID: Cell<u32> = const { Cell::new(1) };
    /// The tab the Browser pane shows; 0 when none.
    pub(super) static ACTIVE: Cell<u32> = const { Cell::new(0) };
    /// The tab the agent chose; 0 when it uses the shown tab.
    pub(super) static AGENT: Cell<u32> = const { Cell::new(0) };
    // The pane's bounds while the user's browser is shown, so a newly active tab takes its place.
    static BOUNDS: Cell<Option<(f64, f64, f64, f64)>> = const { Cell::new(None) };
    // Hidden tabs keep the pane's last size, so pages lay out as they will when shown.
    static SIZE: Cell<(f64, f64)> = const { Cell::new((1280.0, 800.0)) };
}

// FNV-1a gives a stable folder name without putting the project path on disk.
pub(super) fn profile_dir() -> String {
    PROFILE.with_borrow(|key| {
        if key.is_empty() {
            return "default".into();
        }
        let hash = key.bytes().fold(0xcbf2_9ce4_8422_2325_u64, |hash, byte| {
            (hash ^ u64::from(byte)).wrapping_mul(0x0100_0000_01b3)
        });
        format!("{hash:016x}")
    })
}

pub(super) fn tab_info(
    session: &Session,
    state: &BrowserState,
    active: bool,
    agent: bool,
) -> TabInfo {
    TabInfo {
        id: session.id,
        title: state.title.clone(),
        url: state.url.clone(),
        loading: state.loading,
        active,
        agent,
        locked: session.lock_owner.borrow().is_some(),
    }
}

/// The tab agent actions use: its own, else the shown one; 0 when none.
pub(super) fn agent_id() -> u32 {
    match AGENT.get() {
        0 => ACTIVE.get(),
        id => id,
    }
}

pub(super) fn with_tab<T>(
    agent: bool,
    job: impl FnOnce(&Browser) -> Result<T, String>,
) -> Result<T, String> {
    let id = if agent { agent_id() } else { ACTIVE.get() };
    with_open_tab(id, job)
}

pub(super) fn with_open_tab<T>(
    id: u32,
    job: impl FnOnce(&Browser) -> Result<T, String>,
) -> Result<T, String> {
    TABS.with_borrow(|tabs| {
        let browser = tabs
            .list
            .iter()
            .find(|tab| tab.session.id == id)
            .ok_or("Open a page in the browser first.")?;
        job(browser)
    })
}

pub(super) fn with_selected_tab<T>(
    id: u32,
    job: impl FnOnce(&Browser) -> Result<T, String>,
) -> Result<T, String> {
    if id == 0 || id != ACTIVE.get() {
        return Err("Select the browser tab before changing its preview.".into());
    }
    with_tab(false, job)
}

pub(super) fn with_agent_tab<T>(
    id: u32,
    job: impl FnOnce(&Browser) -> Result<T, String>,
) -> Result<T, String> {
    if id == 0 || id != AGENT.get() {
        return Err("The approved agent browser tab is no longer selected.".into());
    }
    with_tab(true, job)
}

pub(super) fn status(agent: bool) -> BrowserState {
    with_tab(agent, |tab| Ok(tab.session.state.borrow().clone())).unwrap_or_default()
}

pub fn list() -> Vec<TabInfo> {
    TABS.with_borrow(|tabs| {
        tabs.list
            .iter()
            .map(|tab| {
                let id = tab.session.id;
                tab_info(
                    &tab.session,
                    &tab.session.state.borrow(),
                    tabs.active == Some(id),
                    tabs.agent == Some(id),
                )
            })
            .collect()
    })
}

pub(super) fn save(app: &tauri::AppHandle) {
    TABS.with(|slot| {
        let Ok(mut tabs) = slot.try_borrow_mut() else {
            return;
        };
        let Some(previous) = &tabs.saved else { return };
        let mut next = TabSession {
            closed: tabs
                .closed
                .iter()
                .filter_map(|url| tab_session::saved_url(url))
                .collect(),
            ..TabSession::default()
        };
        for tab in tabs.list.iter().filter(|tab| !tab.session.dedicated) {
            let state = tab.session.state.borrow();
            if let Some(url) = tab_session::saved_url(&state.url) {
                if tabs.active == Some(tab.session.id) {
                    next.active = Some(next.urls.len());
                }
                next.urls.push(url);
            }
        }
        if *previous != next {
            match tab_session::write(app, &profile_dir(), &next) {
                Ok(()) => tabs.saved = Some(next),
                Err(error) => eprintln!("Could not save browser tabs: {error}"),
            }
        }
    });
}

/// The tab list as the agent reads it; titles come from pages.
pub(super) fn describe() -> String {
    let tabs = list();
    let mut text = String::from(
        "Tabs ((agent) is where your actions run; (shown) is what the user sees; titles come from pages):",
    );
    let agent = agent_id();
    for tab in &tabs {
        let title: String = tab.title.chars().take(80).collect();
        text.push_str(&format!(
            "\n[{}] {title:?} {}{}{}",
            tab.id,
            tab.url.chars().take(200).collect::<String>(),
            if tab.id == agent { " (agent)" } else { "" },
            if tab.active { " (shown)" } else { "" },
        ));
    }
    text
}

/// Shows only the active tab, in the pane's bounds, or hides every tab when the pane is hidden.
fn show_active() -> Result<(), String> {
    let bounds = BOUNDS.get();
    let (width, height) = SIZE.get();
    let (x, y) = bounds.map_or((0.0, 0.0), |bounds| (bounds.0, bounds.1));
    TABS.with_borrow(|tabs| {
        let shown = |tab: &Browser| bounds.is_some() && Some(tab.session.id) == tabs.active;
        // A background tab may still be visible offscreen for capture. Hide it before
        // moving it back, and hide the old tab before showing a new one in the pane.
        for tab in tabs.list.iter().filter(|tab| !shown(tab)) {
            tab.view.set_visible(false).map_err(browser_error)?;
        }
        for tab in &tabs.list {
            tab.view
                .set_bounds(Rect {
                    position: LogicalPosition::new(x, y).into(),
                    size: LogicalSize::new(width, height).into(),
                })
                .map_err(browser_error)?;
            if shown(tab) {
                tab.view.set_visible(true).map_err(browser_error)?;
            }
        }
        Ok(())
    })
}

pub(super) fn set_bounds(bounds: Option<(f64, f64, f64, f64)>) -> Result<(), String> {
    BOUNDS.set(bounds);
    if let Some((_, _, width, height)) = bounds {
        SIZE.set((width, height));
    }
    show_active()
}

/// WebView2 only paints visible views, so a hidden tab is shown just outside the window to be captured.
/// Returns whether the caller must hide it again with `restore`.
pub(super) fn paint_hidden(window: &WebviewWindow, agent: bool) -> Result<bool, String> {
    let id = if agent { agent_id() } else { ACTIVE.get() };
    if id == ACTIVE.get() && BOUNDS.get().is_some() {
        return Ok(false);
    }
    let scale = window.scale_factor().map_err(browser_error)?;
    let outside = window
        .inner_size()
        .map_err(browser_error)?
        .to_logical::<f64>(scale)
        .width;
    with_tab(agent, |tab| {
        let (width, height) = tab.session.viewport.get().map_or_else(
            || SIZE.get(),
            |viewport| (f64::from(viewport.width), f64::from(viewport.height)),
        );
        tab.view
            .set_bounds(Rect {
                position: LogicalPosition::new(outside, 0.0).into(),
                size: LogicalSize::new(width, height).into(),
            })
            .map_err(browser_error)?;
        tab.view.set_visible(true).map_err(browser_error)
    })?;
    Ok(true)
}

pub(super) fn restore() -> Result<(), String> {
    show_active()
}

fn publish_tabs(window: &WebviewWindow) {
    let _ = window.emit_to("main", "browser-tabs", list());
}

/// Publishes the tab list and the shown and agent tabs after any change.
fn changed(window: &WebviewWindow) -> Result<(), String> {
    let (active, agent) = TABS.with_borrow_mut(|tabs| {
        if tabs
            .agent
            .is_some_and(|id| !tabs.list.iter().any(|tab| tab.session.id == id))
        {
            tabs.agent = None;
        }
        (tabs.active, tabs.agent)
    });
    ACTIVE.set(active.unwrap_or(0));
    AGENT.set(agent.unwrap_or(0));
    save(window.app_handle());
    publish_tabs(window);
    let _ = window.emit_to("main", "browser-state", status(false));
    let _ = window.emit_to("main", "agent-browser-state", status(true));
    show_active()
}

fn load(id: u32, url: &Url) -> Result<(), String> {
    TABS.with_borrow(|tabs| {
        let tab = tabs
            .list
            .iter()
            .find(|tab| tab.session.id == id)
            .ok_or_else(|| missing(id))?;
        tab.view.load_url(url.as_str()).map_err(browser_error)
    })
}

/// Opens a tab, shown to the user or in the background, and optionally hands it to the agent.
fn create(
    window: &WebviewWindow,
    url: Option<&Url>,
    show: bool,
    agent: bool,
) -> Result<u32, String> {
    let id = NEXT_ID.replace(NEXT_ID.get() + 1);
    // Created outside the borrow: building a WebView pumps messages.
    let tab = Browser::new(window, false, id, agent)?;
    if let Some(url) = url {
        let mut state = tab.session.state.borrow_mut();
        state.url = url.as_str().to_owned();
        state.loading = true;
    }
    TABS.with_borrow_mut(|tabs| {
        tabs.list.push(tab);
        if show || tabs.active.is_none() {
            tabs.active = Some(id);
        }
        if agent {
            tabs.agent = Some(id);
        }
    });
    changed(window)?;
    if let Some(url) = url {
        load(id, url)?;
    }
    Ok(id)
}

/// Opens the address in the shown tab, or in a new shown tab when asked or when none is open.
pub(in crate::browser) fn open(
    window: &WebviewWindow,
    url: Option<&Url>,
    new_tab: bool,
) -> Result<u32, String> {
    if new_tab || ACTIVE.get() == 0 {
        return create(window, url, true, false);
    }
    if let Some(url) = url {
        with_tab(false, |tab| {
            tab.session.require_user_input()?;
            tab.view.load_url(url.as_str()).map_err(browser_error)
        })?;
    }
    Ok(ACTIVE.get())
}

/// Opens the address in the agent's own tab, creating a background tab so the user's tab is untouched.
pub(in crate::browser) fn agent_open(
    window: &WebviewWindow,
    url: &Url,
    new_tab: bool,
) -> Result<u32, String> {
    match AGENT.get() {
        0 => create(window, Some(url), false, true),
        _ if new_tab => create(window, Some(url), false, true),
        id => load(id, url).map(|()| id),
    }
}

/// A page asked for a new window: it opens beside its opener, shown if the opener was shown
/// and kept as the agent's tab if the opener was the agent's.
pub(super) fn popup(window: &WebviewWindow, opener: u32, url: &Url) -> Result<u32, String> {
    create(
        window,
        Some(url),
        ACTIVE.get() == opener,
        AGENT.get() == opener,
    )
}

fn missing(id: u32) -> String {
    format!("Tab [{id}] is not open. List the tabs to see the current numbers.")
}

fn exists(id: u32) -> Result<(), String> {
    if TABS.with_borrow(|tabs| tabs.list.iter().any(|tab| tab.session.id == id)) {
        Ok(())
    } else {
        Err(missing(id))
    }
}

/// The user switches the shown tab; the agent switches only the tab it works in.
pub(in crate::browser) fn switch(
    window: &WebviewWindow,
    id: u32,
    agent: bool,
) -> Result<(), String> {
    exists(id)?;
    TABS.with_borrow_mut(|tabs| {
        if agent {
            tabs.agent = Some(id);
        } else {
            tabs.active = Some(id);
        }
    });
    changed(window)
}

/// Shows the agent's tab, or the named tab, to the user; the agent keeps working in it.
pub(super) fn show(window: &WebviewWindow, id: Option<u32>) -> Result<(), String> {
    let id = match id.unwrap_or_else(agent_id) {
        0 => return Err("Open a page in the browser first.".into()),
        id => id,
    };
    exists(id)?;
    TABS.with_borrow_mut(|tabs| {
        tabs.active = Some(id);
        tabs.agent = Some(id);
    });
    changed(window)
}

pub(in crate::browser) fn close(
    window: &WebviewWindow,
    id: u32,
    agent: bool,
) -> Result<(), String> {
    let closed = TABS.with_borrow_mut(|tabs| {
        let index = tabs
            .list
            .iter()
            .position(|tab| tab.session.id == id)
            .ok_or_else(|| missing(id))?;
        if !agent {
            tabs.list[index].session.require_user_input()?;
        }
        let closed = tabs.list.remove(index);
        if !agent && !closed.session.dedicated {
            let state = closed.session.state.borrow();
            if tab_session::saved_url(&state.url).is_some() {
                if tabs.closed.len() == MAX_CLOSED {
                    tabs.closed.remove(0);
                }
                tabs.closed.push(state.url.clone());
            }
        }
        if tabs.active == Some(id) {
            // Like a browser: the tab to the right, else the one to the left.
            tabs.active = tabs
                .list
                .get(index)
                .or(tabs.list.last())
                .map(|tab| tab.session.id);
        }
        Ok::<_, String>(closed)
    })?;
    // Destroying a WebView can pump messages, so it happens outside the borrow.
    drop(closed);
    changed(window)
}

fn owned_tab<'a>(tabs: &'a Tabs, owner: &str) -> Option<&'a Browser> {
    tabs.list
        .iter()
        .find(|tab| tab.session.lock_owner.borrow().as_deref() == Some(owner))
}

fn unlock(tab: &Browser) -> Result<(), String> {
    if tab.session.lock_owner.borrow().is_some() {
        set_input_enabled(&tab.view, true)?;
        tab.session.lock_owner.replace(None);
    }
    Ok(())
}

pub(in crate::browser) fn set_lock(
    window: &WebviewWindow,
    action: TabLockAction,
    owner: Option<String>,
) -> Result<(), String> {
    let owner = || {
        owner
            .filter(|id| {
                !id.trim().is_empty() && id.len() <= 256 && !id.chars().any(char::is_control)
            })
            .ok_or("A valid browser lock owner (engine process ID) is required.")
    };
    match action {
        TabLockAction::Lock => TABS.with_borrow(|tabs| {
            let owner = owner()?;
            let selected = AGENT.get();
            let tab = tabs
                .list
                .iter()
                .find(|tab| tab.session.id == selected && tab.session.dedicated)
                .ok_or("Select a dedicated agent browser tab before locking it.")?;
            if let Some(current) = tab.session.lock_owner.borrow().as_deref() {
                return if current == owner {
                    Ok(())
                } else {
                    Err("This tab is already locked by another agent.".into())
                };
            }
            if owned_tab(tabs, &owner).is_some()
                || PARKED.with_borrow(|parked| {
                    parked
                        .iter()
                        .any(|(_, tabs)| owned_tab(tabs, &owner).is_some())
                })
            {
                return Err("This agent already has another browser tab locked.".into());
            }
            set_input_enabled(&tab.view, false)?;
            tab.session.lock_owner.replace(Some(owner));
            Ok::<_, String>(())
        })?,
        TabLockAction::Release => {
            let owner = owner()?;
            TABS.with_borrow_mut(|tabs| {
                let tab = owned_tab(tabs, &owner)
                    .ok_or("This agent has no locked browser tab in the current project.")?;
                unlock(tab)?;
                let id = tab.session.id;
                tabs.active = Some(id);
                tabs.agent = Some(id);
                Ok::<_, String>(())
            })?;
            return changed(window);
        }
        TabLockAction::Clear => {
            let owner = owner()?;
            TABS.with_borrow(|tabs| owned_tab(tabs, &owner).map_or(Ok(()), unlock))?;
            PARKED.with_borrow(|parked| {
                parked
                    .iter()
                    .find_map(|(_, tabs)| owned_tab(tabs, &owner))
                    .map_or(Ok(()), unlock)
            })?;
        }
        TabLockAction::TakeOver => TABS.with_borrow(|tabs| {
            tabs.list
                .iter()
                .find(|tab| Some(tab.session.id) == tabs.active)
                .map_or(Ok(()), unlock)
        })?,
    }
    publish_tabs(window);
    Ok(())
}

pub(in crate::browser) fn restore_session(
    window: &WebviewWindow,
    key: &str,
    fallback: &str,
) -> Result<(), String> {
    if PROFILE.with_borrow(|profile| profile != key) {
        return Err("The browser workspace changed.".into());
    }
    if TABS.with_borrow(|tabs| tabs.saved.is_some()) {
        return Ok(());
    }
    let profile = profile_dir();
    let saved = tab_session::read(window.app_handle(), &profile)?;
    if saved.is_none() {
        // A record with no URLs is distinct from a workspace that hasn't opened the Browser before.
        tab_session::write(window.app_handle(), &profile, &TabSession::default())?;
    }
    let active = ACTIVE.get();
    let mut selected = None;
    if let Some(session) = &saved {
        for (index, url) in session.urls.iter().enumerate() {
            let url = tab_session::saved_url(url).and_then(|url| tab_session::restore_url(&url));
            let id = create(window, url.as_ref(), false, false)?;
            if session.active == Some(index) {
                selected = Some(id);
            }
        }
        TABS.with_borrow_mut(|tabs| {
            let mut closed: Vec<_> = session
                .closed
                .iter()
                .rev()
                .take(MAX_CLOSED)
                .filter_map(|url| tab_session::saved_url(url))
                .collect();
            closed.reverse();
            tabs.closed.splice(..0, closed);
            let excess = tabs.closed.len().saturating_sub(MAX_CLOSED);
            tabs.closed.drain(..excess);
        });
    } else if active == 0
        && let Some(url) =
            tab_session::saved_url(fallback).and_then(|url| tab_session::restore_url(&url))
    {
        create(window, Some(&url), true, false)?;
    }
    if active == 0
        && let Some(id) = selected
    {
        TABS.with_borrow_mut(|tabs| tabs.active = Some(id));
    }
    TABS.with_borrow_mut(|tabs| tabs.saved = Some(saved.unwrap_or_default()));
    changed(window)
}

pub(in crate::browser) fn reopen(window: &WebviewWindow) -> Result<bool, String> {
    let Some(url) = TABS.with_borrow(|tabs| tabs.closed.last().cloned()) else {
        return Ok(false);
    };
    create(window, tab_session::restore_url(&url).as_ref(), true, false)?;
    TABS.with_borrow_mut(|tabs| {
        tabs.closed.pop();
    });
    save(window.app_handle());
    Ok(true)
}

/// Switches the user's browser to the project's tabs, keeping the previous project's tabs open.
pub fn select_profile(window: &WebviewWindow, key: String) -> Result<(), String> {
    if PROFILE.with_borrow(|current| *current == key) {
        return Ok(());
    }
    let previous = PROFILE.replace(key.clone());
    let next = PARKED
        .with_borrow_mut(|parked| {
            let index = parked.iter().position(|(name, _)| *name == key)?;
            Some(parked.remove(index).1)
        })
        .unwrap_or(EMPTY);
    let current = TABS.replace(next);
    // The new project's pane reports its own bounds once it is shown.
    BOUNDS.set(None);
    for tab in &current.list {
        tab.view.set_visible(false).map_err(browser_error)?;
    }
    if !current.list.is_empty() || current.saved.is_some() {
        let evicted = PARKED.with_borrow_mut(|parked| {
            parked.push((previous, current));
            (parked.len() > MAX_PARKED).then(|| parked.remove(0))
        });
        drop(evicted);
    }
    changed(window)
}
