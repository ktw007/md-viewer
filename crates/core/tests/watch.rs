use md_viewer_core::{
    SaveRequest,
    actor::{DiskEvent, DocumentActor},
};
use std::{
    fs,
    sync::mpsc,
    time::{Duration, Instant},
};

#[test]
fn own_save_is_ignored_and_external_burst_reports_final_text() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("note.md");
    fs::write(&path, b"base").unwrap();
    let (sender, receiver) = mpsc::channel();
    let (actor, loaded) = DocumentActor::open(&path, dir.path(), move |event| {
        let _ = sender.send(event);
    })
    .unwrap();
    actor
        .save(SaveRequest {
            text: "mine".into(),
            base_hash: loaded.hash,
            force: false,
        })
        .unwrap();
    actor.inspect();
    assert!(receiver.recv_timeout(Duration::from_millis(400)).is_err());
    let start = Instant::now();
    for index in 0..10 {
        fs::write(&path, format!("external {index}")).unwrap();
    }
    let event = receiver.recv_timeout(Duration::from_secs(5)).unwrap();
    assert!(matches!(event, DiskEvent::Changed(loaded) if loaded.text == "external 9"));
    eprintln!("external change notification: {:?}", start.elapsed());
    assert!(receiver.recv_timeout(Duration::from_millis(400)).is_err());
    fs::remove_file(&path).unwrap();
    assert!(matches!(
        receiver.recv_timeout(Duration::from_secs(5)).unwrap(),
        DiskEvent::Removed
    ));
    drop(actor);
}
