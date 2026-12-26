use lazoo_protocol::JsonRpcRequest;
use lazoo_providers::{
    DiscoveryEnvironment, ProviderKind,
    extensions::{create_junction, is_link},
};
use lazoo_runtime::DataRoot;
use lazoo_store::Store;
use lazood::App;
use serde_json::{Value, json};
use std::{
    collections::{BTreeMap, BTreeSet},
    path::{Path, PathBuf},
    time::{Duration, SystemTime},
};
use tempfile::TempDir;
use uuid::Uuid;

fn fixture_skill(temp: &TempDir, body: &str) -> std::path::PathBuf {
    let source = temp.path().join("source");
    std::fs::create_dir_all(&source).unwrap();
    std::fs::write(
        source.join("SKILL.md"),
        format!("---\nname: test-skill\ndescription: A fixture skill\n---\n{body}\n"),
    )
    .unwrap();
    source
}

fn test_app(temp: &TempDir) -> (App, std::path::PathBuf) {
    let home = temp.path().join("home");
    std::fs::create_dir_all(&home).unwrap();
    let root = DataRoot::from_path(temp.path().join("data"));
    root.ensure().unwrap();
    let store = Store::open_path(root.state_db()).unwrap();
    (
        App::new_with_provider_environment(
            store,
            root,
            DiscoveryEnvironment::empty().with_config_home(&home),
        )
        .unwrap(),
        home,
    )
}

fn fake_claude(temp: &TempDir) -> std::path::PathBuf {
    let bin = temp.path().join("fake-native");
    std::fs::create_dir_all(&bin).unwrap();
    let script = bin.join("fake-plugin.ps1");
    std::fs::write(&script, r#"
param([Parameter(ValueFromRemainingArguments=$true)][string[]]$NativeArgs)
$statePath = Join-Path $env:HOME '.claude/fake-plugin-state.json'
$dir = Split-Path -Parent $statePath
New-Item -ItemType Directory -Force -Path $dir | Out-Null
if (Test-Path $statePath) { $state = Get-Content -Raw $statePath | ConvertFrom-Json } else { $state = [pscustomobject]@{ plugins=@(); marketplaces=@() } }
if ($NativeArgs.Count -eq 1 -and $NativeArgs[0] -eq '--version') { 'fake-claude 1.0'; exit 0 }
if (($NativeArgs -join ' ') -eq 'plugin list --json') { if (@($state.plugins).Count -eq 0) { '[]' } else { ConvertTo-Json -Compress -InputObject @($state.plugins) }; exit 0 }
if (($NativeArgs -join ' ') -eq 'plugin marketplace list --json') { if (@($state.marketplaces).Count -eq 0) { '[]' } else { ConvertTo-Json -Compress -InputObject @($state.marketplaces) }; exit 0 }
if ($NativeArgs[0..2] -join ' ' -eq 'plugin marketplace add') { $state.marketplaces = @($state.marketplaces) + [pscustomobject]@{name='market';source=$NativeArgs[3]}; $state | ConvertTo-Json -Depth 5 | Set-Content $statePath; exit 0 }
$name = $NativeArgs[2]
if ($NativeArgs[0..1] -join ' ' -eq 'plugin install') { if ($name -eq 'ghost' -or $name -eq 'native-fail') { '{"external":true}' | Set-Content (Join-Path $dir 'settings.json'); $state | ConvertTo-Json -Depth 5 | Set-Content $statePath; if ($name -eq 'native-fail') { exit 9 }; exit 0 }; $package = Join-Path $dir ('plugins/' + $name); New-Item -ItemType Directory -Force -Path $package | Out-Null; '{"name":"fixture"}' | Set-Content (Join-Path $package 'plugin.json'); $state.plugins = @($state.plugins | Where-Object { $_.id -ne $name }) + [pscustomobject]@{id=$name;enabled=$true;installPath=$package}; $state | ConvertTo-Json -Depth 5 | Set-Content $statePath; exit 0 }
if ($NativeArgs[0..1] -join ' ' -eq 'plugin uninstall') { $state.plugins = @($state.plugins | Where-Object { $_.id -ne $name }); $state | ConvertTo-Json -Depth 5 | Set-Content $statePath; exit 0 }
if ($NativeArgs[0..1] -join ' ' -eq 'plugin enable' -or $NativeArgs[0..1] -join ' ' -eq 'plugin disable') { foreach ($p in @($state.plugins)) { if ($p.id -eq $name) { $p.enabled = ($NativeArgs[1] -eq 'enable') } }; $state | ConvertTo-Json -Depth 5 | Set-Content $statePath; exit 0 }
exit 1
"#).unwrap();
    let command = bin.join("claude.cmd");
    std::fs::write(&command, "@echo off\r\npowershell.exe -NoProfile -ExecutionPolicy Bypass -File \"%~dp0fake-plugin.ps1\" %*\r\n").unwrap();
    command
}

fn plugin_app(temp: &TempDir) -> (App, std::path::PathBuf) {
    let home = temp.path().join("home");
    std::fs::create_dir_all(&home).unwrap();
    let root = DataRoot::from_path(temp.path().join("data"));
    root.ensure().unwrap();
    let store = Store::open_path(root.state_db()).unwrap();
    let environment = DiscoveryEnvironment::empty()
        .with_config_home(&home)
        .with_known_location(ProviderKind::ClaudeCode, fake_claude(temp));
    (
        App::new_with_provider_environment(store, root, environment).unwrap(),
        home,
    )
}

async fn response(app: &App, method: &str, params: Value) -> lazoo_protocol::JsonRpcResponse {
    app.handle(JsonRpcRequest {
        jsonrpc: "2.0".into(),
        id: method.into(),
        method: method.into(),
        params,
    })
    .await
}

async fn rpc(app: &App, method: &str, params: Value) -> Value {
    let response = response(app, method, params).await;
    assert!(response.error.is_none(), "{method}: {:?}", response.error);
    response.result.unwrap()
}

async fn rpc_error(app: &App, method: &str, params: Value, code: &str) {
    let response = response(app, method, params).await;
    assert_eq!(response.error.unwrap().code, code, "{method}");
}

async fn preview(app: &App, source: &std::path::Path) -> Value {
    rpc(
        app,
        "skill.source.preview",
        json!({"source": source, "sourceKind":"local"}),
    )
    .await
}

#[tokio::test]
async fn targeted_plugin_read_keeps_the_directory_without_probing_other_profiles() {
    let temp = tempfile::tempdir().unwrap();
    let (app, _) = test_app(&temp);
    let result = rpc(&app, "plugin.list", json!({"target":{"provider":"codex"}})).await;
    let results = result["targets"].as_array().unwrap();
    assert_eq!(results.len(), 1);
    assert_eq!(results[0]["target"]["provider"], "codex");
    assert_eq!(results[0]["error"]["code"], "LZ-EXTENSION-NOT-DETECTED");
    assert!(
        result["availableTargets"]
            .as_array()
            .unwrap()
            .iter()
            .any(|target| target["provider"] == "claude-code")
    );
}

#[tokio::test]
async fn skills_preview_install_inventory_and_checked_remove() {
    let temp = tempfile::tempdir().unwrap();
    let source = fixture_skill(&temp, "Hello");
    let (app, home) = test_app(&temp);
    let staged = preview(&app, &source).await;
    assert_eq!(staged["skills"][0]["name"], "test-skill");
    assert!(!home.join(".claude/skills/test-skill").exists());
    let installed = rpc(&app, "skill.install", json!({"previewId":staged["previewId"], "names":["test-skill"], "providers":["claude-code"], "mode":"copy", "replace":false, "expectedRevision":1})).await;
    assert_eq!(installed["revision"], 2);
    let list = rpc(&app, "skill.list", json!({})).await;
    assert_eq!(list["library"][0]["name"], "test-skill");
    assert!(home.join(".claude/skills/test-skill/SKILL.md").is_file());
    let removed = rpc(
        &app,
        "skill.remove",
        json!({"name":"test-skill", "expectedRevision":2}),
    )
    .await;
    assert_eq!(removed["revision"], 3);
    assert!(!home.join(".claude/skills/test-skill").exists());
}

#[tokio::test]
async fn skills_refuse_stale_revisions_and_preserve_unmanaged_collisions() {
    let temp = tempfile::tempdir().unwrap();
    let source = fixture_skill(&temp, "managed");
    let (app, home) = test_app(&temp);
    let unmanaged = home.join(".claude/skills/test-skill");
    std::fs::create_dir_all(&unmanaged).unwrap();
    std::fs::write(unmanaged.join("SKILL.md"), "foreign bytes").unwrap();
    let staged = preview(&app, &source).await;
    rpc_error(&app, "skill.install", json!({"previewId":staged["previewId"], "names":["test-skill"], "providers":["claude-code"], "mode":"copy", "replace":false, "expectedRevision":0}), "LZ-EXTENSION-STALE").await;
    rpc_error(&app, "skill.install", json!({"previewId":staged["previewId"], "names":["test-skill"], "providers":["claude-code"], "mode":"copy", "replace":false, "expectedRevision":1}), "LZ-SKILL-UNMANAGED-CONFLICT").await;
    assert_eq!(
        std::fs::read_to_string(unmanaged.join("SKILL.md")).unwrap(),
        "foreign bytes"
    );
    let shared = home.join(".agents/skills/shared-skill");
    std::fs::create_dir_all(&shared).unwrap();
    std::fs::write(
        shared.join("SKILL.md"),
        "---\nname: shared-skill\ndescription: Shared visibility fixture\n---\nfixture\n",
    )
    .unwrap();
    let inventory = rpc(&app, "skill.list", json!({})).await;
    let codex_shared = inventory["inventory"]
        .as_array()
        .unwrap()
        .iter()
        .find(|item| item["provider"] == "codex" && item["name"] == "shared-skill")
        .unwrap();
    assert!(
        codex_shared["alsoVisibleTo"]
            .as_array()
            .unwrap()
            .iter()
            .any(|target| target["provider"] == "opencode")
    );
    let resources = temp.path().join("shared-resources");
    std::fs::create_dir_all(&resources).unwrap();
    lazoo_providers::extensions::create_junction(&shared.join("resources"), &resources)
        .await
        .unwrap();
    let linked_inventory = rpc(&app, "skill.list", json!({})).await;
    let linked_skill = linked_inventory["inventory"]
        .as_array()
        .unwrap()
        .iter()
        .find(|item| item["provider"] == "codex" && item["name"] == "shared-skill")
        .unwrap();
    assert!(linked_skill["checksum"].is_null());
    assert!(!linked_skill["problems"].as_array().unwrap().is_empty());
}

#[tokio::test]
async fn skills_detect_copy_drift_and_link_expose_unexpose_lifecycle() {
    let temp = tempfile::tempdir().unwrap();
    let source = fixture_skill(&temp, "original");
    let (app, home) = test_app(&temp);
    let staged = preview(&app, &source).await;
    rpc(&app, "skill.install", json!({"previewId":staged["previewId"], "names":["test-skill"], "providers":["claude-code"], "mode":"copy", "replace":false, "expectedRevision":1})).await;
    let copied = home.join(".claude/skills/test-skill/SKILL.md");
    std::fs::write(&copied, "changed outside Lazoo").unwrap();
    rpc_error(
        &app,
        "skill.remove",
        json!({"name":"test-skill", "expectedRevision":2}),
        "LZ-EXTENSION-DRIFT",
    )
    .await;
    assert_eq!(
        std::fs::read_to_string(&copied).unwrap(),
        "changed outside Lazoo"
    );

    let linked = tempfile::tempdir().unwrap();
    let linked_source = fixture_skill(&linked, "linked");
    let (linked_app, linked_home) = test_app(&linked);
    let linked_preview = preview(&linked_app, &linked_source).await;
    rpc(&linked_app, "skill.install", json!({"previewId":linked_preview["previewId"], "names":["test-skill"], "providers":["claude-code"], "mode":"link", "replace":false, "expectedRevision":1})).await;
    let exposure = linked_home.join(".claude/skills/test-skill");
    assert!(exposure.join("SKILL.md").is_file());
    rpc(
        &linked_app,
        "skill.unexpose",
        json!({"name":"test-skill", "providers":["claude-code"], "expectedRevision":2}),
    )
    .await;
    assert!(!exposure.exists());
    rpc(&linked_app, "skill.expose", json!({"name":"test-skill", "providers":["claude-code"], "mode":"link", "expectedRevision":3})).await;
    assert!(exposure.join("SKILL.md").is_file());
    rpc(
        &linked_app,
        "skill.remove",
        json!({"name":"test-skill", "expectedRevision":4}),
    )
    .await;
    assert!(!exposure.exists());
}

#[tokio::test]
async fn skills_update_rechecks_staging_and_refuses_retargeted_links() {
    let temp = tempfile::tempdir().unwrap();
    let source = fixture_skill(&temp, "one");
    let (app, home) = test_app(&temp);
    let initial = preview(&app, &source).await;
    rpc(&app, "skill.install", json!({"previewId":initial["previewId"],"names":["test-skill"],"providers":["claude-code"],"mode":"link","replace":false,"expectedRevision":1})).await;
    let exposure = home.join(".claude/skills/test-skill");
    std::fs::remove_dir_all(&exposure).unwrap();
    std::fs::create_dir_all(&exposure).unwrap();
    std::fs::write(exposure.join("SKILL.md"), "foreign retarget").unwrap();
    rpc_error(
        &app,
        "skill.remove",
        json!({"name":"test-skill","expectedRevision":2}),
        "LZ-EXTENSION-DRIFT",
    )
    .await;

    let update_temp = tempfile::tempdir().unwrap();
    let update_source = fixture_skill(&update_temp, "old");
    let (update_app, update_home) = test_app(&update_temp);
    let first = preview(&update_app, &update_source).await;
    rpc(&update_app, "skill.install", json!({"previewId":first["previewId"],"names":["test-skill"],"providers":["claude-code"],"mode":"copy","replace":false,"expectedRevision":1})).await;
    std::fs::write(
        update_source.join("SKILL.md"),
        "---\nname: test-skill\ndescription: A fixture skill\n---\nnew\n",
    )
    .unwrap();
    let update = rpc(
        &update_app,
        "skill.update.preview",
        json!({"name":"test-skill"}),
    )
    .await;
    let staged_file = update_temp
        .path()
        .join("data/extensions/staging")
        .join(update["previewId"].as_str().unwrap())
        .join("skills/0/SKILL.md");
    std::fs::write(&staged_file, "tampered").unwrap();
    rpc_error(&update_app, "skill.update", json!({"previewId":update["previewId"],"names":["test-skill"],"providers":["claude-code"],"mode":"copy","replace":true,"expectedRevision":2}), "LZ-EXTENSION-DRIFT").await;
    let update = rpc(
        &update_app,
        "skill.update.preview",
        json!({"name":"test-skill"}),
    )
    .await;
    rpc(&update_app, "skill.update", json!({"previewId":update["previewId"],"names":["test-skill"],"providers":["claude-code"],"mode":"copy","replace":true,"expectedRevision":2})).await;
    assert!(
        std::fs::read_to_string(update_home.join(".claude/skills/test-skill/SKILL.md"))
            .unwrap()
            .contains("new")
    );
}

#[tokio::test]
async fn plugin_preview_apply_readback_and_partial_outcomes_use_fake_native_cli() {
    let temp = tempfile::tempdir().unwrap();
    let (app, home) = plugin_app(&temp);
    let request = json!({"action":"install","targets":[{"provider":"claude-code","accountId":null},{"provider":"codex","accountId":null}],"name":"fixture@market","marketplace":{"name":"market","source":"https://example.invalid/market.git"}});
    let preview = rpc(&app, "plugin.preview", request).await;
    assert!(
        preview["targets"][0]["error"].is_null(),
        "fake Claude preview failed: {}",
        preview["targets"][0]
    );
    assert_eq!(preview["targets"][0]["commands"][0][0], "plugin");
    let installed = rpc(
        &app,
        "plugin.install",
        json!({"previewId":preview["previewId"],"expectedRevision":1}),
    )
    .await;
    assert_eq!(installed["outcome"]["targets"][0]["status"], "applied");
    assert_eq!(
        installed["outcome"]["targets"][1]["status"],
        "unsupported-or-unavailable"
    );
    let listed = rpc(
        &app,
        "plugin.list",
        json!({"target":{"provider":"claude-code","accountId":null}}),
    )
    .await;
    assert_eq!(
        listed["targets"][0]["observed"]["plugins"][0]["name"],
        "fixture@market"
    );
    let disable = rpc(&app, "plugin.preview", json!({"action":"disable","targets":[{"provider":"claude-code","accountId":null}],"name":"fixture@market","marketplace":null})).await;
    let disabled = rpc(
        &app,
        "plugin.disable",
        json!({"previewId":disable["previewId"],"expectedRevision":2}),
    )
    .await;
    assert_eq!(disabled["outcome"]["targets"][0]["status"], "applied");
    let uninstall = rpc(&app, "plugin.preview", json!({"action":"uninstall","targets":[{"provider":"claude-code","accountId":null}],"name":"fixture@market","marketplace":null})).await;
    let uninstalled = rpc(
        &app,
        "plugin.uninstall",
        json!({"previewId":uninstall["previewId"],"expectedRevision":3}),
    )
    .await;
    assert_eq!(uninstalled["outcome"]["targets"][0]["status"], "applied");
    assert!(home.join(".claude/fake-plugin-state.json").is_file());
}

#[tokio::test]
async fn plugin_readback_failure_preserves_concurrent_native_config_for_recovery() {
    let temp = tempfile::tempdir().unwrap();
    let (app, home) = plugin_app(&temp);
    let config = home.join(".claude/settings.json");
    std::fs::create_dir_all(config.parent().unwrap()).unwrap();
    std::fs::write(&config, "{\"before\":true}").unwrap();
    let preview = rpc(&app, "plugin.preview", json!({"action":"install","targets":[{"provider":"claude-code","accountId":null}],"name":"ghost","marketplace":null})).await;
    let result = rpc(
        &app,
        "plugin.install",
        json!({"previewId":preview["previewId"],"expectedRevision":1}),
    )
    .await;
    assert_eq!(result["outcome"]["targets"][0]["status"], "recovery-needed");
    assert!(
        std::fs::read_to_string(config)
            .unwrap()
            .contains("external")
    );
}

#[tokio::test]
async fn failed_native_plugin_mutation_preserves_concurrent_config_and_blocks_followups() {
    let temp = tempfile::tempdir().unwrap();
    let (app, home) = plugin_app(&temp);
    let config = home.join(".claude/settings.json");
    std::fs::create_dir_all(config.parent().unwrap()).unwrap();
    std::fs::write(&config, "{\"before\":true}").unwrap();
    let preview = rpc(&app, "plugin.preview", json!({"action":"install","targets":[{"provider":"claude-code","accountId":null}],"name":"native-fail","marketplace":null})).await;
    let result = rpc(
        &app,
        "plugin.install",
        json!({"previewId":preview["previewId"],"expectedRevision":1}),
    )
    .await;
    let target = &result["outcome"]["targets"][0];
    assert_eq!(target["status"], "recovery-needed");
    assert!(target["observed"].is_object());
    assert!(
        std::fs::read_to_string(config)
            .unwrap()
            .contains("external")
    );
    rpc_error(
        &app,
        "plugin.install",
        json!({"previewId":preview["previewId"],"expectedRevision":2}),
        "LZ-EXTENSION-RECOVERY-REQUIRED",
    )
    .await;
}

#[tokio::test]
async fn skills_expand_native_profiles_and_pending_intents_block_mutation() {
    let temp = tempfile::tempdir().unwrap();
    let source = fixture_skill(&temp, "profile fixture");
    let (app, home) = test_app(&temp);
    let profile = temp.path().join("native-profile");
    let account_id = Uuid::new_v4();
    rpc(&app, "provider.accounts.put", json!({"expectedRevision":0,"spec":{"id":account_id,"provider":"codex","label":"Fixture profile","credentialKind":"native-profile","profileDirectory":profile,"credentialEnvironment":null,"baseUrl":null,"apiProtocol":null,"backendProvider":null,"models":[],"enabled":true}})).await;
    let staged = preview(&app, &source).await;
    rpc(&app, "skill.install", json!({"previewId":staged["previewId"], "names":["test-skill"], "providers":["codex"], "mode":"copy", "replace":false, "expectedRevision":1})).await;
    assert!(home.join(".codex/skills/test-skill/SKILL.md").is_file());
    assert!(profile.join("skills/test-skill/SKILL.md").is_file());

    let blocked = tempfile::tempdir().unwrap();
    let root = DataRoot::from_path(blocked.path().join("data"));
    root.ensure().unwrap();
    let store = Store::open_path(root.state_db()).unwrap();
    store
        .begin_extension_operation(1, &json!({"kind":"fixture-interrupted"}))
        .unwrap();
    let blocked_app = App::new_with_provider_environment(
        store,
        root,
        DiscoveryEnvironment::empty().with_config_home(blocked.path().join("home")),
    )
    .unwrap();
    rpc_error(
        &blocked_app,
        "skill.remove",
        json!({"name":"test-skill", "expectedRevision":1}),
        "LZ-EXTENSION-RECOVERY-REQUIRED",
    )
    .await;

    let invalid = tempfile::tempdir().unwrap();
    let (invalid_app, _) = test_app(&invalid);
    rpc_error(
        &invalid_app,
        "skill.source.preview",
        json!({"source":invalid.path().join("missing"),"sourceKind":"local"}),
        "LZ-EXTENSION-IO",
    )
    .await;
    let staging = invalid.path().join("data/extensions/staging");
    assert!(std::fs::read_dir(staging).unwrap().next().is_none());
}

// Skill adoption. Everything below runs in temporary homes: it moves real folders.

fn write_skill(dir: &Path, name: &str, body: &str) {
    std::fs::create_dir_all(dir).unwrap();
    std::fs::write(
        dir.join("SKILL.md"),
        format!("---\nname: {name}\ndescription: Fixture {name}\n---\n{body}\n"),
    )
    .unwrap();
}

fn plain(root: &Path, name: &str, body: &str) -> PathBuf {
    write_skill(&root.join(name), name, body);
    root.join(name)
}

fn touch(skill: &Path, seconds_ahead: u64) {
    std::fs::OpenOptions::new()
        .write(true)
        .open(skill.join("SKILL.md"))
        .unwrap()
        .set_modified(SystemTime::now() + Duration::from_secs(seconds_ahead))
        .unwrap();
}

async fn link(from: &Path, to: &Path) {
    std::fs::create_dir_all(from.parent().unwrap()).unwrap();
    create_junction(from, to).await.unwrap();
}

/// What a harness reads: every folder with a SKILL.md under its roots, following links.
fn visible(home: &Path) -> BTreeMap<&'static str, BTreeSet<String>> {
    fn walk(root: &Path, dir: &Path, depth: u32, found: &mut BTreeSet<String>) {
        if depth > 4 {
            return;
        }
        let Ok(entries) = std::fs::read_dir(dir) else {
            return;
        };
        for entry in entries.flatten() {
            let path = entry.path();
            if path.join("SKILL.md").is_file() {
                found.insert(
                    path.strip_prefix(root)
                        .unwrap()
                        .to_string_lossy()
                        .into_owned(),
                );
            } else if path.is_dir() {
                walk(root, &path, depth + 1, found);
            }
        }
    }
    let harnesses: [(&'static str, &[&str]); 4] = [
        ("codex", &[".codex/skills", ".agents/skills"]),
        ("claude-code", &[".claude/skills"]),
        (
            "opencode",
            &[
                ".config/opencode/skills",
                ".claude/skills",
                ".agents/skills",
            ],
        ),
        ("github-copilot", &[".copilot/skills", ".agents/skills"]),
    ];
    harnesses
        .into_iter()
        .map(|(name, roots)| {
            let mut found = BTreeSet::new();
            for root in roots {
                let base = home.join(root);
                let mut inside = BTreeSet::new();
                walk(&base, &base, 0, &mut inside);
                found.extend(inside.into_iter().map(|p| format!("{root}/{p}")));
            }
            (name, found)
        })
        .collect()
}

#[derive(Debug, PartialEq)]
enum Node {
    Dir,
    File(Vec<u8>),
    Junction(PathBuf),
}

/// Every path under `root` without following links, with file bytes and junction targets.
fn snapshot(root: &Path) -> BTreeMap<PathBuf, Node> {
    fn walk(dir: &Path, found: &mut BTreeMap<PathBuf, Node>) {
        for entry in std::fs::read_dir(dir).unwrap() {
            let path = entry.unwrap().path();
            let meta = std::fs::symlink_metadata(&path).unwrap();
            if is_link(&meta) {
                found.insert(
                    path.clone(),
                    Node::Junction(std::fs::read_link(&path).unwrap()),
                );
            } else if meta.is_dir() {
                found.insert(path.clone(), Node::Dir);
                walk(&path, found);
            } else {
                found.insert(path.clone(), Node::File(std::fs::read(&path).unwrap()));
            }
        }
    }
    let mut found = BTreeMap::new();
    walk(root, &mut found);
    found
}

fn is_junction_to(link: &Path, target: &Path) -> bool {
    std::fs::symlink_metadata(link).is_ok_and(|m| is_link(&m))
        && std::fs::canonicalize(link).unwrap() == std::fs::canonicalize(target).unwrap()
}

/// What 0.1.0's owner has: plain folders in `~/.agents/skills`, junctions to them from
/// `~/.claude/skills`, a few names with several real copies, and folders adoption must leave alone.
async fn real_world(home: &Path, scratch: &Path) {
    let agents = home.join(".agents/skills");
    let claude = home.join(".claude/skills");
    for name in ["alpha", "beta", "gamma"] {
        plain(&agents, name, name);
    }
    link(&claude.join("alpha"), &agents.join("alpha")).await;
    link(&claude.join("beta"), &agents.join("beta")).await;
    plain(&claude, "delta", "same content");
    plain(&agents, "delta", "same content");
    touch(&plain(&claude, "epsilon", "old body"), 0);
    touch(&plain(&agents, "epsilon", "new body"), 3600);
    plain(&home.join(".codex/skills/.system"), "builtin", "codex");
    write_skill(&claude.join("synced/abc123"), "synced-one", "claude");
    plain(&claude.join(".trash"), "trashed", "deleted");
    plain(&scratch.join("repo/skills"), "inner", "collection");
    link(&agents.join("superpowers"), &scratch.join("repo")).await;
    plain(&scratch.join("dev"), "outside", "elsewhere");
    link(&claude.join("outside"), &scratch.join("dev/outside")).await;
    let linked = plain(&agents, "linked", "has a link inside");
    std::fs::create_dir_all(scratch.join("res")).unwrap();
    link(&linked.join("resources"), &scratch.join("res")).await;
}

/// The items `lazooctl skill adopt --all` builds: the most recently changed copy of each name.
fn adopt_items(list: &Value) -> Vec<Value> {
    let mut best: BTreeMap<String, (String, String, String)> = BTreeMap::new();
    let mut seen: BTreeMap<String, BTreeSet<String>> = BTreeMap::new();
    for entry in list["inventory"].as_array().unwrap() {
        if entry["adoptable"] != true {
            continue;
        }
        let name = entry["name"].as_str().unwrap().to_owned();
        let candidate = (
            entry["modifiedAt"].as_str().unwrap().to_owned(),
            entry["canonicalPath"].as_str().unwrap().to_owned(),
            entry["checksum"].as_str().unwrap().to_owned(),
        );
        seen.entry(name.clone())
            .or_default()
            .insert(candidate.2.clone());
        if best.get(&name).is_none_or(|old| candidate > *old) {
            best.insert(name, candidate);
        }
    }
    best.into_iter()
        .map(|(name, (_, path, checksum))| {
            json!({"seen":seen[&name],"name":name,"path":path,"checksum":checksum})
        })
        .collect()
}

fn entries<'a>(list: &'a Value, name: &str) -> Vec<&'a Value> {
    list["inventory"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|e| e["name"] == name)
        .collect()
}

fn backup_dirs(parent: &Path) -> Vec<PathBuf> {
    std::fs::read_dir(parent)
        .map(|items| {
            items
                .flatten()
                .map(|e| e.path())
                .filter(|p| {
                    p.file_name()
                        .unwrap()
                        .to_string_lossy()
                        .starts_with(".lazoo-extension-backup-")
                })
                .collect()
        })
        .unwrap_or_default()
}

#[tokio::test]
async fn inventory_marks_what_can_be_adopted_where_it_came_from_and_real_duplicates() {
    let temp = tempfile::tempdir().unwrap();
    let (app, home) = test_app(&temp);
    real_world(&home, &temp.path().join("scratch")).await;
    let list = rpc(&app, "skill.list", json!({})).await;

    let flags = |name: &str| -> Vec<(String, bool, String)> {
        entries(&list, name)
            .iter()
            .map(|e| {
                (
                    e["kind"].as_str().unwrap().to_owned(),
                    e["adoptable"].as_bool().unwrap(),
                    e["origin"].as_str().unwrap().to_owned(),
                )
            })
            .collect()
    };
    // `all` passes on an empty list, so each fixture has to be listed first.
    for name in [
        "alpha",
        "beta",
        "gamma",
        "delta",
        "epsilon",
        "builtin",
        "synced-one",
        "inner",
        "outside",
        "linked",
    ] {
        assert!(!flags(name).is_empty(), "{name} is listed");
    }
    for name in ["alpha", "beta", "gamma", "delta", "epsilon"] {
        assert!(
            flags(name)
                .iter()
                .all(|(_, adoptable, origin)| *adoptable && origin == "personal"),
            "{name}"
        );
    }
    assert!(
        flags("alpha").iter().any(|(kind, ..)| kind == "link"),
        "a junction to a real folder is adoptable too"
    );
    assert!(
        flags("builtin")
            .iter()
            .all(|(_, a, origin)| !a && origin == "harness")
    );
    assert!(
        flags("synced-one")
            .iter()
            .all(|(_, a, origin)| !a && origin == "synced")
    );
    assert!(
        flags("inner")
            .iter()
            .all(|(_, a, origin)| !a && origin == "collection")
    );
    assert!(
        flags("outside")
            .iter()
            .all(|(kind, a, _)| kind == "link" && !a),
        "its target is outside every skill root"
    );
    assert!(flags("trashed").is_empty(), ".trash is not scanned");
    let linked = entries(&list, "linked");
    assert!(linked.iter().all(|e| e["adoptable"] == false
        && e["checksum"].is_null()
        && !e["problems"].as_array().unwrap().is_empty()));
    // One harness sees epsilon at two folders; alpha is one folder reached twice.
    let duplicate = |name: &str, provider: &str| {
        entries(&list, name)
            .iter()
            .any(|e| e["provider"] == provider && e["duplicate"] == true)
    };
    assert!(duplicate("epsilon", "opencode") && duplicate("delta", "opencode"));
    assert!(!duplicate("alpha", "opencode") && !duplicate("alpha", "codex"));
    assert!(!duplicate("epsilon", "claude-code"));
    assert!(
        entries(&list, "epsilon")
            .iter()
            .all(|e| e["modifiedAt"].is_string())
    );
}

#[allow(clippy::too_many_lines)] // One end-to-end story: list, adopt, compare, adopt again.
#[tokio::test]
async fn adoption_moves_the_real_world_shape_without_changing_what_any_harness_sees() {
    let temp = tempfile::tempdir().unwrap();
    let (app, home) = test_app(&temp);
    let scratch = temp.path().join("scratch");
    real_world(&home, &scratch).await;
    let list = rpc(&app, "skill.list", json!({})).await;
    let before_visible = visible(&home);
    let items = adopt_items(&list);
    assert_eq!(items.len(), 5);
    let adopted = rpc(
        &app,
        "skill.adopt",
        json!({"items":items,"expectedRevision":list["revision"]}),
    )
    .await;
    assert_eq!(adopted["outcome"]["method"], "skill.adopt");
    assert_eq!(adopted["outcome"]["status"], "applied", "{adopted}");
    assert_eq!(adopted["revision"], 2);
    let library = temp.path().join("data/extensions/library");

    let names: Vec<_> = adopted["library"]
        .as_array()
        .unwrap()
        .iter()
        .map(|s| s["name"].as_str().unwrap())
        .collect();
    assert_eq!(names, ["alpha", "beta", "delta", "epsilon", "gamma"]);
    assert_eq!(adopted["library"][0]["source"]["sourceKind"], "local");
    assert!(
        adopted["library"][0]["source"]["source"]
            .as_str()
            .unwrap()
            .replace('/', "\\")
            .ends_with(r".agents\skills\alpha")
    );
    let agents = home.join(".agents/skills");
    let claude = home.join(".claude/skills");
    let locations = [
        (&agents, "alpha"),
        (&claude, "alpha"),
        (&agents, "beta"),
        (&claude, "beta"),
        (&agents, "gamma"),
        (&agents, "delta"),
        (&claude, "delta"),
        (&agents, "epsilon"),
        (&claude, "epsilon"),
    ];
    for (root, name) in locations {
        assert!(
            is_junction_to(&root.join(name), &library.join(name)),
            "{name} in {root:?}"
        );
    }
    let exposures = adopted["exposures"].as_array().unwrap();
    assert_eq!(exposures.len(), locations.len());
    for exposure in exposures {
        assert_eq!(exposure["mode"], "link");
        assert_eq!(exposure["shared"], true, "{exposure}");
        let in_agents = exposure["path"].as_str().unwrap().contains(".agents");
        assert_eq!(
            exposure["target"]["provider"],
            if in_agents { "codex" } else { "claude-code" }
        );
    }
    assert!(
        std::fs::read_to_string(library.join("epsilon/SKILL.md"))
            .unwrap()
            .contains("new body")
    );

    let kept = adopted["outcome"]["keptBackups"].as_array().unwrap();
    assert_eq!(
        kept.len(),
        1,
        "only the older, different epsilon is kept: {kept:?}"
    );
    let kept = PathBuf::from(kept[0].as_str().unwrap());
    assert!(
        std::fs::read_to_string(kept.join("SKILL.md"))
            .unwrap()
            .contains("old body")
    );
    assert_eq!(
        backup_dirs(&home.join(".claude")),
        [kept.parent().unwrap().to_path_buf()]
    );
    assert_eq!(
        std::fs::read_dir(kept.parent().unwrap()).unwrap().count(),
        1
    );
    assert!(
        backup_dirs(agents.parent().unwrap()).is_empty(),
        "nothing redundant is left behind"
    );

    assert_eq!(
        visible(&home),
        before_visible,
        "every harness still sees every skill"
    );
    assert!(is_link(
        &std::fs::symlink_metadata(claude.join("outside")).unwrap()
    ));
    assert!(!is_link(
        &std::fs::symlink_metadata(agents.join("linked")).unwrap()
    ));
    assert!(claude.join(".trash/trashed/SKILL.md").is_file());

    let after = rpc(&app, "skill.list", json!({})).await;
    assert!(
        after["inventory"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|e| e["name"] == "alpha")
            .all(|e| e["managed"] == true && e["adoptable"] == false)
    );
    assert!(adopt_items(&after).is_empty(), "nothing is left to adopt");
    let settled = (snapshot(&home), snapshot(&scratch));
    rpc_error(
        &app,
        "skill.adopt",
        json!({"items":items,"expectedRevision":2}),
        "LZ-EXTENSION-DRIFT",
    )
    .await;
    assert_eq!(
        (snapshot(&home), snapshot(&scratch)),
        settled,
        "a second adoption changes nothing"
    );
}

#[tokio::test]
async fn adoption_refuses_drift_and_malformed_requests_before_changing_anything() {
    let temp = tempfile::tempdir().unwrap();
    let (app, home) = test_app(&temp);
    let scratch = temp.path().join("scratch");
    real_world(&home, &scratch).await;
    let list = rpc(&app, "skill.list", json!({})).await;
    let items = adopt_items(&list);
    let settled = (snapshot(&home), snapshot(&scratch));
    let revision = list["revision"].clone();

    std::fs::write(
        home.join(".agents/skills/gamma/SKILL.md"),
        "---\nname: gamma\ndescription: Fixture gamma\n---\nedited after listing\n",
    )
    .unwrap();
    let edited = (snapshot(&home), snapshot(&scratch));
    rpc_error(
        &app,
        "skill.adopt",
        json!({"items":items,"expectedRevision":revision}),
        "LZ-EXTENSION-DRIFT",
    )
    .await;
    assert_eq!((snapshot(&home), snapshot(&scratch)), edited);
    assert_ne!(edited, settled);

    let fresh = rpc(&app, "skill.list", json!({})).await;
    let items = adopt_items(&fresh);
    let wrong_path = json!([{"name":"alpha","path":home.join(".agents/skills/nowhere"),"checksum":items[0]["checksum"]}]);
    rpc_error(
        &app,
        "skill.adopt",
        json!({"items":wrong_path,"expectedRevision":revision}),
        "LZ-EXTENSION-DRIFT",
    )
    .await;
    // Not adoptable: a harness built-in, a skill with a link inside, a junction out of the roots.
    for name in ["builtin", "linked", "outside", "inner"] {
        let entry = entries(&fresh, name)[0];
        let bad = json!([{"name":name,"path":entry["canonicalPath"],"checksum":entry["checksum"].as_str().unwrap_or("0")}]);
        rpc_error(
            &app,
            "skill.adopt",
            json!({"items":bad,"expectedRevision":revision}),
            "LZ-EXTENSION-DRIFT",
        )
        .await;
    }
    rpc_error(
        &app,
        "skill.adopt",
        json!({"items":items,"expectedRevision":0}),
        "LZ-EXTENSION-STALE",
    )
    .await;
    rpc_error(
        &app,
        "skill.adopt",
        json!({"items":[],"expectedRevision":revision}),
        "LZ-INVALID-PARAMS",
    )
    .await;
    let twice = json!([items[0], items[0]]);
    rpc_error(
        &app,
        "skill.adopt",
        json!({"items":twice,"expectedRevision":revision}),
        "LZ-INVALID-PARAMS",
    )
    .await;
    let many: Vec<_> = (0..257)
        .map(|i| json!({"name":format!("skill-{i}"),"path":"C:/x","checksum":"0"}))
        .collect();
    rpc_error(
        &app,
        "skill.adopt",
        json!({"items":many,"expectedRevision":revision}),
        "LZ-INVALID-PARAMS",
    )
    .await;
    let unportable = json!([{"name":"Not Portable","path":"C:/x","checksum":"0"}]);
    rpc_error(
        &app,
        "skill.adopt",
        json!({"items":unportable,"expectedRevision":revision}),
        "LZ-INVALID-PARAMS",
    )
    .await;
    assert_eq!((snapshot(&home), snapshot(&scratch)), edited);
    assert_eq!(
        rpc(&app, "skill.list", json!({})).await["revision"],
        revision
    );
}

#[tokio::test]
async fn adoption_failing_midway_restores_every_folder_and_junction_exactly() {
    use std::os::windows::fs::OpenOptionsExt;
    let temp = tempfile::tempdir().unwrap();
    let (app, home) = test_app(&temp);
    let scratch = temp.path().join("scratch");
    real_world(&home, &scratch).await;
    // zeta sorts last: every other skill is already moved when another program's open file stops it.
    let zeta = plain(&home.join(".agents/skills"), "zeta", "in use");
    link(&home.join(".claude/skills/zeta"), &zeta).await;
    let list = rpc(&app, "skill.list", json!({})).await;
    let items = adopt_items(&list);
    assert_eq!(items.last().unwrap()["name"], "zeta");
    let open = std::fs::OpenOptions::new()
        .read(true)
        .share_mode(1)
        .open(zeta.join("SKILL.md"))
        .unwrap();
    let settled = (snapshot(&home), snapshot(&scratch));
    let before_visible = visible(&home);
    let result = rpc(
        &app,
        "skill.adopt",
        json!({"items":items,"expectedRevision":list["revision"]}),
    )
    .await;
    assert_eq!(result["outcome"]["status"], "rolled-back", "{result}");
    assert_eq!(result["outcome"]["error"]["code"], "LZ-EXTENSION-IO");
    assert_eq!(
        (snapshot(&home), snapshot(&scratch)),
        settled,
        "byte for byte, junction targets and backup folders included"
    );
    assert_eq!(visible(&home), before_visible);
    assert!(result["library"].as_array().unwrap().is_empty());
    assert!(result["exposures"].as_array().unwrap().is_empty());
    assert!(!temp.path().join("data/extensions/library/alpha").exists());
    assert_eq!(result["revision"], 2, "the failed attempt is recorded");
    drop(open);
    let retry = rpc(
        &app,
        "skill.adopt",
        json!({"items":items,"expectedRevision":2}),
    )
    .await;
    assert_eq!(retry["outcome"]["status"], "applied", "{retry}");
}

#[tokio::test]
async fn adopted_skills_expose_unexpose_update_and_remove_like_any_other() {
    let temp = tempfile::tempdir().unwrap();
    let (app, home) = test_app(&temp);
    let agents = home.join(".agents/skills");
    let claude = home.join(".claude/skills");
    plain(&agents, "alpha", "first");
    link(&claude.join("alpha"), &agents.join("alpha")).await;
    let list = rpc(&app, "skill.list", json!({})).await;
    let adopted = rpc(
        &app,
        "skill.adopt",
        json!({"items":adopt_items(&list),"expectedRevision":1}),
    )
    .await;
    assert_eq!(adopted["outcome"]["status"], "applied", "{adopted}");
    let library = temp.path().join("data/extensions/library/alpha");

    // Harnesses that already read a linked folder have nothing to add: no second copy appears.
    let exposed = rpc(&app, "skill.expose", json!({"name":"alpha","providers":["github-copilot","codex","opencode"],"mode":"link","expectedRevision":2})).await;
    assert_eq!(exposed["outcome"]["status"], "applied");
    assert_eq!(exposed["exposures"].as_array().unwrap().len(), 2);
    for private in [
        ".copilot/skills/alpha",
        ".codex/skills/alpha",
        ".config/opencode/skills/alpha",
    ] {
        assert!(!home.join(private).exists(), "{private}");
    }
    // A harness with no way to see it gets its own link, which is not shared.
    let own = rpc(
        &app,
        "skill.expose",
        json!({"name":"alpha","providers":["antigravity"],"mode":"link","expectedRevision":3}),
    )
    .await;
    let antigravity = home.join(".gemini/config/skills/alpha");
    assert!(is_junction_to(&antigravity, &library));
    assert!(
        own["exposures"]
            .as_array()
            .unwrap()
            .iter()
            .any(|e| e["target"]["provider"] == "antigravity" && e["shared"] == false)
    );
    rpc(
        &app,
        "skill.unexpose",
        json!({"name":"alpha","providers":["antigravity"],"expectedRevision":4}),
    )
    .await;
    assert!(!antigravity.exists());

    // There is nothing to update an adopted skill from.
    let refused = response(&app, "skill.update.preview", json!({"name":"alpha"}))
        .await
        .error
        .unwrap();
    assert_eq!(refused.code, "LZ-SKILL-NO-SOURCE");
    assert_eq!(
        refused.message,
        "This skill was brought in from this computer, so there is no source to update it from."
    );

    // Removing the shared link of one harness is explicit: Claude's folder is read by OpenCode too.
    let unexposed = rpc(
        &app,
        "skill.unexpose",
        json!({"name":"alpha","providers":["claude-code"],"expectedRevision":5}),
    )
    .await;
    assert_eq!(unexposed["exposures"].as_array().unwrap().len(), 1);
    assert!(!claude.join("alpha").exists());
    assert!(is_junction_to(&agents.join("alpha"), &library));

    // Installing from a real source refreshes the library and every link to it.
    let source = temp.path().join("source");
    write_skill(&source, "alpha", "second");
    let staged = preview(&app, &source).await;
    let installed = rpc(&app, "skill.install", json!({"previewId":staged["previewId"],"names":["alpha"],"providers":[],"mode":"link","replace":true,"expectedRevision":6})).await;
    assert_eq!(installed["outcome"]["status"], "applied", "{installed}");
    assert!(
        std::fs::read_to_string(agents.join("alpha/SKILL.md"))
            .unwrap()
            .contains("second")
    );
    assert!(installed["library"][0].get("adopted").is_none());
    write_skill(&source, "alpha", "third");
    let update = rpc(&app, "skill.update.preview", json!({"name":"alpha"})).await;
    let updated = rpc(&app, "skill.update", json!({"previewId":update["previewId"],"names":["alpha"],"providers":["codex"],"mode":"link","replace":true,"expectedRevision":7})).await;
    assert_eq!(updated["outcome"]["status"], "applied", "{updated}");
    assert!(
        std::fs::read_to_string(agents.join("alpha/SKILL.md"))
            .unwrap()
            .contains("third")
    );
    assert!(!home.join(".codex/skills/alpha").exists());

    let removed = rpc(
        &app,
        "skill.remove",
        json!({"name":"alpha","expectedRevision":8}),
    )
    .await;
    assert_eq!(removed["outcome"]["status"], "applied", "{removed}");
    assert!(!agents.join("alpha").exists() && !library.exists());
}

#[tokio::test]
async fn adoption_refuses_a_differing_copy_the_caller_did_not_list() {
    let temp = tempfile::tempdir().unwrap();
    let (app, home) = test_app(&temp);
    real_world(&home, &temp.path().join("scratch")).await;
    let list = rpc(&app, "skill.list", json!({})).await;
    // Epsilon has two different copies: the one to be set aside has to be named as seen.
    let mut unseen = adopt_items(&list)
        .into_iter()
        .find(|item| item["name"] == "epsilon")
        .unwrap();
    unseen["seen"] = json!([]);
    let before = snapshot(&home);
    rpc_error(
        &app,
        "skill.adopt",
        json!({"items":[unseen],"expectedRevision":list["revision"]}),
        "LZ-EXTENSION-DRIFT",
    )
    .await;
    assert_eq!(snapshot(&home), before);
}

#[tokio::test]
async fn adoption_repoints_a_chain_of_junctions_from_the_outside_in() {
    let temp = tempfile::tempdir().unwrap();
    let (app, home) = test_app(&temp);
    // `.agents` sorts before `.claude`, which leads through it to the real folder.
    let real = plain(&home.join(".codex/skills"), "chain", "body");
    let middle = home.join(".agents/skills/chain");
    let outer = home.join(".claude/skills/chain");
    link(&middle, &real).await;
    // Lazoo's own guarded helper refuses to link to a link; harness folders hold such chains anyway.
    std::fs::create_dir_all(outer.parent().unwrap()).unwrap();
    lazoo_runtime::create_junction(&outer, &middle).unwrap();
    let list = rpc(&app, "skill.list", json!({})).await;
    let adopted = rpc(
        &app,
        "skill.adopt",
        json!({"items":adopt_items(&list),"expectedRevision":1}),
    )
    .await;
    assert_eq!(adopted["outcome"]["status"], "applied", "{adopted}");
    let library = temp.path().join("data/extensions/library/chain");
    for place in [&real, &middle, &outer] {
        assert_eq!(
            std::fs::read_link(place).unwrap(),
            library,
            "{}",
            place.display()
        );
    }
}

#[tokio::test]
async fn a_shared_link_that_has_gone_no_longer_stands_in_for_a_harness() {
    let temp = tempfile::tempdir().unwrap();
    let (app, home) = test_app(&temp);
    let agents = home.join(".agents/skills");
    plain(&agents, "alpha", "first");
    let list = rpc(&app, "skill.list", json!({})).await;
    rpc(
        &app,
        "skill.adopt",
        json!({"items":adopt_items(&list),"expectedRevision":1}),
    )
    .await;
    // Codex reads `.agents/skills`, so a link there is all it needs, while the link exists.
    std::fs::remove_dir(agents.join("alpha")).unwrap();
    let exposed = rpc(
        &app,
        "skill.expose",
        json!({"name":"alpha","providers":["codex"],"mode":"link","expectedRevision":2}),
    )
    .await;
    assert_eq!(exposed["outcome"]["status"], "applied", "{exposed}");
    assert!(is_junction_to(
        &home.join(".codex/skills/alpha"),
        &temp.path().join("data/extensions/library/alpha")
    ));
}

#[tokio::test]
async fn adoption_links_to_identical_library_content_and_refuses_different_content() {
    let temp = tempfile::tempdir().unwrap();
    let (app, home) = test_app(&temp);
    let source = temp.path().join("source");
    write_skill(&source, "alpha", "held");
    let staged = preview(&app, &source).await;
    rpc(&app, "skill.install", json!({"previewId":staged["previewId"],"names":["alpha"],"providers":[],"mode":"link","replace":false,"expectedRevision":1})).await;
    let agents = home.join(".agents/skills");
    let library = temp.path().join("data/extensions/library/alpha");

    plain(&agents, "alpha", "different");
    plain(&agents, "beta", "unrelated");
    let list = rpc(&app, "skill.list", json!({})).await;
    // It is not offered, so it cannot sink a batch that brings in everything else.
    let alpha = entries(&list, "alpha")[0];
    assert_eq!(alpha["adoptable"], false);
    assert_eq!(
        alpha["problems"][0],
        "a different version of this skill is already in the library"
    );
    let offered: Vec<_> = adopt_items(&list)
        .iter()
        .map(|item| item["name"].clone())
        .collect();
    assert_eq!(offered, ["beta"]);
    rpc_error(
        &app,
        "skill.adopt",
        json!({"items":[{"name":"alpha","path":alpha["canonicalPath"],"checksum":alpha["checksum"]}],"expectedRevision":2}),
        "LZ-SKILL-CONFLICT",
    )
    .await;
    assert!(!is_link(
        &std::fs::symlink_metadata(agents.join("alpha")).unwrap()
    ));
    std::fs::remove_dir_all(agents.join("beta")).unwrap();

    plain(&agents, "alpha", "held");
    let list = rpc(&app, "skill.list", json!({})).await;
    let adopted = rpc(
        &app,
        "skill.adopt",
        json!({"items":adopt_items(&list),"expectedRevision":2}),
    )
    .await;
    assert_eq!(adopted["outcome"]["status"], "applied", "{adopted}");
    assert!(is_junction_to(&agents.join("alpha"), &library));
    assert_eq!(
        adopted["library"][0]["revision"], 1,
        "the library copy was not replaced"
    );
    assert!(adopted["library"][0].get("adopted").is_none());
}

#[tokio::test]
async fn unexpose_by_path_removes_only_that_link() {
    let temp = tempfile::tempdir().unwrap();
    let (app, home) = test_app(&temp);
    // Codex reads both folders and is recorded as the owner of both links.
    let (agents, codex) = (home.join(".agents/skills"), home.join(".codex/skills"));
    for root in [&agents, &codex] {
        plain(root, "alpha", "same");
    }
    let list = rpc(&app, "skill.list", json!({})).await;
    rpc(
        &app,
        "skill.adopt",
        json!({"items":adopt_items(&list),"expectedRevision":1}),
    )
    .await;
    let gone = json!({"name":"alpha","paths":[agents.join("alpha")],"expectedRevision":2});
    let done = rpc(&app, "skill.unexpose", gone.clone()).await;
    assert_eq!(done["outcome"]["status"], "applied", "{done}");
    assert!(!agents.join("alpha").exists());
    assert!(codex.join("alpha/SKILL.md").is_file());
    for (bad, revision) in [(gone, 3), (json!({"name":"alpha"}), 3)] {
        let mut bad = bad;
        bad["expectedRevision"] = json!(revision);
        rpc_error(&app, "skill.unexpose", bad, "LZ-INVALID-PARAMS").await;
    }
}

#[tokio::test]
async fn stored_0_1_0_exposures_without_the_shared_flag_load_and_gain_it() {
    let temp = tempfile::tempdir().unwrap();
    let home = temp.path().join("home");
    let root = DataRoot::from_path(temp.path().join("data"));
    root.ensure().unwrap();
    let store = Store::open_path(root.state_db()).unwrap();
    let exposure = home.join(".claude/skills/old-skill");
    let state = json!({
        "library": [{"name":"old-skill","description":"d","relativePath":"","fileCount":1,"bytes":1,"checksum":"c","problems":[],"source":{"source":"x","sourceKind":"local","gitRef":null},"resolvedRevision":null,"revision":1}],
        "exposures": [{"name":"old-skill","target":{"provider":"claude-code","accountId":null},"path":exposure,"mode":"link","checksum":"c","libraryPath":"C:/library/old-skill"}],
    });
    store
        .begin_extension_operation(1, &json!({"kind":"fixture"}))
        .unwrap();
    store
        .finish_extension_operation(1, &state, &json!({}), false)
        .unwrap();
    let app = App::new_with_provider_environment(
        store,
        root,
        DiscoveryEnvironment::empty().with_config_home(&home),
    )
    .unwrap();
    let list = rpc(&app, "skill.list", json!({})).await;
    assert_eq!(list["library"][0]["name"], "old-skill");
    assert_eq!(
        list["exposures"][0]["shared"], true,
        "OpenCode reads ~/.claude/skills too"
    );
}
