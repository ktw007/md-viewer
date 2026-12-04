use crate::{ErrorKind, FileError, Result};
use std::{
    collections::HashSet,
    path::{Component, Path, PathBuf},
};

#[derive(Default)]
pub struct AccessScope {
    files: HashSet<PathBuf>,
    folders: HashSet<PathBuf>,
    asset_folders: HashSet<PathBuf>,
}

pub fn canonical_target(path: &Path) -> Result<PathBuf> {
    if std::fs::symlink_metadata(path).is_ok_and(|metadata| metadata.file_type().is_symlink()) {
        return Ok(std::fs::canonicalize(path)?);
    }
    if path.exists() {
        return Ok(std::fs::canonicalize(path)?);
    }
    let parent = path
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or(Path::new("."));
    let name = path
        .file_name()
        .ok_or_else(|| FileError::new(ErrorKind::OutOfScope, "missing filename"))?;
    Ok(std::fs::canonicalize(parent)?.join(name))
}

impl AccessScope {
    /// Only the native shell can call grants, following a dialog, drop, or launch argument.
    pub fn grant_file(&mut self, path: &Path) -> Result<PathBuf> {
        let path = canonical_target(path)?;
        if let Some(parent) = path.parent() {
            self.asset_folders.insert(parent.to_owned());
        }
        self.files.insert(path.clone());
        Ok(path)
    }

    pub fn grant_folder(&mut self, path: &Path) -> Result<PathBuf> {
        let path = std::fs::canonicalize(path)?;
        if !path.is_dir() {
            return Err(FileError::new(ErrorKind::OutOfScope, "not a directory"));
        }
        self.folders.insert(path.clone());
        Ok(path)
    }

    pub fn check_document(&self, path: &Path) -> Result<PathBuf> {
        let path = canonical_target(path)?;
        if self.files.contains(&path) || self.folders.iter().any(|root| path.starts_with(root)) {
            Ok(path)
        } else {
            Err(FileError::new(
                ErrorKind::OutOfScope,
                "document was not explicitly opened",
            ))
        }
    }

    pub fn resolve_asset(&self, document: &Path, relative: &str) -> Result<PathBuf> {
        let relative = Path::new(relative);
        if relative
            .components()
            .any(|component| matches!(component, Component::RootDir | Component::Prefix(_)))
        {
            return Err(FileError::new(ErrorKind::OutOfScope, "absolute asset path"));
        }
        let parent = document
            .parent()
            .ok_or_else(|| FileError::new(ErrorKind::OutOfScope, "document has no parent"))?;
        let path = std::fs::canonicalize(parent.join(relative))?;
        if self
            .folders
            .iter()
            .chain(self.asset_folders.iter())
            .any(|root| path.starts_with(root))
        {
            Ok(path)
        } else {
            Err(FileError::new(
                ErrorKind::OutOfScope,
                "asset escaped its granted directory",
            ))
        }
    }
}
