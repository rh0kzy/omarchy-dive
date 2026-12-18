use std::process::ExitCode;

const HELP: &str = "\
omarchy-dive-voice — local voice engine for Omarchy Dive

Usage:
  omarchy-dive-voice [--help] [--version]

Options:
  -h, --help       Print this help
  -V, --version    Print the version
";

fn main() -> ExitCode {
    let mut args = std::env::args().skip(1);
    match args.next().as_deref() {
        None | Some("-h") | Some("--help") => {
            print!("{HELP}");
            ExitCode::SUCCESS
        }
        Some("-V") | Some("--version") => {
            println!("omarchy-dive-voice {}", env!("CARGO_PKG_VERSION"));
            ExitCode::SUCCESS
        }
        Some(other) => {
            eprintln!("omarchy-dive-voice: unknown command or option `{other}`");
            eprintln!();
            eprint!("{HELP}");
            ExitCode::from(2)
        }
    }
}
