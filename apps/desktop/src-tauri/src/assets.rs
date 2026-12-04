use crate::AppState;
use std::{
    fs::File,
    io::{Read, Seek, SeekFrom},
};
use tauri::{
    AppHandle, Manager,
    http::{Request, Response, StatusCode},
};

pub fn serve(app: &AppHandle, request: &Request<Vec<u8>>) -> Response<Vec<u8>> {
    let denied = || {
        Response::builder()
            .status(StatusCode::NOT_FOUND)
            .header("Access-Control-Allow-Origin", "*")
            .body(Vec::new())
            .unwrap()
    };
    if request.method() != "GET" && request.method() != "HEAD" {
        return denied();
    }
    let Some((id, relative)) = request.uri().path().trim_start_matches('/').split_once('/') else {
        return denied();
    };
    let Ok(relative) = percent_encoding::percent_decode_str(relative).decode_utf8() else {
        return denied();
    };
    let state = app.state::<AppState>();
    let Some(document) = state
        .documents
        .lock()
        .unwrap()
        .get(id)
        .map(|record| record.path.clone())
    else {
        return denied();
    };
    let Ok(path) = state
        .scope
        .lock()
        .unwrap()
        .resolve_asset(&document, &relative)
    else {
        return denied();
    };
    let mime = mime_guess::from_path(&path).first_or_octet_stream();
    if !["image", "audio", "video"].contains(&mime.type_().as_str()) {
        return denied();
    }
    let Ok(mut file) = File::open(path) else {
        return denied();
    };
    let Ok(metadata) = file.metadata() else {
        return denied();
    };
    let length = metadata.len();
    let range = request
        .headers()
        .get("range")
        .and_then(|value| value.to_str().ok());
    let bounds = match range {
        Some(range) => match parse_range(range, length) {
            Some(bounds) => Some(bounds),
            None => {
                return Response::builder()
                    .status(StatusCode::RANGE_NOT_SATISFIABLE)
                    .header("Content-Range", format!("bytes */{length}"))
                    .body(Vec::new())
                    .unwrap();
            }
        },
        None => None,
    };
    let (start, end) = bounds.unwrap_or((0, length.saturating_sub(1)));
    let count = if length == 0 { 0 } else { end - start + 1 };
    let mut response = Response::builder()
        .status(if bounds.is_some() {
            StatusCode::PARTIAL_CONTENT
        } else {
            StatusCode::OK
        })
        .header("Content-Type", mime.to_string())
        .header("Content-Length", count.to_string())
        .header("Accept-Ranges", "bytes")
        .header("X-Content-Type-Options", "nosniff")
        .header("Content-Security-Policy", "default-src 'none'; sandbox")
        .header("Access-Control-Allow-Origin", "*")
        .header(
            "Access-Control-Expose-Headers",
            "Content-Range, Accept-Ranges, X-Content-Type-Options",
        );
    if bounds.is_some() {
        response = response.header("Content-Range", format!("bytes {start}-{end}/{length}"));
    }
    let mut bytes = Vec::new();
    if request.method() != "HEAD"
        && (file.seek(SeekFrom::Start(start)).is_err()
            || file.take(count).read_to_end(&mut bytes).is_err())
    {
        return denied();
    }
    response.body(bytes).unwrap()
}

fn parse_range(header: &str, length: u64) -> Option<(u64, u64)> {
    if length == 0 {
        return None;
    }
    let (start, end) = header.strip_prefix("bytes=")?.split_once('-')?;
    if start.is_empty() {
        let suffix: u64 = end.parse().ok()?;
        if suffix == 0 {
            return None;
        }
        return Some((length.saturating_sub(suffix), length - 1));
    }
    let start: u64 = start.parse().ok()?;
    let end: u64 = if end.is_empty() {
        length - 1
    } else {
        end.parse::<u64>().ok()?.min(length - 1)
    };
    if start > end || start >= length {
        None
    } else {
        Some((start, end))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn byte_ranges_cover_closed_open_suffix_and_invalid_requests() {
        assert_eq!(parse_range("bytes=2-5", 10), Some((2, 5)));
        assert_eq!(parse_range("bytes=8-", 10), Some((8, 9)));
        assert_eq!(parse_range("bytes=-3", 10), Some((7, 9)));
        assert_eq!(parse_range("bytes=0-99", 10), Some((0, 9)));
        for header in [
            "bytes=10-",
            "bytes=5-2",
            "bytes=-0",
            "bytes=0-2,4-6",
            "garbage",
        ] {
            assert_eq!(parse_range(header, 10), None);
        }
        assert_eq!(parse_range("bytes=0-", 0), None);
    }
}
