//! The user's Browser tabs: one WebView each, kept per project profile.
//! Agents work in their own tab, so they can browse while the user reads another tab or the pane is closed.

use super::super::{BrowserState, TabInfo, TabLockAction};
use super::{Browser, Session, browser_error, set_input_enabled, tab_session};
use std::{
    cell::{Cell, RefCell},
    collections::HashSet,
    rc::Rc,
};
use tab_session::{MAX_CLOSED, TabSession};
use tauri::{Emitter, Manager, Url, WebviewWindow};

// Each parked project keeps its tabs' WebView2 processes alive. Keep only a few idle projects.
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

pub(in crate::browser) struct Project {
    pub(super) key: String,
    tabs: RefCell<Tabs>,
    bounds: Cell<Option<(f64, f64, f64, f64)>>,
    // Hidden views lay out at their project's last pane size.
    size: Cell<(f64, f64)>,
}

thread_local! {
    static CURRENT: RefCell<Rc<Project>> = RefCell::new(Project::new(String::new()));
    static PARKED: RefCell<Vec<Rc<Project>>> = const { RefCell::new(Vec::new()) };
    static RUNNING_PROFILES: RefCell<HashSet<String>> = RefCell::new(HashSet::new());
    static DELETED: RefCell<HashSet<String>> = RefCell::new(HashSet::new());
    static NEXT_ID: Cell<u32> = const { Cell::new(1) };
}

pub(in crate::browser) fn current() -> Rc<Project> {
    CURRENT.with_borrow(Rc::clone)
}

fn parked(key: &str) -> Option<Rc<Project>> {
    PARKED.with_borrow(|parked| parked.iter().find(|project| project.key == key).cloned())
}

pub(super) fn project(key: Option<&str>) -> Rc<Project> {
    let current = current();
    match key {
        Some(key) if current.key != key => {
            parked(key).unwrap_or_else(|| Project::new(key.to_owned()))
        }
        _ => current,
    }
}

// Ignore queued navigation and late WebView callbacks after a permanent delete.
pub(super) fn forget(key: String) {
    RUNNING_PROFILES.with_borrow_mut(|running| running.remove(&key));
    DELETED.with_borrow_mut(|deleted| deleted.insert(key.clone()));
    if current().key == key {
        CURRENT.replace(Project::new(key));
    } else {
        let removed = PARKED.with_borrow_mut(|parked| {
            let index = parked.iter().position(|project| project.key == key)?;
            Some(parked.remove(index))
        });
        drop(removed);
    }
}

fn prune_parked() {
    let evicted = RUNNING_PROFILES.with_borrow(|running| {
        PARKED.with_borrow_mut(|parked| {
            let idle = |project: &Rc<Project>| !running.contains(&project.key);
            let excess = parked
                .iter()
                .filter(|project| idle(project))
                .count()
                .saturating_sub(MAX_PARKED);
            let mut evicted = Vec::new();
            // A synchronous job also pins its project while WebView2 pumps messages.
            for _ in 0..excess {
                let Some(index) = parked
                    .iter()
                    .position(|project| idle(project) && Rc::strong_count(project) == 1)
                else {
                    break;
                };
                evicted.push(parked.remove(index));
            }
            evicted
        })
    });
    drop(evicted);
}

impl Project {
    fn new(key: String) -> Rc<Self> {
        Rc::new(Self {
            key,
            tabs: RefCell::new(EMPTY),
            bounds: Cell::new(None),
            size: Cell::new(super::DEFAULT_SIZE),
        })
    }

    fn ensure_live(&self) -> Result<(), String> {
        if DELETED.with_borrow(|deleted| deleted.contains(&self.key)) {
            return Err("This browser session was deleted.".into());
        }
        Ok(())
    }

    pub(super) fn is_current(&self) -> bool {
        CURRENT.with_borrow(|current| std::ptr::eq(current.as_ref(), self))
    }
}

// FNV-1a gives a stable folder name without putting the project path on disk.
pub(super) fn profile_dir(key: &str) -> String {
    if key.is_empty() {
        return "default".into();
    }
    let hash = key.bytes().fold(0xcbf2_9ce4_8422_2325_u64, |hash, byte| {
        (hash ^ u64::from(byte)).wrapping_mul(0x0100_0000_01b3)
    });
    format!("{hash:016x}")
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
        own: session.dedicated,
        locked: session.lock_owner.borrow().is_some(),
    }
}

impl Project {
    pub(super) fn active_id(&self) -> u32 {
        self.tab_id(false)
    }

    pub(super) fn renders_for_agent(&self, id: u32) -> bool {
        self.tabs.borrow().agent == Some(id) && running(&self.key)
    }

    pub(super) fn tab_id(&self, agent: bool) -> u32 {
        let tabs = self.tabs.borrow();
        (if agent {
            tabs.agent.or(tabs.active)
        } else {
            tabs.active
        })
        .unwrap_or(0)
    }

    pub(super) fn publish_state(&self, session: &Session, snapshot: BrowserState) {
        let current = self.is_current();
        if !snapshot.loading {
            self.save(&session.app);
        }
        let Ok(tabs) = self.tabs.try_borrow() else {
            return;
        };
        // Closed WebViews and views that are still being created may also send callbacks.
        if !tabs.list.iter().any(|tab| tab.session.id == session.id) {
            return;
        }
        let id = Some(session.id);
        if tabs.agent.or(tabs.active) == id {
            self.publish_agent_state(&session.app, &snapshot);
        }
        if current {
            let active = tabs.active == id;
            let tab = tab_info(session, &snapshot, active, tabs.agent == id);
            let _ = session.app.emit_to("main", "browser-tab", tab);
            if active {
                let _ = session.app.emit_to("main", "browser-state", snapshot);
            }
        }
    }

    pub(super) fn with_tab<T>(
        &self,
        agent: bool,
        job: impl FnOnce(&Browser) -> Result<T, String>,
    ) -> Result<T, String> {
        let id = self.tab_id(agent);
        self.with_open_tab(id, job)
    }

    pub(super) fn with_open_tab<T>(
        &self,
        id: u32,
        job: impl FnOnce(&Browser) -> Result<T, String>,
    ) -> Result<T, String> {
        with_ref(&self.tabs, |tabs| {
            let browser = tabs
                .list
                .iter()
                .find(|tab| tab.session.id == id)
                .ok_or("Open a page in the browser first.")?;
            job(browser)
        })
    }

    pub(super) fn with_selected_tab<T>(
        &self,
        id: u32,
        job: impl FnOnce(&Browser) -> Result<T, String>,
    ) -> Result<T, String> {
        if id == 0 || id != self.active_id() {
            return Err("Select the browser tab before changing its preview.".into());
        }
        self.with_tab(false, job)
    }

    pub(super) fn with_agent_tab<T>(
        &self,
        id: u32,
        job: impl FnOnce(&Browser) -> Result<T, String>,
    ) -> Result<T, String> {
        if id == 0 || id != self.tabs.borrow().agent.unwrap_or(0) {
            return Err("The approved agent browser tab is no longer selected.".into());
        }
        self.with_tab(true, job)
    }

    pub(super) fn status(&self, agent: bool) -> BrowserState {
        self.with_tab(agent, |tab| Ok(tab.session.state.borrow().clone()))
            .unwrap_or_default()
    }

    pub fn list(&self) -> Vec<TabInfo> {
        with_ref(&self.tabs, |tabs| {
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

    pub(super) fn save(&self, app: &tauri::AppHandle) {
        if self.ensure_live().is_err() {
            return;
        }
        {
            let Ok(mut tabs) = self.tabs.try_borrow_mut() else {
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
            for tab in &tabs.list {
                let id = Some(tab.session.id);
                next.push(
                    &tab.session.state.borrow().url,
                    tabs.active == id,
                    tabs.agent == id,
                    tab.session.dedicated,
                );
            }
            if *previous != next {
                match tab_session::write(app, &profile_dir(&self.key), &next) {
                    Ok(()) => tabs.saved = Some(next),
                    Err(error) => eprintln!("Could not save browser tabs: {error}"),
                }
            }
        }
    }

    /// The tab list as the agent reads it; titles come from pages.
    pub(super) fn describe(&self) -> String {
        let tabs = self.list();
        let mut text = String::from(
            "Tabs ((agent) is where your actions run; (own) you opened it, so lock works there; (shown) is what the user sees; titles come from pages):",
        );
        let agent = self.tab_id(true);
        for tab in &tabs {
            let title: String = tab.title.chars().take(80).collect();
            text.push_str(&format!(
                "\n[{}] {title:?} {}{}{}{}",
                tab.id,
                tab.url.chars().take(200).collect::<String>(),
                if tab.id == agent { " (agent)" } else { "" },
                if tab.own { " (own)" } else { "" },
                if tab.active && self.is_current() {
                    " (shown)"
                } else {
                    ""
                },
            ));
        }
        text
    }

    pub(super) fn place_tab(&self, tab: &Browser, shown: bool) -> Result<(), String> {
        let position = self
            .bounds
            .get()
            .filter(|_| shown)
            .map(|(x, y, _, _)| (x, y));
        tab.place(position, self.size.get())
    }

    /// Hide the old tab before showing the active one.
    fn show_active(&self) -> Result<(), String> {
        let tabs = self.tabs.borrow();
        let shown = self.bounds.get().and(tabs.active);
        for tab in tabs.list.iter().filter(|tab| Some(tab.session.id) != shown) {
            self.place_tab(tab, false)?;
        }
        if let Some(tab) = tabs.list.iter().find(|tab| Some(tab.session.id) == shown) {
            self.place_tab(tab, true)?;
        }
        Ok(())
    }

    pub(super) fn set_bounds(&self, bounds: Option<(f64, f64, f64, f64)>) -> Result<(), String> {
        self.bounds.set(bounds);
        if let Some((_, _, width, height)) = bounds {
            self.size.set((width, height));
        }
        self.show_active()
    }

    fn publish_tabs(&self, window: &WebviewWindow) {
        if self.is_current() {
            let _ = window.emit_to("main", "browser-tabs", self.list());
        }
    }

    fn publish_agent_state(&self, app: &tauri::AppHandle, state: &BrowserState) {
        #[derive(Clone, serde::Serialize)]
        struct ProfileState<'a> {
            profile: &'a str,
            state: &'a BrowserState,
        }
        let _ = app.emit_to(
            "main",
            "browser-profile-state",
            ProfileState {
                profile: &self.key,
                state,
            },
        );
    }

    /// Parked browsers keep their own session, but only the visible one publishes unscoped events.
    fn changed(&self, window: &WebviewWindow) -> Result<(), String> {
        self.publish_agent_state(window.app_handle(), &self.status(true));
        self.save(window.app_handle());
        if self.is_current() {
            self.publish_tabs(window);
            let _ = window.emit_to("main", "browser-state", self.status(false));
        }
        self.show_active()
    }

    fn load(&self, id: u32, url: &Url) -> Result<(), String> {
        with_ref(&self.tabs, |tabs| {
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
        self: &Rc<Self>,
        window: &WebviewWindow,
        url: Option<&Url>,
        show: bool,
        agent: bool,
    ) -> Result<u32, String> {
        self.ensure_live()?;
        let id = NEXT_ID.replace(NEXT_ID.get() + 1);
        // Created outside the borrow: building a WebView pumps messages.
        if !self.is_current() && parked(&self.key).is_none() {
            PARKED.with_borrow_mut(|parked| parked.push(self.clone()));
            prune_parked();
        }
        let tab = Browser::new(window, id, agent, Some(self))?;
        self.place_tab(&tab, false)?;
        if let Some(url) = url {
            let mut state = tab.session.state.borrow_mut();
            state.url = url.as_str().to_owned();
            state.loading = true;
        }
        with_mut(&self.tabs, |tabs| {
            tabs.list.push(tab);
            if show || tabs.active.is_none() {
                tabs.active = Some(id);
            }
            if agent {
                tabs.agent = Some(id);
            }
        });
        self.changed(window)?;
        if let Some(url) = url {
            self.load(id, url)?;
        }
        Ok(id)
    }

    /// Opens the address in the shown tab, or in a new shown tab when asked or when none is open.
    pub(in crate::browser) fn open(
        self: &Rc<Self>,
        window: &WebviewWindow,
        url: Option<&Url>,
        new_tab: bool,
    ) -> Result<u32, String> {
        if new_tab || self.active_id() == 0 {
            return self.create(window, url, true, false);
        }
        if let Some(url) = url {
            self.with_tab(false, |tab| {
                tab.session.require_user_input()?;
                tab.view.load_url(url.as_str()).map_err(browser_error)
            })?;
        }
        Ok(self.active_id())
    }

    /// Opens a dedicated tab without changing an existing user selection.
    pub(in crate::browser) fn agent_open(
        self: &Rc<Self>,
        window: &WebviewWindow,
        url: Option<&Url>,
        new_tab: bool,
    ) -> Result<u32, String> {
        // A background agent may be the first to reopen an evicted browser.
        self.restore_tabs(window, "")?;
        let selected = self.tabs.borrow().agent;
        if let Some(id) = selected.filter(|_| !new_tab) {
            if let Some(url) = url {
                self.load(id, url)?;
            }
            Ok(id)
        } else {
            self.create(window, url, false, true)
        }
    }
}

/// Follow the opener even if the user switches projects before the popup job runs.
pub(super) fn popup(
    window: &WebviewWindow,
    key: &str,
    opener: u32,
    url: &Url,
) -> Result<u32, String> {
    let project = project(Some(key));
    project.exists(opener)?;
    let (active, agent) = {
        let tabs = project.tabs.borrow();
        (tabs.active == Some(opener), tabs.agent == Some(opener))
    };
    project.create(window, Some(url), active, agent)
}

fn missing(id: u32) -> String {
    format!("Tab [{id}] is not open. List the tabs to see the current numbers.")
}

impl Project {
    fn exists(&self, id: u32) -> Result<(), String> {
        if with_ref(&self.tabs, |tabs| {
            tabs.list.iter().any(|tab| tab.session.id == id)
        }) {
            Ok(())
        } else {
            Err(missing(id))
        }
    }

    /// The user switches the shown tab; the agent switches only the tab it works in.
    pub(in crate::browser) fn switch(
        &self,
        window: &WebviewWindow,
        id: u32,
        agent: bool,
    ) -> Result<(), String> {
        self.exists(id)?;
        with_mut(&self.tabs, |tabs| {
            if agent {
                tabs.agent = Some(id);
            } else {
                tabs.active = Some(id);
            }
        });
        self.changed(window)
    }

    /// Shows the agent's tab, or the named tab, to the user; the agent keeps working in it.
    pub(super) fn show(&self, window: &WebviewWindow, id: Option<u32>) -> Result<(), String> {
        if !self.is_current() {
            return Err("Switch to this project before showing its browser tab.".into());
        }
        let id = match id.unwrap_or_else(|| self.tab_id(true)) {
            0 => return Err("Open a page in the browser first.".into()),
            id => id,
        };
        self.exists(id)?;
        with_mut(&self.tabs, |tabs| {
            tabs.active = Some(id);
            tabs.agent = Some(id);
        });
        self.changed(window)
    }

    pub(in crate::browser) fn close(
        &self,
        window: &WebviewWindow,
        id: u32,
        agent: bool,
    ) -> Result<(), String> {
        let closed = with_mut(&self.tabs, |tabs| {
            let index = tabs
                .list
                .iter()
                .position(|tab| tab.session.id == id)
                .ok_or_else(|| missing(id))?;
            if !agent {
                tabs.list[index].session.require_user_input()?;
            }
            let closed = tabs.list.remove(index);
            if tabs.agent == Some(id) {
                tabs.agent = None;
            }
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
        self.changed(window)
    }
}

fn owned_tab<'a>(tabs: &'a Tabs, owner: &str) -> Option<&'a Browser> {
    tabs.list
        .iter()
        .find(|tab| tab.session.lock_owner.borrow().as_deref() == Some(owner))
}

fn unlock(tab: &Browser) -> Result<(), String> {
    if tab.session.lock_owner.borrow().is_some() {
        set_input_enabled(&tab.view, tab.shown())?;
        tab.session.lock_owner.replace(None);
    }
    Ok(())
}

impl Project {
    pub(in crate::browser) fn set_lock(
        &self,
        window: &WebviewWindow,
        action: TabLockAction,
        owner: Option<String>,
        scoped: bool,
    ) -> Result<(), String> {
        let owner = || {
            owner
                .filter(|id| {
                    !id.trim().is_empty() && id.len() <= 256 && !id.chars().any(char::is_control)
                })
                .ok_or("A valid browser lock owner (engine process ID) is required.")
        };
        match action {
            TabLockAction::Lock => with_ref(&self.tabs, |tabs| {
                let owner = owner()?;
                let selected = tabs.agent;
                let tab = tabs
                .list
                .iter()
                .find(|tab| Some(tab.session.id) == selected && tab.session.dedicated)
                .ok_or("Lock works only on a tab you opened. Call new_tab with the URL, then lock.")?;
                if let Some(current) = tab.session.lock_owner.borrow().as_deref() {
                    return if current == owner {
                        Ok(())
                    } else {
                        Err("This tab is already locked by another agent.".into())
                    };
                }
                if owned_tab(tabs, &owner).is_some() || self.other_lock_owner(&owner) {
                    return Err("This agent already has another browser tab locked.".into());
                }
                set_input_enabled(&tab.view, false)?;
                tab.session.lock_owner.replace(Some(owner));
                Ok::<_, String>(())
            })?,
            TabLockAction::Release => {
                let owner = owner()?;
                with_mut(&self.tabs, |tabs| {
                    let tab = owned_tab(tabs, &owner)
                        .ok_or("This agent has no locked browser tab in the current project.")?;
                    unlock(tab)?;
                    let id = tab.session.id;
                    tabs.active = Some(id);
                    tabs.agent = Some(id);
                    Ok::<_, String>(())
                })?;
                return self.changed(window);
            }
            TabLockAction::Clear => {
                let owner = owner()?;
                with_ref(&self.tabs, |tabs| {
                    owned_tab(tabs, &owner).map_or(Ok(()), unlock)
                })?;
                if !scoped {
                    PARKED.with_borrow(|parked| {
                        for project in parked {
                            let tabs = project.tabs.borrow();
                            if let Some(tab) = owned_tab(&tabs, &owner) {
                                return unlock(tab);
                            }
                        }
                        Ok(())
                    })?;
                }
            }
            TabLockAction::TakeOver => with_ref(&self.tabs, |tabs| {
                tabs.list
                    .iter()
                    .find(|tab| Some(tab.session.id) == tabs.active)
                    .map_or(Ok(()), unlock)
            })?,
        }
        self.publish_tabs(window);
        Ok(())
    }

    fn other_lock_owner(&self, owner: &str) -> bool {
        let current = current();
        PARKED.with_borrow(|parked| {
            std::iter::once(&current).chain(parked).any(|project| {
                !std::ptr::eq(self, project.as_ref())
                    && owned_tab(&project.tabs.borrow(), owner).is_some()
            })
        })
    }

    pub(in crate::browser) fn restore_session(
        self: &Rc<Self>,
        window: &WebviewWindow,
        key: &str,
        fallback: &str,
    ) -> Result<(), String> {
        if self.key != key || !self.is_current() {
            return Err("The browser workspace changed.".into());
        }
        self.restore_tabs(window, fallback)
    }

    fn restore_tabs(self: &Rc<Self>, window: &WebviewWindow, fallback: &str) -> Result<(), String> {
        self.ensure_live()?;
        if with_ref(&self.tabs, |tabs| tabs.saved.is_some()) {
            return Ok(());
        }
        let profile = profile_dir(&self.key);
        let saved = tab_session::read(window.app_handle(), &profile)?;
        if saved.is_none() {
            // A record with no URLs is distinct from a workspace that hasn't opened the Browser before.
            tab_session::write(window.app_handle(), &profile, &TabSession::default())?;
        }
        let active = self.active_id();
        let mut selected = None;
        let mut agent = self.tabs.borrow().agent;
        if let Some(session) = &saved {
            for (index, url) in session.urls.iter().enumerate() {
                let url =
                    tab_session::saved_url(url).and_then(|url| tab_session::restore_url(&url));
                let dedicated = session.dedicated.contains(&index);
                let id = self.create(window, url.as_ref(), false, dedicated)?;
                if session.agent == Some(index) {
                    agent = Some(id);
                }
                if session.active == Some(index) {
                    selected = Some(id);
                }
            }
            with_mut(&self.tabs, |tabs| {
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
            self.create(window, Some(&url), true, false)?;
        }
        if active == 0
            && let Some(id) = selected
        {
            with_mut(&self.tabs, |tabs| tabs.active = Some(id));
        }
        with_mut(&self.tabs, |tabs| {
            tabs.agent = agent;
            tabs.saved = Some(saved.unwrap_or_default());
        });
        self.changed(window)
    }

    pub(in crate::browser) fn reopen(
        self: &Rc<Self>,
        window: &WebviewWindow,
    ) -> Result<bool, String> {
        let Some(url) = with_ref(&self.tabs, |tabs| tabs.closed.last().cloned()) else {
            return Ok(false);
        };
        self.create(window, tab_session::restore_url(&url).as_ref(), true, false)?;
        with_mut(&self.tabs, |tabs| {
            tabs.closed.pop();
        });
        if self.is_current() {
            self.save(window.app_handle());
        }
        Ok(true)
    }
}

pub(super) fn running(key: &str) -> bool {
    RUNNING_PROFILES.with_borrow(|profiles| profiles.contains(key))
}

/// Switches the visible browser without changing either project's selected tabs.
pub fn select_profile(
    window: &WebviewWindow,
    key: String,
    running_profiles: Option<Vec<String>>,
) -> Result<(), String> {
    if let Some(profiles) = running_profiles {
        let previous = RUNNING_PROFILES.replace(profiles.into_iter().collect());
        // A run can start or settle without a profile switch, including in a parked chat.
        let parked = PARKED.with_borrow(Clone::clone);
        for project in parked.iter().chain(std::iter::once(&current())) {
            if previous.contains(&project.key) != running(&project.key) {
                project.show_active()?;
            }
        }
        super::RESEARCH.with_borrow(|slot| {
            if let Some(browser) = slot {
                browser.refresh_placement()?;
            }
            Ok::<_, String>(())
        })?;
    }
    if current().key == key {
        prune_parked();
        return Ok(());
    }
    let next = PARKED
        .with_borrow_mut(|parked| {
            let index = parked.iter().position(|project| project.key == key)?;
            Some(parked.remove(index))
        })
        .unwrap_or_else(|| Project::new(key));
    let previous = CURRENT.replace(next.clone());
    let keep = {
        let tabs = previous.tabs.borrow();
        !tabs.list.is_empty() || tabs.saved.is_some() || Rc::strong_count(&previous) > 1
    };
    previous.bounds.set(None);
    if keep {
        PARKED.with_borrow_mut(|parked| parked.push(previous.clone()));
    }
    previous.show_active()?;
    drop(previous);
    prune_parked();
    next.changed(window)
}

fn with_ref<T>(tabs: &RefCell<Tabs>, job: impl FnOnce(&Tabs) -> T) -> T {
    job(&tabs.borrow())
}

fn with_mut<T>(tabs: &RefCell<Tabs>, job: impl FnOnce(&mut Tabs) -> T) -> T {
    job(&mut tabs.borrow_mut())
}
