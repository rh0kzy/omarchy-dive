//! Integration test for the packaged voice engine binary: discovery, auth,
//! health and graceful shutdown cleanup work with no model or microphone.

use std::fs;
use std::io::{Read, Write};
use std::net::TcpStream;
use std::path::PathBuf;
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

struct TempDir(PathBuf);

impl TempDir {
    fn new() -> Self {
        let path = std::env::temp_dir().join(format!(
            "omarchy-dive-voice-server-it-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(&path).unwrap();
        Self(path)
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn request(port: u16, token: Option<&str>, path: &str) -> String {
    let mut stream = TcpStream::connect(("127.0.0.1", port)).unwrap();
    stream
        .set_read_timeout(Some(Duration::from_secs(5)))
        .unwrap();
    let authorization = token.map_or_else(String::new, |token| {
        format!("Authorization: Bearer {token}\r\n")
    });
    write!(
        stream,
        "GET {path} HTTP/1.1\r\nHost: 127.0.0.1\r\n{authorization}Connection: close\r\n\r\n"
    )
    .unwrap();
    let mut response = Vec::new();
    stream.read_to_end(&mut response).unwrap();
    String::from_utf8(response).unwrap()
}

fn body(response: &str) -> &str {
    response.split_once("\r\n\r\n").unwrap().1
}

#[test]
fn serve_publishes_discovery_requires_auth_and_cleans_up_on_sigterm() {
    let dir = TempDir::new();
    let home = dir.0.join("home");
    let config_dir = dir.0.join("config");
    let data_dir = dir.0.join("data");
    let runtime_dir = dir.0.join("run");
    fs::create_dir_all(&home).unwrap();
    fs::create_dir_all(&config_dir).unwrap();
    fs::create_dir_all(&data_dir).unwrap();
    fs::create_dir_all(&runtime_dir).unwrap();
    let config_path = config_dir.join("dive-voice.json");
    fs::write(&config_path, "{}\n").unwrap();
    let discovery_path = runtime_dir.join("omarchy-dive").join("voice.json");

    let mut child = Command::new(env!("CARGO_BIN_EXE_omarchy-dive-voice"))
        .arg("serve")
        .env("HOME", &home)
        .env("XDG_CONFIG_HOME", &config_dir)
        .env("XDG_DATA_HOME", &data_dir)
        .env("XDG_RUNTIME_DIR", &runtime_dir)
        .env("OMARCHY_DIVE_VOICE_CONFIG", &config_path)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();

    let deadline = Instant::now() + Duration::from_secs(10);
    let discovery = loop {
        if let Ok(raw) = fs::read(&discovery_path)
            && let Ok(value) = serde_json::from_slice::<serde_json::Value>(&raw)
            && value["port"].as_u64().is_some()
        {
            break value;
        }
        if Instant::now() >= deadline {
            let _ = child.kill();
            let output = child.wait_with_output().unwrap();
            panic!(
                "discovery was not published: {}",
                String::from_utf8_lossy(&output.stderr)
            );
        }
        std::thread::sleep(Duration::from_millis(20));
    };
    let port = u16::try_from(discovery["port"].as_u64().unwrap()).unwrap();
    let token = discovery["token"].as_str().unwrap().to_owned();
    assert_eq!(discovery["apiVersion"], "1");
    assert_eq!(discovery["pid"], child.id());
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        assert_eq!(
            fs::metadata(&discovery_path).unwrap().permissions().mode() & 0o777,
            0o600
        );
    }

    let unauthorized = request(port, None, "/health");
    assert!(unauthorized.starts_with("HTTP/1.1 401"), "{unauthorized}");
    assert_eq!(body(&unauthorized), "");
    let wrong = request(port, Some("nope"), "/health");
    assert!(wrong.starts_with("HTTP/1.1 401"));
    let health = request(port, Some(&token), "/health");
    assert!(health.starts_with("HTTP/1.1 200"), "{health}");
    let health: serde_json::Value = serde_json::from_str(body(&health)).unwrap();
    assert_eq!(health["status"], "ok");
    assert_eq!(health["model"]["id"], "parakeet_unified_en");
    assert_eq!(health["model"]["ready"], false);
    assert_eq!(health["dictation"]["state"], "idle");

    // SAFETY: sending SIGTERM to our own child process.
    unsafe {
        libc::kill(child.id() as libc::pid_t, libc::SIGTERM);
    }
    let deadline = Instant::now() + Duration::from_secs(5);
    loop {
        if let Some(status) = child.try_wait().unwrap() {
            assert!(status.success(), "serve exited with {status}");
            break;
        }
        if Instant::now() >= deadline {
            let _ = child.kill();
            let _ = child.wait();
            panic!("serve did not exit after SIGTERM");
        }
        std::thread::sleep(Duration::from_millis(20));
    }
    assert!(!discovery_path.exists(), "discovery was left behind");
}
