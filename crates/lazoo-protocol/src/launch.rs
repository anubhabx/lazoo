use serde::{Deserialize, Serialize};

/// The flags a user added to one harness's command line, one argument per element.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct ProviderLaunchFlags {
    pub provider: String,
    pub args: Vec<String>,
    pub revision: u64,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct ProviderLaunchShowParams {
    pub provider: String,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct ProviderLaunchSetParams {
    pub provider: String,
    pub args: Vec<String>,
    pub expected_revision: u64,
}
