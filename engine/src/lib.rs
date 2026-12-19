pub mod audio;
pub mod compat;
pub mod config;
pub mod dictation;
pub mod embedded;
pub mod history;
pub mod models;
pub mod net;
pub mod paths;
pub mod rewrite;
pub mod server;
pub mod service;
pub mod transcription;
pub mod transforms;

pub const VERSION: &str = env!("CARGO_PKG_VERSION");
