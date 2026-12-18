//! Dictation state, SSE-style events and the bounded broadcast bus.
//!
//! Events carry the active dictation's `id` where one is active and follow
//! the JSON shapes Dive's daemon and CLI subscribe to: `state`, `partial`,
//! `level`, `speech-start`, `silence`, `result` and `error`.

use std::fmt;
use std::sync::mpsc::{self, Receiver, SyncSender, TrySendError};
use std::sync::{Arc, Mutex};

use serde::{Deserialize, Serialize};

use crate::compat::ProcessingObservation;

/// How many future events each subscriber may queue before it is dropped as a
/// laggard. Bounded so an unread SSE connection can never grow the bus.
pub const EVENT_BACKLOG: usize = 256;

/// The controller's lifecycle state.
#[derive(Clone, Copy, Debug, Default, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum DictationState {
    #[default]
    Idle,
    Listening,
    Transcribing,
}

impl DictationState {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Idle => "idle",
            Self::Listening => "listening",
            Self::Transcribing => "transcribing",
        }
    }
}

impl fmt::Display for DictationState {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(self.as_str())
    }
}

impl PartialEq<&str> for DictationState {
    fn eq(&self, other: &&str) -> bool {
        self.as_str() == *other
    }
}

impl PartialEq<str> for DictationState {
    fn eq(&self, other: &str) -> bool {
        self.as_str() == other
    }
}

/// `GET /dictation/status`-style snapshot.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub struct DictationStatus {
    pub state: DictationState,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub id: Option<String>,
}

/// One event broadcast to subscribers and SSE clients.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(tag = "type", rename_all = "kebab-case")]
pub enum VoiceEvent {
    State {
        state: DictationState,
        #[serde(skip_serializing_if = "Option::is_none")]
        id: Option<String>,
    },
    Partial {
        stable: String,
        tentative: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        id: Option<String>,
    },
    Level {
        #[serde(rename = "rmsDb")]
        rms_db: f32,
        #[serde(rename = "peakDb")]
        peak_db: f32,
        #[serde(skip_serializing_if = "Option::is_none")]
        id: Option<String>,
    },
    SpeechStart {
        #[serde(skip_serializing_if = "Option::is_none")]
        id: Option<String>,
    },
    Silence {
        #[serde(skip_serializing_if = "Option::is_none")]
        id: Option<String>,
    },
    Result {
        #[serde(skip_serializing_if = "Option::is_none")]
        id: Option<String>,
        transcript: String,
        #[serde(rename = "rawTranscript")]
        raw_transcript: String,
        #[serde(rename = "durationMs")]
        duration_ms: u64,
        #[serde(rename = "entryId", skip_serializing_if = "Option::is_none")]
        entry_id: Option<u64>,
        #[serde(skip_serializing_if = "Option::is_none")]
        processing: Option<ProcessingObservation>,
    },
    Error {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        code: Option<String>,
        message: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        id: Option<String>,
    },
}

impl VoiceEvent {
    pub fn state(state: DictationState, id: Option<String>) -> Self {
        Self::State { state, id }
    }

    pub fn partial(stable: String, tentative: String, id: Option<String>) -> Self {
        Self::Partial {
            stable,
            tentative,
            id,
        }
    }

    pub fn level(rms_db: f32, peak_db: f32, id: Option<String>) -> Self {
        Self::Level {
            rms_db,
            peak_db,
            id,
        }
    }

    pub fn speech_start(id: Option<String>) -> Self {
        Self::SpeechStart { id }
    }

    pub fn silence(id: Option<String>) -> Self {
        Self::Silence { id }
    }

    pub fn result(
        id: Option<String>,
        transcript: String,
        raw_transcript: String,
        duration_ms: u64,
        entry_id: Option<u64>,
        processing: Option<ProcessingObservation>,
    ) -> Self {
        Self::Result {
            id,
            transcript,
            raw_transcript,
            duration_ms,
            entry_id,
            processing,
        }
    }

    pub fn error(code: impl Into<String>, message: impl Into<String>, id: Option<String>) -> Self {
        Self::Error {
            code: Some(code.into()),
            message: message.into(),
            id,
        }
    }

    /// The event's JSON `type` name.
    pub fn type_name(&self) -> &'static str {
        match self {
            Self::State { .. } => "state",
            Self::Partial { .. } => "partial",
            Self::Level { .. } => "level",
            Self::SpeechStart { .. } => "speech-start",
            Self::Silence { .. } => "silence",
            Self::Result { .. } => "result",
            Self::Error { .. } => "error",
        }
    }

    pub fn id(&self) -> Option<&str> {
        match self {
            Self::State { id, .. }
            | Self::Partial { id, .. }
            | Self::Level { id, .. }
            | Self::SpeechStart { id }
            | Self::Silence { id }
            | Self::Result { id, .. }
            | Self::Error { id, .. } => id.as_deref(),
        }
    }
}

/// Bounded broadcast bus: subscribers see only events emitted after they
/// subscribe, and a subscriber whose queue fills is dropped so a slow reader
/// never blocks capture or other subscribers.
#[derive(Clone, Default)]
pub struct EventBus {
    subscribers: Arc<Mutex<Vec<SyncSender<VoiceEvent>>>>,
}

impl EventBus {
    pub fn new() -> Self {
        Self::default()
    }

    /// Registers a subscriber for future events.
    pub fn subscribe(&self) -> Receiver<VoiceEvent> {
        let (sender, receiver) = mpsc::sync_channel(EVENT_BACKLOG);
        self.subscribers
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .push(sender);
        receiver
    }

    /// Sends `event` to every subscriber with room; subscribers that are
    /// disconnected or backed up past the bound are forgotten.
    pub fn emit(&self, event: VoiceEvent) {
        let mut subscribers = self
            .subscribers
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        subscribers.retain(|subscriber| match subscriber.try_send(event.clone()) {
            Ok(()) => true,
            Err(TrySendError::Full(_)) | Err(TrySendError::Disconnected(_)) => false,
        });
    }

    /// Alias for [`Self::emit`].
    pub fn publish(&self, event: VoiceEvent) {
        self.emit(event);
    }

    /// Number of subscriber slots still registered (disconnected ones are
    /// pruned on the next emit).
    pub fn subscriber_count(&self) -> usize {
        self.subscribers
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .len()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn drain(receiver: &Receiver<VoiceEvent>) -> Vec<VoiceEvent> {
        let mut events = Vec::new();
        while let Ok(event) = receiver.try_recv() {
            events.push(event);
        }
        events
    }

    #[test]
    fn subscribers_receive_future_events_only_and_are_tagged() {
        let bus = EventBus::new();
        bus.emit(VoiceEvent::speech_start(Some("old".into())));
        let first = bus.subscribe();
        bus.emit(VoiceEvent::state(
            DictationState::Listening,
            Some("1".into()),
        ));
        let second = bus.subscribe();
        bus.emit(VoiceEvent::silence(Some("1".into())));

        assert_eq!(
            drain(&first),
            vec![
                VoiceEvent::state(DictationState::Listening, Some("1".into())),
                VoiceEvent::silence(Some("1".into())),
            ]
        );
        assert_eq!(drain(&second), vec![VoiceEvent::silence(Some("1".into()))]);
    }

    #[test]
    fn slow_subscribers_are_dropped_at_the_bound_without_blocking_others() {
        let bus = EventBus::new();
        let slow = bus.subscribe();
        let fast = bus.subscribe();
        let mut fast_received = 0;
        for index in 0..(EVENT_BACKLOG + 10) {
            bus.emit(VoiceEvent::partial(
                format!("stable-{index}"),
                String::new(),
                Some("1".into()),
            ));
            if fast.try_recv().is_ok() {
                fast_received += 1;
            }
        }
        // The slow subscriber queued at most the bound and was disconnected.
        let received = drain(&slow);
        assert!(received.len() <= EVENT_BACKLOG);
        assert!(matches!(
            slow.try_recv(),
            Err(mpsc::TryRecvError::Empty | mpsc::TryRecvError::Disconnected)
        ));
        assert!(
            fast_received >= EVENT_BACKLOG,
            "the fast subscriber kept receiving: {fast_received}"
        );
        assert_eq!(bus.subscriber_count(), 1, "the slow subscriber was dropped");
    }

    #[test]
    fn event_json_uses_sse_type_tags_and_camel_case_levels() {
        let state = serde_json::to_value(VoiceEvent::state(
            DictationState::Listening,
            Some("dict-1".into()),
        ))
        .unwrap();
        assert_eq!(state["type"], "state");
        assert_eq!(state["state"], "listening");
        assert_eq!(state["id"], "dict-1");

        let level = serde_json::to_value(VoiceEvent::level(-12.5, -6.0, Some("1".into()))).unwrap();
        assert_eq!(level["type"], "level");
        assert_eq!(level["rmsDb"], -12.5);
        assert_eq!(level["peakDb"], -6.0);

        let speech = serde_json::to_value(VoiceEvent::speech_start(Some("1".into()))).unwrap();
        assert_eq!(speech["type"], "speech-start");
        let silence = serde_json::to_value(VoiceEvent::silence(Some("1".into()))).unwrap();
        assert_eq!(silence["type"], "silence");

        let partial = serde_json::to_value(VoiceEvent::partial(
            "hello".into(),
            "world".into(),
            Some("1".into()),
        ))
        .unwrap();
        assert_eq!(partial["type"], "partial");
        assert_eq!(partial["stable"], "hello");
        assert_eq!(partial["tentative"], "world");

        let error = serde_json::to_value(VoiceEvent::error(
            "microphone-lost",
            "gone",
            Some("1".into()),
        ))
        .unwrap();
        assert_eq!(error["type"], "error");
        assert_eq!(error["code"], "microphone-lost");
        assert_eq!(error["message"], "gone");

        let result = serde_json::to_value(VoiceEvent::result(
            Some("1".into()),
            "hello".into(),
            "hello".into(),
            1_200,
            Some(7),
            None,
        ))
        .unwrap();
        assert_eq!(result["type"], "result");
        assert_eq!(result["transcript"], "hello");
        assert_eq!(result["rawTranscript"], "hello");
        assert_eq!(result["durationMs"], 1_200);
        assert_eq!(result["entryId"], 7);
    }

    #[test]
    fn state_names_serialize_and_compare_like_the_daemon_types() {
        assert_eq!(
            serde_json::to_string(&DictationState::Idle).unwrap(),
            "\"idle\""
        );
        assert_eq!(
            serde_json::to_string(&DictationState::Listening).unwrap(),
            "\"listening\""
        );
        assert_eq!(
            serde_json::to_string(&DictationState::Transcribing).unwrap(),
            "\"transcribing\""
        );
        assert_eq!(DictationState::Listening, "listening");
        assert_eq!(DictationState::Idle.as_str(), "idle");
    }
}
