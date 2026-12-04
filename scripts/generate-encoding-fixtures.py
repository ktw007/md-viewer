"""Independent golden-byte oracle: Python codecs, not the Rust encoder under test."""
from pathlib import Path

root = Path(__file__).resolve().parents[1] / "crates/core/tests/fixtures"
root.mkdir(parents=True, exist_ok=True)
unicode_text = "# 保真测试 😀\n第一行：没有修改的空格  和标点。\n第二行：测试结束。\n"
fixtures = [
    ("utf8", "utf-8", unicode_text, "保真", "保存"),
    ("utf8-bom", "utf-8-sig", unicode_text, "保真", "保存"),
    ("utf16-le", "utf-16-le", unicode_text.replace("\n", "\r\n"), "保真", "保存"),
    ("utf16-be", "utf-16-be", unicode_text.replace("\n", "\r\n"), "保真", "保存"),
    ("gb18030", "gb18030", "# 编码保真测试\r\n" + "这是一个用于验证中文编码的文档。我们希望保存的时候只改变修改过的文字，其余内容保持完全一致。\r\n" * 4, "测试", "测验"),
    ("big5", "big5", "# 編碼保真測試\r\n" + "這是一份繁體中文文件，用來驗證文字儲存之後的內容不會發生變化。編輯器必須保留所有沒有修改的位元組。\r\n" * 4, "測試", "測驗"),
    ("shift-jis", "shift_jis", "# エンコードのテスト\n" + "日本語の文書を編集して保存した後も、変更していない部分がそのまま残ることを確認します。\n" * 4, "日本", "日木"),
]
for name, codec, text, before, after in fixtures:
    bom = b"\xff\xfe" if name == "utf16-le" else b"\xfe\xff" if name == "utf16-be" else b""
    (root / f"{name}.bin").write_bytes(bom + text.encode(codec))
    (root / f"{name}.edited.bin").write_bytes(bom + text.replace(before, after, 1).encode(codec))
    (root / f"{name}.txt").write_bytes(text.replace("\r\n", "\n").encode("utf-8"))
