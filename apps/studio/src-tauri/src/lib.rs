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

/// Rust target triple, injected by `build.rs`, naming the staged sidecar dir.
const TARGET_TRIPLE: &str = env!("AGENTIC_ODI_TARGET_TRIPLE");

/// The bundled sidecars staged at `resources/sidecars/<triple>/`, if present.
fn bundled_sidecar_dir(app: &tauri::App) -> Option<PathBuf> {
    if TARGET_TRIPLE.is_empty() {
        return None;
    }
    let resource_dir = app.path().resource_dir().ok()?;
    [
        resource_dir.join("sidecars").join(TARGET_TRIPLE),
        resource_dir
            .join("resources")
            .join("sidecars")
            .join(TARGET_TRIPLE),
    ]
    .into_iter()
    .find(|dir| dir.is_dir())
}

fn sidecar_executable(dir: &Path, name: &str) -> PathBuf {
    let exe = if cfg!(windows) {
        format!("{name}.exe")
    } else {
        name.to_string()
    };
    dir.join(name).join(exe)
}

/// Spawn a frozen sidecar with DB paths pinned to the OS app-data dir, so the
/// bundled app never writes a cwd-relative store.
fn spawn_bundled(exe: &Path, app_data: &Path) -> Option<Child> {
    match Command::new(exe)
        .env("AGENTIC_ODI_DB", app_data.join("odi.db"))
        .env("AGENTIC_ODI_STUDIO_DB", app_data.join("studio.db"))
        .spawn()
    {
        Ok(child) => Some(child),
        Err(err) => {
            eprintln!("failed to spawn bundled sidecar {}: {err}", exe.display());
            None
        }
    }
}

/// Start both bundled sidecars. Returns false (and leaves `children` empty) if
/// the set is incomplete or any spawn fails, so the caller can fall back to the
/// development `uv` path.
fn start_bundled_sidecars(app: &tauri::App, dir: &Path, children: &mut Vec<Child>) -> bool {
    let api = sidecar_executable(dir, "agentic-odi-studio-api");
    let mcp = sidecar_executable(dir, "agentic-odi-mcp-server");
    let missing: Vec<&str> = [
        ("agentic-odi-studio-api", &api),
        ("agentic-odi-mcp-server", &mcp),
    ]
    .into_iter()
    .filter(|(_, path)| !path.is_file())
    .map(|(name, _)| name)
    .collect();
    if !missing.is_empty() {
        eprintln!(
            "bundled sidecars incomplete under {}: missing {}",
            dir.display(),
            missing.join(", ")
        );
        return false;
    }

    let app_data = match app.path().app_data_dir() {
        Ok(path) => path,
        Err(err) => {
            eprintln!("could not resolve app data dir for bundled sidecars: {err}");
            return false;
        }
    };
    if let Err(err) = std::fs::create_dir_all(&app_data) {
        eprintln!(
            "could not create app data dir {}: {err}",
            app_data.display()
        );
        return false;
    }

    for exe in [&mcp, &api] {
        match spawn_bundled(exe, &app_data) {
            Some(child) => children.push(child),
            None => {
                // Never leave a half-set running; the caller falls back to dev.
                shutdown(children);
                return false;
            }
        }
    }
    true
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

            // Launch ladder: bundled sidecars -> AGENTIC_ODI_REPO_ROOT / cwd
            // repo -> standalone. A missing or half-bundled set logs and falls
            // through; it never fakes a healthy sidecar.
            let bundled_started = match bundled_sidecar_dir(app) {
                Some(dir) => start_bundled_sidecars(app, &dir, &mut children),
                None => false,
            };

            if !bundled_started {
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
                        eprintln!("no bundled sidecar or repository root; running standalone");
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
