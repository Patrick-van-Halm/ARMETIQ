use std::io::{self, BufRead, Read};

use serde_json::Value;

use crate::{prompt_image, runtime};

// JSON can escape a prompt byte to six bytes; leave room for Pi's event envelope.
const MAX_RECORD: u64 = (prompt_image::MAX_IMAGES * prompt_image::MAX_ENCODED_BYTES
    + 6 * runtime::MAX_PROMPT_BYTES
    + 1024 * 1024) as u64;

pub fn read_records(
    mut reader: impl BufRead,
    mut record: impl FnMut(Value) -> io::Result<()>,
) -> io::Result<()> {
    let mut line = Vec::new();
    loop {
        line.clear();
        let count = reader
            .by_ref()
            .take(MAX_RECORD + 1)
            .read_until(b'\n', &mut line)?;
        if count == 0 {
            return Ok(());
        }
        // Pi serializes the event type first. agent_end repeats all completed messages in
        // the low-level run; the renderer uses message_end and agent_settled instead.
        if line.starts_with(br#"{"type":"agent_end","#) {
            if !line.ends_with(b"\n") {
                reader.skip_until(b'\n')?;
            }
            continue;
        }
        if count as u64 > MAX_RECORD || !line.ends_with(b"\n") {
            return Err(io::Error::other("Incomplete or oversized JSONL record."));
        }
        let value: Value = serde_json::from_slice(&line)?;
        if !value.is_object() {
            return Err(io::Error::other("Expected a JSONL object."));
        }
        record(value)?;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn reads_a_message_with_the_maximum_prompt_size() {
        let image = "a".repeat(prompt_image::MAX_ENCODED_BYTES);
        let mut line = format!(
            "{{\"type\":\"message_start\",\"text\":\"{}\",\"images\":[",
            "\\u0000".repeat(runtime::MAX_PROMPT_BYTES)
        );
        for index in 0..prompt_image::MAX_IMAGES {
            if index != 0 {
                line.push(',');
            }
            line.push('"');
            line.push_str(&image);
            line.push('"');
        }
        line.push_str("]}\n");
        read_records(line.as_bytes(), |record| {
            assert_eq!(
                record["images"].as_array().unwrap().len(),
                prompt_image::MAX_IMAGES
            );
            Ok(())
        })
        .unwrap();
    }

    #[test]
    fn discards_oversized_agent_end_without_losing_next_event() {
        let oversized = format!(
            r#"{{"type":"agent_end","messages":["{}"]}}"#,
            "x".repeat(MAX_RECORD as usize)
        );
        let stream = format!("{oversized}\n{{\"type\":\"agent_settled\"}}\n");
        let mut records = Vec::new();
        read_records(stream.as_bytes(), |record| {
            records.push(record);
            Ok(())
        })
        .unwrap();
        assert_eq!(records, [json!({"type": "agent_settled"})]);
        assert!(
            read_records(
                oversized.replacen("agent_end", "other", 1).as_bytes(),
                |_| Ok(())
            )
            .is_err()
        );
    }
}
