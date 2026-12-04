use md_viewer_core::{
    Encoding, ErrorKind, SaveOutcome, SaveRequest, load_document, load_with_encoding, save_document,
};
use std::fs;

#[test]
fn unrepresentable_position_uses_editor_utf16_offsets_without_restored_cr() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("big5.md");
    fs::write(&path, include_bytes!("fixtures/big5.bin")).unwrap();
    let loaded = load_document(&path).unwrap();
    let outcome = save_document(
        &path,
        &loaded.encoding,
        &loaded.newline,
        &SaveRequest {
            text: "甲\n😀".into(),
            base_hash: loaded.hash,
            force: false,
        },
        dir.path(),
    )
    .unwrap();
    assert!(matches!(
        outcome,
        SaveOutcome::Unrepresentable {
            first_char: '😀',
            position: 2
        }
    ));
}
#[test]
fn noncanonical_big5_is_readonly_and_cannot_rewrite_untouched_bytes() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("big5.md");
    // Big5 has two encodings of 十. The independent Python codec oracle uses A4 51.
    let bytes = b"\xa2\xcc";
    fs::write(&path, bytes).unwrap();
    let loaded = load_with_encoding(&path, Some(Encoding::Legacy("Big5".into()))).unwrap();
    assert_eq!(loaded.text, "十");
    assert!(!loaded.lossless);
    assert!(loaded.readonly);
    let error = save_document(
        &path,
        &loaded.encoding,
        &loaded.newline,
        &SaveRequest {
            text: "十甲".into(),
            base_hash: loaded.hash,
            force: false,
        },
        dir.path(),
    )
    .unwrap_err();
    assert_eq!(error.kind, ErrorKind::NonRoundtrip);
    assert_eq!(fs::read(path).unwrap(), bytes);
}
