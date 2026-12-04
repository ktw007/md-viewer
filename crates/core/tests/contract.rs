use md_viewer_core::{
    Confidence, Encoding, ErrorKind, FileError, Loaded, Newline, SaveOutcome, SaveRequest,
};
use serde_json::{Value, to_value};

#[test]
fn rust_wire_types_match_the_shared_typescript_contract() {
    let fixture: Value =
        serde_json::from_str(include_str!("../../../contracts/file-protocol.json")).unwrap();
    let loaded = Loaded {
        text: "hello\n".into(),
        encoding: Encoding::Utf8,
        newline: Newline::Lf,
        hash: md_viewer_core::hash_bytes(b"hello\n"),
        size: 6,
        readonly: false,
        confidence: Confidence::Certain,
        lossless: true,
        large_file: false,
        mtime_ms: 0,
    };
    assert_eq!(to_value(loaded).unwrap(), fixture["loaded"]);
    assert_eq!(
        to_value(SaveRequest {
            text: "edited\n".into(),
            base_hash: "base".into(),
            force: false
        })
        .unwrap(),
        fixture["request"]
    );
    assert_eq!(
        to_value(SaveOutcome::Saved {
            hash: "saved".into(),
            mtime_ms: 0,
            newline_normalized: false,
            atomic: true,
            durability_confirmed: true
        })
        .unwrap(),
        fixture["saved"]
    );
    assert_eq!(
        to_value(SaveOutcome::Conflict {
            disk_text: "disk".into(),
            disk_hash: "hash".into(),
            encoding: Encoding::Legacy("Big5".into()),
            newline: Newline::CrLf
        })
        .unwrap(),
        fixture["conflict"]
    );
    assert_eq!(
        to_value(SaveOutcome::Unrepresentable {
            first_char: '😀',
            position: 2
        })
        .unwrap(),
        fixture["unrepresentable"]
    );
    assert_eq!(
        to_value(FileError::new(
            ErrorKind::OutOfScope,
            "private native detail"
        ))
        .unwrap(),
        fixture["error"]
    );
}
