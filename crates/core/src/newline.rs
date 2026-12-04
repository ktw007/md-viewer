use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum LineStyle {
    Lf,
    CrLf,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "kebab-case")]
pub enum Newline {
    Lf,
    CrLf,
    Mixed { majority: LineStyle },
}

pub fn normalize(text: &str) -> (String, Newline) {
    let (mut lf, mut crlf, mut cr) = (0, 0, 0);
    let mut chars = text.chars().peekable();
    let mut normalized = String::with_capacity(text.len());
    while let Some(ch) = chars.next() {
        match ch {
            '\r' => {
                if chars.peek() == Some(&'\n') {
                    chars.next();
                    crlf += 1;
                } else {
                    cr += 1;
                }
                normalized.push('\n');
            }
            '\n' => {
                lf += 1;
                normalized.push(ch);
            }
            _ => normalized.push(ch),
        }
    }
    let newline = if cr > 0 || (lf > 0 && crlf > 0) {
        // Ties and old Mac CR default to LF.
        Newline::Mixed {
            majority: if crlf > lf + cr {
                LineStyle::CrLf
            } else {
                LineStyle::Lf
            },
        }
    } else if crlf > 0 {
        Newline::CrLf
    } else {
        Newline::Lf
    };
    (normalized, newline)
}

pub fn restore(text: &str, newline: &Newline) -> String {
    match newline {
        Newline::CrLf
        | Newline::Mixed {
            majority: LineStyle::CrLf,
        } => text.replace('\n', "\r\n"),
        _ => text.to_owned(),
    }
}
