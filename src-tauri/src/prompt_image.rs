use base64::{Engine, engine::general_purpose::STANDARD};
use serde::Deserialize;

pub(crate) const MAX_ENCODED_BYTES: usize = 4 * 1024 * 1024;
pub const MAX_IMAGES: usize = 8;

pub fn validate_all(images: &[PromptImage]) -> Result<(), String> {
    if images.len() > MAX_IMAGES {
        return Err(format!("Attach no more than {MAX_IMAGES} screenshots."));
    }
    images.iter().try_for_each(PromptImage::validate)
}
const PNG_SIGNATURE: &[u8] = b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR";
const MAX_SHOWN_BYTES: u64 = 16 * 1024 * 1024;

/// Reads a local PNG or JPEG that an agent reply shows, as a data URL for the transcript.
#[tauri::command(async)]
pub fn read_chat_image(path: String) -> Result<String, String> {
    let unavailable = || "This image is unavailable.".to_owned();
    let path = std::path::Path::new(&path);
    if !path.is_absolute() {
        return Err(unavailable());
    }
    let size = std::fs::metadata(path).map_err(|_| unavailable())?;
    if !size.is_file() || size.len() > MAX_SHOWN_BYTES {
        return Err(unavailable());
    }
    let bytes = std::fs::read(path).map_err(|_| unavailable())?;
    let mime_type = if bytes.starts_with(PNG_SIGNATURE) {
        "image/png"
    } else if bytes.starts_with(b"\xff\xd8\xff") {
        "image/jpeg"
    } else {
        return Err("Only PNG and JPEG images can be shown.".into());
    };
    Ok(format!(
        "data:{mime_type};base64,{}",
        STANDARD.encode(bytes)
    ))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PromptImage {
    data: String,
    mime_type: String,
}

impl PromptImage {
    pub fn validate(&self) -> Result<(), String> {
        if self.data.len() > MAX_ENCODED_BYTES {
            return Err("The screenshot must be no larger than 4 MiB when encoded.".into());
        }
        let invalid = || "Attach a valid PNG or JPEG screenshot.".to_owned();
        if !matches!(self.mime_type.as_str(), "image/png" | "image/jpeg") {
            return Err(invalid());
        }
        let bytes = STANDARD.decode(&self.data).map_err(|_| invalid())?;
        let valid = match self.mime_type.as_str() {
            "image/png" => {
                bytes.len() >= 45
                    && bytes.starts_with(PNG_SIGNATURE)
                    && bytes.ends_with(b"\0\0\0\0IEND\xaeB`\x82")
            }
            "image/jpeg" => bytes.starts_with(b"\xff\xd8\xff") && bytes.ends_with(b"\xff\xd9"),
            _ => false,
        };
        if !valid {
            return Err(invalid());
        }
        Ok(())
    }

    pub fn rpc_content(&self) -> serde_json::Value {
        serde_json::json!({"type": "image", "data": self.data, "mimeType": self.mime_type})
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_png_but_rejects_mislabeled_invalid_and_oversized_input() {
        let data = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aQ3sAAAAASUVORK5CYII=";
        let mut image = PromptImage {
            data: data.into(),
            mime_type: "image/png".into(),
        };
        assert!(image.validate().is_ok());
        image.mime_type = "image/jpeg".into();
        assert!(image.validate().is_err());
        image.data = "data:image/jpeg;base64,AAAA".into();
        assert!(image.validate().is_err());
        image.data = "A".repeat(MAX_ENCODED_BYTES + 1);
        assert!(image.validate().unwrap_err().contains("4 MiB"));
    }
}
