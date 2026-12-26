use std::collections::HashMap;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use tokio::sync::{Mutex, Semaphore};

const MAX_CONCURRENT: usize = 3;

/// Windows CREATE_NO_WINDOW flag to prevent console windows from flashing
/// when spawning TeXLive/Tectonic child processes from the GUI app.
#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x08000000;

#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;

struct BuildInfo {
    build_root: PathBuf,
    work_dir: PathBuf,
    main_file_name: String,
}

#[derive(Clone)]
pub struct LatexCompilerState {
    last_builds: Arc<Mutex<HashMap<String, BuildInfo>>>,
    /// Per-project locks to prevent concurrent compilations on the same build directory.
    project_locks: Arc<Mutex<HashMap<String, Arc<tokio::sync::Mutex<()>>>>>,
    semaphore: Arc<Semaphore>,
}

impl Default for LatexCompilerState {
    fn default() -> Self {
        Self {
            last_builds: Arc::new(Mutex::new(HashMap::new())),
            project_locks: Arc::new(Mutex::new(HashMap::new())),
            semaphore: Arc::new(Semaphore::new(MAX_CONCURRENT)),
        }
    }
}

#[derive(serde::Serialize)]
pub struct SynctexResult {
    pub file: String,
    pub line: u32,
    pub column: u32,
}

// --- Helpers ---

fn extract_error_lines(log: &str) -> String {
    if log.is_empty() {
        return String::new();
    }

    let lines: Vec<&str> = log.lines().collect();

    let mut blocks: Vec<String> = Vec::new();
    let mut i = 0;
    while i < lines.len() && blocks.len() < 5 {
        let line = lines[i];
        let is_error_start =
            line.starts_with('!') || line.contains("Error:") || line.contains("error:");

        if is_error_start {
            let end = (i + 14).min(lines.len());
            blocks.push(lines[i..end].join("\n"));
            i = end;
            continue;
        }

        i += 1;
    }

    if !blocks.is_empty() {
        let mut result = blocks.join("\n\n");
        result.push_str("\n\n---- Engine output ----\n");
        let tail_start = lines.len().saturating_sub(20);
        result.push_str(&lines[tail_start..].join("\n"));
        return result;
    }

    if lines.iter().any(|l| l.contains("No pages of output")) {
        return "No pages of output. Add visible content to the document body.".to_string();
    }

    // Fallback: return tail of log
    let start = log.len().saturating_sub(500);
    log[start..].to_string()
}

/// Check if the log contains real TeX errors (! lines or Error: messages).
fn has_real_errors(log: &str) -> bool {
    log.lines()
        .any(|l| l.starts_with('!') || l.contains("Error:"))
}

#[derive(Debug, PartialEq, Clone, Copy)]
enum TexEngine {
    Latex,
    XeLaTeX,
    LuaLaTeX,
}

/// Detect TeX engine from `% !TEX program = <engine>` magic comment in the first 20 lines.
fn detect_tex_engine(content: &str) -> Option<TexEngine> {
    for line in content.lines().take(20) {
        let trimmed = line.trim();
        if let Some(rest) = trimmed.strip_prefix('%') {
            let rest = rest.trim();
            if let Some(rest) = rest.strip_prefix("!TEX") {
                let rest = rest.trim();
                if let Some(rest) = rest.strip_prefix("program") {
                    let rest = rest.trim();
                    if let Some(rest) = rest.strip_prefix('=') {
                        let engine = rest.trim().to_lowercase();
                        return match engine.as_str() {
                            "xelatex" => Some(TexEngine::XeLaTeX),
                            "lualatex" => Some(TexEngine::LuaLaTeX),
                            "pdflatex" | "latex" => Some(TexEngine::Latex),
                            _ => None,
                        };
                    }
                }
            }
        }
    }
    None
}

#[derive(Debug, PartialEq)]
enum BibTool {
    Biber,
    BibTeX,
    None,
}

/// Detect which bibliography tool is needed by scanning .tex content.
fn detect_bib_tool(content: &str) -> BibTool {
    for line in content.lines() {
        let trimmed = line.trim();
        if trimmed.starts_with('%') {
            continue;
        }
        if trimmed.contains("\\usepackage") && trimmed.contains("biblatex") {
            return BibTool::Biber;
        }
    }
    for line in content.lines() {
        let trimmed = line.trim();
        if trimmed.starts_with('%') {
            continue;
        }
        if trimmed.contains("\\bibliography{") || trimmed.contains("\\addbibresource{") {
            return BibTool::BibTeX;
        }
    }
    BibTool::None
}

/// Tectonic cannot build every font: for example fonts that exist only as METAFONT
/// sources (BangTeX, used for Bengali) have no usable metric or outline files.
/// A full TeX installation can generate them, so these messages mean "try that".
pub(crate) fn tectonic_font_gap(output: &str) -> bool {
    let text = output.to_lowercase();
    text.contains("unable to generate pk font")
        || text.contains("could not locate a virtual/physical font")
        || text.contains("cannot proceed without .vf or \"physical\" font")
        || text.contains("not loadable: metric (tfm) file")
}

/// latexmk's refusal to run again because its record says the last run failed and
/// no tracked file has changed since.
pub(crate) fn latexmk_is_stuck(output: &str) -> bool {
    output.contains("gave an error in previous invocation")
        || output.contains("Nothing to do for")
}

/// The folder of an installed MiKTeX or TeX Live, if any, so an AI assistant can
/// run its tools (pdflatex, mf, mpm, tlmgr) itself.
pub(crate) fn system_tex_bin_dir() -> Option<PathBuf> {
    find_texlive_binary("pdflatex")
        .ok()
        .and_then(|path| path.parent().map(Path::to_path_buf))
}

/// Resolve an installed MiKTeX or TeX Live engine to its full path.
/// GUI apps on macOS lack the user's shell PATH, so we check standard
/// TeXLive installation locations and fall back to a login-shell query.
fn find_texlive_binary(name: &str) -> Result<PathBuf, String> {
    // 1. Try PATH (works when launched from terminal)
    if let Ok(path) = which::which(name) {
        return Ok(path);
    }

    // 2. Check standard TeXLive locations
    #[cfg(not(target_os = "windows"))]
    {
        let standard_paths = [
            format!("/Library/TeX/texbin/{}", name),
            format!("/usr/local/texlive/2025/bin/universal-darwin/{}", name),
            format!("/usr/local/texlive/2024/bin/universal-darwin/{}", name),
            format!("/usr/local/texlive/2025/bin/x86_64-linux/{}", name),
            format!("/usr/local/texlive/2024/bin/x86_64-linux/{}", name),
            format!("/opt/homebrew/bin/{}", name),
            format!("/usr/bin/{}", name),
        ];
        for path_str in &standard_paths {
            let p = PathBuf::from(path_str);
            if p.exists() {
                return Ok(p);
            }
        }
    }

    #[cfg(target_os = "windows")]
    {
        // Desktop shortcuts may inherit a stale PATH. Discover the standard
        // per-user and all-users MiKTeX installations directly as well.
        let mut miktex_roots = Vec::new();
        if let Some(local) = std::env::var_os("LOCALAPPDATA") {
            miktex_roots.push(PathBuf::from(local).join("Programs/MiKTeX"));
        }
        for key in ["PROGRAMFILES", "PROGRAMFILES(X86)"] {
            if let Some(programs) = std::env::var_os(key) {
                miktex_roots.push(PathBuf::from(programs).join("MiKTeX"));
            }
        }
        for root in miktex_roots {
            for bin in ["miktex/bin/x64", "miktex/bin"] {
                let binary = root.join(bin).join(format!("{}.exe", name));
                if binary.is_file() {
                    return Ok(binary);
                }
            }
        }
        let standard_paths = [
            format!("C:\\texlive\\2026\\bin\\windows\\{}.exe", name),
            format!("C:\\texlive\\2025\\bin\\windows\\{}.exe", name),
            format!("C:\\texlive\\2024\\bin\\windows\\{}.exe", name),
        ];
        for path_str in &standard_paths {
            let p = PathBuf::from(path_str);
            if p.exists() {
                return Ok(p);
            }
        }
    }

    // 3. macOS: ask login shell for PATH
    #[cfg(target_os = "macos")]
    {
        if let Ok(output) = std::process::Command::new("/bin/zsh")
            .args(["-l", "-c", &format!("which {}", name)])
            .output()
        {
            if output.status.success() {
                let resolved = String::from_utf8_lossy(&output.stdout).trim().to_string();
                let p = PathBuf::from(&resolved);
                if p.exists() {
                    return Ok(p);
                }
            }
        }
    }

    Err(format!(
        "{} not found. Install MiKTeX or TeX Live, or add its bin directory to your PATH.",
        name
    ))
}

fn copy_dir_recursive(src: &Path, dst: &Path) -> std::io::Result<()> {
    if !dst.exists() {
        std::fs::create_dir_all(dst)?;
    }
    for entry in std::fs::read_dir(src)? {
        let entry = entry?;
        let src_path = entry.path();
        let dst_path = dst.join(entry.file_name());
        if src_path.is_dir() {
            // Skip hidden directories (.git, .prismpro, etc.)
            let name = entry.file_name();
            if name.to_string_lossy().starts_with('.') {
                continue;
            }
            copy_dir_recursive(&src_path, &dst_path)?;
        } else {
            std::fs::copy(&src_path, &dst_path)?;
        }
    }
    Ok(())
}

/// Sync only source files (.tex, .bib, .sty, .cls, .bst, images, .pdf figures) from project to build dir.
/// Skips build artifacts (.aux, .log, .toc, .synctex.gz, etc.) to preserve them.
/// Note: .pdf is NOT skipped — figure PDFs must be synced. The output PDF is managed by compile_latex.
fn sync_source_files(src: &Path, dst: &Path) -> std::io::Result<()> {
    if !dst.exists() {
        std::fs::create_dir_all(dst)?;
    }
    for entry in std::fs::read_dir(src)? {
        let entry = entry?;
        let src_path = entry.path();
        let file_name = entry.file_name();
        let dst_path = dst.join(&file_name);
        if src_path.is_dir() {
            let name = file_name.to_string_lossy();
            if name.starts_with('.') || matches!(name.as_ref(), "node_modules" | "target" | "dist")
            {
                continue;
            }
            sync_source_files(&src_path, &dst_path)?;
        } else {
            let ext = src_path.extension().and_then(|e| e.to_str()).unwrap_or("");
            let is_artifact = matches!(
                ext,
                "aux"
                    | "log"
                    | "toc"
                    | "lof"
                    | "lot"
                    | "out"
                    | "nav"
                    | "snm"
                    | "vrb"
                    | "bbl"
                    | "blg"
                    | "fls"
                    | "fdb_latexmk"
                    | "synctex"
                    | "idx"
                    | "ind"
                    | "ilg"
                    | "glo"
                    | "gls"
                    | "glg"
                    | "fmt"
                    | "xdv"
            );
            let is_synctex = src_path.to_string_lossy().ends_with(".synctex.gz");
            if !is_artifact && !is_synctex {
                // Cloud storage (Dropbox/iCloud) may keep files as online-only
                // placeholders with 0 bytes. Reading the file forces a download.
                let metadata = std::fs::metadata(&src_path)?;

                if metadata.len() > 0 {
                    if let Ok(dst_meta) = std::fs::metadata(&dst_path) {
                        if metadata.len() == dst_meta.len() {
                            if let (Ok(src_m), Ok(dst_m)) =
                                (metadata.modified(), dst_meta.modified())
                            {
                                if src_m == dst_m {
                                    continue;
                                }
                            }
                        }
                    }
                }

                if metadata.len() == 0 {
                    // Attempt to materialize the file by reading it
                    let data = std::fs::read(&src_path)?;
                    if !data.is_empty() {
                        std::fs::write(&dst_path, &data)?;
                    } else {
                        std::fs::copy(&src_path, &dst_path)?;
                    }
                } else {
                    std::fs::copy(&src_path, &dst_path)?;
                }
            }
        }
    }
    Ok(())
}

/// Persistent build directory inside the project.
/// Stored in `<project>/.prism/build/` — hidden from file tree (dot-prefix is filtered).
fn persistent_build_dir(project_dir: &str) -> PathBuf {
    PathBuf::from(project_dir).join(".prism").join("build")
}

/// TeX resolves figures, inputs, and bibliographies against its working directory.
/// Keep the copied project tree intact, and run beside the selected main file.
fn compilation_directory(build_root: &Path, main_file: &str) -> Result<(PathBuf, String), String> {
    let main_path = Path::new(main_file);
    if main_file.is_empty()
        || main_path.components().any(|component| {
            !matches!(
                component,
                std::path::Component::Normal(_) | std::path::Component::CurDir
            )
        })
    {
        return Err("The main TeX file must be a relative path inside the project".to_string());
    }
    let filename = main_path
        .file_name()
        .and_then(|name| name.to_str())
        .ok_or("Invalid main TeX filename")?;
    Ok((
        build_root.join(main_path.parent().unwrap_or(Path::new(""))),
        filename.to_string(),
    ))
}

/// Open the existing compiled output with the platform PDF reader (including print tools).
#[tauri::command]
pub fn open_compiled_pdf(project_dir: String, main_file: String) -> Result<(), String> {
    let root = Path::new(&project_dir)
        .canonicalize()
        .map_err(|e| e.to_string())?;
    let (dir, filename) = compilation_directory(&persistent_build_dir(&project_dir), &main_file)?;
    if !matches!(
        Path::new(&filename).extension().and_then(|s| s.to_str()),
        Some("tex" | "ltx")
    ) {
        return Err("Select a TeX file first".to_string());
    }
    let pdf = dir.join(Path::new(&filename).with_extension("pdf"));
    let pdf = pdf
        .canonicalize()
        .map_err(|_| "Compile this document before opening its PDF".to_string())?;
    if !pdf.starts_with(&root) {
        return Err("The compiled PDF must be inside this project".to_string());
    }
    let mut command = std::process::Command::new(if cfg!(target_os = "windows") {
        "explorer.exe"
    } else if cfg!(target_os = "macos") {
        "open"
    } else {
        "xdg-open"
    });
    command.arg(pdf).spawn().map_err(|e| e.to_string())?;
    Ok(())
}

/// Convert engine-relative SyncTeX filenames back to editor project-relative IDs.
fn synctex_project_file(build_root: &Path, work_dir: &Path, file: &str) -> String {
    let file = file.replace('\\', "/");
    let source = work_dir.join(&file);
    let mut normalized = PathBuf::new();
    for component in source.components() {
        match component {
            std::path::Component::CurDir => {}
            std::path::Component::ParentDir => {
                normalized.pop();
            }
            _ => normalized.push(component.as_os_str()),
        }
    }
    if let Ok(path) = normalized.strip_prefix(build_root) {
        return path.to_string_lossy().replace('\\', "/");
    }
    // The compiler may name the same folder differently: `/private/var` for
    // `/var` on macOS, or another letter case on Windows.
    if let (Ok(source), Ok(root)) = (normalized.canonicalize(), build_root.canonicalize()) {
        if let Ok(path) = source.strip_prefix(&root) {
            return path.to_string_lossy().replace('\\', "/");
        }
    }
    file
}

// --- Thread priority ---

/// Lower the current thread's scheduling priority so CPU-heavy compilation
/// does not starve the WebView's main thread (and thus the UI / typing).
fn lower_thread_priority() {
    #[cfg(target_os = "macos")]
    {
        // QOS_CLASS_UTILITY (0x11) — lower than default, appropriate for long-running work.
        extern "C" {
            fn pthread_set_qos_class_self_np(qos_class: u32, relative_priority: i32) -> i32;
        }
        unsafe { pthread_set_qos_class_self_np(0x11, 0) };
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        extern "C" {
            fn nice(inc: i32) -> i32;
        }
        unsafe { nice(10) };
    }
}

// --- Tectonic Compilation ---

#[cfg(not(any(target_os = "windows", target_os = "macos")))]
pub(crate) fn compile_with_tectonic(work_dir: &Path, main_file: &str) -> Result<(), String> {
    use tectonic::config::PersistentConfig;
    use tectonic::driver::{OutputFormat, PassSetting, ProcessingSessionBuilder};
    use tectonic::status::NoopStatusBackend;

    let mut status = NoopStatusBackend {};

    let config = PersistentConfig::open(false)
        .map_err(|e| format!("Failed to open tectonic config: {}", e))?;

    let bundle = config.default_bundle(false, &mut status).map_err(|e| {
        format!(
            "Failed to load tectonic bundle (check network connection): {}",
            e
        )
    })?;

    let format_cache = config
        .format_cache_path()
        .map_err(|e| format!("Failed to get format cache path: {}", e))?;

    let mut builder = ProcessingSessionBuilder::default();
    builder
        .bundle(bundle)
        .primary_input_path(work_dir.join(main_file))
        .tex_input_name(main_file)
        .filesystem_root(work_dir)
        .output_dir(work_dir)
        .format_name("latex")
        .format_cache_path(format_cache)
        .output_format(OutputFormat::Pdf)
        .pass(PassSetting::Default)
        .synctex(true)
        .keep_intermediates(true)
        .keep_logs(true);

    let mut session = builder
        .create(&mut status)
        .map_err(|e| format!("Failed to create tectonic session: {}", e))?;

    session.run(&mut status).map_err(|e| format!("{}", e))?;

    Ok(())
}

/// Use the packaged Tectonic CLI on Windows to avoid a system vcpkg requirement.
#[cfg(any(target_os = "windows", target_os = "macos"))]
pub(crate) fn tectonic_binary() -> Result<PathBuf, String> {
    let executable = std::env::current_exe().map_err(|e| e.to_string())?;
    let parent = executable.parent().ok_or("Cannot locate Lemlio")?;
    #[cfg(target_os = "windows")]
    let bundled = parent.join("resources/tectonic/tectonic.exe");
    #[cfg(target_os = "macos")]
    let bundled = parent.join("../Resources/resources/tectonic/tectonic");
    let development = Path::new(env!("CARGO_MANIFEST_DIR")).join(if cfg!(target_os = "windows") {
        "resources/tectonic/tectonic.exe"
    } else {
        "resources/tectonic/tectonic"
    });
    let binary = if bundled.is_file() {
        bundled
    } else if development.is_file() {
        development
    } else {
        which::which("tectonic").map_err(|_| {
            "Tectonic is missing. Run scripts/prepare-windows.ps1 or install Tectonic.".to_string()
        })?
    };
    Ok(binary)
}
#[cfg(any(target_os = "windows", target_os = "macos"))]
pub(crate) fn compile_with_tectonic(work_dir: &Path, main_file: &str) -> Result<(), String> {
    let binary = tectonic_binary()?;
    let mut command = std::process::Command::new(&binary);
    #[cfg(target_os = "windows")]
    let _font_config = crate::fonts::configure(&mut command, &binary)?;
    command
        .args([
            "--synctex",
            "--keep-logs",
            "--keep-intermediates",
            main_file,
        ])
        .current_dir(work_dir);
    #[cfg(target_os = "windows")]
    command.creation_flags(CREATE_NO_WINDOW);
    let output = command
        .output()
        .map_err(|e| format!("Could not launch Tectonic: {e}"))?;
    if output.status.success() {
        Ok(())
    } else {
        Err(format!(
            "{}\n{}",
            String::from_utf8_lossy(&output.stdout),
            String::from_utf8_lossy(&output.stderr)
        ))
    }
}

/// Run tectonic compilation in an isolated subprocess.
///
/// This avoids the font cache assertion failure (`font_cache.fonts == NULL`)
/// that occurs when tectonic is called multiple times in the same process.
/// The C-level static `font_cache` in `dpx-pdffont.c` is not cleaned up
/// on compilation failure, causing subsequent calls to abort.
///
/// By spawning a subprocess, each compilation gets a fresh process with
/// clean global state, and cleanup happens automatically on process exit.
fn compile_with_tectonic_subprocess(work_dir: &Path, main_file: &str) -> Result<(), String> {
    let exe = std::env::current_exe()
        .map_err(|e| format!("Failed to get current executable path: {}", e))?;

    let mut cmd = std::process::Command::new(&exe);
    cmd.args(["--tectonic-compile", &work_dir.to_string_lossy(), main_file])
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped());
    #[cfg(target_os = "windows")]
    cmd.creation_flags(CREATE_NO_WINDOW);
    let output = cmd
        .output()
        .map_err(|e| format!("Failed to spawn tectonic subprocess: {}", e))?;

    if output.status.success() {
        Ok(())
    } else {
        let stderr = String::from_utf8_lossy(&output.stderr);
        Err(stderr.trim().to_string())
    }
}

// --- TeXLive Compilation ---

/// Build a PATH that includes the TeXLive bin directory so that xelatex
/// can find xdvipdfmx, kpsewhich, and other tools it invokes internally.
/// GUI apps on macOS have a minimal PATH that doesn't include TeXLive.
fn texlive_env_path(engine: &Path) -> String {
    let texbin = engine
        .parent()
        .map(|p| p.to_string_lossy().to_string())
        .unwrap_or_default();
    let current_path = std::env::var("PATH").unwrap_or_default();
    if current_path.contains(&texbin) {
        current_path
    } else {
        #[cfg(target_os = "windows")]
        {
            format!("{};{}", texbin, current_path)
        }
        #[cfg(not(target_os = "windows"))]
        {
            format!("{}:{}", texbin, current_path)
        }
    }
}

/// Run a single TeX engine pass.  Never returns `Err` for a non-zero exit
/// code — TeXLive returns non-zero for warnings, font substitutions, etc.
/// The only `Err` is when the process cannot be *spawned* at all.
/// The caller decides success by checking whether the PDF was produced.
fn run_texlive_pass(
    engine: &Path,
    args: &[&str],
    main_file: &Path,
    work_dir: &Path,
) -> Result<(), String> {
    let mut cmd = std::process::Command::new(engine);
    if is_miktex_binary(engine) {
        // Use the installed MiKTeX package manager without hidden GUI prompts.
        cmd.arg("--enable-installer");
    }
    cmd.args(args)
        .arg(main_file)
        .current_dir(work_dir)
        .env("PATH", texlive_env_path(engine))
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped());
    #[cfg(target_os = "windows")]
    cmd.creation_flags(CREATE_NO_WINDOW);
    let output = cmd
        .output()
        .map_err(|e| format!("Failed to launch {}: {}", engine.display(), e))?;

    // TeXLive returns non-zero on warnings too — don't fail here.
    // The caller decides success by checking whether the PDF was produced.
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        if !stderr.trim().is_empty() {
            eprintln!("[texlive] engine stderr: {}", stderr.trim());
        }
    }
    Ok(())
}

fn compile_with_texlive(
    work_dir: &Path,
    main_file: &str,
    engine: Option<TexEngine>,
    tex_content: &str,
) -> Result<(), String> {
    let engine_name = match engine {
        Some(TexEngine::XeLaTeX) | None => "xelatex",
        Some(TexEngine::Latex) => "pdflatex",
        Some(TexEngine::LuaLaTeX) => "lualatex",
    };

    let engine_path = find_texlive_binary(engine_name)?;
    let env_path = texlive_env_path(&engine_path);
    eprintln!(
        "[texlive] backend: {} ({})",
        engine_name,
        engine_path.display()
    );
    if let Ok(latexmk) = find_texlive_binary("latexmk") {
        let mode = match engine_name {
            "pdflatex" => "-pdf",
            "lualatex" => "-lualatex",
            _ => "-xelatex",
        };
        let run = |force: bool| -> Result<std::process::Output, String> {
            let mut cmd = std::process::Command::new(&latexmk);
            cmd.arg(mode);
            if force {
                cmd.arg("-g");
            }
            cmd.args([
                "-synctex=1",
                "-interaction=nonstopmode",
                "-halt-on-error",
                "-file-line-error",
            ])
            .arg(main_file)
            .current_dir(work_dir)
            .env("PATH", &env_path);
            #[cfg(target_os = "windows")]
            cmd.creation_flags(CREATE_NO_WINDOW);
            cmd.output()
                .map_err(|e| format!("Cannot run latexmk: {e}"))
        };
        let text = |output: &std::process::Output| {
            format!(
                "{}\n{}",
                String::from_utf8_lossy(&output.stdout),
                String::from_utf8_lossy(&output.stderr)
            )
        };
        // latexmk keeps a record of the last run next to the output. After a failed run
        // it will not try again until a file it tracks changes, even when the cause was
        // outside those files (a compiler choice, an installed package or font).
        let forget_last_run = || {
            let stem = Path::new(main_file)
                .file_stem()
                .and_then(|s| s.to_str())
                .unwrap_or("document");
            for extension in ["fdb_latexmk", "fls"] {
                let _ = std::fs::remove_file(work_dir.join(format!("{stem}.{extension}")));
            }
        };
        let mut output = run(false)?;
        if !output.status.success() && latexmk_is_stuck(&text(&output)) {
            forget_last_run();
            output = run(true)?;
        }
        if !output.status.success() {
            // Leave no stale record: the next attempt must start fresh and show the real error.
            forget_last_run();
            return Err(format!(
                "latexmk failed. Ensure Perl and the selected engine are installed.\n{}",
                text(&output)
            ));
        }
        return Ok(());
    }
    let bib_tool = detect_bib_tool(tex_content);

    // Use "." as output-directory since current_dir is already work_dir.
    // Absolute paths break when they contain ~ (e.g. iCloud's com~apple~CloudDocs)
    // because TeX interprets ~ as a home directory shortcut.
    let output_dir_arg = "-output-directory=.".to_string();
    // Do NOT use -halt-on-error: xelatex is a pipeline (xetex → .xdv → xdvipdfmx → .pdf).
    // With -halt-on-error, recoverable warnings (e.g. missing font shapes) cause xetex to
    // exit non-zero, and the xelatex wrapper skips the xdvipdfmx step — producing .xdv but
    // no .pdf.  -interaction=nonstopmode alone is sufficient to avoid interactive prompts.
    let common_args: Vec<&str> = vec!["-synctex=1", "-interaction=nonstopmode", &output_dir_arg];

    let main_file_path = Path::new(main_file);

    // Pass 1
    run_texlive_pass(&engine_path, &common_args, main_file_path, work_dir)?;

    // Bib pass (if needed)
    let main_stem = Path::new(main_file)
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("document");

    match bib_tool {
        BibTool::Biber => {
            let biber_path = find_texlive_binary("biber")?;
            let mut cmd = std::process::Command::new(&biber_path);
            cmd.arg(main_stem)
                .current_dir(work_dir)
                .env("PATH", &env_path)
                .stdout(std::process::Stdio::piped())
                .stderr(std::process::Stdio::piped());
            #[cfg(target_os = "windows")]
            cmd.creation_flags(CREATE_NO_WINDOW);
            let output = cmd
                .output()
                .map_err(|e| format!("Failed to run biber: {}", e))?;
            if !output.status.success() {
                eprintln!(
                    "[texlive] biber warning: {}",
                    String::from_utf8_lossy(&output.stderr)
                );
            }
        }
        BibTool::BibTeX => {
            let bibtex_path = find_texlive_binary("bibtex")?;
            let aux_file = work_dir.join(format!("{}.aux", main_stem));
            let mut cmd = std::process::Command::new(&bibtex_path);
            cmd.arg(&aux_file)
                .current_dir(work_dir)
                .env("PATH", &env_path)
                .stdout(std::process::Stdio::piped())
                .stderr(std::process::Stdio::piped());
            #[cfg(target_os = "windows")]
            cmd.creation_flags(CREATE_NO_WINDOW);
            let output = cmd
                .output()
                .map_err(|e| format!("Failed to run bibtex: {}", e))?;
            if !output.status.success() {
                eprintln!(
                    "[texlive] bibtex warning: {}",
                    String::from_utf8_lossy(&output.stderr)
                );
            }
        }
        BibTool::None => {}
    }

    // Pass 2: resolve references / TOC
    run_texlive_pass(&engine_path, &common_args, &main_file_path, work_dir)?;

    // Pass 3: stabilize citations (only if bib was used)
    if !matches!(bib_tool, BibTool::None) {
        run_texlive_pass(&engine_path, &common_args, &main_file_path, work_dir)?;
    }

    let pdf_path = work_dir.join(format!("{}.pdf", main_stem));
    let xdv_path = work_dir.join(format!("{}.xdv", main_stem));

    // Fallback: if xelatex produced .xdv but no .pdf (e.g. xdvipdfmx was skipped due to
    // warnings), manually run xdvipdfmx to convert .xdv → .pdf.
    if !pdf_path.exists() && xdv_path.exists() {
        eprintln!("[texlive] .xdv exists but no .pdf — running xdvipdfmx manually");
        if let Ok(xdvipdfmx) = find_texlive_binary("xdvipdfmx") {
            let mut cmd = std::process::Command::new(&xdvipdfmx);
            cmd.args(["-o", &pdf_path.to_string_lossy()])
                .arg(&xdv_path)
                .current_dir(work_dir)
                .env("PATH", &env_path)
                .stdout(std::process::Stdio::piped())
                .stderr(std::process::Stdio::piped());
            #[cfg(target_os = "windows")]
            cmd.creation_flags(CREATE_NO_WINDOW);
            let output = cmd
                .output()
                .map_err(|e| format!("Failed to launch xdvipdfmx: {}", e))?;
            if !output.status.success() {
                let stderr = String::from_utf8_lossy(&output.stderr);
                if !stderr.trim().is_empty() {
                    eprintln!("[texlive] xdvipdfmx stderr: {}", stderr.trim());
                }
            }
        }
    }

    // Success is determined by whether the PDF exists, not by exit codes.
    // The caller (compile_latex) checks pdf_path.exists() and reads the log for errors.
    Ok(())
}

fn is_miktex_binary(path: &Path) -> bool {
    path.to_string_lossy()
        .to_ascii_lowercase()
        .contains("miktex")
}

/// Exercise the same system compiler path used by the desktop app, without a UI.
pub(crate) fn compile_with_system_tex(work_dir: &Path, main_file: &str) -> Result<(), String> {
    let content = std::fs::read_to_string(work_dir.join(main_file)).map_err(|e| e.to_string())?;
    compile_with_texlive(work_dir, main_file, detect_tex_engine(&content), &content)?;
    let stem = Path::new(main_file)
        .file_stem()
        .and_then(|s| s.to_str())
        .ok_or("Invalid main file")?;
    if work_dir.join(format!("{}.pdf", stem)).is_file() {
        Ok(())
    } else {
        let log =
            std::fs::read_to_string(work_dir.join(format!("{}.log", stem))).unwrap_or_default();
        Err(format!(
            "System LaTeX produced no PDF.\n{}",
            extract_error_lines(&log)
        ))
    }
}

// --- SyncTeX Native Parser ---

struct SynctexNode {
    tag: u32,
    line: u32,
    h: f64, // PDF points
    v: f64, // PDF points
    height: f64,
    depth: f64,
}

/// Parse synctex data and find the source location closest to (target_x, target_y) on target_page.
/// Only locations in inputs accepted by `is_source` count: packages and classes
/// also leave records, and nobody can open those from the editor.
fn parse_synctex_data(
    data: &str,
    target_page: u32,
    target_x: f64,
    target_y: f64,
    is_source: impl Fn(&str) -> bool,
) -> Option<(String, u32, u32)> {
    let mut inputs: HashMap<u32, String> = HashMap::new();
    let mut magnification: f64 = 1000.0;
    let mut unit: f64 = 1.0;
    let mut x_offset: f64 = 0.0;
    let mut y_offset: f64 = 0.0;

    let mut in_content = false;
    let mut on_target_page = false;
    // The boxes around the current record: the top and bottom of a line of text
    // (a horizontal box), or nothing for a vertical box.
    let mut boxes: Vec<Option<(f64, f64)>> = Vec::new();
    // The best match so far, among the records inside boxes and among the boxes
    // themselves. A box carries the line where its paragraph ends, so boxes are
    // used only for a page without anything better.
    let mut best_inside: Option<(f64, u32, u32)> = None;
    let mut best_box: Option<(f64, u32, u32)> = None;
    let consider = |best: &mut Option<(f64, u32, u32)>, node: &SynctexNode, line: (f64, f64)| {
        let dx = node.h - target_x;
        // Being on the right line of text matters more than being near its records.
        let dy = 20.0 * (line.0 - target_y).max(target_y - line.1).max(0.0);
        let distance = dx * dx + dy * dy;
        if best.is_none_or(|(nearest, _, _)| distance < nearest) {
            *best = Some((distance, node.tag, node.line));
        }
    };

    for raw_line in data.lines() {
        let line = raw_line.trim();
        if line.is_empty() {
            continue;
        }

        if !in_content {
            if let Some(rest) = line.strip_prefix("Input:") {
                if let Some(colon_pos) = rest.find(':') {
                    if let Ok(tag) = rest[..colon_pos].parse::<u32>() {
                        let name = rest[colon_pos + 1..].trim();
                        if !name.is_empty() && is_source(name) {
                            inputs.insert(tag, name.to_string());
                        }
                    }
                }
            } else if let Some(rest) = line.strip_prefix("Magnification:") {
                magnification = rest.trim().parse().unwrap_or(1000.0);
            } else if let Some(rest) = line.strip_prefix("Unit:") {
                unit = rest.trim().parse().unwrap_or(1.0);
            } else if let Some(rest) = line.strip_prefix("X Offset:") {
                x_offset = rest.trim().parse().unwrap_or(0.0);
            } else if let Some(rest) = line.strip_prefix("Y Offset:") {
                y_offset = rest.trim().parse().unwrap_or(0.0);
            } else if line == "Content:" {
                in_content = true;
            }
            continue;
        }

        // Content section
        if line.starts_with("Postamble:") {
            break;
        }
        // LuaTeX and recent pdfTeX open some inputs after the page content has begun.
        if let Some((tag, name)) = line
            .strip_prefix("Input:")
            .and_then(|rest| rest.split_once(':'))
        {
            if let Ok(tag) = tag.parse::<u32>() {
                if !name.trim().is_empty() && is_source(name.trim()) {
                    inputs.insert(tag, name.trim().to_string());
                }
            }
            continue;
        }

        let Some(kind) = line.as_bytes().first().copied() else {
            continue;
        };
        if kind == b'{' {
            let page: u32 = line.get(1..).and_then(|s| s.parse().ok()).unwrap_or(0);
            on_target_page = page == target_page;
            boxes.clear();
            continue;
        }
        if kind == b'}' {
            on_target_page = false;
            continue;
        }
        if !on_target_page {
            continue;
        }
        match kind {
            b']' | b')' => {
                boxes.pop();
            }
            // Box/node records: [, (, h, v, k, x, g, r, $
            b'[' | b'(' | b'h' | b'v' | b'k' | b'x' | b'g' | b'r' | b'$' => {
                // Convert synctex internal units to PDF points (bp)
                // 1 TeX pt = 65536 sp; 1 inch = 72.27 TeX pt = 72 PDF bp
                let factor = unit * magnification / (1000.0 * 65536.0) * 72.0 / 72.27;
                let node = line
                    .get(1..)
                    .and_then(|s| parse_synctex_node(s, factor, x_offset, y_offset));
                let extent = node
                    .as_ref()
                    .map(|node| (node.v - node.height, node.v + node.depth));
                if let Some(node) = node.filter(|node| inputs.contains_key(&node.tag)) {
                    let own = extent.unwrap_or((node.v, node.v));
                    if matches!(kind, b'[' | b'(') {
                        consider(&mut best_box, &node, own);
                    } else {
                        let line = boxes.last().copied().flatten().unwrap_or(own);
                        consider(&mut best_inside, &node, line);
                    }
                }
                match kind {
                    b'(' => boxes.push(extent),
                    b'[' => boxes.push(None),
                    _ => {}
                }
            }
            _ => {}
        }
    }

    let (_, tag, line) = best_inside.or(best_box)?;
    Some((inputs.get(&tag)?.clone(), line, 0))
}

/// Parse a synctex node record (after stripping the type character).
/// Format: `<tag>,<line>,<column>:<h>,<v>[:<W>,<H>,<D>]`
fn parse_synctex_node(s: &str, factor: f64, x_offset: f64, y_offset: f64) -> Option<SynctexNode> {
    let colon_parts: Vec<&str> = s.splitn(4, ':').collect();
    if colon_parts.len() < 2 {
        return None;
    }

    // Parse tag and line (ignore column)
    let first_part = colon_parts.first()?;
    let tlc: Vec<&str> = first_part.splitn(3, ',').collect();
    if tlc.len() < 2 {
        return None;
    }
    let tag: u32 = tlc.first()?.parse().ok()?;
    let line: u32 = tlc.get(1)?.parse().ok()?;

    // Parse h, v coordinates
    let second_part = colon_parts.get(1)?;
    let hv: Vec<&str> = second_part.splitn(2, ',').collect();
    if hv.len() < 2 {
        return None;
    }
    let h_raw: i64 = hv.first()?.parse().ok()?;
    let v_raw: i64 = hv.get(1)?.parse().ok()?;

    let h = h_raw as f64 * factor + x_offset;
    let v = v_raw as f64 * factor + y_offset;

    // Width, height and depth, when the record has them.
    let size: Vec<f64> = colon_parts
        .get(2)
        .map(|part| {
            part.split(',')
                .map(|value| value.parse::<i64>().unwrap_or(0) as f64 * factor)
                .collect()
        })
        .unwrap_or_default();

    Some(SynctexNode {
        tag,
        line,
        h,
        v,
        height: size.get(1).copied().unwrap_or(0.0).max(0.0),
        depth: size.get(2).copied().unwrap_or(0.0).max(0.0),
    })
}

// --- Tauri Commands ---

#[derive(serde::Serialize)]
pub struct TexliveStatus {
    pub available: bool,
    pub engines: Vec<String>,
    pub version: Option<String>,
}

#[tauri::command]
pub fn detect_texlive() -> TexliveStatus {
    let engines_to_check = ["pdflatex", "xelatex", "lualatex"];
    let mut found_engines = Vec::new();

    for name in &engines_to_check {
        if find_texlive_binary(name).is_ok() {
            found_engines.push(name.to_string());
        }
    }

    let version = find_texlive_binary("pdflatex").ok().and_then(|path| {
        let mut cmd = std::process::Command::new(&path);
        cmd.arg("--version")
            .stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::piped());
        #[cfg(target_os = "windows")]
        cmd.creation_flags(CREATE_NO_WINDOW);
        cmd.output().ok().and_then(|o| {
            let stdout = String::from_utf8_lossy(&o.stdout);
            stdout.lines().next().map(|l| l.to_string())
        })
    });

    TexliveStatus {
        available: !found_engines.is_empty(),
        engines: found_engines,
        version,
    }
}

/// Portable, explicit compiler choice. Stored with the project so backups carry it.
#[derive(Clone, Debug, Default, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ProjectCompiler {
    #[default]
    Default,
    Tectonic,
    Pdflatex,
    Xelatex,
    Lualatex,
}

#[tauri::command]
pub fn project_compiler(
    project_dir: String,
    compiler: Option<ProjectCompiler>,
) -> Result<ProjectCompiler, String> {
    let root = std::fs::canonicalize(&project_dir).map_err(|e| e.to_string())?;
    if !root.is_dir() {
        return Err("Choose a project folder".into());
    }
    let path = root.join("lemlio-compiler.json");
    if std::fs::symlink_metadata(&path).is_ok_and(|m| m.file_type().is_symlink()) {
        return Err("Compiler settings must be a regular project file".into());
    }
    if let Some(choice) = compiler {
        let data = serde_json::to_vec_pretty(&choice).map_err(|e| e.to_string())?;
        std::fs::write(path, data).map_err(|e| e.to_string())?;
        return Ok(choice);
    }
    match std::fs::read(path) {
        Ok(data) => {
            serde_json::from_slice(&data).map_err(|e| format!("Invalid lemlio-compiler.json: {e}"))
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(ProjectCompiler::Default),
        Err(e) => Err(e.to_string()),
    }
}

#[tauri::command]
pub fn compiler_report(project_dir: String) -> Result<serde_json::Value, String> {
    let root = persistent_build_dir(&project_dir);
    let data = std::fs::read(root.join("lemlio-build-report.json")).map_err(|e| e.to_string())?;
    serde_json::from_slice(&data).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn compile_latex(
    state: tauri::State<'_, LatexCompilerState>,
    project_dir: String,
    main_file: String,
    use_texlive: Option<bool>,
) -> Result<tauri::ipc::Response, String> {
    compile_project(&state, project_dir, main_file, use_texlive.unwrap_or(true))
        .await
        .map(tauri::ipc::Response::new)
}

pub(crate) async fn compile_project(
    state: &LatexCompilerState,
    project_dir: String,
    main_file: String,
    use_texlive: bool,
) -> Result<Vec<u8>, String> {
    // Acquire semaphore permit (non-blocking)
    let _permit = state
        .semaphore
        .clone()
        .try_acquire_owned()
        .map_err(|_| "Server busy, too many concurrent compilations".to_string())?;

    // Acquire per-project lock to prevent concurrent compilations on the same build dir.
    let project_lock = {
        let mut locks = state.project_locks.lock().await;
        locks
            .entry(project_dir.clone())
            .or_insert_with(|| Arc::new(tokio::sync::Mutex::new(())))
            .clone()
    };
    let _project_guard = project_lock.lock().await;

    let profile = project_compiler(project_dir.clone(), None)?;
    let use_texlive = match profile {
        ProjectCompiler::Tectonic => false,
        ProjectCompiler::Default => use_texlive,
        _ => true,
    };
    let t0 = std::time::Instant::now();
    let original_root = std::fs::canonicalize(&project_dir).map_err(|e| e.to_string())?;
    let original_main =
        std::fs::canonicalize(original_root.join(&main_file)).map_err(|e| e.to_string())?;
    if !original_main.starts_with(&original_root) {
        return Err("The main file must stay inside the project".into());
    }
    let project_pdf = original_main.with_extension("pdf");
    let build_root = persistent_build_dir(&project_dir);
    let (work_dir, main_file) = compilation_directory(&build_root, &main_file)?;

    let main_file_name = Path::new(&main_file)
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("document")
        .to_string();

    // Set up build directory (offload blocking I/O to avoid starving the async runtime)
    let is_reuse = build_root.exists();

    {
        let build_root = build_root.clone();
        let project_dir = project_dir.clone();
        tokio::task::spawn_blocking(move || {
            if is_reuse {
                sync_source_files(Path::new(&project_dir), &build_root)
                    .map_err(|e| format!("Failed to sync project: {}", e))
            } else {
                std::fs::create_dir_all(&build_root)
                    .map_err(|e| format!("Failed to create build dir: {}", e))?;
                copy_dir_recursive(Path::new(&project_dir), &build_root)
                    .map_err(|e| format!("Failed to copy project: {}", e))
            }
        })
        .await
        .map_err(|e| format!("File sync task panicked: {}", e))??;
    }

    eprintln!(
        "[latex] +{:.0}ms {} ({}, backend={})",
        t0.elapsed().as_millis(),
        if is_reuse {
            "sync source files"
        } else {
            "full copy"
        },
        if is_reuse { "reuse" } else { "first build" },
        if use_texlive { "texlive" } else { "tectonic" }
    );

    // Remove stale PDF so a failed compile doesn't return the previous result.
    let pdf_path = work_dir.join(format!("{}.pdf", main_file_name));
    let _ = std::fs::remove_file(&pdf_path);

    // Verify the main TeX file exists before attempting compilation
    let main_tex_path = work_dir.join(&main_file);
    if !main_tex_path.exists() {
        return Err(format!(
            "Compilation failed\n\nNo .tex file found: \"{}\". Create a document.tex or main.tex file to compile.",
            main_file
        ));
    }

    // Detect TeX engine from magic comment
    let main_tex_content = std::fs::read_to_string(&main_tex_path).unwrap_or_default();
    // Record package versions in the build log without changing project sources.
    std::fs::write(&main_tex_path, format!("\\listfiles{}", main_tex_content))
        .map_err(|e| format!("Cannot prepare compiler diagnostics: {e}"))?;
    crate::latex_compat::prepare_xcolor(&build_root, &main_tex_path)
        .map_err(|error| format!("Cannot prepare package options: {error}"))?;
    if !use_texlive {
        crate::eps::prepare(&std::fs::canonicalize(&build_root).map_err(|e| e.to_string())?)?;
    }
    crate::portable_fonts::prepare(&build_root, &main_tex_path)?;
    let requested_engine = detect_tex_engine(&main_tex_content);
    let engine = match profile {
        ProjectCompiler::Pdflatex => Some(TexEngine::Latex),
        ProjectCompiler::Xelatex => Some(TexEngine::XeLaTeX),
        ProjectCompiler::Lualatex => Some(TexEngine::LuaLaTeX),
        _ => requested_engine,
    };
    if !use_texlive && matches!(engine, Some(TexEngine::Latex) | Some(TexEngine::LuaLaTeX)) {
        return Err("This document requests pdfLaTeX or LuaLaTeX. Tectonic uses XeTeX. Choose the matching engine in the project's compiler menu; install MiKTeX or TeX Live if needed.".into());
    }

    // Save engine name before `engine` is moved into the spawn_blocking closure
    let engine_name_for_label = match &engine {
        Some(TexEngine::XeLaTeX) | None => "xelatex",
        Some(TexEngine::Latex) => "pdflatex",
        Some(TexEngine::LuaLaTeX) => "lualatex",
    };
    let backend_label = if use_texlive {
        let distribution = find_texlive_binary(engine_name_for_label)
            .ok()
            .map(|path| {
                if is_miktex_binary(&path) {
                    "MiKTeX"
                } else {
                    "TeX Live"
                }
            })
            .unwrap_or("System LaTeX");
        format!("{}/{}", distribution, engine_name_for_label)
    } else {
        "Tectonic".to_string()
    };

    let mut compile_result = if use_texlive {
        let work_dir_clone = work_dir.clone();
        let main_file_clone = main_file.clone();
        let result = tokio::task::spawn_blocking(move || {
            lower_thread_priority();
            compile_with_texlive(&work_dir_clone, &main_file_clone, engine, &main_tex_content)
        })
        .await
        .map_err(|e| format!("Compilation task panicked: {}", e))?;
        eprintln!(
            "[latex] +{:.0}ms texlive done (ok={})",
            t0.elapsed().as_millis(),
            result.is_ok()
        );
        result
    } else {
        // Run Tectonic in a subprocess to isolate C-level global state (font cache, etc.).
        let work_dir_clone = work_dir.clone();
        let main_file_clone = main_file.clone();
        let result = tokio::task::spawn_blocking(move || {
            lower_thread_priority();
            compile_with_tectonic_subprocess(&work_dir_clone, &main_file_clone)
        })
        .await
        .map_err(|e| format!("Compilation task panicked: {}", e))?;
        eprintln!(
            "[latex] +{:.0}ms tectonic done (ok={})",
            t0.elapsed().as_millis(),
            result.is_ok()
        );
        result
    };

    let log_path = work_dir.join(format!("{}.log", main_file_name));

    // Handle "No pages of output" — retry with \AtEndDocument{\null} injection (Tectonic only).
    // TeXLive multi-pass handles this differently; the injection is Tectonic-specific.
    if !use_texlive && !pdf_path.exists() {
        let log_path_clone = log_path.clone();
        let main_tex = work_dir.join(&main_file);
        let pdf_path_clone = pdf_path.clone();
        let main_file_clone = main_file.clone();
        let work_dir_clone = work_dir.clone();

        let needs_retry = tokio::task::spawn_blocking(move || {
            let log_content = std::fs::read_to_string(&log_path_clone).unwrap_or_default();
            if !log_content.contains("No pages of output") || has_real_errors(&log_content) {
                return Ok(false);
            }
            eprintln!("[latex] no pages of output — retrying with \\null injection");
            if let Ok(content) = std::fs::read_to_string(&main_tex) {
                if let Some(pos) = content.find("\\begin{document}") {
                    let modified = format!(
                        "{}\\AtEndDocument{{\\null}}{}",
                        &content[..pos],
                        &content[pos..]
                    );
                    let _ = std::fs::write(&main_tex, &modified);
                    return Ok(true);
                }
            }
            Ok::<bool, String>(false)
        })
        .await
        .map_err(|e| format!("Retry prep panicked: {}", e))??;

        if needs_retry {
            let retry_result = tokio::task::spawn_blocking(move || {
                compile_with_tectonic_subprocess(&work_dir_clone, &main_file_clone)
            })
            .await
            .map_err(|e| format!("Retry task panicked: {}", e))?;
            eprintln!(
                "[latex] empty-body retry: ok={} pdf_exists={}",
                retry_result.is_ok(),
                pdf_path_clone.exists()
            );
            compile_result = retry_result;
        }
    }

    // Store build info
    {
        let mut builds = state.last_builds.lock().await;
        builds.insert(
            project_dir.clone(),
            BuildInfo {
                build_root: build_root.clone(),
                work_dir: work_dir.clone(),
                main_file_name: main_file_name.clone(),
            },
        );
    }

    if pdf_path.exists() && compile_result.is_ok() {
        let log_content = std::fs::read_to_string(&log_path).unwrap_or_default();
        let warnings: Vec<_> = log_content
            .lines()
            .filter(|line| {
                let line = line.to_lowercase();
                (line.contains("font") && (line.contains("substitut") || line.contains("warning")))
                    || line.contains("missing character")
            })
            .take(30)
            .collect();
        let binary = if use_texlive {
            find_texlive_binary(engine_name_for_label).ok()
        } else {
            #[cfg(any(target_os = "windows", target_os = "macos"))]
            {
                tectonic_binary().ok()
            }
            #[cfg(not(any(target_os = "windows", target_os = "macos")))]
            {
                None
            }
        };
        let version = binary.as_ref().and_then(|binary| {
            let mut cmd = std::process::Command::new(binary);
            cmd.arg("--version");
            #[cfg(target_os = "windows")]
            cmd.creation_flags(CREATE_NO_WINDOW);
            cmd.output().ok().map(|o| {
                String::from_utf8_lossy(&o.stdout)
                    .lines()
                    .take(3)
                    .collect::<Vec<_>>()
                    .join("\n")
            })
        });
        let font_log: Vec<_> = log_content
            .lines()
            .filter(|l| {
                l.contains(".otf") || l.contains(".ttf") || l.contains(".sty") || l.contains(".cls")
            })
            .take(200)
            .collect();
        let report = serde_json::json!({"backend": backend_label, "version": version,
            "binary": binary, "mainFile": main_file, "profile": profile,
            "warnings": warnings, "fontAndPackageLog": font_log,
            "portableFonts": crate::portable_fonts::inventory(&work_dir),
            "note": "Diagnostic record; matching fonts and package versions are required to reproduce layout."});
        std::fs::write(
            build_root.join("lemlio-build-report.json"),
            serde_json::to_vec_pretty(&report).map_err(|e| e.to_string())?,
        )
        .map_err(|e| format!("Could not save compiler report: {e}"))?;
        if !warnings.is_empty() {
            let _ = std::fs::remove_file(&pdf_path);
            return Err(format!("Compilation stopped: fonts were substituted or glyphs were missing. Include the exact font files, or select the document's original engine (for example, pdfLaTeX for a legacy fontenc template), then recompile.\n{}", warnings.join("\n")));
        }
        let pdf_path_clone = pdf_path.clone();
        let pdf_bytes = tokio::task::spawn_blocking(move || std::fs::read(&pdf_path_clone))
            .await
            .map_err(|e| format!("PDF read task panicked: {}", e))?
            .map_err(|e| format!("Failed to read PDF: {}", e))?;
        save_project_pdf(&project_pdf, &pdf_bytes)?;
        eprintln!(
            "[latex] +{:.0}ms total (reuse={}, backend={}) pdf_size={}KB",
            t0.elapsed().as_millis(),
            is_reuse,
            backend_label,
            pdf_bytes.len() / 1024
        );
        Ok(pdf_bytes)
    } else {
        let log_content = std::fs::read_to_string(&log_path).unwrap_or_default();
        let details = extract_error_lines(&log_content);
        let msg = if details.is_empty() || !has_real_errors(&log_content) {
            match compile_result {
                Err(e) => {
                    let important = e
                        .lines()
                        .filter(|line| {
                            line.starts_with("error:")
                                || line.starts_with("caused by:")
                                || line.contains("PostScript images are not supported")
                        })
                        .take(12)
                        .collect::<Vec<_>>()
                        .join("\n");
                    if important.is_empty() {
                        e
                    } else {
                        important
                    }
                }
                Ok(_) => "Compilation failed: no PDF generated".to_string(),
            }
        } else {
            details
        };
        if !use_texlive && (tectonic_font_gap(&msg) || tectonic_font_gap(&log_content)) {
            return Err(format!("Tectonic cannot build a required font. Select the document's matching pdfLaTeX, XeLaTeX, or LuaLaTeX engine from the PDF toolbar and install MiKTeX or TeX Live if needed. Lemlio has not substituted the font or switched engines.\n{msg}"));
        }
        Err(format!("Compilation failed ({})\n\n{}", backend_label, msg))
    }
}

fn save_project_pdf(destination: &Path, bytes: &[u8]) -> Result<(), String> {
    use std::io::Write;
    if std::fs::symlink_metadata(destination).is_ok_and(|m| m.file_type().is_symlink()) {
        return Err("Cannot replace a PDF symlink; choose a regular project output file".into());
    }
    let mut output =
        tempfile::NamedTempFile::new_in(destination.parent().ok_or("Invalid PDF path")?)
            .map_err(|e| e.to_string())?;
    output.write_all(bytes).map_err(|e| e.to_string())?;
    output.as_file().sync_all().map_err(|e| e.to_string())?;
    output.persist(destination).map_err(|e| format!("Compiled successfully, but could not update {}: {}. Close any external PDF reader locking this file and retry.", destination.display(), e.error))?;
    Ok(())
}

/// The source location behind a point of the compiled PDF. `main_file` names the
/// document on screen, so this also works for a PDF compiled before Lemlio was
/// restarted; without it the project's latest compile of this run is used.
#[tauri::command]
pub async fn synctex_edit(
    state: tauri::State<'_, LatexCompilerState>,
    project_dir: String,
    main_file: Option<String>,
    page: u32,
    x: f64,
    y: f64,
) -> Result<SynctexResult, String> {
    let (build_root, work_dir, name) = match main_file {
        Some(main_file) => {
            let build_root = persistent_build_dir(&project_dir);
            let (work_dir, file) = compilation_directory(&build_root, &main_file)?;
            let name = Path::new(&file)
                .file_stem()
                .and_then(|stem| stem.to_str())
                .ok_or("Invalid main TeX filename")?
                .to_string();
            (build_root, work_dir, name)
        }
        None => {
            let builds = state.last_builds.lock().await;
            let build = builds
                .get(&project_dir)
                .ok_or("No build found for this project")?;
            (
                build.build_root.clone(),
                build.work_dir.clone(),
                build.main_file_name.clone(),
            )
        }
    };
    locate_source(build_root, work_dir, name, page, x, y).await
}

async fn locate_source(
    build_root: PathBuf,
    work_dir: PathBuf,
    name: String,
    page: u32,
    x: f64,
    y: f64,
) -> Result<SynctexResult, String> {
    let synctex_gz = work_dir.join(format!("{name}.synctex.gz"));
    let synctex_plain = work_dir.join(format!("{name}.synctex"));

    // Read, decompress, and parse synctex data (blocking I/O + CPU work → offload)
    tokio::task::spawn_blocking(move || {
        let synctex_data = if synctex_gz.exists() {
            let compressed = std::fs::read(&synctex_gz)
                .map_err(|e| format!("Failed to read synctex.gz: {}", e))?;
            let mut decoder = flate2::read::GzDecoder::new(&compressed[..]);
            // File names may be in the system's own encoding.
            let mut data = Vec::new();
            decoder
                .read_to_end(&mut data)
                .map_err(|e| format!("Failed to decompress synctex: {}", e))?;
            Ok::<_, String>(String::from_utf8_lossy(&data).into_owned())
        } else if synctex_plain.exists() {
            std::fs::read(&synctex_plain)
                .map(|data| String::from_utf8_lossy(&data).into_owned())
                .map_err(|e| format!("Failed to read synctex: {}", e))
        } else {
            Err("No synctex data found. Recompile with synctex enabled.".to_string())
        }?;

        let in_project = |file: &str| {
            let file = synctex_project_file(&build_root, &work_dir, file);
            !Path::new(&file).is_absolute() && !file.starts_with('/') && !file.starts_with("../")
        };
        let (file, line, column) = parse_synctex_data(&synctex_data, page, x, y, in_project)
            .ok_or("Could not resolve source location")?;
        let file = synctex_project_file(&build_root, &work_dir, &file);
        Ok(SynctexResult { file, line, column })
    })
    .await
    .map_err(|e| format!("Synctex task panicked: {}", e))?
}

/// Clear in-memory build state on app exit.
/// Persistent build directories are intentionally kept for fast restart.
pub async fn cleanup_all_builds(state: &LatexCompilerState) {
    let mut builds = state.last_builds.lock().await;
    builds.clear();
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn successful_pdf_save_replaces_the_existing_project_copy() {
        let temp = tempfile::tempdir().unwrap();
        let destination = temp.path().join("paper.pdf");
        std::fs::write(&destination, b"old PDF").unwrap();
        save_project_pdf(&destination, b"%PDF-new").unwrap();
        assert_eq!(std::fs::read(destination).unwrap(), b"%PDF-new");
    }

    #[test]
    fn compiler_choice_is_portable_and_invalid_choices_are_not_silently_ignored() {
        let temp = tempfile::tempdir().unwrap();
        let path = temp.path().to_string_lossy().to_string();
        assert!(matches!(
            project_compiler(path.clone(), None).unwrap(),
            ProjectCompiler::Default
        ));
        for choice in [
            ProjectCompiler::Tectonic,
            ProjectCompiler::Pdflatex,
            ProjectCompiler::Xelatex,
            ProjectCompiler::Lualatex,
        ] {
            let encoded = serde_json::to_string(&choice).unwrap();
            project_compiler(path.clone(), Some(choice)).unwrap();
            assert_eq!(
                serde_json::to_string(&project_compiler(path.clone(), None).unwrap()).unwrap(),
                encoded
            );
        }
        std::fs::write(
            temp.path().join("lemlio-compiler.json"),
            "\"unknown-engine\"",
        )
        .unwrap();
        assert!(project_compiler(path, None)
            .unwrap_err()
            .contains("Invalid lemlio-compiler.json"));
    }

    #[tokio::test]
    async fn tectonic_does_not_silently_ignore_requested_pdftex_or_luatex() {
        for engine in ["pdflatex", "lualatex"] {
            let temp = tempfile::tempdir().unwrap();
            std::fs::write(temp.path().join("main.tex"), format!("% !TEX program = {engine}\n\\documentclass{{article}}\n\\begin{{document}}Test\\end{{document}}" )).unwrap();
            let error = compile_project(
                &LatexCompilerState::default(),
                temp.path().to_string_lossy().into(),
                "main.tex".into(),
                false,
            )
            .await
            .unwrap_err();
            assert!(error.contains("Choose the matching engine"), "{error}");
        }
    }

    #[test]
    fn latexmk_refusing_to_rerun_is_recognised() {
        assert!(latexmk_is_stuck(
            "Latexmk: Nothing to do for 'main.tex'.\npdflatex: gave an error in previous invocation of latexmk."
        ));
        assert!(!latexmk_is_stuck("! Undefined control sequence.\nl.3 \\undefinedcommand"));
    }

    #[test]
    #[ignore = "needs MiKTeX or TeX Live with latexmk installed"]
    fn a_failed_latexmk_run_does_not_leave_the_next_one_stuck() {
        if find_texlive_binary("latexmk").is_err() {
            return;
        }
        let temp = tempfile::tempdir().unwrap();
        std::fs::write(
            temp.path().join("main.tex"),
            "\\documentclass{article}\n\\begin{document}\n\\undefinedcommand\n\\end{document}\n",
        )
        .unwrap();
        for attempt in 1..=3 {
            let error = compile_with_texlive(temp.path(), "main.tex", Some(TexEngine::Latex), "")
                .unwrap_err();
            assert!(
                !error.contains("gave an error in previous invocation"),
                "attempt {attempt} was stuck:\n{error}"
            );
            assert!(
                error.contains("Undefined control sequence"),
                "attempt {attempt} did not show the real error:\n{error}"
            );
        }
    }

    #[test]
    fn tectonic_font_gaps_are_recognised_and_ordinary_errors_are_not() {
        assert!(tectonic_font_gap(
            "warning: Tectonic unable to generate PK font \"bang10\" (dpi 600) on-the-fly"
        ));
        assert!(tectonic_font_gap(
            "caused by: Cannot proceed without .vf or \"physical\" font for PDF output..."
        ));
        assert!(tectonic_font_gap(
            "Font \\x=bang10 at 10pt not loadable: Metric (TFM) file not found"
        ));
        assert!(!tectonic_font_gap("! Undefined control sequence."));
        assert!(!tectonic_font_gap("LaTeX Warning: File `a.pdf' not found"));
    }

    // --- detect_bib_tool ---

    #[test]
    fn test_detect_bib_tool_biber() {
        let content =
            "\\documentclass{article}\n\\usepackage{biblatex}\n\\begin{document}\n\\end{document}";
        assert_eq!(detect_bib_tool(content), BibTool::Biber);
    }

    #[test]
    fn test_detect_bib_tool_biblatex_with_options() {
        let content = "\\documentclass{article}\n\\usepackage[style=apa,backend=biber]{biblatex}\n\\begin{document}";
        assert_eq!(detect_bib_tool(content), BibTool::Biber);
    }

    #[test]
    fn test_detect_bib_tool_bibtex() {
        let content = "\\documentclass{article}\n\\bibliography{refs}\n\\end{document}";
        assert_eq!(detect_bib_tool(content), BibTool::BibTeX);
    }

    #[test]
    fn test_detect_bib_tool_addbibresource() {
        let content = "\\documentclass{article}\n\\addbibresource{refs.bib}\n\\end{document}";
        assert_eq!(detect_bib_tool(content), BibTool::BibTeX);
    }

    #[test]
    fn test_detect_bib_tool_none() {
        let content = "\\documentclass{article}\n\\begin{document}\nHello\n\\end{document}";
        assert_eq!(detect_bib_tool(content), BibTool::None);
    }

    #[test]
    fn test_detect_bib_tool_commented_out() {
        let content = "\\documentclass{article}\n% \\bibliography{refs}\n% \\usepackage{biblatex}\n\\end{document}";
        assert_eq!(detect_bib_tool(content), BibTool::None);
    }

    // --- extract_error_lines ---

    #[test]
    fn test_extract_error_lines_empty_log() {
        assert_eq!(extract_error_lines(""), "");
    }

    #[test]
    fn test_extract_error_lines_no_pages() {
        let log = "Some preamble\nNo pages of output.\nSome trailing";
        let result = extract_error_lines(log);
        assert_eq!(
            result,
            "No pages of output. Add visible content to the document body."
        );
    }

    #[test]
    fn test_extract_error_lines_with_errors() {
        let log = "line 1\n! Undefined control sequence.\nline 3\n! Missing $ inserted.\nline 5";
        let result = extract_error_lines(log);
        assert!(result.contains("Undefined control sequence"));
        assert!(result.contains("Missing $ inserted"));
    }

    #[test]
    fn test_extract_error_lines_error_colon() {
        let log = "stuff\nLatex Error: Bad math environment\nmore stuff";
        let result = extract_error_lines(log);
        assert!(result.contains("Error:"));
    }

    #[test]
    fn test_extract_error_lines_no_errors_returns_tail() {
        let log = "a".repeat(1000);
        let result = extract_error_lines(&log);
        // Should return last 500 chars
        assert_eq!(result.len(), 500);
    }

    #[test]
    fn test_extract_error_lines_limits_to_10() {
        let mut log = String::new();
        for i in 0..20 {
            log.push_str(&format!("! Error number {}\n", i));
        }
        let result = extract_error_lines(&log);
        assert!(result.contains("---- Engine output ----"));
        let count = result.lines().count();
        assert!(count <= 120);
    }

    // --- persistent_build_dir ---

    #[test]
    fn test_persistent_build_dir() {
        let dir = persistent_build_dir("/Users/dev/my-project");
        assert_eq!(dir, PathBuf::from("/Users/dev/my-project/.prism/build"));
    }

    #[test]
    fn nested_main_resolves_figures_after_first_build_and_resync() {
        let source = tempfile::tempdir().unwrap();
        let build = tempfile::tempdir().unwrap();
        let figure = Path::new("latex/figs/title.png");
        std::fs::create_dir_all(source.path().join("latex/figs")).unwrap();
        std::fs::write(
            source.path().join("latex/paper.tex"),
            "\\includegraphics{figs/title.png}",
        )
        .unwrap();
        std::fs::write(source.path().join(figure), b"original figure").unwrap();
        copy_dir_recursive(source.path(), build.path()).unwrap();
        let (work_dir, filename) = compilation_directory(build.path(), "latex/paper.tex").unwrap();
        assert_eq!(filename, "paper.tex");
        assert!(work_dir.join(&filename).is_file());
        assert_eq!(
            std::fs::read(work_dir.join("figs/title.png")).unwrap(),
            b"original figure"
        );
        std::fs::write(source.path().join(figure), b"replacement figure").unwrap();
        sync_source_files(source.path(), build.path()).unwrap();
        assert_eq!(
            std::fs::read(work_dir.join("figs/title.png")).unwrap(),
            b"replacement figure"
        );
    }

    #[test]
    fn compilation_directory_preserves_root_projects_and_separates_nested_outputs() {
        let build = tempfile::tempdir().unwrap();
        let (root_dir, filename) = compilation_directory(build.path(), "main.tex").unwrap();
        assert_eq!(root_dir, build.path());
        assert_eq!(filename, "main.tex");
        let (first, _) = compilation_directory(build.path(), "first/main.tex").unwrap();
        let (second, _) = compilation_directory(build.path(), "second/main.tex").unwrap();
        assert_ne!(first.join("main.pdf"), second.join("main.pdf"));
        assert!(compilation_directory(build.path(), "../outside.tex").is_err());
        assert!(compilation_directory(build.path(), "").is_err());
    }

    #[test]
    fn nested_synctex_locations_keep_project_relative_folder() {
        let build = tempfile::tempdir().unwrap();
        let work_dir = build.path().join("latex");
        assert_eq!(
            synctex_project_file(build.path(), &work_dir, "./paper.tex"),
            "latex/paper.tex"
        );
        assert_eq!(
            synctex_project_file(build.path(), &work_dir, ".\\chapters\\intro.tex"),
            "latex/chapters/intro.tex"
        );
        assert_eq!(
            synctex_project_file(build.path(), &work_dir, "../shared/data.tex"),
            "shared/data.tex"
        );
        assert_eq!(
            synctex_project_file(
                build.path(),
                &work_dir,
                &work_dir.join("paper.tex").to_string_lossy()
            ),
            "latex/paper.tex"
        );
        assert_eq!(
            synctex_project_file(build.path(), build.path(), "./main.tex"),
            "main.tex"
        );
    }

    // --- parse_synctex_node ---

    #[test]
    fn test_parse_synctex_node_basic() {
        // Format: tag,line,column:h,v
        let node = parse_synctex_node("1,42,0:1000,2000", 1.0, 0.0, 0.0);
        assert!(node.is_some());
        let node = node.unwrap();
        assert_eq!(node.tag, 1);
        assert_eq!(node.line, 42);
        assert_eq!(node.h, 1000.0);
        assert_eq!(node.v, 2000.0);
    }

    #[test]
    fn test_parse_synctex_node_with_dimensions() {
        // Format: tag,line,column:h,v:W,H,D
        let node = parse_synctex_node("3,10,0:500,600:100,20,5", 1.0, 0.0, 0.0);
        assert!(node.is_some());
        let node = node.unwrap();
        assert_eq!(node.tag, 3);
        assert_eq!(node.line, 10);
    }

    #[test]
    fn test_parse_synctex_node_with_offset() {
        let node = parse_synctex_node("1,1,0:0,0", 1.0, 10.0, 20.0);
        let node = node.unwrap();
        assert_eq!(node.h, 10.0); // 0 * 1.0 + 10.0
        assert_eq!(node.v, 20.0); // 0 * 1.0 + 20.0
    }

    #[test]
    fn test_parse_synctex_node_invalid_missing_colon() {
        assert!(parse_synctex_node("1,1,0", 1.0, 0.0, 0.0).is_none());
    }

    #[test]
    fn test_parse_synctex_node_invalid_missing_comma() {
        assert!(parse_synctex_node("1:100,200", 1.0, 0.0, 0.0).is_none());
    }

    // --- parse_synctex_data ---

    #[test]
    fn test_parse_synctex_data_basic() {
        let data = "\
SyncTeX Version:1
Input:1:./main.tex
Magnification:1000
Unit:1
X Offset:0
Y Offset:0
Content:
{1
h1,5,0:1000,2000:500,100,0
}1
Postamble:
";
        let result = parse_synctex_data(data, 1, 50.0, 50.0, |_| true);
        assert!(result.is_some());
        let (file, line, _col) = result.unwrap();
        assert_eq!(file, "./main.tex");
        assert_eq!(line, 5);
    }

    #[test]
    fn test_parse_synctex_data_wrong_page() {
        let data = "\
Input:1:./main.tex
Magnification:1000
Unit:1
X Offset:0
Y Offset:0
Content:
{1
h1,5,0:1000,2000
}1
Postamble:
";
        // Looking for page 2 but data only has page 1
        let result = parse_synctex_data(data, 2, 50.0, 50.0, |_| true);
        assert!(result.is_none());
    }

    #[test]
    fn test_parse_synctex_data_closest_node() {
        let data = "\
Input:1:./main.tex
Magnification:1000
Unit:1
X Offset:0
Y Offset:0
Content:
{1
h1,10,0:0,0
h1,20,0:100000000,100000000
}1
Postamble:
";
        // (0, 0) is closer to the first node
        let result = parse_synctex_data(data, 1, 0.0, 0.0, |_| true);
        assert!(result.is_some());
        let (_, line, _) = result.unwrap();
        assert_eq!(line, 10);
    }

    #[test]
    fn test_parse_synctex_data_empty() {
        let result = parse_synctex_data("", 1, 0.0, 0.0, |_| true);
        assert!(result.is_none());
    }

    #[test]
    fn a_click_finds_the_line_of_text_and_ignores_packages() {
        // Two lines of one paragraph (source lines 7 and 8) whose boxes both carry
        // the paragraph's last line, plus a record left by a package on top.
        let data = "\
Input:1:./main.tex
Input:2:
Input:3:/texmf/article.cls
Magnification:1000
Unit:65781
Content:
{1
[1,9:0,0:400,700,0
(1,9:100,100:300,8,2
g1,7:150,100
g1,7:300,100
)
(1,9:100,112:300,8,2
g1,8:120,112
g3,55:200,112
g2,1:200,112
)
]
}1
Postamble:
";
        let at = |x, y| parse_synctex_data(data, 1, x, y, |name| name.starts_with("./"));
        assert_eq!(at(200.0, 97.0).unwrap(), ("./main.tex".into(), 7, 0));
        assert_eq!(at(200.0, 109.0).unwrap(), ("./main.tex".into(), 8, 0));
    }

    /// Compiles a real document: `cargo test real_documents -- --ignored`.
    #[tokio::test]
    #[ignore]
    async fn real_documents_resolve_to_their_source() {
        let build = std::env::var("LEMLIO_SYNCTEX_DIR").unwrap();
        let build = PathBuf::from(build);
        let page_points = std::env::var("LEMLIO_SYNCTEX_POINTS").unwrap();
        for point in page_points.split(';') {
            let v: Vec<f64> = point.split(',').map(|n| n.parse().unwrap()).collect();
            let name = std::env::var("LEMLIO_SYNCTEX_NAME").unwrap();
            let found =
                locate_source(build.clone(), build.clone(), name, v[0] as u32, v[1], v[2]).await;
            match found {
                Ok(at) => println!("{point} -> {}:{}", at.file, at.line),
                Err(error) => println!("{point} -> {error}"),
            }
        }
    }

    // --- extract_error_lines additional edge cases ---

    #[test]
    fn test_extract_error_lines_mixed_error_formats() {
        let log = "preamble\n! LaTeX Error: File not found.\nl.42 \\input{missing}\nerror: compilation stopped";
        let result = extract_error_lines(log);
        assert!(result.contains("LaTeX Error"));
        assert!(result.contains("error: compilation stopped"));
    }

    #[test]
    fn test_extract_error_lines_short_log_no_errors() {
        let log = "This is a short log without errors";
        let result = extract_error_lines(log);
        // Short log (< 500 chars) returned as tail
        assert_eq!(result, log);
    }

    // --- parse_synctex_node additional edge cases ---

    #[test]
    fn test_parse_synctex_node_negative_coordinates() {
        let node = parse_synctex_node("1,1,0:-500,300", 1.0, 0.0, 0.0);
        assert!(node.is_some());
        let n = node.unwrap();
        assert_eq!(n.h, -500.0);
        assert_eq!(n.v, 300.0);
    }

    #[test]
    fn test_parse_synctex_node_factor_scaling() {
        // factor=2.0 should double the coordinates
        let node = parse_synctex_node("1,1,0:100,200", 2.0, 0.0, 0.0);
        let n = node.unwrap();
        assert_eq!(n.h, 200.0);
        assert_eq!(n.v, 400.0);
    }

    #[test]
    fn test_parse_synctex_node_zero_tag_and_line() {
        let node = parse_synctex_node("0,0,0:0,0", 1.0, 0.0, 0.0);
        let n = node.unwrap();
        assert_eq!(n.tag, 0);
        assert_eq!(n.line, 0);
    }

    // --- parse_synctex_data additional edge cases ---

    #[test]
    fn test_parse_synctex_data_multiple_inputs() {
        let data = "\
Input:1:./main.tex
Input:2:./chapter1.tex
Magnification:1000
Unit:1
X Offset:0
Y Offset:0
Content:
{1
h2,15,0:500,500
}1
Postamble:
";
        let result = parse_synctex_data(data, 1, 0.0, 0.0, |_| true);
        assert!(result.is_some());
        let (file, line, _) = result.unwrap();
        assert_eq!(file, "./chapter1.tex");
        assert_eq!(line, 15);
    }

    #[test]
    fn test_parse_synctex_data_multiple_pages() {
        let data = "\
Input:1:./main.tex
Magnification:1000
Unit:1
X Offset:0
Y Offset:0
Content:
{1
h1,5,0:100,100
}1
{2
h1,25,0:200,200
}2
Postamble:
";
        let result = parse_synctex_data(data, 2, 200.0, 200.0, |_| true);
        assert!(result.is_some());
        let (_, line, _) = result.unwrap();
        assert_eq!(line, 25);
    }

    // --- extract_error_lines: real errors take priority over "No pages of output" ---

    #[test]
    fn test_extract_error_lines_real_errors_over_no_pages() {
        let log = "Some preamble\n! LaTeX Error: File `missing.sty' not found.\nNo pages of output.\nMore stuff";
        let result = extract_error_lines(log);
        assert!(
            result.contains("LaTeX Error"),
            "real error should be shown, got: {}",
            result
        );
        assert!(
            !result.contains("Add visible content"),
            "No pages fallback should NOT appear"
        );
    }

    // --- has_real_errors ---

    #[test]
    fn test_has_real_errors_with_bang() {
        assert!(has_real_errors("ok\n! Undefined control sequence.\nmore"));
    }

    #[test]
    fn test_has_real_errors_with_error_colon() {
        assert!(has_real_errors("LaTeX Error: Bad math\nstuff"));
    }

    #[test]
    fn test_has_real_errors_none() {
        assert!(!has_real_errors("This is pdfTeX\nNo pages of output.\n"));
    }

    // --- detect_tex_engine ---

    #[test]
    fn test_detect_tex_engine_xelatex() {
        let content = "% !TEX program = xelatex\n\\documentclass{article}\n";
        assert_eq!(detect_tex_engine(content), Some(TexEngine::XeLaTeX));
    }

    #[test]
    fn test_detect_tex_engine_pdflatex() {
        let content = "% !TEX program = pdflatex\n\\documentclass{article}\n";
        assert_eq!(detect_tex_engine(content), Some(TexEngine::Latex));
    }

    #[test]
    fn test_detect_tex_engine_lualatex() {
        let content = "% !TEX program = lualatex\n\\documentclass{article}\n";
        assert_eq!(detect_tex_engine(content), Some(TexEngine::LuaLaTeX));
    }

    #[test]
    fn test_detect_tex_engine_none() {
        let content = "\\documentclass{article}\n\\begin{document}\nHello\n\\end{document}\n";
        assert_eq!(detect_tex_engine(content), None);
    }

    #[test]
    fn test_detect_tex_engine_case_insensitive() {
        let content = "% !TEX program = XeLaTeX\n";
        assert_eq!(detect_tex_engine(content), Some(TexEngine::XeLaTeX));
    }

    #[test]
    fn test_detect_tex_engine_no_spaces() {
        let content = "%!TEX program=xelatex\n";
        assert_eq!(detect_tex_engine(content), Some(TexEngine::XeLaTeX));
    }

    // --- persistent_build_dir edge case ---

    #[test]
    fn test_persistent_build_dir_trailing_slash() {
        let dir = persistent_build_dir("/project/");
        assert_eq!(dir, PathBuf::from("/project/.prism/build"));
    }

    // --- copy_dir_recursive integration tests ---

    #[test]
    fn test_copy_dir_recursive_nested() {
        let src = tempfile::tempdir().unwrap();
        let dst = tempfile::tempdir().unwrap();

        // Create nested structure
        std::fs::create_dir_all(src.path().join("sub").join("deep")).unwrap();
        std::fs::write(src.path().join("top.tex"), "top").unwrap();
        std::fs::write(src.path().join("sub").join("mid.tex"), "mid").unwrap();
        std::fs::write(
            src.path().join("sub").join("deep").join("bottom.tex"),
            "bottom",
        )
        .unwrap();

        copy_dir_recursive(src.path(), dst.path()).unwrap();

        assert_eq!(
            std::fs::read_to_string(dst.path().join("top.tex")).unwrap(),
            "top"
        );
        assert_eq!(
            std::fs::read_to_string(dst.path().join("sub").join("mid.tex")).unwrap(),
            "mid"
        );
        assert_eq!(
            std::fs::read_to_string(dst.path().join("sub").join("deep").join("bottom.tex"))
                .unwrap(),
            "bottom"
        );
    }

    #[test]
    fn test_copy_dir_recursive_skips_hidden_dirs() {
        let src = tempfile::tempdir().unwrap();
        let dst = tempfile::tempdir().unwrap();

        std::fs::create_dir_all(src.path().join(".git")).unwrap();
        std::fs::write(src.path().join(".git").join("config"), "secret").unwrap();
        std::fs::write(src.path().join("main.tex"), "doc").unwrap();

        copy_dir_recursive(src.path(), dst.path()).unwrap();

        assert!(dst.path().join("main.tex").exists());
        assert!(!dst.path().join(".git").exists(), ".git should be skipped");
    }

    #[test]
    fn test_copy_dir_recursive_empty_subdir() {
        let src = tempfile::tempdir().unwrap();
        let dst = tempfile::tempdir().unwrap();

        std::fs::create_dir_all(src.path().join("empty_sub")).unwrap();
        std::fs::write(src.path().join("a.tex"), "a").unwrap();

        copy_dir_recursive(src.path(), dst.path()).unwrap();

        assert!(dst.path().join("empty_sub").exists());
        assert!(dst.path().join("empty_sub").is_dir());
    }

    // --- sync_source_files integration tests ---

    #[test]
    fn test_sync_source_files_copies_sources() {
        let src = tempfile::tempdir().unwrap();
        let dst = tempfile::tempdir().unwrap();

        std::fs::write(src.path().join("main.tex"), "doc").unwrap();
        std::fs::write(src.path().join("refs.bib"), "bib").unwrap();
        std::fs::write(src.path().join("style.sty"), "sty").unwrap();

        sync_source_files(src.path(), dst.path()).unwrap();

        assert_eq!(
            std::fs::read_to_string(dst.path().join("main.tex")).unwrap(),
            "doc"
        );
        assert_eq!(
            std::fs::read_to_string(dst.path().join("refs.bib")).unwrap(),
            "bib"
        );
        assert_eq!(
            std::fs::read_to_string(dst.path().join("style.sty")).unwrap(),
            "sty"
        );
    }

    #[test]
    fn test_sync_source_files_skips_artifacts() {
        let src = tempfile::tempdir().unwrap();
        let dst = tempfile::tempdir().unwrap();

        std::fs::write(src.path().join("main.tex"), "doc").unwrap();
        std::fs::write(src.path().join("main.aux"), "aux").unwrap();
        std::fs::write(src.path().join("main.log"), "log").unwrap();
        std::fs::write(src.path().join("main.synctex.gz"), "sync").unwrap();

        sync_source_files(src.path(), dst.path()).unwrap();

        assert!(dst.path().join("main.tex").exists());
        assert!(!dst.path().join("main.aux").exists());
        assert!(!dst.path().join("main.log").exists());
        assert!(!dst.path().join("main.synctex.gz").exists());
    }

    #[test]
    fn test_sync_source_files_recursive_and_skips_hidden() {
        let src = tempfile::tempdir().unwrap();
        let dst = tempfile::tempdir().unwrap();

        std::fs::create_dir_all(src.path().join("chapters")).unwrap();
        std::fs::create_dir_all(src.path().join(".prismpro")).unwrap();
        std::fs::write(src.path().join("chapters").join("ch1.tex"), "ch1").unwrap();
        std::fs::write(src.path().join("chapters").join("ch1.aux"), "aux").unwrap();
        std::fs::write(src.path().join(".prismpro").join("data"), "data").unwrap();

        sync_source_files(src.path(), dst.path()).unwrap();

        assert_eq!(
            std::fs::read_to_string(dst.path().join("chapters").join("ch1.tex")).unwrap(),
            "ch1"
        );
        assert!(!dst.path().join("chapters").join("ch1.aux").exists());
        assert!(!dst.path().join(".prismpro").exists());
    }

    // --- sync_source_files copies figure PDFs ---

    #[test]
    fn test_sync_source_files_copies_figure_pdfs() {
        // .pdf files (e.g. figures) must be synced — they are NOT artifacts.
        // The output PDF is managed by compile_latex (explicit remove_file).
        let src = tempfile::tempdir().unwrap();
        let dst = tempfile::tempdir().unwrap();

        std::fs::create_dir_all(src.path().join("figures")).unwrap();
        std::fs::write(src.path().join("main.tex"), "doc").unwrap();
        std::fs::write(src.path().join("figures").join("chart.pdf"), "pdf figure").unwrap();

        sync_source_files(src.path(), dst.path()).unwrap();

        assert!(dst.path().join("main.tex").exists());
        assert_eq!(
            std::fs::read_to_string(dst.path().join("figures").join("chart.pdf")).unwrap(),
            "pdf figure"
        );
    }

    #[test]
    fn test_sync_source_files_overwrites_changed_tex_content() {
        // Regression: when a user empties a file, sync must overwrite
        // the old content in the build dir with the empty content.
        let src = tempfile::tempdir().unwrap();
        let dst = tempfile::tempdir().unwrap();

        // Old content in build dir
        std::fs::write(dst.path().join("main.tex"), "old content").unwrap();
        // User emptied the file
        std::fs::write(src.path().join("main.tex"), "").unwrap();

        sync_source_files(src.path(), dst.path()).unwrap();

        assert_eq!(
            std::fs::read_to_string(dst.path().join("main.tex")).unwrap(),
            ""
        );
    }

    // --- persistent_build_dir ---

    #[test]
    fn test_stale_pdf_removal_pattern() {
        // Simulates the pattern used in compile_latex: remove stale PDF
        // before compilation so a failed compile doesn't return old results.
        let build_dir = tempfile::tempdir().unwrap();
        let pdf_path = build_dir.path().join("document.pdf");

        // Simulate previous successful build left a PDF
        std::fs::write(&pdf_path, "old pdf data").unwrap();
        assert!(pdf_path.exists());

        // This is what compile_latex does before running tectonic
        let _ = std::fs::remove_file(&pdf_path);
        assert!(!pdf_path.exists());

        // If compilation fails, pdf_path.exists() is false → error returned
    }

    #[test]
    fn test_stale_pdf_removal_no_existing_file() {
        // remove_file on a non-existent path should not panic (we use let _ =)
        let build_dir = tempfile::tempdir().unwrap();
        let pdf_path = build_dir.path().join("document.pdf");

        assert!(!pdf_path.exists());
        let result = std::fs::remove_file(&pdf_path);
        // It's an error but we ignore it with let _ =
        assert!(result.is_err());
    }
}
