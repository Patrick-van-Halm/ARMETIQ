//! Shows downloads the browser can display (documents, images, media, text); cancels every other download.

use super::super::{public_url, web_url};
use super::Session;
use std::{
    cell::Cell,
    path::PathBuf,
    rc::Rc,
    sync::Once,
    time::{Duration, SystemTime},
};
use tauri::Url;
use webview2_com::{
    BytesReceivedChangedEventHandler, DownloadStartingEventHandler,
    Microsoft::Web::WebView2::Win32::{
        COREWEBVIEW2_DOWNLOAD_STATE, COREWEBVIEW2_DOWNLOAD_STATE_COMPLETED,
        COREWEBVIEW2_DOWNLOAD_STATE_INTERRUPTED, ICoreWebView2, ICoreWebView2_4,
    },
    StateChangedEventHandler, take_pwstr,
};
use windows_core::{HSTRING, Interface, PWSTR};

// Previews are written to the temp folder first, so cap them to stop a page or agent filling the disk.
const MAX_PREVIEW_BYTES: i64 = 2 * 1024 * 1024 * 1024;
const TOO_LARGE: &str = "This file is larger than 2 GB, too large to show in the Browser tab.";

// Extensions Chromium displays itself, keyed by the extension the preview is saved with.
const VIEWABLE: &[(&str, &[&str])] = &[
    ("pdf", &["application/pdf"]),
    ("json", &["application/json", "text/json"]),
    ("png", &["image/png"]),
    ("jpg", &["image/jpeg", "image/pjpeg"]),
    ("gif", &["image/gif"]),
    ("webp", &["image/webp"]),
    ("avif", &["image/avif"]),
    ("bmp", &["image/bmp"]),
    ("ico", &["image/x-icon", "image/vnd.microsoft.icon"]),
    ("mp4", &["video/mp4"]),
    ("webm", &["video/webm", "audio/webm"]),
    ("ogg", &["audio/ogg", "video/ogg", "application/ogg"]),
    ("mp3", &["audio/mpeg", "audio/mp3"]),
    ("wav", &["audio/wav", "audio/x-wav", "audio/wave"]),
    ("m4a", &["audio/mp4", "audio/x-m4a", "audio/aac"]),
    ("flac", &["audio/flac", "audio/x-flac"]),
    ("opus", &["audio/opus"]),
];

// Text formats, plus HTML and SVG, open as plain source: a saved page would run scripts from a local file.
const TEXT_EXTENSIONS: &[&str] = &[
    "txt", "csv", "tsv", "log", "md", "xml", "yaml", "yml", "toml", "ini", "svg", "html", "htm",
    "js", "mjs", "ts", "css", "py", "rs", "sh", "sql", "geojson", "ndjson",
];

fn preview_dir() -> PathBuf {
    std::env::temp_dir().join("armetiq-browser-previews")
}

/// Pages a browser may show: research shows public HTTPS sites; other tabs show any web page, its blobs and previews.
pub(super) fn viewable(url: &Url, research: bool) -> bool {
    if research {
        return public_url(url) && url.scheme() == "https";
    }
    match url.scheme() {
        "blob" => Url::parse(url.path()).is_ok_and(|inner| web_url(&inner)),
        "file" => url
            .to_file_path()
            .is_ok_and(|path| path.parent() == Some(preview_dir().as_path())),
        _ => web_url(url),
    }
}

/// The saved file's extension decides how Chromium shows it, so only display-only types are written.
fn preview_extension(mime: &str, uri: &str) -> Option<&'static str> {
    let mime = mime
        .split(';')
        .next()
        .unwrap_or_default()
        .trim()
        .to_ascii_lowercase();
    if let Some((ext, _)) = VIEWABLE
        .iter()
        .find(|(_, types)| types.contains(&mime.as_str()))
    {
        return Some(ext);
    }
    if mime.ends_with("+json") {
        return Some("json");
    }
    if mime.starts_with("text/") || mime.ends_with("+xml") || mime.ends_with("/xml") {
        return Some("txt");
    }
    if !matches!(
        mime.as_str(),
        "" | "application/octet-stream" | "binary/octet-stream" | "application/x-download"
    ) {
        return None;
    }
    let path = Url::parse(uri).ok()?.path().to_ascii_lowercase();
    let ext = path.rsplit_once('.')?.1;
    let ext = if ext == "jpeg" { "jpg" } else { ext };
    VIEWABLE
        .iter()
        .map(|(known, _)| *known)
        .find(|known| *known == ext)
        .or_else(|| TEXT_EXTENSIONS.contains(&ext).then_some("txt"))
}

fn remove_old_previews() {
    let day = Duration::from_secs(86_400);
    for entry in std::fs::read_dir(preview_dir())
        .into_iter()
        .flatten()
        .flatten()
    {
        let old = entry
            .metadata()
            .and_then(|meta| meta.modified())
            .is_ok_and(|time| {
                SystemTime::now()
                    .duration_since(time)
                    .is_ok_and(|age| age > day)
            });
        if old {
            let _ = std::fs::remove_file(entry.path());
        }
    }
}

pub(super) unsafe fn register(
    core: &ICoreWebView2,
    session: &Rc<Session>,
) -> windows_core::Result<()> {
    static CLEANUP: Once = Once::new();
    CLEANUP.call_once(remove_old_previews);
    let session = session.clone();
    let mut token = 0;
    unsafe {
        core.cast::<ICoreWebView2_4>()?.add_DownloadStarting(
            &DownloadStartingEventHandler::create(Box::new(move |core, args| {
                let (Some(core), Some(args)) = (core, args) else {
                    return Ok(());
                };
                let operation = args.DownloadOperation()?;
                let (mut uri, mut mime, mut size) = (PWSTR::null(), PWSTR::null(), 0);
                operation.Uri(&mut uri)?;
                operation.MimeType(&mut mime)?;
                operation.TotalBytesToReceive(&mut size)?;
                let (uri, mime) = (take_pwstr(uri), take_pwstr(mime));
                let too_large = size > MAX_PREVIEW_BYTES;
                let extension = preview_extension(&mime, &uri)
                    .filter(|_| !session.research && !too_large);
                let target = extension.and_then(|extension| {
                    std::fs::create_dir_all(preview_dir()).ok()?;
                    let path = preview_dir().join(format!("{}.{extension}", uuid::Uuid::new_v4()));
                    Some((Url::from_file_path(&path).ok()?, path))
                });
                let Some((target, path)) = target else {
                    args.SetCancel(true)?;
                    // A link that only downloads leaves the current page in place.
                    let (mut source, mut title) = (PWSTR::null(), PWSTR::null());
                    core.Source(&mut source)?;
                    core.DocumentTitle(&mut title)?;
                    let (source, title) = (take_pwstr(source), take_pwstr(title));
                    let stayed = Url::parse(&source).is_ok_and(|url| session.viewable(&url));
                    session.update(|state| {
                        state.loading = false;
                        if stayed {
                            state.url = source;
                            state.title = title.chars().take(256).collect();
                            state.error = None;
                        } else if too_large && !session.research {
                            state.error = Some(TOO_LARGE.into());
                        } else {
                            state.error = Some(
                                "This link downloads a file the Browser tab can't display. It shows documents, images, audio, video and text, but doesn't save downloads.".into(),
                            );
                        }
                    });
                    return Ok(());
                };
                args.SetResultFilePath(&HSTRING::from(path.as_os_str()))?;
                // Handled hides the download bubble; the finished file opens in this view.
                args.SetHandled(true)?;
                session.update(|state| {
                    state.loading = true;
                    state.error = None;
                });
                // Servers that announce no size are stopped once they pass the cap.
                let oversized = Rc::new(Cell::new(false));
                let stopped = oversized.clone();
                operation.add_BytesReceivedChanged(
                    &BytesReceivedChangedEventHandler::create(Box::new(move |operation, _| {
                        let Some(operation) = operation else {
                            return Ok(());
                        };
                        let mut received = 0;
                        operation.BytesReceived(&mut received)?;
                        if received > MAX_PREVIEW_BYTES && !stopped.replace(true) {
                            operation.Cancel()?;
                        }
                        Ok(())
                    })),
                    &mut 0,
                )?;
                let finished = session.clone();
                operation.add_StateChanged(
                    &StateChangedEventHandler::create(Box::new(move |operation, _| {
                        let Some(operation) = operation else {
                            return Ok(());
                        };
                        let mut state = COREWEBVIEW2_DOWNLOAD_STATE::default();
                        operation.State(&mut state)?;
                        if state == COREWEBVIEW2_DOWNLOAD_STATE_COMPLETED && !oversized.get() {
                            core.Navigate(&HSTRING::from(target.as_str()))?;
                        } else if state == COREWEBVIEW2_DOWNLOAD_STATE_INTERRUPTED {
                            // Don't leave a partial file in the temp folder.
                            let _ = std::fs::remove_file(&path);
                            finished.update(|state| {
                                state.loading = false;
                                state.error = Some(
                                    if oversized.get() { TOO_LARGE } else { "Could not open this file." }
                                        .into(),
                                );
                            });
                        }
                        Ok(())
                    })),
                    &mut 0,
                )
            })),
            &mut token,
        )
    }
}

#[cfg(test)]
mod tests {
    use super::{preview_extension, viewable};
    use tauri::Url;

    #[test]
    fn previews_only_display_types_and_views_only_safe_addresses() {
        assert_eq!(preview_extension("image/png", ""), Some("png"));
        assert_eq!(preview_extension("video/mp4", ""), Some("mp4"));
        assert_eq!(preview_extension("text/html", ""), Some("txt"));
        assert_eq!(preview_extension("image/svg+xml", ""), Some("txt"));
        assert_eq!(
            preview_extension("application/octet-stream", "https://a.example/p.JPEG"),
            Some("jpg")
        );
        assert_eq!(
            preview_extension("application/octet-stream", "https://a.example/notes.md"),
            Some("txt")
        );
        assert_eq!(preview_extension("application/zip", ""), None);
        assert_eq!(preview_extension("application/pdf", ""), Some("pdf"));
        assert_eq!(
            preview_extension("application/problem+json; charset=utf-8", ""),
            Some("json")
        );
        assert_eq!(
            preview_extension("application/octet-stream", "https://a.example/r.PDF?x=1"),
            Some("pdf")
        );
        assert_eq!(
            preview_extension("application/octet-stream", "https://a.example/setup.exe"),
            None
        );
        let blob = Url::parse("blob:https://a.example/0b6e").unwrap();
        assert!(viewable(&blob, false) && !viewable(&blob, true));
        let local = Url::parse("blob:http://127.0.0.1/0b6e").unwrap();
        assert!(viewable(&local, false) && !viewable(&local, true));
        assert!(!viewable(
            &Url::parse("file:///C:/Windows/win.ini").unwrap(),
            false
        ));
        let preview = Url::from_file_path(super::preview_dir().join("a.pdf")).unwrap();
        assert!(viewable(&preview, false) && !viewable(&preview, true));
    }
}
