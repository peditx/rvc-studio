#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use rand::{rngs::OsRng, RngCore};
use serde::Serialize;
use std::{
    env,
    ffi::OsString,
    fs,
    net::TcpListener,
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    sync::Mutex,
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use tauri::{AppHandle, Manager, RunEvent, State};

#[cfg(unix)]
use std::os::unix::process::CommandExt;
#[cfg(windows)]
use std::os::windows::process::CommandExt;

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x08000000;

#[derive(Clone, Serialize)]
struct BackendInfo {
    url: String,
    token: String,
    status: String,
    error: String,
}

#[derive(Default)]
struct BackendState {
    child: Option<Child>,
    info: BackendInfo,
    busy: bool,
}

impl Default for BackendInfo {
    fn default() -> Self {
        Self {
            url: String::new(),
            token: String::new(),
            status: "stopped".into(),
            error: String::new(),
        }
    }
}

#[tauri::command]
fn backend_info(state: State<'_, Mutex<BackendState>>) -> Result<BackendInfo, String> {
    let mut state = state
        .lock()
        .map_err(|_| "Backend state lock is poisoned".to_string())?;

    if let Some(child) = state.child.as_mut() {
        state.info.status = match child.try_wait() {
            Ok(None) => "running",
            Ok(Some(_)) => "stopped",
            Err(_) => "error",
        }
        .into();
    }

    Ok(state.info.clone())
}

// async: a sync command would run on the main thread and freeze the window.
#[tauri::command]
async fn restart_backend(app: AppHandle) -> Result<BackendInfo, String> {
    // The bootstrap uses blocking HTTP, which must not run on the async runtime.
    tauri::async_runtime::spawn_blocking(move || start_backend(&app))
        .await
        .map_err(|error| format!("Backend restart failed: {error}"))?
}

/// Stops any running backend and starts a new one. The state lock is never held
/// across the slow bootstrap, so `backend_info` keeps answering.
fn start_backend(app: &AppHandle) -> Result<BackendInfo, String> {
    // First run: nothing heavy may be downloaded or installed before the
    // user has chosen where it lives. The old flow auto-started the
    // bootstrap into the default app-data folder on C: the moment the app
    // opened, so picking E: afterwards (in the installer or in Settings)
    // still left the runtime, engine and dependency installs on C:.
    // Until a location is recorded in settings.json the backend simply
    // does not start and the UI asks for the choice first.
    if !cfg!(debug_assertions) && recorded_data_dir(app).is_none() {
        let state = app.state::<Mutex<BackendState>>();
        let mut state = state
            .lock()
            .map_err(|_| "Backend state lock is poisoned".to_string())?;
        state.info = BackendInfo {
            status: "awaiting-storage-choice".into(),
            error: "Choose where PeDitX RVC Studio stores its runtime, engine, models and downloads before anything is installed.".into(),
            ..BackendInfo::default()
        };
        return Ok(state.info.clone());
    }
    let state = app.state::<Mutex<BackendState>>();
    let lock = || {
        state
            .lock()
            .map_err(|_| "Backend state lock is poisoned".to_string())
    };
    {
        let mut state = lock()?;
        if state.busy {
            return Err("Backend startup is already in progress; try again in a moment".to_string());
        }
        stop_backend(&mut state)?;
        state.busy = true;
        state.info = BackendInfo {
            status: "starting".into(),
            ..BackendInfo::default()
        };
    }
    let result = try_start_backend(app);
    let mut state = lock()?;
    state.busy = false;
    match result {
        Ok((child, info)) => {
            state.child = Some(child);
            state.info = info;
            Ok(state.info.clone())
        }
        Err(error) => {
            state.info.status = "stopped".into();
            state.info.error = error.clone();
            Err(error)
        }
    }
}

fn try_start_backend(app: &AppHandle) -> Result<(Child, BackendInfo), String> {
    let data_dir = resolve_data_dir(app)?;
    fs::create_dir_all(&data_dir)
        .map_err(|error| format!("Could not create {}: {error}", data_dir.display()))?;

    let port = free_port()?;
    let token = api_token()?;
    let info = BackendInfo {
        url: format!("http://127.0.0.1:{port}"),
        token,
        status: "running".into(),
        error: String::new(),
    };
    let log_dir = data_dir.join("logs");
    fs::create_dir_all(&log_dir)
        .map_err(|error| format!("Could not create {}: {error}", log_dir.display()))?;

    let (backend_dir, python_candidates) = if cfg!(debug_assertions) {
        let project_dir = Path::new(env!("CARGO_MANIFEST_DIR"))
            .parent()
            .ok_or("Could not locate the project directory")?;
        let backend_dir = project_dir.join("backend");
        let candidates = development_python_candidates(project_dir);
        (backend_dir, candidates)
    } else {
        // On NSIS Windows installs Tauri's resource_dir() can resolve to the
        // install root while bundled resources live under `_up_`, and vice
        // versa. Pick whichever layout actually contains server.py so the
        // backend always starts after an update or reinstall.
        let resource_dir = app
            .path()
            .resource_dir()
            .map_err(|error| format!("Could not locate app resources: {error}"))?;
        let mut backend_candidates = vec![resource_dir.join("backend"), resource_dir.join("_up_").join("backend")];
        backend_candidates.push(
            resource_dir
                .parent()
                .map(|parent| parent.join("_up_").join("backend"))
                .unwrap_or_else(|| resource_dir.join("_up_").join("backend")),
        );
        let backend_dir = backend_candidates
            .into_iter()
            .find(|candidate| candidate.join("server.py").is_file())
            .unwrap_or(resource_dir.join("backend"));
        // First launch downloads CPython, then installs the adapter packages
        // (fastapi/uvicorn) that server.py needs. Both steps skip when ready.
        let log_path = log_dir.join("backend.log");
        let bootstrap = |force_reinstall: bool| {
            ensure_python_runtime(app, &log_path, force_reinstall).and_then(|python| {
                // A staged PyTorch flavour swap (CPU <-> CUDA) is applied
                // here, before the backend imports torch and locks its
                // DLLs against replacement. Failure rolls back to the
                // previous build and the backend still starts.
                apply_pending_torch_swap(&data_dir, &python, &log_path);
                bootstrap_python_packages(&python, &backend_dir, &log_path).map(|()| python)
            })
        };
        // A runtime that passes the file check can still be broken inside
        // (missing encodings, half-extracted Lib): if pip bootstrap dies
        // that way, quarantine the runtime, reinstall it and retry once
        // instead of failing every launch with the same fatal error.
        let python = match bootstrap(false) {
            Ok(python) => python,
            Err(error)
                if error.contains("encodings") || error.contains("init_fs_encoding") =>
            {
                append_log(
                    &log_path,
                    &format!("[runtime] bootstrap hit a broken runtime ({error}); reinstalling once"),
                );
                bootstrap(true)?
            }
            Err(error) => return Err(error),
        };
        let home = python_home_for(&python);
        (backend_dir, vec![(python, vec![OsString::from("-I")], Some(home))])
    };

    let server = backend_dir.join("server.py");
    if !server.is_file() {
        return Err(format!(
            "Backend entry point not found: {}",
            server.display()
        ));
    }

    let mut errors = Vec::new();
    for (program, args, python_home) in python_candidates {
        let mut command = Command::new(&program);
        // Append, never truncate: the bootstrap/runtime-repair lines above
        // are the evidence for exactly the failures users report.
        let log = fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(log_dir.join("backend.log"))
            .map_err(|error| format!("Could not create backend.log: {error}"))?;
        let log_clone = log
            .try_clone()
            .map_err(|error| format!("Could not open backend.log: {error}"))?;
        if let Some(home) = &python_home {
            apply_isolated_python_env(&mut command, home);
        }
        command
            .args(args)
            .arg(&server)
            .current_dir(&backend_dir)
            .env("RVC_API_TOKEN", &info.token)
            .env("RVC_API_PORT", port.to_string())
            .env("RVC_DATA_DIR", &data_dir)
            // The pre-choice default folder: the backend remaps any stale
            // absolute config roots that still point under it (written
            // before the user picked another drive) onto the chosen folder,
            // so models/downloads never silently keep going to C:.
            .env(
                "RVC_LEGACY_DATA_DIR",
                app_data(app).unwrap_or_else(|_| data_dir.clone()),
            )
            .stdin(Stdio::null())
            .stdout(log)
            .stderr(log_clone);

        #[cfg(unix)]
        command.process_group(0);
        #[cfg(windows)]
        command.creation_flags(CREATE_NO_WINDOW);

        match command.spawn() {
            Ok(child) => return Ok((child, info)),
            Err(error) => errors.push(format!("{}: {error}", program.display())),
        }
    }

    Err(format!(
        "Could not start the Python backend:\n{}",
        errors.join("\n")
    ))
}

fn development_python_candidates(project_dir: &Path) -> Vec<(PathBuf, Vec<OsString>, Option<PathBuf>)> {
    let mut candidates = Vec::new();

    for relative in [
        "backend/.venv/Scripts/python.exe",
        "backend/.venv/bin/python",
        "backend/rvc/.venv/Scripts/python.exe",
        "backend/rvc/.venv/bin/python",
    ] {
        let python = project_dir.join(relative);
        if python.is_file() {
            candidates.push((python, Vec::new(), None));
        }
    }

    if let Some(python) = env::var_os("RVC_PYTHON").filter(|value| !value.is_empty()) {
        candidates.push((PathBuf::from(python), Vec::new(), None));
    }

    candidates.push((PathBuf::from("python3.12"), Vec::new(), None));
    candidates.push((PathBuf::from("python3"), Vec::new(), None));
    candidates.push((PathBuf::from("python"), Vec::new(), None));
    candidates.push((PathBuf::from("py"), vec![OsString::from("-3.12")], None));
    candidates
}

fn free_port() -> Result<u16, String> {
    let listener = TcpListener::bind(("127.0.0.1", 0))
        .map_err(|error| format!("Could not reserve a loopback port: {error}"))?;
    let port = listener
        .local_addr()
        .map_err(|error| format!("Could not read the loopback port: {error}"))?
        .port();
    drop(listener);
    Ok(port)
}

fn api_token() -> Result<String, String> {
    let mut bytes = [0_u8; 32];
    OsRng
        .try_fill_bytes(&mut bytes)
        .map_err(|error| format!("Could not generate a secure API token: {error}"))?;
    Ok(bytes
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect::<Vec<_>>()
        .join(""))
}

fn app_data(app: &AppHandle) -> Result<PathBuf, String> {
    app.path()
        .app_data_dir()
        .map_err(|error| format!("Could not locate app data directory: {error}"))
}

fn read_settings(app: &AppHandle) -> serde_json::Value {
    let Ok(dir) = app_data(app) else {
        return serde_json::json!({});
    };
    fs::read_to_string(dir.join("settings.json"))
        .ok()
        .and_then(|text| serde_json::from_str(&text).ok())
        .filter(|value: &serde_json::Value| value.is_object())
        .unwrap_or_else(|| serde_json::json!({}))
}

fn write_settings(app: &AppHandle, value: &serde_json::Value) -> Result<(), String> {
    let dir = app_data(app)?;
    fs::create_dir_all(&dir)
        .map_err(|error| format!("Could not create the settings directory: {error}"))?;
    fs::write(dir.join("settings.json"), value.to_string())
        .map_err(|error| format!("Could not save settings.json: {error}"))
}

/// The location the user explicitly chose, if any. `None` means first run:
/// no heavy download/install may happen until the choice is recorded.
fn recorded_data_dir_from(settings: &serde_json::Value) -> Option<PathBuf> {
    let dir = settings.get("dataDir")?.as_str()?;
    let path = PathBuf::from(dir.trim());
    path.is_absolute().then_some(path)
}

fn recorded_data_dir(app: &AppHandle) -> Option<PathBuf> {
    recorded_data_dir_from(&read_settings(app))
}

fn resolve_data_dir(app: &AppHandle) -> Result<PathBuf, String> {
    // settings.json (kept in the original app-data dir, the only small file
    // that stays there) points the whole data tree — runtime, engine,
    // models, outputs, caches, temp — at the drive the user chose.
    match recorded_data_dir(app) {
        Some(path) => Ok(path),
        None => app_data(app),
    }
}

/// Heavy leftovers in the pre-choice default folder (C: app-data).
fn legacy_heavy_data_present(legacy_dir: &Path) -> bool {
    ["python-runtime", "engine", "config.json", "pending-torch-swap"]
        .iter()
        .any(|name| legacy_dir.join(name).exists())
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct StorageState {
    /// False on first run: the UI must ask before anything installs.
    chosen: bool,
    current_dir: String,
    default_dir: String,
    legacy_dir: String,
    legacy_present: bool,
    /// A chosen folder exists but heavy data still sits in the old default
    /// folder and the user has neither migrated nor dismissed the offer.
    legacy_migration_pending: bool,
}

#[tauri::command]
fn get_storage_state(app: AppHandle) -> Result<StorageState, String> {
    let settings = read_settings(&app);
    let recorded = recorded_data_dir_from(&settings);
    let default_dir = app_data(&app)?;
    let current_dir = recorded.clone().unwrap_or_else(|| default_dir.clone());
    let legacy_present = legacy_heavy_data_present(&default_dir);
    let migration_decided = matches!(
        settings.get("legacyMigration").and_then(|v| v.as_str()),
        Some("done") | Some("dismissed")
    );
    Ok(StorageState {
        chosen: recorded.is_some(),
        current_dir: current_dir.to_string_lossy().into_owned(),
        default_dir: default_dir.to_string_lossy().into_owned(),
        legacy_dir: default_dir.to_string_lossy().into_owned(),
        legacy_present,
        legacy_migration_pending: recorded.is_some()
            && current_dir != default_dir
            && legacy_present
            && !migration_decided,
    })
}

#[tauri::command]
fn dismiss_legacy_migration(app: AppHandle) -> Result<(), String> {
    let mut settings = read_settings(&app);
    settings["legacyMigration"] = serde_json::json!("dismissed");
    write_settings(&app, &settings)
}

#[tauri::command]
fn get_data_dir(app: AppHandle) -> Result<String, String> {
    Ok(resolve_data_dir(&app)?.to_string_lossy().into_owned())
}

/// Copy (never move/delete) the existing data tree to the newly chosen
/// location, skipping files already there, and rewrite config roots that
/// pointed under the old location so nothing silently keeps using C:.
/// Rewrite every string in a config document that points under `old_dir`
/// so it points under `new_dir` instead. JSON-aware and separator/case
/// tolerant: the old plain-text replace missed roots stored with forward
/// slashes or different drive-letter casing, which silently kept models
/// and downloads on the old drive after a move.
fn rewrite_config_paths(text: &str, old_dir: &Path, new_dir: &Path) -> Option<String> {
    fn remap(value: &str, old: &str, new: &str) -> Option<String> {
        let normalized = value.replace('\\', "/");
        let old_norm = old.replace('\\', "/").trim_end_matches('/').to_string();
        let lower = normalized.to_lowercase();
        let old_lower = old_norm.to_lowercase();
        if lower == old_lower {
            return Some(new.to_string());
        }
        if lower.starts_with(&format!("{old_lower}/")) {
            let rest = &normalized[old_norm.len()..];
            return Some(format!("{}{}", new.trim_end_matches(['\\', '/']), rest.replace('/', "\\")));
        }
        None
    }
    fn walk(value: &mut serde_json::Value, old: &str, new: &str, changed: &mut bool) {
        match value {
            serde_json::Value::String(text) => {
                if let Some(mapped) = remap(text, old, new) {
                    *text = mapped;
                    *changed = true;
                }
            }
            serde_json::Value::Array(items) => {
                for item in items {
                    walk(item, old, new, changed);
                }
            }
            serde_json::Value::Object(map) => {
                for item in map.values_mut() {
                    walk(item, old, new, changed);
                }
            }
            _ => {}
        }
    }
    let mut value: serde_json::Value = serde_json::from_str(text).ok()?;
    let mut changed = false;
    walk(
        &mut value,
        &old_dir.to_string_lossy(),
        &new_dir.to_string_lossy(),
        &mut changed,
    );
    changed.then(|| serde_json::to_string_pretty(&value).unwrap_or_else(|_| text.to_string()))
}

fn migrate_data_tree(old_dir: &Path, new_dir: &Path) -> Result<String, String> {
    fn walk(
        source: &Path,
        dest: &Path,
        root: bool,
        copied: &mut u64,
        skipped: &mut u64,
        bytes: &mut u64,
    ) {
        let Ok(entries) = fs::read_dir(source) else { return };
        for entry in entries.flatten() {
            // settings.json belongs to the shell's pointer file in the
            // default folder; copying it into the data tree only confuses.
            if root && entry.file_name() == "settings.json" {
                continue;
            }
            let from = entry.path();
            let to = dest.join(entry.file_name());
            if from.is_dir() {
                let _ = fs::create_dir_all(&to);
                walk(&from, &to, false, copied, skipped, bytes);
            } else if to.exists() {
                *skipped += 1;
            } else {
                if let Some(parent) = to.parent() {
                    let _ = fs::create_dir_all(parent);
                }
                match fs::copy(&from, &to) {
                    Ok(size) => {
                        *copied += 1;
                        *bytes += size;
                    }
                    Err(_) => *skipped += 1,
                }
            }
        }
    }
    let (mut copied, mut skipped, mut bytes) = (0u64, 0u64, 0u64);
    walk(old_dir, new_dir, true, &mut copied, &mut skipped, &mut bytes);
    // Rewrite absolute roots in the copied config.json that pointed under
    // the old location (weightRoot etc. would otherwise keep models on C:).
    let config_path = new_dir.join("config.json");
    if let Ok(text) = fs::read_to_string(&config_path) {
        if let Some(rewritten) = rewrite_config_paths(&text, old_dir, new_dir) {
            let _ = fs::write(&config_path, rewritten);
        }
    }
    Ok(format!(
        "copied {copied} files ({:.1} GB) from {} to {}; {skipped} already present or unreadable and left as-is; nothing was deleted from the old folder",
        bytes as f64 / 1_073_741_824.0,
        old_dir.display(),
        new_dir.display()
    ))
}

// async + spawn_blocking: copying gigabytes must not freeze the window,
// and the copy must happen with the backend stopped (see below).
#[tauri::command]
async fn set_data_dir(app: AppHandle, path: String, move_existing: bool) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || set_data_dir_blocking(&app, &path, move_existing))
        .await
        .map_err(|error| format!("Changing the data location failed: {error}"))?
}

fn set_data_dir_blocking(app: &AppHandle, path: &str, move_existing: bool) -> Result<String, String> {
    let path = PathBuf::from(path.trim());
    if !path.is_absolute() {
        return Err("Please choose an absolute folder path".to_string());
    }
    fs::create_dir_all(&path).map_err(|error| format!("Could not create the folder: {error}"))?;
    let probe = path.join(".peditx-write-test");
    fs::write(&probe, b"ok").map_err(|error| format!("Folder is not writable: {error}"))?;
    let _ = fs::remove_file(&probe);

    // Stop the backend BEFORE copying: the old flow copied while the
    // backend was running from the old folder, so its locked runtime DLLs
    // and open files were silently skipped, and a bootstrap still in
    // flight kept installing into the old (C:) folder after the switch.
    {
        let state = app.state::<Mutex<BackendState>>();
        let mut state = state
            .lock()
            .map_err(|_| "Backend state lock is poisoned".to_string())?;
        if state.busy {
            return Err(
                "The backend is still starting up (runtime download/install in progress). \
                 Wait for it to finish, then change the data location."
                    .to_string(),
            );
        }
        stop_backend(&mut state)?;
    }

    let old_dir = resolve_data_dir(app)?;
    let legacy_dir = app_data(app)?;
    let mut reports: Vec<String> = Vec::new();
    if move_existing {
        // Sources: the folder in use, plus the pre-choice default folder
        // when heavy data still sits there (the migration offer). Copying
        // skips files already present, so accepting the offer after E: was
        // already chosen fills in what never made it over.
        let mut sources: Vec<PathBuf> = Vec::new();
        if old_dir != path && old_dir.is_dir() {
            sources.push(old_dir.clone());
        }
        if legacy_dir != path && legacy_dir != old_dir && legacy_heavy_data_present(&legacy_dir) {
            sources.push(legacy_dir.clone());
        }
        for source in sources {
            reports.push(migrate_data_tree(&source, &path)?);
        }
    }
    let mut settings = read_settings(app);
    settings["dataDir"] = serde_json::json!(path.to_string_lossy());
    if move_existing || path == legacy_dir {
        settings["legacyMigration"] = serde_json::json!("done");
    }
    write_settings(app, &settings)?;
    if reports.is_empty() {
        Ok(path.to_string_lossy().into_owned())
    } else {
        Ok(format!("{}|{}", path.to_string_lossy(), reports.join("; ")))
    }
}

#[tauri::command]
fn open_path(path: String) -> Result<(), String> {
    let path = PathBuf::from(path);
    fs::create_dir_all(&path).map_err(|error| format!("Could not create the folder: {error}"))?;
    #[cfg(windows)]
    let mut command = {
        let mut child = Command::new("explorer");
        child.arg(&path);
        child
    };
    #[cfg(not(windows))]
    let mut command = {
        let mut child = Command::new("xdg-open");
        child.arg(&path);
        child
    };
    command
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    command
        .spawn()
        .map_err(|error| format!("Could not open the folder: {error}"))?;
    Ok(())
}

fn runtime_python_exe(runtime_dir: &Path) -> PathBuf {
    if cfg!(windows) {
        runtime_dir.join("python").join("python.exe")
    } else {
        runtime_dir.join("python").join("bin").join("python3")
    }
}

/// Critical files a healthy extracted runtime must contain. Checking only
/// python.exe let a half-extracted runtime (no Lib/encodings) pass forever:
/// every launch then died in init_fs_encoding before pip could start.
fn runtime_missing_parts(runtime_dir: &Path) -> Vec<PathBuf> {
    let home = runtime_dir.join("python");
    let lib = if cfg!(windows) {
        home.join("Lib")
    } else {
        home.join("lib").join("python3.12")
    };
    [
        runtime_python_exe(runtime_dir),
        lib.join("encodings").join("__init__.py"),
        lib.join("os.py"),
        lib.join("site.py"),
    ]
    .into_iter()
    .filter(|part| !part.is_file())
    .collect()
}

fn python_home_for(python_exe: &Path) -> PathBuf {
    let parent = python_exe.parent().unwrap_or(python_exe);
    if cfg!(windows) {
        parent.to_path_buf()
    } else {
        parent.parent().unwrap_or(parent).to_path_buf()
    }
}

/// Pin the interpreter to the app runtime: a PYTHONHOME/PYTHONPATH inherited
/// from the user's environment must never redirect the bundled Python to an
/// unrelated install folder (the reported sys.path pointed at the app
/// install directory, where no Lib exists).
fn apply_isolated_python_env(command: &mut Command, home: &Path) {
    for key in [
        "PYTHONPATH",
        "PYTHONSTARTUP",
        "PYTHONUSERBASE",
        "PYTHONEXECUTABLE",
        "VIRTUAL_ENV",
        "__PYVENV_LAUNCHER__",
        // A stray PIP_TARGET/PIP_PREFIX in the user's environment would
        // redirect every install away from the chosen folder.
        "PIP_TARGET",
        "PIP_PREFIX",
    ] {
        command.env_remove(key);
    }
    command.env("PYTHONHOME", home);
    command.env("PYTHONNOUSERSITE", "1");
    // The chosen data drive governs everything heavy: pip's wheel cache
    // and build temp otherwise default to the Windows profile on C:
    // (the multi-GB CUDA wheel lands there even when the user pointed
    // data at E:), as do the HF/torch/numba/matplotlib caches. home is
    // <data>/python-runtime/python, so the data dir is two levels up.
    if let Some(data_dir) = home.parent().and_then(|parent| parent.parent()) {
        for (key, path) in [
            ("PIP_CACHE_DIR", data_dir.join("cache").join("pip")),
            ("TMP", data_dir.join("tmp")),
            ("TEMP", data_dir.join("tmp")),
            ("TMPDIR", data_dir.join("tmp")),
            ("HF_HOME", data_dir.join("cache").join("huggingface")),
            ("TORCH_HOME", data_dir.join("cache").join("torch")),
            ("NUMBA_CACHE_DIR", data_dir.join("cache").join("numba")),
            ("MPLCONFIGDIR", data_dir.join("cache").join("matplotlib")),
            ("XDG_CACHE_HOME", data_dir.join("cache")),
            ("CUDA_CACHE_PATH", data_dir.join("cache").join("cuda")),
            ("TORCHINDUCTOR_CACHE_DIR", data_dir.join("cache").join("torchinductor")),
            ("TRITON_CACHE_DIR", data_dir.join("cache").join("triton")),
            ("HF_DATASETS_CACHE", data_dir.join("cache").join("huggingface").join("datasets")),
            ("TRANSFORMERS_CACHE", data_dir.join("cache").join("huggingface").join("transformers")),
            ("MODELSCOPE_CACHE", data_dir.join("cache").join("modelscope")),
        ] {
            let _ = fs::create_dir_all(&path);
            command.env(key, &path);
        }
        // Point pip at our own (empty) config inside the chosen folder so
        // a pip.ini in the Windows profile cannot redirect cache/target
        // back to C:.
        let pip_ini = data_dir.join("cache").join("pip.ini");
        if !pip_ini.exists() {
            let _ = fs::write(&pip_ini, "");
        }
        command.env("PIP_CONFIG_FILE", &pip_ini);
    }
}


/// Swap a staged PyTorch build into the runtime site-packages.
///
/// The backend stages the other flavour with `pip --target` because pip
/// cannot uninstall torch while the running backend holds its DLLs open
/// (the reported CPU -> CUDA failure died mid-uninstall on Windows).
/// This runs before the backend starts, moves every staged top-level
/// entry into place (backing up what it replaces), and rolls everything
/// back if any move fails, so a broken half-swap never remains. The
/// marker is kept on failure so the next start retries; the previous
/// build keeps working meanwhile.
fn apply_pending_torch_swap(data_dir: &Path, python: &Path, log_path: &Path) {
    let marker = data_dir.join("pending-torch-swap.json");
    let Ok(text) = fs::read_to_string(&marker) else {
        return;
    };
    let Ok(value) = serde_json::from_str::<serde_json::Value>(&text) else {
        append_log(log_path, "[torch-swap] unreadable marker; leaving PyTorch as is");
        return;
    };
    let Some(staging) = value.get("staging").and_then(|v| v.as_str()) else {
        return;
    };
    let staging = PathBuf::from(staging);
    // Only ever swap from inside our own data folder.
    if !staging.starts_with(data_dir) {
        append_log(log_path, "[torch-swap] staging path outside data folder; refusing");
        return;
    }
    let staged_site = staging.join("site-packages");
    if !staged_site.join("torch").join("__init__.py").is_file() {
        append_log(log_path, "[torch-swap] staged torch incomplete; leaving PyTorch as is");
        return;
    }
    let home = python_home_for(python);
    let site = if cfg!(windows) {
        home.join("Lib").join("site-packages")
    } else {
        home.join("lib").join("python3.12").join("site-packages")
    };
    if fs::create_dir_all(&site).is_err() {
        return;
    }
    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let backup = data_dir.join(format!("pending-torch-swap-backup-{stamp}"));
    if fs::create_dir_all(&backup).is_err() {
        return;
    }
    // Entries to replace: everything staged, plus stale dist-info of any
    // staged distribution (torch, torchaudio, numpy, ...) and nvidia
    // payloads when swapping back to CPU. Without this, a repaired numpy
    // 1.x landed beside the old numpy-2.x dist-info and version checks
    // kept reporting 2.x forever — the repair error loop.
    let mut names: Vec<String> = Vec::new();
    if let Ok(entries) = fs::read_dir(&staged_site) {
        for entry in entries.flatten() {
            names.push(entry.file_name().to_string_lossy().into_owned());
        }
    }
    let staged_names = names.clone();
    let staged_distributions: Vec<String> = staged_names
        .iter()
        .filter(|name| name.ends_with(".dist-info"))
        .filter_map(|name| name.split('-').next().map(|dist| dist.to_lowercase()))
        .collect();
    if let Ok(entries) = fs::read_dir(&site) {
        for entry in entries.flatten() {
            let name = entry.file_name().to_string_lossy().into_owned();
            let stale_dist_info = name.ends_with(".dist-info")
                && name
                    .split('-')
                    .next()
                    .map(|dist| staged_distributions.contains(&dist.to_lowercase()))
                    .unwrap_or(false);
            let stale = stale_dist_info
                || (name.starts_with("nvidia") && !staged_names.iter().any(|n| n == &name));
            if stale && !names.contains(&name) {
                names.push(name);
            }
        }
    }
    let mut moved: Vec<String> = Vec::new();
    let mut backed_up: Vec<String> = Vec::new();
    let mut failure: Option<String> = None;
    for name in &names {
        let dest = site.join(name);
        if dest.exists() {
            if let Err(error) = fs::rename(&dest, backup.join(name)) {
                failure = Some(format!("could not back up {name}: {error}"));
                break;
            }
            backed_up.push(name.clone());
        }
        let source = staged_site.join(name);
        if source.exists() {
            // rename across volumes can fail; fall back to copy+remove.
            let moved_ok = fs::rename(&source, &dest).is_ok()
                || copy_tree(&source, &dest).is_ok();
            if !moved_ok {
                failure = Some(format!("could not move staged {name} into place"));
                break;
            }
            moved.push(name.clone());
        }
    }
    if let Some(failure) = failure {
        append_log(
            log_path,
            &format!("[torch-swap] {failure}; rolling back to the previous PyTorch"),
        );
        for name in &moved {
            let dest = site.join(name);
            if dest.is_dir() {
                let _ = fs::remove_dir_all(&dest);
            } else {
                let _ = fs::remove_file(&dest);
            }
        }
        for name in &backed_up {
            let _ = fs::rename(backup.join(name), site.join(name));
        }
        let _ = fs::remove_dir_all(&backup);
        return;
    }
    append_log(log_path, "[torch-swap] staged PyTorch activated");
    let _ = fs::remove_file(&marker);
    let _ = fs::remove_dir_all(&staging);
    let _ = fs::remove_dir_all(&backup);
}

fn copy_tree(source: &Path, dest: &Path) -> std::io::Result<()> {
    if source.is_dir() {
        fs::create_dir_all(dest)?;
        for entry in fs::read_dir(source)? {
            let entry = entry?;
            copy_tree(&entry.path(), &dest.join(entry.file_name()))?;
        }
        Ok(())
    } else {
        if let Some(parent) = dest.parent() {
            fs::create_dir_all(parent)?;
        }
        fs::copy(source, dest).map(|_| ())
    }
}

fn append_log(log_path: &Path, line: &str) {
    if let Ok(mut log) = fs::OpenOptions::new().create(true).append(true).open(log_path) {
        use std::io::Write;
        let _ = writeln!(log, "{line}");
    }
}

/// Move a broken runtime aside (never silently delete user data) so a fresh
/// one can be extracted in its place. Falls back to removal only when the
/// rename itself fails.
fn quarantine_runtime(runtime_dir: &Path, log_path: &Path) -> Result<Option<PathBuf>, String> {
    if !runtime_dir.exists() {
        return Ok(None);
    }
    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let mut aside = runtime_dir.with_file_name(format!("python-runtime.broken-{stamp}"));
    let mut suffix = 1;
    while aside.exists() {
        suffix += 1;
        aside = runtime_dir.with_file_name(format!("python-runtime.broken-{stamp}-{suffix}"));
    }
    match fs::rename(runtime_dir, &aside) {
        Ok(()) => {
            append_log(
                log_path,
                &format!(
                    "[runtime] moved broken runtime {} aside to {}",
                    runtime_dir.display(),
                    aside.display()
                ),
            );
            Ok(Some(aside))
        }
        Err(rename_error) => {
            append_log(
                log_path,
                &format!(
                    "[runtime] could not move {} aside ({rename_error}); removing it",
                    runtime_dir.display()
                ),
            );
            fs::remove_dir_all(runtime_dir).map_err(|error| {
                format!(
                    "Could not remove broken Python runtime {}: {error}",
                    runtime_dir.display()
                )
            })?;
            Ok(None)
        }
    }
}

fn ensure_python_runtime(
    app: &AppHandle,
    log_path: &Path,
    force_reinstall: bool,
) -> Result<PathBuf, String> {
    let data_dir = resolve_data_dir(app)?;
    let runtime_dir = data_dir.join("python-runtime");
    let python_exe = runtime_python_exe(&runtime_dir);

    if !force_reinstall && python_exe.is_file() {
        let missing = runtime_missing_parts(&runtime_dir);
        if missing.is_empty() {
            let home = python_home_for(&python_exe);
            // Files can exist while the interpreter still cannot start
            // (corrupt DLLs, truncated Lib): prove encodings imports and
            // the prefix is this runtime before trusting it.
            match run_logged(
                &python_exe,
                &["-I", "-c", "import encodings, sys; print(sys.prefix)"],
                log_path,
                &home,
            ) {
                Ok((true, _)) => return Ok(python_exe),
                Ok((false, text)) => append_log(
                    log_path,
                    &format!(
                        "[runtime] {} failed the encodings smoke test: {}",
                        python_exe.display(),
                        tail(&text, 6)
                    ),
                ),
                Err(error) => append_log(
                    log_path,
                    &format!("[runtime] smoke test could not run: {error}"),
                ),
            }
        } else {
            append_log(
                log_path,
                &format!(
                    "[runtime] incomplete runtime at {}; missing: {}",
                    runtime_dir.display(),
                    missing
                        .iter()
                        .map(|part| part.display().to_string())
                        .collect::<Vec<_>>()
                        .join(", ")
                ),
            );
        }
    }
    let quarantined = quarantine_runtime(&runtime_dir, log_path)?;

    fs::create_dir_all(&runtime_dir)
        .map_err(|error| format!("Could not create runtime directory: {error}"))?;

    let client = reqwest::blocking::Client::builder()
        .timeout(Duration::from_secs(300))
        .build()
        .map_err(|error| format!("Could not create HTTP client: {error}"))?;

    let resp = client
        .get("https://api.github.com/repos/astral-sh/python-build-standalone/releases/latest")
        .header("User-Agent", "PeDitX-RVC-Studio")
        .header("Accept", "application/vnd.github+json")
        .send()
        .map_err(|error| format!("Failed to fetch release info: {error}"))?;

    let json: serde_json::Value = resp
        .json()
        .map_err(|error| format!("Failed to parse release JSON: {error}"))?;

    let target = match std::env::consts::OS {
        "windows" => format!("{}-pc-windows-msvc-install_only.tar.gz", std::env::consts::ARCH),
        "linux" => format!("{}-unknown-linux-gnu-install_only.tar.gz", std::env::consts::ARCH),
        other => return Err(format!("No Python runtime is published for OS '{other}'")),
    };

    let assets = json["assets"].as_array().ok_or("No assets in release")?;
    let asset = assets
        .iter()
        .find(|a| {
            a["name"]
                .as_str()
                .map_or(false, |n| n.starts_with("cpython-3.12.") && n.ends_with(target.as_str()))
        })
        .ok_or_else(|| format!("No CPython 3.12 asset found for '{target}'"))?;

    let download_url = asset["browser_download_url"]
        .as_str()
        .ok_or("Asset has no download URL")?;
    let archive_path = runtime_dir.join(asset["name"].as_str().unwrap_or("python.tar.gz"));

    let mut resp = client
        .get(download_url)
        .send()
        .and_then(|response| response.error_for_status())
        .map_err(|error| format!("Failed to download Python runtime: {error}"))?;

    let mut file = fs::File::create(&archive_path)
        .map_err(|error| format!("Could not create archive file: {error}"))?;
    std::io::copy(&mut resp, &mut file)
        .map_err(|error| format!("Failed to write archive: {error}"))?;
    drop(file);

    let status = quiet_command("tar")
        .arg("-xzf")
        .arg(&archive_path)
        .arg("-C")
        .arg(&runtime_dir)
        .status()
        .map_err(|error| format!("Failed to run tar: {error}"))?;
    let _ = fs::remove_file(&archive_path);

    if !status.success() {
        return Err(format!(
            "tar extraction failed with exit code: {}",
            status.code().unwrap_or(-1)
        ));
    }

    let missing = runtime_missing_parts(&runtime_dir);
    if !missing.is_empty() {
        return Err(format!(
            "Python runtime is still incomplete after extraction; missing: {}.{}",
            missing
                .iter()
                .map(|part| part.display().to_string())
                .collect::<Vec<_>>()
                .join(", "),
            quarantined
                .as_ref()
                .map(|aside| format!(" The previous broken runtime was kept at {}.", aside.display()))
                .unwrap_or_default()
        ));
    }
    append_log(
        log_path,
        &format!("[runtime] healthy runtime ready at {}", python_exe.display()),
    );
    Ok(python_exe)
}

/// A helper process that does not flash a console window on Windows.
fn quiet_command(program: impl AsRef<std::ffi::OsStr>) -> Command {
    #[allow(unused_mut)]
    let mut command = Command::new(program);
    #[cfg(windows)]
    command.creation_flags(CREATE_NO_WINDOW);
    command
}

fn run_quiet(python: &Path, args: &[&str], home: &Path) -> Result<bool, String> {
    let mut command = quiet_command(python);
    apply_isolated_python_env(&mut command, home);
    let status = command
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .map_err(|error| format!("Could not run Python bootstrap step: {error}"))?;
    Ok(status.success())
}

/// Runs a bootstrap step keeping its real output: appended to backend.log and
/// returned so a failure message can show the actual cause instead of a
/// generic line. (Discarding stderr hid why ensurepip failed on Windows.)
fn run_logged(
    python: &Path,
    args: &[&str],
    log_path: &Path,
    home: &Path,
) -> Result<(bool, String), String> {
    let mut command = quiet_command(python);
    apply_isolated_python_env(&mut command, home);
    let output = command
        .args(args)
        .stdin(Stdio::null())
        .output()
        .map_err(|error| format!("Could not run Python bootstrap step: {error}"))?;
    let text = format!(
        "{}{}",
        String::from_utf8_lossy(&output.stdout),
        String::from_utf8_lossy(&output.stderr)
    );
    if let Ok(mut log) = fs::OpenOptions::new().create(true).append(true).open(log_path) {
        use std::io::Write;
        let _ = writeln!(log, "[bootstrap] {} {}\n{}", python.display(), args.join(" "), text);
    }
    Ok((output.status.success(), text))
}

fn tail(text: &str, lines: usize) -> String {
    let kept: Vec<&str> = text.lines().rev().take(lines).collect();
    kept.into_iter().rev().collect::<Vec<_>>().join("\n")
}

/// Last-resort pip bootstrap when ensurepip is absent or broken in the
/// standalone runtime: the official get-pip.py from bootstrap.pypa.io.
/// The adapter install needs the network anyway, so this adds no new
/// requirement; it only runs after both ensurepip attempts failed.
fn bootstrap_pip_via_get_pip(python: &Path, log_path: &Path, home: &Path) -> Result<bool, String> {
    let client = reqwest::blocking::Client::builder()
        .timeout(Duration::from_secs(120))
        .build()
        .map_err(|error| format!("Could not create HTTP client: {error}"))?;
    let script = client
        .get("https://bootstrap.pypa.io/get-pip.py")
        .header("User-Agent", "PeDitX-RVC-Studio")
        .send()
        .and_then(|response| response.error_for_status())
        .and_then(|response| response.text())
        .map_err(|error| format!("Could not download get-pip.py: {error}"))?;
    let script_path = log_path
        .parent()
        .map(|dir| dir.join("get-pip.py"))
        .unwrap_or_else(|| PathBuf::from("get-pip.py"));
    fs::write(&script_path, script)
        .map_err(|error| format!("Could not write {}: {error}", script_path.display()))?;
    let script_arg = script_path.to_string_lossy().into_owned();
    let (ok, _) = run_logged(
        python,
        &["-I", &script_arg, "--no-warn-script-location", "--break-system-packages"],
        log_path,
        home,
    )?;
    let _ = fs::remove_file(&script_path);
    Ok(ok)
}

fn bootstrap_python_packages(python: &Path, backend_dir: &Path, log_path: &Path) -> Result<(), String> {
    let home = python_home_for(python);
    // Skip when the adapter packages are already installed: pip is only
    // touched when the backend genuinely cannot start without installing.
    if run_quiet(python, &["-I", "-c", "import fastapi, uvicorn"], &home)? {
        return Ok(());
    }
    // -I keeps every step inside the runtime: a user-home pip must never
    // leak in or out of the bootstrap.
    if !run_quiet(python, &["-I", "-m", "pip", "--version"], &home)? {
        // Fresh standalone runtimes may ship without a working pip, and
        // ensurepip itself can be missing or broken; try both forms, then
        // the official get-pip.py, keeping every attempt's real output.
        let mut attempts = String::new();
        let mut restored = false;
        for args in [
            vec!["-I", "-m", "ensurepip", "--upgrade", "--default-pip"],
            vec!["-I", "-m", "ensurepip", "--default-pip"],
        ] {
            let (ok, text) = run_logged(python, &args, log_path, &home)?;
            attempts.push_str(&text);
            if ok && run_quiet(python, &["-I", "-m", "pip", "--version"], &home)? {
                restored = true;
                break;
            }
        }
        if !restored {
            match bootstrap_pip_via_get_pip(python, log_path, &home) {
                Ok(true) if run_quiet(python, &["-I", "-m", "pip", "--version"], &home)? => {
                    restored = true;
                }
                Ok(_) => {}
                Err(error) => attempts.push_str(&error),
            }
        }
        if !restored {
            return Err(format!(
                "Failed to initialize pip in the Python runtime. The app stays open; restart it to retry the runtime check and automatic repair. Details are in {}.\n{}",
                log_path.display(),
                tail(&attempts, 12)
            ));
        }
    }
    let requirements = backend_dir.join("requirements-adapter.txt");
    if !requirements.is_file() {
        return Err(format!(
            "Adapter requirements not found: {}",
            requirements.display()
        ));
    }
    let requirements_arg = requirements.to_string_lossy().into_owned();
    // Explicit cache dir under the chosen data folder (home is
    // <data>/python-runtime/python): pip config must not send the wheel
    // cache back to the Windows profile on C:.
    let cache_arg = home
        .parent()
        .and_then(|parent| parent.parent())
        .map(|data_dir| data_dir.join("cache").join("pip").to_string_lossy().into_owned())
        .unwrap_or_default();
    // --break-system-packages: this runtime is owned by the app, and some
    // standalone builds carry PEP 668's externally-managed marker, which
    // would otherwise refuse every install into it.
    let (ok, text) = run_logged(
        python,
        &[
            "-I",
            "-m",
            "pip",
            "install",
            "--no-input",
            "--disable-pip-version-check",
            "--break-system-packages",
            "--timeout",
            "120",
            "--retries",
            "5",
            "--cache-dir",
            &cache_arg,
            "-r",
            &requirements_arg,
        ],
        log_path,
        &home,
    )?;
    if !ok {
        return Err(format!(
            "Failed to install adapter packages. Details are in {}.\n{}",
            log_path.display(),
            tail(&text, 12)
        ));
    }
    Ok(())
}

fn stop_backend(state: &mut BackendState) -> Result<(), String> {
    let Some(mut child) = state.child.take() else {
        state.info.status = "stopped".into();
        return Ok(());
    };

    let result = match child.try_wait() {
        Ok(Some(_)) => Ok(()),
        Ok(None) | Err(_) => terminate_process_tree(&mut child),
    };
    state.info.status = if result.is_ok() { "stopped" } else { "error" }.into();
    result
}

#[cfg(windows)]
fn terminate_process_tree(child: &mut Child) -> Result<(), String> {
    let mut taskkill = Command::new("taskkill");
    taskkill
        .arg("/PID")
        .arg(child.id().to_string())
        .arg("/T")
        .arg("/F")
        .creation_flags(CREATE_NO_WINDOW)
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    let kill_result = taskkill.status();
    let _ = child.kill();
    child
        .wait()
        .map_err(|error| format!("Could not wait for backend shutdown: {error}"))?;

    match kill_result {
        Ok(status) if status.success() => Ok(()),
        Ok(status) => Err(format!("taskkill failed with {status}")),
        Err(error) => Err(format!("Could not run taskkill: {error}")),
    }
}

#[cfg(unix)]
fn terminate_process_tree(child: &mut Child) -> Result<(), String> {
    let kill_result = Command::new("/bin/kill")
        .arg("-KILL")
        .arg(format!("-{}", child.id()))
        .status();
    let _ = child.kill();
    child
        .wait()
        .map_err(|error| format!("Could not wait for backend shutdown: {error}"))?;

    match kill_result {
        Ok(status) if status.success() => Ok(()),
        Ok(status) => Err(format!("Process-group kill failed with {status}")),
        Err(error) => Err(format!("Could not kill the backend process group: {error}")),
    }
}

#[cfg(not(any(unix, windows)))]
fn terminate_process_tree(child: &mut Child) -> Result<(), String> {
    child
        .kill()
        .map_err(|error| format!("Could not stop the backend: {error}"))?;
    child
        .wait()
        .map_err(|error| format!("Could not wait for backend shutdown: {error}"))?;
    Ok(())
}

fn main() {
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(Mutex::new(BackendState::default()))
        .setup(|app| {
            // First-launch bootstrap (runtime download + pip install) can take
            // minutes; keep it off the main thread so the window stays responsive.
            let handle = app.handle().clone();
            std::thread::spawn(move || {
                // A failure is kept in BackendInfo.error and shown by the UI.
                let _ = start_backend(&handle);
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![backend_info, restart_backend, get_data_dir, set_data_dir, get_storage_state, dismiss_legacy_migration, open_path])
        .build(tauri::generate_context!())
        .expect("error while building PeDitX RVC Studio");

    app.run(|app_handle, event| {
        if matches!(event, RunEvent::ExitRequested { .. } | RunEvent::Exit) {
            let state = app_handle.state::<Mutex<BackendState>>();
            if let Ok(mut state) = state.lock() {
                let _ = stop_backend(&mut state);
            };
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_runtime(tag: &str) -> PathBuf {
        let dir = env::temp_dir().join(format!(
            "peditx-rvc-runtime-test-{}-{tag}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn incomplete_runtime_reports_missing_encodings() {
        let runtime = temp_runtime("incomplete");
        let exe = runtime_python_exe(&runtime);
        fs::create_dir_all(exe.parent().unwrap()).unwrap();
        fs::write(&exe, b"stub").unwrap();
        let missing = runtime_missing_parts(&runtime);
        assert!(
            missing
                .iter()
                .any(|part| part.ends_with("encodings/__init__.py")),
            "missing parts should name encodings: {missing:?}"
        );
        let _ = fs::remove_dir_all(&runtime);
    }

    #[test]
    fn complete_runtime_has_no_missing_parts() {
        let runtime = temp_runtime("complete");
        for part in runtime_missing_parts(&runtime) {
            fs::create_dir_all(part.parent().unwrap()).unwrap();
            fs::write(&part, b"stub").unwrap();
        }
        assert!(runtime_missing_parts(&runtime).is_empty());
        let _ = fs::remove_dir_all(&runtime);
    }

    #[test]
    fn no_recorded_location_means_first_run() {
        assert!(recorded_data_dir_from(&serde_json::json!({})).is_none());
        assert!(recorded_data_dir_from(&serde_json::json!({"dataDir": "relative"})).is_none());
        let absolute = if cfg!(windows) { "E:\\rvc-data" } else { "/data/rvc" };
        let chosen = recorded_data_dir_from(&serde_json::json!({"dataDir": absolute}));
        assert_eq!(chosen, Some(PathBuf::from(absolute)));
    }

    #[test]
    fn config_rewrite_remaps_old_drive_roots_any_separator_or_case() {
        let text = serde_json::json!({
            "weightRoot": "c:/Users/PeDra/AppData/Roaming/ir.peditx.rvcstudio/engine/assets/weights",
            "downloadRoot": "C:\\Users\\PeDra\\AppData\\Roaming\\ir.peditx.rvcstudio\\downloads",
            "recordingsRoot": "E:\\PeDitX-Voice",
            "language": "fa_IR"
        })
        .to_string();
        let rewritten = rewrite_config_paths(
            &text,
            Path::new("C:\\Users\\PeDra\\AppData\\Roaming\\ir.peditx.rvcstudio"),
            Path::new("E:\\PeDitX-RVC-Data"),
        )
        .expect("roots under the old folder must be rewritten");
        let value: serde_json::Value = serde_json::from_str(&rewritten).unwrap();
        assert_eq!(
            value["weightRoot"],
            "E:\\PeDitX-RVC-Data\\engine\\assets\\weights"
        );
        assert_eq!(value["downloadRoot"], "E:\\PeDitX-RVC-Data\\downloads");
        // A root the user pointed elsewhere on purpose is untouched.
        assert_eq!(value["recordingsRoot"], "E:\\PeDitX-Voice");
        assert_eq!(value["language"], "fa_IR");
    }

    #[test]
    fn pending_torch_swap_replaces_live_build_and_clears_marker() {
        let data = temp_runtime("torch-swap");
        let home = data.join("python-runtime").join("python");
        let site = if cfg!(windows) {
            home.join("Lib").join("site-packages")
        } else {
            home.join("lib").join("python3.12").join("site-packages")
        };
        fs::create_dir_all(site.join("torch")).unwrap();
        fs::write(site.join("torch").join("__init__.py"), b"cpu").unwrap();
        fs::create_dir_all(site.join("torch-2.4.1+cpu.dist-info")).unwrap();
        fs::create_dir_all(site.join("numpy")).unwrap();
        fs::write(site.join("numpy").join("__init__.py"), b"numpy2").unwrap();
        fs::create_dir_all(site.join("numpy-2.5.5.dist-info")).unwrap();
        let staging = data.join("pending-torch-swap");
        let staged = staging.join("site-packages");
        fs::create_dir_all(staged.join("torch")).unwrap();
        fs::write(staged.join("torch").join("__init__.py"), b"cuda").unwrap();
        fs::create_dir_all(staged.join("torch-2.4.1+cu124.dist-info")).unwrap();
        fs::create_dir_all(staged.join("numpy")).unwrap();
        fs::write(staged.join("numpy").join("__init__.py"), b"numpy1").unwrap();
        fs::create_dir_all(staged.join("numpy-1.26.4.dist-info")).unwrap();
        fs::write(
            data.join("pending-torch-swap.json"),
            serde_json::json!({
                "dependencyId": "cuda-pytorch-wheel",
                "flavour": "cu",
                "staging": staging.to_string_lossy(),
            })
            .to_string(),
        )
        .unwrap();
        let python = if cfg!(windows) {
            home.join("python.exe")
        } else {
            home.join("bin").join("python")
        };
        apply_pending_torch_swap(&data, &python, &data.join("backend.log"));
        assert_eq!(
            fs::read(site.join("torch").join("__init__.py")).unwrap(),
            b"cuda"
        );
        assert!(site.join("torch-2.4.1+cu124.dist-info").is_dir());
        assert!(!site.join("torch-2.4.1+cpu.dist-info").exists());
        // Repaired numpy 1.x replaces 2.x and its stale dist-info is gone,
        // so version checks go green instead of looping on 2.5.5.
        assert_eq!(
            fs::read(site.join("numpy").join("__init__.py")).unwrap(),
            b"numpy1"
        );
        assert!(site.join("numpy-1.26.4.dist-info").is_dir());
        assert!(!site.join("numpy-2.5.5.dist-info").exists());
        assert!(!data.join("pending-torch-swap.json").exists());
        let _ = fs::remove_dir_all(&data);
    }
}
