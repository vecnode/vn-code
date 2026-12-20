//! The web profile, synchronized from this checkout without a shell installer.
//!
//! DSH resolves each `dsh.profile.bundles` name from the running installation
//! first and then from the profile's `node_modules`. This module keeps the
//! profile manifest in step, joins every bundle in `packages/` to the checkout
//! with a junction on Windows (or a symlink elsewhere), and copies each
//! bundle's skills into `<DSH_HOME>/skills`.
//!
//! All filesystem work runs on the web supervisor thread, never on the egui
//! frame thread.

use std::fs;
use std::path::{Path, PathBuf};
use std::time::SystemTime;

use serde_json::{Map, Value};

/// The profile this pack installs into.
pub(crate) const PROFILE_NAME: &str = "web";

/// Bundle names this pack used to ship and must remove from an old profile:
/// the removed Files panel, and the combined prototype lab that became the
/// separate dsh-p5js and dsh-openframeworks bundles.
const RETIRED_BUNDLES: [&str; 3] = ["dsh-focus", "dsh-files", "dsh-proto-lab"];

/// One bundle this checkout ships.
#[derive(Debug, Clone)]
pub(crate) struct RepoPackage {
    /// The package name in `package.json` (the profile's bundle key).
    pub(crate) name: String,
    /// The package directory in the checkout.
    pub(crate) dir: PathBuf,
}

/// What one synchronization did, as log lines for the app.
#[derive(Debug, Default)]
pub(crate) struct SyncReport {
    /// Lines to append to the app log.
    pub(crate) lines: Vec<String>,
}

/// Scan `packages/*/package.json` for bundles (`dsh.bundle`).
pub(crate) fn repo_packages(root: &Path) -> Vec<RepoPackage> {
    let mut found = Vec::new();
    let Ok(entries) = fs::read_dir(root.join("packages")) else {
        return found;
    };
    for entry in entries.flatten() {
        let dir = entry.path();
        let Ok(text) = fs::read_to_string(dir.join("package.json")) else {
            continue;
        };
        let Ok(value) = serde_json::from_str::<Value>(&text) else {
            continue;
        };
        if value.get("dsh").and_then(|dsh| dsh.get("bundle")).is_none() {
            continue;
        }
        let Some(name) = value.get("name").and_then(Value::as_str) else {
            continue;
        };
        found.push(RepoPackage {
            name: name.to_string(),
            dir,
        });
    }
    found.sort_by(|left, right| left.name.cmp(&right.name));
    found
}

/// Ensure the web profile under `home` lists every bundle from `root`, links
/// each to this checkout, and installs the bundles' skills.
pub(crate) fn sync(root: &Path, home: &Path) -> Result<SyncReport, String> {
    let packages = repo_packages(root);
    let profile_dir = home.join("profiles").join(PROFILE_NAME);
    fs::create_dir_all(&profile_dir)
        .map_err(|error| format!("cannot create {}: {error}", profile_dir.display()))?;

    write_if_missing(&profile_dir.join("cordis.yml"), "[]\n")?;
    write_if_missing(&profile_dir.join("cordis.patch.yml"), "[]\n")?;
    let manifest_path = profile_dir.join("package.json");
    let mut lines = Vec::new();
    let mut manifest = if manifest_path.is_file() {
        let text = fs::read_to_string(&manifest_path)
            .map_err(|error| format!("cannot read {}: {error}", manifest_path.display()))?;
        serde_json::from_str::<Value>(&text)
            .map_err(|error| format!("{} is not valid JSON: {error}", manifest_path.display()))?
    } else {
        lines.push(format!("created web profile at {}", profile_dir.display()));
        default_manifest()
    };

    let before = manifest.clone();
    update_bundles(&mut manifest, &packages)?;
    update_dependencies(&mut manifest, &packages)?;
    if manifest != before {
        let text = serde_json::to_string_pretty(&manifest)
            .map_err(|error| format!("cannot serialize the web profile: {error}"))?
            + "\n";
        fs::write(&manifest_path, text)
            .map_err(|error| format!("cannot write {}: {error}", manifest_path.display()))?;
        lines.push(format!(
            "web profile lists {} bundle(s) from this checkout",
            packages.len()
        ));
    }

    let linked = sync_links(&profile_dir, &packages)?;
    if linked > 0 {
        lines.push(format!(
            "linked {linked} bundle(s) from this checkout into the web profile"
        ));
    }

    let copied = copy_skills(home, &packages)?;
    if copied > 0 {
        lines.push(format!(
            "installed or updated {copied} skill(s) into {}",
            home.join("skills").display()
        ));
    }
    if lines.is_empty() {
        lines.push(format!(
            "web profile ready: {} bundle(s) live from this checkout",
            packages.len()
        ));
    }
    Ok(SyncReport { lines })
}

fn default_manifest() -> Value {
    serde_json::json!({
        "name": "dsh-profile-web",
        "private": true,
        "dependencies": {},
        "dsh": {
            "profile": {
                "bundles": [
                    "@deepseek-ai/dsh-base",
                    "@deepseek-ai/dsh-web-app"
                ]
            }
        }
    })
}

fn write_if_missing(path: &Path, text: &str) -> Result<(), String> {
    if path.exists() {
        return Ok(());
    }
    fs::write(path, text).map_err(|error| format!("cannot write {}: {error}", path.display()))
}

fn ensure_object<'a>(
    value: &'a mut Value,
    keys: &[&str],
) -> Result<&'a mut Map<String, Value>, String> {
    let mut current = value;
    for key in keys {
        let map = current
            .as_object_mut()
            .ok_or_else(|| "the web profile manifest is not a JSON object".to_string())?;
        current = map
            .entry((*key).to_string())
            .or_insert_with(|| Value::Object(Map::new()));
    }
    current
        .as_object_mut()
        .ok_or_else(|| "a web profile manifest field is not a JSON object".to_string())
}

fn update_bundles(manifest: &mut Value, packages: &[RepoPackage]) -> Result<(), String> {
    let profile = ensure_object(manifest, &["dsh", "profile"])?;
    let old: Vec<String> = profile
        .get("bundles")
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .filter_map(Value::as_str)
                .map(str::to_string)
                .collect()
        })
        .unwrap_or_default();

    let mut next = Vec::new();
    for name in &old {
        if RETIRED_BUNDLES.contains(&name.as_str()) || next.contains(name) {
            continue;
        }
        next.push(name.clone());
    }
    for package in packages {
        if package.name == "dsh-vn-master" {
            continue;
        }
        if !next.iter().any(|name| name == &package.name) {
            next.push(package.name.clone());
        }
    }
    if packages
        .iter()
        .any(|package| package.name == "dsh-vn-master")
    {
        next.retain(|name| name != "dsh-vn-master");
        next.push("dsh-vn-master".to_string());
    }
    if next != old {
        profile.insert(
            "bundles".to_string(),
            Value::Array(next.into_iter().map(Value::String).collect()),
        );
    }
    Ok(())
}

fn update_dependencies(manifest: &mut Value, packages: &[RepoPackage]) -> Result<(), String> {
    let dependencies = ensure_object(manifest, &["dependencies"])?;
    for name in RETIRED_BUNDLES {
        dependencies.remove(name);
    }
    for package in packages {
        let link = format!("link:{}", slash_path(&package.dir));
        let current = dependencies
            .get(&package.name)
            .and_then(Value::as_str)
            .map(str::to_string);
        if current != Some(link.clone()) {
            dependencies.insert(package.name.clone(), Value::String(link));
        }
    }
    Ok(())
}

fn slash_path(path: &Path) -> String {
    path.to_string_lossy().replace('\\', "/")
}

fn sync_links(profile_dir: &Path, packages: &[RepoPackage]) -> Result<usize, String> {
    let node_modules = profile_dir.join("node_modules");
    fs::create_dir_all(&node_modules)
        .map_err(|error| format!("cannot create {}: {error}", node_modules.display()))?;
    let mut changed = 0;
    for name in RETIRED_BUNDLES {
        let link = node_modules.join(name);
        if fs::symlink_metadata(&link).is_ok() {
            remove_entry(&link)?;
            changed += 1;
        }
    }
    for package in packages {
        let link = node_modules.join(package.name.split('/').collect::<PathBuf>());
        if let Some(parent) = link.parent() {
            fs::create_dir_all(parent)
                .map_err(|error| format!("cannot create {}: {error}", parent.display()))?;
        }
        let already = match (fs::canonicalize(&link), fs::canonicalize(&package.dir)) {
            (Ok(found), Ok(expected)) => same_path(&found, &expected),
            _ => false,
        };
        if already {
            continue;
        }
        if fs::symlink_metadata(&link).is_ok() {
            remove_entry(&link)?;
        }
        create_link(&package.dir, &link)
            .map_err(|error| format!("cannot link {}: {error}", link.display()))?;
        changed += 1;
    }
    Ok(changed)
}

fn remove_entry(path: &Path) -> Result<(), String> {
    let metadata = fs::symlink_metadata(path)
        .map_err(|error| format!("cannot inspect {}: {error}", path.display()))?;
    if metadata.file_type().is_symlink() {
        remove_link(path)
    } else if metadata.is_dir() {
        fs::remove_dir_all(path)
    } else {
        fs::remove_file(path)
    }
    .map_err(|error| format!("cannot replace {}: {error}", path.display()))
}

#[cfg(windows)]
fn remove_link(path: &Path) -> std::io::Result<()> {
    // A junction is a directory reparse point; remove_dir removes the link and
    // leaves its target alone. A file symlink is removed with remove_file.
    match fs::remove_dir(path) {
        Ok(()) => Ok(()),
        Err(directory_error) => fs::remove_file(path).map_err(|_| directory_error),
    }
}

#[cfg(not(windows))]
fn remove_link(path: &Path) -> std::io::Result<()> {
    fs::remove_file(path)
}

#[cfg(windows)]
fn create_link(target: &Path, link: &Path) -> std::io::Result<()> {
    junction::create(target, link)
}

#[cfg(not(windows))]
fn create_link(target: &Path, link: &Path) -> std::io::Result<()> {
    std::os::unix::fs::symlink(target, link)
}

fn same_path(left: &Path, right: &Path) -> bool {
    #[cfg(windows)]
    {
        left.as_os_str()
            .to_string_lossy()
            .eq_ignore_ascii_case(&right.as_os_str().to_string_lossy())
    }
    #[cfg(not(windows))]
    {
        left == right
    }
}

fn copy_skills(home: &Path, packages: &[RepoPackage]) -> Result<usize, String> {
    let skills_root = home.join("skills");
    fs::create_dir_all(&skills_root)
        .map_err(|error| format!("cannot create {}: {error}", skills_root.display()))?;
    let mut copied = 0;
    for package in packages {
        let skills_dir = package.dir.join("skills");
        let Ok(entries) = fs::read_dir(&skills_dir) else {
            continue;
        };
        for entry in entries.flatten() {
            let skill = entry.path();
            if !skill.is_dir() || !skill.join("SKILL.md").is_file() {
                continue;
            }
            let Some(name) = skill.file_name().and_then(|name| name.to_str()) else {
                continue;
            };
            let destination = skills_root.join(name);
            let marker = destination.join(format!(".vncode-{}", package.name));
            if destination.exists() && !marker.is_file() {
                // A person's own skill of the same name is never overwritten.
                continue;
            }
            let created = !destination.exists();
            fs::create_dir_all(&destination)
                .map_err(|error| format!("cannot create {}: {error}", destination.display()))?;
            let files_changed = copy_dir_contents(&skill, &destination)?;
            let marker_changed = fs::read_to_string(&marker).ok().as_deref() != Some(&package.name);
            if marker_changed {
                fs::write(&marker, &package.name)
                    .map_err(|error| format!("cannot write {}: {error}", marker.display()))?;
            }
            if created || files_changed > 0 || marker_changed {
                copied += 1;
            }
        }
    }
    Ok(copied)
}

fn copy_dir_contents(source: &Path, destination: &Path) -> Result<usize, String> {
    let entries = fs::read_dir(source)
        .map_err(|error| format!("cannot read {}: {error}", source.display()))?;
    let mut changed = 0;
    for entry in entries {
        let entry = entry.map_err(|error| format!("cannot read {}: {error}", source.display()))?;
        let from = entry.path();
        let to = destination.join(entry.file_name());
        let metadata = fs::symlink_metadata(&from)
            .map_err(|error| format!("cannot inspect {}: {error}", from.display()))?;
        if metadata.file_type().is_symlink() {
            continue;
        }
        if metadata.is_dir() {
            fs::create_dir_all(&to)
                .map_err(|error| format!("cannot create {}: {error}", to.display()))?;
            changed += copy_dir_contents(&from, &to)?;
        } else if metadata.is_file() {
            let metadata_copy = fs::metadata(&to).ok();
            let unchanged = metadata_copy.as_ref().is_some_and(|existing| {
                existing.len() == metadata.len()
                    && same_modified(existing.modified().ok(), metadata.modified().ok())
            });
            if !unchanged {
                fs::copy(&from, &to)
                    .map_err(|error| format!("cannot copy {}: {error}", from.display()))?;
                changed += 1;
            }
        }
    }
    Ok(changed)
}

fn same_modified(left: Option<SystemTime>, right: Option<SystemTime>) -> bool {
    matches!((left, right), (Some(left), Some(right)) if left == right)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn links_the_bundles_and_copies_skills() -> Result<(), Box<dyn std::error::Error>> {
        let base = std::env::temp_dir().join(format!("vncode-profile-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&base);
        let root = base.join("repo");
        let home = base.join("home");
        let package = root.join("packages").join("dsh-demo");
        fs::create_dir_all(package.join("skills").join("demo-skill"))?;
        fs::write(
            package.join("package.json"),
            r#"{"name":"dsh-demo","version":"0.0.1","dsh":{"bundle":{"patch":[]}}}"#,
        )?;
        fs::write(
            package.join("skills").join("demo-skill").join("SKILL.md"),
            "# demo\n",
        )?;

        let report = sync(&root, &home)?;
        assert!(!report.lines.is_empty());

        let profile = home.join("profiles").join("web");
        let manifest: Value =
            serde_json::from_str(&fs::read_to_string(profile.join("package.json"))?)?;
        let bundles = manifest
            .pointer("/dsh/profile/bundles")
            .and_then(Value::as_array)
            .ok_or("bundles missing from the manifest")?;
        assert!(
            bundles
                .iter()
                .any(|value| value.as_str() == Some("dsh-demo"))
        );
        assert!(
            profile
                .join("node_modules")
                .join("dsh-demo")
                .join("package.json")
                .is_file()
        );
        assert!(
            home.join("skills")
                .join("demo-skill")
                .join("SKILL.md")
                .is_file()
        );

        let second = sync(&root, &home)?;
        assert!(
            second
                .lines
                .iter()
                .any(|line| line.starts_with("web profile ready")),
            "a matching profile should need no writes: {:?}",
            second.lines
        );

        let link = profile.join("node_modules").join("dsh-demo");
        if fs::symlink_metadata(&link).is_ok() {
            let _ = remove_link(&link);
        }
        let _ = fs::remove_dir_all(&base);
        Ok(())
    }
}
