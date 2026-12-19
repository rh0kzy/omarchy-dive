//! `GET /events`: future dictation events as server-sent events, tagged with
//! their JSON `type` and active dictation `id`. Subscribers never replay old
//! dictations; authorization is enforced by the HTTP router for every request.

use std::net::TcpStream;
use std::sync::atomic::Ordering;
use std::sync::mpsc::RecvTimeoutError;
use std::time::{Duration, Instant};

use crate::dictation::controller::DictationController;

use super::KEEP_ALIVE;
use super::http::{write_keep_alive, write_sse, write_sse_headers};

const EVENT_POLL: Duration = Duration::from_millis(250);

pub(super) fn stream(
    stream: &mut TcpStream,
    controller: &DictationController,
    shutdown: &std::sync::atomic::AtomicBool,
) {
    let receiver = controller.subscribe();
    if write_sse_headers(stream).is_err() {
        return;
    }
    let mut last_keep_alive = Instant::now();
    loop {
        if shutdown.load(Ordering::Acquire) {
            return;
        }
        match receiver.recv_timeout(EVENT_POLL) {
            Ok(event) => {
                if write_sse(stream, &event).is_err() {
                    return;
                }
                last_keep_alive = Instant::now();
            }
            Err(RecvTimeoutError::Timeout) => {
                if last_keep_alive.elapsed() >= KEEP_ALIVE {
                    if write_keep_alive(stream).is_err() {
                        return;
                    }
                    last_keep_alive = Instant::now();
                }
            }
            Err(RecvTimeoutError::Disconnected) => return,
        }
    }
}
