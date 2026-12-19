//! Custom transformations from the user's `dive.config.ts` (or `.js`, or the
//! legacy `hex.config.ts`/`.js`), run in-process by embedded QuickJS
//! ([`script`]) on one worker thread. The worker loads the config, reloads it
//! when the config folder changes (keeping the last good registration when a
//! reload fails), and answers transformation calls, each under its own
//! timeout. A config that uses `fetch` or `node:child_process` reaches them
//! only once the person allows that exact config ([`trust`]). Status lives in
//! memory for the local API and CLI.

mod fetch;
mod io;
mod process;
mod script;
mod trust;
mod typescript;

use std::collections::{HashMap, HashSet, VecDeque};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{self, Receiver, SyncSender, TrySendError};
use std::sync::{Arc, Mutex, RwLock};
use std::thread;
use std::time::{Duration, Instant, SystemTime};

use serde::{Deserialize, Serialize};

use crate::compat::TransformClient;
use crate::dictation::context::ContextSnapshot;
use crate::paths::EnginePaths;

use io::Capabilities;
use script::Script;
pub use trust::Permissions;

/// The config file names Dive looks for, in the config folder. `dive.config.*`
/// is preferred; legacy `hex.config.*` files keep working after migration.
const CONFIG_FILES: [&str; 4] = [
    "dive.config.ts",
    "dive.config.js",
    "hex.config.ts",
    "hex.config.js",
];
/// Files Dive owns in the config folder and rewrites when they differ.
const MANAGED_FILES: [(&str, &str); 2] = [
    ("dive.d.ts", include_str!("dive.d.ts")),
    ("AGENTS.md", include_str!("AGENTS.md")),
];
/// Starting points written only where the user has none.
const TEMPLATE_FILES: [(&str, &str); 1] = [("tsconfig.json", include_str!("tsconfig.json"))];
const TEMPLATE_CONFIG: &str = include_str!("dive.config.ts");
const POLL_INTERVAL: Duration = Duration::from_millis(250);
const RELOAD_DEBOUNCE: Duration = Duration::from_millis(350);
/// How long to wait before each retry of a config whose load ran out of time,
/// as a busy login can make it (#4121). A file edit retries at once and starts
/// over; after the last delay, only an edit or reload tries again.
const LOAD_RETRY_DELAYS: [Duration; 5] = [
    Duration::from_secs(1),
    Duration::from_secs(5),
    Duration::from_secs(15),
    Duration::from_secs(60),
    Duration::from_secs(300),
];
const MAX_REGISTRATION_BYTES: usize = 256 * 1024;
const MAX_TRANSFORMATIONS: usize = 128;
const MAX_TRANSFORMATIONS_PER_INVOCATION: usize = 32;
const MAX_WATCH_ENTRIES: usize = 4096;
const MAX_WATCH_DEPTH: usize = 32;
const MAX_STATUS_ERROR_BYTES: usize = 4096;
const MAX_TRANSFORMATION_TEXT_BYTES: usize = 48 * 1024;
/// A transformation's limit unless it sets `timeout`: one second for plain
/// JavaScript, thirty when its config can fetch or run programs.
const PURE_TIMEOUT: Duration = Duration::from_secs(1);
const IO_TIMEOUT: Duration = Duration::from_secs(30);
/// The most `timeout` can ask for.
const MAX_TIMEOUT: Duration = Duration::from_secs(60);
/// How much longer than the chain's own limits a dictation waits for the
/// worker, which may be loading a config or finishing earlier work first.
const QUEUE_ALLOWANCE: Duration = Duration::from_secs(5);
const LOWERCASE_TRANSFORMATION_ID: &str = "lowercase";
const SPONGEBOB_TRANSFORMATION_ID: &str = "spongebob-case";
const NO_TRAILING_PUNCTUATION_TRANSFORMATION_ID: &str = "no-trailing-punctuation";

struct BuiltinTransformation {
    id: &'static str,
    name: &'static str,
    description: &'static str,
    apply: fn(&str) -> String,
}

const BUILTIN_TRANSFORMATIONS: &[BuiltinTransformation] = &[
    BuiltinTransformation {
        id: LOWERCASE_TRANSFORMATION_ID,
        name: "Lowercase",
        description: "Convert the final text to lowercase",
        apply: str::to_lowercase,
    },
    BuiltinTransformation {
        id: SPONGEBOB_TRANSFORMATION_ID,
        name: "SpongeBob case",
        description: "Alternate lowercase and uppercase letters",
        apply: spongebob_case,
    },
    BuiltinTransformation {
        id: NO_TRAILING_PUNCTUATION_TRANSFORMATION_ID,
        name: "No final period",
        description: "Remove the final period, keeping ? and !",
        apply: remove_trailing_punctuation,
    },
];

fn builtin_transformation(id: &str) -> Option<&'static BuiltinTransformation> {
    BUILTIN_TRANSFORMATIONS
        .iter()
        .find(|transformation| transformation.id == id)
}

/// The built-in transformations' ids, in the order they're listed.
pub fn builtin_transformation_ids() -> impl Iterator<Item = &'static str> {
    BUILTIN_TRANSFORMATIONS
        .iter()
        .map(|transformation| transformation.id)
}

pub fn is_builtin_transformation(id: &str) -> bool {
    builtin_transformation(id).is_some()
}

/// `text` after the built-in transformation `id`, or None when `id` is not
/// built in (a script runs in the transformation host instead).
pub fn apply_builtin_transformation(id: &str, text: &str) -> Option<String> {
    builtin_transformation(id).map(|builtin| (builtin.apply)(text))
}

/// The loaded transformations and trust state reported by the local API.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TransformStatus {
    pub loaded: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    #[serde(default)]
    pub transformations: Vec<StatusTransformation>,
    #[serde(default)]
    pub pending_permissions: Vec<String>,
    pub trusted: bool,
}

impl Default for TransformStatus {
    fn default() -> Self {
        Self {
            loaded: false,
            error: None,
            transformations: builtin_status_transformations(),
            pending_permissions: Vec::new(),
            trusted: true,
        }
    }
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StatusTransformation {
    pub id: String,
    pub name: String,
    pub description: Option<String>,
}

fn builtin_status_transformations() -> Vec<StatusTransformation> {
    BUILTIN_TRANSFORMATIONS
        .iter()
        .map(|transformation| StatusTransformation {
            id: transformation.id.into(),
            name: transformation.name.into(),
            description: Some(transformation.description.into()),
        })
        .collect()
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StatusSnapshot {
    pub active_generation: Option<u64>,
    #[serde(default)]
    pub transformations: Vec<StatusTransformation>,
    pub host_state: HostState,
    pub last_reload_error: Option<String>,
    /// What the loaded config can reach, when it uses `fetch` or programs.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub permissions: Option<Permissions>,
}

pub fn include_builtin_transformations(status: &mut StatusSnapshot) {
    status
        .transformations
        .retain(|transformation| builtin_transformation(&transformation.id).is_none());
    status.transformations.splice(
        0..0,
        BUILTIN_TRANSFORMATIONS
            .iter()
            .map(|transformation| StatusTransformation {
                id: transformation.id.into(),
                name: transformation.name.into(),
                description: Some(transformation.description.into()),
            }),
    );
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum HostState {
    NotConfigured,
    Starting,
    Active,
    Unavailable,
    Stopped,
}

impl Default for StatusSnapshot {
    fn default() -> Self {
        Self {
            active_generation: None,
            transformations: Vec::new(),
            host_state: HostState::NotConfigured,
            last_reload_error: None,
            permissions: None,
        }
    }
}

/// The state shared from the worker with synchronous status/trust callers.
#[derive(Clone, Debug, Default)]
struct SharedState {
    loaded: bool,
    error: Option<String>,
    custom: Vec<StatusTransformation>,
    permissions: Option<Permissions>,
}

fn build_status(shared: &SharedState, trust_file: Option<&Path>) -> TransformStatus {
    let mut transformations = builtin_status_transformations();
    for transformation in &shared.custom {
        if !is_builtin_transformation(&transformation.id) {
            transformations.push(transformation.clone());
        }
    }
    let approved = trust_file.and_then(trust::approved);
    let trusted = shared.permissions.as_ref().is_none_or(|permissions| {
        !permissions.capabilities().any() || approved.as_deref() == Some(permissions.hash.as_str())
    });
    let pending_permissions = match (&shared.permissions, trusted) {
        (Some(permissions), false) => pending_permissions(permissions),
        _ => Vec::new(),
    };
    TransformStatus {
        loaded: shared.loaded,
        error: shared.error.clone(),
        transformations,
        pending_permissions,
        trusted,
    }
}

fn pending_permissions(permissions: &Permissions) -> Vec<String> {
    let mut pending = Vec::new();
    if permissions.fetch {
        if permissions.hosts.is_empty() {
            pending.push("fetch (any host)".into());
        } else {
            pending.extend(permissions.hosts.iter().map(|host| format!("fetch {host}")));
        }
        if permissions.partial && !permissions.hosts.is_empty() {
            pending.push("fetch (hosts built at run time)".into());
        }
    }
    if permissions.exec {
        if permissions.programs.is_empty() {
            pending.push("run (any program)".into());
        } else {
            pending.extend(
                permissions
                    .programs
                    .iter()
                    .map(|program| format!("run {program}")),
            );
        }
        if permissions.partial && !permissions.programs.is_empty() {
            pending.push("run (programs built at run time)".into());
        }
    }
    pending
}

/// The config file in `workspace`, if there is exactly one.
fn find_config(workspace: &Path) -> Result<Option<&'static str>, String> {
    let found = CONFIG_FILES
        .into_iter()
        .filter(|name| workspace.join(name).is_file())
        .collect::<Vec<_>>();
    match found.as_slice() {
        [] => Ok(None),
        [config] => Ok(Some(config)),
        [first, second, ..] => Err(format!(
            "{first} and {second} both exist; keep only one config file"
        )),
    }
}

/// Creates the config folder with Dive's typings and agent notes, and a
/// starter `dive.config.ts` unless a config already exists.
pub fn initialize_workspace_at(workspace: &Path) -> Result<Vec<PathBuf>, String> {
    fs::create_dir_all(workspace)
        .map_err(|error| format!("could not create {}: {error}", workspace.display()))?;
    let mut written = refresh_managed_files(workspace)?;
    for (name, contents) in TEMPLATE_FILES {
        let path = workspace.join(name);
        if !path.exists() {
            fs::write(&path, contents)
                .map_err(|error| format!("could not write {}: {error}", path.display()))?;
            written.push(path);
        }
    }
    if find_config(workspace)?.is_none() {
        // The staged name ends in .tmp so the watcher never loads a partial file.
        let staged = workspace.join(format!(".{}.{}.tmp", CONFIG_FILES[0], std::process::id()));
        fs::write(&staged, TEMPLATE_CONFIG)
            .map_err(|error| format!("could not write {}: {error}", staged.display()))?;
        let target = workspace.join(CONFIG_FILES[0]);
        if let Err(error) = fs::rename(&staged, &target) {
            let _ = fs::remove_file(&staged);
            return Err(format!("could not write {}: {error}", target.display()));
        }
        written.push(target);
    }
    Ok(written)
}

/// Writes the typings and agent notes this build of Dive ships, where they
/// differ, so an existing folder follows app updates. Returns the files
/// written.
fn refresh_managed_files(workspace: &Path) -> Result<Vec<PathBuf>, String> {
    let mut written = Vec::new();
    for (name, contents) in MANAGED_FILES {
        let path = workspace.join(name);
        if fs::read(&path).is_ok_and(|current| current == contents.as_bytes()) {
            continue;
        }
        fs::write(&path, contents)
            .map_err(|error| format!("could not write {}: {error}", path.display()))?;
        written.push(path);
    }
    Ok(written)
}

struct WorkerHandle {
    requests: SyncSender<Request>,
    stop: Arc<AtomicBool>,
    done: Receiver<()>,
    join: Option<thread::JoinHandle<()>>,
}

/// The engine's transformation stage: built-ins run natively, custom scripts
/// in the QuickJS worker owned by this client. `Default` has no worker (only
/// built-ins work); [`TransformationClient::with_workspace`] and
/// [`TransformationClient::from_paths`] start the config host.
pub struct TransformationClient {
    active: Arc<RwLock<Option<ActiveTransformations>>>,
    worker: Mutex<Option<WorkerHandle>>,
    shared: Arc<RwLock<SharedState>>,
    workspace: Option<PathBuf>,
    trust_file: Option<PathBuf>,
}

impl Default for TransformationClient {
    fn default() -> Self {
        Self {
            active: Arc::new(RwLock::new(None)),
            worker: Mutex::new(None),
            shared: Arc::new(RwLock::new(SharedState::default())),
            workspace: None,
            trust_file: None,
        }
    }
}

impl TransformationClient {
    /// Starts the transformation worker for the config folder `workspace`.
    pub fn with_workspace(workspace: PathBuf) -> Self {
        let trust_file = workspace.join(trust::TRUST_FILE);
        let client = Self {
            active: Arc::new(RwLock::new(None)),
            worker: Mutex::new(None),
            shared: Arc::new(RwLock::new(SharedState::default())),
            workspace: Some(workspace.clone()),
            trust_file: Some(trust_file),
        };
        client.start_worker(workspace);
        client
    }

    /// Starts the transformation host using `paths.transforms_dir`.
    pub fn from_paths(paths: &EnginePaths) -> Self {
        Self::with_workspace(paths.transforms_dir.clone())
    }

    /// Starts the transformation host from the process environment, falling
    /// back to built-ins only when paths cannot be resolved.
    pub fn from_env() -> Self {
        match EnginePaths::from_env() {
            Ok(paths) => Self::from_paths(&paths),
            Err(error) => {
                tracing::warn!(%error, "custom transformations are unavailable");
                Self::default()
            }
        }
    }

    fn start_worker(&self, workspace: PathBuf) {
        let (request_sender, requests) = mpsc::sync_channel(32);
        let stop = Arc::new(AtomicBool::new(false));
        let (done_sender, worker_done) = mpsc::sync_channel(1);
        let worker_transformations = self.active.clone();
        let worker_shared = self.shared.clone();
        let worker_requests = request_sender.clone();
        let worker_stop = stop.clone();
        let worker_trust_file = self.trust_file.clone();
        let spawned = thread::Builder::new()
            .name("dive-transforms".into())
            .stack_size(script::THREAD_STACK_SIZE)
            .spawn(move || {
                Worker {
                    active: worker_transformations,
                    shared: worker_shared,
                    requests: worker_requests,
                    workspace,
                    trust_file: worker_trust_file,
                    generation: 0,
                    loaded: None,
                    retry: Retry::default(),
                    status: StatusSnapshot {
                        host_state: HostState::Starting,
                        ..StatusSnapshot::default()
                    },
                }
                .run(&requests, &worker_stop);
                let _ = done_sender.send(());
            });
        match spawned {
            Ok(join) => {
                *self
                    .worker
                    .lock()
                    .unwrap_or_else(|error| error.into_inner()) = Some(WorkerHandle {
                    requests: request_sender,
                    stop,
                    done: worker_done,
                    join: Some(join),
                });
            }
            Err(error) => {
                tracing::warn!(%error, "could not start the custom transformation worker");
            }
        }
    }

    /// The current loaded transformations and trust state.
    pub fn status(&self) -> TransformStatus {
        let shared = self
            .shared
            .read()
            .unwrap_or_else(|error| error.into_inner())
            .clone();
        build_status(&shared, self.trust_file.as_deref())
    }

    /// Loads the current config as the worker would and reports its status,
    /// or the error that kept it from loading.
    pub fn check(&self) -> Result<TransformStatus, String> {
        let workspace = self
            .workspace
            .clone()
            .ok_or_else(|| "custom transformations are unavailable".to_string())?;
        let trust_file = self.trust_file.clone();
        let handle = thread::Builder::new()
            .name("dive-transform-check".into())
            .stack_size(script::THREAD_STACK_SIZE)
            .spawn(move || check_workspace_at(&workspace, trust_file.as_deref()))
            .map_err(|error| format!("could not check custom transformations: {error}"))?;
        handle
            .join()
            .map_err(|_| "custom transformation check panicked".to_string())?
    }

    /// Approves the currently loaded config's content hash. The CLI displays
    /// the pending hosts/programs from [`Self::status`] before calling this.
    pub fn trust(&self) -> Result<TransformStatus, String> {
        let trust_file = self
            .trust_file
            .clone()
            .ok_or_else(|| "custom transformations are unavailable".to_string())?;
        {
            let shared = self
                .shared
                .read()
                .unwrap_or_else(|error| error.into_inner());
            if shared.loaded && shared.permissions.is_none() {
                return Ok(build_status(&shared, Some(&trust_file)));
            }
        }
        let permissions = self.current_permissions()?;
        trust::approve(&trust_file, &permissions.hash)
            .map_err(|error| format!("could not save the trust approval: {error}"))?;
        Ok(self.status())
    }

    /// Creates the config folder with Dive's templates and typings. Never
    /// overwrites an existing user config; rewrites managed `dive.d.ts` and
    /// `AGENTS.md` when they differ. Returns the files created or rewritten.
    pub fn init(&self) -> Result<Vec<PathBuf>, String> {
        let workspace = self
            .workspace
            .clone()
            .ok_or_else(|| "custom transformations are unavailable".to_string())?;
        initialize_workspace_at(&workspace)
    }

    fn current_permissions(&self) -> Result<Permissions, String> {
        if let Some(permissions) = self
            .shared
            .read()
            .unwrap_or_else(|error| error.into_inner())
            .permissions
            .clone()
        {
            return Ok(permissions);
        }
        let workspace = self
            .workspace
            .clone()
            .ok_or_else(|| "custom transformations are unavailable".to_string())?;
        let handle = thread::Builder::new()
            .name("dive-transform-trust".into())
            .stack_size(script::THREAD_STACK_SIZE)
            .spawn(move || -> Result<Permissions, String> {
                let Some(config) = find_config(&workspace)? else {
                    return Err(format!(
                        "no dive.config.ts or dive.config.js in {}",
                        workspace.display()
                    ));
                };
                let (script, _) = load_config(&workspace, config)?;
                Ok(script.permissions().clone())
            })
            .map_err(|error| format!("could not read the custom transformation config: {error}"))?;
        handle
            .join()
            .map_err(|_| "custom transformation check panicked".to_string())?
    }

    pub fn transform(
        &self,
        ids: &[String],
        text: &str,
        context: &ContextSnapshot,
        cancelled: &AtomicBool,
        source: crate::dictation::processor::Source,
    ) -> std::result::Result<String, String> {
        if ids.is_empty() {
            return Ok(text.into());
        }
        if text.len() > MAX_TRANSFORMATION_TEXT_BYTES {
            return Err("custom transformation input is too large".into());
        }
        if ids.len() > MAX_TRANSFORMATIONS_PER_INVOCATION {
            return Err("mode references too many transformations".into());
        }
        let mut output = text.to_string();
        let mut custom = Vec::new();
        for id in ids {
            if let Some(builtin) = builtin_transformation(id) {
                if !custom.is_empty() {
                    output = self.transform_custom(&custom, &output, context, cancelled, source)?;
                    custom.clear();
                }
                output = (builtin.apply)(&output);
            } else {
                custom.push(id.clone());
            }
        }
        if !custom.is_empty() {
            output = self.transform_custom(&custom, &output, context, cancelled, source)?;
        }
        Ok(output)
    }

    fn transform_custom(
        &self,
        ids: &[String],
        text: &str,
        context: &ContextSnapshot,
        cancelled: &AtomicBool,
        source: crate::dictation::processor::Source,
    ) -> std::result::Result<String, String> {
        let active = self
            .active
            .read()
            .unwrap_or_else(|error| error.into_inner())
            .clone()
            .ok_or_else(|| "custom transformations are unavailable".to_string())?;
        let Some(budget) = ids
            .iter()
            .map(|id| active.limits.get(id).copied())
            .sum::<Option<Duration>>()
        else {
            return Err("mode references an unavailable custom transformation".into());
        };
        let budget = budget + QUEUE_ALLOWANCE;
        let (sender, receiver) = mpsc::sync_channel(1);
        active
            .requests
            .try_send(Request::Transform(Box::new(TransformationRequest {
                generation: active.generation,
                ids: ids.to_vec(),
                text: text.into(),
                context: context.clone(),
                source,
                response: sender,
            })))
            .map_err(|error| match error {
                TrySendError::Full(_) => "custom transformation queue is full".to_string(),
                TrySendError::Disconnected(_) => {
                    "custom transformations are unavailable".to_string()
                }
            })?;
        let started = Instant::now();
        loop {
            if cancelled.load(Ordering::Acquire) {
                return Err("dictation was cancelled".into());
            }
            let remaining = budget.saturating_sub(started.elapsed());
            if remaining.is_zero() {
                return Err("custom transformations timed out".into());
            }
            match receiver.recv_timeout(remaining.min(Duration::from_millis(50))) {
                Ok(result) => return result,
                Err(mpsc::RecvTimeoutError::Timeout) => {}
                Err(mpsc::RecvTimeoutError::Disconnected) => {
                    return Err("custom transformations stopped".into());
                }
            }
        }
    }
}

impl Drop for TransformationClient {
    fn drop(&mut self) {
        clear_active(&self.active);
        let mut worker = self
            .worker
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        if let Some(mut handle) = worker.take() {
            handle.stop.store(true, Ordering::Release);
            let _ = handle.requests.try_send(Request::Reload);
            if handle.done.recv_timeout(Duration::from_secs(2)).is_ok()
                && let Some(thread) = handle.join.take()
                && thread.join().is_err()
            {
                tracing::warn!("custom transformation worker panicked during shutdown");
            }
        }
    }
}

impl TransformClient for TransformationClient {
    fn transform(
        &self,
        ids: &[String],
        text: &str,
        context: &ContextSnapshot,
        cancelled: &AtomicBool,
        source: crate::dictation::processor::Source,
    ) -> std::result::Result<String, String> {
        TransformationClient::transform(self, ids, text, context, cancelled, source)
    }
}

enum Request {
    Transform(Box<TransformationRequest>),
    /// Reload the config now; also wakes the worker to stop.
    Reload,
}

/// The script worker's state: the loaded config and its in-memory status.
struct Worker {
    active: Arc<RwLock<Option<ActiveTransformations>>>,
    shared: Arc<RwLock<SharedState>>,
    requests: SyncSender<Request>,
    workspace: PathBuf,
    /// Where the person's approval of a config's `fetch` and programs lives.
    trust_file: Option<PathBuf>,
    /// Counts every load, so a stale transformation never reaches a newer config.
    generation: u64,
    loaded: Option<Loaded>,
    /// The pending retry of a load that ran out of time.
    retry: Retry,
    status: StatusSnapshot,
}

/// Retries of a config load that timed out: how many ran, and when the next
/// one is due.
#[derive(Default)]
struct Retry {
    attempts: usize,
    at: Option<Instant>,
}

/// The loaded config, the generation it registered as, and each
/// transformation's time limit.
struct Loaded {
    generation: u64,
    script: Script,
    limits: HashMap<String, Duration>,
}

impl Worker {
    fn run(mut self, requests: &Receiver<Request>, stop: &AtomicBool) {
        self.publish();
        if matches!(find_config(&self.workspace), Ok(Some(_)))
            && let Err(error) = refresh_managed_files(&self.workspace)
        {
            tracing::warn!(%error, "could not refresh the custom transformation typings");
        }
        let mut fingerprint = workspace_fingerprint(&self.workspace);
        self.reload();
        let mut changed_at = None;
        let mut reload_now = false;
        let mut next_poll = Instant::now() + POLL_INTERVAL;
        while !stop.load(Ordering::Acquire) {
            match requests.recv_timeout(next_poll.saturating_duration_since(Instant::now())) {
                Ok(Request::Transform(request)) => self.transform(*request, stop),
                Ok(Request::Reload) => reload_now = true,
                Err(mpsc::RecvTimeoutError::Timeout) => {}
                Err(mpsc::RecvTimeoutError::Disconnected) => break,
            }
            if stop.load(Ordering::Acquire) {
                break;
            }
            let now = Instant::now();
            if now >= next_poll {
                next_poll = now + POLL_INTERVAL;
                let next = workspace_fingerprint(&self.workspace);
                if next != fingerprint {
                    fingerprint = next;
                    changed_at = Some(now);
                }
            }
            if reload_now || changed_at.is_some_and(|changed| changed.elapsed() >= RELOAD_DEBOUNCE)
            {
                reload_now = false;
                changed_at = None;
                self.retry = Retry::default();
                self.reload();
            } else if self.retry.at.is_some_and(|at| now >= at) {
                self.reload();
            }
        }
        clear_active(&self.active);
        self.status.host_state = HostState::Stopped;
        self.publish();
    }

    /// Loads the config as it is now. A config that fails to load leaves the
    /// last good one active and reports the error; a removed config
    /// unregisters everything.
    fn reload(&mut self) {
        let config = match find_config(&self.workspace) {
            Ok(Some(config)) => config,
            Ok(None) => {
                self.retry = Retry::default();
                if self.loaded.is_some() || self.status.host_state != HostState::NotConfigured {
                    self.deactivate();
                }
                return;
            }
            Err(error) => {
                self.reject(&error);
                return;
            }
        };
        self.generation += 1;
        let started = Instant::now();
        match load_config(&self.workspace, config) {
            Ok((script, candidate)) => {
                self.retry = Retry::default();
                activate(
                    &self.active,
                    self.generation,
                    candidate.limits.clone(),
                    self.requests.clone(),
                );
                let permissions = script.permissions().clone();
                self.loaded = Some(Loaded {
                    generation: self.generation,
                    script,
                    limits: candidate.limits,
                });
                self.status = StatusSnapshot {
                    active_generation: Some(self.generation),
                    transformations: candidate.transformations,
                    host_state: HostState::Active,
                    last_reload_error: None,
                    permissions: permissions.capabilities().any().then_some(permissions),
                };
                self.publish();
                tracing::info!(
                    generation = self.generation,
                    duration_us = started.elapsed().as_micros(),
                    "custom transformations loaded"
                );
            }
            Err(error) => self.reject(&error),
        }
    }

    fn reject(&mut self, error: &str) {
        self.schedule_retry(error);
        self.status.host_state = if self.loaded.is_some() {
            HostState::Active
        } else {
            HostState::Unavailable
        };
        self.status.last_reload_error = Some(bounded_status_error(error));
        self.publish();
        tracing::error!(
            error,
            active = self.loaded.is_some(),
            retry_in_ms = self
                .retry
                .at
                .map(|at| at.saturating_duration_since(Instant::now()).as_millis() as u64),
            "custom transformation config rejected; any previous config stays active"
        );
    }

    /// Schedules another load after one that ran out of time, which a busy
    /// system can cause on its own; any other error waits for an edit.
    fn schedule_retry(&mut self, error: &str) {
        let delay = script::is_timeout(error)
            .then(|| LOAD_RETRY_DELAYS.get(self.retry.attempts))
            .flatten();
        match delay {
            Some(delay) => {
                self.retry.attempts += 1;
                self.retry.at = Some(Instant::now() + *delay);
            }
            None => self.retry.at = None,
        }
    }

    /// Forgets everything the last config registered.
    fn deactivate(&mut self) {
        self.loaded = None;
        clear_active(&self.active);
        self.status = StatusSnapshot {
            host_state: HostState::NotConfigured,
            ..StatusSnapshot::default()
        };
        self.publish();
    }

    fn publish(&self) {
        let mut shared = self
            .shared
            .write()
            .unwrap_or_else(|error| error.into_inner());
        *shared = SharedState {
            loaded: self.loaded.is_some(),
            error: self.status.last_reload_error.clone(),
            custom: self
                .status
                .transformations
                .iter()
                .filter(|transformation| !is_builtin_transformation(&transformation.id))
                .cloned()
                .collect(),
            permissions: self.status.permissions.clone(),
        };
    }

    fn transform(&self, request: TransformationRequest, stop: &AtomicBool) {
        let started = Instant::now();
        let result = match self
            .loaded
            .as_ref()
            .filter(|loaded| loaded.generation == request.generation)
        {
            None => Err("custom transformation generation is unavailable".into()),
            Some(loaded) => self
                .run_chain(loaded, &request, stop)
                .map_err(|error| bounded_error(&error)),
        };
        tracing::info!(
            generation = request.generation,
            status = if result.is_ok() {
                "completed"
            } else {
                "failed"
            },
            duration_us = started.elapsed().as_micros(),
            "custom transformation"
        );
        let _ = request.response.send(result);
    }

    /// Runs `request`'s transformations in order, each under its own limit.
    fn run_chain(
        &self,
        loaded: &Loaded,
        request: &TransformationRequest,
        stop: &AtomicBool,
    ) -> std::result::Result<String, String> {
        let context = json(&invocation_context(&request.context, request.source));
        let allowed = self.allowed(&loaded.script);
        let mut text = request.text.clone();
        for id in &request.ids {
            let limit = loaded.limits.get(id).copied().unwrap_or(PURE_TIMEOUT);
            let started = Instant::now();
            let result = loaded
                .script
                .transform(id, &text, &context, limit, allowed, stop);
            tracing::info!(
                generation = loaded.generation,
                id,
                status = if result.is_ok() {
                    "completed"
                } else {
                    "failed"
                },
                duration_ms = started.elapsed().as_millis() as u64,
                "custom transformation step"
            );
            text = result?;
            if text.len() > MAX_TRANSFORMATION_TEXT_BYTES {
                return Err("custom transformation output is too large".into());
            }
        }
        Ok(text)
    }

    /// The host APIs `script` may use: what it can reach, once the person
    /// allowed this exact config.
    fn allowed(&self, script: &Script) -> Capabilities {
        let permissions = script.permissions();
        let approved = permissions.capabilities().any()
            && self
                .trust_file
                .as_deref()
                .and_then(trust::approved)
                .is_some_and(|hash| hash == permissions.hash);
        if approved {
            permissions.capabilities()
        } else {
            Capabilities::NONE
        }
    }
}

fn activate(
    active: &RwLock<Option<ActiveTransformations>>,
    generation: u64,
    limits: HashMap<String, Duration>,
    requests: SyncSender<Request>,
) {
    *active.write().unwrap_or_else(|error| error.into_inner()) = Some(ActiveTransformations {
        generation,
        limits,
        requests,
    });
}

fn clear_active(active: &RwLock<Option<ActiveTransformations>>) {
    *active.write().unwrap_or_else(|error| error.into_inner()) = None;
}

/// Loads `config` from `workspace` and validates its transformations.
fn load_config(workspace: &Path, config: &str) -> Result<(Script, Candidate), String> {
    let script = Script::load(workspace, config)?;
    if script.registration().len() > MAX_REGISTRATION_BYTES {
        return Err(format!(
            "the config registers more than {MAX_REGISTRATION_BYTES} bytes of transformations"
        ));
    }
    let registration: Registration = serde_json::from_str(script.registration())
        .map_err(|error| format!("the config's transformations are invalid: {error}"))?;
    if registration.transformations.len() > MAX_TRANSFORMATIONS {
        return Err(format!(
            "personal registry exceeds {MAX_TRANSFORMATIONS} transformations"
        ));
    }
    let default_limit = if script.permissions().capabilities().any() {
        IO_TIMEOUT
    } else {
        PURE_TIMEOUT
    };
    let limits = registration
        .transformations
        .iter()
        .map(|transformation| {
            let limit = transformation
                .timeout
                .map_or(default_limit, Duration::from_millis)
                .min(MAX_TIMEOUT);
            (transformation.id.clone(), limit)
        })
        .collect();
    let transformations = registration
        .transformations
        .into_iter()
        .map(|transformation| StatusTransformation {
            id: transformation.id,
            name: transformation.name,
            description: transformation.description,
        })
        .collect::<Vec<_>>();
    validate_transformations(&transformations)?;
    Ok((
        script,
        Candidate {
            limits,
            transformations,
        },
    ))
}

/// Loads `workspace`'s config as the worker would and reports its status.
fn check_workspace_at(
    workspace: &Path,
    trust_file: Option<&Path>,
) -> Result<TransformStatus, String> {
    let Some(config) = find_config(workspace)? else {
        return Err(format!(
            "no dive.config.ts or dive.config.js in {}",
            workspace.display()
        ));
    };
    let (script, candidate) = load_config(workspace, config)?;
    let permissions = script.permissions().clone();
    let shared = SharedState {
        loaded: true,
        error: None,
        custom: candidate.transformations,
        permissions: Some(permissions),
    };
    Ok(build_status(&shared, trust_file))
}

struct Candidate {
    /// Each transformation's time limit, by id.
    limits: HashMap<String, Duration>,
    transformations: Vec<StatusTransformation>,
}

fn json(value: &impl Serialize) -> String {
    serde_json::to_string(value).expect("plain data serializes")
}

/// The registration a config's `install` produces.
#[derive(Deserialize)]
struct Registration {
    #[serde(default)]
    transformations: Vec<RegisteredTransformation>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct RegisteredTransformation {
    id: String,
    name: String,
    description: Option<String>,
    /// Milliseconds; the default depends on what the config can reach.
    timeout: Option<u64>,
}

struct ActiveTransformations {
    generation: u64,
    /// Each registered transformation's time limit, by id.
    limits: HashMap<String, Duration>,
    requests: SyncSender<Request>,
}

impl Clone for ActiveTransformations {
    fn clone(&self) -> Self {
        Self {
            generation: self.generation,
            limits: self.limits.clone(),
            requests: self.requests.clone(),
        }
    }
}

struct TransformationRequest {
    generation: u64,
    ids: Vec<String>,
    text: String,
    context: ContextSnapshot,
    source: crate::dictation::processor::Source,
    response: SyncSender<std::result::Result<String, String>>,
}

fn spongebob_case(text: &str) -> String {
    let mut uppercase = false;
    let mut output = String::with_capacity(text.len());
    for character in text.chars() {
        if !character.is_alphabetic() {
            output.push(character);
            continue;
        }
        if uppercase {
            output.extend(character.to_uppercase());
        } else {
            output.extend(character.to_lowercase());
        }
        uppercase = !uppercase;
    }
    output
}

// Full stops and pauses only. A question mark, an exclamation mark, or an
// ellipsis changes what a message says, so those stay, and so do closing
// quotes and brackets, keeping a dictated quotation or parenthetical paired.
const TRAILING_PUNCTUATION: &[char] = &[
    '.', ',', ';', ':', '\u{3002}', '\u{3001}', '\u{ff0c}', '\u{ff1b}', '\u{ff1a}',
];

fn remove_trailing_punctuation(text: &str) -> String {
    let body = text.trim_end();
    let trailing_whitespace = &text[body.len()..];
    if body.ends_with("...") {
        return text.to_string();
    }
    let mut output = body.trim_end_matches(TRAILING_PUNCTUATION).to_string();
    output.push_str(trailing_whitespace);
    output
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct InvocationContext {
    /// Where the text came from: a dictation or typed text.
    source: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    application: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    browser_host: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    browser_url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    window_title: Option<String>,
}

fn invocation_context(
    context: &ContextSnapshot,
    source: crate::dictation::processor::Source,
) -> InvocationContext {
    let browser_host = context.browser_host();
    InvocationContext {
        source: source.as_str(),
        application: context.application.clone(),
        browser_host: browser_host.as_deref().map(Into::into),
        browser_url: context.browser_url.as_ref().map(ToString::to_string),
        window_title: context.window_title.clone(),
    }
}

/// Extensions the script host loads, in any case, shared with the loader so
/// every file it can import is one the watcher reloads.
const SCRIPT_EXTENSIONS: [&str; 5] = ["ts", "js", "mjs", "mts", "json"];
/// Extensions the script host erases types from, and the ones a TypeScript
/// declaration file can have.
const TYPESCRIPT_EXTENSIONS: [&str; 2] = ["ts", "mts"];

/// `.ts, .js, .mjs, .mts, .json` for messages about what can be imported.
fn script_extension_list() -> String {
    SCRIPT_EXTENSIONS
        .iter()
        .map(|extension| format!(".{extension}"))
        .collect::<Vec<_>>()
        .join(", ")
}

/// The last component's stem and lowercased extension, or None when it has no
/// extension.
fn script_name_parts(path: &Path) -> Option<(&str, String)> {
    let name = path.file_name()?.to_str()?;
    let (stem, extension) = name.rsplit_once('.')?;
    Some((stem, extension.to_ascii_lowercase()))
}

/// Whether `path` names a file the script host loads, and so one the reload
/// watcher tracks. Declaration files only describe the API, so editing one
/// never needs a reload.
fn is_script_file(path: &Path) -> bool {
    let Some((stem, extension)) = script_name_parts(path) else {
        return false;
    };
    if !SCRIPT_EXTENSIONS.contains(&extension.as_str()) {
        return false;
    }
    let declaration = (stem.ends_with(".d") || stem.ends_with(".D"))
        && TYPESCRIPT_EXTENSIONS.contains(&extension.as_str());
    !declaration
}

fn workspace_fingerprint(root: &Path) -> u64 {
    let mut hash = 1469598103934665603;
    let mut queue = VecDeque::from([(root.to_path_buf(), 0_usize)]);
    let mut visited = 0;
    while let Some((path, depth)) = queue.pop_front() {
        if depth > MAX_WATCH_DEPTH || visited >= MAX_WATCH_ENTRIES {
            hash ^= u64::MAX;
            break;
        }
        let Ok(entries) = fs::read_dir(path) else {
            continue;
        };
        let mut entries = entries.flatten().collect::<Vec<_>>();
        entries.sort_by_key(|entry| entry.file_name());
        for entry in entries {
            visited += 1;
            if visited > MAX_WATCH_ENTRIES {
                hash ^= u64::MAX;
                break;
            }
            let path = entry.path();
            let name = entry.file_name();
            if name == "node_modules"
                || name == ".git"
                || name == trust::TRUST_FILE
                || name == "dive.d.ts"
            {
                continue;
            }
            let Ok(metadata) = fs::symlink_metadata(&path) else {
                continue;
            };
            if metadata.file_type().is_symlink() {
                continue;
            }
            if metadata.is_dir() {
                queue.push_back((path, depth + 1));
            } else if metadata.is_file() && is_script_file(&path) {
                for byte in path.as_os_str().as_encoded_bytes() {
                    hash = hash
                        .wrapping_mul(1099511628211)
                        .wrapping_add(u64::from(*byte));
                }
                hash ^= metadata.len();
                let modified = metadata.modified().unwrap_or(SystemTime::UNIX_EPOCH);
                if let Ok(duration) = modified.duration_since(SystemTime::UNIX_EPOCH) {
                    hash ^= duration.as_nanos() as u64;
                }
            }
        }
    }
    hash
}

fn validate_transformations(transformations: &[StatusTransformation]) -> Result<(), String> {
    let mut ids = HashSet::new();
    for transformation in transformations {
        validate_text(&transformation.id, "transformation id", 128)?;
        validate_text(&transformation.name, "transformation name", 1024)?;
        if let Some(description) = &transformation.description {
            validate_text(description, "transformation description", 1024)?;
        }
        if !ids.insert(transformation.id.clone()) {
            return Err("transformation IDs must be unique".into());
        }
    }
    Ok(())
}

fn validate_text(value: &str, label: &str, max_bytes: usize) -> Result<(), String> {
    if value.trim().is_empty() || value.len() > max_bytes {
        Err(format!(
            "{label} must be non-empty and at most {max_bytes} bytes"
        ))
    } else {
        Ok(())
    }
}

fn bounded_error(message: &str) -> String {
    message.chars().take(4096).collect()
}

fn bounded_status_error(message: &str) -> String {
    message[..message.floor_char_boundary(MAX_STATUS_ERROR_BYTES)].to_owned()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::AtomicU64;

    mod host_apis;

    /// A temp path no other test or later run shares.
    fn unique_temp_dir(prefix: &str) -> PathBuf {
        static NEXT: AtomicU64 = AtomicU64::new(0);
        let id = NEXT.fetch_add(1, Ordering::Relaxed);
        let nanos = SystemTime::now()
            .duration_since(SystemTime::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        std::env::temp_dir().join(format!("{prefix}-{}-{id}-{nanos}", std::process::id()))
    }

    #[test]
    fn transformation_context_names_its_source() {
        use crate::dictation::processor::Source;
        let context = ContextSnapshot::default();
        let read = |source| -> serde_json::Value {
            serde_json::from_str(&json(&invocation_context(&context, source))).unwrap()
        };
        assert_eq!(read(Source::Dictation)["source"], "dictation");
        assert_eq!(read(Source::TypedText)["source"], "typed-text");
        assert!(read(Source::Dictation).get("application").is_none());
    }

    #[test]
    fn transformations_see_the_source_that_produced_the_text() {
        let harness = Harness::new(
            r#"export default { transformations: { source: { name: "Source", transform: (text, context) => `${text}:${context.source}` } } }"#,
        );
        assert_eq!(
            harness.transform(&["source"], "hi").unwrap(),
            "hi:dictation"
        );
        assert_eq!(
            harness
                .transform_with(
                    crate::dictation::processor::Source::TypedText,
                    &["source"],
                    "hi",
                )
                .unwrap(),
            "hi:typed-text"
        );
    }

    #[test]
    fn transformation_client_dispatches_only_registered_ids() {
        let (requests, receiver) = mpsc::sync_channel(1);
        let client = TransformationClient::default();
        activate(
            &client.active,
            4,
            HashMap::from([("prefix".into(), PURE_TIMEOUT)]),
            requests,
        );
        let worker = thread::spawn(move || {
            let Request::Transform(request) = receiver.recv().unwrap() else {
                panic!("expected transformation request");
            };
            assert_eq!(request.generation, 4);
            assert_eq!(request.ids, ["prefix"]);
            request
                .response
                .send(Ok(format!("PREFIX:{}", request.text)))
                .unwrap();
        });

        let transformed = client
            .transform(
                &["prefix".into(), LOWERCASE_TRANSFORMATION_ID.into()],
                "HELLO",
                &ContextSnapshot::default(),
                &AtomicBool::new(false),
                crate::dictation::processor::Source::Dictation,
            )
            .unwrap();

        assert_eq!(transformed, "prefix:hello");
        assert!(
            client
                .transform(
                    &["missing".into()],
                    "HELLO",
                    &ContextSnapshot::default(),
                    &AtomicBool::new(false),
                    crate::dictation::processor::Source::Dictation,
                )
                .is_err()
        );
        worker.join().unwrap();
    }

    #[test]
    fn built_in_transformations_do_not_require_the_personal_command_host() {
        let client = TransformationClient::default();
        let context = ContextSnapshot::default();
        let cancelled = AtomicBool::new(false);

        assert_eq!(
            client
                .transform(
                    &[LOWERCASE_TRANSFORMATION_ID.into()],
                    "Hello, WORLD!",
                    &context,
                    &cancelled,
                    crate::dictation::processor::Source::Dictation,
                )
                .unwrap(),
            "hello, world!"
        );
        assert_eq!(
            client
                .transform(
                    &[SPONGEBOB_TRANSFORMATION_ID.into()],
                    "Sponge Bob!",
                    &context,
                    &cancelled,
                    crate::dictation::processor::Source::Dictation,
                )
                .unwrap(),
            "sPoNgE bOb!"
        );
    }

    #[test]
    fn no_trailing_punctuation_strips_only_the_final_run() {
        assert_eq!(
            remove_trailing_punctuation("The quick, brown fox jumped over the lazy dog."),
            "The quick, brown fox jumped over the lazy dog"
        );
        assert_eq!(remove_trailing_punctuation("好的。"), "好的");
        assert_eq!(remove_trailing_punctuation("你好："), "你好");
        assert_eq!(remove_trailing_punctuation("你好；"), "你好");
    }

    #[test]
    fn no_trailing_punctuation_keeps_questions_exclamations_and_ellipses() {
        for input in [
            "Are you coming?",
            "Ship it!",
            "Wait, what?!",
            "你好？",
            "太好了！",
            "Well…",
            "Well...",
        ] {
            assert_eq!(remove_trailing_punctuation(input), input);
        }
        assert_eq!(remove_trailing_punctuation("Really?."), "Really?");
    }

    #[test]
    fn no_trailing_punctuation_keeps_quotes_brackets_and_symbols() {
        for input in ["(see above)", "He said \"hi.\"", "up 5%"] {
            assert_eq!(remove_trailing_punctuation(input), input);
        }
    }

    #[test]
    fn no_trailing_punctuation_preserves_trailing_whitespace_and_empty_input() {
        assert_eq!(remove_trailing_punctuation("Good dog. "), "Good dog ");
        assert_eq!(remove_trailing_punctuation("   "), "   ");
        assert_eq!(remove_trailing_punctuation(""), "");
        assert_eq!(remove_trailing_punctuation("..."), "...");
    }

    #[test]
    fn built_in_transformations_chain_in_selected_order() {
        let client = TransformationClient::default();
        let context = ContextSnapshot::default();
        let cancelled = AtomicBool::new(false);
        let chain = |ids: &[&str]| {
            client
                .transform(
                    &ids.iter().map(|id| (*id).into()).collect::<Vec<_>>(),
                    "abcd",
                    &context,
                    &cancelled,
                    crate::dictation::processor::Source::Dictation,
                )
                .unwrap()
        };

        assert_eq!(
            chain(&[LOWERCASE_TRANSFORMATION_ID, SPONGEBOB_TRANSFORMATION_ID]),
            "aBcD"
        );
        assert_eq!(
            chain(&[SPONGEBOB_TRANSFORMATION_ID, LOWERCASE_TRANSFORMATION_ID]),
            "abcd"
        );
        assert_eq!(
            client
                .transform(
                    &[NO_TRAILING_PUNCTUATION_TRANSFORMATION_ID.into()],
                    "abcd.",
                    &context,
                    &cancelled,
                    crate::dictation::processor::Source::Dictation,
                )
                .unwrap(),
            "abcd"
        );
    }

    #[test]
    fn built_in_transformations_replace_matching_personal_catalog_entries() {
        let mut status = StatusSnapshot {
            transformations: vec![
                StatusTransformation {
                    id: LOWERCASE_TRANSFORMATION_ID.into(),
                    name: "Custom lowercase".into(),
                    description: None,
                },
                StatusTransformation {
                    id: NO_TRAILING_PUNCTUATION_TRANSFORMATION_ID.into(),
                    name: "Custom trailing punctuation".into(),
                    description: None,
                },
                StatusTransformation {
                    id: "custom".into(),
                    name: "Custom".into(),
                    description: None,
                },
            ],
            ..StatusSnapshot::default()
        };

        include_builtin_transformations(&mut status);

        assert_eq!(
            status
                .transformations
                .iter()
                .map(|transformation| transformation.id.as_str())
                .collect::<Vec<_>>(),
            [
                LOWERCASE_TRANSFORMATION_ID,
                SPONGEBOB_TRANSFORMATION_ID,
                NO_TRAILING_PUNCTUATION_TRANSFORMATION_ID,
                "custom"
            ]
        );
        assert_eq!(status.transformations[0].name, "Lowercase");
        assert_eq!(status.transformations[2].name, "No final period");
    }

    #[test]
    fn workspace_fingerprint_tracks_every_loaded_file_kind() {
        let root = unique_temp_dir("dive-watch-kinds");
        fs::create_dir_all(root.join("lib")).unwrap();
        let watched = [
            "dive.config.ts",
            "spelling.js",
            "lib/words.mjs",
            "lib/types.mts",
            "data.json",
            "lib/upper.JS",
            "lib/foo.d.js",
        ];
        for name in watched {
            fs::write(root.join(name), "first").unwrap();
        }
        fs::write(root.join("notes.md"), "first").unwrap();
        fs::write(root.join("dive.d.ts"), "first").unwrap();
        fs::write(root.join("lib/x.d.mts"), "first").unwrap();
        fs::write(root.join(trust::TRUST_FILE), "{}").unwrap();
        let mut fingerprint = workspace_fingerprint(&root);
        for name in watched {
            fs::write(root.join(name), "second").unwrap();
            let next = workspace_fingerprint(&root);
            assert_ne!(next, fingerprint, "editing {name} should reload");
            fingerprint = next;
        }
        fs::write(root.join("lib/new.js"), "first").unwrap();
        assert_ne!(
            workspace_fingerprint(&root),
            fingerprint,
            "a new .js file should reload"
        );
        fingerprint = workspace_fingerprint(&root);
        fs::write(root.join("notes.md"), "changed").unwrap();
        fs::write(root.join("dive.d.ts"), "changed").unwrap();
        fs::write(root.join("lib/x.d.mts"), "changed").unwrap();
        fs::write(root.join(trust::TRUST_FILE), "{\"approved\":\"x\"}").unwrap();
        assert_eq!(workspace_fingerprint(&root), fingerprint);
        fs::remove_dir_all(root).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn workspace_fingerprint_does_not_follow_symlinks_or_excessive_depth() {
        let root = unique_temp_dir("dive-watch");
        let outside = unique_temp_dir("dive-watch-outside").with_extension("ts");
        fs::create_dir_all(&root).unwrap();
        fs::write(&outside, "first").unwrap();
        std::os::unix::fs::symlink(&outside, root.join("linked.ts")).unwrap();
        let mut deep = root.clone();
        for _ in 0..=MAX_WATCH_DEPTH {
            deep.push("nested");
            fs::create_dir(&deep).unwrap();
        }
        let hidden = deep.join("hidden.ts");
        fs::write(&hidden, "first").unwrap();
        let initial = workspace_fingerprint(&root);
        fs::write(&outside, "changed outside").unwrap();
        fs::write(&hidden, "changed too deep").unwrap();

        assert_eq!(workspace_fingerprint(&root), initial);
        fs::remove_dir_all(root).unwrap();
        fs::remove_file(outside).unwrap();
    }

    #[test]
    fn transform_status_serializes_the_documented_fields() {
        let status = TransformStatus {
            loaded: true,
            error: Some("bad".into()),
            transformations: vec![StatusTransformation {
                id: "echo".into(),
                name: "Echo".into(),
                description: Some("Echoes input".into()),
            }],
            pending_permissions: vec!["fetch localhost".into()],
            trusted: false,
        };
        let value = serde_json::to_value(&status).unwrap();
        assert_eq!(value["loaded"], true);
        assert_eq!(value["error"], "bad");
        assert_eq!(value["transformations"][0]["id"], "echo");
        assert_eq!(value["pendingPermissions"][0], "fetch localhost");
        assert_eq!(value["trusted"], false);
        let roundtrip: TransformStatus = serde_json::from_value(value).unwrap();
        assert_eq!(roundtrip, status);
    }

    struct Harness {
        root: PathBuf,
        worker: Worker,
        _requests: Receiver<Request>,
    }

    impl Harness {
        fn new(config: &str) -> Self {
            let root = unique_temp_dir("dive-transforms");
            let workspace = root.join("dive");
            fs::create_dir_all(&workspace).unwrap();
            fs::write(workspace.join("dive.config.ts"), config).unwrap();
            Self::with_workspace(root, workspace)
        }

        fn with_workspace(root: PathBuf, workspace: PathBuf) -> Self {
            let (requests, request_receiver) = mpsc::sync_channel(4);
            let trust_file = workspace.join(trust::TRUST_FILE);
            let active = Arc::new(RwLock::new(None));
            let shared = Arc::new(RwLock::new(SharedState::default()));
            let mut worker = Worker {
                active,
                shared,
                requests: requests.clone(),
                workspace,
                trust_file: Some(trust_file),
                generation: 0,
                loaded: None,
                retry: Retry::default(),
                status: StatusSnapshot::default(),
            };
            worker.reload();
            Self {
                root,
                worker,
                _requests: request_receiver,
            }
        }

        fn write(&mut self, config: &str) {
            fs::write(self.worker.workspace.join("dive.config.ts"), config).unwrap();
            self.worker.reload();
        }

        fn generation(&self) -> u64 {
            self.worker.status.active_generation.unwrap_or(0)
        }

        /// Allows the loaded config to use what it reaches.
        fn allow(&self) {
            let permissions = self.worker.status.permissions.as_ref().unwrap();
            trust::approve(self.worker.trust_file.as_ref().unwrap(), &permissions.hash).unwrap();
            self.worker.publish();
        }

        fn error(&self) -> String {
            self.worker
                .status
                .last_reload_error
                .clone()
                .unwrap_or_default()
        }

        fn transform(&self, ids: &[&str], text: &str) -> std::result::Result<String, String> {
            self.transform_with(crate::dictation::processor::Source::Dictation, ids, text)
        }

        fn transform_with(
            &self,
            source: crate::dictation::processor::Source,
            ids: &[&str],
            text: &str,
        ) -> std::result::Result<String, String> {
            let (response, result) = mpsc::sync_channel(1);
            self.worker.transform(
                TransformationRequest {
                    generation: self.generation(),
                    ids: ids.iter().map(ToString::to_string).collect(),
                    text: text.into(),
                    context: ContextSnapshot::default(),
                    source,
                    response,
                },
                &AtomicBool::new(false),
            );
            result.recv().unwrap()
        }
    }

    impl Drop for Harness {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.root);
        }
    }

    #[test]
    fn the_starter_config_registers_transformations() {
        let harness = Harness::new(TEMPLATE_CONFIG);
        assert_eq!(
            harness.worker.status.host_state,
            HostState::Active,
            "{}",
            harness.error()
        );
        assert_eq!(
            harness.transform(&["trim-whitespace"], "  hi  ").unwrap(),
            "hi"
        );
    }

    #[test]
    fn legacy_configs_with_commands_still_load_transformations() {
        let harness = Harness::new(
            r#"import { choice, defineHexConfig, digit, letter, openUrl, union } from "@hex/commands"
export default defineHexConfig({
  transformations: {
    exclaim: { name: "Exclaim", transform: (text) => `${text}!` },
  },
  commands: {
    "open-example": {
      phrases: ["open example"],
      action: openUrl("https://example.com"),
    },
    "control-key": {
      phrases: ["control {key}"],
      captures: { key: union(letter(), digit(), choice(["home", "end"] as const)) },
      run: ({ hex, captures }) => hex.press({ key: String(captures.key), modifiers: ["control"] }),
    },
  },
})
"#,
        );
        assert_eq!(
            harness.worker.status.host_state,
            HostState::Active,
            "{}",
            harness.error()
        );
        assert_eq!(harness.transform(&["exclaim"], "hi").unwrap(), "hi!");
    }

    #[test]
    fn both_import_aliases_and_both_define_helpers_work() {
        for (module, define) in [
            ("@dive/commands", "defineDiveConfig"),
            ("@hex/commands", "defineHexConfig"),
            ("@dive/commands", "defineHexConfig"),
            ("@hex/commands", "defineDiveConfig"),
        ] {
            let harness = Harness::new(&format!(
                r#"import {{ {define} }} from "{module}"
export default {define}({{
  transformations: {{ shout: {{ name: "Shout", transform: (text) => `${{text}}!` }} }},
}})
"#
            ));
            assert_eq!(
                harness.worker.status.host_state,
                HostState::Active,
                "{module}/{define}: {}",
                harness.error()
            );
            assert_eq!(
                harness.transform(&["shout"], "hi").unwrap(),
                "hi!",
                "{module}/{define}"
            );
        }
    }

    #[test]
    fn transformations_chain_with_built_ins_and_failures_keep_nothing() {
        let harness = Harness::new(
            r#"import { defineDiveConfig } from "@dive/commands"
export default defineDiveConfig({
  transformations: {
    exclaim: { name: "Exclaim", transform: (text: string): string => `${text}!` },
    later: { name: "Later", transform: async (text) => text.toUpperCase() },
    broken: { name: "Broken", transform: () => { throw new TypeError("bad input") } },
    number: { name: "Number", transform: () => 7 },
  },
})
"#,
        );
        assert_eq!(
            harness.transform(&["exclaim", "later"], "hi").unwrap(),
            "HI!"
        );
        let error = harness.transform(&["exclaim", "broken"], "hi").unwrap_err();
        assert!(error.starts_with("TypeError: bad input"), "{error}");
        assert!(
            harness
                .transform(&["number"], "hi")
                .unwrap_err()
                .contains("did not return a string")
        );
        assert_eq!(
            harness
                .worker
                .status
                .transformations
                .iter()
                .map(|transformation| transformation.id.as_str())
                .collect::<Vec<_>>(),
            ["exclaim", "later", "broken", "number"]
        );
    }

    #[test]
    fn runaway_scripts_stop_at_the_time_limit_and_the_config_keeps_working() {
        let harness = Harness::new(
            r#"export default {
  transformations: {
    spin: { name: "Spin", transform: () => { for (;;) {} } },
    wait: { name: "Wait", transform: () => new Promise(() => {}) },
    grow: { name: "Grow", transform: () => { const a = []; for (;;) a.push("x".repeat(1024)) } },
    echo: { name: "Echo", transform: (text) => text },
  },
}
"#,
        );
        let started = Instant::now();
        assert_eq!(
            harness.transform(&["spin"], "hi").unwrap_err(),
            "timed out after 1000 ms"
        );
        assert!(started.elapsed() < PURE_TIMEOUT * 2);
        assert!(
            harness
                .transform(&["wait"], "hi")
                .unwrap_err()
                .contains("never settled")
        );
        let error = harness.transform(&["grow"], "hi").unwrap_err();
        assert!(
            error.contains("out of memory") || error.contains("timed out"),
            "{error}"
        );
        assert_eq!(
            harness.transform(&["echo"], "still here").unwrap(),
            "still here"
        );
    }

    #[test]
    fn a_load_that_runs_out_of_time_is_retried_with_backoff() {
        let mut harness = Harness::new("for (;;) {}\nexport default {}\n");
        assert!(script::is_timeout(&harness.error()), "{}", harness.error());
        assert_eq!(harness.worker.status.host_state, HostState::Unavailable);
        assert_eq!(harness.worker.retry.attempts, 1);
        let due = harness
            .worker
            .retry
            .at
            .expect("a timed-out load is retried");
        assert!(due <= Instant::now() + LOAD_RETRY_DELAYS[0]);

        // Each further timeout waits longer, and the retries stop after the last delay.
        let error = harness.error();
        for attempt in 2..=LOAD_RETRY_DELAYS.len() {
            harness.worker.reject(&error);
            assert_eq!(harness.worker.retry.attempts, attempt);
            assert!(harness.worker.retry.at.is_some());
        }
        harness.worker.reject(&error);
        assert_eq!(harness.worker.retry.at, None);

        // An error in the config itself waits for an edit.
        harness.worker.retry = Retry::default();
        harness
            .worker
            .reject("SyntaxError: dive.config.ts:1:1: nope");
        assert_eq!(harness.worker.retry.at, None);
        assert!(!script::is_timeout("Error: timed out after 5 ms"));

        // The retry loads the config once the system has time for it.
        harness.worker.retry.at = Some(Instant::now());
        harness.write(
            r#"export default { transformations: { echo: { name: "Echo", transform: (t) => t } } }"#,
        );
        assert_eq!(harness.worker.status.host_state, HostState::Active);
        assert_eq!(harness.worker.retry.at, None);
        assert_eq!(harness.worker.retry.attempts, 0);
        assert_eq!(harness.transform(&["echo"], "back").unwrap(), "back");
    }

    #[test]
    fn load_errors_name_the_file_line_and_column_and_keep_the_last_good_config() {
        let mut harness = Harness::new(
            r#"export default { transformations: { echo: { name: "Echo", transform: (t) => t } } }"#,
        );
        let generation = harness.generation();

        harness.write("const a = 1\nenum Color { Red }\nexport default {}\n");
        assert!(
            harness
                .error()
                .contains("SyntaxError: dive.config.ts:2:1: TypeScript enums"),
            "{}",
            harness.error()
        );
        assert_eq!(harness.worker.status.host_state, HostState::Active);
        assert_eq!(harness.generation(), generation);
        assert_eq!(harness.transform(&["echo"], "kept").unwrap(), "kept");

        harness.write("export default {\n  transformations: {\n    a: { name: \"x\", transform: (t) => t },,\n  },\n}\n");
        assert!(
            harness.error().starts_with("SyntaxError"),
            "{}",
            harness.error()
        );
        assert!(
            harness.error().contains("dive.config.ts:3:"),
            "{}",
            harness.error()
        );

        fs::remove_file(harness.worker.workspace.join("dive.config.ts")).unwrap();
        fs::write(
            harness.worker.workspace.join("dive.config.js"),
            "export default {\n  transformations: {\n    a: { name: \"x\" transform: (t) => t },\n  },\n}\n",
        )
        .unwrap();
        harness.worker.reload();
        assert!(
            harness.error().starts_with("SyntaxError"),
            "{}",
            harness.error()
        );
        assert!(
            harness.error().contains("dive.config.js:3:"),
            "{}",
            harness.error()
        );
        fs::remove_file(harness.worker.workspace.join("dive.config.js")).unwrap();

        harness.write("throw new Error(\"top level\")\nexport default {}\n");
        assert!(
            harness.error().starts_with("Error: top level"),
            "{}",
            harness.error()
        );
        assert_eq!(harness.generation(), generation);

        harness.write("export default { transformations: { echo: { name: \"Echo\", transform: (t) => t + \"?\" } } }\n");
        assert!(harness.worker.status.last_reload_error.is_none());
        assert!(harness.generation() > generation);
        assert_eq!(harness.transform(&["echo"], "new").unwrap(), "new?");

        fs::remove_file(harness.worker.workspace.join("dive.config.ts")).unwrap();
        harness.worker.reload();
        assert_eq!(harness.worker.status.host_state, HostState::NotConfigured);
        assert!(harness.worker.loaded.is_none());
    }

    #[test]
    fn stale_generations_never_reach_a_newer_config() {
        let mut harness = Harness::new(
            r#"export default { transformations: { echo: { name: "Echo", transform: (t) => t } } }"#,
        );
        let (response, result) = mpsc::sync_channel(1);
        let stale = harness.generation();
        harness.write(
            r#"export default { transformations: { echo: { name: "Echo", transform: (t) => t + t } } }"#,
        );
        harness.worker.transform(
            TransformationRequest {
                generation: stale,
                ids: vec!["echo".into()],
                text: "a".into(),
                context: ContextSnapshot::default(),
                source: crate::dictation::processor::Source::Dictation,
                response,
            },
            &AtomicBool::new(false),
        );
        assert!(result.recv().unwrap().is_err());
        assert_eq!(harness.transform(&["echo"], "a").unwrap(), "aa");
    }

    #[test]
    fn scripts_import_only_commands_and_files_in_the_folder() {
        let mut harness = Harness::new("export default {}");
        let workspace = harness.worker.workspace.clone();
        fs::create_dir_all(workspace.join("lib")).unwrap();
        fs::write(
            workspace.join("lib/words.ts"),
            "import data from \"../data.json\"\nexport const shout = (text: string): string => text.toUpperCase() + data.mark\n",
        )
        .unwrap();
        fs::write(workspace.join("data.json"), "{\"mark\": \"!\"}").unwrap();
        harness.write(
            "import { shout } from \"./lib/words\"\nexport default { transformations: { shout: { name: \"Shout\", transform: shout } } }\n",
        );
        assert_eq!(harness.transform(&["shout"], "hi").unwrap(), "HI!");

        fs::write(
            workspace.join("lib/plain.js"),
            "export const yell = (text) => text.toUpperCase()\n",
        )
        .unwrap();
        harness.write(
            "import { yell } from \"./lib/plain.js\"\nexport default { transformations: { yell: { name: \"Yell\", transform: yell } } }\n",
        );
        assert_eq!(harness.transform(&["yell"], "hi").unwrap(), "HI");

        fs::write(workspace.join("notes.txt"), "export const x = 1\n").unwrap();
        harness.write("import { x } from \"./notes.txt\"\nexport default {}\n");
        assert!(
            harness.error().contains("./notes.txt"),
            "a .txt import loaded as JavaScript: {}",
            harness.error()
        );

        for import in [
            "node:fs",
            "effect",
            "@dive/commands/effect",
            "@hex/commands/effect",
            "../outside.ts",
            "dive:host",
            "hex:host",
        ] {
            harness.write(&format!(
                "import {{ x }} from {import:?}\nexport default {{}}\n"
            ));
            assert!(!harness.error().is_empty(), "{import} was importable");
        }
        harness.write(
            "export default { transformations: { probe: { name: \"Probe\", transform: () => [typeof fetch, typeof setTimeout, typeof require, typeof process, typeof console.log].join(\" \") } } }\n",
        );
        assert_eq!(
            harness.transform(&["probe"], "").unwrap(),
            "function function undefined undefined function"
        );
    }

    #[test]
    fn initialization_writes_typings_and_a_starter_config_but_keeps_the_users() {
        let root = unique_temp_dir("dive-init");
        let workspace = root.join("dive");
        initialize_workspace_at(&workspace).unwrap();
        let status =
            check_workspace_at(&workspace, Some(&workspace.join(trust::TRUST_FILE))).unwrap();
        assert!(status.loaded);
        assert!(
            status
                .transformations
                .iter()
                .any(|transformation| transformation.id == "trim-whitespace")
        );
        assert_eq!(
            fs::read_to_string(workspace.join("dive.config.ts")).unwrap(),
            TEMPLATE_CONFIG
        );
        for name in ["dive.d.ts", "AGENTS.md", "tsconfig.json"] {
            assert!(workspace.join(name).is_file(), "{name}");
        }
        fs::write(workspace.join("dive.config.ts"), "// mine\n").unwrap();
        fs::write(workspace.join("dive.d.ts"), "// stale\n").unwrap();
        initialize_workspace_at(&workspace).unwrap();
        assert_eq!(
            fs::read_to_string(workspace.join("dive.config.ts")).unwrap(),
            "// mine\n"
        );
        assert_eq!(
            fs::read_to_string(workspace.join("dive.d.ts")).unwrap(),
            MANAGED_FILES[0].1
        );
        fs::write(workspace.join("dive.config.js"), "export default {}\n").unwrap();
        assert!(find_config(&workspace).is_err());
        fs::remove_dir_all(workspace).unwrap();
    }

    #[test]
    fn init_keeps_a_legacy_hex_config_and_does_not_add_a_dive_config() {
        let root = unique_temp_dir("dive-init-legacy");
        let workspace = root.join("dive");
        fs::create_dir_all(&workspace).unwrap();
        fs::write(workspace.join("hex.config.ts"), "// legacy\n").unwrap();
        let written = initialize_workspace_at(&workspace).unwrap();
        assert!(!workspace.join("dive.config.ts").exists());
        assert_eq!(
            fs::read_to_string(workspace.join("hex.config.ts")).unwrap(),
            "// legacy\n"
        );
        assert!(written.iter().any(|path| path.ends_with("dive.d.ts")));
        fs::remove_dir_all(workspace).unwrap();
    }

    fn wait_until(mut condition: impl FnMut() -> bool) {
        let deadline = Instant::now() + Duration::from_secs(5);
        while !condition() {
            assert!(Instant::now() < deadline, "condition timed out");
            thread::sleep(Duration::from_millis(10));
        }
    }

    #[test]
    fn client_status_check_init_and_transform_work_offline() {
        let root = unique_temp_dir("dive-client");
        let workspace = root.join("dive");
        let client = TransformationClient::with_workspace(workspace.clone());

        assert!(client.check().unwrap_err().contains("no dive.config.ts"));
        let written = client.init().unwrap();
        assert!(written.iter().any(|path| path.ends_with("dive.config.ts")));
        assert!(client.status().trusted);

        let config = r#"import { defineDiveConfig } from "@dive/commands"
export default defineDiveConfig({
  transformations: { echo: { name: "Echo", description: "Adds a bang", transform: (text) => text + "!" } },
})
"#;
        fs::write(workspace.join("dive.config.ts"), config).unwrap();
        let checked = client.check().unwrap();
        assert!(checked.loaded);
        assert!(checked.error.is_none());
        assert!(
            checked
                .transformations
                .iter()
                .any(|transformation| transformation.id == "echo")
        );
        assert!(checked.trusted);

        let fresh_root = unique_temp_dir("dive-fresh-template");
        let fresh = TransformationClient::with_workspace(fresh_root.join("dive"));
        fresh.init().unwrap();
        let fresh_checked = fresh.check().unwrap();
        assert!(fresh_checked.loaded);
        assert!(fresh_checked.trusted);
        assert!(fresh_checked.pending_permissions.is_empty());
        wait_until(|| {
            client
                .status()
                .transformations
                .iter()
                .any(|transformation| {
                    transformation.id == "echo"
                        && transformation.description.as_deref() == Some("Adds a bang")
                })
        });
        assert!(client.status().loaded);
        let output = client
            .transform(
                &["echo".into()],
                "hi",
                &ContextSnapshot::default(),
                &AtomicBool::new(false),
                crate::dictation::processor::Source::Dictation,
            )
            .unwrap();
        assert_eq!(output, "hi!");

        // Init rewrites managed typings but never overwrites the user's config.
        fs::write(workspace.join("dive.d.ts"), "// stale\n").unwrap();
        let written = client.init().unwrap();
        assert!(written.iter().any(|path| path.ends_with("dive.d.ts")));
        assert_eq!(
            fs::read_to_string(workspace.join("dive.config.ts")).unwrap(),
            config
        );
        assert_eq!(
            fs::read_to_string(workspace.join("dive.d.ts")).unwrap(),
            MANAGED_FILES[0].1
        );
        drop(client);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn client_trust_approves_the_current_hash_and_edits_require_retrust() {
        let root = unique_temp_dir("dive-trust-api");
        let workspace = root.join("dive");
        fs::create_dir_all(&workspace).unwrap();
        let config = r#"import { execFile } from "node:child_process"
export default {
  transformations: {
    run: { name: "Run", timeout: 5000, transform: (text) => new Promise((resolve, reject) => {
      execFile("/usr/bin/printf", ["%s", text], (error, stdout) => error ? reject(error) : resolve(stdout))
    }) },
  },
}
"#;
        fs::write(workspace.join("dive.config.ts"), config).unwrap();
        let client = TransformationClient::with_workspace(workspace.clone());
        wait_until(|| {
            client
                .status()
                .transformations
                .iter()
                .any(|transformation| transformation.id == "run")
        });
        let status = client.status();
        assert!(!status.trusted);
        assert_eq!(status.pending_permissions, ["run printf"]);
        let refused = client
            .transform(
                &["run".into()],
                "hi",
                &ContextSnapshot::default(),
                &AtomicBool::new(false),
                crate::dictation::processor::Source::Dictation,
            )
            .unwrap_err();
        assert!(
            refused.contains("has not allowed this config to run programs"),
            "{refused}"
        );

        let approved = client.trust().unwrap();
        assert!(approved.trusted);
        assert!(approved.pending_permissions.is_empty());
        let output = client
            .transform(
                &["run".into()],
                "hi",
                &ContextSnapshot::default(),
                &AtomicBool::new(false),
                crate::dictation::processor::Source::Dictation,
            )
            .unwrap();
        assert_eq!(output, "hi");

        // Any edit changes the hash and requires approval again.
        fs::write(
            workspace.join("dive.config.ts"),
            format!("{config}// edited\n"),
        )
        .unwrap();
        wait_until(|| {
            let status = client.status();
            !status.trusted && !status.pending_permissions.is_empty()
        });
        let refused = client
            .transform(
                &["run".into()],
                "hi",
                &ContextSnapshot::default(),
                &AtomicBool::new(false),
                crate::dictation::processor::Source::Dictation,
            )
            .unwrap_err();
        assert!(refused.contains("has not allowed this config"), "{refused}");
        client.trust().unwrap();
        assert_eq!(
            client
                .transform(
                    &["run".into()],
                    "hi",
                    &ContextSnapshot::default(),
                    &AtomicBool::new(false),
                    crate::dictation::processor::Source::Dictation,
                )
                .unwrap(),
            "hi"
        );
        drop(client);
        fs::remove_dir_all(root).unwrap();
    }
}
