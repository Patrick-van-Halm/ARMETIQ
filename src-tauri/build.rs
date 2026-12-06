fn main() {
    for input in [
        "src/web-html.js",
        "../tools/bundle-web-html.mjs",
        "../package-lock.json",
    ] {
        println!("cargo:rerun-if-changed={input}");
    }
    let bundled =
        std::path::PathBuf::from(std::env::var_os("OUT_DIR").unwrap()).join("web-html.js");
    let status = std::process::Command::new("node")
        .current_dir("..")
        .arg("tools/bundle-web-html.mjs")
        .arg(bundled)
        .status()
        .expect("Node.js is required to build ARMETIQ; run npm ci before building");
    assert!(
        status.success(),
        "Could not bundle HTML conversion; run npm ci before building"
    );
    tauri_build::build();
}
