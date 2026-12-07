const COMMANDS: &[&str] = &["get_runtime_config"];

fn main() {
    let manifest = tauri_build::AppManifest::new().commands(COMMANDS);
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(manifest))
        .expect("cannot prepare Tauri resources");
}
