use std::collections::{HashMap, HashSet};

use semver::{Version, VersionReq};
use toml::{Table, Value};

use super::ecosystems::Ecosystem;

type Dependency = (String, Option<String>, String);

pub(super) fn parse(
    ecosystem: Ecosystem,
    manifest: &str,
    lockfile: Option<&str>,
) -> Vec<Dependency> {
    let mut dependencies = match ecosystem {
        Ecosystem::Cargo => toml::from_str(manifest)
            .ok()
            .map_or_else(Vec::new, |manifest| cargo(&manifest, lockfile)),
        Ecosystem::Go => go(manifest),
        Ecosystem::Python => toml::from_str(manifest).ok().map_or_else(Vec::new, python),
    };
    dependencies.sort_unstable();
    dependencies.dedup();
    dependencies
}

fn table_values(value: Option<&Value>) -> impl Iterator<Item = &Value> {
    value
        .and_then(Value::as_table)
        .into_iter()
        .flat_map(Table::values)
}

const CRATES_IO_INDEX: &str = "https://github.com/rust-lang/crates.io-index";
const CRATES_IO_SPARSE: &str = "https://index.crates.io/";

fn cargo(manifest: &Table, lockfile: Option<&str>) -> Vec<Dependency> {
    let lock = lockfile.and_then(|text| toml::from_str::<Table>(text).ok());
    let mut locked = HashMap::<_, Vec<_>>::new();
    for package in lock
        .as_ref()
        .and_then(|lock| lock.get("package"))
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
    {
        if let (Some(name), Some(version)) = (string(package, "name"), string(package, "version"))
            && let Ok(version) = Version::parse(version)
        {
            let public = matches!(
                string(package, "source").and_then(|source| source.split_once('+')),
                Some(
                    ("registry", CRATES_IO_INDEX | CRATES_IO_SPARSE) | ("sparse", CRATES_IO_SPARSE)
                )
            );
            locked.entry(name).or_default().push((version, public));
        }
    }

    let patches = ["crates-io", CRATES_IO_INDEX, CRATES_IO_SPARSE]
        .into_iter()
        .filter_map(|index| manifest.get("patch")?.get(index)?.as_table());
    let mut overrides = HashSet::new();
    for patch in patches {
        overrides.extend(
            patch
                .iter()
                .map(|(key, value)| string(value, "package").unwrap_or(key)),
        );
    }
    if let Some(replacements) = manifest.get("replace").and_then(Value::as_table) {
        overrides.extend(
            replacements
                .keys()
                .filter_map(|key| key.split_once(':').map(|(name, _)| name)),
        );
    }

    let workspace = manifest
        .get("workspace")
        .and_then(|workspace| workspace.get("dependencies"));
    let mut dependencies = Vec::new();
    let targets = table_values(manifest.get("target")).filter_map(Value::as_table);
    for scope in std::iter::once(manifest).chain(targets) {
        for (group, legacy) in [
            ("dependencies", "dependencies"),
            ("dev-dependencies", "dev_dependencies"),
            ("build-dependencies", "build_dependencies"),
        ] {
            let Some(entries) = scope
                .get(group)
                .or_else(|| scope.get(legacy))
                .and_then(Value::as_table)
            else {
                continue;
            };
            for (key, declaration) in entries {
                let spec = if declaration.get("workspace").and_then(Value::as_bool) == Some(true) {
                    let Some(spec) = workspace.and_then(|workspace| workspace.get(key)) else {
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
                let name = string(spec, "package").unwrap_or(key);
                if overrides.contains(name) || !package_name(name, b"-_") {
                    continue;
                }
                let Some(version) = spec.as_str().or_else(|| string(spec, "version")) else {
                    continue;
                };
                let Ok(requirement) = VersionReq::parse(version) else {
                    continue;
                };
                let candidates = locked
                    .get(name)
                    .into_iter()
                    .flatten()
                    .filter(|(version, _)| requirement.matches(version));
                if candidates.clone().any(|(_, public)| !public) {
                    continue;
                }
                let mut versions = candidates.map(|(version, _)| version);
                let exact = match versions.next() {
                    Some(candidate) => versions
                        .all(|other| other == candidate)
                        .then(|| candidate.to_string()),
                    None => version
                        .trim()
                        .strip_prefix('=')
                        .and_then(|pin| Version::parse(pin.trim()).ok())
                        .map(|pin| pin.to_string()),
                };
                dependencies.push((name.to_owned(), exact, version.to_owned()));
            }
        }
    }
    dependencies
}

fn go(manifest: &str) -> Vec<Dependency> {
    let mut requirements = Vec::new();
    let mut overrides = HashSet::new();
    let mut block = None;
    for line in manifest.lines() {
        let code = line.split_once("//").map_or(line, |(code, _)| code);
        let words: Vec<_> = code.split_ascii_whitespace().collect();
        match (block, words.as_slice()) {
            (_, [")"]) => block = None,
            (None, [directive, "("]) => block = Some(*directive),
            (None, [directive]) if directive.ends_with('(') => {
                block = directive.strip_suffix('(');
            }
            _ => {
                let (directive, args) = if let Some(directive) = block {
                    (directive, words.as_slice())
                } else if let Some((directive, args)) = words.split_first() {
                    (*directive, args)
                } else {
                    continue;
                };
                match (directive, args) {
                    ("require", [path, version]) => {
                        requirements.push((go_token(path), go_token(version)))
                    }
                    ("replace", [path, "=>", ..]) => {
                        overrides.insert((go_token(path), None));
                    }
                    ("replace", [path, version, "=>", ..]) | ("exclude", [path, version]) => {
                        overrides.insert((go_token(path), Some(go_token(version))));
                    }
                    _ => {}
                }
            }
        }
    }
    requirements
        .into_iter()
        .filter(|(path, version)| {
            !overrides.contains(&(*path, None))
                && !overrides.contains(&(*path, Some(*version)))
                && path
                    .split('/')
                    .next()
                    .is_some_and(|host| host.contains('.'))
                && path.split('/').all(|segment| {
                    !matches!(segment, "." | "..")
                        && !segment.is_empty()
                        && segment
                            .bytes()
                            .all(|byte| byte.is_ascii_alphanumeric() || b".-_~".contains(&byte))
                })
                && version
                    .strip_prefix('v')
                    .is_some_and(|version| Version::parse(version).is_ok())
        })
        .map(|(path, version)| {
            (
                path.to_owned(),
                Some(version.to_owned()),
                version.to_owned(),
            )
        })
        .collect()
}

fn go_token(token: &str) -> &str {
    token
        .strip_prefix('"')
        .and_then(|path| path.strip_suffix('"'))
        .or_else(|| {
            token
                .strip_prefix('`')
                .and_then(|path| path.strip_suffix('`'))
        })
        .unwrap_or(token)
}

fn python(manifest: Table) -> Vec<Dependency> {
    let project = manifest.get("project");
    let poetry = manifest.get("tool").and_then(|tools| tools.get("poetry"));
    let uv = manifest.get("tool").and_then(|tools| tools.get("uv"));
    // Implicit dependencies can come from any configured non-explicit index.
    let poetry_index = poetry
        .and_then(|poetry| poetry.get("source"))
        .and_then(Value::as_array);
    let uv_index = uv.and_then(|uv| uv.get("index")).and_then(Value::as_array);
    if poetry_index.into_iter().flatten().any(|index| {
        let builtin = string(index, "name").is_some_and(|name| name.eq_ignore_ascii_case("pypi"))
            && index.get("url").is_none();
        !builtin && string(index, "priority") != Some("explicit")
    }) || uv_index
        .into_iter()
        .flatten()
        .any(|index| index.get("explicit").and_then(Value::as_bool) != Some(true))
        || uv.is_some_and(|uv| {
            ["index-url", "extra-index-url", "find-links"]
                .iter()
                .any(|name| uv.get(name).is_some())
                || uv.get("no-index").and_then(Value::as_bool) == Some(true)
        })
    {
        return Vec::new();
    }

    let mut dependencies = Vec::new();
    let mut custom = HashSet::new();
    if let Some(sources) = uv
        .and_then(|uv| uv.get("sources"))
        .and_then(Value::as_table)
    {
        custom.extend(sources.keys().filter_map(|name| python_name(name)));
    }
    if let Some(poetry) = poetry {
        for entries in [poetry.get("dependencies"), poetry.get("dev-dependencies")]
            .into_iter()
            .flatten()
            .chain(table_values(poetry.get("group")).filter_map(|group| group.get("dependencies")))
            .filter_map(Value::as_table)
        {
            for (name, spec) in entries {
                let Some(name) = python_name(name).filter(|name| name != "python") else {
                    continue;
                };
                let version = spec.as_str().or_else(|| {
                    let table = spec.as_table()?;
                    table
                        .keys()
                        .all(|key| {
                            matches!(
                                key.as_str(),
                                "version"
                                    | "extras"
                                    | "markers"
                                    | "python"
                                    | "platform"
                                    | "optional"
                                    | "allow-prereleases"
                            )
                        })
                        .then(|| string(spec, "version"))
                        .flatten()
                });
                if let Some(version) = version.filter(|version| version_syntax(version)) {
                    let exact = python_pin(version.trim().strip_prefix("==").unwrap_or(version));
                    dependencies.push((name, exact, version.to_owned()));
                } else {
                    custom.insert(name);
                }
            }
        }
    }
    for requirements in project
        .and_then(|project| project.get("dependencies"))
        .into_iter()
        .chain(table_values(
            project.and_then(|project| project.get("optional-dependencies")),
        ))
        .chain(table_values(manifest.get("dependency-groups")))
        .filter_map(Value::as_array)
    {
        dependencies.extend(
            requirements
                .iter()
                .filter_map(Value::as_str)
                .filter_map(|requirement| python_requirement(requirement, &mut custom)),
        );
    }
    dependencies.retain(|(name, _, _)| !custom.contains(name));
    dependencies
}

fn python_requirement(requirement: &str, custom: &mut HashSet<String>) -> Option<Dependency> {
    // Markers do not change the declared version and can contain arbitrary strings.
    let spec = requirement.split(';').next()?.trim();
    let end = spec
        .find(|c: char| !c.is_ascii_alphanumeric() && !matches!(c, '-' | '_' | '.'))
        .unwrap_or(spec.len());
    let name = python_name(&spec[..end])?;
    let mut constraint = spec[end..].trim();
    if let Some(extras) = constraint.strip_prefix('[') {
        let (extras, rest) = extras.split_once(']')?;
        if !extras
            .split(',')
            .all(|extra| package_name(extra.trim(), b"-_."))
        {
            return None;
        }
        constraint = rest.trim();
    }
    if constraint.starts_with('@') {
        custom.insert(name);
        return None;
    }
    if let Some(inner) = constraint.strip_prefix('(') {
        constraint = inner.strip_suffix(')')?.trim();
    }
    if !constraint.is_empty()
        && (!constraint.starts_with(['<', '>', '=', '!', '~']) || !version_syntax(constraint))
    {
        return None;
    }
    let exact = constraint.strip_prefix("==").and_then(python_pin);
    Some((name, exact, spec.to_owned()))
}

fn python_name(name: &str) -> Option<String> {
    (package_name(name, b"-_.") && name.as_bytes().last()?.is_ascii_alphanumeric()).then(|| {
        name.split(['-', '_', '.'])
            .filter(|part| !part.is_empty())
            .collect::<Vec<_>>()
            .join("-")
            .to_ascii_lowercase()
    })
}

fn package_name(name: &str, punctuation: &[u8]) -> bool {
    name.as_bytes()
        .first()
        .is_some_and(u8::is_ascii_alphanumeric)
        && name
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || punctuation.contains(&byte))
}

fn version_syntax(spec: &str) -> bool {
    !spec.trim().is_empty()
        && spec
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || b" ._+-*!,<>=^~|".contains(&byte))
}

fn python_pin(version: &str) -> Option<String> {
    let version = version.trim();
    // Only plain release pins are recognized without a PEP 440 parser.
    version
        .split('.')
        .all(|part| !part.is_empty() && part.bytes().all(|byte| byte.is_ascii_digit()))
        .then(|| version.to_owned())
}

fn string<'a>(value: &'a Value, key: &str) -> Option<&'a str> {
    value.get(key)?.as_str()
}

#[cfg(test)]
mod tests {
    use super::{Ecosystem, parse};

    #[test]
    fn cargo_only_reports_public_crates_and_does_not_guess_a_matching_lock_version() {
        let manifest = r#"
            [dependencies]
            alias = { package = "actual", version = "1" }
            broad = "1"
            private = { version = "1", registry = "internal" }
            local = { version = "1", path = "../local" }
            git = { version = "1", git = "https://example.test/repo" }
            patched = "1"
            stale = "2"
            [patch.crates-io]
            patched.path = "../patched"
        "#;
        let lock = r#"
            [[package]]
            name = "actual"
            version = "1.2.3"
            source = "registry+https://github.com/rust-lang/crates.io-index"
            [[package]]
            name = "broad"
            version = "1.0.0"
            source = "registry+https://github.com/rust-lang/crates.io-index"
            [[package]]
            name = "broad"
            version = "1.2.3"
            source = "registry+https://github.com/rust-lang/crates.io-index"
            [[package]]
            name = "stale"
            version = "1.0.0"
            source = "registry+https://github.com/rust-lang/crates.io-index"
        "#;
        assert_eq!(
            parse(Ecosystem::Cargo, manifest, Some(lock)),
            vec![
                ("actual".into(), Some("1.2.3".into()), "1".into()),
                ("broad".into(), None, "1".into()),
                ("stale".into(), None, "2".into()),
            ]
        );
    }

    #[test]
    fn go_retains_exact_requirements_except_applicable_replacements() {
        let manifest = "module example.test/app\nrequire (\nexample.test/local v1.0.0\nexample.test/keep v1.2.3 // indirect\n)\nrequire example.test/fork v1.0.0\nreplace(\nexample.test/local => ../local\nexample.test/keep v1.0.0 => ../old\n)\nreplace example.test/fork v1.0.0 => example.test/other v1.0.1";
        assert_eq!(
            parse(Ecosystem::Go, manifest, None),
            vec![(
                "example.test/keep".into(),
                Some("v1.2.3".into()),
                "v1.2.3".into()
            ),]
        );
    }

    #[test]
    fn python_retains_groups_and_pins_without_linking_direct_or_custom_sources() {
        let manifest = r#"
            [project]
            dependencies = ["Foo_Bar[extra] == 1.2 ; python_version >= '3.10'", "other @ https://example.test/private.whl", "internal>=1"]
            [project.optional-dependencies]
            docs = ["Sphinx==7.*"]
            [dependency-groups]
            lint = [{include-group = "docs"}, "ruff >= 0.9"]
            [tool.poetry.dependencies]
            python = ">=3.10"
            poetry-only = "2.0"
            internal = {version = "1", source = "private"}
        "#;
        assert_eq!(
            parse(Ecosystem::Python, manifest, None),
            vec![
                (
                    "foo-bar".into(),
                    Some("1.2".into()),
                    "Foo_Bar[extra] == 1.2".into()
                ),
                ("poetry-only".into(), Some("2.0".into()), "2.0".into()),
                ("ruff".into(), None, "ruff >= 0.9".into()),
                ("sphinx".into(), None, "Sphinx==7.*".into()),
            ]
        );
    }
}
