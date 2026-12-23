use std::collections::HashSet;

use semver::{Version, VersionReq};
use toml::{Table, Value};

use super::{package_name, string, version_syntax};
use crate::code_graph::relationships::{ExternalPackage, Kind, VersionEvidence};

const CRATES_IO_INDEX: &str = "https://github.com/rust-lang/crates.io-index";
const CRATES_IO_SPARSE: &str = "https://index.crates.io/";

fn declarations(manifest: &Table) -> impl Iterator<Item = (String, &str, &Value)> {
    let targets = manifest
        .get("target")
        .and_then(Value::as_table)
        .into_iter()
        .flatten()
        .filter_map(|(target, value)| Some((Some(target.as_str()), value.as_table()?)));
    std::iter::once((None, manifest))
        .chain(targets)
        .flat_map(|(target, scope)| {
            [
                ("dependencies", "dependencies"),
                ("dev-dependencies", "dev_dependencies"),
                ("build-dependencies", "build_dependencies"),
            ]
            .into_iter()
            .filter_map(move |(group, legacy)| {
                let (key, table) = scope
                    .get(group)
                    .map(|table| (group, table))
                    .or_else(|| scope.get(legacy).map(|table| (legacy, table)))?;
                Some((key, table.as_table()?))
            })
            .flat_map(move |(group, table)| {
                table.iter().map(move |(key, value)| {
                    let location = target.map_or_else(
                        || format!("{group}.{key}"),
                        |target| format!("target.{target}.{group}.{key}"),
                    );
                    (location, key.as_str(), value)
                })
            })
        })
}

pub(in crate::code_graph) fn has_cargo_declarations(manifest: &Table) -> bool {
    declarations(manifest).next().is_some()
}

pub(in crate::code_graph) fn packages(
    manifest_path: &str,
    manifest: &Table,
    workspace_root: Option<&Table>,
    lockfile: Option<(&str, &str)>,
) -> Vec<ExternalPackage> {
    let workspace_manifest = workspace_root.unwrap_or(manifest);
    let workspace = workspace_manifest.get("workspace");
    let inherited = workspace.and_then(|workspace| workspace.get("dependencies"));
    let patches = ["crates-io", CRATES_IO_INDEX, CRATES_IO_SPARSE]
        .into_iter()
        .filter_map(|index| workspace_manifest.get("patch")?.get(index)?.as_table());
    let mut overrides = patches
        .flatten()
        .map(|(key, value)| string(value, "package").unwrap_or(key))
        .collect::<HashSet<_>>();
    if let Some(replacements) = workspace_manifest.get("replace").and_then(Value::as_table) {
        overrides.extend(
            replacements
                .keys()
                .filter_map(|key| key.split_once(':').map(|(name, _)| name)),
        );
    }
    let lock = lockfile.and_then(|(_, text)| toml::from_str::<Table>(text).ok());
    let entries = lock.as_ref().and_then(|lock| {
        if lock
            .get("version")
            .is_some_and(|version| !matches!(version.as_integer(), Some(1..=4)))
        {
            return None;
        }
        lock.get("package")?.as_array()
    });
    let local = manifest.get("package");
    let own_name = local.and_then(|package| string(package, "name"));
    let own_version = local.and_then(|package| {
        let declared = package.get("version")?;
        if declared.get("workspace").and_then(Value::as_bool) == Some(true) {
            string(workspace?.get("package")?, "version")
        } else {
            declared.as_str()
        }
    });
    let importer = entries.and_then(|entries| {
        let own_name = own_name?;
        let mut candidates = entries.iter().filter(|entry| {
            string(entry, "name") == Some(own_name)
                && entry.get("source").is_none()
                && own_version.is_none_or(|version| string(entry, "version") == Some(version))
        });
        let entry = candidates.next()?;
        candidates.next().is_none().then_some(entry)
    });
    let mut packages = Vec::new();
    for (key, name, declaration) in declarations(manifest) {
        let spec = if declaration.get("workspace").and_then(Value::as_bool) == Some(true) {
            let Some(spec) = inherited.and_then(|workspace| workspace.get(name)) else {
                if package_name(name, b"-_") {
                    packages.push(ExternalPackage::new(
                        Kind::Cargo,
                        name,
                        "workspace = true",
                        manifest_path,
                        key,
                        None,
                        VersionEvidence::Unresolved(
                            "Cargo workspace dependency declaration unavailable",
                        ),
                    ));
                }
                continue;
            };
            spec
        } else {
            declaration
        };
        if ["path", "git", "registry-index"]
            .iter()
            .any(|field| spec.get(field).is_some())
            || spec
                .get("registry")
                .is_some_and(|registry| registry.as_str() != Some("crates-io"))
        {
            continue;
        }
        let name = string(spec, "package").unwrap_or(name);
        if overrides.contains(name) || !package_name(name, b"-_") {
            continue;
        }
        let Some(version) = spec
            .as_str()
            .or_else(|| string(spec, "version"))
            .filter(|version| version_syntax(version))
        else {
            continue;
        };
        let evidence = if let Ok(requirement) = VersionReq::parse(version) {
            match (lockfile, entries, importer) {
                (None, _, _) => version
                    .trim()
                    .strip_prefix('=')
                    .and_then(|pin| Version::parse(pin.trim()).ok())
                    .map_or(
                        VersionEvidence::Unresolved("no applicable Cargo.lock found or readable"),
                        |pin| VersionEvidence::Declared(pin.to_string()),
                    ),
                (_, None, _) => {
                    VersionEvidence::Unresolved("Cargo.lock is malformed or unsupported")
                }
                (_, Some(_), None) if workspace_root.is_some() || own_name.is_some() => {
                    VersionEvidence::Unresolved(
                        "Cargo.lock does not identify this package importer",
                    )
                }
                (_, Some(entries), importer) => {
                    let Some(evidence) = locked_version(entries, importer, name, &requirement)
                    else {
                        continue;
                    };
                    evidence
                }
            }
        } else {
            VersionEvidence::Unresolved("Cargo version requirement is unsupported")
        };
        packages.push(ExternalPackage::new(
            Kind::Cargo,
            name,
            version,
            manifest_path,
            key,
            lockfile.map(|(path, _)| path),
            evidence,
        ));
    }
    packages
}

fn locked_version(
    entries: &[Value],
    importer: Option<&Value>,
    name: &str,
    requirement: &VersionReq,
) -> Option<VersionEvidence> {
    let references = importer.map(|entry| {
        entry
            .get("dependencies")
            .and_then(Value::as_array)
            .map_or(&[][..], Vec::as_slice)
    });
    let mut versions = HashSet::new();
    for entry in entries
        .iter()
        .filter(|entry| string(entry, "name") == Some(name))
    {
        let Some(raw) = string(entry, "version") else {
            continue;
        };
        let source = string(entry, "source");
        if references.is_some_and(|references| {
            !references
                .iter()
                .filter_map(Value::as_str)
                .any(|reference| refers_to(reference, name, raw, source))
        }) {
            continue;
        }
        let Ok(version) = Version::parse(raw) else {
            continue;
        };
        if requirement.matches(&version) {
            if !matches!(
                source.and_then(|source| source.split_once('+')),
                Some(
                    ("registry", CRATES_IO_INDEX | CRATES_IO_SPARSE) | ("sparse", CRATES_IO_SPARSE)
                )
            ) {
                return None;
            }
            versions.insert(version);
        }
    }
    Some(match versions.len() {
        0 => VersionEvidence::Unresolved("Cargo.lock has no matching direct dependency entry"),
        1 => VersionEvidence::Locked(versions.into_iter().next()?.to_string()),
        _ => VersionEvidence::Unresolved(
            "Cargo.lock has multiple matching versions for this dependency",
        ),
    })
}

fn refers_to(reference: &str, name: &str, version: &str, source: Option<&str>) -> bool {
    let mut parts = reference.splitn(3, ' ');
    parts.next() == Some(name)
        && parts.next().is_none_or(|value| value == version)
        && parts.next().is_none_or(|value| {
            value
                .strip_prefix('(')
                .and_then(|value| value.strip_suffix(')'))
                == source
        })
}
