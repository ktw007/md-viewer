use crate::{
    Encoding, ErrorKind, FileError, MAX_FILE_BYTES, Newline, Result, encoding, hash_bytes,
    load_document, load_with_encoding, newline, read_bytes, scope::canonical_target,
};
use serde::{Deserialize, Serialize};
use std::{
    fs::{self, File, Metadata},
    io::Write,
    path::Path,
    time::UNIX_EPOCH,
};

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveRequest {
    pub text: String,
    pub base_hash: String,
    pub force: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "kebab-case",
    rename_all_fields = "camelCase"
)]
pub enum SaveOutcome {
    Saved {
        hash: String,
        mtime_ms: u64,
        newline_normalized: bool,
        atomic: bool,
        durability_confirmed: bool,
    },
    Conflict {
        disk_text: String,
        disk_hash: String,
        encoding: Encoding,
        newline: Newline,
    },
    Unrepresentable {
        first_char: char,
        position: usize,
    },
}

fn disk_hash(path: &Path) -> Result<Option<String>> {
    match read_bytes(path) {
        Ok(bytes) => Ok(Some(hash_bytes(&bytes))),
        Err(error) if error.kind == ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error),
    }
}

fn conflict(path: &Path) -> Result<SaveOutcome> {
    let loaded = load_document(path)?;
    Ok(SaveOutcome::Conflict {
        disk_text: loaded.text,
        disk_hash: loaded.hash,
        encoding: loaded.encoding,
        newline: loaded.newline,
    })
}

pub fn save_document(
    path: &Path,
    encoding: &Encoding,
    newline: &Newline,
    request: &SaveRequest,
    recovery_dir: &Path,
) -> Result<SaveOutcome> {
    if request.text.contains('\0') {
        return Err(FileError::new(ErrorKind::NotText, "buffer contains U+0000"));
    }
    // The editor contract is LF-only; silently accepting CR would double CRLF on write.
    if request.text.contains('\r') {
        return Err(FileError::new(ErrorKind::NotText, "buffer must use LF"));
    }
    if request.text.len() as u64 > MAX_FILE_BYTES {
        return Err(FileError::new(ErrorKind::TooLarge, "buffer exceeds 50 MiB"));
    }
    let path = canonical_target(path)?;
    let observed_hash = disk_hash(&path)?;
    if observed_hash
        .as_ref()
        .is_some_and(|hash| *hash != request.base_hash)
        && !request.force
    {
        return conflict(&path);
    }
    let metadata = match fs::metadata(&path) {
        Ok(metadata) => {
            if metadata.permissions().readonly() {
                return Err(FileError::new(ErrorKind::Readonly, "readonly target"));
            }
            if !load_with_encoding(&path, Some(encoding.clone()))?.lossless {
                return Err(FileError::new(
                    ErrorKind::NonRoundtrip,
                    "noncanonical encoding would change untouched bytes",
                ));
            }
            Some(metadata)
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => None,
        Err(error) => return Err(error.into()),
    };
    let restored = newline::restore(&request.text, newline);
    let bytes = match encoding::encode(&restored, encoding) {
        Ok(bytes) => bytes,
        Err(error) => {
            let error = encoding::encode(&request.text, encoding)
                .err()
                .unwrap_or(error);
            return Ok(SaveOutcome::Unrepresentable {
                first_char: error.first_char,
                position: error.position,
            });
        }
    };
    if bytes.len() as u64 > MAX_FILE_BYTES {
        return Err(FileError::new(
            ErrorKind::TooLarge,
            "encoded output exceeds 50 MiB",
        ));
    }
    // Check again after encoding / writing the temporary file, immediately before replacement.
    let verify = || -> Result<bool> { Ok(disk_hash(&path)? == observed_hash) };
    let linked = match metadata.as_ref() {
        Some(metadata) => has_hard_links(&path, metadata)?,
        None => false,
    };
    let (atomic, durability_confirmed) = if linked {
        if !verify()? {
            return conflict(&path);
        }
        overwrite_with_recovery(&path, &bytes, recovery_dir)?;
        (false, true)
    } else {
        match atomic_write(&path, &bytes, metadata.as_ref(), verify, sync_directory) {
            Ok(Commit::Saved { durable }) => (true, durable),
            Ok(Commit::Conflict) => return conflict(&path),
            Err(error) if error.kind == ErrorKind::PermissionDenied && metadata.is_some() => {
                if !verify()? {
                    return conflict(&path);
                }
                overwrite_with_recovery(&path, &bytes, recovery_dir)?;
                (false, true)
            }
            Err(error) => return Err(error),
        }
    };
    // The content is already committed. A metadata-read failure must not masquerade
    // as a failed save; zero denotes an unavailable modification time.
    let mtime_ms = fs::metadata(&path)
        .and_then(|metadata| metadata.modified())
        .ok()
        .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
        .map_or(0, |duration| duration.as_millis() as u64);
    Ok(SaveOutcome::Saved {
        hash: hash_bytes(&bytes),
        mtime_ms,
        newline_normalized: matches!(newline, Newline::Mixed { .. }),
        atomic,
        durability_confirmed,
    })
}

enum Commit {
    Conflict,
    Saved { durable: bool },
}

fn atomic_write(
    path: &Path,
    bytes: &[u8],
    metadata: Option<&Metadata>,
    before_replace: impl FnOnce() -> Result<bool>,
    after_replace: impl FnOnce(&Path) -> std::io::Result<()>,
) -> Result<Commit> {
    let parent = path
        .parent()
        .ok_or_else(|| FileError::new(ErrorKind::Io, "no target parent"))?;
    let mut temp = tempfile::Builder::new()
        .prefix(".md-viewer-")
        .suffix(".tmp")
        .tempfile_in(parent)?;
    temp.write_all(bytes)?;
    temp.flush()?;
    if let Some(metadata) = metadata {
        copy_attributes(temp.path(), metadata)?;
    }
    temp.as_file().sync_all()?;
    let (file, temp_path) = temp.into_parts();
    drop(file); // ReplaceFileW needs the temporary handle closed.
    if !before_replace()? {
        return Ok(Commit::Conflict);
    }
    replace_file(&temp_path, path, metadata.is_some())?;
    let durable = after_replace(parent).is_ok();
    // TempPath cleans itself on every failure; after rename its former path no longer exists.
    Ok(Commit::Saved { durable })
}

#[cfg(unix)]
fn sync_directory(parent: &Path) -> std::io::Result<()> {
    File::open(parent)?.sync_all()
}

#[cfg(not(unix))]
fn sync_directory(_: &Path) -> std::io::Result<()> {
    Ok(())
}

fn overwrite_with_recovery(path: &Path, bytes: &[u8], recovery_dir: &Path) -> Result<()> {
    fs::create_dir_all(recovery_dir)?;
    let mut recovery = tempfile::Builder::new()
        .prefix("recovery-")
        .suffix(".md")
        .tempfile_in(recovery_dir)?;
    recovery.write_all(bytes)?;
    recovery.as_file().sync_all()?;
    let (file, recovery_path) = recovery
        .keep()
        .map_err(|error| FileError::from(error.error))?;
    drop(file);
    // The durable recovery is deliberately retained if any in-place operation fails.
    let mut target = File::options().write(true).open(path)?;
    target.set_len(0)?;
    target.write_all(bytes)?;
    target.sync_all()?;
    // Cleanup failure leaves a useful recovery copy, while the saved file is valid.
    let _ = fs::remove_file(recovery_path);
    Ok(())
}

#[cfg(unix)]
fn has_hard_links(_: &Path, metadata: &Metadata) -> Result<bool> {
    use std::os::unix::fs::MetadataExt;
    Ok(metadata.nlink() > 1)
}

#[cfg(windows)]
fn has_hard_links(path: &Path, _: &Metadata) -> Result<bool> {
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::Storage::FileSystem::{
        BY_HANDLE_FILE_INFORMATION, GetFileInformationByHandle,
    };
    let file = File::open(path)?;
    let mut info: BY_HANDLE_FILE_INFORMATION = unsafe { std::mem::zeroed() };
    if unsafe { GetFileInformationByHandle(file.as_raw_handle(), &mut info) } == 0 {
        return Err(std::io::Error::last_os_error().into());
    }
    Ok(info.nNumberOfLinks > 1)
}

#[cfg(not(any(unix, windows)))]
fn has_hard_links(_: &Path, _: &Metadata) -> Result<bool> {
    Ok(false)
}

#[cfg(not(windows))]
fn copy_attributes(path: &Path, metadata: &Metadata) -> Result<()> {
    Ok(fs::set_permissions(path, metadata.permissions())?)
}

#[cfg(windows)]
fn copy_attributes(path: &Path, metadata: &Metadata) -> Result<()> {
    use std::os::windows::{ffi::OsStrExt, fs::MetadataExt};
    use windows_sys::Win32::Storage::FileSystem::*;
    let attributes = metadata.file_attributes()
        & (FILE_ATTRIBUTE_ARCHIVE
            | FILE_ATTRIBUTE_HIDDEN
            | FILE_ATTRIBUTE_SYSTEM
            | FILE_ATTRIBUTE_NOT_CONTENT_INDEXED);
    let attributes = if attributes == 0 {
        FILE_ATTRIBUTE_NORMAL
    } else {
        attributes
    };
    let wide: Vec<u16> = path.as_os_str().encode_wide().chain(Some(0)).collect();
    if unsafe { SetFileAttributesW(wide.as_ptr(), attributes) } == 0 {
        return Err(std::io::Error::last_os_error().into());
    }
    Ok(())
}

#[cfg(not(windows))]
fn replace_file(temp: &Path, path: &Path, _: bool) -> Result<()> {
    Ok(fs::rename(temp, path)?)
}

#[cfg(windows)]
fn replace_file(temp: &Path, path: &Path, exists: bool) -> Result<()> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Storage::FileSystem::{
        MOVEFILE_WRITE_THROUGH, MoveFileExW, ReplaceFileW,
    };
    let temp: Vec<u16> = temp.as_os_str().encode_wide().chain(Some(0)).collect();
    let path: Vec<u16> = path.as_os_str().encode_wide().chain(Some(0)).collect();
    let success = unsafe {
        if exists {
            ReplaceFileW(
                path.as_ptr(),
                temp.as_ptr(),
                std::ptr::null(),
                0,
                std::ptr::null(),
                std::ptr::null(),
            )
        } else {
            MoveFileExW(temp.as_ptr(), path.as_ptr(), MOVEFILE_WRITE_THROUGH)
        }
    };
    if success == 0 {
        return Err(std::io::Error::last_os_error().into());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn failure_before_replace_keeps_original_and_removes_temp() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("note.md");
        fs::write(&path, b"original").unwrap();
        let metadata = fs::metadata(&path).unwrap();
        let result = atomic_write(
            &path,
            b"changed",
            Some(&metadata),
            || Err(FileError::new(ErrorKind::Io, "injected failure")),
            sync_directory,
        );
        assert!(result.is_err());
        assert_eq!(fs::read(&path).unwrap(), b"original");
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 1);
    }

    #[test]
    fn late_external_change_is_not_overwritten() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("note.md");
        fs::write(&path, b"base").unwrap();
        let metadata = fs::metadata(&path).unwrap();
        assert!(matches!(
            atomic_write(
                &path,
                b"mine",
                Some(&metadata),
                || {
                    fs::write(&path, b"theirs")?;
                    Ok(false)
                },
                sync_directory
            )
            .unwrap(),
            Commit::Conflict
        ));
        assert_eq!(fs::read(&path).unwrap(), b"theirs");
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 1);
    }

    #[test]
    fn directory_sync_failure_reports_committed_content_without_false_failure() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("note.md");
        fs::write(&path, b"original").unwrap();
        let metadata = fs::metadata(&path).unwrap();
        let outcome = atomic_write(
            &path,
            b"changed",
            Some(&metadata),
            || Ok(true),
            |_| Err(std::io::Error::other("injected directory sync failure")),
        )
        .unwrap();
        assert!(matches!(outcome, Commit::Saved { durable: false }));
        assert_eq!(fs::read(&path).unwrap(), b"changed");
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 1);
    }
}
