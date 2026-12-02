use std::{
    fs::File,
    io::{Read, Seek, SeekFrom},
    path::Path,
};

use serde_json::Value;

const MAX_RECORD_BYTES: usize = 8 * 1024 * 1024;

fn message_time(line: &mut [u8]) -> Option<u64> {
    line.reverse();
    let entry: Value = serde_json::from_slice(line).ok()?;
    let message = &entry["message"];
    if entry["type"] != "message" || !matches!(message["role"].as_str(), Some("user" | "assistant"))
    {
        return None;
    }
    let content = &message["content"];
    let has_text = content.as_str().is_some_and(|text| !text.is_empty())
        || content.as_array().is_some_and(|blocks| {
            blocks.iter().any(|block| {
                block["type"] == "text"
                    && block["text"].as_str().is_some_and(|text| !text.is_empty())
            })
        });
    has_text
        .then(|| message["timestamp"].as_u64())
        .flatten()
        .filter(|time| (1..=8_640_000_000_000_000).contains(time))
}

pub fn last_message_at(path: &Path) -> Option<u64> {
    let mut file = File::open(path).ok()?;
    let mut cursor = file.seek(SeekFrom::End(0)).ok()?;
    let mut chunk = [0; 8192];
    let mut line = Vec::new();
    // Walk backward so listing sessions doesn't reread every transcript on each update.
    while cursor > 0 {
        let count = cursor.min(chunk.len() as u64) as usize;
        cursor -= count as u64;
        file.seek(SeekFrom::Start(cursor)).ok()?;
        file.read_exact(&mut chunk[..count]).ok()?;
        for &byte in chunk[..count].iter().rev() {
            if byte == b'\n' {
                if !line.is_empty()
                    && line.len() <= MAX_RECORD_BYTES
                    && let Some(timestamp) = message_time(&mut line)
                {
                    return Some(timestamp);
                }
                line.clear();
            } else if line.len() <= MAX_RECORD_BYTES {
                line.push(byte);
            }
        }
    }
    (line.len() <= MAX_RECORD_BYTES)
        .then(|| message_time(&mut line))
        .flatten()
}
