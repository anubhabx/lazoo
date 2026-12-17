//! What each harness says about one login: who it is and which models it offers.
//!
//! Pure parsing, so every harness's output can be tested without a process. Harness text never
//! reaches `detail`: those are fixed sentences that tell the owner what to do. Only model ids,
//! names and descriptions, and the identity fields themselves, are copied from the harness.
use lazoo_protocol::{
    AccountApiProtocol, IdentityMethod, IdentityState, ProviderIdentity, ProviderModel, UsageWindow,
};
use serde_json::Value;

use crate::ProviderEvent;

const MAX_MODELS: usize = 1000;
const MAX_ID_CHARS: usize = 200;
const MAX_DESCRIPTION_CHARS: usize = 400;

pub const NOT_INSTALLED: &str =
    "Lazoo could not find this harness on this computer. Install it, then refresh.";
pub const TIMED_OUT: &str = "The harness did not answer within 20 seconds. Try again, and if it keeps happening, start it once in a terminal.";
pub const QUERY_FAILED: &str = "Lazoo could not ask the harness. Start it once in a terminal to see what it needs, then refresh.";
pub const UNREACHABLE: &str =
    "Lazoo could not reach the provider. Check the connection and the account's address.";
pub const KEY_UNCHECKED: &str = "Lazoo checks this key the first time it is used.";
pub const MODELS_UNAVAILABLE: &str =
    "This harness did not list its models. Type a model ID instead.";
const KEY_REJECTED: &str = "The provider rejected this key. Replace it in Accounts.";
const PROVIDER_FAILED: &str = "The provider's service did not answer properly. Try again later.";
const CLAUDE_SIGNED_OUT: &str =
    "Claude Code is not signed in. Run claude in a terminal and sign in.";
const CLAUDE_API_KEY: &str =
    "Claude Code uses an API key here. Lazoo checks it the first time it is used.";
const CLAUDE_CLOUD: &str =
    "Claude Code is set up for a cloud provider, which does not say who is signed in.";
const CODEX_SIGNED_OUT: &str = "Codex is not signed in. Run codex login in a terminal.";
const AGY_VERIFY: &str =
    "Google needs you to verify this account. Run agy in a terminal and follow its link.";
const AGY_SIGN_IN: &str =
    "Antigravity could not use this account. Run agy in a terminal to see what it needs.";
const AGY_WAITING: &str = "Models are listed once this account works in Antigravity.";
const OPENCODE_UNKNOWN: &str = "OpenCode does not say who is signed in.";
const COPILOT_UNKNOWN: &str = "GitHub Copilot does not say who is signed in.";
const UNSUPPORTED: &str = "Lazoo does not list this harness's models yet.";

/// One parsed answer, before Lazoo adds the provider, account and time.
#[derive(Debug)]
pub struct Described {
    pub identity: ProviderIdentity,
    pub models: Vec<ProviderModel>,
    /// Why `models` is empty.
    pub models_detail: Option<String>,
    pub windows: Vec<UsageWindow>,
}

impl Described {
    /// A query that did not produce an answer: unknown, with the fixed sentence for the owner.
    #[must_use]
    pub fn unknown(detail: &str) -> Self {
        Self {
            identity: identity(IdentityState::Unknown, None, detail),
            models: Vec::new(),
            models_detail: Some(detail.to_owned()),
            windows: Vec::new(),
        }
    }

    #[must_use]
    pub fn unsupported() -> Self {
        Self::unknown(UNSUPPORTED)
    }

    /// An API key of a kind Lazoo has no cheap check for.
    #[must_use]
    pub fn key_unchecked() -> Self {
        Self::unknown(KEY_UNCHECKED)
    }

    fn new(identity: ProviderIdentity) -> Self {
        Self {
            identity,
            models: Vec::new(),
            models_detail: None,
            windows: Vec::new(),
        }
    }

    /// An empty list keeps the reason already given, or gets the generic one.
    fn with_models(mut self, models: Vec<ProviderModel>) -> Self {
        if models.is_empty() {
            self.models_detail
                .get_or_insert_with(|| MODELS_UNAVAILABLE.to_owned());
        } else {
            self.models_detail = None;
        }
        self.models = models;
        self
    }
}

fn identity(
    state: IdentityState,
    method: Option<IdentityMethod>,
    detail: &str,
) -> ProviderIdentity {
    ProviderIdentity {
        state,
        method,
        email: None,
        organization: None,
        plan: None,
        detail: (!detail.is_empty()).then(|| detail.to_owned()),
    }
}

fn text(value: &Value, key: &str, maximum: usize) -> Option<String> {
    let value = value.get(key)?.as_str()?.trim();
    (!value.is_empty()).then(|| value.chars().take(maximum).collect())
}

fn model(id: &str, name: Option<String>) -> ProviderModel {
    ProviderModel {
        id: id.chars().take(MAX_ID_CHARS).collect(),
        name: name.unwrap_or_else(|| id.chars().take(MAX_ID_CHARS).collect()),
        description: None,
        group: None,
        efforts: Vec::new(),
        default_effort: None,
        is_default: false,
        older: false,
    }
}

/// `message` is the `control_response` to Claude Code's `initialize` control request.
#[must_use]
pub fn claude(message: &Value) -> Described {
    let Some(body) = message
        .pointer("/response/response")
        .filter(|body| body.is_object())
    else {
        return Described::unknown(QUERY_FAILED);
    };
    let email = body
        .get("account")
        .and_then(|account| text(account, "email", MAX_ID_CHARS));
    let described = if let Some(email) = email {
        let account = &body["account"];
        let mut who = identity(
            IdentityState::SignedIn,
            Some(IdentityMethod::Subscription),
            "",
        );
        who.email = Some(email);
        who.organization = text(account, "organization", MAX_ID_CHARS);
        who.plan = text(account, "subscriptionType", MAX_ID_CHARS);
        Described::new(who)
    } else if body
        .pointer("/account/apiKeySource")
        .and_then(Value::as_str)
        .is_some_and(|source| source != "none")
    {
        Described::new(identity(
            IdentityState::Unknown,
            Some(IdentityMethod::ApiKey),
            CLAUDE_API_KEY,
        ))
    } else if body
        .pointer("/account/apiProvider")
        .and_then(Value::as_str)
        .is_some_and(|provider| provider != "firstParty")
    {
        Described::new(identity(IdentityState::Unknown, None, CLAUDE_CLOUD))
    } else {
        let mut signed_out =
            Described::new(identity(IdentityState::SignedOut, None, CLAUDE_SIGNED_OUT));
        signed_out.models_detail = Some(CLAUDE_SIGNED_OUT.to_owned());
        signed_out
    };
    let entries = body
        .get("models")
        .and_then(Value::as_array)
        .map_or(&[][..], Vec::as_slice);
    // "default" is an alias; its resolved model is the entry to mark as the default.
    let default = entries
        .iter()
        .find(|entry| entry["value"] == "default")
        .and_then(|entry| text(entry, "resolvedModel", MAX_ID_CHARS));
    let mut marked = false;
    let models = entries
        .iter()
        .filter_map(|entry| {
            let id = text(entry, "value", MAX_ID_CHARS).filter(|id| id != "default")?;
            let mut item = model(&id, text(entry, "displayName", MAX_ID_CHARS));
            item.description = text(entry, "description", MAX_DESCRIPTION_CHARS);
            item.efforts = entry
                .get("supportedEffortLevels")
                .and_then(Value::as_array)
                .into_iter()
                .flatten()
                .filter_map(|level| level.as_str().map(str::to_owned))
                .collect();
            item.older = entry["overflow"] == true;
            if !marked && default.is_some() && text(entry, "resolvedModel", MAX_ID_CHARS) == default
            {
                item.is_default = true;
                marked = true;
            }
            Some(item)
        })
        .take(MAX_MODELS)
        .collect();
    described.with_models(models)
}

/// Each argument is the `result` of one app-server request, or `None` when it failed.
#[must_use]
pub fn codex(account: Option<&Value>, limits: Option<&Value>, models: Option<&Value>) -> Described {
    let mut described = match account.map(|result| &result["account"]) {
        None => Described::unknown(QUERY_FAILED),
        Some(Value::Object(account)) => {
            let account = Value::Object(account.clone());
            let api_key = account["type"] == "apiKey";
            let method = if api_key {
                IdentityMethod::ApiKey
            } else {
                IdentityMethod::Subscription
            };
            let mut who = identity(IdentityState::SignedIn, Some(method), "");
            who.email = text(&account, "email", MAX_ID_CHARS);
            who.plan = text(&account, "planType", MAX_ID_CHARS);
            Described::new(who)
        }
        Some(_) => {
            let mut signed_out =
                Described::new(identity(IdentityState::SignedOut, None, CODEX_SIGNED_OUT));
            signed_out.models_detail = Some(CODEX_SIGNED_OUT.to_owned());
            signed_out
        }
    };
    if let Some(limits) = limits
        && let ProviderEvent::Quota { windows, .. } = crate::quota::codex(limits, String::new())
    {
        described.windows = windows;
    }
    let models = models
        .and_then(|result| result.get("data"))
        .and_then(Value::as_array)
        .map(|entries| {
            entries
                .iter()
                .filter(|entry| entry["hidden"] != true)
                .filter_map(|entry| {
                    let id = text(entry, "id", MAX_ID_CHARS)?;
                    let mut item = model(&id, text(entry, "displayName", MAX_ID_CHARS));
                    item.description = text(entry, "description", MAX_DESCRIPTION_CHARS);
                    item.efforts = entry
                        .get("supportedReasoningEfforts")
                        .and_then(Value::as_array)
                        .into_iter()
                        .flatten()
                        .filter_map(|effort| text(effort, "reasoningEffort", MAX_ID_CHARS))
                        .collect();
                    item.default_effort = text(entry, "defaultReasoningEffort", MAX_ID_CHARS);
                    item.is_default = entry["isDefault"] == true;
                    Some(item)
                })
                .take(MAX_MODELS)
                .collect()
        })
        .unwrap_or_default();
    described.with_models(models)
}

/// `opencode models` prints one `backend/model` per line; the backend is the group.
#[must_use]
pub fn opencode(output: &str) -> Described {
    let models = output
        .lines()
        .map(str::trim)
        .filter(|line| !line.contains(char::is_whitespace))
        .filter_map(|line| {
            let (backend, name) = line.split_once('/')?;
            if backend.is_empty() || name.is_empty() {
                return None;
            }
            let mut item = model(line, Some(name.chars().take(MAX_ID_CHARS).collect()));
            item.group = Some(backend.chars().take(MAX_ID_CHARS).collect());
            Some(item)
        })
        .take(MAX_MODELS)
        .collect();
    Described::new(identity(IdentityState::Unknown, None, OPENCODE_UNKNOWN)).with_models(models)
}

/// The existing `agy --print /usage --output-format json` answer. `ERROR` means the account cannot
/// be used until the owner acts; its text only chooses which fixed sentence says so.
#[must_use]
pub fn antigravity_usage(usage: &Value) -> ProviderIdentity {
    match usage["status"]
        .as_str()
        .map(str::to_ascii_lowercase)
        .as_deref()
    {
        Some("error") => {
            let verify = usage["error"].as_str().is_some_and(|error| {
                let error = error.to_ascii_lowercase();
                error.contains("verify your account") || error.contains("eligib")
            });
            let detail = if verify { AGY_VERIFY } else { AGY_SIGN_IN };
            identity(IdentityState::ActionNeeded, None, detail)
        }
        Some("success") => identity(
            IdentityState::SignedIn,
            Some(IdentityMethod::Subscription),
            "",
        ),
        _ => identity(IdentityState::Unknown, None, QUERY_FAILED),
    }
}

/// `agy models` prints `id<TAB>name`; lines without a tab are progress text and are ignored.
#[must_use]
pub fn antigravity_models(output: &str) -> Vec<ProviderModel> {
    output
        .lines()
        .filter_map(|line| {
            let (id, name) = line.split_once('\t')?;
            let (id, name) = (id.trim(), name.trim());
            (!id.is_empty()).then(|| {
                model(
                    id,
                    (!name.is_empty()).then(|| name.chars().take(MAX_ID_CHARS).collect()),
                )
            })
        })
        .take(MAX_MODELS)
        .collect()
}

#[must_use]
pub fn antigravity(usage: &Value, models_output: Option<&str>) -> Described {
    let who = antigravity_usage(usage);
    let waiting = who.state == IdentityState::ActionNeeded;
    let models = models_output.map(antigravity_models).unwrap_or_default();
    let mut described = Described::new(who);
    if waiting {
        described.models_detail = Some(AGY_WAITING.to_owned());
        return described;
    }
    described.with_models(models)
}

/// `session/new` from an ACP agent that advertises `models` (GitHub Copilot).
#[must_use]
pub fn acp(new_session: &Value) -> Described {
    let available = new_session
        .pointer("/models/availableModels")
        .and_then(Value::as_array);
    let current = new_session
        .pointer("/models/currentModelId")
        .and_then(Value::as_str);
    let models = available
        .into_iter()
        .flatten()
        .filter_map(|entry| {
            let id = text(entry, "modelId", MAX_ID_CHARS)?;
            let mut item = model(&id, text(entry, "name", MAX_ID_CHARS));
            item.description = text(entry, "description", MAX_DESCRIPTION_CHARS);
            item.is_default = current == Some(id.as_str());
            Some(item)
        })
        .take(MAX_MODELS)
        .collect();
    Described::new(identity(IdentityState::Unknown, None, COPILOT_UNKNOWN)).with_models(models)
}

/// The model list in `copilot help config`: quoted ids under the `model` setting. Copilot's ACP
/// session does not advertise them.
#[must_use]
pub fn copilot_help(output: &str) -> Vec<ProviderModel> {
    output
        .lines()
        .map(str::trim)
        .skip_while(|line| !line.starts_with("`model`:"))
        .skip(1)
        .map_while(|line| line.strip_prefix("- \"")?.strip_suffix('"'))
        .filter(|id| !id.is_empty() && !id.contains(char::is_whitespace))
        .take(MAX_MODELS)
        .map(|id| model(id, None))
        .collect()
}

/// `GET /models` with the account's key: the status says whether the key works.
#[must_use]
pub fn api_key(status: u16, body: &[u8], protocol: AccountApiProtocol) -> Described {
    match status {
        200 => {
            let models = serde_json::from_slice::<Value>(body)
                .ok()
                .and_then(|body| body.get("data").and_then(Value::as_array).cloned())
                .map(|entries| {
                    entries
                        .iter()
                        .filter_map(|entry| {
                            let id = text(entry, "id", MAX_ID_CHARS)?;
                            let name = match protocol {
                                AccountApiProtocol::Anthropic => {
                                    text(entry, "display_name", MAX_ID_CHARS)
                                }
                                AccountApiProtocol::Responses => None,
                            };
                            Some(model(&id, name))
                        })
                        .take(MAX_MODELS)
                        .collect()
                })
                .unwrap_or_default();
            Described::new(identity(
                IdentityState::SignedIn,
                Some(IdentityMethod::ApiKey),
                "",
            ))
            .with_models(models)
        }
        401 | 403 => {
            let mut described = Described::unknown(KEY_REJECTED);
            described.identity.state = IdentityState::ActionNeeded;
            described.identity.method = Some(IdentityMethod::ApiKey);
            described
        }
        _ => Described::unknown(PROVIDER_FAILED),
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    fn claude_message(body: &Value) -> Value {
        json!({"type":"control_response","response":{"subtype":"success","request_id":"r","response":body}})
    }

    #[test]
    fn claude_signed_in_marks_the_default_and_older_models() {
        let described = claude(&claude_message(&json!({
            "account": {"email":"ada@example.com","organization":"Ada's Organization","subscriptionType":"Claude Max","apiProvider":"firstParty"},
            "models": [
                {"value":"default","resolvedModel":"claude-opus-5-5","displayName":"Default (recommended)","description":"Opus 5.5"},
                {"value":"opus","resolvedModel":"claude-opus-5-5","displayName":"Opus 5.5","description":"Complex work","supportedEffortLevels":["low","high"]},
                {"value":"claude-opus-5","resolvedModel":"claude-opus-5","displayName":"Opus 5","overflow":true},
                {"value":"haiku","resolvedModel":"claude-haiku-5-5","displayName":"Haiku 5.5"},
            ]
        })));
        assert_eq!(described.identity.state, IdentityState::SignedIn);
        assert_eq!(
            described.identity.method,
            Some(IdentityMethod::Subscription)
        );
        assert_eq!(described.identity.email.as_deref(), Some("ada@example.com"));
        assert_eq!(described.identity.plan.as_deref(), Some("Claude Max"));
        assert_eq!(described.identity.detail, None);
        let ids: Vec<_> = described
            .models
            .iter()
            .map(|item| item.id.as_str())
            .collect();
        assert_eq!(ids, ["opus", "claude-opus-5", "haiku"]);
        assert!(described.models[0].is_default && !described.models[0].older);
        assert_eq!(described.models[0].efforts, ["low", "high"]);
        assert!(described.models[1].older && !described.models[1].is_default);
        assert!(!described.models[2].is_default);
        assert_eq!(described.models_detail, None);
    }

    #[test]
    fn claude_without_an_email_is_signed_out_and_a_bad_answer_is_unknown() {
        let described = claude(&claude_message(
            &json!({"account":{"apiProvider":"firstParty"},"models":[]}),
        ));
        assert_eq!(described.identity.state, IdentityState::SignedOut);
        assert_eq!(
            described.identity.detail.as_deref(),
            Some(CLAUDE_SIGNED_OUT)
        );
        assert!(described.identity.email.is_none());
        assert_eq!(described.models_detail.as_deref(), Some(CLAUDE_SIGNED_OUT));
        let described = claude(&json!({"type":"control_response","response":{"subtype":"error"}}));
        assert_eq!(described.identity.state, IdentityState::Unknown);
        assert_eq!(described.identity.detail.as_deref(), Some(QUERY_FAILED));
    }

    #[test]
    fn codex_reads_account_models_and_rate_limit_windows() {
        let account = json!({"account":{"type":"chatgpt","email":"ada@example.com","planType":"prolite"},"requiresOpenaiAuth":true});
        let limits = json!({"rateLimits":{"limitId":"codex","planType":"pro","primary":{"usedPercent":1,"windowDurationMins":10_080,"resetsAt":2_000_000_000},"secondary":null}});
        let models = json!({"data":[
            {"id":"gpt-6","displayName":"GPT-6","description":"Newest","hidden":false,"supportedReasoningEfforts":[{"reasoningEffort":"low","description":"x"},{"reasoningEffort":"high","description":"y"}],"defaultReasoningEffort":"medium","isDefault":true},
            {"id":"gpt-5","displayName":"GPT-5","hidden":false,"supportedReasoningEfforts":[],"defaultReasoningEffort":null,"isDefault":false},
            {"id":"internal","displayName":"Internal","hidden":true,"isDefault":false}
        ],"nextCursor":null});
        let described = codex(Some(&account), Some(&limits), Some(&models));
        assert_eq!(described.identity.state, IdentityState::SignedIn);
        assert_eq!(
            described.identity.method,
            Some(IdentityMethod::Subscription)
        );
        assert_eq!(described.identity.email.as_deref(), Some("ada@example.com"));
        assert_eq!(described.identity.plan.as_deref(), Some("prolite"));
        assert_eq!(described.models.len(), 2);
        assert!(described.models[0].is_default);
        assert_eq!(described.models[0].efforts, ["low", "high"]);
        assert_eq!(
            described.models[0].default_effort.as_deref(),
            Some("medium")
        );
        assert_eq!(described.windows.len(), 1);
        assert_eq!(described.windows[0].window_minutes, Some(10_080));
    }

    #[test]
    fn codex_signed_out_and_failed_requests() {
        let described = codex(
            Some(&json!({"account":null,"requiresOpenaiAuth":true})),
            None,
            None,
        );
        assert_eq!(described.identity.state, IdentityState::SignedOut);
        assert_eq!(described.identity.detail.as_deref(), Some(CODEX_SIGNED_OUT));
        assert!(described.windows.is_empty());
        let described = codex(
            None,
            None,
            Some(&json!({"data":[{"id":"gpt-6","hidden":false}]})),
        );
        assert_eq!(described.identity.state, IdentityState::Unknown);
        assert_eq!(described.models.len(), 1);
        assert_eq!(described.models[0].name, "gpt-6");
        let api = codex(Some(&json!({"account":{"type":"apiKey"}})), None, None);
        assert_eq!(api.identity.method, Some(IdentityMethod::ApiKey));
        assert_eq!(api.models_detail.as_deref(), Some(MODELS_UNAVAILABLE));
    }

    #[test]
    fn opencode_groups_models_by_backend_and_skips_other_lines() {
        let described = opencode(
            "opencode/big-pickle\nopenai/gpt-5\nanthropic/claude-sonnet-5\nWarning: something odd happened\n\nno-slash\n/leading\ntrailing/\n",
        );
        let ids: Vec<_> = described
            .models
            .iter()
            .map(|item| item.id.as_str())
            .collect();
        assert_eq!(
            ids,
            [
                "opencode/big-pickle",
                "openai/gpt-5",
                "anthropic/claude-sonnet-5"
            ]
        );
        assert_eq!(described.models[1].group.as_deref(), Some("openai"));
        assert_eq!(described.models[1].name, "gpt-5");
        assert_eq!(described.identity.state, IdentityState::Unknown);
        assert_eq!(described.models_detail, None);
        assert_eq!(
            opencode("").models_detail.as_deref(),
            Some(MODELS_UNAVAILABLE)
        );
    }

    #[test]
    fn antigravity_error_needs_action_and_lines_without_tabs_are_ignored() {
        let error = json!({"status":"ERROR","error":"Eligibility check failed: visit https://example.com/private"});
        let described = antigravity(&error, Some("gemini\tGemini\n"));
        assert_eq!(described.identity.state, IdentityState::ActionNeeded);
        assert_eq!(described.identity.detail.as_deref(), Some(AGY_VERIFY));
        assert!(described.models.is_empty());
        assert_eq!(described.models_detail.as_deref(), Some(AGY_WAITING));
        assert!(!format!("{described:?}").contains("private"));

        let success = json!({"status":"SUCCESS"});
        let output = "Fetching available models...\ngemini-3-pro\tGemini 3 Pro\nclaude-sonnet-5\tClaude Sonnet 5\nnot a model line\n\tno id\n";
        let described = antigravity(&success, Some(output));
        assert_eq!(described.identity.state, IdentityState::SignedIn);
        let ids: Vec<_> = described
            .models
            .iter()
            .map(|item| item.id.as_str())
            .collect();
        assert_eq!(ids, ["gemini-3-pro", "claude-sonnet-5"]);
        assert_eq!(described.models[0].name, "Gemini 3 Pro");
        let described = antigravity(&success, None);
        assert_eq!(described.models_detail.as_deref(), Some(MODELS_UNAVAILABLE));
        assert_eq!(
            antigravity_usage(&json!({"status":"weird"})).state,
            IdentityState::Unknown
        );
    }

    #[test]
    fn claude_without_an_email_is_not_always_signed_out() {
        let state = |account: Value| {
            let described = claude(&claude_message(&json!({"account":account,"models":[]})));
            (described.identity.state, described.identity.method)
        };
        assert_eq!(
            state(json!({"tokenSource":"none","apiProvider":"firstParty"})),
            (IdentityState::SignedOut, None)
        );
        assert_eq!(
            state(
                json!({"tokenSource":"none","apiKeySource":"ANTHROPIC_API_KEY","apiProvider":"firstParty"})
            ),
            (IdentityState::Unknown, Some(IdentityMethod::ApiKey))
        );
        assert_eq!(
            state(json!({"apiProvider":"bedrock"})),
            (IdentityState::Unknown, None)
        );
    }

    #[test]
    fn antigravity_names_verification_only_when_that_is_the_problem() {
        let other = antigravity_usage(&json!({"status":"ERROR","error":"network unreachable"}));
        assert_eq!(other.state, IdentityState::ActionNeeded);
        assert_eq!(other.detail.as_deref(), Some(AGY_SIGN_IN));
    }

    #[test]
    fn copilot_help_lists_the_quoted_models_of_the_model_setting_only() {
        let output = "  `logLevel`: level\n    - \"all\"\n\n  `model`: AI model to use.\n    - \"claude-sonnet-5\"\n    - \"gpt-5.6-sol\"\n\n  `contextTier`: tier\n    - \"long\"\n";
        let ids: Vec<_> = copilot_help(output)
            .into_iter()
            .map(|item| item.id)
            .collect();
        assert_eq!(ids, ["claude-sonnet-5", "gpt-5.6-sol"]);
        assert!(copilot_help("no such setting").is_empty());
    }

    #[test]
    fn acp_models_mark_the_current_one() {
        let described = acp(
            &json!({"sessionId":"s","models":{"currentModelId":"gpt-5","availableModels":[
                {"modelId":"gpt-5","name":"GPT-5","description":"Fast"},
                {"modelId":"claude-sonnet-5","name":"Claude Sonnet 5"}
            ]}}),
        );
        assert_eq!(described.models.len(), 2);
        assert!(described.models[0].is_default && !described.models[1].is_default);
        assert_eq!(described.models[0].description.as_deref(), Some("Fast"));
        assert_eq!(
            acp(&json!({"sessionId":"s"})).models_detail.as_deref(),
            Some(MODELS_UNAVAILABLE)
        );
    }

    #[test]
    fn api_key_status_decides_the_identity() {
        let openai =
            br#"{"object":"list","data":[{"id":"gpt-5","object":"model"},{"id":"gpt-5-mini"}]}"#;
        let described = api_key(200, openai, AccountApiProtocol::Responses);
        assert_eq!(described.identity.state, IdentityState::SignedIn);
        assert_eq!(described.identity.method, Some(IdentityMethod::ApiKey));
        assert_eq!(described.models.len(), 2);
        let anthropic = br#"{"data":[{"type":"model","id":"claude-sonnet-5","display_name":"Claude Sonnet 5"}],"has_more":false}"#;
        let described = api_key(200, anthropic, AccountApiProtocol::Anthropic);
        assert_eq!(described.models[0].name, "Claude Sonnet 5");
        for status in [401, 403] {
            let described = api_key(
                status,
                b"{\"error\":\"private\"}",
                AccountApiProtocol::Responses,
            );
            assert_eq!(described.identity.state, IdentityState::ActionNeeded);
            assert!(!format!("{described:?}").contains("private"));
        }
        for status in [429, 500, 503] {
            let described = api_key(status, b"", AccountApiProtocol::Responses);
            assert_eq!(described.identity.state, IdentityState::Unknown);
            assert_eq!(described.identity.detail.as_deref(), Some(PROVIDER_FAILED));
        }
        let described = api_key(200, b"not json", AccountApiProtocol::Responses);
        assert_eq!(described.identity.state, IdentityState::SignedIn);
        assert_eq!(described.models_detail.as_deref(), Some(MODELS_UNAVAILABLE));
    }

    #[test]
    fn oversized_and_malformed_output_stays_bounded_and_never_panics() {
        let many = (0..5000)
            .map(|index| format!("backend/model-{index}"))
            .collect::<Vec<_>>()
            .join("\n");
        assert_eq!(opencode(&many).models.len(), MAX_MODELS);
        let long = "x".repeat(10_000);
        let described = opencode(&format!("backend/{long}"));
        assert_eq!(described.models[0].name.chars().count(), MAX_ID_CHARS);
        assert!(described.models[0].id.chars().count() <= MAX_ID_CHARS);
        for body in [
            json!(null),
            json!([]),
            json!({"response":{"response":[]}}),
            json!("text"),
        ] {
            assert_eq!(claude(&body).identity.state, IdentityState::Unknown);
        }
        assert!(
            codex(
                Some(&json!("x")),
                Some(&json!([])),
                Some(&json!({"data":"x"}))
            )
            .models
            .is_empty()
        );
        assert!(antigravity_models("\tno id\n \t\n").is_empty());
        assert_eq!(
            Described::key_unchecked().identity.detail.as_deref(),
            Some(KEY_UNCHECKED)
        );
    }

    #[test]
    fn identity_debug_hides_the_owner_details() {
        let described = claude(&claude_message(
            &json!({"account":{"email":"ada@example.com","organization":"Ada Co","subscriptionType":"Max"},"models":[]}),
        ));
        let printed = format!("{described:?}");
        for private in ["ada@example.com", "Ada Co", "Max"] {
            assert!(!printed.contains(private), "{private}");
        }
    }
}
