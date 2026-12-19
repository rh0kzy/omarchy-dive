//! Loopback Host validation and constant-time bearer authorization.

use super::http::{HttpRequest, HttpResponse};

/// A `Host` this machine's loopback API answers to: `127.0.0.1`, `localhost`,
/// or `[::1]`, with any numeric port.
pub(super) fn loopback_host(host: &str) -> bool {
    let host = host.trim();
    let valid_port = |port: &str| !port.is_empty() && port.bytes().all(|b| b.is_ascii_digit());
    let name = match host.strip_prefix('[') {
        Some(rest) => match rest.split_once(']') {
            Some((name, "")) => name,
            Some((name, after)) => match after.strip_prefix(':') {
                Some(port) if valid_port(port) => name,
                _ => return false,
            },
            None => return false,
        },
        None => match host.rsplit_once(':') {
            Some((name, port)) if valid_port(port) => name,
            Some(_) => return false,
            None => host,
        },
    };
    matches!(
        name.to_ascii_lowercase().as_str(),
        "127.0.0.1" | "localhost" | "::1"
    )
}

/// Compares two strings without returning early on the first different byte.
pub(super) fn constant_time_eq(left: &str, right: &str) -> bool {
    let (left, right) = (left.as_bytes(), right.as_bytes());
    left.len() == right.len()
        && left
            .iter()
            .zip(right)
            .fold(0_u8, |acc, (a, b)| acc | (a ^ b))
            == 0
}

/// Rejects a browser DNS-rebinding host before the bearer is read, then
/// requires the exact bearer token. Authentication failures have an empty
/// `401` body and no CORS headers.
pub(super) fn authorize(request: &HttpRequest, token: &str) -> Result<(), HttpResponse> {
    if request
        .host
        .as_deref()
        .is_some_and(|host| !loopback_host(host))
    {
        return Err(HttpResponse::code(403, "invalid-host"));
    }
    let bearer = format!("Bearer {token}");
    if request
        .authorization
        .as_deref()
        .is_none_or(|authorization| !constant_time_eq(authorization, &bearer))
    {
        return Err(HttpResponse::empty(401));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn loopback_hosts_with_ports_are_accepted_and_others_refused() {
        for host in [
            "127.0.0.1",
            "127.0.0.1:4100",
            "localhost",
            "LOCALHOST:1",
            "[::1]",
            "[::1]:8080",
        ] {
            assert!(loopback_host(host), "{host}");
        }
        for host in [
            "evil.example",
            "evil.example:123",
            "127.0.0.2",
            "localhost:abc",
            "[::1]:",
            "localhost:",
        ] {
            assert!(!loopback_host(host), "{host}");
        }
    }

    #[test]
    fn constant_time_comparison_matches_exact_strings_only() {
        assert!(constant_time_eq("Bearer abc", "Bearer abc"));
        assert!(!constant_time_eq("Bearer abc", "Bearer abd"));
        assert!(!constant_time_eq("Bearer abc", "Bearer ab"));
    }
}
