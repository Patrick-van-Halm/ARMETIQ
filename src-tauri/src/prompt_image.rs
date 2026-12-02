use base64::{Engine, engine::general_purpose::STANDARD};
use serde::Deserialize;

const MAX_ENCODED_BYTES: usize = 4 * 1024 * 1024;
pub const MAX_IMAGES: usize = 8;

pub fn validate_all(images: &[PromptImage]) -> Result<(), String> {
    if images.len() > MAX_IMAGES {
        return Err(format!("Attach no more than {MAX_IMAGES} screenshots."));
    }
    images.iter().try_for_each(PromptImage::validate)
}
const PNG_SIGNATURE: &[u8] = b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR";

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
