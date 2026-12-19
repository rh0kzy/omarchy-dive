//! Long-running voice engine service: load config, start the local API and
//! wait for SIGTERM/SIGINT before removing discovery and stopping cleanly.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use color_eyre::eyre::{Result, WrapErr, eyre};

use crate::audio::CpalAudioInput;
use crate::compat::TransformClient;
use crate::config::{EngineConfig, TranscriptionSelection, load_config};
use crate::dictation::context::ContextSnapshot;
use crate::dictation::controller::{
    DefaultProcessor, DictationController, EngineTranscriber, Transcriber,
};
use crate::history::History;
use crate::paths::EnginePaths;
use crate::server::{Server, ServerOptions};
use crate::transcription::engine::TranscriptionEngine;
use crate::transforms::TransformationClient;

static SHUTDOWN_REQUESTED: AtomicBool = AtomicBool::new(false);

extern "C" fn request_shutdown(_signal: libc::c_int) {
    SHUTDOWN_REQUESTED.store(true, Ordering::Release);
}

fn install_signal_handlers() {
    #[cfg(unix)]
    unsafe {
        libc::signal(
            libc::SIGTERM,
            request_shutdown as *const () as usize as libc::sighandler_t,
        );
        libc::signal(
            libc::SIGINT,
            request_shutdown as *const () as usize as libc::sighandler_t,
        );
    }
}

struct Production {
    server: Server,
    controller: DictationController,
    engine: Arc<TranscriptionEngine>,
}

fn build_production(paths: EnginePaths, config: EngineConfig) -> Result<Production> {
    let transforms = Arc::new(TransformationClient::from_paths(&paths));
    let engine = Arc::new(
        TranscriptionEngine::start_parked_with(
            paths.clone(),
            config.transcription.clone(),
            config.transcription_device,
        )
        .map_err(|error| eyre!("could not start the transcription engine: {error:#}"))?
        .with_live_text(),
    );
    engine.share();
    let transcriber = EngineTranscriber::new(Arc::clone(&engine));
    let processor = DefaultProcessor::from_paths(&paths)
        .with_transformations(transforms.clone() as Arc<dyn TransformClient>);
    let history = History::from_paths(&paths, config.history_retention);
    let controller = DictationController::new(
        paths.clone(),
        config.clone(),
        CpalAudioInput::from_settings(&config.audio),
        transcriber,
    )
    .with_processor(processor)
    .with_history(history.clone());
    controller.set_config(config.clone());

    let last_selection = Mutex::new((config.transcription.clone(), config.transcription_device));
    let engine_for_config = Arc::clone(&engine);
    let on_config: Arc<dyn Fn(&EngineConfig) + Send + Sync> =
        Arc::new(move |new_config: &EngineConfig| {
            let changed = {
                let mut last = last_selection
                    .lock()
                    .unwrap_or_else(|error| error.into_inner());
                let changed =
                    last.0 != new_config.transcription || last.1 != new_config.transcription_device;
                if changed {
                    *last = (
                        new_config.transcription.clone(),
                        new_config.transcription_device,
                    );
                }
                changed
            };
            if !changed {
                return;
            }
            let selection: TranscriptionSelection = new_config.transcription.clone();
            match engine_for_config.reload_with_device(selection, new_config.transcription_device) {
                Ok(result) => {
                    let deadline = Instant::now() + Duration::from_secs(10);
                    loop {
                        match result.recv_timeout(Duration::from_millis(50)) {
                            Ok(Ok(())) => {
                                tracing::info!("speech model reloaded for updated config");
                                break;
                            }
                            Ok(Err(error)) => {
                                tracing::error!(%error, "speech model reload failed");
                                break;
                            }
                            Err(std::sync::mpsc::RecvTimeoutError::Timeout) => {
                                if Instant::now() >= deadline {
                                    tracing::warn!("speech model reload still pending");
                                    break;
                                }
                            }
                            Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => break,
                        }
                    }
                }
                Err(error) => tracing::error!(%error, "could not request speech model reload"),
            }
        });

    let engine_for_sessions = Arc::clone(&engine);
    let session_factory: crate::server::dictations::DictationSessionFactory = Arc::new(move || {
        let transcriber = EngineTranscriber::new(Arc::clone(&engine_for_sessions));
        transcriber.begin(&ContextSnapshot::default())
    });
    let options = ServerOptions {
        controller: Some(controller.clone()),
        history: Some(history),
        transforms: Some(transforms),
        on_config: Some(on_config),
        dictation_session_factory: Some(session_factory),
        ..Default::default()
    };
    let server = Server::start_with(paths, config, options)
        .wrap_err("could not start the voice API server")?;
    Ok(Production {
        server,
        controller,
        engine,
    })
}

/// Runs `omarchy-dive-voice serve` until a termination signal arrives. The
/// engine's config is loaded last-good; the server watches it afterwards.
pub fn serve(paths: EnginePaths) -> Result<()> {
    SHUTDOWN_REQUESTED.store(false, Ordering::Release);
    install_signal_handlers();
    let config = match load_config(&paths.config) {
        Ok(config) => config,
        Err(error) => {
            tracing::warn!(%error, "could not load voice config; using defaults");
            EngineConfig::default()
        }
    };
    let mut production = build_production(paths, config)?;
    while !SHUTDOWN_REQUESTED.load(Ordering::Acquire) {
        std::thread::sleep(Duration::from_millis(100));
    }
    production.controller.cancel();
    production.server.shutdown();
    drop(production.engine);
    Ok(())
}
