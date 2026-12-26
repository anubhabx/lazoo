//! Skill/plugin CLI arguments contain only public identities, never credentials or native receipts.
use super::{CliError, render_result, response_result, response_timeout, round_trip};
use clap::{Args, Subcommand};
use lazoo_ipc::PipeClient;
use lazoo_protocol::{JsonRpcRequest, RpcError};
use lazoo_runtime::Installation;
use serde_json::{Value, json};
use std::collections::{BTreeMap, BTreeSet};
use uuid::Uuid;

#[derive(Debug, Subcommand)]
pub enum SkillCommand {
    List,
    #[command(subcommand)]
    Source(SkillSourceCommand),
    UpdatePreview {
        name: String,
    },
    Install(SkillInstallArgs),
    Update(SkillInstallArgs),
    /// Move skills that live as plain folders in the harnesses' skill folders into the Lazoo
    /// library, leaving a link where each was.
    Adopt(SkillAdoptArgs),
    Expose {
        name: String,
        #[arg(long, value_delimiter = ',', required = true)]
        providers: Vec<String>,
        #[arg(long,value_parser=["link","copy"],default_value="link")]
        mode: String,
        #[arg(long)]
        expected_revision: u64,
    },
    Unexpose {
        name: String,
        #[arg(long, value_delimiter = ',', required = true)]
        providers: Vec<String>,
        #[arg(long)]
        expected_revision: u64,
    },
    Remove {
        name: String,
        #[arg(long)]
        expected_revision: u64,
    },
}

#[derive(Debug, Subcommand)]
pub enum SkillSourceCommand {
    Preview {
        source: String,
        #[arg(long,default_value="auto",value_parser=["auto","local","github","skills-sh","git"])]
        source_kind: String,
        #[arg(long)]
        git_ref: Option<String>,
    },
}

#[derive(Debug, Args)]
pub struct SkillInstallArgs {
    pub preview_id: Uuid,
    #[arg(long, value_delimiter = ',', required = true)]
    pub names: Vec<String>,
    #[arg(long, value_delimiter = ',')]
    pub providers: Vec<String>,
    #[arg(long,value_parser=["link","copy"],default_value="link")]
    pub mode: String,
    #[arg(long)]
    pub replace: bool,
    #[arg(long)]
    pub expected_revision: u64,
}

#[derive(Debug, Args)]
pub struct SkillAdoptArgs {
    /// Every skill that can be adopted.
    #[arg(long, conflicts_with = "name", required_unless_present = "name")]
    pub all: bool,
    /// Only these skills.
    #[arg(long, num_args = 1.., value_delimiter = ',')]
    pub name: Vec<String>,
    /// Where copies differ, keep this one instead of the most recently changed: NAME=PATH.
    #[arg(long, value_parser = parse_keep)]
    pub keep: Vec<(String, String)>,
    /// Show what would happen and change nothing.
    #[arg(long)]
    pub dry_run: bool,
}

fn parse_keep(text: &str) -> Result<(String, String), String> {
    text.split_once('=')
        .filter(|(name, path)| !name.is_empty() && !path.is_empty())
        .map(|(name, path)| (name.to_owned(), path.to_owned()))
        .ok_or_else(|| "expected NAME=PATH".to_owned())
}

#[derive(Debug, Args)]
pub struct PluginApplyArgs {
    pub preview_id: Uuid,
    #[arg(long)]
    pub expected_revision: u64,
}

#[derive(Debug, Subcommand)]
pub enum PluginCommand {
    List {
        #[arg(long)]
        target: Option<String>,
    },
    Preview {
        #[arg(long,value_parser=["install","uninstall","enable","disable","marketplace-add","marketplace-remove"])]
        action: String,
        /// provider or provider:account-uuid; repeat to install across harnesses.
        #[arg(long = "target", required = true)]
        targets: Vec<String>,
        #[arg(long)]
        name: String,
        #[arg(long, requires = "marketplace_source")]
        marketplace_name: Option<String>,
        #[arg(long, requires = "marketplace_name")]
        marketplace_source: Option<String>,
    },
    Install(PluginApplyArgs),
    Uninstall(PluginApplyArgs),
    Enable(PluginApplyArgs),
    Disable(PluginApplyArgs),
    #[command(subcommand)]
    Marketplace(PluginMarketplaceCommand),
}

#[derive(Debug, Subcommand)]
pub enum PluginMarketplaceCommand {
    List {
        #[arg(long)]
        target: Option<String>,
    },
    Add(PluginApplyArgs),
    Remove(PluginApplyArgs),
}

pub(super) fn skill_request(command: &SkillCommand) -> (&'static str, Value, bool) {
    let (method, params) = match command {
        // Adoption is built from the list; `execute_adopt` runs the whole exchange.
        SkillCommand::List | SkillCommand::Adopt(_) => ("skill.list", json!({"paged":true})),
        SkillCommand::Source(SkillSourceCommand::Preview {
            source,
            source_kind,
            git_ref,
        }) => (
            "skill.source.preview",
            json!({"source":source,"sourceKind":source_kind,"gitRef":git_ref}),
        ),
        SkillCommand::UpdatePreview { name } => ("skill.update.preview", json!({"name":name})),
        SkillCommand::Install(args) | SkillCommand::Update(args) => (
            if matches!(command, SkillCommand::Install(_)) {
                "skill.install"
            } else {
                "skill.update"
            },
            json!({"previewId":args.preview_id,"names":args.names,"providers":args.providers,"mode":args.mode,"replace":args.replace,"expectedRevision":args.expected_revision}),
        ),
        SkillCommand::Expose {
            name,
            providers,
            mode,
            expected_revision,
        } => (
            "skill.expose",
            json!({"name":name,"providers":providers,"mode":mode,"expectedRevision":expected_revision}),
        ),
        SkillCommand::Unexpose {
            name,
            providers,
            expected_revision,
        } => (
            "skill.unexpose",
            json!({"name":name,"providers":providers,"expectedRevision":expected_revision}),
        ),
        SkillCommand::Remove {
            name,
            expected_revision,
        } => (
            "skill.remove",
            json!({"name":name,"expectedRevision":expected_revision}),
        ),
    };
    (method, params, false)
}

fn target(text: &str) -> Value {
    let (provider, account) = text
        .split_once(':')
        .map_or((text, None), |(p, a)| (p, Some(a)));
    json!({"provider":provider,"accountId":account})
}
fn apply(method: &'static str, args: &PluginApplyArgs) -> (&'static str, Value, bool) {
    (
        method,
        json!({"previewId":args.preview_id,"expectedRevision":args.expected_revision}),
        false,
    )
}

pub(super) fn plugin_request(command: &PluginCommand) -> (&'static str, Value, bool) {
    match command {
        PluginCommand::List { target: t } => (
            "plugin.list",
            json!({"target":t.as_deref().map(target)}),
            false,
        ),
        PluginCommand::Preview {
            action,
            targets,
            name,
            marketplace_name,
            marketplace_source,
        } => (
            "plugin.preview",
            json!({"action":action,"targets":targets.iter().map(|t|target(t)).collect::<Vec<_>>(),"name":name,"marketplace":marketplace_name.as_ref().zip(marketplace_source.as_ref()).map(|(n,s)|json!({"name":n,"source":s}))}),
            false,
        ),
        PluginCommand::Install(a) => apply("plugin.install", a),
        PluginCommand::Uninstall(a) => apply("plugin.uninstall", a),
        PluginCommand::Enable(a) => apply("plugin.enable", a),
        PluginCommand::Disable(a) => apply("plugin.disable", a),
        PluginCommand::Marketplace(PluginMarketplaceCommand::List { target: t }) => (
            "plugin.marketplace.list",
            json!({"target":t.as_deref().map(target)}),
            false,
        ),
        PluginCommand::Marketplace(PluginMarketplaceCommand::Add(a)) => {
            apply("plugin.marketplace.add", a)
        }
        PluginCommand::Marketplace(PluginMarketplaceCommand::Remove(a)) => {
            apply("plugin.marketplace.remove", a)
        }
    }
}

/// What `skill adopt` would send, and a report of the choices behind it.
#[derive(Debug)]
pub struct AdoptPlan {
    pub items: Vec<Value>,
    pub report: Value,
}

struct Copy {
    checksum: String,
    modified: Option<String>,
    places: BTreeSet<String>,
}

fn same_path(left: &str, right: &str) -> bool {
    let plain = |text: &str| {
        text.trim_start_matches(r"\\?\")
            .replace('/', "\\")
            .trim_end_matches('\\')
            .to_lowercase()
    };
    plain(left) == plain(right)
}

/// Chooses, from a `skill.list` result, the copy of each wanted skill to keep: the one named by
/// `--keep`, otherwise the most recently changed.
pub fn adopt_plan(list: &Value, args: &SkillAdoptArgs) -> Result<AdoptPlan, String> {
    let entries = list["inventory"].as_array().map_or(&[][..], Vec::as_slice);
    let mut copies: BTreeMap<String, BTreeMap<String, Copy>> = BTreeMap::new();
    let mut refused: BTreeMap<String, String> = BTreeMap::new();
    for entry in entries {
        let (Some(name), Some(path)) = (entry["name"].as_str(), entry["path"].as_str()) else {
            continue;
        };
        if entry["managed"] == true || entry["origin"] != "personal" {
            continue;
        }
        let (Some(canonical), Some(checksum), true) = (
            entry["canonicalPath"].as_str(),
            entry["checksum"].as_str(),
            entry["adoptable"] == true,
        ) else {
            let reason = entry["problems"][0].as_str().unwrap_or("not adoptable");
            refused
                .entry(name.to_owned())
                .or_insert_with(|| reason.to_owned());
            continue;
        };
        let copy = copies
            .entry(name.to_owned())
            .or_default()
            .entry(canonical.to_owned())
            .or_insert_with(|| Copy {
                checksum: checksum.to_owned(),
                modified: entry["modifiedAt"].as_str().map(str::to_owned),
                places: BTreeSet::new(),
            });
        copy.places.insert(path.to_owned());
    }
    for name in &args.name {
        if !copies.contains_key(name) {
            return Err(format!(
                "{name} cannot be adopted: {}",
                refused.get(name).map_or(
                    "no plain folder of that name in a harness skill folder, or it is already in the library",
                    String::as_str
                )
            ));
        }
    }
    for (index, (name, _)) in args.keep.iter().enumerate() {
        if !copies.contains_key(name) || !(args.all || args.name.contains(name)) {
            return Err(format!("--keep {name}: no such skill selected"));
        }
        if args.keep[..index]
            .iter()
            .any(|(earlier, _)| earlier == name)
        {
            return Err(format!("--keep {name}: given more than once"));
        }
    }
    let mut items = Vec::new();
    let mut chosen = Vec::new();
    for (name, versions) in &copies {
        if !args.all && !args.name.contains(name) {
            continue;
        }
        let keep = match args.keep.iter().find(|(wanted, _)| wanted == name) {
            Some((_, path)) => versions
                .iter()
                .find(|(canonical, copy)| {
                    same_path(canonical, path) || copy.places.iter().any(|p| same_path(p, path))
                })
                .ok_or_else(|| format!("--keep {name}: {path} is not one of its copies"))?,
            // Newest first; the path breaks ties so that a rerun picks the same copy.
            None => versions
                .iter()
                .max_by(|a, b| a.1.modified.cmp(&b.1.modified).then_with(|| b.0.cmp(a.0)))
                .ok_or_else(|| format!("{name} has no copies"))?,
        };
        // The daemon replaces only content named here: a copy that changed since is refused.
        let seen: BTreeSet<&str> = versions.values().map(|c| c.checksum.as_str()).collect();
        items.push(json!({"name":name,"path":keep.0,"checksum":keep.1.checksum,"seen":seen}));
        chosen.push(json!({
            "name": name,
            "keep": keep.0,
            "differs": versions.values().any(|c| c.checksum != keep.1.checksum),
            "copies": versions.iter().map(|(canonical, copy)| json!({
                "path": canonical,
                "kept": canonical == keep.0,
                "modifiedAt": copy.modified,
                "sameAsKept": copy.checksum == keep.1.checksum,
                "places": copy.places,
            })).collect::<Vec<_>>(),
        }));
    }
    let skipped: Vec<_> = refused
        .iter()
        .filter(|(name, _)| !copies.contains_key(*name))
        .map(|(name, reason)| json!({"name":name,"reason":reason}))
        .collect();
    Ok(AdoptPlan {
        items,
        report: json!({"revision":list["revision"],"adopt":chosen,"skipped":skipped}),
    })
}

/// The daemon answers one request per connection.
async fn call(
    installation: &Installation,
    method: &'static str,
    params: Value,
) -> Result<Value, CliError> {
    let mut connection =
        PipeClient::connect(installation, "lazooctl", env!("CARGO_PKG_VERSION")).await?;
    let request = JsonRpcRequest {
        jsonrpc: "2.0".to_owned(),
        id: Uuid::new_v4().to_string(),
        method: method.to_owned(),
        params,
    };
    response_result(round_trip(&mut connection, &request, response_timeout(method)).await?)
}

/// `skill adopt`: list, choose, then adopt in batches the daemon accepts. A batch that does not
/// apply stops the run; the daemon has already put that batch back.
pub(super) async fn execute_adopt(
    args: &SkillAdoptArgs,
    json_output: bool,
    installation: &Installation,
    emit: &mut impl FnMut(String),
) -> Result<(), CliError> {
    let list = call(installation, "skill.list", json!({"paged":true})).await?;
    let mut plan = adopt_plan(&list, args).map_err(|message| {
        CliError::Rpc(RpcError {
            code: "LZ-INVALID-PARAMS".to_owned(),
            message,
            data: None,
        })
    })?;
    if args.dry_run || plan.items.is_empty() {
        plan.report["dryRun"] = json!(args.dry_run);
        emit(render_result(&plan.report, json_output)?);
        return Ok(());
    }
    let mut revision = list["revision"].as_u64().unwrap_or(0);
    for batch in plan.items.chunks(256) {
        let result = call(
            installation,
            "skill.adopt",
            json!({"items":batch,"expectedRevision":revision}),
        )
        .await?;
        emit(render_result(&result, json_output)?);
        revision = result["revision"].as_u64().unwrap_or(revision);
        if result["outcome"]["status"] != "applied" {
            let error =
                serde_json::from_value(result["outcome"]["error"].clone()).unwrap_or(RpcError {
                    code: "LZ-EXTENSION-IO".to_owned(),
                    message: "adoption was not applied".to_owned(),
                    data: None,
                });
            return Err(CliError::Rpc(error));
        }
    }
    Ok(())
}
