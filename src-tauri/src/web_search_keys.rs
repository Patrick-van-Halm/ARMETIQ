//! Bring-your-own-key web search settings, stored in the system credential store.

use std::collections::BTreeMap;

const PROVIDERS: [&str; 5] = ["brave", "exa", "tavily", "firecrawl", "searxng"];
const UNAVAILABLE: &str = "Could not open the system credential store.";

#[cfg(any(windows, target_os = "macos", target_os = "linux"))]
fn entry(provider: &str) -> Result<keyring::Entry, String> {
    keyring::Entry::new("ARMETIQ Web Search", provider).map_err(|_| UNAVAILABLE.into())
}

#[cfg(any(windows, target_os = "macos", target_os = "linux"))]
fn load(provider: &str) -> Result<Option<String>, String> {
    match entry(provider)?.get_password() {
        Ok(value) => Ok(Some(value)),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(_) => Err("Could not read saved web search keys. Unlock the system credential store and try again.".into()),
    }
}

#[cfg(not(any(windows, target_os = "macos", target_os = "linux")))]
fn load(_: &str) -> Result<Option<String>, String> {
    Err(UNAVAILABLE.into())
}

/// Saved keys as JSON for the Pi engine; unreadable entries are skipped so sessions still start.
pub fn env_value() -> String {
    let keys: BTreeMap<_, _> = PROVIDERS
        .into_iter()
        .filter_map(|provider| Some((provider, load(provider).ok()??)))
        .collect();
    serde_json::to_string(&keys).unwrap_or_else(|_| "{}".into())
}

fn validate(provider: &str, value: &str) -> Result<(), String> {
    if value.is_empty() || value.len() > 512 || value.chars().any(char::is_whitespace) {
        return Err("Paste a single value of up to 512 characters with no spaces.".into());
    }
    if provider == "searxng" {
        let Some(host) = value
            .strip_prefix("https://")
            .or_else(|| value.strip_prefix("http://"))
        else {
            return Err("Enter a SearXNG address that starts with http:// or https://.".into());
        };
        if host.is_empty() || host.starts_with('/') {
            return Err("Enter a SearXNG address with a host name.".into());
        }
    }
    Ok(())
}

/// Provider IDs with a saved key or address. Values never leave the backend.
#[tauri::command]
pub fn web_search_settings() -> Result<Vec<&'static str>, String> {
    PROVIDERS
        .into_iter()
        .filter_map(|provider| load(provider).map(|v| v.map(|_| provider)).transpose())
        .collect()
}

#[tauri::command]
pub fn save_web_search_key(
    app: tauri::AppHandle,
    provider: String,
    value: Option<String>,
) -> Result<(), String> {
    save(provider, value)?;
    // Engines read keys at startup, so the pre-started session needs a restart.
    crate::session_pool::reset(&app);
    Ok(())
}

fn save(provider: String, value: Option<String>) -> Result<(), String> {
    if !PROVIDERS.contains(&provider.as_str()) {
        return Err("Unknown web search provider.".into());
    }
    #[cfg(any(windows, target_os = "macos", target_os = "linux"))]
    {
        let entry = entry(&provider)?;
        match value.as_deref().map(str::trim) {
            Some(value) => {
                validate(&provider, value)?;
                entry.set_password(value).map_err(|_| {
                    "Could not save the key. Unlock the system credential store and try again."
                        .into()
                })
            }
            None => match entry.delete_credential() {
                Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
                Err(_) => Err(
                    "Could not remove the key. Unlock the system credential store and try again."
                        .into(),
                ),
            },
        }
    }
    #[cfg(not(any(windows, target_os = "macos", target_os = "linux")))]
    {
        let _ = (value, validate);
        Err(UNAVAILABLE.into())
    }
}

#[cfg(test)]
mod tests {
    use super::validate;

    #[test]
    fn validates_keys_and_addresses() {
        assert!(validate("brave", "BSA-123").is_ok());
        assert!(validate("brave", "has space").is_err());
        assert!(validate("brave", "").is_err());
        assert!(validate("searxng", "http://localhost:8080").is_ok());
        assert!(validate("searxng", "localhost:8080").is_err());
        assert!(validate("searxng", "https://").is_err());
    }
}
