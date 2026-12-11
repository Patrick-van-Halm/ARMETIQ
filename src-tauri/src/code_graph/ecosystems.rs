#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) enum Ecosystem {
    Cargo,
    Go,
    Python,
}

pub(super) const MANIFESTS: &[(&str, Ecosystem)] = &[
    ("Cargo.toml", Ecosystem::Cargo),
    ("go.mod", Ecosystem::Go),
    ("pyproject.toml", Ecosystem::Python),
];

#[derive(Default)]
pub(super) struct Package {
    pub(super) name: Option<String>,
    pub(super) dependencies: Vec<String>,
}

pub(super) fn parse(ecosystem: Ecosystem, text: &str) -> Option<Package> {
    let mut package = match ecosystem {
        Ecosystem::Cargo => cargo(&toml::from_str(text).ok()?),
        Ecosystem::Go => go(text)?,
        Ecosystem::Python => python(&toml::from_str(text).ok()?),
    };
    package.dependencies.sort_unstable();
    package.dependencies.dedup();
    Some(package)
}

fn cargo(manifest: &toml::Table) -> Package {
    let mut package = Package {
        name: manifest
            .get("package")
            .and_then(|package| package.get("name"))
            .and_then(toml::Value::as_str)
            .map(str::to_owned),
        ..Package::default()
    };
    let targets = manifest
        .get("target")
        .and_then(toml::Value::as_table)
        .into_iter()
        .flat_map(|targets| targets.values().filter_map(toml::Value::as_table));
    for scope in std::iter::once(manifest).chain(targets) {
        for (group, legacy) in [
            ("dependencies", "dependencies"),
            ("dev-dependencies", "dev_dependencies"),
            ("build-dependencies", "build_dependencies"),
        ] {
            let Some(dependencies) = scope
                .get(group)
                .or_else(|| scope.get(legacy))
                .and_then(toml::Value::as_table)
            else {
                continue;
            };
            for (key, spec) in dependencies {
                // An inherited key may be an alias; this manifest alone cannot resolve it.
                if spec.get("workspace").and_then(toml::Value::as_bool) == Some(true) {
                    continue;
                }
                if let Some(name) = spec.get("package").and_then(toml::Value::as_str) {
                    package.dependencies.push(name.to_owned());
                } else if spec.is_str() || spec.is_table() {
                    package.dependencies.push(key.clone());
                }
            }
        }
    }
    package
}

fn go(text: &str) -> Option<Package> {
    let mut package = Package::default();
    let mut block = None;
    for line in text.lines() {
        let line = line.split_once("//").map_or(line, |(code, _)| code);
        if block.is_none()
            && let Some(directive) = line.trim_end().strip_suffix('(').map(str::trim)
            && directive.split_ascii_whitespace().count() == 1
        {
            block = Some(directive == "require");
            continue;
        }
        let mut words = line.split_ascii_whitespace();
        match (block, words.next(), words.next(), words.next()) {
            (Some(_), Some(")"), None, None) => block = None,
            (None, Some("module"), Some(path), None) => package.name = go_path(path),
            (Some(true), Some(path), Some(_), None)
            | (None, Some("require"), Some(path), Some(_))
                if words.next().is_none() =>
            {
                package.dependencies.extend(go_path(path));
            }
            _ => {}
        }
    }
    (package.name.is_some() || !package.dependencies.is_empty()).then_some(package)
}

fn go_path(token: &str) -> Option<String> {
    let path = if token.starts_with('"') {
        token.strip_prefix('"')?.strip_suffix('"')?
    } else if token.starts_with('`') {
        token.strip_prefix('`')?.strip_suffix('`')?
    } else {
        token
    };
    (!path.is_empty() && !path.contains(['"', '`', '\\', '(', ')'])).then(|| path.to_owned())
}

fn python(manifest: &toml::Table) -> Package {
    let project = manifest.get("project");
    let poetry = manifest.get("tool").and_then(|tool| tool.get("poetry"));
    let mut package = Package {
        name: project
            .and_then(|project| project.get("name"))
            .or_else(|| poetry.and_then(|poetry| poetry.get("name")))
            .and_then(toml::Value::as_str)
            .and_then(python_name),
        ..Package::default()
    };
    let groups = [
        project.and_then(|project| project.get("optional-dependencies")),
        manifest.get("dependency-groups"),
    ];
    for requirements in project
        .and_then(|project| project.get("dependencies"))
        .into_iter()
        .chain(groups.into_iter().flatten().flat_map(table_values))
    {
        if let Some(requirements) = requirements.as_array() {
            package.dependencies.extend(
                requirements
                    .iter()
                    .filter_map(toml::Value::as_str)
                    .filter_map(python_requirement_name),
            );
        }
    }
    if let Some(poetry) = poetry {
        for dependencies in [poetry.get("dependencies"), poetry.get("dev-dependencies")]
            .into_iter()
            .flatten()
            .chain(
                poetry
                    .get("group")
                    .into_iter()
                    .flat_map(table_values)
                    .filter_map(|group| group.get("dependencies")),
            )
            .filter_map(toml::Value::as_table)
        {
            package.dependencies.extend(
                dependencies
                    .keys()
                    .filter(|name| !name.eq_ignore_ascii_case("python"))
                    .filter_map(|name| python_name(name)),
            );
        }
    }
    package
}

fn table_values(value: &toml::Value) -> impl Iterator<Item = &toml::Value> {
    value
        .as_table()
        .into_iter()
        .flat_map(|table| table.values())
}

fn python_requirement_name(requirement: &str) -> Option<String> {
    let requirement = requirement.trim_start();
    let end = requirement
        .find(|c: char| !c.is_ascii_alphanumeric() && !matches!(c, '-' | '_' | '.'))
        .unwrap_or(requirement.len());
    let tail = requirement[end..].trim_start();
    if tail.is_empty() || tail.starts_with(['[', '(', '@', ';', '<', '>', '=', '!', '~']) {
        python_name(&requirement[..end])
    } else {
        None
    }
}

fn python_name(name: &str) -> Option<String> {
    let bytes = name.as_bytes();
    if !bytes.first()?.is_ascii_alphanumeric()
        || !bytes.last()?.is_ascii_alphanumeric()
        || !bytes
            .iter()
            .all(|&b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.'))
    {
        return None;
    }
    Some(
        name.split(['-', '_', '.'])
            .filter(|part| !part.is_empty())
            .collect::<Vec<_>>()
            .join("-")
            .to_ascii_lowercase(),
    )
}

#[cfg(test)]
mod tests {
    use super::{Ecosystem, parse};

    #[test]
    fn cargo_matches_package_names_not_aliases_or_workspace_catalog_entries() {
        let package = parse(
            Ecosystem::Cargo,
            r#"
                [package]
                name = "consumer"
                [dependencies]
                old = { package = "actual", path = "../actual" }
                inherited.workspace = true
                [workspace.dependencies]
                unused = "1"
                [target.'cfg(unix)'.dev-dependencies]
                helper = "1"
            "#,
        )
        .unwrap();
        assert_eq!(package.name.as_deref(), Some("consumer"));
        assert_eq!(package.dependencies, ["actual", "helper"]);
    }

    #[test]
    fn go_reads_simple_and_block_requires_but_not_replacements() {
        let package = parse(
            Ecosystem::Go,
            r#"
                module "example.org/consumer"
                require example.org/direct v1.0.0
                require(
                    example.org/block/v2 v2.1.0 // indirect
                )
                replace (
                    example.org/block/v2 v2.1.0 => example.org/fork/v2 v2.1.0
                )
            "#,
        )
        .unwrap();
        assert_eq!(package.name.as_deref(), Some("example.org/consumer"));
        assert_eq!(
            package.dependencies,
            ["example.org/block/v2", "example.org/direct"]
        );
    }

    #[test]
    fn python_matches_normalized_distribution_names_across_requirement_groups() {
        let package = parse(
            Ecosystem::Python,
            r#"
                [project]
                name = "My_.-Package"
                dependencies = ["Foo_Bar[extra]>=1; python_version >= '3.10'", "remote @ https://example.org/pkg"]
                [project.optional-dependencies]
                docs = ["FOO.bar", "docs_theme"]
                [dependency-groups]
                dev = ["Test_Tool", { include-group = "style" }]
                style = ["Linter"]
                [tool.poetry.group.dev.dependencies]
                Scoped_Tool = "*"
            "#,
        )
        .unwrap();
        assert_eq!(package.name.as_deref(), Some("my-package"));
        assert_eq!(
            package.dependencies,
            [
                "docs-theme",
                "foo-bar",
                "linter",
                "remote",
                "scoped-tool",
                "test-tool"
            ]
        );
    }
}
