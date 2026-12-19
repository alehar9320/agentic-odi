use std::path::{Path, PathBuf};
use std::process::{Child, Command};
use std::sync::Mutex;

use tauri::{Manager, RunEvent};

/// Child processes (MCP server + studio sidecar) owned by the desktop shell.
struct Sidecars(Mutex<Vec<Child>>);

/// Locate the repository root so the sidecar modules can be launched with the
/// project's `uv` environment. Prefers an explicit override, then walks up from
/// the current working directory looking for the two server packages.
fn find_repo_root() -> Option<PathBuf> {
    if let Ok(root) = std::env::var("AGENTIC_ODI_REPO_ROOT") {
        let path = PathBuf::from(root);
        if path.is_dir() {
            return Some(path);
        }
    }

    let mut dir = std::env::current_dir().ok()?;
    loop {
        if dir.join("apps/mcp-server").is_dir() && dir.join("apps/studio-api").is_dir() {
            return Some(dir);
        }
        if !dir.pop() {
            return None;
        }
    }
}

/// The Rust target triple the app was compiled for. Mirrors the directory name
/// `scripts/build_sidecars.sh` stages under `resources/sidecars/`.
fn target_triple() -> &'static str {
    if cfg!(all(target_os = "macos", target_arch = "aarch64")) {
        "aarch64-apple-darwin"
    } else if cfg!(all(target_os = "macos", target_arch = "x86_64")) {
        "x86_64-apple-darwin"
    } else if cfg!(all(target_os = "linux", target_arch = "x86_64")) {
        "x86_64-unknown-linux-gnu"
    } else if cfg!(all(target_os = "linux", target_arch = "aarch64")) {
        "aarch64-unknown-linux-gnu"
    } else if cfg!(all(target_os = "windows", target_arch = "x86_64")) {
        "x86_64-pc-windows-msvc"
    } else if cfg!(all(target_os = "windows", target_arch = "aarch64")) {
        "aarch64-pc-windows-msvc"
    } else {
        ""
    }
}

/// Directory holding the frozen sidecars shipped inside the app bundle.
/// Accepts both resource layouts Tauri can produce for the configured mapping.
fn bundled_sidecar_dir(app: &tauri::App) -> Option<PathBuf> {
    let resource_dir = app.path().resource_dir().ok()?;
    let triple = target_triple();
    if triple.is_empty() {
        return None;
    }
    [
        resource_dir.join("sidecars").join(triple),
        resource_dir.join("resources").join("sidecars").join(triple),
    ]
    .into_iter()
    .find(|candidate| candidate.is_dir())
}

fn sidecar_executable(dir: &Path, name: &str) -> PathBuf {
    let exe = if cfg!(windows) {
        format!("{name}.exe")
    } else {
        name.to_string()
    };
    dir.join(name).join(exe)
}

/// Spawn a frozen sidecar executable directly, pointing its database at the
/// OS app-data directory so an installed build never writes next to the cwd.
fn spawn_bundled(path: &Path, odi_db: &Path, studio_db: &Path) -> Option<Child> {
    match Command::new(path)
        .env("AGENTIC_ODI_DB", odi_db)
        .env("AGENTIC_ODI_STUDIO_DB", studio_db)
        .spawn()
    {
        Ok(child) => Some(child),
        Err(err) => {
            eprintln!("failed to spawn bundled sidecar {}: {err}", path.display());
            None
        }
    }
}

/// Spawn `uv run python -m <module>` from the given working directory.
fn spawn_module(cwd: &Path, module: &str) -> Option<Child> {
    match Command::new("uv")
        .arg("run")
        .arg("python")
        .arg("-m")
        .arg(module)
        .current_dir(cwd)
        .spawn()
    {
        Ok(child) => Some(child),
        Err(err) => {
            eprintln!("failed to spawn `{module}`: {err}");
            None
        }
    }
}

fn shutdown(children: &mut Vec<Child>) {
    for child in children.iter_mut() {
        let _ = child.kill();
        let _ = child.wait();
    }
    children.clear();
}

pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_updater::Builder::new().build())
        // The updater installs the new bundle; this plugin performs the
        // in-place relaunch that makes the staged update take effect.
        .plugin(tauri_plugin_process::init())
        // Remember where the window was and how big it was, so the small
        // default size only applies to the first launch. Size and position
        // only: decorations, fullscreen, and visibility stay the shell's
        // business, and restoring a stale `visible: false` would open nothing.
        .plugin(
            tauri_plugin_window_state::Builder::default()
                .with_state_flags(
                    tauri_plugin_window_state::StateFlags::SIZE
                        | tauri_plugin_window_state::StateFlags::POSITION
                        | tauri_plugin_window_state::StateFlags::MAXIMIZED,
                )
                .build(),
        )
        .manage(Sidecars(Mutex::new(Vec::new())))
        .setup(|app| {
            let state = app.state::<Sidecars>();
            let mut children = state.0.lock().expect("sidecar mutex poisoned");

            // Launch ladder: bundled sidecars → AGENTIC_ODI_REPO_ROOT → cwd
            // repo → standalone. A missing or incomplete bundle logs and falls
            // through; it never fakes a healthy sidecar.
            let mut started = false;
            if let Some(dir) = bundled_sidecar_dir(app) {
                match app.path().app_data_dir() {
                    Ok(app_data) => {
                        if let Err(err) = std::fs::create_dir_all(&app_data) {
                            eprintln!("could not create app data dir {}: {err}", app_data.display());
                        }
                        let odi_db = app_data.join("odi.db");
                        let studio_db = app_data.join("studio.db");
                        let mcp = sidecar_executable(&dir, "agentic-odi-mcp-server");
                        let studio = sidecar_executable(&dir, "agentic-odi-studio-api");
                        if mcp.is_file() && studio.is_file() {
                            if let Some(child) = spawn_bundled(&mcp, &odi_db, &studio_db) {
                                children.push(child);
                            }
                            if let Some(child) = spawn_bundled(&studio, &odi_db, &studio_db) {
                                children.push(child);
                            }
                            started = !children.is_empty();
                        } else {
                            eprintln!(
                                "bundled sidecars incomplete in {}: mcp={} studio={}; falling back",
                                dir.display(),
                                mcp.is_file(),
                                studio.is_file()
                            );
                        }
                    }
                    Err(err) => {
                        eprintln!("could not resolve app data dir: {err}; falling back");
                    }
                }
            }

            if !started {
                match find_repo_root() {
                    Some(cwd) => {
                        if let Some(child) = spawn_module(&cwd, "agentic_odi_mcp_server") {
                            children.push(child);
                        }
                        if let Some(child) = spawn_module(&cwd, "agentic_odi_studio_api.main") {
                            children.push(child);
                        }
                    }
                    None => {
                        eprintln!("could not locate repository root; Python sidecar was not started");
                    }
                }
            }
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|app_handle, event| {
            if let RunEvent::Exit = event {
                let state = app_handle.state::<Sidecars>();
                let mut children = match state.0.lock() {
                    Ok(guard) => guard,
                    Err(_) => return,
                };
                shutdown(&mut children);
            }
        });
}
