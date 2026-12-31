use std::path::{Path, PathBuf};
use std::process::{Child, Command};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use tauri::{Manager, RunEvent};

/// Child processes (MCP server + studio sidecar) owned by the desktop shell.
struct Sidecars(Mutex<Vec<Child>>);

/// The splash window declared in `tauri.conf.json`, up at launch and closed on
/// the handover to `main`.
const SPLASH_WINDOW: &str = "splashscreen";

/// The shortest time the splash stays up, measured from when it becomes
/// visible rather than from the frontend's report. A branded frame that a fast
/// boot blinks past is worse than no splash at all.
const SPLASH_MIN_VISIBLE: Duration = Duration::from_millis(900);

/// Below this, the boot was so fast the splash barely painted: holding it for the
/// minimum would be pure added delay, so the handover happens at once.
const SPLASH_SKIP_BELOW: Duration = Duration::from_millis(250);

/// The longest the splash may hold the app back. A frontend that never reports —
/// a bundle that failed to load, a crashed renderer — still gets a window.
const SPLASH_MAX_WAIT: Duration = Duration::from_secs(8);

/// The opt-out. Set `AGENTIC_ODI_SPLASH=off` (or `0`) to launch straight into
/// `main`, with no splash window at all.
const SPLASH_ENV: &str = "AGENTIC_ODI_SPLASH";

/// Whether the splash is wanted. Anything but an explicit "off"/"0" keeps it on,
/// so a typo cannot silently disable the branding.
fn splash_enabled() -> bool {
    match std::env::var(SPLASH_ENV) {
        Ok(value) => {
            let value = value.trim().to_ascii_lowercase();
            !matches!(value.as_str(), "off" | "0" | "false")
        }
        Err(_) => true,
    }
}

/// The splash's clock and its one-shot handover latch. The clock starts when
/// the splash actually becomes visible (reset in `setup`, once Tauri has
/// created the configured windows), not when the builder state is managed —
/// measuring from builder time would eat into the minimum display before the
/// splash ever painted.
struct Splash {
    boot: Instant,
    shown: Mutex<Instant>,
    revealed: AtomicBool,
}

/// Reveal `main` and retire the splash. Idempotent: the frontend's report, the
/// minimum-display timer, and the watchdog all race here, and only the first
/// one moves the windows.
fn reveal(app: &tauri::AppHandle) {
    let splash = app.state::<Splash>();
    if splash.revealed.swap(true, Ordering::SeqCst) {
        return;
    }
    if let Some(main) = app.get_webview_window("main") {
        let _ = main.show();
        let _ = main.set_focus();
    }
    if let Some(window) = app.get_webview_window(SPLASH_WINDOW) {
        let _ = window.close();
    }
}

/// The frontend reports that it has committed and finished first-boot work.
///
/// The wait is a background thread so the command returns at once and a slow
/// handover can never block a turn. The frontend also times out its own call, so
/// neither side can hang the launch on the other.
#[tauri::command]
fn set_complete(app: tauri::AppHandle, splash: tauri::State<'_, Splash>) {
    let visible_elapsed = splash
        .shown
        .lock()
        .map(|shown| shown.elapsed())
        .unwrap_or(Duration::ZERO);
    // A boot under the skip threshold means the splash barely painted; waiting
    // out the minimum would only slow a fast machine down.
    let remaining = if splash.boot.elapsed() < SPLASH_SKIP_BELOW {
        Duration::ZERO
    } else {
        SPLASH_MIN_VISIBLE.saturating_sub(visible_elapsed)
    };
    std::thread::spawn(move || {
        if !remaining.is_zero() {
            std::thread::sleep(remaining);
        }
        reveal(&app);
    });
}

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

/// The per-install token file, resolved with the same rules as the sidecar's
/// `sidecar_token_path()`: the env override wins, then `XDG_CONFIG_HOME`, then
/// `~/.config/agentic-odi` (or `%USERPROFILE%\.config\agentic-odi` on Windows).
/// Kept pure so the path rules can be tested without mutating the process
/// environment.
fn token_path_from<F>(env: F) -> Option<PathBuf>
where
    F: Fn(&str) -> Option<std::ffi::OsString>,
{
    if let Some(configured) = env("AGENTIC_ODI_STUDIO_TOKEN") {
        return Some(PathBuf::from(configured));
    }
    let config_dir = if let Some(xdg) = env("XDG_CONFIG_HOME") {
        PathBuf::from(xdg).join("agentic-odi")
    } else {
        let home = if cfg!(windows) {
            env("USERPROFILE")?
        } else {
            env("HOME")?
        };
        PathBuf::from(home).join(".config").join("agentic-odi")
    };
    Some(config_dir.join("studio-token"))
}

/// The token file the desktop shell seeds the webview from. `None` when neither
/// the override nor a home directory is available.
fn token_path() -> Option<PathBuf> {
    token_path_from(|key| std::env::var_os(key))
}

/// Read the sidecar token, waiting for the sidecar to publish it.
///
/// The sidecars are spawned before the webview loads, but a slow disk or a
/// first-run issuance can leave the file missing for a moment. Poll for up to
/// ten seconds and return `None` rather than guessing. The token is never
/// logged.
#[tauri::command]
fn studio_token() -> Option<String> {
    let path = token_path()?;
    for _ in 0..50 {
        if let Ok(token) = std::fs::read_to_string(&path) {
            let token = token.trim();
            if !token.is_empty() {
                return Some(token.to_string());
            }
        }
        std::thread::sleep(std::time::Duration::from_millis(200));
    }
    None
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
        .manage(Splash {
            boot: Instant::now(),
            shown: Mutex::new(Instant::now()),
            revealed: AtomicBool::new(false),
        })
        .invoke_handler(tauri::generate_handler![studio_token, set_complete])
        .setup(|app| {
            if splash_enabled() {
                // The configured windows exist by setup time. The splash is
                // hidden in config so the opt-out can never flash a branded
                // frame; show it here only when it is wanted, then start the
                // minimum-display clock at actual visibility.
                if let Some(splash) = app.get_webview_window(SPLASH_WINDOW) {
                    let _ = splash.show();
                }
                if let Ok(mut shown) = app.state::<Splash>().shown.lock() {
                    *shown = Instant::now();
                }
                // The watchdog. If the frontend never reports — a bundle that
                // failed to load, a renderer that crashed — the app still gets a
                // window instead of a splash that never leaves.
                let handle = app.handle().clone();
                std::thread::spawn(move || {
                    std::thread::sleep(SPLASH_MAX_WAIT);
                    reveal(&handle);
                });
            } else {
                // Opt-out: retire the splash and show `main` at once, with no
                // branded frame at all.
                reveal(app.handle());
            }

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

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(name: &str) -> PathBuf {
        let path = std::env::temp_dir().join(format!("agentic-odi-token-test-{name}"));
        let _ = std::fs::remove_dir_all(&path);
        path
    }

    #[test]
    fn token_path_prefers_the_env_override() {
        let path = token_path_from(|key| match key {
            "AGENTIC_ODI_STUDIO_TOKEN" => Some("/tmp/studio-token".into()),
            _ => None,
        })
        .expect("override path");
        assert_eq!(path, PathBuf::from("/tmp/studio-token"));
    }

    #[test]
    fn token_path_uses_xdg_config_home() {
        let root = temp_dir("xdg");
        let path = token_path_from(|key| match key {
            "XDG_CONFIG_HOME" => Some(root.clone().into()),
            _ => None,
        })
        .expect("xdg path");
        assert_eq!(path, root.join("agentic-odi").join("studio-token"));
    }

    #[test]
    fn token_path_falls_back_to_home_config() {
        let home = temp_dir("home");
        let path = token_path_from(|key| match key {
            "HOME" => Some(home.clone().into()),
            "USERPROFILE" => Some(home.clone().into()),
            _ => None,
        })
        .expect("home path");
        assert_eq!(
            path,
            home.join(".config")
                .join("agentic-odi")
                .join("studio-token")
        );
    }
}
