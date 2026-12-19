use std::process::ExitCode;

use omarchy_dive_voice::embedded::run_cli as run_transcribe_embedded;
use omarchy_dive_voice::paths::EnginePaths;
use omarchy_dive_voice::service;

const HELP: &str = "\
omarchy-dive-voice — local voice engine for Omarchy Dive

Usage:
  omarchy-dive-voice serve
  omarchy-dive-voice transcribe-embedded [--model <id>] [--language <lang>]
                                        [--timestamps none|segment|word] [--json] <file>
  omarchy-dive-voice [--help] [--version]

Commands:
  serve                 Run the authenticated local voice API
  transcribe-embedded   Transcribe an audio file without a running service

Options:
  -h, --help            Print this help
  -V, --version         Print the version
";

fn init_logging() {
    let filter = tracing_subscriber::EnvFilter::try_from_default_env()
        .unwrap_or_else(|_| tracing_subscriber::EnvFilter::new("warn"));
    let _ = tracing_subscriber::fmt()
        .with_env_filter(filter)
        .with_target(false)
        .with_writer(std::io::stderr)
        .try_init();
}

fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();
    match args.first().map(String::as_str) {
        None | Some("-h") | Some("--help") => {
            print!("{HELP}");
            ExitCode::SUCCESS
        }
        Some("-V") | Some("--version") => {
            println!("omarchy-dive-voice {}", env!("CARGO_PKG_VERSION"));
            ExitCode::SUCCESS
        }
        Some("serve") => {
            if args.len() > 1 {
                eprintln!(
                    "omarchy-dive-voice serve: unexpected argument `{}`",
                    args[1]
                );
                return ExitCode::from(2);
            }
            init_logging();
            let paths = match EnginePaths::from_env() {
                Ok(paths) => paths,
                Err(error) => {
                    eprintln!("omarchy-dive-voice: {error}");
                    return ExitCode::from(1);
                }
            };
            match service::serve(paths) {
                Ok(()) => ExitCode::SUCCESS,
                Err(error) => {
                    eprintln!("omarchy-dive-voice: {error:#}");
                    ExitCode::from(1)
                }
            }
        }
        Some("transcribe-embedded") => run_transcribe_embedded(&args[1..]),
        Some(other) => {
            eprintln!("omarchy-dive-voice: unknown command or option `{other}`");
            eprintln!();
            eprint!("{HELP}");
            ExitCode::from(2)
        }
    }
}
