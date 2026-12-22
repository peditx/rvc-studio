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
    time::Duration,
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
        let python = ensure_python_runtime(app)
            .and_then(|python| bootstrap_python_packages(&python, &backend_dir).map(|()| python))?;
        (backend_dir, vec![(python, vec![OsString::from("-I")])])
    };

    let server = backend_dir.join("server.py");
    if !server.is_file() {
        return Err(format!(
            "Backend entry point not found: {}",
            server.display()
        ));
    }

    let mut errors = Vec::new();
    for (program, args) in python_candidates {
        let mut command = Command::new(&program);
        let log = fs::File::create(log_dir.join("backend.log"))
            .map_err(|error| format!("Could not create backend.log: {error}"))?;
        let log_clone = log
            .try_clone()
            .map_err(|error| format!("Could not open backend.log: {error}"))?;
        command
            .args(args)
            .arg(&server)
            .current_dir(&backend_dir)
            .env("RVC_API_TOKEN", &info.token)
            .env("RVC_API_PORT", port.to_string())
            .env("RVC_DATA_DIR", &data_dir)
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

fn development_python_candidates(project_dir: &Path) -> Vec<(PathBuf, Vec<OsString>)> {
    let mut candidates = Vec::new();

    for relative in [
        "backend/.venv/Scripts/python.exe",
        "backend/.venv/bin/python",
        "backend/rvc/.venv/Scripts/python.exe",
        "backend/rvc/.venv/bin/python",
    ] {
        let python = project_dir.join(relative);
        if python.is_file() {
            candidates.push((python, Vec::new()));
        }
    }

    if let Some(python) = env::var_os("RVC_PYTHON").filter(|value| !value.is_empty()) {
        candidates.push((PathBuf::from(python), Vec::new()));
    }

    candidates.push((PathBuf::from("python3.12"), Vec::new()));
    candidates.push((PathBuf::from("python3"), Vec::new()));
    candidates.push((PathBuf::from("python"), Vec::new()));
    candidates.push((PathBuf::from("py"), vec![OsString::from("-3.12")]));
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

fn resolve_data_dir(app: &AppHandle) -> Result<PathBuf, String> {
    // settings.json (kept in the original app-data dir) may point the whole
    // data tree — runtime, engine, models, outputs — at another drive.
    let settings = app_data(app)?.join("settings.json");
    if let Ok(text) = fs::read_to_string(&settings) {
        if let Ok(value) = serde_json::from_str::<serde_json::Value>(&text) {
            if let Some(dir) = value.get("dataDir").and_then(|entry| entry.as_str()) {
                let path = PathBuf::from(dir);
                if path.is_absolute() {
                    return Ok(path);
                }
            }
        }
    }
    Ok(app_data(app)?)
}

#[tauri::command]
fn get_data_dir(app: AppHandle) -> Result<String, String> {
    Ok(resolve_data_dir(&app)?.to_string_lossy().into_owned())
}

#[tauri::command]
fn set_data_dir(app: AppHandle, path: String) -> Result<String, String> {
    let path = PathBuf::from(path.trim());
    if !path.is_absolute() {
        return Err("Please choose an absolute folder path".to_string());
    }
    fs::create_dir_all(&path).map_err(|error| format!("Could not create the folder: {error}"))?;
    let probe = path.join(".peditx-write-test");
    fs::write(&probe, b"ok").map_err(|error| format!("Folder is not writable: {error}"))?;
    let _ = fs::remove_file(&probe);
    let settings_dir = app_data(&app)?;
    fs::create_dir_all(&settings_dir)
        .map_err(|error| format!("Could not create the settings directory: {error}"))?;
    let body = serde_json::json!({"dataDir": path.to_string_lossy()}).to_string();
    fs::write(settings_dir.join("settings.json"), body)
        .map_err(|error| format!("Could not save settings.json: {error}"))?;
    Ok(path.to_string_lossy().into_owned())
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

fn ensure_python_runtime(app: &AppHandle) -> Result<PathBuf, String> {
    let data_dir = resolve_data_dir(app)?;
    let runtime_dir = data_dir.join("python-runtime");
    let python_exe = if cfg!(windows) {
        runtime_dir.join("python").join("python.exe")
    } else {
        runtime_dir.join("python").join("bin").join("python3")
    };

    if python_exe.is_file() {
        return Ok(python_exe);
    }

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

    if !python_exe.is_file() {
        return Err(format!(
            "Python executable not found after extraction: {}",
            python_exe.display()
        ));
    }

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

fn run_quiet(python: &Path, args: &[&str]) -> Result<bool, String> {
    let status = quiet_command(python)
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .map_err(|error| format!("Could not run Python bootstrap step: {error}"))?;
    Ok(status.success())
}

fn bootstrap_python_packages(python: &Path, backend_dir: &Path) -> Result<(), String> {
    // Skip when the adapter packages are already installed.
    if run_quiet(python, &["-I", "-c", "import fastapi, uvicorn"])? {
        return Ok(());
    }
    // -I keeps every step inside the runtime: astral-sh runtimes ship without
    // pip, and a user-home pip must never leak in or out of the bootstrap.
    if !run_quiet(python, &["-I", "-m", "pip", "--version"])? {
        // Fresh astral-sh runtimes need pip bootstrapped first.
        if !run_quiet(python, &["-I", "-m", "ensurepip", "--upgrade"])? {
            return Err("Failed to initialize pip in the Python runtime".to_string());
        }
    }
    let requirements = backend_dir.join("requirements-adapter.txt");
    if !requirements.is_file() {
        return Err(format!(
            "Adapter requirements not found: {}",
            requirements.display()
        ));
    }
    let mut command = quiet_command(python);
    command
        .args([
            "-I",
            "-m",
            "pip",
            "install",
            "--no-input",
            "--disable-pip-version-check",
            "--timeout",
            "120",
            "--retries",
            "5",
            "-r",
        ])
        .arg(&requirements)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    let status = command
        .status()
        .map_err(|error| format!("Could not install adapter packages: {error}"))?;
    if !status.success() {
        return Err(format!(
            "Failed to install adapter packages (pip exit code: {})",
            status.code().unwrap_or(-1)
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
        .invoke_handler(tauri::generate_handler![backend_info, restart_backend, get_data_dir, set_data_dir, open_path])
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
