//! `provider.describe`: what one login can do, asked from the harness itself.
//!
//! No model prompt and no quota. Each answer is parsed by `lazoo_providers::describe`; this file
//! runs the bounded queries and caches the result. Every child lives in a Job Object, is given
//! 20 seconds and 4 MiB of output, and dies with its job on every path, including cancellation.
//! Emails, plans and organizations are returned to the caller and nowhere else: nothing here
//! logs, stores or publishes a result.
use std::{
    collections::HashMap,
    ffi::OsStr,
    future::Future,
    path::Path,
    str::FromStr,
    sync::{Arc, Mutex as StdMutex, PoisonError},
    time::Duration,
};

use chrono::{SecondsFormat, Utc};
use lazoo_protocol::{
    AccountApiProtocol, AccountCredentialKind, IdentityState, PROVIDER_DESCRIPTION_V1,
    ProviderAccountRecord, ProviderAccountSpec, ProviderDescribeParams, ProviderDescription,
};
use lazoo_providers::{
    AntigravityAdapter, CLAUDE_PARENT_SESSION_ENVIRONMENT, CommandSpec, CopilotAdapter,
    ProviderKind, SessionRequest,
    describe::{self, Described},
};
use lazoo_runtime::{JobChild, JobCommand, LaunchEnvironment};
use reqwest::header::{AUTHORIZATION, HeaderMap, HeaderName, HeaderValue};
use serde_json::{Value, json};
use tokio::{
    io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader, Take},
    process::{ChildStdin, ChildStdout},
    sync::Mutex,
    time::{Instant, timeout},
};
use uuid::Uuid;

use super::{
    App, RpcError,
    accounts::{account_error, account_request, validate_endpoint},
    invalid_params, provider_error, to_value,
};

const DEADLINE: Duration = Duration::from_secs(20);
/// What an optional extra query may take, so that a slow one cannot cost the answer it adds to.
const OPTIONAL_DEADLINE: Duration = Duration::from_secs(8);
const KEY_CHECK_DEADLINE: Duration = Duration::from_secs(10);
const MAX_OUTPUT: usize = 4 * 1024 * 1024;
const MAX_KEY_RESPONSE: usize = 2 * 1024 * 1024;
const SUCCESS_TTL: Duration = Duration::from_mins(10);
const FAILURE_TTL: Duration = Duration::from_secs(15);

type Key = (ProviderKind, Option<Uuid>);

/// What went wrong, as one of the fixed sentences the owner sees.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum Failure {
    NotInstalled,
    TimedOut,
    Unreachable,
    Failed,
}

impl Failure {
    fn text(self) -> &'static str {
        match self {
            Self::NotInstalled => describe::NOT_INSTALLED,
            Self::TimedOut => describe::TIMED_OUT,
            Self::Unreachable => describe::UNREACHABLE,
            Self::Failed => describe::QUERY_FAILED,
        }
    }
}

struct Cached {
    description: ProviderDescription,
    stored: Instant,
    ttl: Duration,
}

/// Results per (provider, account). One slot per key, so concurrent callers for the same login
/// wait on one query and share its answer.
#[derive(Default)]
pub(super) struct DescribeCache {
    slots: StdMutex<HashMap<Key, Arc<Mutex<Option<Cached>>>>>,
}

impl DescribeCache {
    /// The cached answer, or the one `run` produces. `refresh` skips a cached answer but not one
    /// that finished after this call began, because that query already answers it.
    async fn get<F, Fut>(&self, key: Key, refresh: bool, run: F) -> ProviderDescription
    where
        F: FnOnce() -> Fut,
        Fut: Future<Output = ProviderDescription>,
    {
        let began = Instant::now();
        let slot = Arc::clone(
            self.slots
                .lock()
                .unwrap_or_else(PoisonError::into_inner)
                .entry(key)
                .or_default(),
        );
        let mut cached = slot.lock().await;
        if let Some(entry) = cached.as_ref()
            && (entry.stored > began || (!refresh && entry.stored.elapsed() < entry.ttl))
        {
            return entry.description.clone();
        }
        let description = run().await;
        // A signed-out or failed answer is what the owner is about to fix; ask again soon.
        let learned = description.identity.state == IdentityState::SignedIn
            || (description.identity.state == IdentityState::Unknown
                && !description.models.is_empty());
        *cached = Some(Cached {
            description: description.clone(),
            stored: Instant::now(),
            ttl: if learned { SUCCESS_TTL } else { FAILURE_TTL },
        });
        description
    }

    /// An account was put, removed or logged in: what was known about it is stale.
    pub(super) fn invalidate(&self, account: Uuid) {
        self.slots
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .retain(|(_, id), _| *id != Some(account));
    }
}

impl App {
    pub(super) async fn provider_describe(&self, params: Value) -> Result<Value, RpcError> {
        let params: ProviderDescribeParams = serde_json::from_value(account_request(params)?)
            .map_err(|_| invalid_params("invalid describe request"))?;
        let provider = ProviderKind::from_str(&params.provider).map_err(provider_error)?;
        let account = params
            .account_id
            .map(|id| self.store.provider_account(id))
            .transpose()
            .map_err(account_error)?;
        if let Some(account) = &account
            && (account.deleted || account.spec.provider != provider.as_str())
        {
            return Err(invalid_params("account does not belong to this provider"));
        }
        let description = self
            .describe_cache
            .get((provider, params.account_id), params.refresh, || async {
                let described = self.describe_login(provider, account.as_ref()).await;
                let mut windows = described.windows;
                for window in &mut windows {
                    window.account_id = params.account_id;
                }
                ProviderDescription {
                    version: PROVIDER_DESCRIPTION_V1,
                    provider: provider.to_string(),
                    account_id: params.account_id,
                    observed_at: Utc::now().to_rfc3339_opts(SecondsFormat::Millis, true),
                    identity: described.identity,
                    models: described.models,
                    models_detail: described.models_detail,
                    windows,
                }
            })
            .await;
        Ok(to_value(description))
    }

    async fn describe_login(
        &self,
        provider: ProviderKind,
        account: Option<&ProviderAccountRecord>,
    ) -> Described {
        let result = match account {
            Some(account) if account.spec.credential_kind == AccountCredentialKind::ApiKey => {
                self.describe_key(account).await
            }
            _ => timeout(DEADLINE, self.describe_harness(provider, account))
                .await
                .unwrap_or(Err(Failure::TimedOut)),
        };
        result.unwrap_or_else(|failure| Described::unknown(failure.text()))
    }

    async fn describe_key(&self, account: &ProviderAccountRecord) -> Result<Described, Failure> {
        let Some(protocol) = key_protocol(&account.spec) else {
            return Ok(Described::key_unchecked());
        };
        let name = account
            .spec
            .credential_environment
            .as_deref()
            .ok_or(Failure::Failed)?;
        let environment = self
            .account_environment(account)
            .map_err(|_| Failure::Failed)?;
        let key = environment
            .values()
            .get(OsStr::new(name))
            .and_then(|value| value.to_str())
            .ok_or(Failure::Failed)?;
        check_key(account.spec.base_url.as_deref(), protocol, key).await
    }

    async fn describe_harness(
        &self,
        provider: ProviderKind,
        account: Option<&ProviderAccountRecord>,
    ) -> Result<Described, Failure> {
        let executable = self
            .providers
            .discover(&self.provider_environment)
            .into_iter()
            .find(|entry| entry.provider == provider)
            .and_then(|entry| entry.candidate)
            .ok_or(Failure::NotInstalled)?
            .path;
        let mut environment = match account {
            Some(account) => self
                .account_environment(account)
                .map_err(|_| Failure::Failed)?,
            None => LaunchEnvironment::default(),
        };
        // An empty directory of Lazoo's own, so no project configuration or trust prompt applies.
        let cwd = self.root.root().join("describe");
        std::fs::create_dir_all(&cwd).map_err(|_| Failure::Failed)?;
        match provider {
            ProviderKind::ClaudeCode => {
                // The daemon may have been started from inside a Claude Code session.
                for name in CLAUDE_PARENT_SESSION_ENVIRONMENT {
                    environment.remove(*name);
                }
                describe_claude(&executable, &cwd, &environment).await
            }
            ProviderKind::Codex => describe_codex(&executable, &cwd, &environment).await,
            ProviderKind::OpenCode => describe_opencode(&executable, &cwd, &environment).await,
            ProviderKind::Antigravity => {
                describe_antigravity(&executable, &cwd, &environment).await
            }
            ProviderKind::GitHubCopilot => describe_copilot(&executable, &cwd, &environment).await,
            ProviderKind::GrokBuild => Ok(Described::unsupported()),
        }
    }
}

fn key_protocol(spec: &ProviderAccountSpec) -> Option<AccountApiProtocol> {
    spec.api_protocol
        .or(match spec.credential_environment.as_deref() {
            Some("OPENAI_API_KEY") => Some(AccountApiProtocol::Responses),
            Some("ANTHROPIC_API_KEY") => Some(AccountApiProtocol::Anthropic),
            _ => None,
        })
}

/// `GET /models` with the key: the status says whether the key works, the body lists models.
async fn check_key(
    base_url: Option<&str>,
    protocol: AccountApiProtocol,
    key: &str,
) -> Result<Described, Failure> {
    let default = match protocol {
        AccountApiProtocol::Responses => "https://api.openai.com/v1",
        AccountApiProtocol::Anthropic => "https://api.anthropic.com",
    };
    let base = base_url.unwrap_or(default).trim_end_matches('/');
    validate_endpoint(base).map_err(|_| Failure::Failed)?;
    let url = match protocol {
        AccountApiProtocol::Responses => format!("{base}/models"),
        AccountApiProtocol::Anthropic => {
            format!("{}/v1/models", base.trim_end_matches("/v1"))
        }
    };
    let (name, value) = match protocol {
        AccountApiProtocol::Responses => (AUTHORIZATION, format!("Bearer {key}")),
        AccountApiProtocol::Anthropic => (HeaderName::from_static("x-api-key"), key.to_owned()),
    };
    let mut secret = HeaderValue::from_str(&value).map_err(|_| Failure::Failed)?;
    secret.set_sensitive(true);
    let mut headers = HeaderMap::new();
    headers.insert(name, secret);
    if protocol == AccountApiProtocol::Anthropic {
        headers.insert("anthropic-version", HeaderValue::from_static("2023-06-01"));
    }
    let client = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(KEY_CHECK_DEADLINE)
        .retry(reqwest::retry::never())
        .build()
        .map_err(|_| Failure::Failed)?;
    let mut response = client
        .get(url)
        .headers(headers)
        .send()
        .await
        .map_err(|_| Failure::Unreachable)?;
    let status = response.status().as_u16();
    let mut body = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| Failure::Unreachable)? {
        if body.len() + chunk.len() > MAX_KEY_RESPONSE {
            return Ok(describe::api_key(status, &[], protocol));
        }
        body.extend_from_slice(&chunk);
    }
    Ok(describe::api_key(status, &body, protocol))
}

async fn describe_claude(
    executable: &Path,
    cwd: &Path,
    environment: &LaunchEnvironment,
) -> Result<Described, Failure> {
    let command = environment.apply_to_job(
        JobCommand::new(executable, cwd)
            .args([
                "-p",
                "--input-format",
                "stream-json",
                "--output-format",
                "stream-json",
                "--verbose",
                "--no-session-persistence",
            ])
            .env("DISABLE_AUTOUPDATER", "1"),
    );
    let mut talk = Conversation::start(&command, false)?;
    talk.send(
        &json!({"type":"control_request","request_id":"lazoo-describe",
        "request":{"subtype":"initialize"}}),
    )
    .await?;
    let reply = talk
        .until(|message| {
            message["type"] == "control_response"
                && message.pointer("/response/request_id") == Some(&json!("lazoo-describe"))
        })
        .await?;
    Ok(describe::claude(&reply))
}

async fn describe_codex(
    executable: &Path,
    cwd: &Path,
    environment: &LaunchEnvironment,
) -> Result<Described, Failure> {
    let started = Instant::now();
    let command = environment.apply_to_job(JobCommand::new(executable, cwd).args([
        "app-server",
        "--listen",
        "stdio://",
    ]));
    let mut talk = Conversation::start(&command, false)?;
    talk.call(
        "initialize",
        Some(json!({"clientInfo":{"name":"lazoo","title":"Lazoo","version":env!("CARGO_PKG_VERSION")},
            "capabilities":{"experimentalApi":false}})),
    )
    .await?
    .ok_or(Failure::Failed)?;
    talk.send(&json!({"method":"initialized"})).await?;
    let account = talk
        .call("account/read", Some(json!({"refreshToken":false})))
        .await?;
    let models = talk.call("model/list", Some(json!({}))).await?;
    // Rate limits are a network call and optional: a slow one gets only what the overall
    // deadline has left, less a second to hand back what is already known.
    let left = DEADLINE.saturating_sub(started.elapsed() + Duration::from_secs(1));
    let limits = timeout(
        OPTIONAL_DEADLINE.min(left),
        talk.call("account/rateLimits/read", None),
    )
    .await
    .ok()
    .and_then(Result::ok)
    .flatten();
    Ok(describe::codex(
        account.as_ref(),
        limits.as_ref(),
        models.as_ref(),
    ))
}

async fn describe_copilot(
    executable: &Path,
    cwd: &Path,
    environment: &LaunchEnvironment,
) -> Result<Described, Failure> {
    let help = environment.apply_to_job(JobCommand::new(executable, cwd).args(["help", "config"]));
    let spec = CopilotAdapter::command(executable, &SessionRequest::new(cwd));
    let mut talk = Conversation::start(&job_command(&spec, environment), true)?;
    talk.call(
        "initialize",
        Some(json!({"protocolVersion":1,"clientCapabilities":{},
            "clientInfo":{"name":"lazoo","title":"Lazoo","version":env!("CARGO_PKG_VERSION")}})),
    )
    .await?
    .ok_or(Failure::Failed)?;
    let session = talk
        .call(
            "session/new",
            Some(json!({"cwd":cwd.to_string_lossy(),"mcpServers":[]})),
        )
        .await?
        .ok_or(Failure::Failed)?;
    let mut described = describe::acp(&session);
    if described.models.is_empty()
        && let Ok(output) = capture(&help).await
    {
        let models = describe::copilot_help(&String::from_utf8_lossy(&output.stdout));
        if !models.is_empty() {
            described.models = models;
            described.models_detail = None;
        }
    }
    Ok(described)
}

async fn describe_opencode(
    executable: &Path,
    cwd: &Path,
    environment: &LaunchEnvironment,
) -> Result<Described, Failure> {
    let output =
        capture(&environment.apply_to_job(JobCommand::new(executable, cwd).arg("models"))).await?;
    if !output.success {
        return Err(Failure::Failed);
    }
    Ok(describe::opencode(&String::from_utf8_lossy(&output.stdout)))
}

async fn describe_antigravity(
    executable: &Path,
    cwd: &Path,
    environment: &LaunchEnvironment,
) -> Result<Described, Failure> {
    let usage = job_command(
        &AntigravityAdapter::usage_command(executable, cwd),
        environment,
    );
    let models = environment.apply_to_job(
        JobCommand::new(executable, cwd)
            .arg("models")
            .env("AGY_CLI_DISABLE_AUTO_UPDATE", "true"),
    );
    // The model list is optional: a stalled `agy models` must not cost the usage answer, which
    // can be the instruction to verify the account.
    let (usage, models) = tokio::join!(
        capture(&usage),
        timeout(OPTIONAL_DEADLINE, capture(&models))
    );
    // An ERROR status comes with a failing exit and is an answer, not a failed command.
    let usage: Value = serde_json::from_slice(&usage?.stdout).map_err(|_| Failure::Failed)?;
    let models = models
        .ok()
        .and_then(Result::ok)
        .filter(|output| output.success)
        .map(|output| String::from_utf8_lossy(&output.stdout).into_owned());
    Ok(describe::antigravity(&usage, models.as_deref()))
}

fn job_command(spec: &CommandSpec, environment: &LaunchEnvironment) -> JobCommand {
    let mut command = JobCommand::new(&spec.executable, &spec.cwd)
        .args(spec.args.clone())
        .envs(spec.env.clone());
    for name in &spec.env_remove {
        command = command.env_remove(name);
    }
    environment.apply_to_job(command)
}

struct Captured {
    stdout: Vec<u8>,
    success: bool,
}

/// Runs a command to its end and returns its stdout. Output past 4 MiB is a failure and the
/// child is killed; dropping this future kills it too.
async fn capture(command: &JobCommand) -> Result<Captured, Failure> {
    let mut child = JobChild::spawn(command).map_err(|_| Failure::Failed)?;
    drop(child.take_stdin());
    drain(&mut child);
    let stdout = child.take_stdout().ok_or(Failure::Failed)?;
    let mut bytes = Vec::new();
    stdout
        .take(MAX_OUTPUT as u64 + 1)
        .read_to_end(&mut bytes)
        .await
        .map_err(|_| Failure::Failed)?;
    if bytes.len() > MAX_OUTPUT {
        return Err(Failure::Failed);
    }
    let status = child.wait().await.map_err(|_| Failure::Failed)?;
    Ok(Captured {
        stdout: bytes,
        success: status.success(),
    })
}

/// A full stderr pipe would stall the child; nothing it writes there is kept.
fn drain(child: &mut JobChild) {
    if let Some(mut stderr) = child.take_stderr() {
        tokio::spawn(async move {
            let _ = tokio::io::copy(&mut stderr, &mut tokio::io::sink()).await;
        });
    }
}

/// A line-delimited JSON exchange with one child. Dropping it kills the child's job.
struct Conversation {
    _child: JobChild,
    stdin: ChildStdin,
    lines: BufReader<Take<ChildStdout>>,
    next_id: u64,
    jsonrpc: bool,
}

impl Conversation {
    fn start(command: &JobCommand, jsonrpc: bool) -> Result<Self, Failure> {
        let mut child = JobChild::spawn(command).map_err(|_| Failure::Failed)?;
        let stdin = child.take_stdin().ok_or(Failure::Failed)?;
        let stdout = child.take_stdout().ok_or(Failure::Failed)?;
        drain(&mut child);
        Ok(Self {
            _child: child,
            stdin,
            lines: BufReader::new(stdout.take(MAX_OUTPUT as u64)),
            next_id: 1,
            jsonrpc,
        })
    }

    async fn send(&mut self, message: &Value) -> Result<(), Failure> {
        let mut bytes = serde_json::to_vec(message).map_err(|_| Failure::Failed)?;
        bytes.push(b'\n');
        self.stdin
            .write_all(&bytes)
            .await
            .map_err(|_| Failure::Failed)?;
        self.stdin.flush().await.map_err(|_| Failure::Failed)
    }

    /// The next JSON line. The 4 MiB cap ends the stream, which reads as a failure.
    async fn next(&mut self) -> Result<Value, Failure> {
        loop {
            let mut line = Vec::new();
            let read = self
                .lines
                .read_until(b'\n', &mut line)
                .await
                .map_err(|_| Failure::Failed)?;
            if read == 0 || !line.ends_with(b"\n") {
                return Err(Failure::Failed);
            }
            if let Ok(message) = serde_json::from_slice(&line) {
                return Ok(message);
            }
        }
    }

    async fn until(&mut self, matches: impl Fn(&Value) -> bool) -> Result<Value, Failure> {
        loop {
            let message = self.next().await?;
            if matches(&message) {
                return Ok(message);
            }
        }
    }

    /// One request and its `result`; `None` when the harness answers with an error.
    async fn call(
        &mut self,
        method: &str,
        params: Option<Value>,
    ) -> Result<Option<Value>, Failure> {
        let id = self.next_id;
        self.next_id += 1;
        let mut request = json!({"id": id, "method": method});
        if let Some(params) = params {
            request["params"] = params;
        }
        if self.jsonrpc {
            request["jsonrpc"] = json!("2.0");
        }
        self.send(&request).await?;
        let reply = self.until(|message| message["id"] == id).await?;
        Ok(reply.get("result").cloned())
    }
}

#[cfg(test)]
mod tests {
    use std::sync::atomic::{AtomicUsize, Ordering};

    use super::*;

    fn description(state: IdentityState, models: usize) -> ProviderDescription {
        let mut identity = describe::Described::unknown("x").identity;
        identity.state = state;
        ProviderDescription {
            version: PROVIDER_DESCRIPTION_V1,
            provider: "codex".into(),
            account_id: None,
            observed_at: String::new(),
            identity,
            models: (0..models)
                .map(|index| lazoo_protocol::ProviderModel {
                    id: index.to_string(),
                    name: index.to_string(),
                    description: None,
                    group: None,
                    efforts: Vec::new(),
                    default_effort: None,
                    is_default: false,
                    older: false,
                })
                .collect(),
            models_detail: None,
            windows: Vec::new(),
        }
    }

    async fn counted(cache: &DescribeCache, key: Key, refresh: bool, runs: &AtomicUsize) {
        cache
            .get(key, refresh, || async {
                runs.fetch_add(1, Ordering::SeqCst);
                tokio::time::sleep(Duration::from_millis(50)).await;
                description(IdentityState::SignedIn, 1)
            })
            .await;
    }

    #[tokio::test(start_paused = true)]
    async fn a_fresh_answer_is_reused_until_refresh_or_expiry() {
        let cache = DescribeCache::default();
        let key = (ProviderKind::Codex, None);
        let runs = AtomicUsize::new(0);
        counted(&cache, key, false, &runs).await;
        counted(&cache, key, false, &runs).await;
        assert_eq!(runs.load(Ordering::SeqCst), 1);
        counted(&cache, key, true, &runs).await;
        assert_eq!(runs.load(Ordering::SeqCst), 2);
        tokio::time::advance(SUCCESS_TTL.saturating_sub(Duration::from_secs(1))).await;
        counted(&cache, key, false, &runs).await;
        assert_eq!(runs.load(Ordering::SeqCst), 2);
        tokio::time::advance(Duration::from_secs(2)).await;
        counted(&cache, key, false, &runs).await;
        assert_eq!(runs.load(Ordering::SeqCst), 3);
        counted(
            &cache,
            (ProviderKind::Codex, Some(Uuid::from_u128(1))),
            false,
            &runs,
        )
        .await;
        assert_eq!(runs.load(Ordering::SeqCst), 4);
    }

    #[tokio::test(start_paused = true)]
    async fn concurrent_calls_for_one_key_share_one_query() {
        let cache = DescribeCache::default();
        let key = (ProviderKind::ClaudeCode, None);
        let runs = AtomicUsize::new(0);
        tokio::join!(
            counted(&cache, key, false, &runs),
            counted(&cache, key, true, &runs),
            counted(&cache, key, false, &runs),
        );
        assert_eq!(runs.load(Ordering::SeqCst), 1);
    }

    #[tokio::test(start_paused = true)]
    async fn failures_and_signed_out_answers_are_asked_again_soon() {
        let cache = DescribeCache::default();
        let key = (ProviderKind::OpenCode, None);
        let runs = AtomicUsize::new(0);
        for state in [IdentityState::Unknown, IdentityState::SignedOut] {
            let before = runs.load(Ordering::SeqCst);
            for _ in 0..2 {
                cache
                    .get(key, false, || async {
                        runs.fetch_add(1, Ordering::SeqCst);
                        description(state, 0)
                    })
                    .await;
            }
            assert_eq!(runs.load(Ordering::SeqCst), before + 1);
            tokio::time::advance(FAILURE_TTL + Duration::from_secs(1)).await;
        }
        assert_eq!(runs.load(Ordering::SeqCst), 2);
        // Models alone are an answer even when the harness will not say who is signed in.
        cache
            .get(key, false, || async {
                description(IdentityState::Unknown, 3)
            })
            .await;
        tokio::time::advance(FAILURE_TTL + Duration::from_secs(1)).await;
        cache
            .get(key, false, || async {
                panic!("expected the cached answer")
            })
            .await;
    }

    #[tokio::test(start_paused = true)]
    async fn changing_an_account_drops_only_its_entries() {
        let cache = DescribeCache::default();
        let account = Uuid::from_u128(7);
        let runs = AtomicUsize::new(0);
        for key in [
            (ProviderKind::Codex, Some(account)),
            (ProviderKind::Codex, None),
        ] {
            counted(&cache, key, false, &runs).await;
        }
        cache.invalidate(account);
        for key in [
            (ProviderKind::Codex, Some(account)),
            (ProviderKind::Codex, None),
        ] {
            counted(&cache, key, false, &runs).await;
        }
        assert_eq!(runs.load(Ordering::SeqCst), 3);
    }

    #[tokio::test]
    async fn a_cancelled_query_releases_the_key() {
        let cache = Arc::new(DescribeCache::default());
        let key = (ProviderKind::Codex, None);
        let stuck = {
            let cache = Arc::clone(&cache);
            tokio::spawn(async move {
                cache
                    .get(key, false, std::future::pending::<ProviderDescription>)
                    .await
            })
        };
        tokio::time::sleep(Duration::from_millis(20)).await;
        stuck.abort();
        let _ = stuck.await;
        let runs = AtomicUsize::new(0);
        counted(&cache, key, false, &runs).await;
        assert_eq!(runs.load(Ordering::SeqCst), 1);
    }

    mod key_check {
        use std::{convert::Infallible, sync::Arc};

        use bytes::Bytes;
        use http_body_util::Full;
        use hyper::{Request, Response, StatusCode, body::Incoming, service::service_fn};
        use hyper_util::rt::TokioIo;
        use tokio::{net::TcpListener, task::JoinHandle};

        use super::*;

        struct Upstream {
            url: String,
            requests: Arc<StdMutex<Vec<(String, HeaderMap)>>>,
            worker: JoinHandle<()>,
        }
        impl Drop for Upstream {
            fn drop(&mut self) {
                self.worker.abort();
            }
        }

        async fn upstream(status: StatusCode, body: &'static str) -> Upstream {
            let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
            let url = format!("http://{}", listener.local_addr().unwrap());
            let requests = Arc::new(StdMutex::new(Vec::new()));
            let captured = Arc::clone(&requests);
            let worker = tokio::spawn(async move {
                loop {
                    let Ok((socket, _)) = listener.accept().await else {
                        break;
                    };
                    let captured = Arc::clone(&captured);
                    tokio::spawn(async move {
                        let service = service_fn(move |request: Request<Incoming>| {
                            let captured = Arc::clone(&captured);
                            async move {
                                captured.lock().unwrap().push((
                                    request.uri().path().to_owned(),
                                    request.headers().clone(),
                                ));
                                Ok::<_, Infallible>(
                                    Response::builder()
                                        .status(status)
                                        .body(Full::new(Bytes::from_static(body.as_bytes())))
                                        .unwrap(),
                                )
                            }
                        });
                        let _ = hyper::server::conn::http1::Builder::new()
                            .serve_connection(TokioIo::new(socket), service)
                            .await;
                    });
                }
            });
            Upstream {
                url,
                requests,
                worker,
            }
        }

        #[tokio::test]
        async fn a_working_openai_key_is_signed_in_and_lists_models_with_header_auth() {
            let fixture = upstream(StatusCode::OK, r#"{"data":[{"id":"gpt-5"}]}"#).await;
            let described = check_key(
                Some(&format!("{}/v1", fixture.url)),
                AccountApiProtocol::Responses,
                "sk-test",
            )
            .await
            .unwrap();
            assert_eq!(described.identity.state, IdentityState::SignedIn);
            assert_eq!(described.models.len(), 1);
            let requests = fixture.requests.lock().unwrap();
            assert_eq!(requests[0].0, "/v1/models");
            assert_eq!(requests[0].1["authorization"], "Bearer sk-test");
        }

        #[tokio::test]
        async fn anthropic_keys_use_the_v1_models_path_and_the_key_header() {
            let fixture = upstream(
                StatusCode::OK,
                r#"{"data":[{"id":"claude-sonnet-5","display_name":"Claude Sonnet 5"}]}"#,
            )
            .await;
            // A base that already ends in /v1 must not become /v1/v1.
            for base in [fixture.url.clone(), format!("{}/v1", fixture.url)] {
                let described =
                    check_key(Some(&base), AccountApiProtocol::Anthropic, "sk-ant-test")
                        .await
                        .unwrap();
                assert_eq!(described.models[0].name, "Claude Sonnet 5");
            }
            let requests = fixture.requests.lock().unwrap();
            assert!(requests.iter().all(|(path, _)| path == "/v1/models"));
            assert_eq!(requests[0].1["x-api-key"], "sk-ant-test");
            assert_eq!(requests[0].1["anthropic-version"], "2023-06-01");
            assert!(requests[0].1.get("authorization").is_none());
        }

        #[tokio::test]
        async fn rejected_and_failing_keys_get_fixed_sentences() {
            for (status, state) in [
                (StatusCode::UNAUTHORIZED, IdentityState::ActionNeeded),
                (StatusCode::FORBIDDEN, IdentityState::ActionNeeded),
                (StatusCode::INTERNAL_SERVER_ERROR, IdentityState::Unknown),
            ] {
                let fixture = upstream(status, r#"{"error":"sk-test is invalid"}"#).await;
                let described =
                    check_key(Some(&fixture.url), AccountApiProtocol::Responses, "sk-test")
                        .await
                        .unwrap();
                assert_eq!(described.identity.state, state, "{status}");
                assert!(!format!("{described:?}").contains("invalid"));
            }
        }

        #[tokio::test]
        async fn an_unreachable_or_unsafe_endpoint_is_reported_not_followed() {
            let fixture = upstream(StatusCode::OK, "{}").await;
            let dead = fixture.url.clone();
            drop(fixture);
            tokio::time::sleep(Duration::from_millis(50)).await;
            let result = check_key(Some(&dead), AccountApiProtocol::Responses, "k").await;
            assert_eq!(result.unwrap_err(), Failure::Unreachable);
            let result = check_key(
                Some("http://example.com/v1"),
                AccountApiProtocol::Responses,
                "k",
            )
            .await;
            assert_eq!(result.unwrap_err(), Failure::Failed);
            let redirect = upstream(StatusCode::FOUND, "").await;
            let described = check_key(Some(&redirect.url), AccountApiProtocol::Responses, "k")
                .await
                .unwrap();
            assert_eq!(described.identity.state, IdentityState::Unknown);
        }
    }

    #[test]
    fn other_key_types_are_not_checked_until_used() {
        let mut spec = lazoo_protocol::ProviderAccountSpec {
            id: Uuid::nil(),
            provider: "github-copilot".into(),
            label: String::new(),
            credential_kind: AccountCredentialKind::ApiKey,
            profile_directory: String::new(),
            credential_environment: Some("COPILOT_GITHUB_TOKEN".into()),
            base_url: None,
            api_protocol: None,
            backend_provider: None,
            models: vec![],
            enabled: true,
        };
        assert_eq!(key_protocol(&spec), None);
        spec.credential_environment = Some("ANTHROPIC_API_KEY".into());
        assert_eq!(key_protocol(&spec), Some(AccountApiProtocol::Anthropic));
        spec.api_protocol = Some(AccountApiProtocol::Responses);
        assert_eq!(key_protocol(&spec), Some(AccountApiProtocol::Responses));
        let described = Described::key_unchecked();
        assert_eq!(described.identity.state, IdentityState::Unknown);
        assert_eq!(
            described.identity.detail.as_deref(),
            Some("Lazoo checks this key the first time it is used.")
        );
    }

    fn powershell(script: &str) -> JobCommand {
        JobCommand::new("powershell.exe", ".").args(["-NoProfile", "-Command", script])
    }

    #[tokio::test]
    async fn capture_returns_output_and_rejects_more_than_four_mebibytes() {
        let output = capture(&powershell("Write-Output ready")).await.unwrap();
        assert!(output.success);
        assert!(String::from_utf8_lossy(&output.stdout).contains("ready"));
        let result = capture(&powershell("[Console]::Out.Write('x' * 5000000)")).await;
        assert_eq!(result.err(), Some(Failure::Failed));
    }
}
