pub mod compat;
pub mod config;
pub mod dictation;
pub mod models;
pub mod net;
pub mod paths;
pub mod transcription;

#[allow(unused_imports)]
use cpal as _;

pub const VERSION: &str = env!("CARGO_PKG_VERSION");
