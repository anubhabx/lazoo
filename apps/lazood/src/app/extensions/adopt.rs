//! `skill.adopt`: move skills that live as plain folders in the harnesses' personal skill roots
//! into Lazoo's library, leaving a link in every place that held one. The filesystem work is the
//! ordinary skill transaction; this module decides what that transaction contains.
use super::{
    App, extension_error, invalid_params,
    inventory::inventory,
    parse, root_owner,
    skills::{PreparedSkillMutation, Replaced},
};
use lazoo_protocol::RpcError;
use lazoo_providers::extensions::{
    ExposureMode, ExtensionError, FileChange, FileTree, HarnessHome, LibrarySkill, SkillExposure,
    SkillLibrary, SkillSource, check_ancestors, is_link, portable_name, read_tree, skill_info,
    tree_checksum,
};
use serde::Deserialize;
use serde_json::Value;
use std::{
    collections::{BTreeMap, BTreeSet},
    fs,
    path::{Path, PathBuf},
};

const MAX_ITEMS: usize = 256;
/// Every adopted tree is held in memory until the transaction writes it.
const MAX_TOTAL_BYTES: usize = 256 * 1024 * 1024;
const CHANGED: &str = "a skill changed since it was listed; refresh and try again";

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct AdoptParams {
    items: Vec<AdoptItem>,
    expected_revision: u64,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct AdoptItem {
    name: String,
    path: PathBuf,
    checksum: String,
    /// Checksums of the copies the caller listed. Content outside them was never agreed to.
    #[serde(default)]
    seen: Vec<String>,
}

/// An adoptable inventory entry, as far as adoption needs it.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Seen {
    name: String,
    path: PathBuf,
    canonical_path: PathBuf,
    kind: String,
    checksum: Option<String>,
}

fn drift(message: &str) -> RpcError {
    extension_error(ExtensionError::Drift(message.into()))
}

/// What the transaction will contain, built up item by item.
struct Plan {
    after: SkillLibrary,
    trees: Vec<(PathBuf, Option<String>, Option<FileTree>)>,
    replaces: BTreeMap<PathBuf, Replaced>,
    bytes: usize,
}

impl App {
    pub(super) fn prepare_adopt(&self, params: Value) -> Result<PreparedSkillMutation, RpcError> {
        let request: AdoptParams = parse(params)?;
        let (_, before) = self.check_extension_revision(request.expected_revision)?;
        if request.items.is_empty()
            || request.items.len() > MAX_ITEMS
            || request
                .items
                .iter()
                .map(|item| &item.name)
                .collect::<BTreeSet<_>>()
                .len()
                != request.items.len()
            || request.items.iter().any(|item| !portable_name(&item.name))
        {
            return Err(invalid_params(
                "adopt 1..256 skills with unique portable names",
            ));
        }
        let homes = self.extension_homes()?;
        let (listed, _) = inventory(&homes, &before);
        let adoptable: Vec<Seen> = listed
            .into_iter()
            .filter(|entry| entry["adoptable"] == true)
            .filter_map(|entry| serde_json::from_value(entry).ok())
            .collect();
        let mut plan = Plan {
            after: before.clone(),
            trees: Vec::new(),
            replaces: BTreeMap::new(),
            bytes: 0,
        };
        for item in &request.items {
            if before
                .library
                .iter()
                .any(|s| s.info.name == item.name && s.info.checksum != item.checksum)
            {
                return Err(RpcError {
                    code: "LZ-SKILL-CONFLICT".into(),
                    message: "the library already holds different content under this name".into(),
                    data: None,
                });
            }
            let kept =
                fs::canonicalize(&item.path).map_err(|_| drift("the skill folder is missing"))?;
            let copies: Vec<&Seen> = adoptable.iter().filter(|e| e.name == item.name).collect();
            let agreed = |sum: &str| sum == item.checksum || item.seen.iter().any(|s| s == sum);
            if !copies.iter().any(|e| {
                e.canonical_path == kept && e.checksum.as_deref() == Some(item.checksum.as_str())
            }) || !copies
                .iter()
                .filter_map(|e| e.checksum.as_deref())
                .all(agreed)
            {
                return Err(drift(CHANGED));
            }
            self.adopt_content(item, &kept, &copies, &before, &mut plan)?;
            self.adopt_places(item, &copies, &homes, &mut plan)?;
        }
        plan.after
            .library
            .sort_by(|a, b| a.info.name.cmp(&b.info.name));
        Ok(PreparedSkillMutation {
            revision: request.expected_revision,
            before,
            after: plan.after,
            trees: plan.trees,
            preview_id: None,
            replaces: plan.replaces,
        })
    }

    /// The library gets the kept copy, unless it already holds identical content.
    fn adopt_content(
        &self,
        item: &AdoptItem,
        kept: &Path,
        copies: &[&Seen],
        before: &SkillLibrary,
        plan: &mut Plan,
    ) -> Result<(), RpcError> {
        let library_path = self.library_path(&item.name);
        if let Some(old) = before.library.iter().find(|s| s.info.name == item.name) {
            // Only the links are new.
            let present = read_tree(&library_path).map_err(extension_error)?;
            return if tree_checksum(&present) == old.info.checksum {
                Ok(())
            } else {
                Err(drift("library content was edited"))
            };
        }
        let tree = read_tree(kept).map_err(extension_error)?;
        plan.bytes += tree.values().map(Vec::len).sum::<usize>();
        if plan.bytes > MAX_TOTAL_BYTES {
            return Err(extension_error(ExtensionError::Limit(
                "256 MiB of skills at once; bring them in smaller groups",
            )));
        }
        let info = skill_info(PathBuf::new(), &tree);
        if info.checksum != item.checksum || !info.problems.is_empty() || info.name != item.name {
            return Err(drift(CHANGED));
        }
        let origin = copies
            .iter()
            .find(|e| e.canonical_path == kept && e.kind == "real-dir")
            .map_or_else(|| kept.to_path_buf(), |e| e.path.clone());
        plan.after.library.push(LibrarySkill {
            info,
            source: SkillSource {
                source: origin.to_string_lossy().into_owned(),
                source_kind: "local".into(),
                git_ref: None,
            },
            resolved_revision: None,
            revision: 1,
            adopted: true,
        });
        plan.trees.push((library_path, None, Some(tree)));
        Ok(())
    }

    /// Every place that held the name becomes a link to the library folder.
    fn adopt_places(
        &self,
        item: &AdoptItem,
        copies: &[&Seen],
        homes: &[HarnessHome],
        plan: &mut Plan,
    ) -> Result<(), RpcError> {
        // Links first, and a link that leads through another link before that one: each is
        // repointed while everything it leads to is still in place.
        let mut places = copies.to_vec();
        places.sort_by_cached_key(|e| {
            (
                e.kind == "real-dir",
                std::cmp::Reverse(link_hops(&e.path)),
                e.path.clone(),
            )
        });
        places.dedup_by(|a, b| a.path == b.path);
        for place in places {
            let root = place
                .path
                .parent()
                .ok_or_else(|| invalid_params("skill folder has no parent"))?;
            check_ancestors(root).map_err(extension_error)?;
            let (owner, shared) = root_owner(homes, root).ok_or_else(|| {
                invalid_params("skill folder is outside every personal skill root")
            })?;
            let original = if place.kind == "link" {
                Replaced {
                    expected: "link".into(),
                    owned: Some(place.canonical_path.clone()),
                }
            } else {
                Replaced {
                    expected: place.checksum.clone().ok_or_else(|| drift(CHANGED))?,
                    owned: None,
                }
            };
            plan.replaces.insert(place.path.clone(), original);
            plan.after.exposures.retain(|e| e.path != place.path);
            plan.after.exposures.push(SkillExposure {
                name: item.name.clone(),
                target: owner.target.clone(),
                path: place.path.clone(),
                mode: ExposureMode::Link,
                checksum: item.checksum.clone(),
                library_path: self.library_path(&item.name),
                shared,
            });
        }
        Ok(())
    }
}

/// How many links lead from `path` to a real folder.
fn link_hops(path: &Path) -> usize {
    let mut at = path.to_path_buf();
    let mut hops = 0;
    while hops < 32
        && let Ok(next) = fs::read_link(&at)
    {
        // A relative target is relative to the folder holding the link.
        at = at.parent().map_or_else(|| next.clone(), |p| p.join(&next));
        hops += 1;
    }
    hops
}

/// A tree holds files only, so an empty folder inside an original exists nowhere else.
fn has_empty_dir(root: &Path) -> bool {
    let Ok(entries) = fs::read_dir(root) else {
        return true;
    };
    let mut empty = true;
    for entry in entries.flatten() {
        empty = false;
        if entry.file_type().is_ok_and(|kind| kind.is_dir()) && has_empty_dir(&entry.path()) {
            return true;
        }
    }
    empty
}

/// An original that can go, and for a folder the library copy and hash that prove it.
pub(super) struct Redundant {
    backup: PathBuf,
    library: Option<(PathBuf, String)>,
}

/// Splits the originals an adoption moved aside: links and folders whose content is now in the
/// library are redundant; the rest, and any folder with an empty folder inside, are listed for
/// the owner.
pub(super) fn classify_backups(
    changes: &[FileChange],
    after: &SkillLibrary,
) -> (Vec<Redundant>, Vec<PathBuf>) {
    let mut redundant = Vec::new();
    let mut kept = Vec::new();
    for change in changes {
        let Some(before) = &change.before else {
            continue;
        };
        if before == "link" {
            redundant.push(Redundant {
                backup: change.backup.clone(),
                library: None,
            });
        } else if let Some(exposure) = after
            .exposures
            .iter()
            .find(|e| e.path == change.path && &e.checksum == before)
            && !has_empty_dir(&change.backup)
        {
            redundant.push(Redundant {
                backup: change.backup.clone(),
                library: Some((exposure.library_path.clone(), before.clone())),
            });
        } else {
            kept.push(change.backup.clone());
        }
    }
    (redundant, kept)
}

/// Best effort: whatever cannot be shown redundant, or fails to go, simply stays. The library is
/// read again here, because an editor can save through a link while the adoption runs.
pub(super) fn discard_backups(redundant: &[Redundant]) {
    let holds = |path: &Path, hash: &str| read_tree(path).is_ok_and(|t| tree_checksum(&t) == hash);
    let mut roots = BTreeSet::new();
    for Redundant { backup, library } in redundant {
        let Ok(meta) = fs::symlink_metadata(backup) else {
            continue;
        };
        if is_link(&meta) {
            // The junction itself, never what it points at.
            let _ = fs::remove_dir(backup);
        } else if let Some((copy, hash)) = library
            && holds(backup, hash)
            && holds(copy, hash)
        {
            let _ = fs::remove_dir_all(backup);
        }
        roots.extend(backup.parent().map(std::path::Path::to_path_buf));
    }
    for root in roots {
        let _ = fs::remove_dir(root);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_original_goes_only_while_the_library_still_holds_its_content() {
        let temp = tempfile::tempdir().unwrap();
        let folder = |name: &str| {
            let path = temp.path().join(name);
            fs::create_dir_all(&path).unwrap();
            fs::write(path.join("SKILL.md"), "original").unwrap();
            path
        };
        let (edited, intact) = (folder("library/edited"), folder("library/intact"));
        let (first, second) = (folder("backups/edited"), folder("backups/intact"));
        let hash = tree_checksum(&read_tree(&first).unwrap());
        // An editor saved through a link after the adoption compared the two.
        fs::write(edited.join("SKILL.md"), "changed meanwhile").unwrap();
        let redundant = |backup: &Path, copy: PathBuf| Redundant {
            backup: backup.to_path_buf(),
            library: Some((copy, hash.clone())),
        };
        discard_backups(&[redundant(&first, edited), redundant(&second, intact)]);
        assert!(first.join("SKILL.md").is_file());
        assert!(!second.exists());
    }

    #[test]
    fn an_empty_folder_inside_an_original_is_noticed() {
        let temp = tempfile::tempdir().unwrap();
        let skill = temp.path().join("skill");
        fs::create_dir_all(skill.join("docs")).unwrap();
        fs::write(skill.join("SKILL.md"), "x").unwrap();
        fs::write(skill.join("docs/a.md"), "x").unwrap();
        assert!(!has_empty_dir(&skill));
        fs::create_dir(skill.join("docs/cache")).unwrap();
        assert!(has_empty_dir(&skill));
    }
}
