//! M0 uses one blocking worker per document. The queue is the ordering boundary;
//! an async executor can replace the worker later without changing the protocol.
use crate::{
    ErrorKind, FileError, Loaded, Result, SaveOutcome, SaveRequest, load_document, save_document,
};
use notify::{Event, EventKind, RecursiveMode, Watcher};
use std::{
    path::{Path, PathBuf},
    sync::{Arc, Mutex, mpsc},
    thread::{self, JoinHandle},
    time::{Duration, Instant},
};

pub enum DiskEvent {
    Changed(Loaded),
    Removed,
}
enum Job {
    Read(mpsc::Sender<Result<Loaded>>),
    Save(SaveRequest, mpsc::Sender<Result<SaveOutcome>>),
    Inspect,
    WatchTick,
    Stop,
}

struct Inner {
    sender: mpsc::Sender<Job>,
    worker: Mutex<Option<JoinHandle<()>>>,
}
impl Drop for Inner {
    fn drop(&mut self) {
        let _ = self.sender.send(Job::Stop);
        if let Ok(worker) = self.worker.get_mut()
            && let Some(worker) = worker.take()
        {
            let _ = worker.join();
        }
    }
}

#[derive(Clone)]
pub struct DocumentActor(Arc<Inner>);

impl DocumentActor {
    pub fn open(
        path: &Path,
        recovery_dir: &Path,
        on_disk: impl Fn(DiskEvent) + Send + 'static,
    ) -> Result<(Self, Loaded)> {
        let path = std::fs::canonicalize(path)?;
        let recovery_dir = recovery_dir.to_owned();
        let loaded = load_document(&path)?;
        let mut metadata = loaded.metadata_only();
        let (sender, receiver) = mpsc::channel();
        let watch_sender = sender.clone();
        let name = path.file_name().map(|name| name.to_owned());
        let mut watcher = notify::recommended_watcher(move |event: notify::Result<Event>| {
            if let Ok(event) = event
                && !matches!(event.kind, EventKind::Access(_))
                && event
                    .paths
                    .iter()
                    .any(|path| path.file_name() == name.as_deref())
            {
                let _ = watch_sender.send(Job::WatchTick);
            }
        })
        .map_err(|error| FileError::new(ErrorKind::Io, error.to_string()))?;
        let parent = path
            .parent()
            .ok_or_else(|| FileError::new(ErrorKind::Io, "document has no parent directory"))?;
        watcher
            .watch(parent, RecursiveMode::NonRecursive)
            .map_err(|error| FileError::new(ErrorKind::Io, error.to_string()))?;
        let worker = thread::Builder::new()
            .name("markdown-document".into())
            .spawn(move || {
                let _watcher = watcher;
                let mut deadline: Option<Instant> = None;
                let mut removed = false;
                loop {
                    let timeout = deadline.map_or(Duration::from_secs(3600), |deadline| {
                        deadline.saturating_duration_since(Instant::now())
                    });
                    let job = match receiver.recv_timeout(timeout) {
                        Ok(job) => job,
                        Err(mpsc::RecvTimeoutError::Timeout) => {
                            deadline = None;
                            Job::Inspect
                        }
                        Err(mpsc::RecvTimeoutError::Disconnected) => break,
                    };
                    match job {
                        Job::Stop => break,
                        Job::WatchTick => {
                            deadline = Some(Instant::now() + Duration::from_millis(150))
                        }
                        Job::Read(reply) => {
                            let result = load_document(&path);
                            if let Ok(loaded) = &result {
                                update_metadata(&mut metadata, loaded);
                            }
                            let _ = reply.send(result);
                        }
                        Job::Save(request, reply) => {
                            let result = save_document(
                                &path,
                                &metadata.encoding,
                                &metadata.newline,
                                &request,
                                &recovery_dir,
                            );
                            if let Ok(SaveOutcome::Saved {
                                hash,
                                newline_normalized,
                                ..
                            }) = &result
                            {
                                metadata.hash = hash.clone();
                                removed = false;
                                if *newline_normalized {
                                    metadata.newline = match metadata.newline {
                                        crate::Newline::Mixed {
                                            majority: crate::newline::LineStyle::CrLf,
                                        } => crate::Newline::CrLf,
                                        _ => crate::Newline::Lf,
                                    };
                                }
                            }
                            let _ = reply.send(result);
                        }
                        Job::Inspect => match load_document(&path) {
                            Ok(loaded) if loaded.hash != metadata.hash || removed => {
                                removed = false;
                                update_metadata(&mut metadata, &loaded);
                                on_disk(DiskEvent::Changed(loaded));
                            }
                            Err(error) if error.kind == ErrorKind::NotFound && !removed => {
                                removed = true;
                                on_disk(DiskEvent::Removed);
                            }
                            _ => {}
                        },
                    }
                }
            })?;
        Ok((
            Self(Arc::new(Inner {
                sender,
                worker: Mutex::new(Some(worker)),
            })),
            loaded,
        ))
    }

    pub fn read(&self) -> Result<Loaded> {
        let (sender, receiver) = mpsc::channel();
        self.0
            .sender
            .send(Job::Read(sender))
            .map_err(|_| stopped())?;
        receiver.recv().map_err(|_| stopped())?
    }

    pub fn save(&self, request: SaveRequest) -> Result<SaveOutcome> {
        let (sender, receiver) = mpsc::channel();
        self.0
            .sender
            .send(Job::Save(request, sender))
            .map_err(|_| stopped())?;
        receiver.recv().map_err(|_| stopped())?
    }

    pub fn inspect(&self) {
        let _ = self.0.sender.send(Job::Inspect);
    }
}

fn update_metadata(metadata: &mut Loaded, loaded: &Loaded) {
    *metadata = loaded.metadata_only();
}
fn stopped() -> FileError {
    FileError::new(ErrorKind::Io, "document worker stopped")
}

pub fn recovery_directory(root: &Path) -> PathBuf {
    root.join("recovery")
}
