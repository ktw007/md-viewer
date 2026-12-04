//! File algorithms shared by desktop shells. This crate never depends on Tauri.
pub mod actor;
pub mod encoding;
pub mod newline;
pub mod save;
pub mod scope;

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{fs::File, io::Read, path::Path, time::UNIX_EPOCH};

pub use encoding::{Confidence, Encoding};
pub use newline::Newline;
pub use save::{SaveOutcome, SaveRequest, save_document};

pub const MAX_FILE_BYTES: u64 = 50 * 1024 * 1024;
pub const LARGE_FILE_BYTES: u64 = 5 * 1024 * 1024;

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum ErrorKind {
    NotFound,
    PermissionDenied,
    Readonly,
    TooLarge,
    NotText,
    InvalidEncoding,
    NonRoundtrip,
    OutOfScope,
    Busy,
    Io,
}

#[derive(Debug, thiserror::Error, Serialize)]
#[error("{kind:?}: {detail}")]
pub struct FileError {
    pub kind: ErrorKind,
    // Native details belong in local diagnostics, never the frontend error payload.
    #[serde(skip)]
    pub detail: String,
}

impl FileError {
    pub fn new(kind: ErrorKind, detail: impl Into<String>) -> Self {
        Self {
            kind,
            detail: detail.into(),
        }
    }
}

impl From<std::io::Error> for FileError {
    fn from(error: std::io::Error) -> Self {
        let kind = match error.kind() {
            std::io::ErrorKind::NotFound => ErrorKind::NotFound,
            std::io::ErrorKind::PermissionDenied => ErrorKind::PermissionDenied,
            std::io::ErrorKind::WouldBlock => ErrorKind::Busy,
            _ => ErrorKind::Io,
        };
        Self::new(kind, error.to_string())
    }
}

pub type Result<T> = std::result::Result<T, FileError>;

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Loaded {
    pub text: String,
    pub encoding: Encoding,
    pub newline: Newline,
    pub hash: String,
    pub size: u64,
    pub readonly: bool,
    pub confidence: Confidence,
    pub lossless: bool,
    pub large_file: bool,
    pub mtime_ms: u64,
}

impl Loaded {
    pub fn metadata_only(&self) -> Self {
        Self {
            text: String::new(),
            encoding: self.encoding.clone(),
            newline: self.newline.clone(),
            hash: self.hash.clone(),
            size: self.size,
            readonly: self.readonly,
            confidence: self.confidence.clone(),
            lossless: self.lossless,
            large_file: self.large_file,
            mtime_ms: self.mtime_ms,
        }
    }
}

pub fn hash_bytes(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}

pub fn read_bytes(path: &Path) -> Result<Vec<u8>> {
    let file = File::open(path)?;
    if file.metadata()?.len() > MAX_FILE_BYTES {
        return Err(FileError::new(ErrorKind::TooLarge, "file exceeds 50 MiB"));
    }
    let mut bytes = Vec::new();
    file.take(MAX_FILE_BYTES + 1).read_to_end(&mut bytes)?;
    if bytes.len() as u64 > MAX_FILE_BYTES {
        return Err(FileError::new(
            ErrorKind::TooLarge,
            "file grew beyond 50 MiB",
        ));
    }
    Ok(bytes)
}

pub fn load_document(path: &Path) -> Result<Loaded> {
    load_with_encoding(path, None)
}

pub fn load_with_encoding(path: &Path, override_encoding: Option<Encoding>) -> Result<Loaded> {
    let bytes = read_bytes(path)?;
    let metadata = std::fs::metadata(path)?;
    let (decoded, encoding, confidence) = encoding::decode(&bytes, override_encoding)?;
    if decoded.contains('\0') {
        return Err(FileError::new(
            ErrorKind::NotText,
            "decoded text contains U+0000",
        ));
    }
    // Noncanonical legacy mappings must never silently change untouched bytes.
    let lossless = encoding::encode(&decoded, &encoding).is_ok_and(|roundtrip| roundtrip == bytes);
    let (text, newline) = newline::normalize(&decoded);
    Ok(Loaded {
        text,
        encoding,
        newline,
        hash: hash_bytes(&bytes),
        size: bytes.len() as u64,
        readonly: metadata.permissions().readonly() || !lossless,
        confidence,
        lossless,
        large_file: bytes.len() as u64 > LARGE_FILE_BYTES,
        mtime_ms: metadata
            .modified()?
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_millis() as u64,
    })
}
