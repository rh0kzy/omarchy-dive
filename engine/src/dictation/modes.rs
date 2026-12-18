//! Mode selection and pipeline wrapper for the engine's dictation processing.

use std::sync::atomic::AtomicBool;

use crate::config::DictationProcessingSettings;
use crate::dictation::context::ContextSnapshot;
use crate::dictation::processor::{Dictionary, PipelineDeps, Processed, Profiles, Source};

/// Hosts compare case-insensitively with any trailing dot removed.
pub fn normalize_host(host: &str) -> String {
    host.trim_end_matches('.').to_lowercase()
}

/// A website rule entry reduced to its comparable host: bare hosts, pasted
/// URLs, host:port forms, and IDN text all work.
pub fn canonical_host(entry: &str) -> Option<String> {
    let entry = entry.trim();
    if entry.is_empty() {
        return None;
    }
    let parsed = url::Url::parse(entry)
        .ok()
        .filter(|url| url.host_str().is_some())
        .or_else(|| url::Url::parse(&format!("https://{entry}")).ok())?;
    parsed.host_str().map(normalize_host)
}

/// Live mode-processing snapshot.
#[derive(Clone)]
pub struct ModeRuntime {
    profiles: Profiles,
}

impl ModeRuntime {
    pub fn from_config(settings: &DictationProcessingSettings, dictionary: &Dictionary) -> Self {
        Self {
            profiles: Profiles::from_config(settings, dictionary),
        }
    }

    pub fn profiles(&self) -> &Profiles {
        &self.profiles
    }

    /// Speech preparation, Global corrections, mode corrections, rewrite,
    /// and transformations, through the shared processor profiles.
    #[allow(clippy::too_many_arguments)]
    pub fn process_cancellable(
        &self,
        raw_text: &str,
        language: &str,
        context: &ContextSnapshot,
        cancelled: &AtomicBool,
        source: Source,
        deps: &PipelineDeps,
    ) -> Processed {
        self.profiles
            .process_cancellable(raw_text, language, context, cancelled, source, deps)
    }

    pub fn process(
        &self,
        raw_text: &str,
        language: &str,
        context: &ContextSnapshot,
        source: Source,
        deps: &PipelineDeps,
    ) -> Processed {
        self.process_cancellable(
            raw_text,
            language,
            context,
            &AtomicBool::new(false),
            source,
            deps,
        )
    }

    /// The local API's `process=global`: the same Global steps, without
    /// Labs › Dictation style, which belongs to a dictation's own paste.
    pub fn process_api_cancellable(
        &self,
        raw_text: &str,
        language: &str,
        context: &ContextSnapshot,
        cancelled: &AtomicBool,
        source: Source,
        deps: &PipelineDeps,
    ) -> Processed {
        self.profiles
            .process_api_cancellable(raw_text, language, context, cancelled, source, deps)
    }
}

// Mode runtime tests (TDD first).

#[cfg(test)]
mod tests {
    use std::sync::Arc;
    use std::sync::atomic::AtomicBool;

    use super::*;
    use crate::compat::TransformClient;
    use crate::config::{
        DictationMode, DictationProcessingSettings, LabsSettings, TextReplacement,
    };
    use crate::dictation::context::ContextSnapshot;
    use crate::dictation::processor::{Dictionary, PipelineDeps, Source};
    use crate::rewrite::RewriteClient;

    fn mode(name: &str, applications: &[&str], browser_hosts: &[&str]) -> DictationMode {
        DictationMode {
            name: name.into(),
            applications: applications.iter().map(|value| value.to_string()).collect(),
            browser_hosts: browser_hosts
                .iter()
                .map(|value| value.to_string())
                .collect(),
            ..DictationMode::default()
        }
    }

    fn context(application: Option<&str>, host: Option<&str>) -> ContextSnapshot {
        ContextSnapshot {
            application: application.map(str::to_owned),
            browser_host: host
                .map(|host| crate::dictation::modes::canonical_host(host).unwrap_or_default()),
            ..Default::default()
        }
    }

    fn matched(
        modes: &[DictationMode],
        application: Option<&str>,
        host: Option<&str>,
    ) -> Option<String> {
        let settings = DictationProcessingSettings {
            modes: modes.to_vec(),
            ..Default::default()
        };
        let runtime = ModeRuntime::from_config(&settings, &Dictionary::default());
        let context = context(application, host);
        let selected = runtime.profiles().select(&context);
        (selected.name() != "Global").then(|| selected.name().to_string())
    }

    #[test]
    fn modes_match_case_insensitive_application_substrings() {
        let modes = [
            mode("Code", &["Code", "rustrover"], &[]),
            mode("Chat", &["slack"], &[]),
        ];
        assert_eq!(matched(&modes, Some("code"), None).as_deref(), Some("Code"));
        assert_eq!(
            matched(&modes, Some("slack"), None).as_deref(),
            Some("Chat")
        );
        assert_eq!(
            matched(&modes, Some("vscode"), None).as_deref(),
            Some("Code")
        );
        assert_eq!(matched(&modes, Some("notepad"), None), None);
        assert_eq!(matched(&modes, None, None), None);
    }

    #[test]
    fn website_rules_match_exact_hosts_and_beat_application_rules() {
        let modes = [
            mode("Browser", &["chrome"], &[]),
            mode("X", &[], &["X.com"]),
        ];
        assert_eq!(
            matched(&modes, Some("chrome"), Some("x.com.")).as_deref(),
            Some("X")
        );
        assert_eq!(
            matched(&modes, Some("chrome"), Some("news.x.com")).as_deref(),
            Some("Browser")
        );
        assert_eq!(
            matched(&modes, Some("chrome"), None).as_deref(),
            Some("Browser")
        );
    }

    #[test]
    fn website_entries_reduce_to_their_host() {
        assert_eq!(normalize_host("X.com."), "x.com");
        assert_eq!(
            canonical_host("https://x.com/home").as_deref(),
            Some("x.com")
        );
        assert_eq!(
            canonical_host("github.com/hex/pull/1").as_deref(),
            Some("github.com")
        );
        assert_eq!(
            canonical_host("localhost:3000").as_deref(),
            Some("localhost")
        );
        assert_eq!(canonical_host("   "), None);
    }

    struct Lowercase;

    impl TransformClient for Lowercase {
        fn transform(
            &self,
            _ids: &[String],
            text: &str,
            _context: &ContextSnapshot,
            _cancelled: &AtomicBool,
            _source: Source,
        ) -> Result<String, String> {
            Ok(text.to_lowercase())
        }
    }

    fn deps(transformations: Arc<dyn TransformClient>) -> PipelineDeps {
        PipelineDeps {
            labs: LabsSettings::default(),
            clean_up_what_i_say: false,
            rewrite: RewriteClient::default(),
            transformations,
        }
    }

    #[test]
    fn global_replacements_run_before_mode_corrections() {
        let settings = DictationProcessingSettings {
            default_mode: DictationMode {
                replacements: vec![TextReplacement {
                    matched_phrase: "hex".into(),
                    output: "Hex".into(),
                }],
                ..Default::default()
            },
            modes: vec![DictationMode {
                replacements: vec![TextReplacement {
                    matched_phrase: "open code".into(),
                    output: "OpenCode".into(),
                }],
                ..mode("Code", &["code"], &[])
            }],
        };
        let runtime = ModeRuntime::from_config(&settings, &Dictionary::default());
        let context = context(Some("code"), None);
        let processed = runtime.process_cancellable(
            "Use open code in hex.",
            "en",
            &context,
            &AtomicBool::new(false),
            Source::Dictation,
            &deps(Arc::new(Lowercase)),
        );
        assert_eq!(processed.text, "Use OpenCode in Hex.");
        assert!(processed.observation.is_none());
    }

    #[test]
    fn modes_execute_selected_transformations_after_corrections() {
        let settings = DictationProcessingSettings {
            default_mode: DictationMode {
                transformations: vec!["lowercase".into()],
                ..Default::default()
            },
            ..Default::default()
        };
        let runtime = ModeRuntime::from_config(&settings, &Dictionary::default());
        let processed = runtime.process_cancellable(
            "Keep OpenCode Exact.",
            "en",
            &ContextSnapshot::default(),
            &AtomicBool::new(false),
            Source::Dictation,
            &deps(Arc::new(Lowercase)),
        );
        assert_eq!(processed.text, "keep opencode exact.");
        let observation = processed.observation.as_ref().expect("transformation ran");
        assert_eq!(
            observation.profile,
            crate::dictation::processor::CUSTOM_TRANSFORMATIONS
        );
        assert_eq!(observation.fallback, None);
    }

    #[test]
    fn duplicate_selectors_and_blank_rules_never_match() {
        let modes = [
            mode("Code", &["code"], &[]),
            mode("Other", &["code"], &[]),
            mode("Broken", &["  ", ""], &[" "]),
        ];
        assert_eq!(
            matched(&modes, Some("vscode"), None).as_deref(),
            Some("Code")
        );
        assert_eq!(
            matched(
                &[mode("Broken", &["  ", ""], &[" "])],
                Some("anything"),
                Some("x.com")
            ),
            None
        );
    }
}
