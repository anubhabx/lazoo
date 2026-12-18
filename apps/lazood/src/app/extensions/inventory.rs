use super::super::App;
use chrono::{DateTime, SecondsFormat, Utc};
use lazoo_protocol::RpcError;
use lazoo_providers::extensions::{
    ExposureMode, HarnessHome, SkillInfo, SkillLibrary, check_ancestors, is_link, read_bounded,
    read_tree, skill_info,
};
use serde_json::{Value, json};
use std::{
    collections::{BTreeMap, BTreeSet},
    fs,
    path::{Path, PathBuf},
    time::SystemTime,
};

/// Adopting it would need a choice between two versions, so it is left where it is.
const LIBRARY_DIFFERS: &str = "a different version of this skill is already in the library";

impl App {
    pub(super) fn skill_list(&self) -> Result<Value, RpcError> {
        let (state, library) = self.extension_library()?;
        let homes = self.extension_homes()?;
        let (inventory, problems) = inventory(&homes, &library);
        Ok(
            json!({"revision":state.revision,"library":library.library,"exposures":library.exposures,"inventory":inventory,"problems":problems,"pending":state.pending,"targets":homes.iter().map(|h|json!({"target":h.target,"skillRoots":h.skill_roots,"exposureDirectory":h.skill_roots.first(),"compatibility":if h.skill_roots.is_empty(){"Unsupported"}else{"Native"},"limitations":if h.target.provider==lazoo_providers::ProviderKind::Antigravity{vec!["global root inferred from documented config location; installed CLI has no read-only skill listing"]}else{vec![]}})).collect::<Vec<_>>() }),
        )
    }
}

/// One skill folder as read from disk. Many entries can lead to one folder.
#[derive(Clone)]
struct Folder {
    info: SkillInfo,
    complete: bool,
    modified: Option<String>,
}

struct Scan<'a> {
    library: &'a SkillLibrary,
    /// Canonical skill roots of every harness: only folders directly in one can be adopted.
    roots: BTreeSet<PathBuf>,
    /// Each canonical folder is read and hashed once per scan, however many places lead to it.
    folders: BTreeMap<PathBuf, Folder>,
    safe_parents: BTreeMap<PathBuf, bool>,
    hashed: usize,
}

impl Scan<'_> {
    fn folder(&mut self, canonical: &Path) -> Result<Folder, String> {
        if let Some(found) = self.folders.get(canonical) {
            return Ok(found.clone());
        }
        // Native skills can contain linked resources. Still show their metadata
        // when a complete, ownership-safe content hash cannot be computed.
        self.hashed += 1;
        let (tree, content_problem) = match read_tree(canonical) {
            Ok(tree) => (tree, None),
            Err(error) => {
                let metadata = read_bounded(&canonical.join("SKILL.md"), 8 * 1024 * 1024)
                    .map_err(|e| e.to_string())?;
                (
                    [(PathBuf::from("SKILL.md"), metadata)]
                        .into_iter()
                        .collect(),
                    Some(error.to_string()),
                )
            }
        };
        let mut info = skill_info(PathBuf::new(), &tree);
        let complete = content_problem.is_none();
        if let Some(problem) = content_problem {
            info.problems.push(problem);
        }
        let folder = Folder {
            info,
            complete,
            modified: complete
                .then(|| latest_modified(canonical))
                .flatten()
                // Fixed width, so that text order is time order; two copies saved in one second differ.
                .map(|time| {
                    DateTime::<Utc>::from(time).to_rfc3339_opts(SecondsFormat::Millis, true)
                }),
        };
        self.folders.insert(canonical.to_path_buf(), folder.clone());
        Ok(folder)
    }

    /// A skill behind a link cannot be replaced: every change refuses a reparse point on the way.
    fn parent_is_plain(&mut self, path: &Path) -> bool {
        let Some(parent) = path.parent() else {
            return false;
        };
        *self
            .safe_parents
            .entry(parent.to_path_buf())
            .or_insert_with(|| check_ancestors(parent).is_ok())
    }
}

/// The newest file time in a folder whose tree was already read without links.
fn latest_modified(root: &Path) -> Option<SystemTime> {
    let mut newest = None;
    let mut pending = vec![root.to_path_buf()];
    let mut seen = 0;
    while let Some(dir) = pending.pop() {
        for entry in fs::read_dir(dir).ok()? {
            let entry = entry.ok()?;
            seen += 1;
            if seen > 4096 {
                return newest;
            }
            let meta = entry.metadata().ok()?;
            if meta.is_dir() {
                pending.push(entry.path());
            } else if let Ok(time) = meta.modified() {
                newest = newest.max(Some(time));
            }
        }
    }
    newest
}

pub(super) fn inventory(homes: &[HarnessHome], library: &SkillLibrary) -> (Vec<Value>, Vec<Value>) {
    let (result, problems, _) = inventory_counted(homes, library);
    (result, problems)
}

fn inventory_counted(
    homes: &[HarnessHome],
    library: &SkillLibrary,
) -> (Vec<Value>, Vec<Value>, usize) {
    let mut result = Vec::new();
    let mut problems = Vec::new();
    let mut context = Scan {
        library,
        roots: homes
            .iter()
            .flat_map(|home| &home.skill_roots)
            .filter_map(|root| fs::canonicalize(root).ok())
            .collect(),
        folders: BTreeMap::new(),
        safe_parents: BTreeMap::new(),
        hashed: 0,
    };
    for home in homes {
        for root in &home.skill_roots {
            if !root.exists() {
                continue;
            }
            let mut visited = BTreeSet::new();
            let mut count = 0;
            scan(
                root,
                root,
                home,
                0,
                &mut context,
                &mut visited,
                &mut count,
                &mut result,
                &mut problems,
            );
        }
    }
    relate(&mut result);
    (result, problems, context.hashed)
}

/// `duplicate`: one harness sees one name at two different folders.
/// `alsoVisibleTo`: other harnesses that reach the same folder.
fn relate(result: &mut [Value]) {
    let text = |item: &Value, key: &str| item[key].to_string();
    let mut folders_by_name: BTreeMap<(String, String), BTreeSet<String>> = BTreeMap::new();
    let mut entries_by_folder: BTreeMap<String, Vec<usize>> = BTreeMap::new();
    for (index, item) in result.iter().enumerate() {
        folders_by_name
            .entry((text(item, "target"), text(item, "name")))
            .or_default()
            .insert(text(item, "canonicalPath"));
        entries_by_folder
            .entry(text(item, "canonicalPath"))
            .or_default()
            .push(index);
    }
    for index in 0..result.len() {
        let duplicate =
            folders_by_name[&(text(&result[index], "target"), text(&result[index], "name"))].len()
                > 1;
        let also: Vec<_> = entries_by_folder[&text(&result[index], "canonicalPath")]
            .iter()
            .filter(|other| result[**other]["provider"] != result[index]["provider"])
            .map(|other| result[*other]["target"].clone())
            .collect();
        result[index]["duplicate"] = json!(duplicate);
        result[index]["alsoVisibleTo"] = json!(also);
    }
}

/// Where a skill folder sits relative to its skill root.
fn origin_of(relative: &Path) -> &'static str {
    let mut parts = relative.components();
    let first = parts.next().map(|part| part.as_os_str().to_string_lossy());
    match (first.as_deref(), parts.next()) {
        (_, None) => "personal",
        (Some(".system"), _) => "harness",
        (Some("synced"), _) => "synced",
        _ => "collection",
    }
}

#[allow(clippy::too_many_arguments)]
fn scan(
    path: &Path,
    root: &Path,
    home: &HarnessHome,
    depth: u32,
    context: &mut Scan,
    visited: &mut BTreeSet<PathBuf>,
    count: &mut usize,
    result: &mut Vec<Value>,
    problems: &mut Vec<Value>,
) {
    *count += 1;
    if *count > 4096 || depth > 6 {
        problems.push(json!({"target":home.target,"path":path,"reason":"inventory scan limit"}));
        return;
    }
    let scanned = (|| -> Result<(), String> {
        let canonical = fs::canonicalize(path).map_err(|_| "unreadable directory")?;
        if !visited.insert(canonical.clone()) {
            return Ok(());
        }
        if path.join("SKILL.md").is_file() {
            let folder = context.folder(&canonical)?;
            let managed = context.library.exposures.iter().find(|e| e.path == path);
            let link = fs::symlink_metadata(path).is_ok_and(|m| is_link(&m));
            let kind = if link {
                "link"
            } else if managed.is_some_and(|e| e.mode == ExposureMode::Copy) {
                "copy"
            } else {
                "real-dir"
            };
            let origin = origin_of(path.strip_prefix(root).unwrap_or(path));
            let mut entry_problems = folder.info.problems.clone();
            let mut adoptable = origin == "personal" && managed.is_none() && folder.complete;
            if adoptable {
                let named = |p: &Path| {
                    p.file_name()
                        .is_some_and(|n| n.to_string_lossy() == folder.info.name)
                };
                if !named(path) {
                    entry_problems.push("folder name differs from the skill name".into());
                }
                if !context.parent_is_plain(path) {
                    entry_problems.push("skill folder sits behind a link".into());
                }
                if context.library.library.iter().any(|s| {
                    s.info.name == folder.info.name && s.info.checksum != folder.info.checksum
                }) {
                    entry_problems.push(LIBRARY_DIFFERS.into());
                }
                // A junction only counts when it leads to a real folder in a personal root.
                adoptable = entry_problems.is_empty()
                    && named(&canonical)
                    && canonical
                        .parent()
                        .is_some_and(|parent| context.roots.contains(parent));
            }
            result.push(json!({"provider":home.target.provider,"target":home.target,"name":folder.info.name,"description":folder.info.description,"path":path,"canonicalPath":canonical,"kind":kind,"managed":managed.is_some(),"checksum":folder.complete.then_some(&folder.info.checksum),"fileCount":folder.complete.then_some(folder.info.file_count),"bytes":folder.complete.then_some(folder.info.bytes),"problems":entry_problems,"enabled":skill_enabled(home,path),"adoptable":adoptable,"origin":origin,"modifiedAt":folder.modified}));
            return Ok(());
        }
        for entry in fs::read_dir(path).map_err(|_| "cannot list skill directory")? {
            let entry = entry.map_err(|_| "cannot read skill directory entry")?;
            let name = entry.file_name();
            // `.trash` holds skills the owner already deleted.
            if name.to_string_lossy().starts_with(".lazoo-") || name == ".trash" {
                continue;
            }
            if entry.path().is_dir() {
                scan(
                    &entry.path(),
                    root,
                    home,
                    depth + 1,
                    context,
                    visited,
                    count,
                    result,
                    problems,
                );
            }
            if *count > 4096 {
                break;
            }
        }
        Ok(())
    })();
    if let Err(reason) = scanned {
        problems.push(json!({"target":home.target,"path":path,"reason":reason}));
    }
}

fn skill_enabled(home: &HarnessHome, path: &Path) -> Option<bool> {
    if home.target.provider != lazoo_providers::ProviderKind::Codex {
        return None;
    }
    let config =
        String::from_utf8(read_bounded(&home.config.join("config.toml"), 1024 * 1024).ok()?)
            .ok()?;
    // Codex's own config remains authoritative; avoid guessing when it cannot be read.
    let value: toml::Value = toml::from_str(&config).ok()?;
    if let Some(entries) = value
        .get("skills")
        .and_then(|s| s.get("config"))
        .and_then(toml::Value::as_array)
    {
        for entry in entries {
            if let Some(selected) = entry.get("path").and_then(toml::Value::as_str)
                && (Path::new(selected) == path || Path::new(selected) == path.join("SKILL.md"))
            {
                return entry.get("enabled").and_then(toml::Value::as_bool);
            }
        }
    }
    Some(true)
}

#[cfg(test)]
mod tests {
    use super::*;
    use lazoo_providers::{DiscoveryEnvironment, ProviderKind, extensions::create_junction};

    fn homes(home: &Path) -> Vec<HarnessHome> {
        let discovery = DiscoveryEnvironment::empty().with_config_home(home);
        ProviderKind::ALL
            .iter()
            .map(|provider| HarnessHome::personal(*provider, &discovery).unwrap())
            .collect()
    }

    fn skill(dir: &Path, name: &str) {
        fs::create_dir_all(dir).unwrap();
        fs::write(
            dir.join("SKILL.md"),
            format!("---\nname: {name}\ndescription: Fixture\n---\n{name}\n"),
        )
        .unwrap();
    }

    #[tokio::test]
    async fn a_folder_is_read_and_hashed_once_however_many_places_lead_to_it() {
        let temp = tempfile::tempdir().unwrap();
        let home = temp.path();
        for name in ["one", "two"] {
            skill(&home.join(".agents/skills").join(name), name);
        }
        fs::create_dir_all(home.join(".claude/skills")).unwrap();
        for name in ["one", "two"] {
            create_junction(
                &home.join(".claude/skills").join(name),
                &home.join(".agents/skills").join(name),
            )
            .await
            .unwrap();
        }
        let (entries, problems, hashed) = inventory_counted(&homes(home), &SkillLibrary::default());
        assert!(problems.is_empty());
        // Codex, Copilot and OpenCode read the real folder, OpenCode and Claude the junction.
        assert_eq!(entries.len(), 10);
        assert_eq!(hashed, 2);
        assert!(
            entries
                .iter()
                .all(|e| e["adoptable"] == true && e["duplicate"] == false)
        );
    }

    #[test]
    fn origin_follows_where_the_folder_sits_under_its_root() {
        assert_eq!(origin_of(Path::new("tool")), "personal");
        assert_eq!(origin_of(Path::new(".system/tool")), "harness");
        assert_eq!(origin_of(Path::new("synced/abc/tool")), "synced");
        assert_eq!(origin_of(Path::new("synced/abc")), "synced");
        assert_eq!(
            origin_of(Path::new("superpowers/skills/tool")),
            "collection"
        );
        assert_eq!(origin_of(Path::new("synced")), "personal");
    }
}
