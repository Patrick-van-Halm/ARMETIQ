use super::browser_error;
use serde::{Deserialize, Serialize};
use std::{io::Write, path::PathBuf};
use tauri::{AppHandle, Url};

pub(super) const MAX_CLOSED: usize = 12;

#[derive(Default, Deserialize, PartialEq, Serialize)]
pub(super) struct TabSession {
    pub urls: Vec<String>,
    pub active: Option<usize>,
    pub agent: Option<usize>,
    #[serde(default)]
    pub dedicated: std::collections::BTreeSet<usize>,
    pub closed: Vec<String>,
}

impl TabSession {
    pub(super) fn push(&mut self, url: &str, active: bool, agent: bool, dedicated: bool) {
        let Some(url) = saved_url(url) else { return };
        let index = self.urls.len();
        if active {
            self.active = Some(index);
        }
        if agent {
            self.agent = Some(index);
        }
        self.urls.push(url);
        if dedicated {
            self.dedicated.insert(index);
        }
    }
}

// Query tokens and fragments should not follow users across launches.
pub(super) fn saved_url(value: &str) -> Option<String> {
    if matches!(value, "" | "about:blank") {
        return Some(String::new());
    }
    let mut url = restore_url(value)?;
    url.set_query(None);
    url.set_fragment(None);
    Some(url.into())
}

pub(super) fn restore_url(value: &str) -> Option<Url> {
    if value.len() > 8192 {
        return None;
    }
    Url::parse(value).ok().filter(|url| {
        super::super::web_url(url)
            && url.host_str().is_some()
            && url.username().is_empty()
            && url.password().is_none()
    })
}

pub(super) fn path(data: &std::path::Path, profile: &str) -> PathBuf {
    data.join("browser-sessions")
        .join(format!("{profile}.json"))
}

pub(super) fn read(app: &AppHandle, profile: &str) -> Result<Option<TabSession>, String> {
    let data = match std::fs::read(path(&crate::app_data(app)?, profile)) {
        Ok(data) => data,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(browser_error(error)),
    };
    serde_json::from_slice(&data)
        .map(Some)
        .map_err(browser_error)
}

pub(super) fn write(app: &AppHandle, profile: &str, session: &TabSession) -> Result<(), String> {
    let target = path(&crate::app_data(app)?, profile);
    let directory = target
        .parent()
        .ok_or("Missing browser session directory.")?;
    std::fs::create_dir_all(directory).map_err(browser_error)?;
    let mut tempfile = tempfile::NamedTempFile::new_in(directory).map_err(browser_error)?;
    serde_json::to_writer(&mut tempfile, session).map_err(browser_error)?;
    tempfile.flush().map_err(browser_error)?;
    tempfile.persist(target).map_err(browser_error)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keeps_agent_tabs_and_selections_when_upgrading_a_user_session() {
        let mut session: TabSession =
            serde_json::from_str(r#"{"urls":["https://example.com/"],"active":0,"closed":[]}"#)
                .unwrap();
        session.push("file:///private", false, false, false);
        session.push("https://example.org/docs", false, true, true);
        let saved: TabSession =
            serde_json::from_value(serde_json::to_value(session).unwrap()).unwrap();
        assert_eq!(
            saved.urls,
            ["https://example.com/", "https://example.org/docs"]
        );
        assert_eq!(saved.dedicated, [1].into());
        assert_eq!((saved.active, saved.agent), (Some(0), Some(1)));
    }

    #[test]
    fn strips_url_secrets_and_keeps_blank_tabs() {
        assert_eq!(
            saved_url("https://example.com/a?token=x#secret").as_deref(),
            Some("https://example.com/a")
        );
        assert_eq!(saved_url("about:blank").as_deref(), Some(""));
        assert_eq!(saved_url("https://user:pass@example.com/"), None);
        assert_eq!(saved_url("file:///download.html"), None);
    }
}
