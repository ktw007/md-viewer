use md_viewer_core::{
    Encoding, ErrorKind, Newline, SaveOutcome, SaveRequest, hash_bytes, load_document,
    load_with_encoding, save_document,
};
use std::fs;

fn request(text: &str, hash: &str) -> SaveRequest {
    SaveRequest {
        text: text.into(),
        base_hash: hash.into(),
        force: false,
    }
}

fn check_fixture(
    original: &[u8],
    edited: &[u8],
    text: &str,
    encoding: Encoding,
    before: &str,
    after: &str,
) {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("document.md");
    fs::write(&path, original).unwrap();
    let loaded = load_document(&path).unwrap();
    assert_eq!(loaded.text, text);
    assert_eq!(loaded.encoding, encoding);
    assert!(loaded.lossless);
    assert!(!loaded.readonly);
    assert!(matches!(
        save_document(
            &path,
            &loaded.encoding,
            &loaded.newline,
            &request(&loaded.text, &loaded.hash),
            dir.path()
        )
        .unwrap(),
        SaveOutcome::Saved { atomic: true, .. }
    ));
    assert_eq!(
        fs::read(&path).unwrap(),
        original,
        "unchanged document must preserve every byte"
    );
    let changed = loaded.text.replacen(before, after, 1);
    save_document(
        &path,
        &loaded.encoding,
        &loaded.newline,
        &request(&changed, &loaded.hash),
        dir.path(),
    )
    .unwrap();
    assert_eq!(
        fs::read(&path).unwrap(),
        edited,
        "edited document must match an independent codec oracle"
    );
}

macro_rules! fixture {
    ($name:ident, $file:literal, $encoding:expr, $before:literal, $after:literal) => {
        #[test]
        fn $name() {
            check_fixture(
                include_bytes!(concat!("fixtures/", $file, ".bin")),
                include_bytes!(concat!("fixtures/", $file, ".edited.bin")),
                include_str!(concat!("fixtures/", $file, ".txt")),
                $encoding,
                $before,
                $after,
            );
        }
    };
}
fixture!(
    utf8_roundtrip_and_localized_edit,
    "utf8",
    Encoding::Utf8,
    "保真",
    "保存"
);
fixture!(
    utf8_bom_roundtrip_and_localized_edit,
    "utf8-bom",
    Encoding::Utf8Bom,
    "保真",
    "保存"
);
fixture!(
    utf16_le_roundtrip_and_localized_edit,
    "utf16-le",
    Encoding::Utf16Le,
    "保真",
    "保存"
);
fixture!(
    utf16_be_roundtrip_and_localized_edit,
    "utf16-be",
    Encoding::Utf16Be,
    "保真",
    "保存"
);
fixture!(
    gb18030_crlf_roundtrip_and_localized_edit,
    "gb18030",
    Encoding::Legacy("gb18030".into()),
    "测试",
    "测验"
);
fixture!(
    big5_roundtrip_and_localized_edit,
    "big5",
    Encoding::Legacy("Big5".into()),
    "測試",
    "測驗"
);
fixture!(
    shift_jis_roundtrip_and_localized_edit,
    "shift-jis",
    Encoding::Legacy("Shift_JIS".into()),
    "日本",
    "日木"
);

#[test]
fn mixed_newlines_are_normalized_to_majority_and_reported() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("note.md");
    fs::write(&path, b"one\r\ntwo\r\nthree\nfour\r\n").unwrap();
    let loaded = load_document(&path).unwrap();
    assert_eq!(loaded.text, "one\ntwo\nthree\nfour\n");
    let saved = save_document(
        &path,
        &loaded.encoding,
        &loaded.newline,
        &request(&loaded.text, &loaded.hash),
        dir.path(),
    )
    .unwrap();
    assert!(matches!(
        saved,
        SaveOutcome::Saved {
            newline_normalized: true,
            ..
        }
    ));
    assert_eq!(fs::read(&path).unwrap(), b"one\r\ntwo\r\nthree\r\nfour\r\n");
}

#[test]
fn old_mac_cr_and_tied_mixed_newlines_use_lf() {
    for text in ["one\rtwo\r", "one\r\ntwo\n"] {
        let (normalized, newline) = md_viewer_core::newline::normalize(text);
        assert_eq!(normalized, "one\ntwo\n");
        assert_eq!(
            md_viewer_core::newline::restore(&normalized, &newline),
            "one\ntwo\n"
        );
    }
}

#[test]
fn unrepresentable_character_never_writes_replacement_bytes() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("note.md");
    let original = include_bytes!("fixtures/big5.bin");
    fs::write(&path, original).unwrap();
    let loaded = load_document(&path).unwrap();
    let saved = save_document(
        &path,
        &loaded.encoding,
        &loaded.newline,
        &request(&format!("😀{}", loaded.text), &loaded.hash),
        dir.path(),
    )
    .unwrap();
    assert!(matches!(
        saved,
        SaveOutcome::Unrepresentable {
            first_char: '😀',
            position: 0
        }
    ));
    assert_eq!(fs::read(&path).unwrap(), original);
}

#[test]
fn foreign_disk_hash_blocks_save_until_explicit_force() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("note.md");
    fs::write(&path, b"base").unwrap();
    let loaded = load_document(&path).unwrap();
    fs::write(&path, b"theirs").unwrap();
    let mut req = request("mine", &loaded.hash);
    let outcome =
        save_document(&path, &loaded.encoding, &loaded.newline, &req, dir.path()).unwrap();
    assert!(
        matches!(outcome, SaveOutcome::Conflict { ref disk_text, .. } if disk_text == "theirs")
    );
    assert_eq!(fs::read(&path).unwrap(), b"theirs");
    req.force = true;
    save_document(&path, &loaded.encoding, &loaded.newline, &req, dir.path()).unwrap();
    assert_eq!(fs::read(&path).unwrap(), b"mine");
}

#[test]
fn missing_target_is_created_without_losing_bom() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("new.md");
    save_document(
        &path,
        &Encoding::Utf8Bom,
        &Newline::CrLf,
        &request("hello\n", &hash_bytes(b"")),
        dir.path(),
    )
    .unwrap();
    assert_eq!(fs::read(&path).unwrap(), b"\xef\xbb\xbfhello\r\n");
}

#[test]
fn readonly_target_is_left_untouched() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("note.md");
    fs::write(&path, b"base").unwrap();
    let loaded = load_document(&path).unwrap();
    let mut permissions = fs::metadata(&path).unwrap().permissions();
    permissions.set_readonly(true);
    fs::set_permissions(&path, permissions).unwrap();
    assert_eq!(
        save_document(
            &path,
            &loaded.encoding,
            &loaded.newline,
            &request("mine", &loaded.hash),
            dir.path()
        )
        .unwrap_err()
        .kind,
        ErrorKind::Readonly
    );
    assert_eq!(fs::read(&path).unwrap(), b"base");
    #[cfg(windows)]
    #[allow(
        clippy::permissions_set_readonly_false,
        reason = "Windows readonly bit; Unix uses explicit permission bits below"
    )]
    {
        let mut permissions = fs::metadata(&path).unwrap().permissions();
        permissions.set_readonly(false);
        fs::set_permissions(&path, permissions).unwrap();
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&path, fs::Permissions::from_mode(0o600)).unwrap();
    }
}

#[test]
fn hard_links_are_preserved_and_nonatomic_save_is_reported() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("note.md");
    let alias = dir.path().join("alias.md");
    fs::write(&path, b"base").unwrap();
    fs::hard_link(&path, &alias).unwrap();
    let loaded = load_document(&path).unwrap();
    let outcome = save_document(
        &path,
        &loaded.encoding,
        &loaded.newline,
        &request("mine", &loaded.hash),
        &dir.path().join("recovery"),
    )
    .unwrap();
    assert!(matches!(outcome, SaveOutcome::Saved { atomic: false, .. }));
    assert_eq!(fs::read(&alias).unwrap(), b"mine");
    assert_eq!(
        fs::read_dir(dir.path().join("recovery")).unwrap().count(),
        0
    );
}

#[test]
#[cfg_attr(
    windows,
    ignore = "requires Windows symlink privilege / Developer Mode; run explicitly with --ignored"
)]
fn symbolic_link_itself_survives_save() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("note.md");
    let alias = dir.path().join("alias.md");
    fs::write(&path, b"base").unwrap();
    #[cfg(windows)]
    let link = std::os::windows::fs::symlink_file(&path, &alias);
    #[cfg(unix)]
    let link = std::os::unix::fs::symlink(&path, &alias);
    #[cfg(not(any(unix, windows)))]
    {
        return;
    }
    #[cfg(any(unix, windows))]
    {
        link.expect("symlink privilege is required for this test");
        let loaded = load_document(&alias).unwrap();
        save_document(
            &alias,
            &loaded.encoding,
            &loaded.newline,
            &request("mine", &loaded.hash),
            dir.path(),
        )
        .unwrap();
        assert!(
            fs::symlink_metadata(&alias)
                .unwrap()
                .file_type()
                .is_symlink()
        );
        assert_eq!(fs::read(&path).unwrap(), b"mine");
        fs::remove_file(&path).unwrap();
        assert_eq!(
            save_document(
                &alias,
                &loaded.encoding,
                &loaded.newline,
                &request("new", &loaded.hash),
                dir.path()
            )
            .unwrap_err()
            .kind,
            ErrorKind::NotFound
        );
        assert!(
            fs::symlink_metadata(&alias)
                .unwrap()
                .file_type()
                .is_symlink()
        );
    }
}

#[test]
fn decoded_nul_is_rejected_but_utf16_zero_bytes_are_valid() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("note.md");
    for bytes in [&b"hello\0world"[..], &b"\xff\xfea\0\0\0"[..]] {
        fs::write(&path, bytes).unwrap();
        assert_eq!(load_document(&path).unwrap_err().kind, ErrorKind::NotText);
    }
    fs::write(&path, b"\xff\xfea\0").unwrap();
    assert_eq!(load_document(&path).unwrap().text, "a");
}

#[test]
fn malformed_bom_text_is_not_guessed_into_another_encoding() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("note.md");
    for bytes in [
        &b"\xff\xfea"[..],
        &b"\xff\xfe\0\xd8"[..],
        &b"\xef\xbb\xbf\xff"[..],
    ] {
        fs::write(&path, bytes).unwrap();
        assert_eq!(
            load_document(&path).unwrap_err().kind,
            ErrorKind::InvalidEncoding
        );
    }
}

#[test]
fn oversized_file_is_rejected_before_reading_it() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("huge.md");
    fs::File::create(&path)
        .unwrap()
        .set_len(md_viewer_core::MAX_FILE_BYTES + 1)
        .unwrap();
    assert_eq!(load_document(&path).unwrap_err().kind, ErrorKind::TooLarge);
}

#[test]
fn explicit_encoding_is_strict_and_marked_explicit() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("note.md");
    fs::write(&path, b"abc").unwrap();
    let loaded = load_with_encoding(&path, Some(Encoding::Legacy("Big5".into()))).unwrap();
    assert_eq!(loaded.confidence, md_viewer_core::Confidence::Explicit);
    assert_eq!(loaded.encoding, Encoding::Legacy("Big5".into()));
}

#[test]
fn file_only_grants_do_not_allow_sibling_documents_or_escaped_assets() {
    let dir = tempfile::tempdir().unwrap();
    let parent = dir.path().join("project");
    fs::create_dir(&parent).unwrap();
    let doc = parent.join("note.md");
    let sibling = parent.join("secret.md");
    let asset = parent.join("image.png");
    let outside = dir.path().join("outside.png");
    for path in [&doc, &sibling, &asset, &outside] {
        fs::write(path, b"content").unwrap();
    }
    let mut scope = md_viewer_core::scope::AccessScope::default();
    let canonical = scope.grant_file(&doc).unwrap();
    assert!(scope.check_document(&doc).is_ok());
    assert_eq!(
        scope.check_document(&sibling).unwrap_err().kind,
        ErrorKind::OutOfScope
    );
    assert!(scope.resolve_asset(&canonical, "image.png").is_ok());
    assert_eq!(
        scope
            .resolve_asset(&canonical, "../outside.png")
            .unwrap_err()
            .kind,
        ErrorKind::OutOfScope
    );
    scope.grant_folder(dir.path()).unwrap();
    assert!(scope.resolve_asset(&canonical, "../outside.png").is_ok());
}

#[test]
fn newly_created_paths_are_checked_via_their_canonical_parent() {
    let dir = tempfile::tempdir().unwrap();
    let mut scope = md_viewer_core::scope::AccessScope::default();
    scope.grant_folder(dir.path()).unwrap();
    assert!(scope.check_document(&dir.path().join("new.md")).is_ok());
    assert_eq!(
        scope
            .check_document(&dir.path().parent().unwrap().join("never-granted.md"))
            .unwrap_err()
            .kind,
        ErrorKind::OutOfScope
    );
}
