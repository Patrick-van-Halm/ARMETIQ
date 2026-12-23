use super::relationships::{ExternalPackage, Kind, VersionEvidence};
use reqwest::Url;
use semver::{Version, VersionReq};
use serde_json::Value;
use std::collections::{BTreeMap, BTreeSet};

// npm's optional dependencies override dependencies with the same install name.
const GROUPS: [&str; 4] = [
    "optionalDependencies",
    "dependencies",
    "devDependencies",
    "peerDependencies",
];

pub(super) fn parse(
    manifest_path: &str,
    package_json: &str,
    lockfile: Option<(&str, &str)>,
    importer: &str,
) -> Vec<ExternalPackage> {
    let Ok(manifest) = serde_json::from_str::<Value>(package_json.trim_start_matches('\u{feff}'))
    else {
        return Vec::new();
    };
    let lock = lockfile.and_then(|(_, text)| serde_json::from_str::<Value>(text).ok());
    let mut seen = BTreeSet::new();
    let mut dependencies = BTreeMap::<_, ExternalPackage>::new();
    for (group, install_name, declared) in declarations(&manifest) {
        if !seen.insert(install_name) || !package_name(install_name) {
            continue;
        }
        let spec = declared.trim();
        let (name, spec, alias) = if let Some(target) = spec.strip_prefix("npm:") {
            let Some((name, spec)) = alias_target(target) else {
                continue;
            };
            (name, spec, true)
        } else {
            (install_name, spec, false)
        };
        if !registry_spec(spec) {
            continue;
        }
        let lookup = lock
            .as_ref()
            .map(|lock| lock_entry(lock, importer, install_name));
        if lookup.as_ref().is_some_and(|entry| {
            entry.as_ref().is_ok_and(|(_, entry, importer_spec)| {
                importer_spec.is_none_or(|spec| spec == declared) && !public_entry(entry)
            })
        }) {
            continue;
        }
        let exact = Version::parse(spec.strip_prefix('v').unwrap_or(spec)).ok();
        let evidence = match (lockfile, lookup) {
            (None, _) => exact.map_or(
                VersionEvidence::Unresolved("no applicable npm lockfile found or readable"),
                |version| VersionEvidence::Declared(version.to_string()),
            ),
            (Some(_), None) => VersionEvidence::Unresolved("npm lockfile is not valid JSON"),
            (Some(_), Some(Err(reason))) => VersionEvidence::Unresolved(reason),
            (Some(_), Some(Ok((lock_version, entry, importer_spec)))) => {
                let version = locked_version(lock_version, entry, name, alias).filter(|version| {
                    let has_importer = lock
                        .as_ref()
                        .and_then(|lock| lock.get("packages"))
                        .is_some_and(|packages| {
                            packages.get(importer).is_some() || manifest.get("workspaces").is_some()
                        });
                    if importer_spec.is_some_and(|importer_spec| importer_spec != declared)
                        || (has_importer && importer_spec.is_none())
                    {
                        return false;
                    }
                    exact
                        .as_ref()
                        .map(|exact| exact == version)
                        .or_else(|| range_matches(spec, version))
                        .unwrap_or(importer_spec.is_some())
                });
                version.map_or(
                    VersionEvidence::Unresolved(
                        "npm lock entry conflicts with the declaration or is unsupported",
                    ),
                    |version| VersionEvidence::Locked(version.to_string()),
                )
            }
        };
        let key = format!("{group}.{install_name}");
        let mut package = ExternalPackage::new(
            Kind::Npm,
            name,
            declared,
            manifest_path,
            key,
            lockfile.map(|(path, _)| path),
            evidence,
        );
        if alias {
            package.aliases.push(install_name.to_owned());
        }
        match dependencies.entry((name, package.version.clone(), declared)) {
            std::collections::btree_map::Entry::Vacant(slot) => {
                slot.insert(package);
            }
            std::collections::btree_map::Entry::Occupied(mut slot) => {
                let existing = slot.get_mut();
                if existing.version_reason != package.version_reason {
                    existing.version_reason =
                        Some("npm declarations have conflicting or unsupported lock evidence");
                }
                existing.declaration_key.push_str(", ");
                existing.declaration_key.push_str(&package.declaration_key);
                existing.aliases.extend(package.aliases);
                existing.aliases.sort_unstable();
            }
        }
    }
    dependencies.into_values().collect()
}

fn declarations(manifest: &Value) -> impl Iterator<Item = (&'static str, &str, &str)> {
    GROUPS
        .into_iter()
        .filter_map(|group| Some((group, manifest.get(group)?.as_object()?)))
        .flat_map(|(group, entries)| {
            entries
                .iter()
                .filter_map(move |(name, spec)| Some((group, name.as_str(), spec.as_str()?)))
        })
}

fn package_name(name: &str) -> bool {
    fn component(part: &str) -> bool {
        !part.is_empty()
            && !part.starts_with(['.', '_'])
            && part.bytes().all(|byte| {
                byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.' | b'~')
            })
    }

    name.len() <= 214
        && !matches!(name, "node_modules" | "favicon.ico")
        && match name.strip_prefix('@') {
            Some(scoped) => scoped
                .split_once('/')
                .is_some_and(|(scope, name)| component(scope) && component(name)),
            None => component(name),
        }
}

fn alias_target(target: &str) -> Option<(&str, &str)> {
    let offset = usize::from(target.starts_with('@'));
    let (name, spec) = if let Some(index) = target[offset..].find('@') {
        (&target[..index + offset], &target[index + offset + 1..])
    } else {
        (target, "*")
    };
    package_name(name).then_some((name, spec))
}

fn registry_spec(spec: &str) -> bool {
    // Paths, URLs, git shorthands and protocols (including workspace:) are not registry specs.
    let lower = spec.to_ascii_lowercase();
    !spec.starts_with('.')
        && ![".tgz", ".tar.gz", ".tar"]
            .iter()
            .any(|suffix| lower.ends_with(suffix))
        && spec.bytes().all(|byte| {
            byte.is_ascii_alphanumeric()
                || byte.is_ascii_whitespace()
                || b"-._~!+*<>=^|".contains(&byte)
        })
}

fn lock_entry<'a>(
    lock: &'a Value,
    importer: &str,
    install_name: &str,
) -> Result<(u64, &'a Value, Option<&'a str>), &'static str> {
    let missing = "dependency has no applicable npm lock entry";
    let unsupported = "npm lockfile version or format does not support this importer";
    let lock_version = lock
        .get("lockfileVersion")
        .and_then(Value::as_u64)
        .ok_or(unsupported)?;
    let (entry, importer_spec) = match lock_version {
        1 if importer.is_empty() => (
            lock.get("dependencies")
                .and_then(|entries| entries.get(install_name))
                .ok_or(missing)?,
            None,
        ),
        2 | 3 => {
            let packages = lock.get("packages").ok_or(unsupported)?;
            let importer_spec = packages.get(importer).and_then(|entry| {
                declarations(entry)
                    .find(|(_, key, _)| *key == install_name)
                    .map(|(_, _, spec)| spec)
            });
            if !importer.is_empty() && importer_spec.is_none() {
                return Err(
                    "workspace npm lockfile does not declare this dependency for the importer",
                );
            }
            let mut location = importer;
            let entry = loop {
                let path = if location.is_empty() {
                    format!("node_modules/{install_name}")
                } else {
                    format!("{location}/node_modules/{install_name}")
                };
                if let Some(entry) = packages.get(&path) {
                    break entry;
                }
                if location.is_empty() {
                    return Err(missing);
                }
                location = location.rsplit_once('/').map_or("", |(parent, _)| parent);
            };
            (entry, importer_spec)
        }
        _ => return Err(unsupported),
    };
    Ok((lock_version, entry, importer_spec))
}

fn public_entry(entry: &Value) -> bool {
    if entry
        .get("link")
        .is_some_and(|link| link.as_bool() != Some(false))
    {
        return false;
    }
    entry.get("resolved").is_none_or(|value| {
        value
            .as_str()
            .and_then(|url| Url::parse(url).ok())
            .is_some_and(|url| {
                matches!(url.scheme(), "https" | "http")
                    && matches!(
                        url.host_str(),
                        Some("registry.npmjs.org" | "registry.yarnpkg.com")
                    )
                    && url.username().is_empty()
                    && url.password().is_none()
            })
    })
}

fn locked_version(lock_version: u64, entry: &Value, name: &str, alias: bool) -> Option<Version> {
    let raw = entry.get("version")?.as_str()?;
    let version = if alias && lock_version == 1 {
        let (target, version) = alias_target(raw.strip_prefix("npm:")?)?;
        (target == name).then_some(version)?
    } else {
        let lock_name = entry.get("name").and_then(Value::as_str);
        if lock_name.is_some_and(|target| target != name) || (alias && lock_name.is_none()) {
            return None;
        }
        raw
    };
    Version::parse(version).ok()
}

fn range_matches(spec: &str, version: &Version) -> Option<bool> {
    if spec.is_empty() {
        return Some(version.pre.is_empty());
    }
    // npm bare versions are exact/prefix matches, unlike Cargo's implicit caret.
    // Only use ranges that translate unambiguously; a matching root declaration
    // is required for tags or unhandled ranges such as hyphen ranges.
    let mut unknown = false;
    for alternative in spec.split("||") {
        let mut comparators = Vec::new();
        let mut tokens = alternative.split_ascii_whitespace();
        while let Some(token) = tokens.next() {
            let split = token.trim_start_matches(['^', '~', '<', '>', '=']);
            let (op, operand) = token.split_at(token.len() - split.len());
            let operand = if operand.is_empty() && !op.is_empty() {
                tokens.next().unwrap_or_default()
            } else {
                operand
            };
            let operand = operand.strip_prefix('v').unwrap_or(operand);
            let wildcard = operand
                .split('.')
                .any(|part| matches!(part, "x" | "X" | "*"));
            let op = if wildcard && op == "=" {
                ""
            } else if !wildcard && op.is_empty() {
                "="
            } else {
                op
            };
            comparators.push(format!("{op}{operand}"));
        }
        if comparators.is_empty() || (!version.pre.is_empty() && comparators.len() > 1) {
            unknown = true;
            continue;
        }
        match VersionReq::parse(&comparators.join(",")) {
            Ok(requirement) if requirement.matches(version) => return Some(true),
            Ok(_) => {}
            Err(_) => unknown = true,
        }
    }
    (!unknown).then_some(false)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fixture(manifest: &str, lock: Option<&str>) -> Vec<ExternalPackage> {
        let mut packages = parse(
            "package.json",
            manifest,
            lock.map(|text| ("package-lock.json", text)),
            "",
        );
        for package in &mut packages {
            package.declaration_key.clear();
            package.lockfile = None;
            package.version_reason = None;
        }
        packages
    }

    fn dependency(name: &str, version: Option<&str>, spec: &str) -> ExternalPackage {
        ExternalPackage {
            ecosystem: Kind::Npm,
            name: name.into(),
            version: version.map(str::to_owned),
            spec: spec.into(),
            aliases: Vec::new(),
            manifest_path: "package.json".into(),
            declaration_key: String::new(),
            lockfile: None,
            version_reason: None,
        }
    }

    #[test]
    fn resolves_only_applicable_root_installs() {
        let manifest = r#"{"dependencies":{"okay":"^2","mismatch":"^2","bad-version":"1.2",
            "nested":"^1","linked":"1.0.0","tag":"next","tag-no-root":"next","local":"^1","private":"^1"}}"#;
        let lock = r#"{"lockfileVersion":3,"packages":{
            "":{"dependencies":{"okay":"^2","mismatch":"^1","bad-version":"1.2","tag":"next"}},
            "node_modules/okay":{"version":"2.4.0"},
            "node_modules/mismatch":{"version":"2.1.0"},
            "node_modules/bad-version":{"version":"1.3.0"},
            "node_modules/okay/node_modules/nested":{"version":"1.0.0"},
            "node_modules/linked":{"link":true,"version":"1.0.0"},
            "node_modules/tag":{"version":"1.2.0-beta.1"},
            "node_modules/tag-no-root":{"version":"1.2.0"},
            "node_modules/local":{"version":"1.2.0","resolved":"file:../local"},
            "node_modules/private":{"version":"1.2.0","resolved":"https://example.test/private.tgz"}
        }}"#;
        assert_eq!(
            fixture(manifest, Some(lock)),
            vec![
                dependency("bad-version", None, "1.2"),
                dependency("mismatch", None, "^2"),
                dependency("nested", None, "^1"),
                dependency("okay", Some("2.4.0"), "^2"),
                dependency("tag", Some("1.2.0-beta.1"), "next"),
                dependency("tag-no-root", None, "next"),
            ]
        );
    }

    #[test]
    fn verifies_legacy_ranges_and_alias_targets() {
        let manifest = r#"{"dependencies":{"alias":"npm:@scope/thing@^1","fallback":">=1 <2",
            "stale":"~1.2.0","wrong":"npm:other@^1"}}"#;
        let v1_lock = r#"{"lockfileVersion":1,"dependencies":{
            "alias":{"version":"npm:@scope/thing@1.2.0"},"fallback":{"version":"1.4.0"},
            "stale":{"version":"1.3.0"},"wrong":{"version":"npm:thing@1.2.0"}}}"#;
        let v2_lock = r#"{"lockfileVersion":2,"packages":{
            "node_modules/alias":{"name":"@scope/thing","version":"1.2.0"},
            "node_modules/fallback":{"version":"1.4.0"},"node_modules/stale":{"version":"1.3.0"},
            "node_modules/wrong":{"name":"thing","version":"1.2.0"}}}"#;
        for lock in [v1_lock, v2_lock] {
            assert_eq!(
                fixture(manifest, Some(lock)),
                vec![
                    ExternalPackage {
                        aliases: vec!["alias".into()],
                        ..dependency("@scope/thing", Some("1.2.0"), "npm:@scope/thing@^1")
                    },
                    dependency("fallback", Some("1.4.0"), ">=1 <2"),
                    ExternalPackage {
                        aliases: vec!["wrong".into()],
                        ..dependency("other", None, "npm:other@^1")
                    },
                    dependency("stale", None, "~1.2.0"),
                ]
            );
        }
    }

    #[test]
    fn uses_exact_manifest_versions_and_excludes_non_registry_specs() {
        let manifest = r#"{"dependencies":{"bad/name":"1.0.0","exact":"1.2.3-beta.1",
            "range":"^1.2.3","same":"2.0.0","local":"file:../local","git":"user/repo",
            "workspace":"workspace:*","link":"link:../local","tarball":"local.tgz",
            "invalid-alias":"npm:../bad@1.0.0"},
            "devDependencies":{"exact":"1.2.3-beta.1"},
            "optionalDependencies":{"same":"npm:exact@1.2.3-beta.1","duplicate":"npm:exact@1.2.3-beta.1"}}"#;
        assert_eq!(
            fixture(manifest, None),
            vec![
                dependency("exact", Some("1.2.3-beta.1"), "1.2.3-beta.1"),
                ExternalPackage {
                    aliases: vec!["duplicate".into(), "same".into()],
                    ..dependency("exact", Some("1.2.3-beta.1"), "npm:exact@1.2.3-beta.1")
                },
                dependency("range", None, "^1.2.3"),
            ]
        );
    }
}
