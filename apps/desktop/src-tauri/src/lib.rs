mod activity;
mod agent_shims;
mod backup_store;
mod claude;
mod codex;
mod collaboration;
mod drive;
mod drive_receipts;
mod drive_retention;
mod drive_sync;
mod dropbox;
mod eps;
mod fonts;
mod history;
mod latex;
mod latex_compat;
#[cfg(any(target_os = "macos", test))]
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
mod mac_keychain;
mod portable_fonts;
mod previews;
mod project_delete;
mod projects;
mod remote;
mod slash_commands;
mod speech;
mod handy;
mod templates;
mod tools;
mod tool_runtime;
pub fn setup_tools_runtime_headless() -> Result<(), String> {
    let root = dirs::data_dir().ok_or("Cannot locate Lemlio data")?.join("com.lemlio.desktop/tools");
    tauri::async_runtime::block_on(tool_runtime::initialize(&root, true))
}
pub fn run_tool_headless(project: String, id: String, arguments: Vec<String>) -> Result<serde_json::Value, String> {
    let root = dirs::data_dir().ok_or("Cannot locate Lemlio data")?.join("com.lemlio.desktop/tools");
    tauri::async_runtime::block_on(tools::run_at(&root, project, id, arguments))
}
mod updates;
mod uv;

use std::path::Path;
use tauri::{Emitter, Manager, WebviewUrl, WebviewWindowBuilder};
use tauri_plugin_fs::FsExt;

/// Whether a page may load in Lemlio's own windows. A website must not: it would
/// take the place of the app, with no way back. Links open in the browser.
fn stays_in_app(url: &tauri::Url) -> bool {
    match url.scheme() {
        "http" | "https" => url.host_str().is_some_and(|host| {
            host == "tauri.localhost"
                || host == "asset.localhost"
                || (cfg!(debug_assertions) && (host == "localhost" || host == "127.0.0.1"))
        }),
        "tauri" | "asset" | "about" | "blob" | "data" => true,
        _ => false,
    }
}

#[cfg(test)]
mod navigation_tests {
    use super::stays_in_app;

    #[test]
    fn websites_never_replace_the_app() {
        let allowed = |url: &str| stays_in_app(&tauri::Url::parse(url).unwrap());
        for own in [
            "http://tauri.localhost/",
            "https://tauri.localhost/index.html?debug=1",
            "tauri://localhost",
            "about:blank",
            "blob:http://tauri.localhost/1",
        ] {
            assert!(allowed(own), "{own}");
        }
        for other in [
            "https://example.com/paper",
            "http://tauri.localhost.example.com/",
            "https://example.com/?u=tauri.localhost",
            "file:///C:/Windows/win.ini",
            "mailto:a@example.com",
        ] {
            assert!(!allowed(other), "{other}");
        }
    }
}

/// Entry point for the `--tectonic-compile` subprocess mode.
/// Runs tectonic compilation in an isolated process so that C-level global state
/// (font cache, etc.) is cleaned up on exit, preventing assertion failures on retry.
pub fn tectonic_compile_subprocess(work_dir: &Path, main_file: &str) -> Result<(), String> {
    latex::compile_with_tectonic(work_dir, main_file)
}

pub fn system_tex_compile_subprocess(work_dir: &Path, main_file: &str) -> Result<(), String> {
    latex::compile_with_system_tex(work_dir, main_file)
}

pub fn set_backup_folder(path: &Path) -> Result<String, String> {
    drive::set_backup_folder(path)
}
pub fn clear_drive_setup() -> Result<(), String> {
    drive::clear_local_setup()
}
pub fn reset_drive_backups_headless() -> Result<serde_json::Value, String> {
    tokio::runtime::Runtime::new()
        .map_err(|error| error.to_string())?
        .block_on(drive::reset_backups(&drive::DriveState::default()))
}
pub fn backup_project_headless(path: &str) -> Result<serde_json::Value, String> {
    tokio::runtime::Runtime::new()
        .map_err(|error| error.to_string())?
        .block_on(drive::backup_project(
            &drive::DriveState::default(),
            path.to_string(),
        ))
}

#[tauri::command]
fn startup_settings_tab() -> Option<String> {
    static CONSUMED: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
    if !CONSUMED.swap(true, std::sync::atomic::Ordering::SeqCst)
        && std::env::args().any(|arg| arg == "--settings-backup")
    {
        Some("Backup".into())
    } else {
        None
    }
}

/// Exercise project staging, compilation, and PDF retrieval without opening a window.
pub fn compile_project_headless(
    project_dir: &str,
    main_file: &str,
    use_system_tex: bool,
) -> Result<usize, String> {
    let state = latex::LatexCompilerState::default();
    tauri::async_runtime::block_on(latex::compile_project(
        &state,
        project_dir.to_string(),
        main_file.to_string(),
        use_system_tex,
    ))
    .map(|pdf| pdf.len())
}

#[tauri::command]
fn open_project_folder(project_path: String) -> Result<(), String> {
    let path = std::fs::canonicalize(project_path).map_err(|e| e.to_string())?;
    if !path.is_dir() {
        return Err("Not a folder".into());
    }
    let mut command = std::process::Command::new(if cfg!(target_os = "windows") {
        "explorer.exe"
    } else if cfg!(target_os = "macos") {
        "open"
    } else {
        "xdg-open"
    });
    command.arg(path).spawn().map_err(|e| e.to_string())?;
    Ok(())
}
// --- External editor detection & opening ---

#[derive(serde::Serialize, Clone)]
struct EditorInfo {
    id: String,
    name: String,
}

struct EditorDef {
    id: &'static str,
    name: &'static str,
    cli: &'static str,
}

const KNOWN_EDITORS: &[EditorDef] = &[
    EditorDef {
        id: "cursor",
        name: "Cursor",
        cli: "cursor",
    },
    EditorDef {
        id: "vscode",
        name: "VS Code",
        cli: "code",
    },
    EditorDef {
        id: "zed",
        name: "Zed",
        cli: "zed",
    },
    EditorDef {
        id: "sublime",
        name: "Sublime Text",
        cli: "subl",
    },
];

#[cfg(target_os = "macos")]
const MACOS_APP_PATHS: &[(&str, &str)] = &[
    ("cursor", "/Applications/Cursor.app"),
    ("vscode", "/Applications/Visual Studio Code.app"),
    ("zed", "/Applications/Zed.app"),
    ("sublime", "/Applications/Sublime Text.app"),
];

#[tauri::command]
fn detect_editors() -> Vec<EditorInfo> {
    KNOWN_EDITORS
        .iter()
        .filter(|e| is_editor_installed(e))
        .map(|e| EditorInfo {
            id: e.id.to_string(),
            name: e.name.to_string(),
        })
        .collect()
}

fn is_editor_installed(editor: &EditorDef) -> bool {
    #[cfg(target_os = "macos")]
    {
        if let Some((_, app_path)) = MACOS_APP_PATHS.iter().find(|(id, _)| *id == editor.id) {
            return Path::new(app_path).exists();
        }
    }
    // Fallback / Windows / Linux: check if CLI is on PATH
    which::which(editor.cli).is_ok()
}

#[tauri::command]
fn open_in_editor(
    editor_id: String,
    project_path: String,
    file_path: Option<String>,
    line: Option<u32>,
) -> Result<(), String> {
    let editor = KNOWN_EDITORS
        .iter()
        .find(|e| e.id == editor_id)
        .ok_or_else(|| format!("Unknown editor: {}", editor_id))?;

    // On macOS, GUI apps don't inherit the shell's PATH, so CLI tools like
    // "code", "cursor", etc. won't be found. Use the login shell to resolve them.
    let cli_path = resolve_editor_cli(editor.cli)?;

    let mut cmd = std::process::Command::new(&cli_path);

    // Open the project folder
    cmd.arg(&project_path);

    // If a specific file is given, open it (with optional line number via -g)
    if let Some(ref fp) = file_path {
        let full_path = Path::new(&project_path).join(fp);
        if let Some(ln) = line {
            cmd.arg("-g");
            cmd.arg(format!("{}:{}", full_path.display(), ln));
        } else {
            cmd.arg(full_path);
        }
    }

    cmd.spawn()
        .map_err(|e| format!("Failed to open {}: {}", editor.name, e))?;
    Ok(())
}

/// Resolve an editor CLI command to its full path.
/// On macOS, GUI apps lack the user's shell PATH, so we ask the login shell.
fn resolve_editor_cli(cli: &str) -> Result<String, String> {
    // First try the inherited PATH (works when launched from terminal)
    if let Ok(path) = which::which(cli) {
        return Ok(path.to_string_lossy().into_owned());
    }

    // On macOS, ask the login shell for the full PATH
    #[cfg(target_os = "macos")]
    {
        let output = std::process::Command::new("/bin/zsh")
            .args(["-l", "-c", &format!("which {}", cli)])
            .output()
            .map_err(|e| format!("Failed to resolve {}: {}", cli, e))?;
        if output.status.success() {
            let resolved = String::from_utf8_lossy(&output.stdout).trim().to_string();
            if !resolved.is_empty() && Path::new(&resolved).exists() {
                return Ok(resolved);
            }
        }
    }

    // Fallback: return bare name and hope for the best
    Ok(cli.to_string())
}

#[cfg(target_os = "macos")]
fn set_macos_app_icon() {
    use objc2::{AnyThread, MainThreadMarker};
    use objc2_app_kit::{NSApplication, NSImage};
    use objc2_foundation::NSData;

    let icon_bytes = include_bytes!("../icons/icon.png");

    if let Some(mtm) = MainThreadMarker::new() {
        unsafe {
            let data = NSData::with_bytes(icon_bytes);
            if let Some(image) = NSImage::initWithData(NSImage::alloc(), &data) {
                let app = NSApplication::sharedApplication(mtm);
                app.setApplicationIconImage(Some(&image));
            }
        }
    }
}

#[tauri::command]
fn create_new_window(app: tauri::AppHandle) -> Result<(), String> {
    let label = format!(
        "window-{}",
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_millis()
    );

    #[allow(unused_mut)]
    let mut builder = WebviewWindowBuilder::new(&app, &label, WebviewUrl::default())
        .title("Lemlio")
        .inner_size(1400.0, 900.0)
        .min_inner_size(800.0, 600.0)
        .visible(false);

    #[cfg(target_os = "macos")]
    {
        builder = builder
            .title_bar_style(tauri::TitleBarStyle::Overlay)
            .traffic_light_position(tauri::LogicalPosition::new(14.0, 19.0));
    }

    builder
        .build()
        .map_err(|e| format!("Failed to create window: {}", e))?;

    Ok(())
}

#[tauri::command]
fn allow_project_directory(app: tauri::AppHandle, root_path: String) -> Result<(), String> {
    let fs_scope = app.fs_scope();
    fs_scope
        .allow_directory(&root_path, true)
        .map_err(|e| format!("Failed to allow project directory: {}", e))?;

    let asset_scope = app.state::<tauri::scope::Scopes>();
    asset_scope
        .allow_directory(&root_path, true)
        .map_err(|e| format!("Failed to allow project assets: {}", e))?;

    Ok(())
}

// --- Debug logging from JS (survives white-screen crashes) ---

#[tauri::command]
fn js_log(msg: String) {
    eprintln!("[js] {}", msg);
}

// --- Debug window ---

#[tauri::command]
fn open_debug_window(app: tauri::AppHandle) -> Result<(), String> {
    // If a debug window already exists, just focus it
    if let Some(win) = app.get_webview_window("debug") {
        win.set_focus().map_err(|e| e.to_string())?;
        return Ok(());
    }

    let url = WebviewUrl::App("index.html?debug=1".into());
    WebviewWindowBuilder::new(&app, "debug", url)
        .title("Lemlio — Debug")
        .inner_size(560.0, 700.0)
        .min_inner_size(400.0, 400.0)
        .visible(true)
        .build()
        .map_err(|e| format!("Failed to create debug window: {}", e))?;

    Ok(())
}

// --- System info for debug panel & bug reports ---

#[derive(serde::Serialize)]
struct SystemInfo {
    os: String,
    os_version: String,
    arch: String,
    app_version: String,
}

#[tauri::command]
fn get_system_info(app: tauri::AppHandle) -> SystemInfo {
    // Get OS version from uname on unix, or fallback to "unknown"
    let os_version = {
        #[cfg(unix)]
        {
            std::process::Command::new("uname")
                .arg("-r")
                .output()
                .ok()
                .and_then(|o| String::from_utf8(o.stdout).ok())
                .map(|s| s.trim().to_string())
                .unwrap_or_else(|| "unknown".to_string())
        }
        #[cfg(not(unix))]
        {
            "unknown".to_string()
        }
    };

    SystemInfo {
        os: std::env::consts::OS.to_string(),
        os_version,
        arch: std::env::consts::ARCH.to_string(),
        app_version: app.package_info().version.to_string(),
    }
}

// --- Clipboard file paths (for Cmd+V paste in file tree) ---

#[tauri::command]
async fn read_clipboard_file_paths() -> Result<Vec<String>, String> {
    #[cfg(target_os = "macos")]
    {
        tokio::task::spawn_blocking(|| {
            let script = concat!(
                "set thePaths to \"\"\n",
                "try\n",
                "\tset theFiles to the clipboard as \u{00ab}class furl\u{00bb}\n",
                "\tset thePaths to POSIX path of theFiles\n",
                "on error\n",
                "\ttry\n",
                "\t\trepeat with f in (the clipboard as list)\n",
                "\t\t\ttry\n",
                "\t\t\t\tset thePaths to thePaths & POSIX path of (f as \u{00ab}class furl\u{00bb}) & linefeed\n",
                "\t\t\tend try\n",
                "\t\tend repeat\n",
                "\tend try\n",
                "end try\n",
                "return thePaths",
            );

            let output = std::process::Command::new("osascript")
                .arg("-e")
                .arg(script)
                .output()
                .map_err(|e| e.to_string())?;

            let stdout = String::from_utf8_lossy(&output.stdout).trim().to_string();
            if stdout.is_empty() {
                Ok(vec![])
            } else {
                Ok(stdout.lines().filter(|l| !l.is_empty()).map(|s| s.to_string()).collect())
            }
        })
        .await
        .map_err(|e| e.to_string())?
    }
    #[cfg(not(target_os = "macos"))]
    {
        Ok(vec![])
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // Load .env file (walks up from cwd to find it)
    let _ = dotenvy::dotenv();

    #[allow(clippy::expect_used)]
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_process::init())
        .plugin(
            tauri::plugin::Builder::<tauri::Wry>::new("stay-in-app")
                .on_navigation(|_, url| stays_in_app(url))
                .build(),
        )
        .manage(codex::CodexProcessState::default())
        .manage(claude::ClaudeProcessState::default())
        .manage(latex::LatexCompilerState::default())
        .manage(drive::DriveState::default())
        .manage(speech::SpeechState::default())
        .manage(collaboration::CollaborationNetwork::default())
        .setup(|app| {
            projects::initialize_project_storage().map_err(std::io::Error::other)?;
            // Safety net: force-show the main window after a timeout if the
            // frontend JS never calls `getCurrentWindow().show()`.
            // This prevents the window from staying permanently hidden when
            // WKWebView fails to execute JS (e.g. WebKit top-level-await bug
            // on macOS 12). See https://bugs.webkit.org/show_bug.cgi?id=242740
            let handle = app.handle().clone();
            tauri::async_runtime::spawn(async move {
                tokio::time::sleep(std::time::Duration::from_secs(8)).await;
                if let Some(window) = handle.get_webview_window("main") {
                    if !window.is_visible().unwrap_or(true) {
                        eprintln!("[safety] Main window still hidden after 8s, force-showing");
                        let _ = window.show();
                        let _ = window.set_focus();
                    }
                }
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            create_new_window,
            startup_settings_tab,
            updates::check_app_update,
            activity::project_activity,
            allow_project_directory,
            detect_editors,
            open_in_editor,
            open_project_folder,
            js_log,
            read_clipboard_file_paths,
            collaboration::collaboration_authenticate,
            collaboration::collaboration_encrypt,
            collaboration::collaboration_decrypt,
            collaboration::collaboration_load,
            collaboration::collaboration_enable,
            collaboration::collaboration_configure,
            collaboration::collaboration_create,
            collaboration::collaboration_inventory,
            collaboration::collaboration_persist,
            collaboration::collaboration_materialize,
            collaboration::collaboration_accept_disk,
            collaboration::collaboration_host,
            collaboration::collaboration_stop_host,
            collaboration::collaboration_connect,
            collaboration::collaboration_disconnect,
            collaboration::collaboration_send,
            latex::compile_latex,
            latex::open_compiled_pdf,
            latex::synctex_edit,
            latex::detect_texlive,
            latex::project_compiler,
            latex::compiler_report,
            codex::check_codex_status,
            codex::login_codex,
            codex::execute_codex_code,
            codex::resume_codex_code,
            codex::cancel_codex_execution,
            codex::run_shell_command,
            codex::list_codex_models,
            codex::respond_codex_request,
            codex::list_codex_sessions,
            codex::load_session_history,
            claude::check_claude_status,
            claude::login_claude,
            claude::list_claude_models,
            claude::execute_claude_code,
            claude::resume_claude_code,
            claude::cancel_claude_execution,
            claude::list_claude_sessions,
            claude::load_claude_session_history,
            templates::template_packs,
            templates::template_check_updates,
            templates::template_install,
            templates::template_create_project,
            projects::list_imported_projects,
            drive::drive_status,
            drive::drive_dropbox_connect,
            drive::drive_dropbox_connect_manual,
            drive::drive_dropbox_submit_code,
            drive::drive_cancel,
            drive::drive_set_app_key,
            drive::drive_detect_folders,
            drive::drive_set_folder,
            drive::drive_disconnect,
            drive::drive_use_cloud_version,
            drive::drive_link_project,
            drive::drive_backup_project,
            drive::drive_collaboration_updates,
            drive::drive_reset_backups,
            drive::drive_cleanup_preview,
            drive::drive_cleanup_project,
            drive::drive_project_revision,
            drive::drive_list_backups,
            drive::drive_restore_project,
            drive::drive_download_conflict,
            drive::drive_backup_summary,
            drive::drive_sync_project,
            projects::rename_project,
            projects::clone_project,
            project_delete::delete_project,
            projects::project_details,
            projects::project_titles,
            projects::project_pdf_preview,
            previews::load_project_thumbnail,
            previews::save_project_thumbnail,
            projects::project_storage_location,
            projects::import_project_zip,
            projects::export_project_zip,
            history::history_init,
            history::history_snapshot,
            history::history_list,
            history::history_diff,
            history::history_file_at,
            history::history_restore,
            history::history_add_label,
            history::history_remove_label,
            slash_commands::slash_commands_list,
            slash_commands::slash_command_get,
            slash_commands::slash_command_save,
            slash_commands::slash_command_delete,
            uv::check_uv_status,
            speech::speech_start,
            speech::check_speech_status,
            speech::speech_stop,
            speech::open_speech_settings,
            handy::check_handy_status,
            handy::handy_control,
            uv::install_uv,
            tools::tools_list,
            tools::tools_runtime_setup,
            tools::tools_run,
            tools::tools_preview,
            tools::tools_install,
            tools::tools_set_enabled,
            tools::tools_remove,
            get_system_info,
            open_debug_window,
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application");

    app.run(|app_handle, event| {
        match event {
            // Set the dock icon after the app is fully initialized.
            // Doing this in setup() causes SIGBUS on first launch from signed
            // binaries due to Gatekeeper App Translocation (#38).
            #[cfg(target_os = "macos")]
            tauri::RunEvent::Ready => {
                set_macos_app_icon();
            }
            // Workaround: WKWebView sometimes fails to repaint after the app
            // returns from background, leaving a black screen.  We apply two
            // complementary fixes on focus-restore:
            //   1. Nudge the window size by 1 px and back (forces native
            //      compositing layer to re-composite).
            //   2. Trigger a DOM reflow via JS (forces WKWebView render tree
            //      rebuild without losing app state).
            // Either one alone may not cover all cases.
            // See https://github.com/tauri-apps/tauri/issues/5226
            //     https://github.com/tauri-apps/tauri/issues/14843
            tauri::RunEvent::WindowEvent {
                ref label,
                event: tauri::WindowEvent::Focused(true),
                ..
            } => {
                if let Some(window) = app_handle.get_webview_window(label) {
                    // macOS: nudge window size to fix black screen after wake/focus
                    // See https://github.com/tauri-apps/tauri/issues/5226
                    #[cfg(target_os = "macos")]
                    {
                        if let Ok(size) = window.inner_size() {
                            let _ = window.set_size(tauri::Size::Physical(tauri::PhysicalSize {
                                width: size.width + 1,
                                height: size.height,
                            }));
                            let _ = window.set_size(tauri::Size::Physical(size));
                        }
                        let _ = window.eval(
                            "document.body.style.display='none';\
                             document.body.offsetHeight;\
                             document.body.style.display='';",
                        );
                    }
                    let _ = window.emit("window-focus-restored", ());
                }
            }
            tauri::RunEvent::WindowEvent {
                label,
                event: tauri::WindowEvent::Destroyed,
                ..
            } => {
                // Kill Codex process associated with this window
                let codex_state = app_handle.state::<codex::CodexProcessState>();
                let label_clone = label.clone();
                let state_clone = codex_state.inner().clone();
                let claude_state = app_handle
                    .state::<claude::ClaudeProcessState>()
                    .inner()
                    .clone();
                let speech_state = app_handle.state::<speech::SpeechState>().inner().clone();
                tauri::async_runtime::spawn(async move {
                    speech::stop_for_window(&speech_state, &label_clone).await;
                    codex::kill_process_for_window(&state_clone, &label_clone).await;
                    claude::kill_process_for_window(&claude_state, &label_clone).await;
                });

                // Quit the app when the last window is closed
                if app_handle.webview_windows().is_empty() {
                    app_handle.exit(0);
                }
            }
            tauri::RunEvent::ExitRequested { api, .. } => {
                let windows = app_handle.webview_windows();
                if !windows.is_empty() {
                    api.prevent_exit();
                    for window in windows.values() {
                        let _ = window.close();
                    }
                    return;
                }
                // Clean up LaTeX build temp directories
                let latex_state = app_handle.state::<latex::LatexCompilerState>();
                let state_clone = latex_state.inner().clone();
                tauri::async_runtime::spawn(async move {
                    latex::cleanup_all_builds(&state_clone).await;
                });
            }
            _ => {}
        }
    });
}
