use std::{
    fs,
    path::{Path, PathBuf},
};

/// Research skills based on the DOT framework (ictresearchmethods.nl, CC0).
const SKILLS: [(&str, &str); 6] = [
    (
        "dot-research-plan",
        include_str!("../skills/dot-research-plan/SKILL.md"),
    ),
    (
        "dot-library",
        include_str!("../skills/dot-library/SKILL.md"),
    ),
    ("dot-field", include_str!("../skills/dot-field/SKILL.md")),
    ("dot-lab", include_str!("../skills/dot-lab/SKILL.md")),
    (
        "dot-showroom",
        include_str!("../skills/dot-showroom/SKILL.md"),
    ),
    (
        "dot-workshop",
        include_str!("../skills/dot-workshop/SKILL.md"),
    ),
];

pub fn dir(app_data: &Path) -> PathBuf {
    app_data.join("builtin-skills")
}

/// Writes the bundled skills where Pi can load them, refreshing any that changed with an update.
pub fn install(app_data: &Path) -> Result<(), String> {
    for (name, text) in SKILLS {
        let folder = dir(app_data).join(name);
        let file = folder.join("SKILL.md");
        if fs::read_to_string(&file).is_ok_and(|current| current == text) {
            continue;
        }
        fs::create_dir_all(&folder)
            .and_then(|()| fs::write(&file, text))
            .map_err(|err| format!("Could not install the {name} skill: {err}"))?;
    }
    Ok(())
}
