//! History endpoints used by `omarchy-dive voice history` and `paste-last`.

use crate::history::History;

use super::HttpContext;
use super::http::{HttpRequest, HttpResponse};

pub(super) fn handle(request: &HttpRequest, context: &HttpContext) -> Option<HttpResponse> {
    let path = request.path_without_query();
    if !path.starts_with("/history") {
        return None;
    }
    let method = request.method.as_str();
    if method == "GET" && path == "/history/latest" {
        let entry = context.history.latest();
        return Some(HttpResponse::json(
            200,
            &serde_json::json!({ "entry": entry }),
        ));
    }
    if method == "GET" && path == "/history" {
        let (search, limit) = match parse_query(&request.path) {
            Ok(query) => query,
            Err(code) => return Some(HttpResponse::code(400, code)),
        };
        let mut entries = context.history.search(search.as_deref().unwrap_or(""));
        if let Some(limit) = limit {
            entries.truncate(limit);
        }
        return Some(HttpResponse::json(
            200,
            &serde_json::json!({ "entries": entries }),
        ));
    }
    if method == "DELETE" && path == "/history" {
        let deleted = context.history.search("").len();
        return Some(match context.history.clear() {
            Ok(()) => HttpResponse::json(200, &serde_json::json!({ "deleted": deleted })),
            Err(error) => HttpResponse::error(500, "history-clear-failed", &error.to_string()),
        });
    }
    Some(HttpResponse::code(404, "not_found"))
}

fn parse_query(path: &str) -> Result<(Option<String>, Option<usize>), &'static str> {
    let query = path
        .split_once('?')
        .map(|(_, query)| query)
        .unwrap_or_default();
    let mut search = None;
    let mut limit = None;
    for (name, value) in url::form_urlencoded::parse(query.as_bytes()) {
        match name.as_ref() {
            "search" => search = Some(value.into_owned()),
            "limit" => {
                let parsed = value.parse::<usize>().map_err(|_| "invalid-request")?;
                if parsed == 0 {
                    return Err("invalid-request");
                }
                limit = Some(parsed);
            }
            _ => {}
        }
    }
    Ok((search, limit))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn history_query_parses_search_and_positive_limit() {
        assert_eq!(parse_query("/history"), Ok((None, None)));
        assert_eq!(
            parse_query("/history?search=hello+world&limit=5"),
            Ok((Some("hello world".into()), Some(5)))
        );
        assert_eq!(parse_query("/history?limit=0"), Err("invalid-request"));
        assert_eq!(parse_query("/history?limit=x"), Err("invalid-request"));
    }
}
