pub mod audio;
pub mod compat;
pub mod config;
pub mod dictation;
pub mod history;
pub mod models;
pub mod net;
pub mod paths;
pub mod rewrite;
pub mod transcription;
pub mod transforms;

pub const VERSION: &str = env!("CARGO_PKG_VERSION");
