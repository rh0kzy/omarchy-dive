//! Context for per-application and per-website modes, and their selectors.
//!
//! v1 Linux receives this context from the caller (daemon or CLI) with each
//! request; the engine does not capture Wayland/AT-SPI/browser state itself.

use serde::{Deserialize, Serialize};

use crate::dictation::modes;
use crate::dictation::processor::Source;
use crate::models::TranscriptionModelId;

/// What the caller knows about where a dictation or typed text came from.
#[derive(Clone, Debug, PartialEq)]
pub struct ContextSnapshot {
    pub transcription_model: Option<TranscriptionModelId>,
    pub heard_language: Option<String>,
    pub application: Option<String>,
    pub browser_host: Option<String>,
    pub browser_url: Option<String>,
    pub window_title: Option<String>,
    pub source: Source,
}

impl Default for ContextSnapshot {
    fn default() -> Self {
        Self {
            transcription_model: None,
            heard_language: None,
            application: None,
            browser_host: None,
            browser_url: None,
            window_title: None,
            source: Source::Dictation,
        }
    }
}

#[derive(Deserialize)]
#[serde(default, rename_all = "camelCase")]
struct RawContext {
    transcription_model: Option<TranscriptionModelId>,
    heard_language: Option<String>,
    application: Option<String>,
    browser_host: Option<String>,
    browser_url: Option<String>,
    window_title: Option<String>,
    source: Source,
}

impl Default for RawContext {
    fn default() -> Self {
        Self {
            transcription_model: None,
            heard_language: None,
            application: None,
            browser_host: None,
            browser_url: None,
            window_title: None,
            source: Source::Dictation,
        }
    }
}

impl From<RawContext> for ContextSnapshot {
    fn from(raw: RawContext) -> Self {
        let browser_url = raw
            .browser_url
            .map(|url| url.trim().to_owned())
            .filter(|url| !url.is_empty());
        let browser_host = raw
            .browser_host
            .as_deref()
            .and_then(modes::canonical_host)
            .or_else(|| {
                browser_url
                    .as_deref()
                    .and_then(|url| url::Url::parse(url).ok())
                    .and_then(|url| url.host_str().map(modes::normalize_host))
            });
        Self {
            transcription_model: raw.transcription_model,
            heard_language: raw.heard_language,
            application: raw.application,
            browser_host,
            browser_url,
            window_title: raw.window_title,
            source: raw.source,
        }
    }
}

impl<'de> Deserialize<'de> for ContextSnapshot {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        RawContext::deserialize(deserializer).map(Self::from)
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct SavedContext<'a> {
    #[serde(skip_serializing_if = "Option::is_none")]
    transcription_model: Option<&'a TranscriptionModelId>,
    #[serde(skip_serializing_if = "Option::is_none")]
    heard_language: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    application: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    browser_host: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    browser_url: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    window_title: Option<&'a str>,
    source: Source,
}

impl Serialize for ContextSnapshot {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        SavedContext {
            transcription_model: self.transcription_model.as_ref(),
            heard_language: self.heard_language.as_deref(),
            application: self.application.as_deref(),
            browser_host: self.browser_host.as_deref(),
            browser_url: self.browser_url.as_deref(),
            window_title: self.window_title.as_deref(),
            source: self.source,
        }
        .serialize(serializer)
    }
}

impl ContextSnapshot {
    /// The canonical browser host, from the explicit field or the URL.
    pub fn browser_host(&self) -> Option<String> {
        self.browser_host
            .as_deref()
            .and_then(modes::canonical_host)
            .or_else(|| {
                self.browser_url
                    .as_deref()
                    .and_then(|url| url::Url::parse(url).ok())
                    .and_then(|url| url.host_str().map(modes::normalize_host))
            })
    }

    /// Command semantics depend on the browser host, never the browser.
    pub fn browser_host_is(&self, host: &str) -> bool {
        let wanted = modes::normalize_host(host);
        !wanted.is_empty()
            && self
                .browser_host()
                .is_some_and(|current| modes::normalize_host(&current) == wanted)
    }

    pub fn application_is(&self, application: &str) -> bool {
        self.application
            .as_deref()
            .is_some_and(|current| application_names_equal(current, application))
    }
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub enum ContextSelector {
    BrowserHost(String),
    Application(String),
    ApplicationSubstring(String),
}

impl ContextSelector {
    pub fn application(application: impl Into<String>) -> Self {
        Self::Application(application.into())
    }

    pub fn browser_host(host: impl Into<String>) -> Self {
        Self::BrowserHost(modes::canonical_host(&host.into()).unwrap_or_default())
    }

    pub fn matches(&self, context: &ContextSnapshot) -> bool {
        match self {
            Self::BrowserHost(host) => !host.is_empty() && context.browser_host_is(host),
            Self::Application(application) => context.application_is(application),
            Self::ApplicationSubstring(application) => {
                !application.is_empty()
                    && context.application.as_ref().is_some_and(|current| {
                        current.to_lowercase().contains(&application.to_lowercase())
                    })
            }
        }
    }

    pub fn is_browser(&self) -> bool {
        matches!(self, Self::BrowserHost(_))
    }
}

fn application_names_equal(left: &str, right: &str) -> bool {
    strip_bundle_extension(left).eq_ignore_ascii_case(strip_bundle_extension(right))
}

/// Removes a trailing `.app` from an application name.
pub fn strip_bundle_extension(name: &str) -> &str {
    let bytes = name.as_bytes();
    match bytes.len().checked_sub(4) {
        Some(split) if split > 0 && bytes[split..].eq_ignore_ascii_case(b".app") => &name[..split],
        _ => name,
    }
}

// Context selection tests (TDD first).

#[cfg(test)]
mod tests {
    use super::*;
    use crate::dictation::processor::Source;

    #[test]
    fn website_selectors_accept_saved_urls_ports_and_idn() {
        for (entry, page) in [
            ("https://X.com/home", "https://x.com/other"),
            ("x.com:3000", "https://x.com/"),
            (" X.com. ", "https://x.com/"),
            ("bücher.example", "https://xn--bcher-kva.example/"),
        ] {
            let context = ContextSnapshot {
                browser_url: Some(page.into()),
                ..Default::default()
            };
            assert!(
                ContextSelector::browser_host(entry).matches(&context),
                "{entry}"
            );
            assert!(!ContextSelector::browser_host("news.x.com").matches(&context));
        }
    }

    #[test]
    fn browser_hosts_match_in_any_browser_case_insensitively() {
        let context = ContextSnapshot {
            application: Some("Google Chrome".into()),
            browser_url: Some("https://X.com./home".into()),
            ..Default::default()
        };
        assert!(ContextSelector::browser_host("x.com").matches(&context));
        assert_eq!(context.browser_host().as_deref(), Some("x.com"));
        assert!(context.browser_host_is("X.COM"));
    }

    #[test]
    fn application_matching_ignores_case_and_bundle_extension() {
        let context = ContextSnapshot {
            application: Some("zed".into()),
            ..ContextSnapshot::default()
        };
        assert!(ContextSelector::application("Zed").matches(&context));
        assert!(ContextSelector::application("Zed.app").matches(&context));

        let ghostty = ContextSnapshot {
            application: Some("Ghostty".into()),
            ..Default::default()
        };
        assert!(ContextSelector::application("Ghostty.app").matches(&ghostty));
        assert!(ContextSelector::application("ghostty.APP").matches(&ghostty));
    }

    #[test]
    fn application_substring_matches_case_insensitive() {
        let context = ContextSnapshot {
            application: Some("Visual Studio Code".into()),
            ..Default::default()
        };
        assert!(ContextSelector::ApplicationSubstring("code".into()).matches(&context));
        assert!(ContextSelector::ApplicationSubstring("VISUAL studio".into()).matches(&context));
        assert!(!ContextSelector::ApplicationSubstring("slack".into()).matches(&context));
        assert!(!ContextSelector::ApplicationSubstring("".into()).matches(&context));
    }

    #[test]
    fn bundle_extension_stripping_only_removes_a_trailing_suffix() {
        assert_eq!(strip_bundle_extension("Ghostty.app"), "Ghostty");
        assert_eq!(
            strip_bundle_extension("T3 Code (Nightly).app"),
            "T3 Code (Nightly)"
        );
        assert_eq!(strip_bundle_extension("Ghostty"), "Ghostty");
        assert_eq!(strip_bundle_extension("app.application"), "app.application");
        assert_eq!(strip_bundle_extension(".app"), ".app");
    }

    #[test]
    fn parses_api_context_json_and_canonicalizes_host() {
        let context: ContextSnapshot = serde_json::from_str(
            r#"{
                "application": "Slack",
                "browserHost": "https://News.X.com./path?x=1",
                "browserUrl": "https://news.x.com/chat",
                "windowTitle": "Team chat",
                "heardLanguage": "en",
                "source": "typed-text"
            }"#,
        )
        .unwrap();
        assert_eq!(context.application.as_deref(), Some("Slack"));
        assert_eq!(context.browser_host.as_deref(), Some("news.x.com"));
        assert_eq!(
            context.browser_url.as_deref(),
            Some("https://news.x.com/chat")
        );
        assert_eq!(context.window_title.as_deref(), Some("Team chat"));
        assert_eq!(context.heard_language.as_deref(), Some("en"));
        assert_eq!(context.source, Source::TypedText);
        assert_eq!(context.browser_host().as_deref(), Some("news.x.com"));

        let default: ContextSnapshot =
            serde_json::from_str(r#"{"browserUrl":"https://Example.COM:8443/x"}"#).unwrap();
        assert_eq!(default.source, Source::Dictation);
        assert_eq!(default.browser_host().as_deref(), Some("example.com"));
        assert!(default.application.is_none());
    }

    #[test]
    fn context_serializes_camel_case_source_values() {
        let context = ContextSnapshot {
            application: Some("Zed".into()),
            source: Source::TypedText,
            ..Default::default()
        };
        let json = serde_json::to_value(&context).unwrap();
        assert_eq!(json["source"], "typed-text");
        assert_eq!(json["application"], "Zed");
    }
}
