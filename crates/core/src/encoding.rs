use crate::{ErrorKind, FileError, Result};
use chardetng::EncodingDetector;
use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", content = "name", rename_all = "kebab-case")]
pub enum Encoding {
    Utf8,
    Utf8Bom,
    Utf16Le,
    Utf16Be,
    Legacy(String),
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Confidence {
    Certain,
    Guessed,
    Explicit,
}

#[derive(Debug, PartialEq, Eq)]
pub struct Unrepresentable {
    pub first_char: char,
    /// UTF-16 offset, matching CodeMirror positions.
    pub position: usize,
}

pub fn decode(bytes: &[u8], requested: Option<Encoding>) -> Result<(String, Encoding, Confidence)> {
    let (encoding, skip, confidence) = if let Some(encoding) = requested {
        let skip = match encoding {
            Encoding::Utf8Bom if bytes.starts_with(&[0xef, 0xbb, 0xbf]) => 3,
            Encoding::Utf16Le if bytes.starts_with(&[0xff, 0xfe]) => 2,
            Encoding::Utf16Be if bytes.starts_with(&[0xfe, 0xff]) => 2,
            _ => 0,
        };
        (encoding, skip, Confidence::Explicit)
    } else if bytes.starts_with(&[0xef, 0xbb, 0xbf]) {
        (Encoding::Utf8Bom, 3, Confidence::Certain)
    } else if bytes.starts_with(&[0xff, 0xfe]) {
        (Encoding::Utf16Le, 2, Confidence::Certain)
    } else if bytes.starts_with(&[0xfe, 0xff]) {
        (Encoding::Utf16Be, 2, Confidence::Certain)
    } else if std::str::from_utf8(bytes).is_ok() {
        (Encoding::Utf8, 0, Confidence::Certain)
    } else {
        let mut detector = EncodingDetector::new();
        detector.feed(bytes, true);
        let guess = detector.guess(None, true);
        // chardetng calls mainland Chinese GBK; GB18030 also covers four-byte characters.
        let name = if guess == encoding_rs::GBK {
            "gb18030"
        } else {
            guess.name()
        };
        (Encoding::Legacy(name.into()), 0, Confidence::Guessed)
    };
    let body = &bytes[skip..];
    let invalid = || FileError::new(ErrorKind::InvalidEncoding, "strict decoding failed");
    let text = match &encoding {
        Encoding::Utf8 | Encoding::Utf8Bom => {
            std::str::from_utf8(body).map_err(|_| invalid())?.to_owned()
        }
        Encoding::Utf16Le | Encoding::Utf16Be => {
            if !body.len().is_multiple_of(2) {
                return Err(invalid());
            }
            let units = body.as_chunks::<2>().0.iter().map(|pair| {
                if encoding == Encoding::Utf16Le {
                    u16::from_le_bytes([pair[0], pair[1]])
                } else {
                    u16::from_be_bytes([pair[0], pair[1]])
                }
            });
            char::decode_utf16(units)
                .collect::<std::result::Result<String, _>>()
                .map_err(|_| invalid())?
        }
        Encoding::Legacy(name) => {
            let codec = encoding_rs::Encoding::for_label(name.as_bytes()).ok_or_else(invalid)?;
            if codec == encoding_rs::UTF_16LE
                || codec == encoding_rs::UTF_16BE
                || codec == encoding_rs::REPLACEMENT
            {
                return Err(invalid());
            }
            codec
                .decode_without_bom_handling_and_without_replacement(body)
                .ok_or_else(invalid)?
                .into_owned()
        }
    };
    Ok((text, encoding, confidence))
}

pub fn encode(text: &str, encoding: &Encoding) -> std::result::Result<Vec<u8>, Unrepresentable> {
    let mut bytes = Vec::new();
    match encoding {
        Encoding::Utf8 => bytes.extend_from_slice(text.as_bytes()),
        Encoding::Utf8Bom => {
            bytes.extend_from_slice(&[0xef, 0xbb, 0xbf]);
            bytes.extend_from_slice(text.as_bytes());
        }
        Encoding::Utf16Le | Encoding::Utf16Be => {
            bytes.extend_from_slice(if *encoding == Encoding::Utf16Le {
                &[0xff, 0xfe]
            } else {
                &[0xfe, 0xff]
            });
            for unit in text.encode_utf16() {
                bytes.extend_from_slice(&if *encoding == Encoding::Utf16Le {
                    unit.to_le_bytes()
                } else {
                    unit.to_be_bytes()
                });
            }
        }
        Encoding::Legacy(name) => {
            let Some(codec) = encoding_rs::Encoding::for_label(name.as_bytes()) else {
                return Err(Unrepresentable {
                    first_char: text.chars().next().unwrap_or('\0'),
                    position: 0,
                });
            };
            let (encoded, _, errors) = codec.encode(text);
            if errors {
                let mut position = 0;
                for first_char in text.chars() {
                    let mut buffer = [0; 4];
                    if codec.encode(first_char.encode_utf8(&mut buffer)).2 {
                        return Err(Unrepresentable {
                            first_char,
                            position,
                        });
                    }
                    position += first_char.len_utf16();
                }
            }
            bytes.extend_from_slice(&encoded);
        }
    }
    Ok(bytes)
}
