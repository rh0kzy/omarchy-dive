//! Dictation output processor (adapted from Hex `src/dictation/processor.rs`,
//! MIT). Runs the Linux-supported stages in order: transcript preparation,
//! global + mode replacements, cleanup tagger, English casing, voice prompt
//! or AI rewrite callback, dictation style, tech terms, and selected user
//! transformations.

use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};

use crate::compat::{ProcessingObservation, TransformClient};
use crate::config::{
    DictationMode, DictationPostProcessing as PostProcessingSettings, DictationProcessingSettings,
    DictationStyle, LabsSettings, VocabularyEntry,
};
use crate::dictation::caret_prompt;
use crate::dictation::cleanup;
use crate::dictation::context::{ContextSelector, ContextSnapshot};
use crate::dictation::numbers::numbers_only;
use crate::dictation::text_replacements::ReplacementSet;
use crate::dictation::vocabulary;
use crate::dictation::{
    english_casing, filler_words, italian_cleanup, spoken_formatting, spoken_symbols, style,
    tech_words, voice_prompt,
};
use crate::rewrite::RewriteClient;

pub const PROTOCOL_PROMPT: &str = "You transform dictated speech into replacement text. Return only the text that should be pasted. Do not add an explanation, label, alternative, or Markdown fence.\n\nNumbers: keep every number the speaker said. Never drop, merge, reorder, round, or reinterpret a number, and never add thousands separators or other formatting to a number that the transcript already writes in digits.\n\nLists: unless the profile instructions say otherwise, when the speaker enumerates items (for example \"point one ... point two ...\", \"first ... second ...\", or \"number one ... number two ...\"), keep every item and write them as a numbered list, one item per line (\"1. ...\", \"2. ...\"), without the spoken cue words.";

/// The processing profile a run records when only the person's
/// transformations ran, with no mode or voice-prompt rewrite.
pub const CUSTOM_TRANSFORMATIONS: &str = "Custom transformations";

/// Where the text a mode processes came from.
#[derive(Clone, Copy, Debug, Default, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum Source {
    /// A hotkey, API, or meeting dictation: heard speech.
    #[default]
    Dictation,
    /// Labs › Transform typed text: the selection already written in the
    /// focused field.
    TypedText,
}

impl Source {
    /// The `source` field transformations receive.
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Dictation => "dictation",
            Self::TypedText => "typed-text",
        }
    }
}

/// Shared vocabulary entries supplied by the engine config, merged after the
/// selected mode's own vocabulary.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Dictionary {
    entries: Vec<VocabularyEntry>,
}

impl Dictionary {
    pub fn new(entries: Vec<VocabularyEntry>) -> Self {
        Self { entries }
    }

    pub fn entries(&self) -> &[VocabularyEntry] {
        &self.entries
    }
}

impl From<Vec<VocabularyEntry>> for Dictionary {
    fn from(entries: Vec<VocabularyEntry>) -> Self {
        Self::new(entries)
    }
}

/// Runtime dependencies passed into one processing run: Labs switches, the
/// cleanup switch, the daemon rewrite client, and the transformation stage.
#[derive(Clone)]
pub struct PipelineDeps {
    pub labs: LabsSettings,
    pub clean_up_what_i_say: bool,
    pub rewrite: RewriteClient,
    pub transformations: Arc<dyn TransformClient>,
}

impl Default for PipelineDeps {
    fn default() -> Self {
        Self {
            labs: LabsSettings::default(),
            clean_up_what_i_say: false,
            rewrite: RewriteClient::default(),
            transformations: Arc::new(crate::transforms::TransformationClient::default()),
        }
    }
}

impl PipelineDeps {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn from_config(config: &crate::config::EngineConfig) -> Self {
        Self {
            labs: config.labs.clone(),
            clean_up_what_i_say: config.clean_up_what_i_say,
            rewrite: RewriteClient::default(),
            transformations: Arc::new(crate::transforms::TransformationClient::from_env()),
        }
    }
}

/// The speech-only Labs steps, read once per processing run.
#[derive(Clone, Copy, Debug, Default)]
pub(crate) struct DictationLabs {
    pub(crate) spoken_formatting: bool,
    pub(crate) spoken_symbols: bool,
    pub(crate) filler_words: bool,
    pub(crate) italian_cleanup: bool,
    pub(crate) clean_up_what_i_say: bool,
    pub(crate) dictation_style: Option<DictationStyle>,
    pub(crate) skip_short_rewrites: bool,
    pub(crate) tech_words: bool,
}

impl DictationLabs {
    fn from_deps(deps: &PipelineDeps) -> Self {
        let labs = &deps.labs;
        Self {
            spoken_formatting: labs.spoken_formatting,
            spoken_symbols: labs.spoken_symbols,
            filler_words: labs.filler_words,
            italian_cleanup: labs.italian_cleanup,
            clean_up_what_i_say: deps.clean_up_what_i_say,
            dictation_style: labs.dictation_style.then_some(labs.dictation_style_choice),
            skip_short_rewrites: labs.skip_short_rewrites,
            tech_words: labs.tech_words,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Deserialize, Serialize)]
pub struct Model {
    #[serde(rename = "providerID")]
    pub provider: String,
    pub id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub variant: Option<String>,
}

#[derive(Clone)]
pub struct Profile {
    name: String,
    ai_enabled: bool,
    prompt: String,
    model: Option<Model>,
    deadline: Duration,
    replacements: ReplacementSet,
    transformations: Vec<String>,
    vocabulary: Vec<VocabularyEntry>,
    skip_under_words: u32,
}

impl Profile {
    pub fn new(name: impl Into<String>, prompt: impl Into<String>) -> Self {
        Self {
            name: name.into(),
            ai_enabled: false,
            prompt: prompt.into(),
            model: None,
            deadline: Duration::from_secs(30),
            replacements: ReplacementSet::default(),
            transformations: Vec::new(),
            vocabulary: Vec::new(),
            skip_under_words: 0,
        }
    }

    pub fn name(&self) -> &str {
        &self.name
    }

    pub fn ai_enabled(mut self, enabled: bool) -> Self {
        self.ai_enabled = enabled;
        self
    }

    pub fn replacements(mut self, replacements: ReplacementSet) -> Self {
        self.replacements = replacements;
        self
    }

    pub fn transformations(mut self, transformations: Vec<String>) -> Self {
        self.transformations = transformations;
        self
    }

    pub fn vocabulary(mut self, vocabulary: Vec<VocabularyEntry>) -> Self {
        self.vocabulary = vocabulary;
        self
    }

    pub fn model(mut self, provider: impl Into<String>, id: impl Into<String>) -> Self {
        self.model = Some(Model {
            provider: provider.into(),
            id: id.into(),
            variant: None,
        });
        self
    }

    pub fn variant(mut self, variant: impl Into<String>) -> Self {
        let Some(model) = &mut self.model else {
            panic!("a processor profile variant requires a model");
        };
        model.variant = Some(variant.into());
        self
    }

    pub fn deadline(mut self, deadline: Duration) -> Self {
        self.deadline = deadline;
        self
    }

    pub(crate) fn from_mode(mode: &DictationMode) -> Self {
        let name = if mode.name.trim().is_empty() {
            "Untitled mode"
        } else {
            &mode.name
        };
        Self::configured(
            name,
            ReplacementSet::new(&mode.replacements),
            mode.transformations.clone(),
            &mode.post_processing,
        )
        .vocabulary(mode.vocabulary.clone())
    }

    pub(crate) fn configured(
        name: impl Into<String>,
        replacements: ReplacementSet,
        transformations: Vec<String>,
        settings: &PostProcessingSettings,
    ) -> Self {
        let mut profile = Self::new(name, &settings.prompt)
            .ai_enabled(settings.enabled)
            .replacements(replacements)
            .transformations(transformations);
        if let Some((provider, model)) = settings
            .model
            .as_deref()
            .and_then(|key| key.split_once('/'))
        {
            profile = profile.model(provider, model);
            if let Some(variant) = settings
                .variant
                .as_deref()
                .filter(|variant| !variant.is_empty())
            {
                profile = profile.variant(variant);
            }
        }
        profile.skip_under_words = settings.skip_under_words;
        profile.deadline(Duration::from_secs(settings.deadline_seconds.max(1)))
    }
}

#[derive(Clone)]
struct ContextualProfile {
    selector: ContextSelector,
    profile: Profile,
}

#[derive(Clone)]
pub struct Profiles {
    default: Profile,
    contextual: Vec<ContextualProfile>,
    /// Global's corrections, run after speech preparation and before the mode's.
    global: ReplacementSet,
    dictionary: Dictionary,
}

impl Profiles {
    pub fn from_config(settings: &DictationProcessingSettings, dictionary: &Dictionary) -> Self {
        let mut global = Profile::from_mode(&settings.default_mode);
        global.name = "Global".into();
        let replacements = std::mem::take(&mut global.replacements);
        let mut profiles = Self::new(global).global_replacements(replacements);
        profiles.dictionary = dictionary.clone();
        for mode in &settings.modes {
            let profile = Profile::from_mode(mode);
            for application in &mode.applications {
                let selector =
                    ContextSelector::ApplicationSubstring(application.trim().to_lowercase());
                profiles = profiles.push(selector, profile.clone());
            }
            for host in &mode.browser_hosts {
                profiles = profiles.browser_host(host.clone(), profile.clone());
            }
        }
        profiles
    }

    pub fn new(default: Profile) -> Self {
        Self {
            default,
            contextual: Vec::new(),
            global: ReplacementSet::default(),
            dictionary: Dictionary::default(),
        }
    }

    pub fn global_replacements(mut self, replacements: ReplacementSet) -> Self {
        self.global = replacements;
        self
    }

    pub fn application(self, application: impl Into<String>, profile: Profile) -> Self {
        self.push(ContextSelector::application(application.into()), profile)
    }

    pub fn browser_host(self, host: impl Into<String>, profile: Profile) -> Self {
        self.push(ContextSelector::browser_host(host.into()), profile)
    }

    fn push(mut self, selector: ContextSelector, profile: Profile) -> Self {
        if self
            .contextual
            .iter()
            .any(|existing| existing.selector == selector)
        {
            return self;
        }
        self.contextual
            .push(ContextualProfile { selector, profile });
        self
    }

    pub(crate) fn select(&self, context: &ContextSnapshot) -> &Profile {
        let selected = self
            .contextual
            .iter()
            .find(|candidate| {
                candidate.selector.is_browser() && candidate.selector.matches(context)
            })
            .or_else(|| {
                self.contextual.iter().find(|candidate| {
                    !candidate.selector.is_browser() && candidate.selector.matches(context)
                })
            });
        selected.map_or(&self.default, |selected| &selected.profile)
    }

    fn merged_vocabulary(&self, profile: &Profile) -> Vec<VocabularyEntry> {
        vocabulary::merged(&profile.vocabulary, self.dictionary.entries())
    }

    /// The selected mode's own vocabulary merged with the shared dictionary.
    #[cfg_attr(not(test), allow(dead_code))]
    pub(crate) fn vocabulary_for(&self, context: &ContextSnapshot) -> Vec<VocabularyEntry> {
        self.merged_vocabulary(self.select(context))
    }

    pub fn processes(&self, context: &ContextSnapshot) -> bool {
        let profile = self.select(context);
        profile.ai_enabled || !profile.transformations.is_empty()
    }

    fn corrected(
        &self,
        profile: &Profile,
        transcript: &str,
        language: &str,
        source: Source,
        labs: DictationLabs,
    ) -> String {
        let prepared = prepare_transcript(transcript, language, source, labs);
        profile
            .replacements
            .replace(&self.global.replace(&prepared))
    }

    pub fn process_cancellable(
        &self,
        transcript: &str,
        language: &str,
        context: &ContextSnapshot,
        cancelled: &AtomicBool,
        source: Source,
        deps: &PipelineDeps,
    ) -> Processed {
        let voice_prompt = deps
            .labs
            .voice_prompt
            .then(|| voice_prompt::accepted_phrase(&deps.labs.voice_prompt_phrase));
        let mut processed = self.process_cancellable_inner(
            transcript,
            language,
            context,
            cancelled,
            source,
            voice_prompt.as_deref(),
            true,
            deps,
        );
        apply_transformations(&mut processed, deps, context, cancelled, source);
        processed
    }

    /// The local API's `process=global`: Global mode's replacements,
    /// corrections, rewrite, and transformations, without the dictation style,
    /// which belongs to a dictation's own paste.
    pub fn process_api_cancellable(
        &self,
        transcript: &str,
        language: &str,
        context: &ContextSnapshot,
        cancelled: &AtomicBool,
        source: Source,
        deps: &PipelineDeps,
    ) -> Processed {
        let voice_prompt = deps
            .labs
            .voice_prompt
            .then(|| voice_prompt::accepted_phrase(&deps.labs.voice_prompt_phrase));
        let mut processed = self.process_cancellable_inner(
            transcript,
            language,
            context,
            cancelled,
            source,
            voice_prompt.as_deref(),
            false,
            deps,
        );
        apply_transformations(&mut processed, deps, context, cancelled, source);
        processed
    }

    #[allow(clippy::too_many_arguments)]
    fn process_cancellable_inner(
        &self,
        transcript: &str,
        language: &str,
        context: &ContextSnapshot,
        cancelled: &AtomicBool,
        source: Source,
        voice_prompt: Option<&str>,
        style_dictation: bool,
        deps: &PipelineDeps,
    ) -> Processed {
        let profile = self.select(context);
        let labs = DictationLabs::from_deps(deps);
        let corrected = self.corrected(profile, transcript, language, source, labs);
        let is_dictation = style_dictation && source == Source::Dictation;
        let style = labs.dictation_style.filter(|_| is_dictation);
        let vocabulary = self.merged_vocabulary(profile);
        let tech_terms: Option<Vec<String>> = (labs.tech_words && source == Source::Dictation)
            .then(|| vocabulary.iter().map(|entry| entry.term.clone()).collect());
        let tech_terms = tech_terms.as_deref();
        let numbers_only = numbers_only(&corrected);

        // Cleanup tagger plus deterministic English casing.
        let (corrected, tagged) = if source == Source::Dictation {
            let (cleaned, tagged) = cleanup::stage(
                labs.clean_up_what_i_say,
                &corrected,
                &cleanup::Dictation {
                    model: context.transcription_model,
                    language,
                    heard: context.heard_language.as_deref(),
                    style,
                    numbers_only,
                    cancelled,
                    vocabulary: &vocabulary,
                    screen_terms: &[],
                },
            );
            (
                english_casing::apply_if(
                    &cleaned,
                    language,
                    style,
                    numbers_only,
                    &profile.vocabulary,
                    &[],
                ),
                tagged,
            )
        } else {
            (corrected, None)
        };

        // Labs › Rewrite by voice: heard speech may carry a spoken instruction
        // that replaces the mode's rewrite with one request of its own.
        if source == Source::Dictation
            && let Some(phrase) = voice_prompt
            && let Some(instruction) = voice_prompt::instruction(&corrected, phrase)
        {
            return with_style(
                voice_prompt_processed(
                    profile,
                    &instruction,
                    &corrected,
                    context,
                    cancelled,
                    &vocabulary,
                    deps,
                ),
                style,
                is_dictation,
                language,
                tech_terms,
            );
        }

        // Labs › Paste short dictations fast: under the mode's cutoff a
        // dictation's corrected text pastes now, as a mode without a rewrite.
        // Typed text always reaches the rewrite.
        let short = profile.ai_enabled
            && !numbers_only
            && short_rewrite_chosen(
                labs.skip_short_rewrites,
                profile.skip_under_words,
                &corrected,
                source,
            );
        if !profile.ai_enabled || numbers_only || short {
            return with_style(
                Processed {
                    text: corrected,
                    nothing: false,
                    observation: tagged,
                    transformations: profile.transformations.clone(),
                },
                style,
                is_dictation,
                language,
                tech_terms,
            );
        }

        let prompt = prompt(profile, &corrected, context, &vocabulary, source);
        let (text, observation) = generate_observed(
            &prompt,
            profile.model.as_ref(),
            profile.deadline,
            cancelled,
            &profile.name,
            Instant::now(),
            &deps.rewrite,
        );
        with_style(
            Processed {
                text: text.unwrap_or(corrected),
                nothing: false,
                observation: Some(observation),
                transformations: profile.transformations.clone(),
            },
            style,
            is_dictation,
            language,
            tech_terms,
        )
    }
}

fn apply_transformations(
    processed: &mut Processed,
    deps: &PipelineDeps,
    context: &ContextSnapshot,
    cancelled: &AtomicBool,
    source: Source,
) {
    if processed.transformations.is_empty() || cancelled.load(Ordering::Acquire) {
        return;
    }
    let started = Instant::now();
    let transformed = deps.transformations.transform(
        &processed.transformations,
        &processed.text,
        context,
        cancelled,
        source,
    );
    let observation = processed
        .observation
        .get_or_insert_with(|| ProcessingObservation {
            profile: CUSTOM_TRANSFORMATIONS.into(),
            latency_ms: 0,
            model: None,
            fallback: None,
        });
    observation.latency_ms = observation
        .latency_ms
        .saturating_add(started.elapsed().as_millis() as u64);
    match transformed {
        Ok(text) => processed.text = text,
        Err(error) => observation.fallback = Some(error),
    }
}

fn with_style(
    mut processed: Processed,
    style: Option<DictationStyle>,
    is_dictation: bool,
    language: &str,
    tech_terms: Option<&[String]>,
) -> Processed {
    processed.text = style::format_dictation(&processed.text, style, is_dictation, language);
    // Verbatim keeps the model's words exactly as heard.
    if let Some(terms) = tech_terms
        && style != Some(DictationStyle::Verbatim)
    {
        processed.text = tech_words::apply_if(&processed.text, language, true, terms);
    }
    processed
}

/// The text one processing run hands the paste, History, and Paste Last, and
/// the last stage that rewrites it: the mode's transformations.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Processed {
    pub text: String,
    /// A voice prompt that deliberately asked nothing: listeners finish
    /// quietly instead of failing on empty text.
    pub nothing: bool,
    pub observation: Option<ProcessingObservation>,
    pub transformations: Vec<String>,
}

impl Processed {
    pub fn unchanged(text: &str) -> Self {
        Self {
            text: text.to_string(),
            nothing: false,
            observation: None,
            transformations: Vec::new(),
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
struct Generated {
    text: String,
    model: Option<Model>,
}

fn remaining_generation_deadline(started: Instant, deadline: Duration) -> Result<Duration, String> {
    let remaining = deadline.saturating_sub(started.elapsed());
    if remaining.is_zero() {
        Err("rewrite callback timed out".into())
    } else {
        Ok(remaining)
    }
}

fn generate_cancellable(
    prompt: &str,
    model: Option<&Model>,
    deadline: Duration,
    cancelled: &AtomicBool,
    rewrite: &RewriteClient,
) -> Result<Generated, String> {
    let started = Instant::now();
    let remaining = remaining_generation_deadline(started, deadline)?;
    let model_key = model.map(|model| format!("{}/{}", model.provider, model.id));
    let text = rewrite.rewrite(prompt, model_key.as_deref(), remaining, cancelled)?;
    Ok(Generated {
        text,
        model: model.cloned(),
    })
}

fn generate_observed(
    prompt: &str,
    model: Option<&Model>,
    deadline: Duration,
    cancelled: &AtomicBool,
    profile_name: &str,
    started: Instant,
    rewrite: &RewriteClient,
) -> (Option<String>, ProcessingObservation) {
    observed(
        generate_cancellable(prompt, model, deadline, cancelled, rewrite),
        model,
        profile_name,
        started.elapsed(),
    )
}

/// The text and observation for one rewrite. The observation names the model
/// that answered, or the one the request asked for when nothing did.
fn observed(
    result: Result<Generated, String>,
    requested: Option<&Model>,
    profile_name: &str,
    elapsed: Duration,
) -> (Option<String>, ProcessingObservation) {
    let (text, model, fallback) = match result {
        Ok(generated) => {
            let trimmed = generated.text.trim();
            let text = (!trimmed.is_empty()).then(|| trimmed.to_owned());
            let fallback = text
                .is_none()
                .then(|| "processor returned empty text".to_owned());
            (text, generated.model, fallback)
        }
        Err(error) => (None, requested.cloned(), Some(error)),
    };
    let observation = ProcessingObservation {
        profile: profile_name.into(),
        latency_ms: elapsed.as_millis() as u64,
        model: model
            .as_ref()
            .map(|model| format!("{}/{}", model.provider, model.id)),
        fallback,
    };
    (text, observation)
}

/// The transcript ahead of mode corrections. Spoken formatting, spoken
/// symbols, and filler words only apply to heard speech, so typed text skips
/// every one of them.
fn prepare_transcript(
    transcript: &str,
    language: &str,
    source: Source,
    labs: DictationLabs,
) -> String {
    if source != Source::Dictation {
        return transcript.to_owned();
    }
    let formatted;
    let transcript = if labs.spoken_formatting {
        formatted = spoken_formatting::apply(transcript, language);
        formatted.as_str()
    } else if labs.clean_up_what_i_say
        && cleanup::applies_to(language)
        && labs.dictation_style != Some(DictationStyle::Verbatim)
    {
        formatted = spoken_formatting::apply_paired_quotes(transcript);
        formatted.as_str()
    } else {
        transcript
    };
    let symbolized;
    let transcript = if labs.spoken_symbols {
        symbolized = spoken_symbols::apply(transcript, language);
        symbolized.as_str()
    } else {
        transcript
    };
    // Only English dictations drop fillers: "er" and "um" are ordinary words
    // in other languages, and "auto" says nothing about the language.
    let unfilled = filler_words::strip_if(transcript, language, labs.filler_words)
        .unwrap_or_else(|| transcript.to_owned());
    italian_cleanup::apply_if(
        &unfilled,
        language,
        labs.italian_cleanup,
        labs.dictation_style == Some(DictationStyle::Verbatim),
    )
    .unwrap_or(unfilled)
}

fn prompt(
    profile: &Profile,
    transcript: &str,
    context: &ContextSnapshot,
    vocabulary: &[VocabularyEntry],
    source: Source,
) -> String {
    let application = context.application.as_deref().unwrap_or("unknown");
    let host = context.browser_host();
    let host = host.as_deref().unwrap_or("none");
    let caret = caret_prompt::section(context, source);
    format!(
        "{PROTOCOL_PROMPT}\n\nProfile instructions:\n{}\n\n{}Foreground application: {application}\nBrowser host: {host}\n\n{caret}Raw transcript:\n<transcript>\n{transcript}\n</transcript>",
        profile.prompt,
        vocabulary_lines(vocabulary)
    )
}

/// The vocabulary as prompt lines, so a rewrite spells its terms right;
/// nothing when it is empty.
fn vocabulary_lines(vocabulary: &[VocabularyEntry]) -> String {
    if vocabulary.is_empty() {
        return String::new();
    }
    let terms = vocabulary
        .iter()
        .map(|entry| match entry.sounds_like.as_slice() {
            [] => entry.term.clone(),
            spellings => format!(
                "{} (may be transcribed as {})",
                entry.term,
                spellings.join(", ")
            ),
        })
        .collect::<Vec<_>>()
        .join("; ");
    format!("Vocabulary (spell these exactly when the speaker means them): {terms}\n\n")
}

/// One voice-prompt request instead of the mode's rewrite.
fn voice_prompt_processed(
    profile: &Profile,
    instruction: &voice_prompt::Instruction,
    corrected: &str,
    context: &ContextSnapshot,
    cancelled: &AtomicBool,
    vocabulary: &[VocabularyEntry],
    deps: &PipelineDeps,
) -> Processed {
    use voice_prompt::Instruction;
    if matches!(instruction, Instruction::Nothing) {
        return Processed {
            text: String::new(),
            nothing: true,
            observation: None,
            transformations: Vec::new(),
        };
    }
    let request = voice_prompt_request(profile, instruction, context, vocabulary);
    let (text, observation) = generate_observed(
        &request,
        profile.model.as_ref(),
        profile.deadline,
        cancelled,
        &profile.name,
        Instant::now(),
        &deps.rewrite,
    );
    voice_prompt_answer(
        instruction,
        text,
        corrected,
        &profile.transformations,
        Some(observation),
    )
}

fn voice_prompt_answer(
    instruction: &voice_prompt::Instruction,
    generated: Option<String>,
    corrected: &str,
    transformations: &[String],
    observation: Option<ProcessingObservation>,
) -> Processed {
    Processed {
        text: generated.unwrap_or_else(|| voice_prompt_fallback(instruction, corrected)),
        nothing: false,
        observation,
        transformations: transformations.to_vec(),
    }
}

/// The request one voice prompt makes: the protocol, the mode's instructions
/// as background while its rewrite is on, the vocabulary and foreground
/// context a rewrite carries, and the spoken task.
fn voice_prompt_request(
    profile: &Profile,
    instruction: &voice_prompt::Instruction,
    context: &ContextSnapshot,
    vocabulary: &[VocabularyEntry],
) -> String {
    use voice_prompt::Instruction;
    let application = context.application.as_deref().unwrap_or("unknown");
    let host = context.browser_host();
    let host = host.as_deref().unwrap_or("none");
    let background = if profile.ai_enabled && !profile.prompt.trim().is_empty() {
        format!(
            "Background instructions for this mode (the spoken instruction overrides them when they conflict):\n{}\n\n",
            profile.prompt
        )
    } else {
        String::new()
    };
    let task = match instruction {
        Instruction::Rewrite { text, prompt } => format!(
            "The speaker dictated some text, then gave an instruction about it. Apply the spoken instruction to the dictated text and return only the result.\n\nSpoken instruction:\n<instruction>\n{prompt}\n</instruction>\n\nDictated text:\n<text>\n{text}\n</text>"
        ),
        Instruction::RewriteText { text } => format!(
            "Rewrite the dictated text below so it is clear and concise. Keep its meaning, facts, numbers, and names. Return only the rewritten text.\n\nDictated text:\n<text>\n{text}\n</text>"
        ),
        Instruction::Write { prompt } => format!(
            "The speaker asked you to write something. Write exactly what the spoken instruction asks for and return only that text.\n\nSpoken instruction:\n<instruction>\n{prompt}\n</instruction>"
        ),
        Instruction::Nothing => unreachable!("nothing is never asked"),
    };
    format!(
        "{PROTOCOL_PROMPT}\n\n{background}{}Foreground application: {application}\nBrowser host: {host}\n\n{task}",
        vocabulary_lines(vocabulary)
    )
}

/// What a failed, empty, or timed-out voice prompt pastes.
fn voice_prompt_fallback(instruction: &voice_prompt::Instruction, corrected: &str) -> String {
    use voice_prompt::Instruction;
    match instruction {
        Instruction::Rewrite { text, .. } | Instruction::RewriteText { text } => text.clone(),
        Instruction::Write { .. } => corrected.to_owned(),
        Instruction::Nothing => String::new(),
    }
}

fn short_rewrite_chosen(lab: bool, under_words: u32, text: &str, source: Source) -> bool {
    lab && source == Source::Dictation && short_rewrite_skips(text, under_words)
}

fn short_rewrite_skips(text: &str, under_words: u32) -> bool {
    under_words > 0 && short_rewrite_words(text) < under_words as usize
}

fn short_rewrite_words(text: &str) -> usize {
    text.split_whitespace()
        .map(|token| {
            let unspaced = token.chars().filter(|c| unspaced_script(*c)).count();
            let spaced = token
                .split(unspaced_script)
                .any(|part| part.chars().any(char::is_alphanumeric));
            unspaced + usize::from(spaced)
        })
        .sum()
}

fn unspaced_script(c: char) -> bool {
    matches!(c as u32,
        0x3040..=0x30FF
        | 0x3400..=0x4DBF
        | 0x4E00..=0x9FFF
        | 0xF900..=0xFAFF
        | 0x20000..=0x2FFFF
    )
}

// Processor tests (TDD first).

#[cfg(test)]
mod tests {
    use std::sync::Arc;
    use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
    use std::time::Duration;

    use super::*;
    use crate::compat::TransformClient;
    use crate::config::{
        DictationMode, DictationPostProcessing as PostProcessingSettings,
        DictationProcessingSettings, DictationStyle, LabsSettings, TextReplacement,
    };
    use crate::dictation::context::ContextSnapshot;
    use crate::dictation::vocabulary::VocabularyEntry;
    use crate::rewrite::RewriteClient;
    use crate::rewrite::test_support::spawn;

    fn context(application: &str, host: Option<&str>) -> ContextSnapshot {
        ContextSnapshot {
            application: Some(application.into()),
            browser_host: host
                .map(|host| crate::dictation::modes::canonical_host(host).unwrap_or_default()),
            ..Default::default()
        }
    }

    fn deps() -> PipelineDeps {
        PipelineDeps {
            labs: LabsSettings::default(),
            clean_up_what_i_say: false,
            rewrite: RewriteClient::default(),
            transformations: Arc::new(crate::compat::NoopTransformClient),
        }
    }

    #[test]
    fn browser_host_beats_application_and_application_beats_default() {
        let profiles = Profiles::new(Profile::new("default", "default prompt").ai_enabled(true))
            .application("Slack", Profile::new("slack", "slack prompt"))
            .browser_host("x.com", Profile::new("x", "x prompt"));
        assert_eq!(
            profiles
                .select(&context("Brave Browser", Some("https://x.com/home")))
                .name(),
            "x"
        );
        assert_eq!(profiles.select(&context("Slack", None)).name(), "slack");
        assert_eq!(profiles.select(&context("Zed", None)).name(), "default");
    }

    #[test]
    fn prompt_contains_only_current_transcript_and_selected_context() {
        let profile = Profile::new("default", "Rewrite freely.");
        let prompt = prompt(
            &profile,
            "This is the current transcript.",
            &context("Slack", None),
            &[],
            Source::Dictation,
        );
        assert!(prompt.contains("Rewrite freely."));
        assert!(prompt.contains("Foreground application: Slack"));
        assert!(prompt.contains("This is the current transcript."));
        assert!(!prompt.contains("Vocabulary"));
    }

    #[test]
    fn a_prompt_without_caret_text_is_byte_for_byte_todays_prompt() {
        let expected = [
            PROTOCOL_PROMPT,
            "\n\nProfile instructions:\nRewrite freely.\n\nForeground application: Slack\n\
             Browser host: none\n\nRaw transcript:\n<transcript>\n\
             This is the current transcript.\n</transcript>",
        ]
        .concat();
        let prompt = prompt(
            &Profile::new("default", "Rewrite freely."),
            "This is the current transcript.",
            &context("Slack", None),
            &[],
            Source::Dictation,
        );
        assert_eq!(prompt, expected);
    }

    #[test]
    fn prompt_names_vocabulary_terms_and_their_mistranscriptions() {
        let vocabulary = [
            VocabularyEntry {
                term: "cappuccino".into(),
                sounds_like: vec!["capuchin".into(), "cap a chino".into()],
            },
            VocabularyEntry {
                term: "Rune".into(),
                sounds_like: vec![],
            },
        ];
        let prompt = prompt(
            &Profile::new("default", "Rewrite freely."),
            "Ship the avatar change.",
            &context("Slack", None),
            &vocabulary,
            Source::Dictation,
        );
        assert!(prompt.contains(
            "Vocabulary (spell these exactly when the speaker means them): cappuccino (may be \
             transcribed as capuchin, cap a chino); Rune\n\nForeground application: Slack"
        ));
    }

    #[test]
    fn speech_preparation_precedes_global_and_mode_corrections() {
        let pair = |from: &str, to: &str| TextReplacement {
            matched_phrase: from.into(),
            output: to.into(),
        };
        let settings = DictationProcessingSettings {
            default_mode: DictationMode {
                replacements: vec![pair("comma", "WRONG"), pair("thanks", "thank you")],
                ..Default::default()
            },
            modes: vec![DictationMode {
                applications: vec!["Notes".into()],
                replacements: vec![pair("thank you", "cheers")],
                ..Default::default()
            }],
        };
        let profiles = Profiles::from_config(&settings, &Dictionary::default());
        let profile = profiles.select(&context("Notes", None));
        let labs = DictationLabs {
            spoken_formatting: false,
            spoken_symbols: true,
            filler_words: false,
            italian_cleanup: false,
            clean_up_what_i_say: false,
            dictation_style: None,
            skip_short_rewrites: false,
            tech_words: false,
        };
        assert_eq!(
            profiles.corrected(profile, "done comma thanks", "en", Source::Dictation, labs),
            "done, cheers"
        );
        assert_eq!(
            profiles.corrected(profile, "done comma thanks", "en", Source::TypedText, labs),
            "done WRONG cheers"
        );
    }

    #[test]
    fn cleanup_runs_after_replacements_and_keeps_protected_terms() {
        let settings = DictationProcessingSettings {
            default_mode: DictationMode {
                replacements: vec![TextReplacement {
                    matched_phrase: "ravi".into(),
                    output: "Ravi".into(),
                }],
                ..Default::default()
            },
            ..Default::default()
        };
        let profiles = Profiles::from_config(&settings, &Dictionary::default());
        let mut deps = deps();
        deps.clean_up_what_i_say = true;
        deps.labs.dictation_style = true;
        deps.labs.dictation_style_choice = DictationStyle::Polished;
        crate::dictation::cleanup::stand_in_v2(Some(Ok(&["um", "so"])));
        let processed = profiles.process_cancellable(
            "Um, so call ravi on Thursday.",
            "en",
            &context("Zed", None),
            &AtomicBool::new(false),
            Source::Dictation,
            &deps,
        );
        crate::dictation::cleanup::stand_in_v2(None);
        assert_eq!(processed.text, "Call Ravi on Thursday.");
        let observation = processed.observation.as_ref().unwrap();
        assert_eq!(observation.profile, "Clean up what I say");
        assert_eq!((&observation.model, &observation.fallback), (&None, &None));
    }

    #[test]
    fn mode_vocabulary_merges_with_dictionary_and_reaches_prompt() {
        let settings = DictationProcessingSettings {
            modes: vec![DictationMode {
                name: "Notes".into(),
                applications: vec!["Notes".into()],
                vocabulary: vec![VocabularyEntry {
                    term: "Rune".into(),
                    sounds_like: vec!["roon".into()],
                }],
                ..Default::default()
            }],
            ..Default::default()
        };
        let dictionary = Dictionary::new(vec![VocabularyEntry {
            term: "Omarchy".into(),
            sounds_like: vec![],
        }]);
        let profiles = Profiles::from_config(&settings, &dictionary);
        let context = context("Notes", None);
        let vocabulary = profiles.vocabulary_for(&context);
        assert_eq!(
            vocabulary
                .iter()
                .map(|e| e.term.as_str())
                .collect::<Vec<_>>(),
            ["Rune", "Omarchy"]
        );
        let profile = profiles.select(&context);
        let prompt = prompt(profile, "ship it", &context, &vocabulary, Source::Dictation);
        assert!(
            prompt.contains("Rune (may be transcribed as roon)"),
            "{prompt}"
        );
        assert!(prompt.contains("Omarchy"), "{prompt}");
    }

    #[test]
    fn numbers_only_transcripts_skip_the_rewrite() {
        let settings = DictationProcessingSettings {
            default_mode: DictationMode {
                post_processing: PostProcessingSettings {
                    enabled: true,
                    ..Default::default()
                },
                ..Default::default()
            },
            ..Default::default()
        };
        let profiles = Profiles::from_config(&settings, &Dictionary::default());
        let mut deps = deps();
        deps.rewrite = RewriteClient::with_endpoint("http://127.0.0.1:1", "t");
        let processed = profiles.process_cancellable(
            "one two three four five",
            "en",
            &context("Zed", None),
            &AtomicBool::new(false),
            Source::Dictation,
            &deps,
        );
        assert_eq!(processed.text, "one two three four five");
        assert!(processed.observation.is_none());
    }

    #[test]
    fn a_dictation_under_the_cutoff_skips_the_rewrite() {
        let mode = DictationMode {
            name: "Terminal".into(),
            post_processing: PostProcessingSettings {
                enabled: true,
                skip_under_words: 10,
                ..PostProcessingSettings::default()
            },
            ..Default::default()
        };
        let profiles = Profiles::from_config(
            &DictationProcessingSettings {
                default_mode: mode,
                ..Default::default()
            },
            &Dictionary::default(),
        );
        let mut deps = deps();
        deps.labs.skip_short_rewrites = true;
        deps.rewrite = RewriteClient::with_endpoint("http://127.0.0.1:1", "t");
        let processed = profiles.process_cancellable(
            "Sounds good, ship it.",
            "en",
            &context("Zed", None),
            &AtomicBool::new(false),
            Source::Dictation,
            &deps,
        );
        assert_eq!(processed.text, "Sounds good, ship it.");
        assert!(processed.observation.is_none(), "no rewrite ran");

        // Typed text under the cutoff still reaches the rewrite (which fails
        // against the unused endpoint and records a fallback).
        let typed = profiles.process_cancellable(
            "Sounds good, ship it.",
            "en",
            &context("Zed", None),
            &AtomicBool::new(false),
            Source::TypedText,
            &deps,
        );
        assert!(
            typed
                .observation
                .is_some_and(|seen| seen.fallback.is_some()),
            "typed text reached the rewrite"
        );
    }

    #[test]
    fn a_numbers_only_dictation_skips_the_cleanup() {
        let settings = DictationProcessingSettings {
            default_mode: DictationMode {
                post_processing: PostProcessingSettings {
                    enabled: true,
                    ..Default::default()
                },
                ..Default::default()
            },
            ..Default::default()
        };
        let profiles = Profiles::from_config(&settings, &Dictionary::default());
        let mut deps = deps();
        deps.clean_up_what_i_say = true;
        deps.rewrite = RewriteClient::with_endpoint("http://127.0.0.1:1", "t");
        crate::dictation::cleanup::stand_in_v2(Some(Ok(&["one"])));
        let processed = profiles.process_cancellable(
            "one two three four five",
            "en",
            &context("Zed", None),
            &AtomicBool::new(false),
            Source::Dictation,
            &deps,
        );
        crate::dictation::cleanup::stand_in_v2(None);
        assert_eq!(processed.text, "one two three four five");
        assert!(processed.observation.is_none());
    }

    #[test]
    fn typed_text_never_reaches_the_dictation_cleanup_or_casing() {
        let profiles = Profiles::from_config(
            &DictationProcessingSettings::default(),
            &Dictionary::default(),
        );
        let mut deps = deps();
        deps.clean_up_what_i_say = true;
        crate::dictation::cleanup::stand_in_v2(Some(Ok(&["um"])));
        let processed = profiles.process_cancellable(
            "Um, i think so.",
            "en",
            &context("Zed", None),
            &AtomicBool::new(false),
            Source::TypedText,
            &deps,
        );
        crate::dictation::cleanup::stand_in_v2(None);
        assert_eq!(processed.text, "Um, i think so.");
        assert!(processed.observation.is_none());
    }

    #[test]
    fn english_casing_runs_after_cleanup_and_skips_non_english_verbatim_typed() {
        let profiles = Profiles::from_config(
            &DictationProcessingSettings::default(),
            &Dictionary::default(),
        );
        let ctx = context("Zed", None);
        let cancelled = AtomicBool::new(false);
        let said = "yeah i don't know. and the canvas UI could be nicer And sort of clean";
        let expected = "yeah I don't know. And the canvas UI could be nicer and sort of clean";
        let processed =
            profiles.process_cancellable(said, "en", &ctx, &cancelled, Source::Dictation, &deps());
        assert_eq!(processed.text, expected);
        assert!(processed.observation.is_none());

        let mut verbatim = deps();
        verbatim.labs.dictation_style = true;
        verbatim.labs.dictation_style_choice = DictationStyle::Verbatim;
        let processed = profiles.process_cancellable(
            said,
            "en",
            &ctx,
            &cancelled,
            Source::Dictation,
            &verbatim,
        );
        assert_eq!(processed.text, said);

        let italian = profiles.process_cancellable(
            "dimmi i nomi. e poi And vai",
            "it",
            &ctx,
            &cancelled,
            Source::Dictation,
            &deps(),
        );
        assert_eq!(italian.text, "dimmi i nomi. e poi And vai");
    }

    #[test]
    fn dictation_style_writes_dictation_and_leaves_typed_text_and_api_alone() {
        let mut deps = deps();
        deps.labs.dictation_style = true;
        deps.labs.dictation_style_choice = DictationStyle::Casual;
        let profiles = Profiles::from_config(
            &DictationProcessingSettings::default(),
            &Dictionary::default(),
        );
        let ctx = context("Zed", None);
        let cancelled = AtomicBool::new(false);
        let dictated = profiles.process_cancellable(
            "Um, I'll call Ravi.",
            "en",
            &ctx,
            &cancelled,
            Source::Dictation,
            &deps,
        );
        assert_eq!(dictated.text, "i'll call Ravi");
        let typed = profiles.process_cancellable(
            "Um, I'll call Ravi.",
            "en",
            &ctx,
            &cancelled,
            Source::TypedText,
            &deps,
        );
        assert_eq!(typed.text, "Um, I'll call Ravi.");
        let api = profiles.process_api_cancellable(
            "Um, I'll call Ravi.",
            "en",
            &ctx,
            &cancelled,
            Source::Dictation,
            &deps,
        );
        assert_eq!(api.text, "Um, I'll call Ravi.");
    }

    #[test]
    fn tech_terms_spell_the_final_text_unless_verbatim() {
        let profiles = Profiles::from_config(
            &DictationProcessingSettings::default(),
            &Dictionary::default(),
        );
        let ctx = context("Zed", None);
        let cancelled = AtomicBool::new(false);
        let mut tech = deps();
        tech.labs.tech_words = true;
        let processed = profiles.process_cancellable(
            "open a p r for the api",
            "en",
            &ctx,
            &cancelled,
            Source::Dictation,
            &tech,
        );
        assert_eq!(processed.text, "open a PR for the API");

        let mut verbatim = tech.clone();
        verbatim.labs.dictation_style = true;
        verbatim.labs.dictation_style_choice = DictationStyle::Verbatim;
        let processed = profiles.process_cancellable(
            "open a p r for the api",
            "en",
            &ctx,
            &cancelled,
            Source::Dictation,
            &verbatim,
        );
        assert_eq!(processed.text, "open a p r for the api");

        let typed = profiles.process_cancellable(
            "open a p r for the api",
            "en",
            &ctx,
            &cancelled,
            Source::TypedText,
            &tech,
        );
        assert_eq!(typed.text, "open a p r for the api");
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

    struct Failing;

    impl TransformClient for Failing {
        fn transform(
            &self,
            _ids: &[String],
            _text: &str,
            _context: &ContextSnapshot,
            _cancelled: &AtomicBool,
            _source: Source,
        ) -> Result<String, String> {
            Err("transform failed".into())
        }
    }

    #[test]
    fn transformations_run_after_corrections_style_and_tech_words() {
        let settings = DictationProcessingSettings {
            default_mode: DictationMode {
                replacements: vec![TextReplacement {
                    matched_phrase: "open code".into(),
                    output: "OpenCode".into(),
                }],
                transformations: vec!["lowercase".into()],
                post_processing: PostProcessingSettings {
                    enabled: true,
                    ..Default::default()
                },
                ..Default::default()
            },
            ..Default::default()
        };
        let profiles = Profiles::from_config(&settings, &Dictionary::default());
        let mut deps = deps();
        deps.rewrite = RewriteClient::with_endpoint("http://127.0.0.1:1", "t");
        deps.transformations = Arc::new(Lowercase);
        // The rewrite fails against the unused endpoint and keeps corrected text.
        let processed = profiles.process_cancellable(
            "Use open code.",
            "en",
            &context("Zed", None),
            &AtomicBool::new(false),
            Source::Dictation,
            &deps,
        );
        assert_eq!(processed.text, "use opencode.");
        assert_eq!(processed.transformations, ["lowercase"]);
        let observation = processed.observation.as_ref().unwrap();
        assert!(observation.fallback.is_some(), "rewrite fell back");
    }

    #[test]
    fn a_failing_transformation_keeps_text_and_records_fallback() {
        let settings = DictationProcessingSettings {
            default_mode: DictationMode {
                transformations: vec!["broken".into()],
                ..Default::default()
            },
            ..Default::default()
        };
        let profiles = Profiles::from_config(&settings, &Dictionary::default());
        let mut deps = deps();
        deps.transformations = Arc::new(Failing);
        let processed = profiles.process_cancellable(
            "Keep OpenCode Exact.",
            "en",
            &context("Zed", None),
            &AtomicBool::new(false),
            Source::Dictation,
            &deps,
        );
        assert_eq!(processed.text, "Keep OpenCode Exact.");
        assert_eq!(processed.transformations, ["broken"]);
        let observation = processed.observation.unwrap();
        assert_eq!(observation.profile, CUSTOM_TRANSFORMATIONS);
        assert_eq!(observation.fallback.as_deref(), Some("transform failed"));
    }

    #[test]
    fn empty_transformations_never_call_the_client() {
        struct Counting(AtomicUsize);
        impl TransformClient for Counting {
            fn transform(
                &self,
                _ids: &[String],
                text: &str,
                _context: &ContextSnapshot,
                _cancelled: &AtomicBool,
                _source: Source,
            ) -> Result<String, String> {
                self.0.fetch_add(1, Ordering::SeqCst);
                Ok(text.to_owned())
            }
        }
        let client = Arc::new(Counting(AtomicUsize::new(0)));
        let mut deps = deps();
        deps.transformations = client.clone();
        let profiles = Profiles::from_config(
            &DictationProcessingSettings::default(),
            &Dictionary::default(),
        );
        let processed = profiles.process_cancellable(
            "Hello.",
            "en",
            &context("Zed", None),
            &AtomicBool::new(false),
            Source::Dictation,
            &deps,
        );
        assert_eq!(processed.text, "Hello.");
        assert_eq!(client.0.load(Ordering::SeqCst), 0);
        assert!(processed.observation.is_none());
    }

    fn rewrite_profiles(prompt: &str, model: Option<&str>) -> Profiles {
        Profiles::from_config(
            &DictationProcessingSettings {
                default_mode: DictationMode {
                    post_processing: PostProcessingSettings {
                        enabled: true,
                        prompt: prompt.into(),
                        model: model.map(str::to_owned),
                        deadline_seconds: 2,
                        ..PostProcessingSettings::default()
                    },
                    ..Default::default()
                },
                ..Default::default()
            },
            &Dictionary::default(),
        )
    }

    #[test]
    fn rewrite_callback_success_replaces_corrected_text() {
        let server = spawn(200, r#"{"text":"rewritten"}"#, Duration::ZERO);
        let profiles = rewrite_profiles("Make it crisp.", Some("openai/gpt-4o-mini"));
        let mut deps = deps();
        deps.rewrite = RewriteClient::with_endpoint(server.url.clone(), "token");
        let processed = profiles.process_cancellable(
            "use open code",
            "en",
            &context("Slack", None),
            &AtomicBool::new(false),
            Source::Dictation,
            &deps,
        );
        assert_eq!(processed.text, "rewritten");
        let observation = processed.observation.unwrap();
        assert_eq!(observation.profile, "Global");
        assert_eq!(observation.model.as_deref(), Some("openai/gpt-4o-mini"));
        assert_eq!(observation.fallback, None);
        let requests = server.requests.lock().unwrap();
        let body: serde_json::Value = serde_json::from_slice(&requests[0].body).unwrap();
        assert_eq!(body["model"], "openai/gpt-4o-mini");
        assert!(body["prompt"].as_str().unwrap().contains("Make it crisp."));
        assert!(body["prompt"].as_str().unwrap().contains("use open code"));
        assert!(
            body["prompt"]
                .as_str()
                .unwrap()
                .contains("Foreground application: Slack")
        );
    }

    #[test]
    fn rewrite_failure_keeps_corrected_text_and_records_fallback() {
        let server = spawn(500, r#"{"error":"provider failed"}"#, Duration::ZERO);
        let profiles = rewrite_profiles("Rewrite.", None);
        let mut deps = deps();
        deps.rewrite = RewriteClient::with_endpoint(server.url.clone(), "token");
        let processed = profiles.process_cancellable(
            "use open code",
            "en",
            &context("Slack", None),
            &AtomicBool::new(false),
            Source::Dictation,
            &deps,
        );
        assert_eq!(processed.text, "use open code");
        let observation = processed.observation.unwrap();
        assert_eq!(observation.profile, "Global");
        assert!(observation.fallback.unwrap().contains("provider failed"));
        let requests = server.requests.lock().unwrap();
        let body: serde_json::Value = serde_json::from_slice(&requests[0].body).unwrap();
        assert!(body.get("model").is_none(), "{body}");
    }

    #[test]
    fn rewrite_timeout_keeps_corrected_text_and_records_fallback() {
        let server = spawn(200, r#"{"text":"late"}"#, Duration::from_millis(500));
        let profiles = Profiles::new(
            Profile::new("Global", "Rewrite.")
                .ai_enabled(true)
                .deadline(Duration::from_millis(100)),
        );
        let mut deps = deps();
        deps.rewrite = RewriteClient::with_endpoint(server.url.clone(), "token");
        let processed = profiles.process_cancellable(
            "use open code",
            "en",
            &context("Slack", None),
            &AtomicBool::new(false),
            Source::Dictation,
            &deps,
        );
        assert_eq!(processed.text, "use open code");
        let observation = processed.observation.unwrap();
        assert!(observation.fallback.unwrap().contains("timed out"));
    }

    #[test]
    fn voice_prompt_request_and_fallbacks_match_hex() {
        use crate::dictation::voice_prompt::Instruction;
        let instruction = crate::dictation::voice_prompt::instruction(
            "We ship Friday. rewrite this make it formal",
            "rewrite this",
        )
        .unwrap();
        let vocabulary = [VocabularyEntry {
            term: "Rune".into(),
            sounds_like: vec!["roon".into()],
        }];
        let rewrite = Profile::new("Mode", "Keep it short.").ai_enabled(true);
        let request = voice_prompt_request(
            &rewrite,
            &instruction,
            &context("Slack", Some("https://x.com/home")),
            &vocabulary,
        );
        assert!(request.contains("Keep it short."), "{request}");
        assert!(request.contains("make it formal"), "{request}");
        assert!(request.contains("We ship Friday"), "{request}");
        assert!(
            request.contains("Foreground application: Slack"),
            "{request}"
        );
        assert!(request.contains("Browser host: x.com"), "{request}");
        assert!(
            request.contains("Rune (may be transcribed as roon)"),
            "{request}"
        );
        assert!(request.contains(PROTOCOL_PROMPT), "{request}");
        let plain = voice_prompt_request(
            &Profile::new("Mode", "Keep it short."),
            &instruction,
            &context("Slack", None),
            &[],
        );
        assert!(!plain.contains("Keep it short."), "{plain}");

        let both = crate::dictation::voice_prompt::instruction(
            "Ship it. rewrite this make it formal",
            "rewrite this",
        )
        .unwrap();
        assert_eq!(
            voice_prompt_fallback(&both, "Ship it. rewrite this make it formal"),
            "Ship it."
        );
        let prompt_only = crate::dictation::voice_prompt::instruction(
            "rewrite this an email to Bob",
            "rewrite this",
        )
        .unwrap();
        assert_eq!(
            voice_prompt_fallback(&prompt_only, "rewrite this an email to Bob"),
            "rewrite this an email to Bob"
        );
        let text_only = crate::dictation::voice_prompt::instruction(
            "We ship Friday. rewrite this",
            "rewrite this",
        )
        .unwrap();
        let request = voice_prompt_request(
            &Profile::new("Mode", ""),
            &text_only,
            &context("Zed", None),
            &[],
        );
        assert!(request.contains("Rewrite the dictated text below so it is clear and concise"));
        assert!(!request.contains("<instruction>"));
        assert!(matches!(instruction, Instruction::Rewrite { .. }));
    }

    #[test]
    fn a_voice_prompt_that_asks_nothing_pastes_nothing_and_skips_transformations() {
        let settings = DictationProcessingSettings {
            default_mode: DictationMode {
                transformations: vec!["lowercase".into()],
                ..Default::default()
            },
            ..Default::default()
        };
        let profiles = Profiles::from_config(&settings, &Dictionary::default());
        let mut deps = deps();
        deps.labs.voice_prompt = true;
        let processed = profiles.process_cancellable(
            "rewrite this thanks a lot",
            "en",
            &context("Zed", None),
            &AtomicBool::new(false),
            Source::Dictation,
            &deps,
        );
        assert_eq!(processed.text, "");
        assert!(processed.nothing, "the listeners finish quietly");
        assert!(processed.transformations.is_empty());
    }

    #[test]
    fn a_spoken_instruction_replaces_the_rewrite_and_carries_context() {
        let server = spawn(200, r#"{"text":"Make it formal."}"#, Duration::ZERO);
        let profiles = Profiles::from_config(
            &DictationProcessingSettings::default(),
            &Dictionary::default(),
        );
        let mut deps = deps();
        deps.labs.voice_prompt = true;
        deps.rewrite = RewriteClient::with_endpoint(server.url.clone(), "token");
        let processed = profiles.process_cancellable(
            "Ship it Friday. rewrite this make it formal.",
            "en",
            &context("Slack", Some("https://x.com/home")),
            &AtomicBool::new(false),
            Source::Dictation,
            &deps,
        );
        assert_eq!(processed.text, "Make it formal.");
        let requests = server.requests.lock().unwrap();
        assert_eq!(requests.len(), 1);
        let body: serde_json::Value = serde_json::from_slice(&requests[0].body).unwrap();
        let prompt = body["prompt"].as_str().unwrap();
        assert!(prompt.contains("Spoken instruction:"), "{prompt}");
        assert!(prompt.contains("make it formal."), "{prompt}");
        assert!(prompt.contains("Ship it Friday."), "{prompt}");
        assert!(prompt.contains("Foreground application: Slack"), "{prompt}");
        assert!(prompt.contains("Browser host: x.com"), "{prompt}");
    }

    #[test]
    fn a_failed_voice_prompt_pastes_its_text_or_the_whole_transcript() {
        let server = spawn(500, r#"{"error":"offline"}"#, Duration::ZERO);
        let profiles = Profiles::from_config(
            &DictationProcessingSettings::default(),
            &Dictionary::default(),
        );
        let mut deps = deps();
        deps.labs.voice_prompt = true;
        deps.rewrite = RewriteClient::with_endpoint(server.url.clone(), "token");
        let processed = profiles.process_cancellable(
            "Ship it. rewrite this make it formal",
            "en",
            &context("Slack", None),
            &AtomicBool::new(false),
            Source::Dictation,
            &deps,
        );
        assert_eq!(processed.text, "Ship it.");
        assert!(!processed.nothing);
        let observation = processed.observation.unwrap();
        assert!(observation.fallback.is_some());
    }

    #[test]
    fn disabled_voice_prompt_leaves_processing_alone() {
        let profiles = Profiles::from_config(
            &DictationProcessingSettings::default(),
            &Dictionary::default(),
        );
        let processed = profiles.process_cancellable(
            "We ship Friday. rewrite this make it formal",
            "en",
            &context("Zed", None),
            &AtomicBool::new(false),
            Source::Dictation,
            &deps(),
        );
        assert_eq!(
            processed.text,
            "We ship Friday. Rewrite this make it formal"
        );
        assert!(!processed.nothing);
    }

    #[test]
    fn prepare_transcript_applies_speech_labs_only_to_dictation() {
        let labs = DictationLabs {
            spoken_formatting: true,
            spoken_symbols: true,
            filler_words: true,
            italian_cleanup: true,
            clean_up_what_i_say: false,
            dictation_style: None,
            skip_short_rewrites: false,
            tech_words: true,
        };
        let speech = "um first new line done comma thanks";
        let dictated = prepare_transcript(speech, "en", Source::Dictation, labs);
        assert!(dictated.contains('\n'), "{dictated}");
        assert!(dictated.contains(", "), "{dictated}");
        assert!(!dictated.to_lowercase().contains("um "), "{dictated}");
        assert!(!dictated.contains("new line"), "{dictated}");
        assert!(!dictated.contains("comma"), "{dictated}");
        assert_eq!(
            prepare_transcript(speech, "en", Source::TypedText, labs),
            speech
        );
        assert_eq!(
            prepare_transcript(speech, "en", Source::Dictation, DictationLabs::default()),
            speech
        );
    }

    #[test]
    fn clean_up_italian_tidies_italian_dictations_only() {
        let on = DictationLabs {
            italian_cleanup: true,
            ..DictationLabs::default()
        };
        let said = "Ehm, perchè non vieni? Mmm, un pò tardi.";
        let tidied = "Perché non vieni? Un po' tardi.";
        assert_eq!(
            prepare_transcript(said, "it", Source::Dictation, on),
            tidied
        );
        assert_eq!(
            prepare_transcript(said, "it-IT", Source::Dictation, on),
            tidied
        );
        for language in ["en", "es", "auto"] {
            assert_eq!(
                prepare_transcript(said, language, Source::Dictation, on),
                said,
                "{language}"
            );
        }
        assert_eq!(prepare_transcript(said, "it", Source::TypedText, on), said);
        let verbatim = DictationLabs {
            dictation_style: Some(DictationStyle::Verbatim),
            ..on
        };
        assert_eq!(
            prepare_transcript(said, "it", Source::Dictation, verbatim),
            said
        );
    }

    #[test]
    fn cleanup_applies_only_paired_quotes_without_spoken_formatting() {
        let raw = "quote weekly sync unquote new line period";
        let labs = DictationLabs {
            clean_up_what_i_say: true,
            ..DictationLabs::default()
        };
        assert_eq!(
            prepare_transcript(raw, "en", Source::Dictation, labs),
            "\"weekly sync\" new line period"
        );
        assert_eq!(prepare_transcript(raw, "en", Source::TypedText, labs), raw);
        assert_eq!(
            prepare_transcript(raw, "en", Source::Dictation, DictationLabs::default()),
            raw
        );
    }

    #[test]
    fn short_rewrite_counts_words_across_scripts() {
        assert_eq!(short_rewrite_words(""), 0);
        assert_eq!(short_rewrite_words("Sounds good."), 2);
        assert_eq!(
            short_rewrite_words("Run rust-analyzer — then commit, please."),
            5
        );
        assert_eq!(short_rewrite_words("我们明天开会"), 6);
        assert_eq!(short_rewrite_words("Hex で文字起こし"), 7);
        assert!(short_rewrite_chosen(
            true,
            10,
            "Sounds good.",
            Source::Dictation
        ));
        assert!(!short_rewrite_chosen(
            true,
            10,
            "Sounds good.",
            Source::TypedText
        ));
        assert!(!short_rewrite_chosen(
            false,
            10,
            "Sounds good.",
            Source::Dictation
        ));
        assert!(!short_rewrite_chosen(
            true,
            2,
            "Sounds good.",
            Source::Dictation
        ));
        assert!(!short_rewrite_chosen(
            true,
            0,
            "Sounds good.",
            Source::Dictation
        ));
    }

    #[test]
    fn observed_names_model_and_fallback_matches_hex() {
        let model = Model {
            provider: "anthropic".into(),
            id: "claude-haiku-4-5".into(),
            variant: None,
        };
        let (text, observation) = observed(
            Ok(Generated {
                text: "  rewritten  ".into(),
                model: Some(model.clone()),
            }),
            None,
            "Chat",
            Duration::from_millis(120),
        );
        assert_eq!(text.as_deref(), Some("rewritten"));
        assert_eq!(
            observation.model.as_deref(),
            Some("anthropic/claude-haiku-4-5")
        );
        assert_eq!(observation.fallback, None);
        assert_eq!(observation.latency_ms, 120);

        let (text, observation) = observed(
            Ok(Generated {
                text: "   ".into(),
                model: Some(model.clone()),
            }),
            None,
            "Chat",
            Duration::ZERO,
        );
        assert_eq!(text, None);
        assert_eq!(
            observation.fallback.as_deref(),
            Some("processor returned empty text")
        );

        let (text, observation) =
            observed(Err("boom".into()), Some(&model), "Chat", Duration::ZERO);
        assert_eq!(text, None);
        assert_eq!(
            observation.model.as_deref(),
            Some("anthropic/claude-haiku-4-5")
        );
        assert_eq!(observation.fallback.as_deref(), Some("boom"));
    }

    #[test]
    fn model_key_must_have_provider_slash_and_variant_is_preserved() {
        let settings = PostProcessingSettings {
            enabled: true,
            model: Some("openai/gpt-4o-mini".into()),
            variant: Some("minimal".into()),
            ..Default::default()
        };
        let profile = Profile::configured("Mode", ReplacementSet::default(), Vec::new(), &settings);
        assert_eq!(
            profile.model,
            Some(Model {
                provider: "openai".into(),
                id: "gpt-4o-mini".into(),
                variant: Some("minimal".into()),
            })
        );
        let malformed = PostProcessingSettings {
            model: Some("no-slash".into()),
            ..settings
        };
        let profile =
            Profile::configured("Mode", ReplacementSet::default(), Vec::new(), &malformed);
        assert_eq!(profile.model, None);
        assert_eq!(profile.deadline, Duration::from_secs(30));
    }

    #[test]
    fn clean_up_what_i_say_cleans_english_dictation_only() {
        let settings = DictationProcessingSettings::default();
        let profiles = Profiles::from_config(&settings, &Dictionary::default());
        let ctx = context("Zed", None);
        let cancelled = AtomicBool::new(false);
        let mut deps = deps();
        deps.clean_up_what_i_say = true;
        let said = "Um, so we go";
        crate::dictation::cleanup::stand_in_v2(Some(Ok(&["um", "so"])));
        let english =
            profiles.process_cancellable(said, "en", &ctx, &cancelled, Source::Dictation, &deps);
        assert_eq!(english.text, "We go");
        let spanish =
            profiles.process_cancellable(said, "es", &ctx, &cancelled, Source::Dictation, &deps);
        assert_eq!(spanish.text, said);
        let auto =
            profiles.process_cancellable(said, "auto", &ctx, &cancelled, Source::Dictation, &deps);
        assert_eq!(auto.text, said);
        let auto_en = ContextSnapshot {
            heard_language: Some("en".into()),
            ..ctx
        };
        let auto = profiles.process_cancellable(
            said,
            "auto",
            &auto_en,
            &cancelled,
            Source::Dictation,
            &deps,
        );
        assert_eq!(auto.text, "We go");
        crate::dictation::cleanup::stand_in_v2(None);
    }

    #[test]
    fn a_cleanup_tagger_that_cannot_answer_keeps_corrected_text() {
        let profiles = Profiles::from_config(
            &DictationProcessingSettings::default(),
            &Dictionary::default(),
        );
        let mut deps = deps();
        deps.clean_up_what_i_say = true;
        crate::dictation::cleanup::stand_in_v2(Some(Err(
            crate::dictation::cleanup::Skip::NotInstalled,
        )));
        let processed = profiles.process_cancellable(
            "Um, so we go",
            "en",
            &context("Zed", None),
            &AtomicBool::new(false),
            Source::Dictation,
            &deps,
        );
        crate::dictation::cleanup::stand_in_v2(None);
        assert_eq!(processed.text, "Um, so we go");
        let observation = processed.observation.unwrap();
        assert_eq!(observation.profile, "Clean up what I say");
        assert_eq!(
            observation.fallback.as_deref(),
            Some("the cleanup model is not installed")
        );
    }
}
