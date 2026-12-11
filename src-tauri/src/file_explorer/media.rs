//! Images, audio, video and PDFs the webview can show, sniffed from a file's first bytes.

use std::path::PathBuf;

use tauri::{State, ipc::Response};

use crate::{Host, run_blocking};

/// Largest media file the viewer loads into memory.
pub(super) const LIMIT: u64 = 100 * 1024 * 1024;

pub(super) fn mime(bytes: &[u8]) -> Option<&'static str> {
    const SIGNATURES: &[(&[u8], &str)] = &[
        (b"\x89PNG\r\n\x1a\n", "image/png"),
        (b"\xff\xd8\xff", "image/jpeg"),
        (b"GIF87a", "image/gif"),
        (b"GIF89a", "image/gif"),
        (b"\0\0\x01\0", "image/x-icon"),
        (b"%PDF-", "application/pdf"),
        (b"\x1a\x45\xdf\xa3", "video/webm"),
        (b"OggS", "audio/ogg"),
        (b"fLaC", "audio/flac"),
        (b"ID3", "audio/mpeg"),
        (b"\xff\xfb", "audio/mpeg"),
        (b"\xff\xf3", "audio/mpeg"),
        (b"\xff\xf2", "audio/mpeg"),
    ];
    let tag = |start: usize| bytes.get(start..start + 4);
    if bytes.starts_with(b"RIFF") {
        return match tag(8) {
            Some(b"WEBP") => Some("image/webp"),
            Some(b"WAVE") => Some("audio/wav"),
            _ => None,
        };
    }
    // ISO media: MP4, MOV, M4A, AVIF and HEIC share the `ftyp` box; its brand tells them apart.
    if tag(4) == Some(b"ftyp") {
        return match tag(8) {
            Some(b"M4A ") => Some("audio/mp4"),
            Some(b"avif" | b"avis") => Some("image/avif"),
            Some(b"heic" | b"heix" | b"mif1" | b"msf1" | b"hevc") => None,
            _ => Some("video/mp4"),
        };
    }
    // BMP's reserved header bytes are zero, which keeps text starting with "BM" out.
    if bytes.len() >= 14 && bytes.starts_with(b"BM") && bytes[6..10] == [0; 4] {
        return Some("image/bmp");
    }
    SIGNATURES
        .iter()
        .find(|(signature, _)| bytes.starts_with(signature))
        .map(|(_, mime)| *mime)
}

/// The raw bytes of a previewable media file, sent as binary IPC rather than JSON.
#[tauri::command]
pub async fn read_workspace_media(
    host: State<'_, Host>,
    workspace_root: PathBuf,
    path: String,
) -> Result<Response, String> {
    let host = host.inner().clone();
    run_blocking(move || {
        let (root, rest) = super::locate(&super::selected(&host, &workspace_root)?, &path)?;
        let (bytes, size) = super::read_prefix(&root, &rest, LIMIT)?;
        if size > LIMIT || mime(&bytes).is_none() {
            return Err("This file can't be previewed.".into());
        }
        Ok(Response::new(bytes))
    })
    .await
}

#[test]
fn sniffs_media_formats() {
    let ftyp = |brand: &[u8]| [b"\0\0\0\x20ftyp".as_slice(), brand].concat();
    assert_eq!(mime(&ftyp(b"isom")), Some("video/mp4"));
    assert_eq!(mime(&ftyp(b"M4A ")), Some("audio/mp4"));
    assert_eq!(mime(&ftyp(b"heic")), None);
    assert_eq!(mime(b"RIFF\0\0\0\0WAVEfmt "), Some("audio/wav"));
    assert_eq!(mime(b"RIFF\0\0\0\0AVI LIST"), None);
    assert_eq!(mime(b"%PDF-1.7"), Some("application/pdf"));
    assert_eq!(mime(b"BMW is a car brand"), None);
}
