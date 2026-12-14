//! ARMETIQ chats are scoped to the calling engine's checkout, not a model-supplied path.
use std::{fs, path::Path};

use crate::session_store::{load_sessions, session_exists, session_is_archived, valid_id};
use serde_json::{Value, json};

pub(crate) fn call(current: Option<&Path>, name: &str, args: Value) -> Result<Value, String> {
    let current = current.ok_or("Open a workspace to manage chats.")?;
    let storage = current.parent().ok_or("Missing chat storage.")?;
    match name {
        "session_list" => {
            let include_archived = args["includeArchived"].as_bool().unwrap_or(false);
            let offset = args["offset"].as_u64().unwrap_or(0) as usize;
            let mut rows = load_sessions(storage)?
                .into_iter()
                .filter(|s| !s.empty && (include_archived || !s.archived))
                .skip(offset);
            let sessions: Vec<_> = rows.by_ref().take(15).map(|s| json!({
                "id": s.id, "title": s.title, "updatedAt": s.updated_at, "archived": s.archived,
            })).collect();
            let next = rows.next().map(|_| offset + sessions.len());
            Ok(json!({"sessions": sessions, "nextOffset": next}))
        }
        "session_create" => {
            let title =
                crate::conversation_history::checked_title(args["title"].as_str().unwrap_or(""))?;
            let id = uuid::Uuid::new_v4().to_string();
            let dir = storage.join(&id);
            fs::create_dir(&dir).map_err(|error| error.to_string())?;
            // title.txt keeps a new chat visible; manual-title.txt survives auto-naming.
            if let Err(error) = fs::write(dir.join("title.txt"), title)
                .and_then(|()| fs::write(dir.join("manual-title.txt"), title))
            {
                let _ = fs::remove_file(dir.join("title.txt"));
                let _ = fs::remove_dir(&dir);
                return Err(error.to_string());
            }
            Ok(json!({"id": id, "title": title}))
        }
        "session_rename" => {
            let id = match args["id"].as_str() {
                Some("current") => current.file_name().and_then(|s| s.to_str()),
                other => other,
            }
            .filter(|id| valid_id(id))
            .ok_or("Invalid chat ID.")?;
            let dir = storage.join(id);
            if !session_exists(&dir) || session_is_archived(&dir)? {
                return Err("Chat not found or archived.".into());
            }
            let title =
                crate::conversation_history::checked_title(args["name"].as_str().unwrap_or(""))?;
            crate::conversation_history::write_title(&dir, title)?;
            Ok(json!({"id": id, "title": title}))
        }
        _ => Err("Unknown chat operation.".into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn chat_changes_stay_in_the_calling_checkout() {
        let data = tempfile::tempdir().unwrap();
        let current = data.path().join(uuid::Uuid::new_v4().to_string());
        let run = |op, args| call(Some(&current), op, args);
        let created = run("session_create", json!({"title":" Plan "})).unwrap();
        let id = &created["id"];
        let dir = data.path().join(id.as_str().unwrap());
        assert_eq!(fs::read_to_string(dir.join("title.txt")).unwrap(), "Plan");
        run("session_rename", json!({"id":id,"name":"Better"})).unwrap();
        assert_eq!(
            run("session_list", json!({})).unwrap()["sessions"][0]["title"],
            "Better"
        );
        assert!(run("session_rename", json!({"id":"../x","name":"Unsafe"})).is_err());
        assert!(run("session_create", json!({"title":"a\nb"})).is_err());
        crate::session_store::archive_session(&dir).unwrap();
        assert!(run("session_rename", json!({"id":id,"name":"Nope"})).is_err());
        assert_eq!(
            run("session_list", json!({})).unwrap()["sessions"],
            json!([])
        );
    }
}
