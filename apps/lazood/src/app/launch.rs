//! The flags a user adds to a harness's command line, and the check they get before every start.

use std::{path::PathBuf, str::FromStr};

use lazoo_domain::validate_launch_flags;
use lazoo_protocol::{ProviderLaunchSetParams, ProviderLaunchShowParams, RpcError};
use lazoo_providers::ProviderKind;
use lazoo_store::StoreError;
use serde_json::{Value, json};

use super::{App, invalid_params, provider_error, store_error, to_value};

const fn harness_name(provider: ProviderKind) -> &'static str {
    match provider {
        ProviderKind::Codex => "Codex",
        ProviderKind::OpenCode => "OpenCode",
        ProviderKind::GitHubCopilot => "GitHub Copilot",
        ProviderKind::GrokBuild => "Grok Build",
        ProviderKind::Antigravity => "Antigravity",
        ProviderKind::ClaudeCode => "Claude Code",
    }
}

/// A failed start keeps its reason, and names the flags as something to check when any are set.
pub(super) fn with_launch_flags_hint(
    provider: ProviderKind,
    flags: &[String],
    message: String,
) -> String {
    if flags.is_empty() {
        return message;
    }
    format!(
        "{message}. If the harness rejected a flag, check the {} launch flags in Settings > \
         Harnesses",
        harness_name(provider)
    )
}

fn refused(message: String) -> RpcError {
    RpcError {
        code: "LZ-LAUNCH-FLAGS-INVALID".to_owned(),
        message,
        data: None,
    }
}

impl App {
    pub(super) fn provider_launch_show(&self, value: Value) -> Result<Value, RpcError> {
        let params: ProviderLaunchShowParams =
            serde_json::from_value(value).map_err(|error| invalid_params(error.to_string()))?;
        let provider = ProviderKind::from_str(&params.provider).map_err(provider_error)?;
        self.store
            .launch_flags(provider.as_str())
            .map(to_value)
            .map_err(store_error)
    }

    pub(super) fn provider_launch_set(&self, value: Value) -> Result<Value, RpcError> {
        let params: ProviderLaunchSetParams =
            serde_json::from_value(value).map_err(|error| invalid_params(error.to_string()))?;
        let provider = ProviderKind::from_str(&params.provider).map_err(provider_error)?;
        validate_launch_flags(
            provider.as_str(),
            self.provider_executable(provider).as_deref(),
            &params.args,
        )
        .map_err(|error| {
            tracing::warn!(%provider, %error, "launch flags refused");
            refused(error.to_string())
        })?;
        let saved = self
            .store
            .set_launch_flags(provider.as_str(), &params.args, params.expected_revision)
            .map_err(|error| match error {
                StoreError::LaunchFlagsStale {
                    current_revision, ..
                } => RpcError {
                    code: "LZ-LAUNCH-FLAGS-STALE".to_owned(),
                    message: error.to_string(),
                    data: Some(json!({"provider": provider, "currentRevision": current_revision})),
                },
                other => store_error(other),
            })?;
        self.publish_events()?;
        Ok(to_value(saved))
    }

    /// The flags to start `provider` with. They are checked again against what would be started
    /// now, since discovery can move to a `.cmd` launcher after they were saved.
    pub(super) fn launch_flags(&self, provider: ProviderKind) -> Result<Vec<String>, RpcError> {
        let flags = self
            .store
            .launch_flags(provider.as_str())
            .map_err(store_error)?
            .args;
        if flags.is_empty() {
            return Ok(flags);
        }
        validate_launch_flags(
            provider.as_str(),
            self.provider_executable(provider).as_deref(),
            &flags,
        )
        .map_err(|error| {
            tracing::warn!(%provider, %error, "launch flags refused at start");
            refused(format!(
                "the {} launch flags were refused: {error}. Change them in Settings > Harnesses",
                harness_name(provider)
            ))
        })?;
        Ok(flags)
    }

    pub(super) fn provider_executable(&self, provider: ProviderKind) -> Option<PathBuf> {
        self.providers
            .discover(&self.provider_environment)
            .into_iter()
            .find(|discovery| discovery.provider == provider)
            .and_then(|discovery| discovery.candidate)
            .map(|candidate| candidate.path)
    }
}
