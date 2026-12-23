use super::*;
use std::cell::RefCell;

const FILES: [(&str, &str); 15] = [
    (
        "package.json",
        r#"{"workspaces":["packages/*","!packages/skip"],"dependencies":{"alias":"npm:@scope/actual@^1","shared":"^1"}}"#,
    ),
    (
        "packages/member/package.json",
        r#"{"dependencies":{"shared":"^2","root-only":"^1"}}"#,
    ),
    (
        "packages/skip/package.json",
        r#"{"dependencies":{"shared":"^1"}}"#,
    ),
    (
        "another/package.json",
        r#"{"dependencies":{"shared":"^1"}}"#,
    ),
    (
        "with\nnewline/go.mod",
        "module example.test/owner\nrequire example.test/direct v1.2.3\n",
    ),
    (
        "cargo/Cargo.toml",
        "[workspace]\nmembers = ['member']\n[workspace.dependencies]\ndirect = '1'\n",
    ),
    (
        "cargo/member/Cargo.toml",
        "[package]\nname = 'member'\nversion = '0.1.0'\n[dependencies]\ndirect.workspace = true\n",
    ),
    (
        "cargo/unlisted/Cargo.toml",
        "[package]\nname = 'standalone'\nversion = '0.1.0'\n[dependencies]\ndirect = '1'\n",
    ),
    (
        "package-lock.json",
        r#"{"lockfileVersion":3,"packages":{
            "":{"dependencies":{"alias":"npm:@scope/actual@^1","shared":"^1"}},
            "packages/member":{"dependencies":{"shared":"^2"}},
            "node_modules/alias":{"name":"@scope/actual","version":"1.0.0"},
            "node_modules/shared":{"version":"1.1.0"},
            "node_modules/root-only":{"version":"1.4.0"},
            "packages/member/node_modules/shared":{"version":"2.2.0"}
        }}"#,
    ),
    (
        "packages/skip/package-lock.json",
        r#"{"lockfileVersion":1,"dependencies":{"shared":{"version":"1.2.0"}}}"#,
    ),
    (
        "another/npm-shrinkwrap.json",
        r#"{"lockfileVersion":1,"dependencies":{"shared":{"version":"1.3.0"}}}"#,
    ),
    (
        "another/package-lock.json",
        r#"{"lockfileVersion":1,"dependencies":{"shared":{"version":"1.9.0"}}}"#,
    ),
    (
        "cargo/Cargo.lock",
        r#"
            version = 4
            [[package]]
            name = 'member'
            version = '0.1.0'
            dependencies = ['direct 1.2.0']
            [[package]]
            name = 'direct'
            version = '1.2.0'
            source = 'registry+https://github.com/rust-lang/crates.io-index'
            [[package]]
            name = 'direct'
            version = '1.9.0'
            source = 'registry+https://github.com/rust-lang/crates.io-index'
        "#,
    ),
    ("source.ts", "import './unrelated'"),
    ("unrelated/Cargo.lock", "unrelated"),
];

#[test]
fn package_versions_stay_with_their_manifest_and_importer() {
    let mut files = BTreeMap::from(FILES);
    let eligible = eligible_files(&files);
    let requests = RefCell::new(Vec::new());
    let packages = scan(&files, &eligible, &requests);
    assert_npm_ownership(&packages);
    assert_registry_ownership(&packages);
    assert!(!requests.borrow().iter().any(|path| matches!(
        path.as_str(),
        "source.ts"
            | "unrelated/Cargo.lock"
            | "another/package-lock.json"
            | "cargo/member/Cargo.lock"
    )));

    files.remove("packages/skip/package-lock.json");
    requests.borrow_mut().clear();
    let packages = scan(&files, &eligible, &requests);
    let missing = packages
        .iter()
        .find(|row| row.manifest_path == "packages/skip/package.json")
        .unwrap();
    assert!(missing.version.is_none());
    assert!(missing.lockfile.is_none());
    assert!(missing.version_reason.is_some());
}

fn eligible_files(files: &BTreeMap<&str, &str>) -> Vec<String> {
    files
        .keys()
        .filter(|path| {
            !path.ends_with(".lock")
                && !path.ends_with("-lock.json")
                && !path.ends_with("-shrinkwrap.json")
        })
        .map(|path| (*path).to_owned())
        .collect()
}

fn scan(
    files: &BTreeMap<&str, &str>,
    eligible: &[String],
    requests: &RefCell<Vec<String>>,
) -> Vec<ExternalPackage> {
    let git = |args: &[&str]| {
        let paths = args
            .iter()
            .skip(11)
            .map(|arg| arg.strip_prefix(":(top,literal)").unwrap());
        let mut output = String::new();
        for path in paths {
            requests.borrow_mut().push(path.to_owned());
            if let Some(text) = files.get(path) {
                for line in text.lines() {
                    output.push_str(path);
                    output.push('\0');
                    output.push_str(line);
                    output.push('\n');
                }
            }
        }
        (!output.is_empty()).then_some(output)
    };
    let manifests = read(eligible.iter().map(String::as_str), git);
    assert!(
        !requests
            .borrow()
            .iter()
            .any(|path| path.ends_with(".lock") || path.ends_with("-lock.json"))
    );
    manifests.external_packages(git)
}

fn assert_npm_ownership(packages: &[ExternalPackage]) {
    let package = |path, name| {
        packages
            .iter()
            .find(|row| row.manifest_path == path && row.name == name)
            .unwrap()
    };
    let alias = package("package.json", "@scope/actual");
    assert_eq!(alias.aliases, ["alias"]);
    assert_eq!(alias.declaration_key, "dependencies.alias");
    assert_eq!(alias.lockfile.as_deref(), Some("package-lock.json"));
    assert_eq!(alias.version.as_deref(), Some("1.0.0"));
    assert_eq!(
        package("package.json", "shared").version.as_deref(),
        Some("1.1.0")
    );
    assert_eq!(
        package("packages/member/package.json", "shared")
            .version
            .as_deref(),
        Some("2.2.0")
    );
    assert!(
        package("packages/member/package.json", "root-only")
            .version_reason
            .is_some()
    );
    assert_eq!(
        package("packages/skip/package.json", "shared")
            .version
            .as_deref(),
        Some("1.2.0")
    );
    assert_eq!(
        package("another/package.json", "shared").version.as_deref(),
        Some("1.3.0")
    );
}

fn assert_registry_ownership(packages: &[ExternalPackage]) {
    let package = |path, name| {
        packages
            .iter()
            .find(|row| row.manifest_path == path && row.name == name)
            .unwrap()
    };
    assert_eq!(
        package("with\nnewline/go.mod", "example.test/direct")
            .version
            .as_deref(),
        Some("v1.2.3")
    );
    assert_eq!(
        package("cargo/member/Cargo.toml", "direct")
            .version
            .as_deref(),
        Some("1.2.0")
    );
    assert_eq!(
        package("cargo/member/Cargo.toml", "direct")
            .lockfile
            .as_deref(),
        Some("cargo/Cargo.lock")
    );
    assert!(
        package("cargo/unlisted/Cargo.toml", "direct")
            .version_reason
            .is_some()
    );
}
