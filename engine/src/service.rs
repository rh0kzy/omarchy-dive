//! Long-running voice engine service: load config, start the local API and
//! wait for SIGTERM/SIGINT before removing discovery and stopping cleanly.

use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use color_eyre::eyre::Result;

use crate::config::load_config;
use crate::paths::EnginePaths;
use crate::server::Server;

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

/// Runs `omarchy-dive-voice serve` until a termination signal arrives. The
/// engine's config is loaded last-good; the server watches it afterwards.
pub fn serve(paths: EnginePaths) -> Result<()> {
    SHUTDOWN_REQUESTED.store(false, Ordering::Release);
    install_signal_handlers();
    let config = match load_config(&paths.config) {
        Ok(config) => config,
        Err(error) => {
            tracing::warn!(%error, "could not load voice config; using defaults");
            crate::config::EngineConfig::default()
        }
    };
    let mut server = Server::start(paths, config)?;
    while !SHUTDOWN_REQUESTED.load(Ordering::Acquire) {
        std::thread::sleep(Duration::from_millis(100));
    }
    server.shutdown();
    Ok(())
}
