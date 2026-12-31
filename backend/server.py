#!/usr/bin/env python3
"""Local, authenticated FastAPI adapter for the bundled RVC engine."""

import base64
import copy
import errno
import hashlib
import importlib
import importlib.metadata
import importlib.util
import json
import logging
import os
import platform
import re
import shutil
import signal
import subprocess
import sys
import tarfile
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
import wave
import zipfile
from datetime import datetime, timezone
from pathlib import Path, PurePosixPath

from fastapi import FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse


BASE_DIR = Path(__file__).resolve().parent
UPSTREAM_DIR = BASE_DIR / "rvc"
PRODUCTION = bool(os.getenv("RVC_DATA_DIR"))
def sanitize_python_env(environ=None):
    """Pin child Python processes to this runtime.

    A PYTHONHOME/PYTHONPATH inherited from the user's environment can
    redirect the bundled interpreter (and every training/conversion child
    it spawns) to an unrelated install folder without a Lib, which dies
    in init_fs_encoding with "No module named 'encodings'".
    """
    env = os.environ if environ is None else environ
    env["PYTHONHOME"] = sys.prefix
    for key in ("PYTHONPATH", "PYTHONSTARTUP", "PYTHONUSERBASE",
                "PYTHONEXECUTABLE", "VIRTUAL_ENV", "__PYVENV_LAUNCHER__",
                # A stray PIP_TARGET/PIP_PREFIX would redirect installs
                # away from the folder the user chose.
                "PIP_TARGET", "PIP_PREFIX"):
        env.pop(key, None)
    env["PYTHONNOUSERSITE"] = "1"
    return env


sanitize_python_env()

DATA_DIR = Path(os.getenv("RVC_DATA_DIR", BASE_DIR.parent / "data")).expanduser().resolve()
# The user's chosen data drive governs EVERYTHING heavy, not just models:
# pip's wheel cache and build temp default to the Windows profile on C:
# (the multi-GB CUDA wheel lands there even when data lives on E:, which
# is how a full C: killed installs the user had pointed at E:), and the
# Hugging Face / torch / numba / matplotlib caches do the same. Pin them
# all under DATA_DIR so child processes (pip, training, conversion)
# inherit the chosen drive.
def pin_heavy_paths_to_chosen_folder(environ=None):
    """Re-pin every heavy cache/temp/profile path under DATA_DIR.

    Called at import and again whenever a child environment is built, so
    a stale inherited value (or a DATA_DIR changed after import) can
    never send pip/HF/torch caches back to the Windows profile on C:.
    """
    env = os.environ if environ is None else environ
    for key, path in (
            ("PIP_CACHE_DIR", DATA_DIR / "cache" / "pip"),
            ("TMP", DATA_DIR / "tmp"), ("TEMP", DATA_DIR / "tmp"),
            ("TMPDIR", DATA_DIR / "tmp"),
            ("HF_HOME", DATA_DIR / "cache" / "huggingface"),
            ("TORCH_HOME", DATA_DIR / "cache" / "torch"),
            ("NUMBA_CACHE_DIR", DATA_DIR / "cache" / "numba"),
            ("MPLCONFIGDIR", DATA_DIR / "cache" / "matplotlib"),
            ("XDG_CACHE_HOME", DATA_DIR / "cache"),
            ("CUDA_CACHE_PATH", DATA_DIR / "cache" / "cuda"),
            ("TORCHINDUCTOR_CACHE_DIR", DATA_DIR / "cache" / "torchinductor"),
            ("TRITON_CACHE_DIR", DATA_DIR / "cache" / "triton"),
            ("HF_DATASETS_CACHE", DATA_DIR / "cache" / "huggingface" / "datasets"),
            ("TRANSFORMERS_CACHE", DATA_DIR / "cache" / "huggingface" / "transformers"),
            ("MODELSCOPE_CACHE", DATA_DIR / "cache" / "modelscope"),
            ("HOME", DATA_DIR / "home"),
            ("USERPROFILE", DATA_DIR / "home"),
            ("APPDATA", DATA_DIR / "home" / "AppData" / "Roaming"),
            ("LOCALAPPDATA", DATA_DIR / "home" / "AppData" / "Local"),
            ("XDG_CONFIG_HOME", DATA_DIR / "home" / ".config"),
            ("XDG_DATA_HOME", DATA_DIR / "home" / ".local" / "share")):
        path.mkdir(parents=True, exist_ok=True)
        env[key] = str(path)
    # Our own empty pip config inside the chosen folder: a pip.ini in the
    # Windows profile must not redirect pip's cache/target back to C:.
    pip_ini = DATA_DIR / "cache" / "pip.ini"
    pip_ini.parent.mkdir(parents=True, exist_ok=True)
    if not pip_ini.exists():
        pip_ini.write_text("", encoding="utf-8")
    env["PIP_CONFIG_FILE"] = str(pip_ini)
    for key in ("PIP_TARGET", "PIP_PREFIX"):
        env.pop(key, None)
    return env


pin_heavy_paths_to_chosen_folder()
# The pre-choice default folder (C: app-data), handed over by the shell so
# stale absolute config roots written before the user picked another drive
# can be remapped onto the chosen folder at load (see load_config).
LEGACY_DATA_DIR = Path(os.getenv("RVC_LEGACY_DATA_DIR", "")).expanduser() \
    if os.getenv("RVC_LEGACY_DATA_DIR") else None
ENGINE_DIR = ((DATA_DIR / "engine") if PRODUCTION else UPSTREAM_DIR).resolve()
CONFIG_PATH = DATA_DIR / "config.json"
API_TOKEN = os.getenv("RVC_API_TOKEN", "")
AUDIO_EXTENSIONS = {".wav", ".flac", ".mp3", ".m4a", ".ogg", ".opus", ".aac", ".wma", ".webm"}
OUTPUT_FORMATS = {"wav", "flac", "mp3", "m4a"}
SAMPLE_RATES = {"32k": 32000, "40k": 40000, "48k": 48000}

# Upstream 18fe9fc8 replaced every pitch extractor (pm/rmvpe/fcpe) with
# AstraF0 0.1.0: bundled code in infer/astraf0, weights at
# assets/astraf0.pt, F0 cache records stamped with this identifier
# (train/feature_cache.py F0_CACHE_ID). The checkpoint is pinned to the
# official KdaiP/AstraF0 commit the upstream README names; size and git
# blob SHA-1 verify what this app downloads.
ASTRAF0_DEPENDENCY_ID = "astraf0-weights"
ASTRAF0_URL = "https://raw.githubusercontent.com/KdaiP/AstraF0/f1b4d62dc9e71cae825133b83aad1dfa58d81478/astraf0/astraf0.pt"
ASTRAF0_SIZE = 4335412
ASTRAF0_BLOB_SHA1 = "c55613ce55bdfd1416a8e6f77c69c46ecafb4c29"
ASTRAF0_CACHE_ID = "astraf0-0.1.0"

# The desktop shell redirects stderr to logs/backend.log in the data
# folder. Everything a user might need to send for diagnosis — failed
# operations with their cause, not just uvicorn access lines — goes
# through this logger so it lands in that file.
LOGGER = logging.getLogger("rvc-studio")
if not LOGGER.handlers:
    _handler = logging.StreamHandler(sys.stderr)
    _handler.setFormatter(logging.Formatter("%(asctime)s %(levelname)s %(name)s %(message)s"))
    LOGGER.addHandler(_handler)
    LOGGER.setLevel(logging.INFO)
    LOGGER.propagate = False


def _copy_newer(source, destination):
    # copytree hands copy_function str paths; normalize before stat().
    source = Path(source)
    destination = Path(destination)
    source_stat = source.stat()
    if not destination.exists() or source_stat.st_mtime_ns > destination.stat().st_mtime_ns or source_stat.st_size != destination.stat().st_size:
        shutil.copy2(source, destination)
    return destination


if PRODUCTION and os.getenv("RVC_WORKER") != "1":
    if ENGINE_DIR == UPSTREAM_DIR or UPSTREAM_DIR in ENGINE_DIR.parents:
        raise RuntimeError("RVC_DATA_DIR/engine must not be inside backend/rvc")
    ENGINE_DIR.parent.mkdir(parents=True, exist_ok=True)
    shutil.copytree(
        UPSTREAM_DIR,
        ENGINE_DIR,
        dirs_exist_ok=True,
        copy_function=_copy_newer,
        ignore=shutil.ignore_patterns(".git", "__pycache__", "*.pyc", ".model-downloads",
            # Asset folders may be junctions to the user's official RVC
            # package; never copy upstream placeholders through them.
            "hubert_base", "pretrained", "pretrained_v2", "weights",
            "indices", "pymss_weights", "uvr5_weights"),
    )

if not ENGINE_DIR.is_dir():
    raise RuntimeError(f"RVC engine not found: {ENGINE_DIR}")
if str(ENGINE_DIR) not in sys.path:
    sys.path.insert(0, str(ENGINE_DIR))
os.chdir(ENGINE_DIR)


def download_root():
    """User-chosen folder for downloaded files (Settings > download folder).

    Model downloads go to weightRoot and dependency weights to their asset
    folders; staging archives such as mute.zip land here instead of a
    hard-coded data/downloads path.
    """
    root = Path(CONFIG.get("downloadRoot") or (DATA_DIR / "downloads")).expanduser()
    if not root.is_absolute():
        root = DATA_DIR / root
    return root.resolve()


def ensure_dirs():
    for path in (DATA_DIR / "outputs", DATA_DIR / "logs", DATA_DIR / "tasks", DATA_DIR / "downloads"):
        path.mkdir(parents=True, exist_ok=True)
    for path in ("assets/weights", "assets/indices", "assets/hubert_base", "assets/pretrained", "assets/pretrained_v2", "logs"):
        (ENGINE_DIR / path).mkdir(parents=True, exist_ok=True)


def default_config():
    return {
        "device": "auto", "isHalf": True, "xPad": 3, "xQuery": 10, "xCenter": 60, "xMax": 65,
        "weightRoot": str(ENGINE_DIR / "assets/weights"),
        "weightUvr5Root": str(ENGINE_DIR / "assets/pymss_weights"),
        "indexRoot": str(ENGINE_DIR / "logs"),
        "downloadRoot": str(DATA_DIR / "downloads"),
        # Empty means DATA_DIR/recordings; the user may point samples and
        # recordings at any folder (see /api/recordings/root).
        "recordingsRoot": "",
        # Folder of an existing official RVC package's assets/ tree,
        # registered in place (never copied): pretrained[_v2],
        # hubert_base, weights, indices, pymss_weights, uvr5_weights.
        "assetsRoot": "",
        "ffmpegBinaryPath": "ffmpeg", "language": "en_US",
    }


CONFIG_SCHEMA = {
    "device": str, "isHalf": bool, "xPad": int, "xQuery": int, "xCenter": int, "xMax": int,
    "weightRoot": str, "weightUvr5Root": str, "indexRoot": str,
    "downloadRoot": str, "recordingsRoot": str, "assetsRoot": str,
    "ffmpegBinaryPath": str, "language": str,
}


def parse_optional_body(schema, value):
    """Strict field/type check but all fields optional (for install options)."""
    if type(value) is not dict:
        raise HTTPException(400, "JSON body must be an object")
    unknown = sorted(set(value) - set(schema))
    if unknown:
        raise HTTPException(400, f"Invalid body fields; unknown={unknown}")
    for key, expected in schema.items():
        if key in value and type(value[key]) not in (expected if isinstance(expected, tuple) else (expected,)):
            raise HTTPException(400, f"{key} has the wrong JSON type")
    return value


def parse_body(schema, value):
    if type(value) is not dict:
        raise HTTPException(400, "JSON body must be an object")
    missing = sorted(set(schema) - set(value))
    unknown = sorted(set(value) - set(schema))
    if missing or unknown:
        raise HTTPException(400, f"Invalid body fields; missing={missing}, unknown={unknown}")
    for key, expected in schema.items():
        expected_types = expected if isinstance(expected, tuple) else (expected,)
        if type(value[key]) not in expected_types:
            raise HTTPException(400, f"{key} has the wrong JSON type")
    return value


def _remap_legacy_path(value):
    """Map a path under the old default folder onto the chosen folder.

    Config roots (weightRoot, downloadRoot, ...) were stored as absolute
    paths under the C: app-data folder before the user picked another
    drive. If such a config is carried over without a migration rewrite,
    every model download would silently keep going to C: even though the
    data folder is on E:. Only paths under the legacy folder move; a root
    the user pointed elsewhere on purpose is untouched.
    """
    if not value or LEGACY_DATA_DIR is None:
        return value
    legacy = str(LEGACY_DATA_DIR).replace("\\", "/").rstrip("/")
    if not legacy or legacy.replace("/", os.sep) == str(DATA_DIR):
        return value
    normalized = str(value).replace("\\", "/")
    # Windows paths are case-insensitive and may be stored with either
    # separator or drive-letter casing.
    if normalized.casefold() == legacy.casefold():
        return str(DATA_DIR)
    if normalized.casefold().startswith(legacy.casefold() + "/"):
        rest = normalized[len(legacy):].lstrip("/")
        return str(DATA_DIR / Path(*rest.split("/"))) if rest else str(DATA_DIR)
    return value


def load_config(path=None):
    result = default_config()
    config_path = Path(path or CONFIG_PATH)
    if config_path.is_file():
        with config_path.open(encoding="utf-8") as handle:
            saved = json.load(handle)
        if type(saved) is not dict:
            raise ValueError("Config contains unknown fields or is not an object")
        # rmvpeRoot belonged to the retired RMVPE extractor; an existing
        # config carrying it must load (and drop it), not brick the app.
        saved.pop("rmvpeRoot", None)
        # hubertPath was never read by the engine (HuBERT loads from the
        # fixed assets/hubert_base folder); drop it instead of bricking.
        saved.pop("hubertPath", None)
        # XPU/mps have no dependency pack in this Windows app; a config
        # that selected one falls back to auto instead of failing saves.
        if saved.get("device") in {"xpu", "mps"}:
            saved["device"] = "auto"
        if set(saved) - set(CONFIG_SCHEMA):
            raise ValueError("Config contains unknown fields or is not an object")
        parse_body({key: CONFIG_SCHEMA[key] for key in saved}, saved)
        result.update(saved)
        healed = False
        for key in ("weightRoot", "weightUvr5Root", "indexRoot",
                    "downloadRoot", "recordingsRoot", "assetsRoot",
                    "ffmpegBinaryPath"):
            remapped = _remap_legacy_path(result.get(key, ""))
            if remapped != result.get(key, ""):
                result[key] = remapped
                healed = True
        if healed and config_path == CONFIG_PATH:
            # Persist the healed roots so the old drive is not consulted
            # again on the next start.
            try:
                temporary = config_path.with_suffix(".tmp")
                temporary.write_text(
                    json.dumps(result, ensure_ascii=False, indent=2) + "\n",
                    encoding="utf-8")
                os.replace(temporary, config_path)
                LOGGER.info(
                    "Config roots that pointed at the old data folder %s "
                    "were remapped onto %s", LEGACY_DATA_DIR, DATA_DIR)
            except OSError:
                pass
    return result


ASSETS_SUBDIRS = ("pretrained", "pretrained_v2", "hubert_base", "weights",
                  "indices", "pymss_weights", "uvr5_weights", "rmvpe")


def external_assets_root():
    """The registered official-RVC assets folder, or None.

    Stored values may point at the assets folder itself, at the package
    root containing it, or at one known subfolder (pretrained, weights,
    ...); all normalise to the assets folder so every consumer agrees.
    """
    raw = str(CONFIG.get("assetsRoot") or "").strip()
    if not raw:
        return None
    path = Path(raw).expanduser()
    if not path.is_absolute():
        path = DATA_DIR / path
    path = path.resolve()
    if path.name.lower() in ASSETS_SUBDIRS:
        path = path.parent
    elif (path / "assets").is_dir() and not any(
            (path / name).is_dir() for name in ASSETS_SUBDIRS):
        path = path / "assets"
    return path


def _link_hubert_assets():
    """Point the engine's fixed assets/hubert_base at the registered copy.

    Upstream loads HuBERT from that fixed folder, so an external
    hubert_base is used in place through a junction/symlink instead of
    copying ~200 MB. Returns a short status string; never deletes user
    files (an incomplete engine folder is renamed aside, not removed).
    """
    root = external_assets_root()
    if root is None:
        return ""
    source = root / "hubert_base"
    names = ("config.json", "preprocessor_config.json", "pytorch_model.bin")
    if not all((source / name).is_file() for name in names):
        return ""
    link = ENGINE_DIR / "assets" / "hubert_base"
    try:
        if link.resolve() == source.resolve():
            return "linked"
    except OSError:
        pass
    if all((link / name).is_file() for name in names) and not link.is_symlink():
        return "already present in the engine folder"
    try:
        link.parent.mkdir(parents=True, exist_ok=True)
        if link.is_symlink() or os.path.islink(link):
            link.unlink()
        elif link.is_dir():
            leftovers = [item for item in link.iterdir()
                         if item.name not in {".gitkeep", ".keep"}]
            if leftovers:
                aside = link.with_name(
                    "hubert_base.incomplete-" + time.strftime("%Y%m%d%H%M%S"))
                link.rename(aside)
            else:
                shutil.rmtree(link)
        elif link.exists():
            return f"could not link HuBERT: {link} is a file, not a folder"
        try:
            link.symlink_to(source, target_is_directory=True)
        except OSError:
            if os.name != "nt":
                raise
            # Directory junctions need no admin rights on Windows.
            subprocess.run(["cmd", "/c", "mklink", "/J", str(link), str(source)],
                           check=True, capture_output=True, text=True)
        LOGGER.info("HuBERT linked in place: %s -> %s", link, source)
        return "linked"
    except Exception as error:
        LOGGER.warning("Could not link external HuBERT %s: %s", source, error)
        return f"could not link HuBERT ({error}); the files are recognised " \
               "but the engine folder could not be pointed at them"


def apply_config(value):
    os.environ["weight_root"] = value["weightRoot"]
    os.environ["weight_pymss_root"] = value["weightUvr5Root"]
    os.environ["index_root"] = value["indexRoot"]
    os.environ["outside_index_root"] = str(ENGINE_DIR / "assets/indices")
    assets_root = external_assets_root()
    os.environ["assets_root"] = str(assets_root) if assets_root else ""
    if assets_root:
        _link_hubert_assets()
    binary = Path(value["ffmpegBinaryPath"]).expanduser()
    extra_paths = [str(DATA_DIR / "bin")]
    if binary.parent != Path("."):
        extra_paths.append(str(binary.parent))
    os.environ["PATH"] = os.pathsep.join(extra_paths + [BASE_PATH])


BASE_PATH = os.environ.get("PATH", "")
CONFIG = load_config()
apply_config(CONFIG)


def save_config(value, path=None):
    parse_body(CONFIG_SCHEMA, value)
    if value["device"] not in {"auto", "cuda:0", "cuda:1", "dml", "cpu"}:
        raise HTTPException(400, "Unsupported device")
    if value["language"] not in {"en_US", "fa_IR"}:
        raise HTTPException(400, "Unsupported language")
    for key in ("xPad", "xQuery", "xCenter", "xMax"):
        if value[key] < 0:
            raise HTTPException(400, f"{key} must be non-negative")
    config_path = Path(path or CONFIG_PATH)
    config_path.parent.mkdir(parents=True, exist_ok=True)
    temporary = config_path.with_suffix(".tmp")
    with temporary.open("w", encoding="utf-8") as handle:
        json.dump(value, handle, ensure_ascii=False, indent=2)
        handle.write("\n")
    os.replace(temporary, config_path)
    global CONFIG
    CONFIG = copy.deepcopy(value)
    apply_config(CONFIG)
    return copy.deepcopy(value)


def utc_now():
    return datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")


def envelope(action_id, summary, payload=None):
    return {
        "accepted": True, "actionId": action_id, "summary": summary,
        "payload": payload if payload is not None else {}, "timestampIso": utc_now(),
    }


def valid_name(value, label="name"):
    if type(value) is not str or not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_.-]{0,63}", value) or value in {".", ".."}:
        raise HTTPException(400, f"Invalid {label}; use 1-64 ASCII letters, digits, dot, underscore or dash")
    return value


def existing_file(value, suffix=None, base=None):
    if not value:
        raise HTTPException(400, "A file path is required")
    path = Path(value).expanduser()
    candidates = [path] if path.is_absolute() else [ENGINE_DIR / path]
    if base and not path.is_absolute():
        candidates.append(Path(base).expanduser() / path)
    for candidate in candidates:
        candidate = candidate.resolve()
        if candidate.is_file() and (not suffix or candidate.suffix.lower() == suffix):
            return candidate
    raise HTTPException(404, f"File not found or wrong extension: {value}")


def existing_dir(value, base=ENGINE_DIR):
    path = Path(value).expanduser()
    path = path if path.is_absolute() else Path(base) / path
    path = path.resolve()
    if not path.is_dir():
        raise HTTPException(404, f"Directory not found: {value}")
    return path


def resolve_audio_path(value):
    if not value or "\x00" in value:
        raise HTTPException(
            400, "An audio path is required. / مسیر فایل صوتی لازم است.")
    raw = Path(value).expanduser()
    if not raw.is_absolute() or ".." in raw.parts:
        raise HTTPException(
            403, "Only absolute audio paths without traversal are allowed. / "
                 "فقط مسیر مطلق بدون عبور از پوشه مجاز است.")
    path = raw.resolve()
    if path.suffix.lower() not in AUDIO_EXTENSIONS:
        raise HTTPException(
            415, f"Unsupported audio extension: {path.suffix or '(none)'}. / "
                 "پسوند این فایل صوتی پشتیبانی نمی‌شود.")
    if not path.is_file():
        raise HTTPException(
            404, f"Audio file not found: {path}. It may have been moved or "
                 "deleted; run the conversion again or pick the file from "
                 "its new location. / فایل صوتی پیدا نشد؛ ممکن است جابه‌جا "
                 "یا حذف شده باشد. تبدیل را دوباره انجام دهید یا فایل را "
                 "از محل تازه‌اش انتخاب کنید.")
    return path


def gpu_list(value, label="GPU indices"):
    if value == "":
        return []
    if not re.fullmatch(r"\d+(?:-\d+)*", value):
        raise HTTPException(400, f"{label} must look like 0 or 0-1")
    result = value.split("-")
    if len(set(result)) != len(result):
        raise HTTPException(400, f"{label} contains duplicates")
    return result


def is_authorized(headers):
    if not API_TOKEN:
        return True
    supplied = headers.get("x-rvc-token", "")
    authorization = headers.get("authorization", "")
    if authorization.lower().startswith("bearer "):
        supplied = authorization[7:].strip()
    import hmac
    return hmac.compare_digest(supplied, API_TOKEN)


app = FastAPI(title="PeDitX RVC Local Adapter", docs_url=None, redoc_url=None, openapi_url=None)


class AuthenticateMiddleware:
    """Pure ASGI auth gate, deliberately not BaseHTTPMiddleware.

    Starlette's BaseHTTPMiddleware re-streams every response through an
    in-memory pipe, which is exactly the wrong place for the multi-megabyte
    FileResponse behind in-app playback: under load the webview saw
    intermittent "Failed to fetch" for /api/audio while small JSON calls
    (the readiness ping) kept succeeding. A pure ASGI middleware passes
    scope/receive/send straight through, so audio streams untouched.
    """

    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        headers = {key.decode("latin-1").lower(): value.decode("latin-1")
                   for key, value in scope.get("headers", [])}
        if scope.get("method") != "OPTIONS" and not is_authorized(headers):
            LOGGER.warning("Rejected unauthenticated %s %s",
                           scope.get("method"), scope.get("path"))
            await JSONResponse(status_code=401,
                               content={"detail": "Missing or invalid RVC token"})(
                                   scope, receive, send)
            return
        try:
            await self.app(scope, receive, send)
        except Exception as error:
            # Handled here, inside CORS: a 500 without CORS headers is
            # unreadable by the webview.
            while getattr(error, "exceptions", None):
                error = error.exceptions[0]
            LOGGER.exception("Unhandled error during %s %s",
                             scope.get("method"), scope.get("path"))
            await JSONResponse(status_code=500,
                               content={"detail": f"{type(error).__name__}: {error}"})(
                                   scope, receive, send)


app.add_middleware(AuthenticateMiddleware)


@app.exception_handler(HTTPException)
async def http_exception_handler(request: Request, error: HTTPException):
    # Without this, a 409/404 left only an access-log line and the actual
    # reason was lost; the user had no log to send.
    log = LOGGER.error if error.status_code >= 500 else LOGGER.warning
    log("HTTP %s %s %s: %s", error.status_code, request.method, request.url.path, error.detail)
    return JSONResponse(status_code=error.status_code, content={"detail": error.detail})


# Added last so it is the outermost layer: 401 and 500 responses carry CORS headers too.
app.add_middleware(
    CORSMiddleware,
    allow_origins=["tauri://localhost", "http://tauri.localhost", "https://tauri.localhost"],
    allow_origin_regex=r"^https?://(localhost|127\.0\.0\.1)(:\d+)?$",
    allow_credentials=False,
    allow_methods=["*"],
    allow_headers=["Authorization", "Content-Type", "X-RVC-Token"],
)


VOICE_SCHEMA = {
    "modelPath": str, "speakerId": int, "inputAudioPath": str, "outputDir": str, "indexPath": str,
    "autoMatchIndex": bool, "f0UpKey": int, "indexRate": (int, float),
    "resampleSr": int, "rmsMixRate": (int, float), "protect": (int, float), "outputFormat": str,
}
BATCH_SCHEMA = {
    "modelPath": str, "speakerId": int, "inputDir": str, "outputDir": str, "recursive": bool,
    "indexPath": str,
    "f0UpKey": int, "indexRate": (int, float),
    "resampleSr": int, "rmsMixRate": (int, float), "protect": (int, float), "outputFormat": str,
}
REALTIME_SCHEMA = {
    "modelPath": str, "indexPath": str, "speakerId": int, "hostApi": str,
    "inputDevice": str, "outputDevice": str, "exclusiveMode": bool, "sampleRate": int,
    "thresholdDb": (int, float), "pitch": int, "formantShift": (int, float),
    "indexRate": (int, float), "rmsMixRate": (int, float), "blockTime": (int, float),
    "crossfadeLength": (int, float), "extraTime": (int, float), "cpuThreads": int,
    "inputNoiseReduce": bool, "outputNoiseReduce": bool, "recordOutput": bool,
}
# No aggressiveness: the PyMSS engine has no such parameter, so the field
# was removed instead of pretending to apply it.
UVR_SCHEMA = {
    "inputDir": str, "inputFiles": list, "modelName": str, "vocalsOutputDir": str,
    "instrumentalOutputDir": str, "outputFormat": str,
}
# Final mix: the converted (cloned) vocal laid over the instrumental stem,
# so a finished song comes out of the app without a DAW. Gains are real
# decibel offsets applied by ffmpeg; preventClipping adds a limiter.
MIX_SCHEMA = {
    "vocalPath": str, "instrumentalPath": str, "outputDir": str, "outputName": str,
    "vocalGainDb": (int, float), "instrumentalGainDb": (int, float),
    "outputFormat": str, "preventClipping": bool,
}
MIX_FORMATS = {"wav", "mp3", "flac"}
PREPROCESS_SCHEMA = {
    "expName": str, "sampleRate": str, "version": str, "ifF0": bool, "trainsetDir": str,
    "cpuProcesses": int, "normalizeLoudness": bool, "maxSliceSeconds": (int, float),
    "trainingMode": str,
}
DATASET_INSPECT_SCHEMA = {"trainsetDir": str, "trainingMode": str}
EXTRACT_SCHEMA = {
    "expName": str, "version": str, "ifF0": bool, "gpuIndices": str,
}
TRAIN_SCHEMA = {
    "expName": str, "sampleRate": str, "version": str, "ifF0": bool, "speakerId": int,
    "totalEpoch": int, "saveEveryEpoch": int, "batchSize": int, "cacheDataInGpu": bool,
    "memoryMode": str, "halfPrecision": bool,
    "saveOnlyLatest": bool, "saveEveryWeights": bool, "pretrainedGPath": str,
    "pretrainedDPath": str, "gpus": str,
    # Clone-voice path: a downloaded voice model as the training base,
    # an explicit resume/fresh choice when checkpoints already exist, and
    # building the retrieval index right after training.
    "baseModelPath": str, "resumeMode": str, "buildIndexAfterTraining": bool,
    "trainingMode": str,
}
INDEX_SCHEMA = {"expName": str, "version": str, "featureDir": str, "indexAlgorithm": str,
                "trainingMode": str}
MEMORY_PLAN_SCHEMA = {"sampleRate": str, "version": str, "gpus": str}
# One-click training: every stage's fields in one request; the chain runs
# preprocess -> extract -> train -> index in one cancellable task.
ONE_CLICK_SCHEMA = {
    "expName": str, "sampleRate": str, "version": str, "ifF0": bool, "trainsetDir": str,
    "cpuProcesses": int, "normalizeLoudness": bool, "maxSliceSeconds": (int, float),
    "gpuIndices": str, "speakerId": int, "totalEpoch": int, "saveEveryEpoch": int,
    "batchSize": int, "cacheDataInGpu": bool, "memoryMode": str,
    "halfPrecision": bool, "saveOnlyLatest": bool,
    "saveEveryWeights": bool, "pretrainedGPath": str, "pretrainedDPath": str,
    "gpus": str, "baseModelPath": str, "resumeMode": str, "trainingMode": str,
    "indexAlgorithm": str,
}
# Merge/extract carry no ifF0: upstream process_ckpt derives it from the
# pitch embedding present in the weights themselves.
MERGE_SCHEMA = {
    "modelAPath": str, "modelBPath": str, "alpha": (int, float), "saveName": str,
    "sampleRate": str, "version": str, "info": str,
}
EXTRACT_MODEL_SCHEMA = {
    "checkpointPath": str, "saveName": str, "sampleRate": str,
    "version": str, "info": str,
}
ONNX_SCHEMA = {"sourceModelPath": str, "outputOnnxPath": str, "sampleRate": str, "opsetVersion": int}


def validate_inference(params):
    # Pitch extraction is AstraF0 only; there is no method to validate.
    if params["outputFormat"] not in OUTPUT_FORMATS:
        raise HTTPException(400, "Unsupported output format")
    for key, maximum in (("indexRate", 1), ("rmsMixRate", 1), ("protect", 0.5)):
        if not 0 <= params[key] <= maximum:
            raise HTTPException(400, f"{key} must be between 0 and {maximum}")
    if params["resampleSr"] and params["resampleSr"] < 16000:
        raise HTTPException(400, "resampleSr must be 0 or at least 16000")


def _kill_tree(process):
    if process is None or process.poll() is not None:
        return False
    try:
        if os.name == "nt":
            subprocess.run(["taskkill", "/t", "/f", "/pid", str(process.pid)], capture_output=True, check=False)
        else:
            try:
                os.killpg(os.getpgid(process.pid), signal.SIGTERM)
            except ProcessLookupError:
                return False
            for _ in range(10):
                if process.poll() is not None:
                    break
                time.sleep(0.1)
            if process.poll() is None:
                os.killpg(os.getpgid(process.pid), signal.SIGKILL)
        process.wait(timeout=5)
        return True
    except (OSError, ProcessLookupError, subprocess.TimeoutExpired):
        try:
            process.kill()
        except OSError:
            pass
        return True


TASKS = {}
TASK_RESULTS = {}
TASKS_LOCK = threading.RLock()


def _zero_preprocess_success_messages(log_text):
    """Readable bilingual explanation for upstream's Success: 0 outcome.

    Upstream preprocess exits non-zero when it wrote no slices, but the
    raw log only says Success: 0 / Failed: 0. That usually means the
    chosen folder had no usable audio directly inside it (or only
    unreadable/silent files), so translate it instead of leaving the
    user with an ambiguous Failed job.
    """
    if not re.search(r"(?:Success|成功|موفقیت)\s*[:：]\s*0(?:\D|$)", log_text or ""):
        return None
    return {
        "messageEn": (
            "Dataset preprocessing produced no usable slices (Success: 0). "
            "The dataset folder may be empty, contain audio only in subfolders, "
            "or contain unreadable or silent files. Build the dataset from "
            "approved takes, or choose the folder that directly contains the "
            "usable audio, then try again."
        ),
        "messageFa": (
            "آماده‌سازی دیتاست هیچ برش قابل استفاده‌ای نساخت (Success: 0). "
            "ممکن است پوشه‌ی دیتاست خالی باشد، فایل‌های صوتی فقط در زیرپوشه‌ها "
            "باشند، یا فایل‌ها خوانا نباشند یا سکوت باشند. دیتاست را از "
            "برداشت‌های تأییدشده بسازید یا پوشه‌ای را انتخاب کنید که فایل‌های "
            "صوتی قابل استفاده مستقیم داخل آن هستند، بعد دوباره تلاش کنید."
        ),
    }


def _cuda_oom_messages(log_text, batch_size=None):
    """Readable bilingual CUDA OOM explanation with a concrete retry size.

    Training used to die in epoch 1 with a raw torch traceback when the
    fixed default batch did not fit the card. The user should never have
    to guess a batch size: memory settings are auto-detected from real
    VRAM, and if a run still runs out, the retry size is computed here.
    """
    text = log_text or ""
    if not re.search(r"CUDA error: out of memory|CUDA out of memory|OutOfMemoryError", text, re.I):
        return None
    try:
        current = int(batch_size) if batch_size else None
    except (TypeError, ValueError):
        current = None
    if current is None:
        match = re.search(r"['\"]-bs['\"]\s*,\s*['\"](\d+)['\"]|batch_size['\"]?\s*[:=]\s*(\d+)", text)
        if match:
            current = int(match.group(1) or match.group(2))
    suggested = max(1, current // 2) if current and current > 1 else 1
    current_label_en = f" with batch size {current}" if current else ""
    current_label_fa = f" با اندازه‌ی دسته‌ی {current}" if current else ""
    return {
        "errorKind": "cuda_oom",
        "currentBatchSize": current,
        "suggestedBatchSize": suggested,
        "messageEn": (
            f"Training ran out of GPU memory (CUDA out of memory){current_label_en}. "
            f"Retry with batch size {suggested}, GPU dataset cache off and half precision on; "
            "the retry button below applies that automatically. Memory settings are normally "
            "detected automatically from your card's real free VRAM, so you do not need to guess."
        ),
        "messageFa": (
            f"حافظه‌ی کارت گرافیک هنگام آموزش پر شد (CUDA out of memory){current_label_fa}. "
            f"با اندازه‌ی دسته‌ی {suggested}، ذخیره‌ی دیتاست در حافظه‌ی گرافیک خاموش و دقت نیمه روشن "
            "دوباره تلاش کنید؛ دکمه‌ی تلاش دوباره در پایین همین را خودکار اعمال می‌کند. تنظیمات حافظه "
            "معمولاً خودکار از VRAM آزاد واقعی کارت شما شناسایی می‌شوند و نیازی به حدس‌زدن نیست."
        ),
    }


def _conversion_oom_messages(log_text):
    """Readable bilingual message for conversion/realtime CUDA OOM.

    Conversion memory is fully automatic: CUDA Graphs, chunk size and the
    allocator are chosen from measured free VRAM and an OOM retries once
    in low-memory mode, so the user never tunes anything by hand. If it
    still runs out, say so plainly instead of showing a raw traceback.
    """
    text = log_text or ""
    if not re.search(r"CUDA error: out of memory|CUDA out of memory|OutOfMemoryError", text, re.I):
        return None
    return {
        "errorKind": "cuda_oom",
        "currentBatchSize": None,
        "suggestedBatchSize": None,
        "messageEn": (
            "Voice conversion ran out of GPU memory (CUDA out of memory), even after the "
            "automatic low-memory retry (CUDA Graphs off, smaller audio chunks). Memory "
            "settings are detected automatically from your card's real free VRAM, so there "
            "is nothing for you to tune; close other GPU-heavy apps and try again, or use "
            "a shorter input file."),
        "messageFa": (
            "حافظه‌ی کارت گرافیک هنگام تبدیل صدا پر شد (CUDA out of memory)، حتی بعد از "
            "تلاش دوباره‌ی خودکار کم‌حافظه (CUDA Graphs خاموش و قطعه‌های صوتی کوچک‌تر). "
            "تنظیمات حافظه خودکار از VRAM آزاد واقعی کارت شما شناسایی می‌شوند و چیزی برای "
            "تنظیم‌کردن از طرف شما نیست؛ برنامه‌های سنگین گرافیکی دیگر را ببندید و دوباره "
            "تلاش کنید، یا فایل ورودی کوتاه‌تری بدهید."),
    }


def _is_cuda_oom(error):
    return bool(re.search(
        r"CUDA error: out of memory|CUDA out of memory|OutOfMemoryError",
        f"{type(error).__name__}: {error}", re.I))


def inference_memory_plan(info="measure"):
    """Fully automatic conversion-memory settings from real free VRAM.

    Real failure on an RTX 3080 (10 GiB): upstream CUDA Graphs kept about
    6 GiB in private pools and conversion died with CUDA out of memory,
    because the conversion worker never disabled graphs (training and
    realtime already did) and the default 60 s chunk is far too large
    for a 10 GiB card. The user must not tune any of this: graphs only
    stay on when there is clearly room, chunk size scales with measured
    free VRAM, and expandable segments avoid fragmentation losses.
    """
    if info == "measure":
        device = str(CONFIG.get("device") or "auto")
        index = int(device.split(":")[1]) if device.startswith("cuda:") else 0
        info = _gpu_memory_info(index)
    if not info:
        plan = {"mode": "auto", "cudaGraph": False, "lowMemory": True,
                "xPad": 2, "xQuery": 5, "xCenter": 20, "xMax": 24,
                "gpuModel": "CPU / no CUDA GPU measured",
                "vramTotalGiB": None, "vramFreeGiB": None, "source": "fallback"}
    else:
        free = float(info["vramFreeGiB"])
        if free < 6:
            chunk = (2, 5, 15, 18)
        elif free < 10:
            chunk = (3, 8, 25, 30)
        elif free < 14:
            chunk = (3, 10, 40, 45)
        elif free < 20:
            chunk = (3, 10, 50, 55)
        else:
            chunk = (3, 10, 60, 65)
        plan = {"mode": "auto", "cudaGraph": free >= 20,
                "lowMemory": free < 14,
                "xPad": chunk[0], "xQuery": chunk[1],
                "xCenter": chunk[2], "xMax": chunk[3], **info}
    graph_en = "on" if plan["cudaGraph"] else "off"
    graph_fa = "روشن" if plan["cudaGraph"] else "خاموش"
    if plan["vramFreeGiB"] is None:
        plan["messageEn"] = (
            "No CUDA GPU memory could be measured, so a safe low-memory conversion "
            f"plan is used automatically: CUDA Graphs {graph_en}, "
            f"{plan['xCenter']} s chunks. Nothing for you to tune.")
        plan["messageFa"] = (
            "حافظه‌ی کارت گرافیک CUDA قابل اندازه‌گیری نبود، پس برنامه‌ی امن کم‌حافظه‌ی "
            f"تبدیل خودکار استفاده می‌شود: CUDA Graphs {graph_fa} و قطعه‌های "
            f"{plan['xCenter']} ثانیه‌ای. چیزی برای تنظیم‌کردن از طرف شما نیست.")
    else:
        plan["messageEn"] = (
            f"Detected automatically from {plan['gpuModel']}: {plan['vramFreeGiB']:.1f} GiB "
            f"free of {plan['vramTotalGiB']:.1f} GiB VRAM, so CUDA Graphs {graph_en} and "
            f"{plan['xCenter']} s chunks were chosen to fit this card. "
            "Nothing for you to tune.")
        plan["messageFa"] = (
            f"خودکار از {plan['gpuModel']} شناسایی شد: {plan['vramFreeGiB']:.1f} گیگابایت "
            f"از {plan['vramTotalGiB']:.1f} گیگابایت VRAM آزاد است، پس CUDA Graphs {graph_fa} "
            f"و قطعه‌های {plan['xCenter']} ثانیه‌ای انتخاب شد تا روی همین کارت جا شود. "
            "چیزی برای تنظیم‌کردن از طرف شما نیست.")
    return plan


def _low_memory_plan(plan):
    """One step smaller than the automatic plan, for the OOM retry."""
    return {**plan, "cudaGraph": False, "lowMemory": True,
            "xPad": 2, "xQuery": 5,
            "xCenter": max(8, int(plan["xCenter"]) // 2),
            "xMax": max(10, int(plan["xMax"]) // 2)}


def _inference_memory_env(plan):
    """Worker environment for the automatic plan, set before torch loads."""
    alloc = os.environ.get("PYTORCH_CUDA_ALLOC_CONF", "")
    if "expandable_segments" not in alloc:
        alloc = ",".join(filter(None, [alloc, "expandable_segments:True"]))
    return {"RVC_CUDA_GRAPH": "1" if plan["cudaGraph"] else "0",
            "PYTORCH_CUDA_ALLOC_CONF": alloc}


def _apply_inference_memory_env(plan):
    os.environ.update(_inference_memory_env(plan))
    return plan


def _release_cuda_cache():
    try:
        import gc
        gc.collect()
        import torch
        if torch.cuda.is_available():
            torch.cuda.empty_cache()
    except Exception:
        pass


def _readable_task_log_tail(log_text, messages):
    """Log tail for the UI without the raw traceback of a translated error."""
    if not messages:
        return (log_text or "")[-4000:]
    kept = []
    skipping = False
    for line in (log_text or "").splitlines():
        if line.startswith("Traceback (most recent call last)"):
            skipping = True
            continue
        if skipping:
            if line.startswith(("RuntimeError:", "torch.", "CUDA kernel errors",
                                 "For debugging", "Compile with")):
                continue
            if line.startswith((" ", "\t")) or re.match(r"^\s*\^+\s*$", line):
                continue
            skipping = False
        kept.append(line)
    return "\n".join(kept)[-4000:]



def _popen(command, log_handle, extra_env=None):
    environment = pin_heavy_paths_to_chosen_folder(os.environ.copy())
    environment.update(extra_env or {})
    environment["PYTHONPATH"] = os.pathsep.join(filter(None, [str(ENGINE_DIR), environment.get("PYTHONPATH")]))
    # SAFEPATH keeps the script's folder off sys.path: train/train.py would shadow the `train` package.
    environment.update({"PYTHONSAFEPATH": "1", "PYTHONUTF8": "1", "PYTHONUNBUFFERED": "1"})
    kwargs = {"start_new_session": True} if os.name != "nt" else {"creationflags": subprocess.CREATE_NEW_PROCESS_GROUP}
    return subprocess.Popen(
        command, cwd=str(ENGINE_DIR), env=environment, stdin=subprocess.DEVNULL,
        stdout=log_handle, stderr=subprocess.STDOUT, shell=False, **kwargs,
    )


def _run_task(key, task):
    process = task["process"]
    log_handle = task["log"]
    return_code = None
    state = "failed"
    try:
        for index, command in enumerate(task["commands"]):
            stages = task.get("stages") or []
            if index < len(stages):
                log_handle.write(f"\n[stage {index + 1}/{len(task['commands'])} {stages[index]}]\n".encode())
                log_handle.flush()
            if index:
                with TASKS_LOCK:
                    if task["cancelled"]:
                        break
                    process = _popen(command, log_handle, task["env"])
                    task["process"] = process
            log_handle.write(f"\n$ {command!r}\n".encode())
            log_handle.flush()
            return_code = process.wait()
            if task["cancelled"]:
                log_handle.write(b"\nTask cancelled.\n")
                break
            if return_code:
                log_handle.write(f"\nProcess failed with exit code {return_code}.\n".encode())
                break
        else:
            state = "succeeded"
    except Exception as error:
        log_handle.write(f"\nAdapter task error: {type(error).__name__}: {error}\n".encode())
    finally:
        output = _log_tail(task["logPath"])
        # train.py exits 0 even when its worker process crashed.
        if key.startswith("train:") and state == "succeeded" and "Traceback (most recent call last)" in output:
            state = "failed"
        task_messages = {}
        if not task["cancelled"] and (
                key.startswith("train:")
                or key in {"inference.single", "inference.batch", "realtime"}):
            metadata = task.get("metadata") or {}
            if key.startswith("train:"):
                task_messages = (
                    _cuda_oom_messages(output, metadata.get("batchSize"))
                    or _zero_preprocess_success_messages(output) or {}
                )
            else:
                task_messages = _conversion_oom_messages(output) or {}
            if task_messages:
                state = "failed"
                if task_messages["messageEn"] not in output:
                    log_handle.write(
                        f"\n{task_messages['messageEn']}\n{task_messages['messageFa']}\n".encode())
                    log_handle.flush()
                    output = _log_tail(task["logPath"])
        outputs = []
        if state == "succeeded" and not task["cancelled"] and task.get("onComplete"):
            try:
                outputs = task["onComplete"]() or []
                log_handle.write(f"\nOutputs synced: {outputs!r}\n".encode())
            except Exception as error:
                state = "failed"
                log_handle.write(
                    f"\nOutput sync failed: {type(error).__name__}: {error}\n".encode())
            output = _log_tail(task["logPath"])
        log_handle.close()
        with TASKS_LOCK:
            if TASKS.get(key) is task:
                TASKS.pop(key, None)
                TASK_RESULTS[key] = {
                    "state": "cancelled" if task["cancelled"] else state, "exitCode": return_code,
                    "logPath": str(task["logPath"]),
                    "logTail": _readable_task_log_tail(output, task_messages),
                    "outputs": outputs,
                    "progress": _task_progress(output),
                    "result": _task_result(output),
                    "messageEn": task_messages.get("messageEn", ""),
                    "messageFa": task_messages.get("messageFa", ""),
                    "errorKind": task_messages.get("errorKind", ""),
                    "currentBatchSize": task_messages.get("currentBatchSize"),
                    "suggestedBatchSize": task_messages.get("suggestedBatchSize"),
                    "trainingMemory": (task.get("metadata") or {}).get("trainingMemory"),
                }


def _log_tail(path, limit=64 * 1024):
    try:
        with Path(path).open("rb") as handle:
            end = handle.seek(0, os.SEEK_END)
            handle.seek(max(0, end - limit))
            return handle.read().decode("utf-8", "replace")
    except OSError:
        return ""


def _task_result(log_text):
    """Last RESULT {json} line a worker printed, or None."""
    result = None
    for line in (log_text or "").splitlines():
        if line.startswith("RESULT "):
            try:
                result = json.loads(line[7:])
            except ValueError:
                pass
    return result


def _task_progress(log_text):
    """Real progress parsed from the task log, never simulated.

    Stage markers come from launch_task/one-click worker, epoch lines
    from upstream train.py (Chinese i18n keys, English fallback), and
    PROGRESS {json} lines from the adapter's own workers.
    """
    progress = {"stageIndex": None, "stageCount": None, "stageLabel": "",
                "epoch": None, "epochPercent": None, "percent": None, "detail": ""}
    for line in (log_text or "").splitlines():
        stage = re.match(r"\[stage (\d+)/(\d+) ([^\]]+)\]", line.strip())
        if stage:
            progress.update({"stageIndex": int(stage.group(1)),
                             "stageCount": int(stage.group(2)),
                             "stageLabel": stage.group(3)})
            continue
        epoch = re.search(r"(?:训练轮次|Training epoch|Epoch)[:：]?\s*(\d+)\s*\[(\d+(?:\.\d+)?)%\]", line)
        if epoch:
            progress.update({"epoch": int(epoch.group(1)),
                             "epochPercent": float(epoch.group(2))})
            continue
        done = re.search(r"====>\s*(?:轮次|Epoch)[:：]?\s*(\d+)", line)
        if done:
            progress.update({"epoch": int(done.group(1)), "epochPercent": 100.0})
            continue
        if line.startswith("PROGRESS "):
            try:
                data = json.loads(line[9:])
            except ValueError:
                continue
            if isinstance(data, dict):
                for key in ("percent", "detail", "epoch", "epochPercent",
                            "stageLabel", "current", "total", "results"):
                    if key in data:
                        progress[key] = data[key]
    if progress["stageCount"]:
        base = (progress["stageIndex"] - 1) / progress["stageCount"] * 100
        within = progress["percent"] if progress["percent"] is not None else 0
        progress["overallPercent"] = round(base + within / progress["stageCount"], 1)
    return progress


def launch_task(key, commands, log_path, extra_env=None, on_complete=None, stages=None, metadata=None):
    if not commands or any(not isinstance(command, list) for command in commands):
        raise ValueError("commands must be a non-empty list of argv lists")
    # The engine scripts append to preprocess.log etc. themselves, so the captured output needs its own file.
    log_path = log_path.with_name(f"{log_path.stem}.console.log")
    log_path.parent.mkdir(parents=True, exist_ok=True)
    with TASKS_LOCK:
        if key in TASKS:
            raise HTTPException(409, f"Task already running: {key}")
        log_handle = log_path.open("wb")
        try:
            process = _popen(commands[0], log_handle, extra_env)
        except Exception:
            log_handle.close()
            raise
        task = {
            "process": process, "commands": commands, "log": log_handle,
            "cancelled": False, "env": extra_env, "logPath": log_path,
            "onComplete": on_complete, "stages": stages or [],
            "metadata": metadata or {},
        }
        TASKS[key] = task
        thread = threading.Thread(target=_run_task, args=(key, task), daemon=True, name=f"rvc-{key}")
        task["thread"] = thread
        thread.start()
    return {"taskId": key, "processId": process.pid, "status": "running", "logPath": str(log_path)}


@app.get("/api/tasks")
def task_list():
    with TASKS_LOCK:
        tasks = dict(TASK_RESULTS)
        for key, task in TASKS.items():
            log_text = _log_tail(task["logPath"])
            tasks[key] = {
                "state": "running", "exitCode": None, "logPath": str(task["logPath"]),
                "logTail": log_text[-4000:], "outputs": [],
                "progress": _task_progress(log_text),
                "result": _task_result(log_text),
            }
    return envelope("tasks.list", "Background task states", {"tasks": tasks})


def stop_task(key):
    with TASKS_LOCK:
        task = TASKS.get(key)
        if not task:
            raise HTTPException(404, f"No running task: {key}")
        task["cancelled"] = True
        process = task["process"]
    stopped = _kill_tree(process)
    return {"taskId": key, "stopped": stopped, "status": "cancelling"}


def cleanup_tasks():
    with TASKS_LOCK:
        items = list(TASKS.items())
    for key, task in items:
        task["cancelled"] = True
        _kill_tree(task["process"])
    module = sys.modules.get("tools.pymss_webui")
    if module:
        module.stop_pymss_separation()
    with DOWNLOADS_LOCK:
        for event in DOWNLOADS.values():
            event.set()


app.add_event_handler("shutdown", cleanup_tasks)


INFERENCE_LOCK = threading.Lock()


# The pinned runtime recipe is the torch 2.4.1 family (see
# MODULE_DEPENDENCIES); other versions are not what this app installs or
# verifies, so they are honestly reported as unsupported.
SUPPORTED_TORCH_SPEC = "==2.4.1"


def torch_import_version_is_supported(version=None):
    """True only when an importable torch of the supported version exists.

    With no argument the installed torch is imported; a missing or broken
    torch is "not supported" (False), never silently OK — callers use this
    to decide whether torch-dependent paths can run at all.
    """
    if version is None:
        try:
            import torch
        except Exception:
            return False
        version = getattr(torch, "__version__", "")
    return _spec_satisfied(str(version), SUPPORTED_TORCH_SPEC)


def _torch_load(path):
    import torch
    try:
        return torch.load(str(path), map_location="cpu", weights_only=True)
    except TypeError:
        return torch.load(str(path), map_location="cpu")


def _apply_runtime_config(config):
    config.x_pad, config.x_query = CONFIG["xPad"], CONFIG["xQuery"]
    config.x_center, config.x_max = CONFIG["xCenter"], CONFIG["xMax"]
    if CONFIG["device"] != "auto":
        config.device = CONFIG["device"]
        config.is_half = CONFIG["isHalf"] and CONFIG["device"].startswith("cuda")
        if CONFIG["device"] == "dml":
            import torch_directml
            config.device = torch_directml.device(torch_directml.default_device())
    else:
        config.is_half = bool(config.is_half and CONFIG["isHalf"])
    return config


def _configure_vc(plan=None):
    from infer.cli import create_config
    config = _apply_runtime_config(create_config())
    if plan is not None:
        # Automatic memory plan wins over the stored chunk settings:
        # the user never tunes chunk size to fit their VRAM.
        config.x_pad, config.x_query = plan["xPad"], plan["xQuery"]
        config.x_center, config.x_max = plan["xCenter"], plan["xMax"]
    from infer.vc.modules import VC
    return VC(config)


def _prepare_vc(params, plan=None):
    model_path = existing_file(params["modelPath"], ".pth", CONFIG["weightRoot"])
    from infer.cli import load_model_metadata, resolve_index, select_speaker
    speaker_count, speakers = load_model_metadata(model_path)
    speaker_id = select_speaker(speaker_count, speakers, params["speakerId"])
    os.environ["weight_root"] = str(model_path.parent)
    if "autoMatchIndex" in params and not params["autoMatchIndex"] and params["indexRate"] and not params["indexPath"]:
        raise HTTPException(400, "indexPath is required when autoMatchIndex=false and indexRate is non-zero")
    explicit_index = params["indexPath"]  # empty means auto-match
    try:
        index_path = resolve_index(explicit_index, model_path.name, speaker_id, params["indexRate"])
    except FileNotFoundError:
        if explicit_index:
            raise
        index_path = ""  # nothing to auto-match: convert without retrieval
    vc = _configure_vc(plan)
    vc.get_vc(model_path.name)
    return vc, speaker_id, index_path


def _model_uses_f0(model_path):
    """True when the checkpoint carries a pitch embedding (F0 model).

    Mirrors upstream has_pitch_embedding (any key ending
    enc_p.emb_pitch.weight) by scanning the checkpoint zip's pickle
    index — no torch import, so the dependency gate can run before the
    engine loads. Anything unreadable counts as F0: requiring AstraF0
    for a model that turns out not to need it is recoverable, starting
    an F0 conversion without astraf0.pt is a mid-run crash.
    """
    try:
        with zipfile.ZipFile(model_path) as bundle:
            pickles = [name for name in bundle.namelist() if name.endswith("data.pkl")]
            if not pickles:
                return True
            return b"enc_p.emb_pitch.weight" in bundle.read(pickles[0])
    except (OSError, zipfile.BadZipFile, KeyError, RuntimeError):
        return True


def _astraf0_dependencies(model_path_value):
    """[astraf0-weights] when the selected model needs pitch extraction."""
    try:
        model_path = existing_file(model_path_value, ".pth", CONFIG["weightRoot"])
    except HTTPException:
        return [ASTRAF0_DEPENDENCY_ID]
    return [ASTRAF0_DEPENDENCY_ID] if _model_uses_f0(model_path) else []


def _convert_one(vc, speaker_id, index_path, params, input_path, output_path):
    from infer.cli import write_audio
    # Upstream vc_single has no f0_method argument anymore: AstraF0 is
    # the only pitch extractor, loaded lazily by the pipeline.
    status, result = vc.vc_single(
        speaker_id, str(input_path), params["f0UpKey"], index_path,
        params["indexRate"], params["resampleSr"], params["rmsMixRate"], params["protect"],
    )
    if not result or result[0] is None or result[1] is None:
        raise RuntimeError(status or "RVC inference failed without a result")
    write_audio(output_path, result[1], result[0], params["outputFormat"])
    if not output_path.is_file() or output_path.stat().st_size == 0:
        raise RuntimeError("RVC did not produce a non-empty output file")
    return status


def single_conversion(params):
    validate_inference(params)
    require_dependencies("voice conversion", _inference_dependencies(params))
    input_path = existing_file(params["inputAudioPath"])
    if input_path.suffix.lower() not in AUDIO_EXTENSIONS:
        raise HTTPException(415, "Unsupported input audio extension")
    ensure_dirs()
    stem = re.sub(r"[^A-Za-z0-9_.-]+", "_", input_path.stem)[:60] or "audio"
    output_dir_value = str(params.get("outputDir") or "").strip()
    if output_dir_value:
        output_dir = Path(output_dir_value).expanduser()
        output_dir = (ENGINE_DIR / output_dir).resolve() if not output_dir.is_absolute() else output_dir.resolve()
        output_dir.mkdir(parents=True, exist_ok=True)
        output_path = output_dir / f"{stem}_rvc.{params['outputFormat']}"
        if output_path.exists():
            output_path = output_dir / f"{stem}_rvc_{uuid.uuid4().hex[:8]}.{params['outputFormat']}"
    else:
        output_path = DATA_DIR / "outputs" / f"{stem}_rvc_{datetime.now(timezone.utc):%Y%m%dT%H%M%S}_{uuid.uuid4().hex[:8]}.{params['outputFormat']}"
    plan = _apply_inference_memory_env(inference_memory_plan())
    print(plan["messageEn"], flush=True)
    print("PROGRESS " + json.dumps({"percent": 10, "detail": "loading model"}), flush=True)
    with INFERENCE_LOCK:
        try:
            vc, speaker_id, index_path = _prepare_vc(params, plan)
            print("PROGRESS " + json.dumps({"percent": 40, "detail": "converting"}), flush=True)
            status = _convert_one(vc, speaker_id, index_path, params, input_path, output_path)
        except Exception as error:
            if not _is_cuda_oom(error):
                raise
            # Automatic low-memory retry: graphs off, half-size chunks.
            # The user changes nothing.
            print("CUDA out of memory; retrying automatically in low-memory mode "
                  "(CUDA Graphs off, smaller chunks).", flush=True)
            _release_cuda_cache()
            plan = _apply_inference_memory_env(_low_memory_plan(plan))
            try:
                vc, speaker_id, index_path = _prepare_vc(params, plan)
                status = _convert_one(vc, speaker_id, index_path, params, input_path, output_path)
            except Exception as retry_error:
                if _is_cuda_oom(retry_error):
                    messages = _conversion_oom_messages(str(retry_error))
                    raise RuntimeError(
                        messages["messageEn"] + " " + messages["messageFa"]) from None
                raise
    print("PROGRESS " + json.dumps({"percent": 100, "detail": "done"}), flush=True)
    return {"outputPath": str(output_path), "indexPath": index_path, "speakerId": speaker_id, "engineStatus": status, "inferenceMemory": plan}


def single_worker(request_path):
    with Path(request_path).open(encoding="utf-8") as handle:
        params = json.load(handle)
    parse_body(VOICE_SCHEMA, params)
    result = single_conversion(params)
    print("RESULT " + json.dumps(result), flush=True)
    return 0


def _batch_inputs(input_dir, recursive):
    """Audio files under input_dir, relative paths preserved when recursive."""
    candidates = input_dir.rglob("*") if recursive else input_dir.iterdir()
    return sorted(
        path for path in candidates
        if path.is_file() and path.suffix.lower() in AUDIO_EXTENSIONS
        and not path.is_symlink()
    )


def batch_worker(request_path):
    with Path(request_path).open(encoding="utf-8") as handle:
        params = json.load(handle)
    parse_body(BATCH_SCHEMA, params)
    validate_inference(params)
    input_dir = existing_dir(params["inputDir"])
    output_dir = Path(params["outputDir"]).expanduser()
    output_dir = (ENGINE_DIR / output_dir).resolve() if not output_dir.is_absolute() else output_dir.resolve()
    if output_dir == input_dir or input_dir in output_dir.parents and params.get("recursive"):
        raise ValueError("outputDir must differ from inputDir (and not nest inside it when recursive) to protect source audio")
    inputs = _batch_inputs(input_dir, bool(params.get("recursive")))
    if not inputs:
        raise ValueError("No supported audio files found in inputDir")
    output_dir.mkdir(parents=True, exist_ok=True)
    plan = _apply_inference_memory_env(inference_memory_plan())
    print(plan["messageEn"], flush=True)
    vc, speaker_id, index_path = _prepare_vc(params, plan)
    results = []
    for position, input_path in enumerate(inputs, 1):
        relative = input_path.relative_to(input_dir)
        target_dir = output_dir / relative.parent
        target_dir.mkdir(parents=True, exist_ok=True)
        output_path = target_dir / f"{input_path.stem}_rvc.{params['outputFormat']}"
        if output_path.exists():
            output_path = target_dir / f"{input_path.stem}_rvc_{uuid.uuid4().hex[:8]}.{params['outputFormat']}"
        entry = {"input": str(input_path), "relativePath": str(relative),
                 "output": str(output_path), "ok": False, "error": ""}
        try:
            try:
                status = _convert_one(vc, speaker_id, index_path, params, input_path, output_path)
            except Exception as error:
                if not _is_cuda_oom(error):
                    raise
                print("CUDA out of memory; retrying automatically in low-memory mode "
                      "(CUDA Graphs off, smaller chunks).", flush=True)
                _release_cuda_cache()
                plan = _apply_inference_memory_env(_low_memory_plan(plan))
                vc, speaker_id, index_path = _prepare_vc(params, plan)
                status = _convert_one(vc, speaker_id, index_path, params, input_path, output_path)
            entry.update({"ok": True, "engineStatus": status})
            print(f"OK {input_path} -> {output_path}\n{status}", flush=True)
        except Exception as error:
            if _is_cuda_oom(error):
                messages = _conversion_oom_messages(str(error))
                entry["error"] = messages["messageEn"] + " " + messages["messageFa"]
            else:
                entry["error"] = f"{type(error).__name__}: {error}"
            print(f"FAILED {input_path}: {entry['error']}", flush=True)
        results.append(entry)
        print("PROGRESS " + json.dumps({
            "percent": round(position / len(inputs) * 100, 1),
            "current": position, "total": len(inputs),
            "detail": str(relative), "results": results,
        }), flush=True)
    succeeded = sum(1 for entry in results if entry["ok"])
    summary = {"processed": len(inputs), "succeeded": succeeded,
               "failed": len(inputs) - succeeded, "results": results,
               "outputs": [entry["output"] for entry in results if entry["ok"]]}
    print("RESULT " + json.dumps(summary), flush=True)
    if summary["failed"]:
        raise RuntimeError(f"Batch failed for {summary['failed']} file(s)")
    return 0


@app.post("/api/inference/convert")
def inference_convert(body: dict):
    params = parse_body(VOICE_SCHEMA, body)
    validate_inference(params)
    require_dependencies("voice conversion", _inference_dependencies(params))
    ensure_dirs()
    task_suffix = uuid.uuid4().hex
    request_path = DATA_DIR / "tasks" / f"single-{task_suffix}.json"
    request_path.write_text(json.dumps(params), encoding="utf-8")
    log_path = DATA_DIR / "logs" / f"inference-single-{task_suffix}.log"
    payload = launch_task(
        "inference.single",
        [[sys.executable, str(Path(__file__).resolve()), "--single-worker", str(request_path)]],
        log_path, {"RVC_WORKER": "1", **_inference_memory_env(inference_memory_plan())},
        stages=["convert"],
    )
    return envelope("inference.single", "Voice conversion started; progress and result arrive via /api/tasks", payload)


@app.post("/api/inference/convert/cancel")
def inference_convert_cancel(body: dict):
    parse_body({}, body)
    return envelope("inference.single.cancel", "Conversion process tree cancellation requested", stop_task("inference.single"))


@app.post("/api/inference/batch")
def inference_batch(body: dict):
    params = parse_body(BATCH_SCHEMA, body)
    validate_inference(params)
    input_dir = existing_dir(params["inputDir"])
    output_dir = Path(params["outputDir"]).expanduser()
    output_dir = (ENGINE_DIR / output_dir).resolve() if not output_dir.is_absolute() else output_dir.resolve()
    if output_dir == input_dir:
        raise HTTPException(400, "outputDir must differ from inputDir")
    require_dependencies("batch voice conversion", _inference_dependencies(params))
    ensure_dirs()
    task_suffix = uuid.uuid4().hex
    request_path = DATA_DIR / "tasks" / f"batch-{task_suffix}.json"
    request_path.write_text(json.dumps(params), encoding="utf-8")
    log_path = DATA_DIR / "logs" / f"inference-batch-{task_suffix}.log"
    payload = launch_task(
        "inference.batch", [[sys.executable, str(Path(__file__).resolve()), "--batch-worker", str(request_path)]],
        log_path, {"RVC_WORKER": "1", **_inference_memory_env(inference_memory_plan())},
        stages=["batch-convert"],
    )
    payload.update({"inputDir": str(input_dir), "outputDir": str(output_dir), "requestPath": str(request_path)})
    return envelope("inference.batch", "Batch conversion started; completion is recorded in logPath", payload)


@app.post("/api/inference/batch/cancel")
def inference_batch_cancel(body: dict):
    parse_body({}, body)
    return envelope("inference.batch.cancel", "Batch process tree cancellation requested", stop_task("inference.batch"))


REALTIME_WORKER = Path(__file__).resolve().parent / "realtime_worker.py"
REALTIME_STATUS_PATH = DATA_DIR / "tasks" / "realtime-status.json"


def validate_realtime(params):
    if not 0 <= params["speakerId"] <= 109:
        raise HTTPException(400, "speakerId must be 0..109")
    if params["sampleRate"] not in (40000, 48000):
        raise HTTPException(400, "sampleRate must be 40000 (model native) or 48000 (device sync)")
    if not -60 <= params["thresholdDb"] <= 0:
        raise HTTPException(400, "thresholdDb must be between -60 and 0")
    if not 0.05 <= params["blockTime"] <= 1.5:
        raise HTTPException(400, "blockTime must be between 0.05 and 1.5 seconds")
    if not 0.01 <= params["crossfadeLength"] <= 0.15:
        raise HTTPException(400, "crossfadeLength must be between 0.01 and 0.15 seconds")
    if not 0.05 <= params["extraTime"] <= 5.0:
        raise HTTPException(400, "extraTime must be between 0.05 and 5 seconds")
    if not 0 <= params["indexRate"] <= 1:
        raise HTTPException(400, "indexRate must be between 0 and 1")
    if not 0 <= params["rmsMixRate"] <= 1:
        raise HTTPException(400, "rmsMixRate must be between 0 and 1")
    if not 1 <= params["cpuThreads"] <= 64:
        raise HTTPException(400, "cpuThreads must be between 1 and 64")
    if not -2 <= params["formantShift"] <= 2:
        raise HTTPException(400, "formantShift must be between -2 and 2")
    if not -24 <= params["pitch"] <= 24:
        raise HTTPException(400, "pitch must be between -24 and 24 semitones")


def _realtime_audio_snapshot(host_api=""):
    """Enumerate PortAudio devices; honest errors when audio is unavailable."""
    try:
        import sounddevice as sd
    except ImportError:
        raise HTTPException(409, "Real-time audio needs the sounddevice-portaudio dependency (System & Dependencies panel); install it and restart the backend")
    try:
        hostapis = sd.query_hostapis()
        devices = sd.query_devices()
    except Exception as error:
        raise HTTPException(409, f"PortAudio could not enumerate audio devices: {error}")
    for hostapi in hostapis:
        for device_index in hostapi["devices"]:
            devices[device_index]["hostapi_name"] = hostapi["name"]
    host_api_names = [hostapi["name"] for hostapi in hostapis]
    selected = host_api if host_api in host_api_names else (host_api_names[0] if host_api_names else "")

    def entries(channel_key):
        return [
            {
                "name": entry["name"],
                "index": int(entry.get("index", -1)),
                "defaultSamplerate": int(entry["default_samplerate"]),
                "maxChannels": int(entry[channel_key]),
            }
            for entry in devices
            if entry[channel_key] > 0 and entry["hostapi_name"] == selected
        ]

    def name_at(device_index):
        if isinstance(device_index, int) and 0 <= device_index < len(devices):
            return devices[device_index]["name"]
        return ""

    default_input, default_output = sd.default.device
    if selected:
        chosen = hostapis[host_api_names.index(selected)]
        default_input = chosen.get("default_input_device", default_input)
        default_output = chosen.get("default_output_device", default_output)
    return {
        "hostApis": host_api_names,
        "selectedHostApi": selected,
        "inputDevices": entries("max_input_channels"),
        "outputDevices": entries("max_output_channels"),
        "defaultInput": name_at(default_input),
        "defaultOutput": name_at(default_output),
    }


@app.get("/api/realtime/devices")
def realtime_devices(hostApi: str = ""):
    snapshot = _realtime_audio_snapshot(hostApi)
    return envelope("realtime.devices", "Audio devices enumerated via PortAudio", snapshot)


@app.post("/api/realtime/start")
def realtime_start(body: dict):
    params = parse_body(REALTIME_SCHEMA, body)
    validate_realtime(params)
    required = ["pytorch-core", "fairseq-core", "hubert-base", "librosa-soundfile", "sounddevice-portaudio"]
    required += _astraf0_dependencies(params["modelPath"])
    if params["indexRate"]:
        required.append("faiss-index")
    require_dependencies("real-time conversion", required)
    if not REALTIME_WORKER.is_file():
        raise HTTPException(500, f"Real-time worker not found: {REALTIME_WORKER}")
    snapshot = _realtime_audio_snapshot(params["hostApi"])
    if params["inputDevice"] not in {entry["name"] for entry in snapshot["inputDevices"]}:
        raise HTTPException(400, f"Unknown input device for host API {snapshot['selectedHostApi']}: {params['inputDevice']}")
    if params["outputDevice"] not in {entry["name"] for entry in snapshot["outputDevices"]}:
        raise HTTPException(400, f"Unknown output device for host API {snapshot['selectedHostApi']}: {params['outputDevice']}")
    model_path = existing_file(params["modelPath"], ".pth", CONFIG["weightRoot"])
    summary = _checkpoint_summary(model_path)
    declared = [item["id"] for item in summary["speakerInfo"]
                if isinstance(item, dict) and "id" in item]
    rows = summary["shapes"].get("emb_g.weight", (0,))[0]
    if declared and params["speakerId"] not in declared:
        raise HTTPException(
            400, f"Speaker {params['speakerId']} is not declared by this model; "
                 f"available speaker ids: {declared}")
    if rows and params["speakerId"] >= rows:
        raise HTTPException(
            400, f"Speaker {params['speakerId']} is outside this model's "
                 f"speaker embedding ({rows} rows)")
    index_path = ""
    if params["indexPath"]:
        index_path = str(existing_file(params["indexPath"], ".index", CONFIG["indexRoot"]))
    request = {
        "engineDir": str(ENGINE_DIR),
        "dataDir": str(DATA_DIR),
        "device": CONFIG["device"],
        "isHalf": bool(CONFIG["isHalf"]),
        "modelPath": str(model_path),
        "indexPath": index_path,
    }
    request.update({key: value for key, value in params.items() if key not in {"modelPath", "indexPath"}})
    ensure_dirs()
    request["controlPath"] = str(DATA_DIR / "tasks" / "realtime-control.json")
    request["recordPath"] = (
        str(DATA_DIR / "outputs" / f"realtime_{datetime.now(timezone.utc):%Y%m%dT%H%M%S}.wav")
        if params.get("recordOutput") else "")
    request["hostApi"] = snapshot["selectedHostApi"]
    if not index_path:
        request["indexRate"] = 0  # the engine cannot load a model with a rate but no index
    ensure_dirs()
    task_suffix = uuid.uuid4().hex
    request_path = DATA_DIR / "tasks" / f"realtime-{task_suffix}.json"
    request_path.write_text(json.dumps(request), encoding="utf-8")
    log_path = DATA_DIR / "logs" / f"realtime-{task_suffix}.log"
    payload = launch_task(
        "realtime", [[sys.executable, str(REALTIME_WORKER), str(request_path)]],
        log_path, {"RVC_WORKER": "1", "RVC_CUDA_GRAPH": "0",
                   **_inference_memory_env(_low_memory_plan(inference_memory_plan()))},
    )
    # Only drop the previous session's status once the new worker is launched,
    # so a rejected 409 (session already running) keeps the old status intact.
    if REALTIME_STATUS_PATH.is_file():
        REALTIME_STATUS_PATH.unlink()
    payload.update({"logPath": str(log_path), "hostApi": snapshot["selectedHostApi"],
                    "recordPath": request["recordPath"]})
    return envelope("realtime.start", "Real-time stream worker launched; live state and inference timing arrive from /api/realtime/status", payload)


@app.post("/api/realtime/stop")
def realtime_stop(body: dict):
    parse_body({}, body)
    payload = stop_task("realtime")
    return envelope("realtime.stop", "Real-time stream cancellation requested", payload)


REALTIME_LIVE_SCHEMA = {
    "pitch": int, "formantShift": (int, float), "indexRate": (int, float),
    "thresholdDb": (int, float), "rmsMixRate": (int, float),
    "inputNoiseReduce": bool, "outputNoiseReduce": bool,
}


@app.post("/api/realtime/params")
def realtime_params(body: dict):
    """Live parameter change while streaming.

    The worker polls the control file and applies pitch/formant/index
    rate through the engine's own change_* methods and the gate/mix/
    noise toggles in its callback. Block/extra/crossfade timing and
    the model/speaker need a restart and are not accepted here.
    """
    params = parse_body(REALTIME_LIVE_SCHEMA, body)
    probe = {"speakerId": 0, "sampleRate": 40000, "blockTime": 0.25,
             "crossfadeLength": 0.05, "extraTime": 1.0, "cpuThreads": 4, **params}
    validate_realtime(probe)
    with TASKS_LOCK:
        running = "realtime" in TASKS
    if not running:
        raise HTTPException(409, "No real-time session is running")
    ensure_dirs()
    control_path = DATA_DIR / "tasks" / "realtime-control.json"
    temporary = control_path.with_suffix(".tmp")
    temporary.write_text(json.dumps(params), encoding="utf-8")
    os.replace(temporary, control_path)
    return envelope("realtime.params", "Live parameters sent to the real-time worker", params)


@app.get("/api/realtime/status")
def realtime_status():
    with TASKS_LOCK:
        running = "realtime" in TASKS
    payload = {
        "running": running, "state": "idle", "inferenceMs": None,
        "blocks": 0, "updatedAt": None, "error": None, "samplerate": None,
        "blockMs": None, "extraMs": None, "crossfadeMs": None,
        "estimatedLatencyMs": None, "recordPath": "", "speakerId": None,
        "liveParams": None,
    }
    if REALTIME_STATUS_PATH.is_file():
        try:
            saved = json.loads(REALTIME_STATUS_PATH.read_text(encoding="utf-8"))
            if type(saved) is dict:
                for key in payload:
                    if key != "running" and key in saved:
                        payload[key] = saved[key]
        except (OSError, ValueError):
            pass
    last = TASK_RESULTS.get("realtime")
    if not running and not payload["error"] and last and last["state"] == "failed":
        # The worker died before it could write its own status.
        lines = last["logTail"].strip().splitlines()
        payload.update({"state": "error", "error": lines[-1] if lines else "Real-time worker exited"})
    return envelope("realtime.status", "Real-time session status", payload)


DEPENDENCY_DISPLAY_NAMES = {
    "pytorch-core": "PyTorch Core", "fairseq-core": "Transformers (HuBERT loader)",
    "hubert-base": "HuBERT Base weights", "astraf0-weights": "AstraF0 pitch weights (astraf0.pt)",
    "faiss-index": "Faiss",
    "training-toolkit": "TensorBoard, SciPy, scikit-learn & Matplotlib",
    "librosa-soundfile": "Librosa & SoundFile",
    "sounddevice-portaudio": "SoundDevice / PortAudio",
    "uvr5-weights-pack": "PyMSS separation weights",
    "pretrained-all": "All pretrained variants (v1/v2, F0/no-F0)",
    "onnx-export": "ONNX Export (onnx)",
    "cuda-pytorch-wheel": "CUDA PyTorch wheel",
    "directml-runtime": "DirectML runtime",
}


def _inference_dependencies(params):
    """Heavy modules/weights conversion imports, checked before any work.

    An F0 model runs AstraF0 pitch extraction, so astraf0.pt is gated
    here; a no-F0 model never touches it and is not blocked on it.
    """
    required = ["pytorch-core", "fairseq-core", "hubert-base", "librosa-soundfile"]
    required += _astraf0_dependencies(params["modelPath"])
    if params["indexRate"]:
        required.append("faiss-index")
    return required


def require_dependencies(stage, dependency_ids):
    """Fail before launch with a readable message, not an engine traceback.

    Presence check only (load=False), the same truth the dependencies page
    shows; importing here would lock DLLs against a later pip install.
    """
    missing = []
    for dependency_id in dependency_ids:
        try:
            verify_dependency(dependency_id, load=False)
        except Exception as error:
            name = DEPENDENCY_DISPLAY_NAMES.get(dependency_id, dependency_id)
            missing.append(f"'{name}' ({dependency_id}): {error}")
    if missing:
        detail = (
            f"Cannot start {stage}: missing dependencies — " + "; ".join(missing)
            + ". Install them from System & Dependencies, then try again."
        )
        LOGGER.warning("Dependency gate blocked %s: %s", stage, detail)
        raise HTTPException(409, detail)


# --- Clone-voice path -------------------------------------------------------
# A downloaded voice model is an inference checkpoint (weight/config/f0/
# version/sr); upstream train/train.py loads a training checkpoint and reads
# torch.load(path)["model"] with a strict state dict. The helpers below adapt
# the downloaded generator onto the official pretrained generator template of
# the same version/rate/F0 (which also restores layers inference weights drop,
# such as enc_q), validate everything before training starts, and pair the
# official discriminator because downloaded models do not carry one.

RESUME_CONFIRMATION_MARKER = "RESUME_CONFIRMATION_REQUIRED"
_BROWSER_RECORDING_EXTENSIONS = {".webm", ".opus", ".ogg", ".m4a", ".mp3"}


def _ffmpeg_executable():
    configured = str(CONFIG.get("ffmpegBinaryPath") or "ffmpeg")
    candidate = Path(configured).expanduser()
    if candidate.is_file():
        return str(candidate)
    bundled = DATA_DIR / "bin" / ("ffmpeg.exe" if os.name == "nt" else "ffmpeg")
    if bundled.is_file():
        return str(bundled)
    return shutil.which(configured) or shutil.which("ffmpeg")


def _convert_audio_to_wav(source, target):
    """Convert one recording to mono PCM wav with the app's ffmpeg."""
    source, target = Path(source), Path(target)
    ffmpeg = _ffmpeg_executable()
    if not ffmpeg:
        raise HTTPException(
            409,
            f"Cannot convert {source.name} to WAV: FFmpeg is not installed. "
            "Install 'FFmpeg / FFprobe' from System & Dependencies, then try again.",
        )
    target.parent.mkdir(parents=True, exist_ok=True)
    result = subprocess.run(
        [ffmpeg, "-y", "-i", str(source), "-ac", "1", "-ar", "48000",
         "-c:a", "pcm_s16le", str(target)],
        capture_output=True, text=True, timeout=600, check=False,
    )
    if result.returncode or not target.is_file() or not target.stat().st_size:
        target.unlink(missing_ok=True)
        tail = (result.stderr or result.stdout or "").strip()[-500:]
        raise HTTPException(
            409,
            f"FFmpeg could not convert {source.name} to WAV for training. {tail}",
        )
    return target


def _prepare_trainset_for_preprocess(trainset, exp_name):
    """Browser recordings (webm/opus/...) become wav before preprocess.

    Upstream preprocess is never assumed to read browser formats: when any
    are present the whole top-level dataset is staged as wav under the
    experiment folder and that staging folder is what preprocess receives.
    """
    trainset = Path(trainset)
    audio = [path for path in sorted(trainset.iterdir())
             if path.is_file() and path.suffix.lower() in RECORDING_EXTENSIONS]
    if not any(path.suffix.lower() in _BROWSER_RECORDING_EXTENSIONS for path in audio):
        return trainset
    staging = ENGINE_DIR / "logs" / exp_name / "dataset_wav"
    staging.mkdir(parents=True, exist_ok=True)
    for path in audio:
        target = staging / f"{path.stem}.wav"
        if path.suffix.lower() == ".wav":
            if not target.exists() or target.stat().st_size != path.stat().st_size:
                shutil.copy2(path, target)
        elif not target.exists():
            _convert_audio_to_wav(path, target)
    LOGGER.info("Dataset for %s staged as WAV in %s", exp_name, staging)
    return staging


def _existing_training_checkpoints(exp_dir):
    exp_dir = Path(exp_dir)
    if not exp_dir.is_dir():
        return []
    found = []
    for path in sorted(exp_dir.glob("[GD]_*.pth")):
        step = path.stem[2:]
        if step.isdigit() and step != "2333333":
            found.append(path)
    return found


def _archive_training_checkpoints(exp_dir, checkpoints):
    stamp = datetime.now(timezone.utc).strftime("%Y%m%d-%H%M%S")
    archive = Path(exp_dir) / f"archived-checkpoints-{stamp}"
    archive.mkdir(parents=True, exist_ok=True)
    for path in checkpoints:
        shutil.move(str(path), str(archive / path.name))
    LOGGER.info("Archived %d previous checkpoints to %s", len(checkpoints), archive)
    return archive


def _base_model_metadata(checkpoint):
    config = checkpoint.get("config") or []
    version = checkpoint.get("version", "v1")
    sample_rate = checkpoint.get("sr")
    if sample_rate is None and config:
        sample_rate = config[-1]
    return {
        "version": version,
        "sampleRate": _sr_label(sample_rate) if sample_rate is not None else "unknown",
        "ifF0": bool(checkpoint.get("f0", 1)),
    }


def _validate_base_metadata(metadata, params, path):
    mismatches = []
    if metadata["version"] != params["version"]:
        mismatches.append(f"version is {metadata['version']}, training is set to {params['version']}")
    if metadata["sampleRate"] != params["sampleRate"]:
        mismatches.append(
            f"sample rate is {metadata['sampleRate']}, training is set to {params['sampleRate']}")
    if metadata["ifF0"] != bool(params["ifF0"]):
        mismatches.append(
            f"F0 is {'on' if metadata['ifF0'] else 'off'} in the model, "
            f"training is set to {'on' if params['ifF0'] else 'off'}")
    if mismatches:
        raise HTTPException(
            409,
            f"Base model {Path(path).name} does not match the training settings: "
            + "; ".join(mismatches)
            + ". Select the model again so its settings are applied, or change the settings to match.",
        )


def _adapt_generator_state(weight, template, torch_module=None):
    """Overlay inference generator weights onto the training template.

    Layers the inference file dropped keep the official pretrained values;
    emb_g is resized across speakers; any other shape mismatch is an
    architecture incompatibility reported before training, not inside it.
    """
    adapted, mismatches, kept_from_template = {}, [], []
    for key, template_value in template.items():
        if key not in weight:
            adapted[key] = template_value
            kept_from_template.append(key)
            continue
        value = weight[key]
        if tuple(getattr(value, "shape", ())) == tuple(getattr(template_value, "shape", ())):
            adapted[key] = value
        elif key == "emb_g.weight" and len(getattr(value, "shape", ())) == 2 \
                and value.shape[1] == template_value.shape[1]:
            rows = template_value.shape[0]
            if value.shape[0] > rows:
                adapted[key] = value[:rows]
            elif torch_module is not None:
                extra = value[:1].repeat(rows - value.shape[0], 1)
                adapted[key] = torch_module.cat([value, extra], dim=0)
            else:
                mismatches.append(key)
        else:
            mismatches.append(
                f"{key} {tuple(getattr(value, 'shape', ()))} != "
                f"{tuple(getattr(template_value, 'shape', ()))}")
    if mismatches:
        raise HTTPException(
            409,
            "Base model architecture is incompatible with the selected "
            "version/sample-rate/F0 training template: " + "; ".join(mismatches[:8]),
        )
    return adapted, kept_from_template


def _load_checkpoint_for_base(path, label):
    try:
        checkpoint = _torch_load(path)
    except ModuleNotFoundError as error:
        raise HTTPException(
            409,
            f"Cannot read {label} {Path(path).name}: PyTorch Core is not installed. "
            "Install it from System & Dependencies, then try again.",
        ) from error
    except Exception as error:
        raise HTTPException(
            409, f"Cannot read {label} {Path(path).name}: {type(error).__name__}: {error}"
        ) from error
    if not isinstance(checkpoint, dict):
        raise HTTPException(409, f"{label} {Path(path).name} is not an RVC checkpoint")
    return checkpoint


def _official_pretrained_or_readable(params, kind):
    found = _pretrained_path(params["version"], params["ifF0"], params["sampleRate"], kind)
    if found is not None:
        return found
    name = f"{'f0' if params['ifF0'] else ''}{kind}{params['sampleRate']}.pth"
    hint = "download 'pretrained-all' from System & Dependencies"
    raise HTTPException(
        409,
        f"Official pretrained {kind} weights {name} are required to train a "
        f"downloaded model with your voice and were not found; {hint}.",
    )


def _resolve_training_base(params, exp_dir):
    """Return (generator_path, discriminator_path, info) for training.

    With no downloaded base model this is the previous pretrained/scratch
    behaviour. With one, the generator is adapted to a training checkpoint
    and the discriminator is the official matching pair, because downloaded
    voice models carry no discriminator.
    """
    base_value = str(params.get("baseModelPath") or "").strip()
    if not base_value:
        return (
            _resolve_pretrained(params, "pretrainedGPath", "G"),
            _resolve_pretrained(params, "pretrainedDPath", "D"),
            {"mode": "pretrained"},
        )
    base_path = existing_file(base_value, ".pth", CONFIG["weightRoot"])
    checkpoint = _load_checkpoint_for_base(base_path, "base model")
    discriminator_value = str(params.get("pretrainedDPath") or "").strip()
    if discriminator_value:
        discriminator = _resolve_pretrained(params, "pretrainedDPath", "D")
    else:
        discriminator = _official_pretrained_or_readable(params, "D")
    discriminator_checkpoint = _load_checkpoint_for_base(discriminator, "discriminator")
    if not isinstance(discriminator_checkpoint.get("model"), dict):
        raise HTTPException(
            409,
            f"Discriminator {discriminator.name} is not a training checkpoint "
            "(no 'model' weights); use the official pretrained D file for this "
            "version/sample-rate/F0.",
        )
    if isinstance(checkpoint.get("model"), dict):
        if "version" in checkpoint or "sr" in checkpoint or "f0" in checkpoint:
            _validate_base_metadata(_base_model_metadata(checkpoint), params, base_path)
        return base_path, discriminator, {
            "mode": "downloaded-checkpoint", "baseModelPath": str(base_path),
            "discriminatorPath": str(discriminator),
        }
    weight = checkpoint.get("weight")
    if not isinstance(weight, dict) or "emb_g.weight" not in weight:
        raise HTTPException(
            409,
            f"Base model {base_path.name} is neither an RVC inference model "
            "(weight/config) nor a training checkpoint (model); it cannot be "
            "used as the training base.",
        )
    metadata = _base_model_metadata(checkpoint)
    _validate_base_metadata(metadata, params, base_path)
    template_path = _official_pretrained_or_readable(params, "G")
    template_checkpoint = _load_checkpoint_for_base(template_path, "pretrained generator template")
    template = template_checkpoint.get("model")
    if not isinstance(template, dict):
        raise HTTPException(
            409,
            f"Pretrained generator template {template_path.name} has no 'model' "
            "weights; replace it with the official pretrained G file.",
        )
    import torch
    adapted, kept = _adapt_generator_state(weight, template, torch)
    exp_dir = Path(exp_dir)
    exp_dir.mkdir(parents=True, exist_ok=True)
    adapted_path = exp_dir / "base_model_G.pth"
    torch.save({"model": adapted, "iteration": 0}, str(adapted_path))
    LOGGER.info(
        "Adapted downloaded base model %s to %s (%d layers kept from %s)",
        base_path, adapted_path, len(kept), template_path.name)
    return adapted_path, discriminator, {
        "mode": "downloaded-inference", "baseModelPath": str(base_path),
        "adaptedGeneratorPath": str(adapted_path),
        "discriminatorPath": str(discriminator),
        "templatePath": str(template_path), "metadata": metadata,
    }


def _sync_training_outputs(exp_name=None, require_index=False):
    """Copy finished clone weights/index into the user's chosen folders.

    Upstream train_index.py writes the real index inside the experiment
    folder (logs/<exp>/added_IVF..._<exp>_v2.index) and only hard-links it
    into assets/indices as <exp>_added_IVF...index. That link is not
    guaranteed (it silently stays in logs/ when linking fails), so the
    experiment folder is a first-class source here: the index is copied
    into assets/indices, the chosen weight folder and the chosen index
    folder, and every copy is verified on disk afterwards.
    """
    copied = []
    weight_root = Path(CONFIG["weightRoot"]).expanduser().resolve()
    index_root = Path(CONFIG["indexRoot"]).expanduser().resolve()
    engine_weights = ENGINE_DIR / "assets/weights"
    engine_indices = ENGINE_DIR / "assets/indices"
    weight_pattern = f"{exp_name}_e*_s*.pth" if exp_name else "*_e*_s*.pth"
    jobs = []
    if engine_weights.is_dir():
        jobs += [(path, weight_root / path.name)
                 for path in sorted(engine_weights.glob(weight_pattern))
                 if re.search(r"_e\d+_s\d+\.pth$", path.name)]
    # Index sources: the linked copy in assets/indices and the real file
    # upstream wrote in the experiment folder.
    index_sources = {}
    linked_pattern = f"{exp_name}_added_*.index" if exp_name else "*_added_*.index"
    if engine_indices.is_dir():
        for path in sorted(engine_indices.glob(linked_pattern)):
            index_sources[path.name] = path
    logs_root = ENGINE_DIR / "logs"
    exp_dirs = ([logs_root / exp_name] if exp_name else
                sorted(path for path in logs_root.iterdir() if path.is_dir())
                if logs_root.is_dir() else [])
    for exp_dir in exp_dirs:
        if not exp_dir.is_dir():
            continue
        for path in sorted(exp_dir.glob("added_*.index")):
            name = path.name if path.name.startswith(f"{exp_dir.name}_") \
                else f"{exp_dir.name}_{path.name}"
            index_sources.setdefault(name, path)
    if require_index and not index_sources:
        raise RuntimeError(
            "Index build finished but no .index file was found in the "
            f"experiment folder or {engine_indices}. ایندکس ساخته شد ولی "
            "فایل .index در پوشه‌ی آزمایش یا پوشه‌ی ایندکس پیدا نشد؛ "
            "دوباره ساخت ایندکس را اجرا کنید.")
    for name, source in sorted(index_sources.items()):
        for folder in (engine_indices, weight_root, index_root):
            jobs.append((source, folder / name))
    seen_targets = set()
    for source, target in jobs:
        if target in seen_targets:
            continue
        seen_targets.add(target)
        if source.resolve() != target.resolve() and not (
                target.is_file() and target.stat().st_size == source.stat().st_size
                and target.stat().st_mtime >= source.stat().st_mtime):
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(source, target)
            copied.append(str(target))
        if not target.is_file() or target.stat().st_size != source.stat().st_size \
                or target.stat().st_size == 0:
            raise RuntimeError(
                f"Training output could not be placed at {target}. "
                f"خروجی آموزش در {target} قرار نگرفت؛ فضای دیسک و "
                "دسترسی پوشه‌ی انتخابی را بررسی کنید.")
    if copied:
        LOGGER.info("Synced training outputs to user folders: %s", copied)
    return copied


SPEAKER_DIR_RE = re.compile(r"^(.+)_(\d+)_(\d+)$")
MANIFEST_AUDIO_EXTENSIONS = AUDIO_EXTENSIONS | {".mp4", ".mkv"}


def _training_mode(params):
    mode = str(params.get("trainingMode") or "single").strip()
    if mode not in {"single", "multi"}:
        raise HTTPException(400, "trainingMode must be 'single' or 'multi'")
    return mode


def build_multispeaker_manifest(root):
    """Manifest from Name_ID_Repeat subfolders, upstream format exactly.

    Speaker ids 0..109, repeat >= 1, one name per id, every folder must
    hold audio; anything else is named in the error instead of being
    silently skipped. output_key matches upstream so preprocess slice
    names, index grouping and filelist speaker mapping all line up.
    """
    root = Path(root)
    # Entries follow speaker-id order (the manifest speakers list is
    # id-sorted too), not folder-name order, so repeat/filelist grouping
    # is deterministic regardless of speaker names.
    def _speaker_order(path):
        match = SPEAKER_DIR_RE.match(path.name)
        return (0, int(match.group(2)), path.name) if match else (1, 0, path.name)
    child_dirs = (sorted((path for path in root.iterdir() if path.is_dir()),
                         key=_speaker_order) if root.is_dir() else [])
    if not child_dirs:
        raise HTTPException(400, f"Multi-speaker dataset folder has no subfolders: {root}. "
                                 "Create one subfolder per speaker named Name_ID_Repeat (e.g. Sara_0_2).")
    entries, invalid, names_by_id = [], [], {}
    for child in child_dirs:
        match = SPEAKER_DIR_RE.match(child.name)
        if not match:
            invalid.append(child.name)
            continue
        speaker_name = match.group(1).strip()
        speaker_id, repeat = int(match.group(2)), int(match.group(3))
        files = sorted(
            path for path in child.rglob("*")
            if path.is_file() and path.suffix.lower() in MANIFEST_AUDIO_EXTENSIONS
            and not path.is_symlink()
        )
        if (not speaker_name or "|" in speaker_name or speaker_id > 109 or repeat < 1
                or not files or names_by_id.get(speaker_id, speaker_name) != speaker_name):
            invalid.append(child.name)
            continue
        names_by_id[speaker_id] = speaker_name
        for path in files:
            digest = hashlib.sha1(
                os.path.normcase(str(path.resolve())).encode("utf8")).hexdigest()[:10]
            entries.append({
                "path": str(path.resolve()), "speaker_name": speaker_name,
                "speaker_id": speaker_id, "repeat": repeat,
                "output_key": "ms%04d_s%03d_%s" % (len(entries), speaker_id, digest),
            })
    if invalid:
        raise HTTPException(
            400,
            "Invalid multi-speaker subfolder(s): " + ", ".join(invalid)
            + ". Format is Name_ID_Repeat with ID 0..109, repeat a positive "
              "integer, one name per ID, and audio inside each folder.")
    if not entries:
        raise HTTPException(400, "Multi-speaker dataset folder contains no usable audio")
    return {
        "version": 1, "source": "folder_scan", "root": str(root.resolve()),
        "speakers": [{"id": speaker_id, "name": names_by_id[speaker_id]}
                     for speaker_id in sorted(names_by_id)],
        "entries": entries,
    }


def _dataset_inspection(path, mode, files, *, nested_audio_count=0,
                        ignored_file_count=0, empty_audio_count=0,
                        message_en="", message_fa=""):
    durations = [_recording_duration_seconds(path) for path in files]
    known_durations = [duration for duration in durations
                       if duration is not None and duration > 0]
    total_seconds = round(sum(known_durations), 1)
    ready = bool(files)
    if ready and not message_en:
        message_en = (
            f"Dataset ready: {len(files)} usable audio file(s), "
            f"{total_seconds:.1f} seconds measured."
        )
        message_fa = (
            f"دیتاست آماده است: {len(files)} فایل صوتی قابل استفاده، "
            f"{total_seconds:.1f} ثانیه اندازه‌گیری‌شده."
        )
    return {
        "trainsetDir": str(path),
        "trainingMode": mode,
        "ready": ready,
        "fileCount": len(files),
        "totalSeconds": total_seconds,
        "durationKnownCount": len(known_durations),
        "unknownDurationCount": len(files) - len(known_durations),
        "nestedAudioCount": nested_audio_count,
        "ignoredFileCount": ignored_file_count,
        "emptyAudioCount": empty_audio_count,
        "messageEn": message_en,
        "messageFa": message_fa,
    }


def inspect_training_dataset(value, training_mode="single"):
    """Count the audio preprocessing would actually consume.

    Single-speaker upstream preprocess reads only files directly inside
    the chosen folder; it does not recurse. Checking that exact set up
    front turns an empty/nested manual folder into a readable message
    before a job starts, instead of a Success: 0 failure afterwards.
    """
    mode = str(training_mode or "single").strip()
    if mode not in {"single", "multi"}:
        raise HTTPException(400, "trainingMode must be 'single' or 'multi'")
    if not str(value or "").strip():
        return _dataset_inspection(
            value or "", mode, [],
            message_en=(
                "Dataset is empty: no dataset folder is selected. Build the "
                "dataset from approved takes, or choose the folder that "
                "directly contains the usable audio."
            ),
            message_fa=(
                "دیتاست خالی است: هیچ پوشه‌ی دیتاستی انتخاب نشده است. دیتاست "
                "را از برداشت‌های تأییدشده بسازید یا پوشه‌ای را انتخاب کنید "
                "که فایل‌های صوتی قابل استفاده مستقیم داخل آن هستند."
            ),
        )
    try:
        root = existing_dir(value)
    except HTTPException:
        return _dataset_inspection(
            value, mode, [],
            message_en=(
                f"Dataset folder was not found: {value}. Build the dataset "
                "from approved takes, or choose an existing folder that "
                "directly contains the usable audio."
            ),
            message_fa=(
                f"پوشه‌ی دیتاست پیدا نشد: {value}. دیتاست را از برداشت‌های "
                "تأییدشده بسازید یا پوشه‌ی موجودی را انتخاب کنید که فایل‌های "
                "صوتی قابل استفاده مستقیم داخل آن هستند."
            ),
        )

    if mode == "multi":
        try:
            manifest = build_multispeaker_manifest(root)
        except HTTPException as error:
            try:
                found = [path for path in sorted(root.rglob("*"))
                         if path.is_file() and path.stat().st_size > 0
                         and path.suffix.lower() in MANIFEST_AUDIO_EXTENSIONS]
            except OSError:
                found = []
            return _dataset_inspection(
                root, mode, [],
                nested_audio_count=len(found),
                message_en=(
                    f"Dataset is not ready: {error.detail} Build the dataset "
                    "from approved takes, or choose a folder with one "
                    "Name_ID_Repeat subfolder per speaker containing audio."
                ),
                message_fa=(
                    "دیتاست آماده نیست: برای آموزش چندگوینده هر گوینده باید یک "
                    "زیرپوشه به شکل Name_ID_Repeat داشته باشد و فایل صوتی داخل "
                    "آن باشد. دیتاست را از برداشت‌های تأییدشده بسازید یا "
                    "پوشه‌ی درست را انتخاب کنید."
                ),
            )
        files = [Path(entry["path"]) for entry in manifest["entries"]]
        return _dataset_inspection(root, mode, files)

    usable, ignored_count, empty_count = [], 0, 0
    for path in sorted(root.iterdir()):
        if not path.is_file():
            continue
        if path.suffix.lower() not in MANIFEST_AUDIO_EXTENSIONS:
            ignored_count += 1
            continue
        try:
            size = path.stat().st_size
        except OSError:
            size = 0
        if not size:
            empty_count += 1
            continue
        duration = _recording_duration_seconds(path)
        if duration is not None and duration <= 0:
            empty_count += 1
            continue
        usable.append(path)
    try:
        nested_count = sum(
            1 for path in root.rglob("*")
            if path.is_file() and path.parent != root
            and path.suffix.lower() in MANIFEST_AUDIO_EXTENSIONS
            and path.stat().st_size > 0
        )
    except OSError:
        nested_count = 0
    if usable:
        return _dataset_inspection(
            root, mode, usable, nested_audio_count=nested_count,
            ignored_file_count=ignored_count, empty_audio_count=empty_count)
    if nested_count:
        message_en = (
            f"Dataset is empty for preprocessing: no usable audio files are "
            f"directly in {root}; {nested_count} audio file(s) are in "
            "subfolders, which single-speaker preprocessing does not read. "
            "Build the dataset from approved takes, or choose the inner "
            "folder that directly contains the audio."
        )
        message_fa = (
            f"دیتاست برای آماده‌سازی خالی است: هیچ فایل صوتی قابل استفاده‌ای "
            f"مستقیم داخل {root} نیست؛ {nested_count} فایل صوتی در زیرپوشه‌ها "
            "هستند و آماده‌سازی تک‌گوینده آن‌ها را نمی‌خواند. دیتاست را از "
            "برداشت‌های تأییدشده بسازید یا پوشه‌ی داخلی‌ای را انتخاب کنید که "
            "فایل‌های صوتی مستقیم داخل آن هستند."
        )
    else:
        message_en = (
            f"Dataset is empty: no usable audio files were found directly "
            f"in {root}. Build the dataset from approved takes, or choose "
            "the folder that directly contains the usable audio."
        )
        message_fa = (
            f"دیتاست خالی است: هیچ فایل صوتی قابل استفاده‌ای مستقیم داخل "
            f"{root} پیدا نشد. دیتاست را از برداشت‌های تأییدشده بسازید یا "
            "پوشه‌ای را انتخاب کنید که فایل‌های صوتی قابل استفاده مستقیم "
            "داخل آن هستند."
        )
    return _dataset_inspection(
        root, mode, [], nested_audio_count=nested_count,
        ignored_file_count=ignored_count, empty_audio_count=empty_count,
        message_en=message_en, message_fa=message_fa)


def require_usable_training_dataset(value, training_mode="single"):
    summary = inspect_training_dataset(value, training_mode)
    if not summary["ready"]:
        raise HTTPException(
            409, f"{summary['messageEn']}\n{summary['messageFa']}")
    return summary


def _load_multispeaker_manifest(exp_dir):
    path = Path(exp_dir) / "multispeaker_manifest.json"
    if not path.is_file():
        raise HTTPException(
            409,
            "Multi-speaker manifest not found for this experiment; run Step 1 "
            "preprocessing in multi-speaker mode first so the Name_ID_Repeat "
            "folders are recorded.")
    try:
        manifest = json.loads(path.read_text(encoding="utf-8-sig"))
        entries = manifest["entries"]
        assert isinstance(entries, list) and entries
        for entry in entries:
            assert 0 <= int(entry["speaker_id"]) <= 109 and int(entry["repeat"]) >= 1
            assert str(entry["speaker_name"]).strip() and "|" not in str(entry["speaker_name"])
            assert str(entry["output_key"])
    except (OSError, ValueError, KeyError, TypeError, AssertionError) as error:
        raise HTTPException(409, f"Multi-speaker manifest is unreadable ({error}); "
                                 "run Step 1 preprocessing again") from error
    names = {}
    for entry in entries:
        names[int(entry["speaker_id"])] = str(entry["speaker_name"])
    manifest["speakers"] = [{"id": speaker_id, "name": names[speaker_id]}
                             for speaker_id in sorted(names)]
    return manifest


def _stage_multispeaker_dataset(root, exp_name):
    """Browser-format takes become WAV, speaker folder structure kept."""
    root = Path(root)
    audio = [path for path in sorted(root.rglob("*"))
             if path.is_file() and path.suffix.lower() in MANIFEST_AUDIO_EXTENSIONS]
    if not any(path.suffix.lower() in _BROWSER_RECORDING_EXTENSIONS for path in audio):
        return root
    staging = ENGINE_DIR / "logs" / exp_name / "dataset_wav"
    used = set()
    for path in audio:
        relative = path.relative_to(root)
        target = staging / relative.parent / f"{path.stem}.wav"
        counter = 2
        while str(target) in used:
            target = staging / relative.parent / f"{path.stem}-{counter}.wav"
            counter += 1
        used.add(str(target))
        target.parent.mkdir(parents=True, exist_ok=True)
        if path.suffix.lower() == ".wav":
            if not target.exists() or target.stat().st_size != path.stat().st_size:
                shutil.copy2(path, target)
        elif not target.exists():
            _convert_audio_to_wav(path, target)
    LOGGER.info("Multi-speaker dataset for %s staged as WAV in %s", exp_name, staging)
    return staging


def preprocess_command(params):
    exp_name = valid_name(params["expName"], "expName")
    if params["sampleRate"] not in SAMPLE_RATES or params["version"] not in {"v1", "v2"}:
        raise HTTPException(400, "Unsupported sampleRate or version")
    if params["cpuProcesses"] < 1 or not 0.5 <= params["maxSliceSeconds"] <= 30:
        raise HTTPException(400, "cpuProcesses must be positive and maxSliceSeconds must be 0.5..30")
    if not params["normalizeLoudness"]:
        raise HTTPException(400, "normalizeLoudness=false is unsupported: upstream preprocess always normalizes slices")
    trainset = existing_dir(params["trainsetDir"])
    # Validate the exact audio set before creating experiment folders or
    # launching upstream: an empty manual folder must fail here with a
    # readable bilingual message, not later as Success: 0.
    params["_datasetSummary"] = require_usable_training_dataset(
        trainset, _training_mode(params))
    exp_dir = ENGINE_DIR / "logs" / exp_name
    exp_dir.mkdir(parents=True, exist_ok=True)
    if _training_mode(params) == "multi":
        trainset = _stage_multispeaker_dataset(trainset, exp_name)
        manifest = build_multispeaker_manifest(trainset)
        manifest_path = exp_dir / "multispeaker_manifest.json"
        manifest_path.write_text(
            json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        LOGGER.info("Multi-speaker manifest for %s: %d speakers, %d files",
                    exp_name, len(manifest["speakers"]), len(manifest["entries"]))
        return [
            sys.executable, "-m", "train.preprocess",
            "--sr", str(SAMPLE_RATES[params["sampleRate"]]),
            "--workers", str(params["cpuProcesses"]),
            "--exp-dir", str(exp_dir),
            "--seconds", str(params["maxSliceSeconds"]),
            "--manifest", str(manifest_path),
        ]
    # A stale manifest would make index building group a single-speaker
    # run by speakers that no longer exist.
    (exp_dir / "multispeaker_manifest.json").unlink(missing_ok=True)
    trainset = _prepare_trainset_for_preprocess(trainset, exp_name)
    return [
        sys.executable, "train/preprocess.py", str(trainset), str(SAMPLE_RATES[params["sampleRate"]]),
        str(params["cpuProcesses"]), str(exp_dir), "False", str(params["maxSliceSeconds"]),
    ]


def _training_device():
    device = CONFIG["device"]
    if device == "dml":
        return "privateuseone:0"
    if device != "auto":
        return device
    try:
        import torch
        return "cuda:0" if torch.cuda.is_available() else "cpu"
    except ImportError:
        return "cpu"


def feature_commands(params, require_slices=True):
    exp_name = valid_name(params["expName"], "expName")
    if params["version"] not in {"v1", "v2"}:
        raise HTTPException(400, "Unsupported version")
    exp_dir = ENGINE_DIR / "logs" / exp_name
    if require_slices and not (exp_dir / "1_16k_wavs").is_dir():
        raise HTTPException(409, "Run dataset preprocessing before feature extraction")
    exp_dir.mkdir(parents=True, exist_ok=True)
    gpus = gpu_list(params["gpuIndices"])
    # ponytail: shards run sequentially for one cancellable process chain; parallelize only if multi-GPU throughput requires it.
    device = _training_device()
    commands = []
    if params["ifF0"]:
        # AstraF0 extraction is one cache-aware pass over the active
        # slices: CUDA when available, CPU otherwise, chosen upstream.
        # Legacy F0 without an astraf0 cache record is regenerated;
        # current records are skipped, so re-running is cheap and safe.
        commands.append([
            sys.executable, "train/dataset/extract_f0.py", "--exp-dir", str(exp_dir),
        ])
    if gpus:
        if not device.startswith("cuda"):
            raise HTTPException(400, "gpuIndices requires a CUDA device; leave it empty for CPU/DML")
        count = len(gpus)
        for index, gpu in enumerate(gpus):
            commands.append([
                sys.executable, "train/dataset/extract_hubert_feature.py", device, str(count), str(index), gpu,
                str(exp_dir), params["version"], str(bool(CONFIG["isHalf"])).lower(),
            ])
    else:
        hubert_device = "privateuseone:0" if device == "dml" else ("cpu" if device.startswith("cuda") else device)
        commands.append([
            sys.executable, "train/dataset/extract_hubert_feature.py", hubert_device, "1", "0",
            str(exp_dir), params["version"], "false" if hubert_device in {"cpu", "privateuseone:0"} else str(bool(CONFIG["isHalf"])).lower(),
        ])
    return commands


def _active_slice_names(exp_dir):
    """Slice filenames from the latest preprocessing run, or None.

    Upstream preprocess records the slices it wrote in
    .rvc_cache/slices.json; older slices left on disk from a previous
    dataset must never leak into a new filelist.
    """
    record = exp_dir / ".rvc_cache" / "slices.json"
    if not record.is_file():
        return None
    try:
        names = json.loads(record.read_text(encoding="utf-8-sig"))
    except (OSError, ValueError):
        names = None
    if type(names) is not list or not all(type(name) is str for name in names):
        raise HTTPException(
            409,
            "The experiment slice record (.rvc_cache/slices.json) is unreadable; "
            "run dataset preprocessing again before training",
        )
    return set(names)


def _f0_cache_is_current(exp_dir, name):
    """True only for an AstraF0-stamped F0 pair matching its source slice.

    Mirrors upstream FeatureCache.matches_source for the f0 stage: the
    completion record must name the AstraF0 cache id and the exact
    size/mtime of the 16 kHz slice and both pitch files. F0 extracted
    by the retired pm/rmvpe/fcpe extractors has no such record, so an
    old experiment is detected here instead of silently training on
    stale pitch (upstream would drop those rows one by one).
    """
    record = exp_dir / ".rvc_cache" / "f0" / f"{name}.wav.json"
    source = exp_dir / "1_16k_wavs" / f"{name}.wav"
    outputs = [exp_dir / "2a_f0" / f"{name}.wav.npy",
               exp_dir / "2b-f0nsf" / f"{name}.wav.npy"]
    try:
        meta = json.loads(record.read_text(encoding="utf-8-sig"))
        stamp = lambda path: [path.stat().st_size, path.stat().st_mtime_ns]
        return (
            type(meta) is dict
            and meta.get("method") == ASTRAF0_CACHE_ID
            and meta.get("source") == stamp(source)
            and meta.get("outputs") == [stamp(path) for path in outputs]
        )
    except (OSError, ValueError):
        return False


def _training_paths(exp_dir, version, if_f0, speaker_id=0, manifest=None):
    gt_dir = exp_dir / "0_gt_wavs"
    feature_dir = exp_dir / ("3_feature256" if version == "v1" else "3_feature768")
    active = _active_slice_names(exp_dir)
    names = {path.name.split(".")[0] for path in gt_dir.glob("*.wav")
             if active is None or path.name in active}
    names &= {path.stem.split(".")[0] for path in feature_dir.glob("*.npy")}
    if if_f0:
        names &= {path.name.split(".")[0] for path in (exp_dir / "2a_f0").glob("*.npy")}
        names &= {path.name.split(".")[0] for path in (exp_dir / "2b-f0nsf").glob("*.npy")}
    if not names:
        raise HTTPException(409, "No complete preprocessed feature/F0 records are available for training")
    if if_f0:
        stale = sorted(name for name in names if not _f0_cache_is_current(exp_dir, name))
        if stale:
            raise HTTPException(
                409,
                f"F0 pitch for {len(stale)} of {len(names)} slices is stale "
                f"(extracted before AstraF0, or the dataset changed since): "
                f"{', '.join(stale[:5])}{'...' if len(stale) > 5 else ''}. "
                "Run Step 2 feature extraction again so AstraF0 regenerates "
                "the pitch, then start training.",
            )
    by_key = {}
    if manifest:
        by_key = {entry["output_key"]: entry for entry in manifest["entries"]}
        names = {name for name in names if name.rsplit("_", 1)[0] in by_key}
        if not names:
            raise HTTPException(
                409, "No slices match the multi-speaker manifest; run Step 1 "
                     "preprocessing and Step 2 extraction in multi-speaker mode")
    lines = []
    for name in sorted(names):
        # Upstream loaders require the speaker column: 5 fields with
        # pitch, 3 without; the column count also selects the model
        # architecture now that train.py has no -f0 flag. Multi-speaker
        # rows add the speaker name as a trailing field (upstream
        # webui form) and repeat by the manifest repeat count.
        entry = by_key.get(name.rsplit("_", 1)[0]) if manifest else None
        parts = [str(gt_dir / f"{name}.wav"), str(feature_dir / f"{name}.npy")]
        if if_f0:
            parts += [str(exp_dir / "2a_f0" / f"{name}.wav.npy"), str(exp_dir / "2b-f0nsf" / f"{name}.wav.npy")]
        parts.append(str(int(entry["speaker_id"]) if entry else speaker_id))
        if entry:
            parts.append(str(entry["speaker_name"]))
        lines.extend(["|".join(parts)] * (int(entry["repeat"]) if entry else 1))
    mute = ENGINE_DIR / "logs/mute"
    return lines, mute



def _gpu_memory_info(gpu_index=0):
    """Real total/free VRAM for one card, from torch or nvidia-smi.

    Free VRAM is what decides whether a batch fits, so the automatic
    training-memory plan is built on it, never on a fixed default.
    Returns None when no CUDA card can be measured.
    """
    try:
        import torch
        if torch.cuda.is_available() and gpu_index < torch.cuda.device_count():
            free, total = torch.cuda.mem_get_info(gpu_index)
            properties = torch.cuda.get_device_properties(gpu_index)
            return {
                "gpuModel": torch.cuda.get_device_name(gpu_index),
                "vramTotalGiB": round(total / 1024**3, 2),
                "vramFreeGiB": round(free / 1024**3, 2),
                "computeCapability": f"{properties.major}.{properties.minor}",
                "source": "torch.cuda",
            }
    except Exception:
        pass
    if shutil.which("nvidia-smi"):
        try:
            result = subprocess.run(
                ["nvidia-smi",
                 f"--id={gpu_index}",
                 "--query-gpu=name,memory.total,memory.free,compute_cap",
                 "--format=csv,noheader,nounits"],
                capture_output=True, text=True, timeout=5, check=False)
            if result.returncode == 0 and result.stdout.strip():
                name, total_mib, free_mib, capability = [
                    part.strip() for part in result.stdout.strip().splitlines()[0].split(",")]
                return {
                    "gpuModel": name,
                    "vramTotalGiB": round(float(total_mib) / 1024, 2),
                    "vramFreeGiB": round(float(free_mib) / 1024, 2),
                    "computeCapability": capability,
                    "source": "nvidia-smi",
                }
        except (OSError, ValueError, IndexError, subprocess.TimeoutExpired):
            pass
    return None


def _auto_batch_size(free_gib, sample_rate="40k", version="v2"):
    """Conservative batch that fits the measured free VRAM.

    The old fixed default of 8 died with CUDA OOM in epoch 1 on a card
    it did not fit. These tiers leave headroom for the generator and
    discriminator, optimizer state and fragmentation; a slightly small
    batch only trains a little slower, an OOM trains not at all.
    """
    if free_gib is None:
        return 2
    if free_gib < 4:
        batch = 1
    elif free_gib < 6:
        batch = 2
    elif free_gib < 8:
        batch = 3
    elif free_gib < 10:
        batch = 4
    elif free_gib < 12:
        batch = 6
    elif free_gib < 16:
        batch = 8
    elif free_gib < 24:
        batch = 12
    else:
        batch = 16
    if sample_rate == "48k":
        batch = max(1, int(batch * 0.75))
    elif sample_rate == "32k":
        batch = int(batch * 1.25)
    if version == "v1":
        batch = int(batch * 1.25)
    return max(1, min(32, batch))


def training_memory_plan(sample_rate="40k", version="v2", gpus="", exp_dir=None):
    """Automatic training-memory settings from the card's real VRAM.

    Batch size, GPU dataset cache and half precision are detected, not
    guessed by the user; manual values exist only as an advanced option.
    """
    indices = gpu_list(gpus, "gpus") if gpus else []
    gpu_index = int(indices[0]) if indices else 0
    info = _gpu_memory_info(gpu_index)
    if info is None:
        plan = {
            "mode": "auto", "batchSize": 2, "cacheDataInGpu": False,
            "halfPrecision": False, "gpuModel": "CPU / no CUDA GPU measured",
            "vramTotalGiB": None, "vramFreeGiB": None,
            "computeCapability": "", "source": "fallback",
        }
        plan["messageEn"] = (
            "No CUDA GPU memory could be measured, so a safe CPU plan is used: "
            "batch size 2, GPU dataset cache off, half precision off.")
        plan["messageFa"] = (
            "حافظه‌ی کارت گرافیک CUDA قابل اندازه‌گیری نبود، پس برنامه‌ی امن پردازنده "
            "استفاده می‌شود: اندازه‌ی دسته ۲، ذخیره‌ی دیتاست در حافظه‌ی گرافیک خاموش، دقت نیمه خاموش.")
        return plan
    free = info["vramFreeGiB"]
    batch = _auto_batch_size(free, sample_rate, version)
    try:
        capability = float(info["computeCapability"])
    except (TypeError, ValueError):
        capability = 0
    half = capability >= 6.0 or capability == 0
    # Caching the dataset in VRAM only pays when there is clearly room
    # after the model; on smaller cards it is exactly what tips a run
    # into OOM, so it stays off unless free VRAM and dataset size allow.
    cache = False
    if exp_dir is not None and free >= 16:
        gt_dir = Path(exp_dir) / "0_gt_wavs"
        try:
            dataset_bytes = sum(path.stat().st_size for path in gt_dir.glob("*.wav"))
        except OSError:
            dataset_bytes = 0
        cache = 0 < dataset_bytes <= free * 1024**3 * 0.08
    plan = {
        "mode": "auto", "batchSize": batch, "cacheDataInGpu": cache,
        "halfPrecision": half, **info,
    }
    cache_en = "on" if cache else "off"
    cache_fa = "روشن" if cache else "خاموش"
    half_en = "on" if half else "off"
    half_fa = "روشن" if half else "خاموش"
    plan["messageEn"] = (
        f"Detected automatically from {info['gpuModel']}: {free:.1f} GiB free of "
        f"{info['vramTotalGiB']:.1f} GiB VRAM, so batch size {batch}, GPU dataset "
        f"cache {cache_en} and half precision {half_en} were chosen to fit this card. "
        "You do not need to guess; manual values are under Advanced.")
    plan["messageFa"] = (
        f"خودکار از {info['gpuModel']} شناسایی شد: {free:.1f} گیگابایت از "
        f"{info['vramTotalGiB']:.1f} گیگابایت VRAM آزاد است، پس اندازه‌ی دسته {batch}، "
        f"ذخیره‌ی دیتاست در حافظه‌ی گرافیک {cache_fa} و دقت نیمه {half_fa} انتخاب شد تا "
        "روی همین کارت جا شود. نیازی به حدس‌زدن نیست؛ مقادیر دستی در بخش پیشرفته‌اند.")
    return plan


def _resolve_training_memory(params, exp_dir=None):
    """Apply auto (default) or advanced-manual memory settings in place."""
    mode = str(params.get("memoryMode") or "auto").strip().lower()
    if mode not in {"auto", "manual"}:
        raise HTTPException(400, "memoryMode must be 'auto' or 'manual'")
    params["memoryMode"] = mode
    if mode == "manual":
        if not 1 <= int(params.get("batchSize") or 0) <= 64:
            raise HTTPException(400, "batchSize must be between 1 and 64")
        params["cacheDataInGpu"] = bool(params.get("cacheDataInGpu"))
        params["halfPrecision"] = bool(params.get("halfPrecision", True))
        plan = {
            "mode": "manual", "batchSize": int(params["batchSize"]),
            "cacheDataInGpu": params["cacheDataInGpu"],
            "halfPrecision": params["halfPrecision"],
            "messageEn": "Advanced manual memory settings are in use.",
            "messageFa": "تنظیمات دستی پیشرفته‌ی حافظه در حال استفاده است.",
        }
    else:
        plan = training_memory_plan(
            params.get("sampleRate", "40k"), params.get("version", "v2"),
            params.get("gpus", ""), exp_dir)
        params["batchSize"] = plan["batchSize"]
        params["cacheDataInGpu"] = plan["cacheDataInGpu"]
        params["halfPrecision"] = plan["halfPrecision"]
    params["_trainingMemory"] = plan
    return plan


def prepare_training(params):
    exp_name = valid_name(params["expName"], "expName")
    if params["sampleRate"] not in SAMPLE_RATES or params["version"] not in {"v1", "v2"}:
        raise HTTPException(400, "Unsupported sampleRate or version")
    if not 0 <= params["speakerId"] <= 109 or not 1 <= params["totalEpoch"] <= 1200:
        raise HTTPException(400, "speakerId must be 0..109 and totalEpoch must be 1..1200")
    if not 1 <= params["saveEveryEpoch"] <= params["totalEpoch"] or not 1 <= params["batchSize"] <= 64:
        raise HTTPException(400, "Invalid saveEveryEpoch or batchSize")
    gpu_list(params["gpus"], "gpus")
    mode = _training_mode(params)
    exp_dir = ENGINE_DIR / "logs" / exp_name
    manifest = _load_multispeaker_manifest(exp_dir) if mode == "multi" else None
    lines, mute = _training_paths(exp_dir, params["version"], params["ifF0"],
                                  params["speakerId"], manifest)
    sample_rate = params["sampleRate"]
    mute_wav = mute / "0_gt_wavs" / f"mute{sample_rate}.wav"
    mute_feature = mute / ("3_feature256" if params["version"] == "v1" else "3_feature768") / "mute.npy"
    if not mute_wav.is_file() or not mute_feature.is_file():
        raise HTTPException(409, "logs/mute is incomplete; download pretrained-v2-f0 (which also installs the upstream mute bundle)")
    mute_speakers = (
        [(speaker["id"], speaker["name"]) for speaker in manifest["speakers"]]
        if manifest else [(params["speakerId"], None)]
    )
    for mute_speaker_id, mute_speaker_name in mute_speakers:
        for _ in range(2):
            parts = [str(mute_wav), str(mute_feature)]
            if params["ifF0"]:
                f0, f0nsf = mute / "2a_f0/mute.wav.npy", mute / "2b-f0nsf/mute.wav.npy"
                if not f0.is_file() or not f0nsf.is_file():
                    raise HTTPException(409, "logs/mute F0 files are missing")
                parts += [str(f0), str(f0nsf)]
            parts.append(str(mute_speaker_id))
            if mute_speaker_name is not None:
                parts.append(str(mute_speaker_name))
            lines.append("|".join(parts))
    (exp_dir / "filelist.txt").write_text("\n".join(lines), encoding="utf-8")
    config_name = f"v1/{sample_rate}.json" if params["version"] == "v1" or sample_rate == "40k" else f"v2/{sample_rate}.json"
    config_path = exp_dir / "config.json"
    stamp = {"sampleRate": sample_rate, "version": params["version"], "ifF0": params["ifF0"]}
    previous = json.loads(config_path.read_text(encoding="utf-8")) if config_path.is_file() else None
    # A config written for another rate or version must not be reused.
    if previous is not None and previous.get("adapter", stamp) == stamp:
        training_config = previous
    else:
        training_config = json.loads((ENGINE_DIR / "configs" / config_name).read_text(encoding="utf-8"))
    if manifest:
        # Upstream multi-speaker form: embedding covers all 110 ids and
        # speaker_info is carried into the saved model by savee().
        training_config.setdefault("model", {})["spk_embed_dim"] = 110
        training_config["speaker_info"] = manifest["speakers"]
    else:
        training_config.pop("speaker_info", None)
        template = json.loads((ENGINE_DIR / "configs" / config_name).read_text(encoding="utf-8"))
        training_config.setdefault("model", {})["spk_embed_dim"] = \
            template.get("model", {}).get("spk_embed_dim", 109)
    training_config["adapter"] = stamp
    # Half precision is part of the automatic memory plan (or the advanced
    # manual choice); upstream reads it as train.fp16_run.
    training_config.setdefault("train", {})["fp16_run"] = bool(params.get("halfPrecision", True))
    training_config["train"]["batch_size"] = int(params["batchSize"])
    training_config["training_is_half"] = bool(params.get("halfPrecision", True))
    config_path.write_text(json.dumps(training_config, ensure_ascii=False, indent=2), encoding="utf-8")
    return exp_dir


def training_commands(params):
    """Training argv list(s), with the clone-voice base/resume rules.

    Existing checkpoints mean upstream would silently resume and ignore a
    newly selected base model, so that choice must be explicit: resumeMode
    'resume' continues them, 'fresh' archives them (never deletes) and
    starts from the selected base, anything else is refused with a marker
    the UI turns into the choice prompt.
    """
    exp_name = valid_name(params["expName"], "expName")
    exp_dir = ENGINE_DIR / "logs" / exp_name
    checkpoints = _existing_training_checkpoints(exp_dir)
    resume_mode = str(params.get("resumeMode") or "").strip()
    if resume_mode not in {"", "resume", "fresh"}:
        raise HTTPException(400, "resumeMode must be 'resume', 'fresh' or empty")
    if checkpoints and not resume_mode:
        names = ", ".join(path.name for path in checkpoints)
        raise HTTPException(
            409,
            f"{RESUME_CONFIRMATION_MARKER}: experiment '{exp_name}' already has "
            f"training checkpoints ({names}). Continuing would resume that "
            "training and ignore the newly selected base model. Choose "
            "'resume' to continue it or 'fresh' to archive those checkpoints "
            "and start again from the selected base model.",
        )
    if checkpoints and resume_mode == "resume":
        generator = discriminator = None
        params["_cloneBase"] = {"mode": "resume",
                                 "checkpoints": [str(path) for path in checkpoints]}
    else:
        generator, discriminator, info = _resolve_training_base(params, exp_dir)
        params["_cloneBase"] = info
    # Memory settings are detected from real free VRAM by default; the
    # user never has to guess a batch size that fits their card.
    _resolve_training_memory(params, exp_dir)
    prepare_training(params)
    if checkpoints and resume_mode == "fresh":
        archive = _archive_training_checkpoints(exp_dir, checkpoints)
        params["_cloneBase"]["archivedCheckpoints"] = str(archive)
    gpus = params["gpus"]
    device = _training_device()
    if not gpus and device.startswith("cuda"):
        gpus = device.partition(":")[2] or "0"  # an empty -g hides every GPU from train.py
    # No -f0 flag: upstream train.py reads pitch use from the filelist
    # column count written by prepare_training.
    command = [
        sys.executable, "train/train.py", "-e", params["expName"], "-sr", params["sampleRate"],
        "-bs", str(params["batchSize"]), "-g", gpus,
        "-te", str(params["totalEpoch"]), "-se", str(params["saveEveryEpoch"]),
        "-l", str(int(params["saveOnlyLatest"])), "-c", str(int(params["cacheDataInGpu"])),
        "-sw", str(int(params["saveEveryWeights"])), "-v", params["version"],
    ]
    if generator is not None:
        command += ["-pg", str(generator)]
    if discriminator is not None:
        command += ["-pd", str(discriminator)]
    commands = [command]
    if params.get("buildIndexAfterTraining"):
        # The retrieval index is built from the user's own extracted
        # features, never reused from the downloaded model.
        commands.append([
            sys.executable, "train/train_index.py", exp_name, params["version"],
            str(ENGINE_DIR / "assets/indices"), str(os.cpu_count() or 1),
            "multi" if _training_mode(params) == "multi" else "single",
        ])
    return commands


def training_command(params):
    return training_commands(params)[0]


@app.post("/api/training/dataset-inspect")
def training_dataset_inspect(body: dict):
    params = parse_body(DATASET_INSPECT_SCHEMA, body)
    summary = inspect_training_dataset(
        params["trainsetDir"], params["trainingMode"])
    return envelope("train.dataset_inspect", summary["messageEn"], summary)


@app.post("/api/training/preprocess")
def training_preprocess(body: dict):
    params = parse_body(PREPROCESS_SCHEMA, body)
    # Dependency gate first: a missing toolkit must be reported as such,
    # not masked by a dataset complaint.
    # preprocess.py imports scipy.signal and librosa at module load.
    require_dependencies("dataset preprocessing", ["training-toolkit", "librosa-soundfile"])
    summary = require_usable_training_dataset(
        params["trainsetDir"], _training_mode(params))
    command = preprocess_command(params)
    log_path = ENGINE_DIR / "logs" / params["expName"] / "preprocess.log"
    payload = launch_task(f"train:{params['expName']}", [command], log_path, stages=["preprocess"])
    payload["dataset"] = summary
    return envelope("train.preprocess", "Dataset preprocessing started", payload)


@app.post("/api/training/extract")
def training_extract(body: dict):
    params = parse_body(EXTRACT_SCHEMA, body)
    required = ["pytorch-core", "fairseq-core", "hubert-base", "librosa-soundfile"]
    if params["ifF0"]:
        required.append(ASTRAF0_DEPENDENCY_ID)
    require_dependencies("F0/HuBERT feature extraction", required)
    commands = feature_commands(params)
    log_path = ENGINE_DIR / "logs" / params["expName"] / "extract_f0_feature.log"
    payload = launch_task(f"train:{params['expName']}", commands, log_path,
                          stages=["extract"] * len(commands))
    payload["commandCount"] = len(commands)
    return envelope("train.extract", "F0/HuBERT feature extraction started", payload)


@app.post("/api/training/memory-plan")
def training_memory_plan_endpoint(body: dict):
    params = parse_body(MEMORY_PLAN_SCHEMA, body)
    if params["sampleRate"] not in SAMPLE_RATES or params["version"] not in {"v1", "v2"}:
        raise HTTPException(400, "Unsupported sampleRate or version")
    plan = training_memory_plan(params["sampleRate"], params["version"], params["gpus"])
    return envelope("train.memory_plan", plan["messageEn"], plan)


@app.post("/api/training/start")
def training_start(body: dict):
    params = parse_body(TRAIN_SCHEMA, body)
    # train.py needs torch, the toolkit (tensorboard/scipy/sklearn) and
    # librosa. Pretrained paths are checked as files in training_command,
    # and an empty path (train from scratch) stays allowed.
    required = ["pytorch-core", "training-toolkit", "librosa-soundfile"]
    if params.get("buildIndexAfterTraining"):
        required.append("faiss-index")
    require_dependencies("model training", required)
    commands = training_commands(params)
    log_path = ENGINE_DIR / "logs" / params["expName"] / "train.log"
    payload = launch_task(
        f"train:{params['expName']}", commands, log_path, {"RVC_CUDA_GRAPH": "0"},
        on_complete=lambda: _sync_training_outputs(
            params["expName"], require_index=bool(params.get("buildIndexAfterTraining"))),
        stages=["train", "index"][:len(commands)],
        metadata={"batchSize": params["batchSize"],
                  "trainingMemory": params.get("_trainingMemory")},
    )
    payload["trainingMemory"] = params.get("_trainingMemory", {})
    payload["cloneBase"] = params.get("_cloneBase", {})
    payload["commandCount"] = len(commands)
    return envelope("train.start", "Model training started", payload)


def _one_click_stage(label, index, total, commands):
    print(f"[stage {index}/{total} {label}]", flush=True)
    for command in commands:
        print(f"$ {command!r}", flush=True)
        environment = pin_heavy_paths_to_chosen_folder(os.environ.copy())
        environment["PYTHONPATH"] = os.pathsep.join(
            filter(None, [str(ENGINE_DIR), environment.get("PYTHONPATH")]))
        environment.update({"PYTHONSAFEPATH": "1", "PYTHONUTF8": "1",
                            "PYTHONUNBUFFERED": "1", "RVC_CUDA_GRAPH": "0"})
        result = subprocess.run(command, cwd=str(ENGINE_DIR), env=environment)
        if result.returncode:
            raise RuntimeError(f"One-click stage '{label}' failed with exit code {result.returncode}")
    print(f"[stage {index}/{total} {label} done]", flush=True)


def one_click_worker(request_path):
    """Preprocess -> extract -> train -> index, one cancellable chain.

    Each stage's command is built only when the previous stage has
    produced its inputs (training filelist needs extracted features),
    which is why this runs as a worker instead of a prebuilt argv list.
    """
    with Path(request_path).open(encoding="utf-8") as handle:
        params = json.load(handle)
    parse_body(ONE_CLICK_SCHEMA, params)
    exp_name = params["expName"]
    train_params = {key: params[key] for key in TRAIN_SCHEMA if key in params}
    train_params["buildIndexAfterTraining"] = False
    _one_click_stage("preprocess", 1, 4, [preprocess_command(params)])
    _one_click_stage("extract", 2, 4, feature_commands(params, require_slices=False))
    _one_click_stage("train", 3, 4, training_commands(train_params))
    if params["indexAlgorithm"] == "IndexFlatL2":
        feature_dir = ENGINE_DIR / "logs" / exp_name / (
            "3_feature256" if params["version"] == "v1" else "3_feature768")
        index_request = DATA_DIR / "tasks" / f"flat-index-{uuid.uuid4().hex}.json"
        ensure_dirs()
        index_request.write_text(json.dumps({
            "expName": exp_name, "version": params["version"],
            "featureDir": str(feature_dir), "indexAlgorithm": "IndexFlatL2",
            "trainingMode": _training_mode(params),
        }), encoding="utf-8")
        _one_click_stage("index", 4, 4, [[
            sys.executable, str(Path(__file__).resolve()),
            "--flat-index-worker", str(index_request)]])
    else:
        _one_click_stage("index", 4, 4, [[
            sys.executable, "train/train_index.py", exp_name, params["version"],
            str(ENGINE_DIR / "assets/indices"), str(os.cpu_count() or 1),
            "multi" if _training_mode(params) == "multi" else "single",
        ]])
    print("RESULT " + json.dumps({"expName": exp_name, "stages": 4}), flush=True)
    return 0


@app.post("/api/training/one-click")
def training_one_click(body: dict):
    params = parse_body(ONE_CLICK_SCHEMA, body)
    exp_name = valid_name(params["expName"], "expName")
    _training_mode(params)
    if params["indexAlgorithm"] not in {"IndexIVFFlat", "IndexFlatL2"}:
        raise HTTPException(400, "Unsupported indexAlgorithm")
    required = ["training-toolkit", "librosa-soundfile", "pytorch-core",
                "fairseq-core", "hubert-base", "faiss-index"]
    if params["ifF0"]:
        required.append(ASTRAF0_DEPENDENCY_ID)
    require_dependencies("one-click training", required)
    dataset_summary = require_usable_training_dataset(
        params["trainsetDir"], _training_mode(params))
    # Fail fast on the choices that would otherwise surface after hours
    # of preprocessing: resume ambiguity and base-model mismatch.
    exp_dir = ENGINE_DIR / "logs" / exp_name
    checkpoints = _existing_training_checkpoints(exp_dir)
    resume_mode = str(params.get("resumeMode") or "").strip()
    if resume_mode not in {"", "resume", "fresh"}:
        raise HTTPException(400, "resumeMode must be 'resume', 'fresh' or empty")
    if checkpoints and not resume_mode:
        names = ", ".join(path.name for path in checkpoints)
        raise HTTPException(
            409,
            f"{RESUME_CONFIRMATION_MARKER}: experiment '{exp_name}' already has "
            f"training checkpoints ({names}). Choose 'resume' to continue it or "
            "'fresh' to archive those checkpoints and start again.")
    if str(params.get("baseModelPath") or "").strip() and resume_mode != "resume":
        _resolve_training_base(params, exp_dir)
    elif str(params.get("pretrainedGPath") or "").strip() or str(params.get("pretrainedDPath") or "").strip():
        if resume_mode != "resume":
            _resolve_pretrained(params, "pretrainedGPath", "G")
            _resolve_pretrained(params, "pretrainedDPath", "D")
    # Validate the dataset shape now (multi-speaker folders, readable
    # trainset) instead of inside the worker.
    preprocess_command(params)
    memory_plan = _resolve_training_memory(params, exp_dir)
    ensure_dirs()
    task_suffix = uuid.uuid4().hex
    request_path = DATA_DIR / "tasks" / f"one-click-{task_suffix}.json"
    request_path.write_text(json.dumps(params), encoding="utf-8")
    log_path = ENGINE_DIR / "logs" / exp_name / "one_click.log"
    payload = launch_task(
        f"train:{exp_name}",
        [[sys.executable, str(Path(__file__).resolve()), "--one-click-worker", str(request_path)]],
        log_path, {"RVC_WORKER": "1"},
        on_complete=lambda: _sync_training_outputs(exp_name, require_index=True),
        stages=["one-click"],
        metadata={"batchSize": params["batchSize"], "trainingMemory": memory_plan},
    )
    payload["trainingMemory"] = memory_plan
    payload["commandCount"] = 4
    payload["dataset"] = dataset_summary
    return envelope("train.one_click",
                    "One-click training started (preprocess, extract, train, index); "
                    "stage and epoch progress arrive via /api/tasks", payload)


@app.post("/api/training/stop")
def training_stop(body: dict):
    params = parse_body({"expName": str}, body)
    exp_name = valid_name(params["expName"], "expName")
    return envelope("train.stop", "Training process tree cancellation requested", stop_task(f"train:{exp_name}"))


def flat_index_worker(request_path):
    with Path(request_path).open(encoding="utf-8") as handle:
        params = json.load(handle)
    parse_body(INDEX_SCHEMA, params)
    exp_name = valid_name(params["expName"], "expName")
    if params["version"] not in {"v1", "v2"} or params["indexAlgorithm"] != "IndexFlatL2":
        raise ValueError("Invalid FlatL2 worker request")
    feature_dir = existing_dir(params["featureDir"])
    paths = sorted(feature_dir.glob("*.npy"))
    if not paths:
        raise ValueError("No .npy features found")
    import faiss
    import numpy as np
    expected_dim = 256 if params["version"] == "v1" else 768
    groups = {None: paths}
    if _training_mode(params) == "multi":
        manifest = _load_multispeaker_manifest(ENGINE_DIR / "logs" / exp_name)
        by_key = {entry["output_key"]: int(entry["speaker_id"])
                  for entry in manifest["entries"]}
        groups = {}
        for path in paths:
            speaker_id = by_key.get(path.stem.rsplit("_", 1)[0])
            if speaker_id is not None:
                groups.setdefault(speaker_id, []).append(path)
        if not groups:
            raise ValueError("No features match the multi-speaker manifest")
    for speaker_id in sorted(groups, key=lambda value: -1 if value is None else value):
        features = [np.load(path, allow_pickle=False) for path in groups[speaker_id]]
        if any(array.ndim != 2 or array.shape[1] != expected_dim for array in features):
            raise ValueError(f"All features must be frames x {expected_dim}")
        matrix = np.ascontiguousarray(np.concatenate(features, axis=0), dtype=np.float32)
        index = faiss.IndexFlatL2(expected_dim)
        index.add(matrix)
        suffix = "" if speaker_id is None else f"_spkid{speaker_id}"
        output_path = ENGINE_DIR / "assets/indices" / f"{exp_name}_added_FlatL2_{params['version']}{suffix}.index"
        output_path.parent.mkdir(parents=True, exist_ok=True)
        faiss.write_index(index, str(output_path))
        print(f"IndexFlatL2 speaker={speaker_id} vectors={index.ntotal} dimension={expected_dim} output={output_path}", flush=True)
    return 0


@app.post("/api/training/index")
def training_index(body: dict):
    params = parse_body(INDEX_SCHEMA, body)
    exp_name = valid_name(params["expName"], "expName")
    if params["version"] not in {"v1", "v2"} or params["indexAlgorithm"] not in {"IndexIVFFlat", "IndexFlatL2"}:
        raise HTTPException(400, "Unsupported version or indexAlgorithm")
    # Both builders import faiss; upstream train_index.py also uses
    # scikit-learn KMeans, the flat worker only numpy (pytorch-core bundle).
    require_dependencies(
        "index build",
        ["faiss-index", "training-toolkit" if params["indexAlgorithm"] == "IndexIVFFlat" else "pytorch-core"],
    )
    default_feature = ENGINE_DIR / "logs" / exp_name / ("3_feature256" if params["version"] == "v1" else "3_feature768")
    feature_dir = existing_dir(params["featureDir"] or str(default_feature))
    if params["indexAlgorithm"] == "IndexIVFFlat" and feature_dir != default_feature.resolve():
        raise HTTPException(400, "IndexIVFFlat always reads the experiment's own feature folder; use IndexFlatL2 for a custom one")
    params = dict(params, featureDir=str(feature_dir))
    log_path = ENGINE_DIR / "logs" / exp_name / "train_index.log"
    log_path.parent.mkdir(parents=True, exist_ok=True)
    if params["indexAlgorithm"] == "IndexFlatL2":
        ensure_dirs()
        request_path = DATA_DIR / "tasks" / f"flat-index-{uuid.uuid4().hex}.json"
        request_path.write_text(json.dumps(params), encoding="utf-8")
        command = [sys.executable, str(Path(__file__).resolve()), "--flat-index-worker", str(request_path)]
        extra_env = {"RVC_WORKER": "1"}
    else:
        command = [
            sys.executable, "train/train_index.py", exp_name, params["version"],
            str(ENGINE_DIR / "assets/indices"), str(os.cpu_count() or 1),
            "multi" if _training_mode(params) == "multi" else "single",
        ]
        extra_env = None
    payload = launch_task(
        f"train:{exp_name}", [command], log_path, extra_env,
        on_complete=lambda: _sync_training_outputs(exp_name, require_index=True), stages=["index"],
    )
    payload["featureDir"] = str(feature_dir)
    return envelope("train.index", f"{params['indexAlgorithm']} index build started", payload)


UVR_MODEL_MAP = {
    "HP2_all_vocals": "vocals-bs-roformer-368",
    "HP3_all_vocals": "vocals-bs-roformer-317",
    "HP5_only_main_vocal": "karaoke-mel-roformer-10.1956",
    "VR-DeEcho-Normal": "dereverb-less-aggressive-18.8050",
    "VR-DeEcho-Aggressive": "dereverb-anvuew-19.1729",
    "VR-DeEcho-DeReverb": "dereverb-anvuew-19.1729",
    "onnx_dereverb_By_FoxJoy": "dereverb-anvuew-19.1729",
}

# PyMSS weight sources: the upstream's own catalog repository
# (backend/rvc/tools/pymss/resources/model_catalog.json). Every checkpoint
# size below was pinned from that catalog and verified live against the
# HuggingFace repository; downloads are byte-checked after transfer.
PYMSS_HF_ROOT = "https://huggingface.co/baicai1145/pymss/resolve/main"
# modelId -> [(catalog relpath, flat file name expected by tools/pymss_webui,
#              pinned byte size or None for small yaml configs)]
PYMSS_MODEL_DOWNLOADS = {
    "dereverb-less-aggressive-18.8050": [
        ("reverb_echo_control/dereverb/dereverb_mel_band_roformer_less_aggressive_anvuew_sdr_18.8050.ckpt",
         "dereverb_mel_band_roformer_less_aggressive_anvuew_sdr_18.8050.ckpt", 913107578),
        ("reverb_echo_control/dereverb/dereverb_mel_band_roformer_less_aggressive_anvuew_sdr_18.8050.yaml",
         "dereverb_mel_band_roformer_anvuew.yaml", None),
    ],
    "dereverb-anvuew-19.1729": [
        ("reverb_echo_control/dereverb/dereverb_mel_band_roformer_anvuew_sdr_19.1729.ckpt",
         "dereverb_mel_band_roformer_anvuew_sdr_19.1729.ckpt", 913107578),
        ("reverb_echo_control/dereverb/dereverb_mel_band_roformer_anvuew_sdr_19.1729.yaml",
         "dereverb_mel_band_roformer_anvuew.yaml", None),
    ],
    "vocals-bs-roformer-368": [
        ("vocal/vocal_extraction/model_bs_roformer_ep_368_sdr_12.9628.ckpt",
         "model_bs_roformer_ep_368_sdr_12.9628.ckpt", 639317465),
        ("vocal/vocal_extraction/model_bs_roformer_ep_368_sdr_12.9628.yaml",
         "model_bs_roformer_ep_368_sdr_12.9628.yaml", None),
    ],
    "vocals-bs-roformer-317": [
        ("vocal/vocal_extraction/model_bs_roformer_ep_317_sdr_12.9755.ckpt",
         "model_bs_roformer_ep_317_sdr_12.9755.ckpt", 639331213),
        ("vocal/vocal_extraction/model_bs_roformer_ep_317_sdr_12.9755.yaml",
         "model_bs_roformer_ep_317_sdr_12.9755.yaml", None),
    ],
    "karaoke-mel-roformer-10.1956": [
        ("karaoke/model_mel_band_roformer_karaoke_aufr33_viperx_sdr_10.1956.ckpt",
         "model_mel_band_roformer_karaoke_aufr33_viperx_sdr_10.1956.ckpt", 913096801),
        ("karaoke/model_mel_band_roformer_karaoke_aufr33_viperx_sdr_10.1956.yaml",
         "config_mel_band_roformer_karaoke.yaml", None),
    ],
}
PYMSS_REQUIRED_FILES = sorted({dest for entries in PYMSS_MODEL_DOWNLOADS.values() for _, dest, _ in entries})
PYMSS_MODEL_DISPLAY_NAMES = {
    "vocals-bs-roformer-368": "BS Roformer 368",
    "vocals-bs-roformer-317": "BS Roformer 317",
    "karaoke-mel-roformer-10.1956": "Mel Roformer Karaoke",
    "dereverb-less-aggressive-18.8050": "Mel Roformer Gentle De-Reverb",
    "dereverb-anvuew-19.1729": "Mel Roformer Aggressive De-Reverb",
}
CURRENT_UVR_MODELS = set(PYMSS_MODEL_DOWNLOADS)

UVR_MODEL_DOWNLOAD_SCHEMA = {"modelId": str}


def pymss_root():
    # A registered official package's pymss_weights are used in place;
    # downloads then also land there, where the user chose to keep them.
    root = external_assets_root()
    if root is not None:
        external = root / "pymss_weights"
        if external.is_dir() and any(external.iterdir()):
            return external.resolve()
    return (ENGINE_DIR / Path(CONFIG["weightUvr5Root"]).expanduser()).resolve()


def astraf0_path():
    # Fixed upstream location: infer/astraf0/model.py resolves
    # assets/astraf0.pt relative to the engine tree.
    return ENGINE_DIR / "assets" / "astraf0.pt"


def _pymss_entries(model_ids):
    entries, seen = [], set()
    for model_id in model_ids:
        for relpath, dest_name, size in PYMSS_MODEL_DOWNLOADS[model_id]:
            if dest_name in seen:
                continue
            seen.add(dest_name)
            entries.append((f"{PYMSS_HF_ROOT}/{relpath}", pymss_root() / dest_name, size))
    return entries


def _download_pymss(entries, event, force=False):
    downloaded, skipped = _download_files(entries, event, force)
    downloaded_paths = set(downloaded)
    for url, dest, size in entries:
        # Pinned sizes are an integrity check for files THIS app downloaded.
        # User-provided weight files of any size or origin are never touched.
        if size is None or str(dest) not in downloaded_paths:
            continue
        if not dest.is_file() or dest.stat().st_size != size:
            dest.unlink(missing_ok=True)
            raise RuntimeError(f"{dest.name} failed size verification (expected {size} bytes); the corrupt file was removed")
    return downloaded, skipped


def download_pymss_weights(model_ids, force=False):
    ensure_dirs()
    with DOWNLOADS_LOCK:
        if DOWNLOADS:
            active = next(iter(DOWNLOADS))
            raise HTTPException(
                409,
                f"{active} is already downloading/installing; dependency "
                "operations run one at a time, wait for it or cancel it first.",
            )
        event = threading.Event()
        DOWNLOADS["uvr5-weights-pack"] = event
    try:
        entries = _pymss_entries(model_ids)
        if force or any(not _file_looks_complete(dest, size)
                        for _url, dest, size in entries):
            _require_disk_space("uvr5-weights-pack")
        downloaded, skipped = _download_pymss(entries, event, force)
        return {"downloaded": downloaded, "skipped": skipped, "cancelled": False}
    except OSError as error:
        if not _is_no_space_error(error):
            raise
        required = DEPENDENCY_DISK_REQUIREMENTS.get("uvr5-weights-pack", 0)
        free = _free_disk_bytes(DATA_DIR)
        message = (_disk_space_message("uvr5-weights-pack", required, free)
                   if required and free is not None else
                   "The disk filled up during download (No space left on "
                   f"device). Free up space on the drive holding {DATA_DIR}, "
                   "or move the app data folder to another drive "
                   "(Settings > Storage & Data Location > Change Location), "
                   "then retry; completed files are kept and the partial "
                   "file resumes where it stopped.")
        LOGGER.error("PyMSS download failed: %s", message)
        LAST_DEPENDENCY_ERRORS["uvr5-weights-pack"] = message
        raise RuntimeError(message) from error
    except urllib.error.URLError as error:
        raise RuntimeError(f"PyMSS download failed: {error}") from error
    finally:
        with DOWNLOADS_LOCK:
            DOWNLOADS.pop("uvr5-weights-pack", None)


def require_pymss_model(model_name):
    """Gate separation on the selected model only, not the full pack.

    Legacy UVR names resolve to their mapped PyMSS model first. The full
    five-model pack remains available as an optional dependency, but a
    user who downloaded just the model they selected can separate with it.
    """
    model_id = UVR_MODEL_MAP.get(model_name, model_name)
    if model_id not in PYMSS_MODEL_DOWNLOADS:
        raise HTTPException(400, f"Unknown current PyMSS model ID: {model_name}")
    missing = [
        dest.name for _, dest, _ in _pymss_entries([model_id])
        if not _file_looks_complete(dest)
    ]
    if missing:
        display_name = PYMSS_MODEL_DISPLAY_NAMES.get(model_id, model_id)
        requested = f"; requested as {model_name}" if model_name != model_id else ""
        detail = (
            f"Cannot start audio separation: the selected PyMSS model "
            f"'{display_name}' ({model_id}{requested}) is not downloaded yet "
            f"(missing or incomplete: {', '.join(missing)}). Download this "
            "model from the Audio Separation page, then try again. "
            "The other separation models are not required."
        )
        LOGGER.warning("Separation model gate blocked %s: %s", model_id, detail)
        raise HTTPException(409, detail)
    return model_id


@app.get("/api/uvr5/models")
def uvr5_models():
    models = {}
    for model_id in PYMSS_MODEL_DOWNLOADS:
        missing, download_bytes = [], 0
        for url, dest, size in _pymss_entries([model_id]):
            # Readiness is existence-based on purpose: weights the user placed
            # themselves may differ in size from the catalog originals.
            ready = _file_looks_complete(dest)
            if not ready:
                missing.append(dest.name)
                download_bytes += size or 0
        models[model_id] = {"ready": not missing, "missingFiles": missing, "downloadBytes": download_bytes}
    return envelope("uvr5.models", "PyMSS separation model readiness", {"models": models})


@app.post("/api/uvr5/download-model")
def uvr5_download_model(body: dict):
    params = parse_body(UVR_MODEL_DOWNLOAD_SCHEMA, body)
    if params["modelId"] not in PYMSS_MODEL_DOWNLOADS:
        raise HTTPException(400, f"Unknown PyMSS model: {params['modelId']}")
    try:
        result = download_pymss_weights([params["modelId"]])
    except RuntimeError as error:
        raise HTTPException(500, str(error)) from error
    result["modelId"] = params["modelId"]
    return envelope("uvr5.download_model", "PyMSS separation model downloaded and byte-verified", result)



# Stem names the upstream adapter (tools/pymss_webui ModelSpec) expects in
# the results dict. The model configs themselves do not always agree: the
# BS Roformer 368/317 configs declare instruments ['Vocals', 'Instrumental']
# with target_instrument 'Vocals' (capitalised), so PyMSS returns
# {'Vocals': ..., 'Instrumental': ...} and the adapter's exact-match check
# for {'vocals', 'instrumental'} fails with "Missing output stems:
# instrumental, vocals" after a full inference run. The fix is to hand the
# worker a staged copy of the config whose stem names are normalised to the
# adapter's, linked beside the user's checkpoint (never edited in place).
PYMSS_MODEL_STEMS = {
    "vocals-bs-roformer-368": ("vocals", "instrumental"),
    "vocals-bs-roformer-317": ("vocals", "other"),
    "karaoke-mel-roformer-10.1956": ("karaoke", "other"),
    "dereverb-less-aggressive-18.8050": ("noreverb", "reverb"),
    "dereverb-anvuew-19.1729": ("noreverb", "reverb"),
}
_PYMSS_STEM_SYNONYMS = {
    "vocals": "desired", "vocal": "desired", "karaoke": "desired",
    "noreverb": "desired", "no_reverb": "desired", "dry": "desired",
    "instrumental": "secondary", "instrument": "secondary",
    "other": "secondary", "accompaniment": "secondary",
    "reverb": "secondary", "off_vocal": "secondary",
}


def _normalize_pymss_config_text(text, desired, secondary):
    """Rewrite stem names in a PyMSS config to the adapter's exact names.

    Only the training.instruments entries and target_instrument value are
    touched, and only when they are recognisable stem synonyms, so the
    model's architecture settings stay byte-identical otherwise.
    """
    mapping = {"desired": desired, "secondary": secondary}
    def renamed(value):
        role = _PYMSS_STEM_SYNONYMS.get(value.strip().strip("'\"").lower())
        return mapping[role] if role else value
    lines, in_instruments = [], False
    for line in text.splitlines():
        stripped = line.strip()
        if stripped.startswith("instruments:"):
            indent = line[:len(line) - len(line.lstrip())]
            rest = stripped[len("instruments:"):].strip()
            if rest.startswith("[") and rest.endswith("]"):
                items = [renamed(item) for item in rest[1:-1].split(",") if item.strip()]
                lines.append(f"{indent}instruments: [{', '.join(items)}]")
                in_instruments = False
            else:
                lines.append(line)
                in_instruments = True
            continue
        if in_instruments and stripped.startswith("- "):
            indent = line[:len(line) - len(line.lstrip())]
            lines.append(f"{indent}- {renamed(stripped[2:])}")
            continue
        in_instruments = False
        if stripped.startswith("target_instrument:"):
            indent = line[:len(line) - len(line.lstrip())]
            value = stripped[len("target_instrument:"):].strip()
            if value and value.lower() not in {"null", "none", "~"}:
                lines.append(f"{indent}target_instrument: {renamed(value)}")
                continue
        lines.append(line)
    return "\n".join(lines) + "\n"


def _pymss_staging_root(model_id):
    """Stage the selected model with a stem-normalised config.

    The checkpoint is linked (symlink, else hardlink, else copied only as a
    last resort) into the app data folder; the user's own files, including
    a registered official assets folder, are never modified.
    """
    desired, secondary = PYMSS_MODEL_STEMS[model_id]
    source_root = pymss_root()
    staging = DATA_DIR / "pymss-staging" / model_id
    staging.mkdir(parents=True, exist_ok=True)
    for _url, dest, _size in _pymss_entries([model_id]):
        source = source_root / dest.name
        target = staging / dest.name
        if dest.suffix == ".yaml":
            target.write_text(
                _normalize_pymss_config_text(
                    source.read_text(encoding="utf-8", errors="replace"),
                    desired, secondary),
                encoding="utf-8")
            continue
        try:
            if target.resolve() == source.resolve():
                continue
        except OSError:
            pass
        if target.is_symlink() or target.exists():
            target.unlink()
        try:
            target.symlink_to(source)
        except OSError:
            try:
                os.link(source, target)
            except OSError:
                shutil.copy2(source, target)
    return staging


def _separation_error_message(raw):
    """Readable EN/FA separation failure, without upstream tracebacks."""
    text = str(raw or "")
    if "Missing output stems" in text or "缺少输出音轨" in text:
        return ("Audio separation failed: the model did not return the "
                "vocal and instrumental stems. Repair/download the "
                "selected separation model, then try again. / "
                "جداسازی ناموفق بود: مدل ستم وکال و موسیقی بی‌کلام را "
                "برنگرداند. مدل جداسازی انتخابی را تعمیر یا دوباره "
                "دانلود کنید و دوباره تلاش کنید.")
    # Keep the last meaningful line; drop traceback frames and Chinese
    # upstream i18n text the user cannot act on.
    lines = [line.strip() for line in text.splitlines()
             if line.strip() and not line.strip().startswith(("File ", "Traceback"))]
    detail = lines[-1] if lines else "unknown error"
    if any("\u4e00" <= char <= "\u9fff" for char in detail):
        detail = "the separation engine reported an internal error (see logs/backend.log)"
    return f"Audio separation failed: {detail} / جداسازی صدا ناموفق بود: {detail}"


SEPARATION_STATE = {"state": "idle", "percent": None, "detail": "",
                    "results": [], "outputs": [], "pairs": [], "error": "", "processed": 0}
SEPARATION_LOCK = threading.Lock()
SEPARATION_THREAD = None


def _separation_snapshot():
    with SEPARATION_LOCK:
        return dict(SEPARATION_STATE)


def _run_separation(params, model_id):
    def on_event(event):
        if not isinstance(event, dict):
            return
        with SEPARATION_LOCK:
            kind = event.get("event")
            if kind == "progress":
                done, total = event.get("done"), event.get("total")
                if isinstance(done, (int, float)) and isinstance(total, (int, float)) and total:
                    SEPARATION_STATE["percent"] = round(done / total * 100, 1)
                SEPARATION_STATE["detail"] = str(event.get("message") or event.get("path") or "")
            elif kind in {"file_start", "status", "preparing"}:
                SEPARATION_STATE["detail"] = str(event.get("message") or event.get("path") or "")
            elif kind == "file":
                SEPARATION_STATE["results"].append({
                    "path": str(event.get("path") or ""),
                    "ok": bool(event.get("ok")),
                    "message": (str(event.get("message") or "")
                                if event.get("ok") else
                                _separation_error_message(event.get("message"))),
                })
    try:
        from tools import pymss_webui
        _apply_runtime_config(pymss_webui.config)
        staging_root = _pymss_staging_root(model_id)
        pymss_webui.weight_pymss_root = staging_root
        # The upstream worker is a subprocess that re-reads
        # weight_pymss_root from the environment, so the staged root must
        # be exported too, not only set on this process's module.
        previous_root = os.environ.get("weight_pymss_root")
        os.environ["weight_pymss_root"] = str(staging_root)
        spec = pymss_webui.resolve_model(model_id)
        events = []
        def collect(event):
            events.append(event)
            on_event(event)
        try:
            messages = list(pymss_webui.pymss_separate(
                model_id, params["inputDir"], params["vocalsOutputDir"], params["inputFiles"],
                params["instrumentalOutputDir"], params["outputFormat"], collect,
            ))
        finally:
            if previous_root is None:
                os.environ.pop("weight_pymss_root", None)
            else:
                os.environ["weight_pymss_root"] = previous_root
        done = next((event for event in reversed(events) if event.get("event") == "done"), None)
        cancelled = any(event.get("event") == "cancelled" for event in events)
        busy_or_failed = [event for event in events if event.get("event") in {"fatal", "busy"}]
        if cancelled:
            with SEPARATION_LOCK:
                SEPARATION_STATE.update({"state": "cancelled", "detail": messages[-1] if messages else ""})
            return
        if done is None or done.get("failed") or busy_or_failed:
            raise RuntimeError(_separation_error_message(
                messages[-1] if messages else "PyMSS separation failed"))
        input_paths = pymss_webui.collect_input_paths(params["inputDir"], params["inputFiles"])
        outputs = []
        pairs = []
        for input_path in input_paths:
            stem = Path(input_path).stem
            vocals = str(Path(params["vocalsOutputDir"]).resolve() / f"{stem}_{spec.desired_suffix}.{params['outputFormat']}")
            instrumental = str(Path(params["instrumentalOutputDir"]).resolve() / f"{stem}_{spec.secondary_suffix}.{params['outputFormat']}")
            outputs += [vocals, instrumental]
            # Structured pair so the UI can hand the instrumental to the
            # final mix (and the vocal to conversion) without guessing
            # which output file is which stem.
            pairs.append({"input": str(input_path), "vocals": vocals, "instrumental": instrumental})
        missing = [path for path in outputs if not Path(path).is_file() or Path(path).stat().st_size == 0]
        if missing:
            raise RuntimeError(f"PyMSS reported success but outputs are missing or empty: {missing}")
        with SEPARATION_LOCK:
            SEPARATION_STATE.update({
                "state": "succeeded", "percent": 100, "outputs": outputs, "pairs": pairs,
                "processed": done.get("processed", 0),
                "detail": messages[-1] if messages else "",
            })
    except Exception as error:
        LOGGER.exception("Audio separation failed")
        with SEPARATION_LOCK:
            SEPARATION_STATE.update({"state": "failed",
                                     "error": _separation_error_message(error)})


@app.post("/api/uvr5/separate")
def uvr5_separate(body: dict):
    global SEPARATION_THREAD
    params = parse_body(UVR_SCHEMA, body)
    if params["outputFormat"] not in OUTPUT_FORMATS or any(type(path) is not str for path in params["inputFiles"]):
        raise HTTPException(400, "Invalid outputFormat or inputFiles")
    if not params["inputDir"] and not params["inputFiles"]:
        raise HTTPException(400, "inputDir or inputFiles is required")
    model_id = require_pymss_model(params["modelName"])
    require_dependencies("audio separation", ["pytorch-core", "librosa-soundfile"])
    with SEPARATION_LOCK:
        if SEPARATION_STATE["state"] == "running":
            raise HTTPException(409, "Audio separation is already running; wait for it or cancel it first")
        SEPARATION_STATE.update({"state": "running", "percent": None, "detail": "",
                                 "results": [], "outputs": [], "pairs": [], "error": "", "processed": 0,
                                 "modelId": model_id})
    SEPARATION_THREAD = threading.Thread(
        target=_run_separation, args=(params, model_id), daemon=True, name="rvc-separation")
    SEPARATION_THREAD.start()
    return envelope("uvr5.separate", "PyMSS separation started; progress arrives via /api/uvr5/status",
                    _separation_snapshot())


@app.get("/api/uvr5/status")
def uvr5_status():
    return envelope("uvr5.status", "PyMSS separation state", _separation_snapshot())


@app.post("/api/uvr5/cancel")
def uvr5_cancel(body: dict):
    parse_body({}, body)
    module = sys.modules.get("tools.pymss_webui")
    stopped = _separation_snapshot()["state"] == "running"
    if module:
        module.stop_pymss_separation()
    return envelope("uvr5.cancel", "PyMSS separation cancellation requested",
                    {"cancellationRequested": stopped, **_separation_snapshot()})


def validate_mix(params):
    """Readable 400/404/409s before any ffmpeg process starts."""
    if params["outputFormat"] not in MIX_FORMATS:
        raise HTTPException(400, "Final mix output format must be wav, mp3 or flac")
    for key in ("vocalGainDb", "instrumentalGainDb"):
        if not -24 <= params[key] <= 12:
            raise HTTPException(400, f"{key} must be between -24 and +12 dB")
    paths = {}
    for key, label in (("vocalPath", "Converted vocal"), ("instrumentalPath", "Instrumental")):
        if not str(params[key]).strip():
            raise HTTPException(400, f"{label} file is required for the final mix")
        path = existing_file(params[key])
        if path.suffix.lower() not in AUDIO_EXTENSIONS:
            raise HTTPException(415, f"{label} file has an unsupported audio extension: {path.name}")
        paths[key] = path
    if paths["vocalPath"] == paths["instrumentalPath"]:
        raise HTTPException(400, "Converted vocal and instrumental must be two different files")
    if not _ffmpeg_executable():
        raise HTTPException(
            409,
            "FFmpeg is not installed, so the final mix cannot run. "
            "Install 'FFmpeg / FFprobe' from System & Dependencies, then try again.",
        )
    return paths


def _mix_output_path(params, vocal_path, instrumental_path):
    output_dir_value = str(params.get("outputDir") or "").strip()
    if output_dir_value:
        output_dir = Path(output_dir_value).expanduser()
        output_dir = (ENGINE_DIR / output_dir).resolve() if not output_dir.is_absolute() else output_dir.resolve()
    else:
        ensure_dirs()
        output_dir = DATA_DIR / "outputs"
    output_dir.mkdir(parents=True, exist_ok=True)
    # Keep a user-chosen name (Persian included); only strip characters a
    # Windows filename cannot carry. Empty means derive from the vocal.
    name = re.sub(r'[<>:"/\\|?*\x00-\x1f]+', "_", str(params.get("outputName") or "").strip()).strip(" .")
    if not name:
        stem = re.sub(r"[^A-Za-z0-9_.-]+", "_", vocal_path.stem)[:60] or "song"
        name = f"{stem}_final_mix"
    output_path = output_dir / f"{name}.{params['outputFormat']}"
    # Never overwrite an input stem or an earlier mix.
    if output_path.exists() or output_path in (vocal_path, instrumental_path):
        output_path = output_dir / f"{name}_{uuid.uuid4().hex[:8]}.{params['outputFormat']}"
    return output_path


def mix_command(params, vocal_path, instrumental_path, output_path):
    """ffmpeg argv: align rate/channels, apply gains, longest length wins."""
    ffmpeg = _ffmpeg_executable()
    if not ffmpeg:
        raise HTTPException(
            409,
            "FFmpeg is not installed, so the final mix cannot run. "
            "Install 'FFmpeg / FFprobe' from System & Dependencies, then try again.",
        )
    def chain(index, gain_db, label):
        return (f"[{index}:a]aresample=48000,"
                f"aformat=sample_fmts=fltp:channel_layouts=stereo,"
                f"volume={float(gain_db):.2f}dB[{label}]")
    graph = ";".join([
        chain(0, params["vocalGainDb"], "vocal"),
        chain(1, params["instrumentalGainDb"], "music"),
        "[vocal][music]amix=inputs=2:duration=longest:dropout_transition=0:normalize=0"
        + (",alimiter=limit=0.95:level=false" if params["preventClipping"] else "")
        + "[mix]",
    ])
    codec = {"wav": ["-c:a", "pcm_s16le"], "flac": ["-c:a", "flac"],
             "mp3": ["-c:a", "libmp3lame", "-b:a", "320k"]}[params["outputFormat"]]
    return [ffmpeg, "-y", "-i", str(vocal_path), "-i", str(instrumental_path),
            "-filter_complex", graph, "-map", "[mix]", "-ar", "48000", "-ac", "2",
            *codec, str(output_path)]


def mix_audio(params):
    paths = validate_mix(params)
    vocal_path, instrumental_path = paths["vocalPath"], paths["instrumentalPath"]
    output_path = _mix_output_path(params, vocal_path, instrumental_path)
    command = mix_command(params, vocal_path, instrumental_path, output_path)
    print("PROGRESS " + json.dumps({"detail": "mixing vocal over instrumental"}), flush=True)
    result = subprocess.run(command, capture_output=True, text=True, timeout=1800, check=False)
    if result.returncode or not output_path.is_file() or not output_path.stat().st_size:
        output_path.unlink(missing_ok=True)
        tail = (result.stderr or result.stdout or "").strip()[-800:]
        raise RuntimeError(f"FFmpeg could not build the final mix. {tail}")
    LOGGER.info("Final mix written: %s (vocal=%s instrumental=%s)",
                output_path, vocal_path, instrumental_path)
    return {"outputPath": str(output_path), "vocalPath": str(vocal_path),
            "instrumentalPath": str(instrumental_path),
            "vocalGainDb": params["vocalGainDb"],
            "instrumentalGainDb": params["instrumentalGainDb"],
            "preventClipping": params["preventClipping"]}


def mix_worker(request_path):
    with Path(request_path).open(encoding="utf-8") as handle:
        params = json.load(handle)
    parse_body(MIX_SCHEMA, params)
    result = mix_audio(params)
    print("RESULT " + json.dumps(result), flush=True)
    return 0


@app.post("/api/mix")
def final_mix(body: dict):
    params = parse_body(MIX_SCHEMA, body)
    validate_mix(params)
    ensure_dirs()
    task_suffix = uuid.uuid4().hex
    request_path = DATA_DIR / "tasks" / f"mix-{task_suffix}.json"
    request_path.write_text(json.dumps(params), encoding="utf-8")
    log_path = DATA_DIR / "logs" / f"final-mix-{task_suffix}.log"
    payload = launch_task(
        "mix.final",
        [[sys.executable, str(Path(__file__).resolve()), "--mix-worker", str(request_path)]],
        log_path, {"RVC_WORKER": "1"}, stages=["final-mix"],
    )
    return envelope("mix.final", "Final mix started; progress and result arrive via /api/tasks", payload)


@app.post("/api/mix/cancel")
def final_mix_cancel(body: dict):
    parse_body({}, body)
    return envelope("mix.final.cancel", "Final mix process tree cancellation requested", stop_task("mix.final"))


CKPT_LOCK = threading.Lock()


def _checkpoint_success(value):
    from train.process_ckpt import i18n
    if value != i18n("成功"):
        raise RuntimeError(value)


def _model_output_name(save_name):
    name = valid_name(save_name, "saveName")
    return name[:-4] if name.lower().endswith(".pth") else name


def _move_ckpt_output(name):
    source = ENGINE_DIR / "assets/weights" / f"{name}.pth"
    target = Path(CONFIG["weightRoot"]).expanduser().resolve() / f"{name}.pth"
    if target.exists():
        raise HTTPException(409, f"Output model already exists: {target}")
    if not source.is_file():
        raise RuntimeError("Upstream reported success but did not create the model")
    target.parent.mkdir(parents=True, exist_ok=True)
    if source != target:
        shutil.move(source, target)
    return target


def _checkpoint_summary(path):
    checkpoint = _load_checkpoint_for_base(path, "model")
    weight = checkpoint.get("weight") if isinstance(checkpoint.get("weight"), dict) else checkpoint.get("model")
    if not isinstance(weight, dict):
        raise HTTPException(409, f"{Path(path).name} has no weight/model tensors")
    metadata = _base_model_metadata(checkpoint)
    return {
        "path": str(path), "version": metadata["version"],
        "sampleRate": metadata["sampleRate"],
        "ifF0": any("emb_pitch" in key for key in weight),
        "info": str(checkpoint.get("info", "")),
        "speakerInfo": checkpoint.get("speaker_info", []),
        "config": checkpoint.get("config", []),
        "shapes": {key: tuple(getattr(value, "shape", ())) for key, value in weight.items()},
    }


def merge_compatibility(model_a, model_b):
    """Real A/B check before merging: metadata, config and tensor shapes.

    Upstream merge() only compares key sets and silently truncates
    emb_g; a version/rate/F0 mismatch would produce a broken model, so
    it is refused here with the exact reasons.
    """
    a, b = _checkpoint_summary(model_a), _checkpoint_summary(model_b)
    reasons = []
    for field, label in (("version", "version"), ("sampleRate", "sample rate"), ("ifF0", "F0")):
        if a[field] != b[field]:
            reasons.append(f"{label} differs: A is {a[field]}, B is {b[field]}")
    if a["config"] and b["config"] and list(a["config"])[:-3] != list(b["config"])[:-3]:
        reasons.append("model config differs (architecture parameters)")
    keys_a, keys_b = set(a["shapes"]), set(b["shapes"])
    if keys_a != keys_b:
        reasons.append(
            f"tensor sets differ: {len(keys_a - keys_b)} only in A, "
            f"{len(keys_b - keys_a)} only in B")
    shape_diffs = [
        key for key in sorted(keys_a & keys_b)
        if a["shapes"][key] != b["shapes"][key] and key != "emb_g.weight"
    ]
    if shape_diffs:
        reasons.append("tensor shapes differ: " + ", ".join(shape_diffs[:8]))
    public = lambda summary: {key: summary[key] for key in
                              ("path", "version", "sampleRate", "ifF0", "info", "speakerInfo")}
    return {"compatible": not reasons, "reasons": reasons,
            "modelA": public(a), "modelB": public(b),
            "speakerRowsA": a["shapes"].get("emb_g.weight", (0,))[0],
            "speakerRowsB": b["shapes"].get("emb_g.weight", (0,))[0]}


@app.post("/api/models/merge-check")
def model_merge_check(body: dict):
    params = parse_body({"modelAPath": str, "modelBPath": str}, body)
    model_a = existing_file(params["modelAPath"], ".pth", CONFIG["weightRoot"])
    model_b = existing_file(params["modelBPath"], ".pth", CONFIG["weightRoot"])
    require_dependencies("model compatibility check", ["pytorch-core"])
    result = merge_compatibility(model_a, model_b)
    summary = ("Models are compatible for merging" if result["compatible"]
               else "Models are NOT compatible: " + "; ".join(result["reasons"]))
    return envelope("ckpt.merge_check", summary, result)


@app.post("/api/models/merge")
def model_merge(body: dict):
    params = parse_body(MERGE_SCHEMA, body)
    if not 0 <= params["alpha"] <= 1 or params["sampleRate"] not in SAMPLE_RATES or params["version"] not in {"v1", "v2"}:
        raise HTTPException(400, "Invalid alpha, sampleRate or version")
    model_a = existing_file(params["modelAPath"], ".pth", CONFIG["weightRoot"])
    model_b = existing_file(params["modelBPath"], ".pth", CONFIG["weightRoot"])
    name = _model_output_name(params["saveName"])
    target = Path(CONFIG["weightRoot"]).expanduser().resolve() / f"{name}.pth"
    upstream_target = ENGINE_DIR / "assets/weights" / f"{name}.pth"
    if target.exists() or upstream_target.exists():
        raise HTTPException(409, f"Output model already exists: {target}")
    require_dependencies("model merging", ["pytorch-core"])
    compatibility = merge_compatibility(model_a, model_b)
    if not compatibility["compatible"]:
        raise HTTPException(409, "Models cannot be merged: " + "; ".join(compatibility["reasons"]))
    if (compatibility["modelA"]["version"] != params["version"]
            or compatibility["modelA"]["sampleRate"] != params["sampleRate"]):
        raise HTTPException(
            409,
            f"Output version/sampleRate must match the models "
            f"({compatibility['modelA']['version']} {compatibility['modelA']['sampleRate']}), "
            f"not {params['version']} {params['sampleRate']}")
    with CKPT_LOCK:
        from train import process_ckpt
        # New upstream merge() takes no f0 argument; it derives pitch
        # use from the merged weights' pitch embedding.
        result = process_ckpt.merge(
            str(model_a), str(model_b), params["alpha"], params["sampleRate"],
            params["info"], name, params["version"],
        )
        _checkpoint_success(result)
        output = _move_ckpt_output(name)
    return envelope("ckpt.merge", "Models merged", {"outputPath": str(output)})


@app.post("/api/models/extract")
def model_extract(body: dict):
    params = parse_body(EXTRACT_MODEL_SCHEMA, body)
    if params["sampleRate"] not in SAMPLE_RATES or params["version"] not in {"v1", "v2"}:
        raise HTTPException(400, "Unsupported sampleRate or version")
    checkpoint = existing_file(params["checkpointPath"], ".pth")
    name = _model_output_name(params["saveName"])
    target = Path(CONFIG["weightRoot"]).expanduser().resolve() / f"{name}.pth"
    upstream_target = ENGINE_DIR / "assets/weights" / f"{name}.pth"
    if target.exists() or upstream_target.exists():
        raise HTTPException(409, f"Output model already exists: {target}")
    require_dependencies("model extraction", ["pytorch-core"])
    with CKPT_LOCK:
        from train.process_ckpt import extract_small_model
        result = extract_small_model(
            str(checkpoint), name, params["sampleRate"], params["info"], params["version"],
        )
        _checkpoint_success(result)
        output = _move_ckpt_output(name)
    return envelope("ckpt.extract", "Inference model extracted", {"outputPath": str(output)})


@app.post("/api/models/inspect")
def model_inspect(body: dict):
    params = parse_body({"modelPath": str}, body)
    model_path = existing_file(params["modelPath"], ".pth", CONFIG["weightRoot"])
    require_dependencies("model inspection", ["pytorch-core"])
    from train.process_ckpt import show_info
    info = show_info(str(model_path))
    if "Traceback (most recent call last)" in info:
        raise RuntimeError(info)
    summary = _checkpoint_summary(model_path)
    metadata = {key: summary[key] for key in
                ("version", "sampleRate", "ifF0", "info", "speakerInfo")}
    return envelope("ckpt.inspect", "Model metadata read",
                    {"modelPath": str(model_path), "info": info, "metadata": metadata})


def _model_in_weight_root(model_path):
    root = Path(CONFIG["weightRoot"]).expanduser().resolve()
    if root not in model_path.parents and model_path.parent != root:
        raise HTTPException(403, "Only models inside the configured model root can be changed here")
    return root


@app.post("/api/models/info")
def model_info_update(body: dict):
    """Edit the embedded info note in place (upstream change_info, atomic)."""
    params = parse_body({"modelPath": str, "info": str}, body)
    if len(params["info"]) > 500:
        raise HTTPException(400, "info must be at most 500 characters")
    model_path = existing_file(params["modelPath"], ".pth", CONFIG["weightRoot"])
    _model_in_weight_root(model_path)
    require_dependencies("model info edit", ["pytorch-core"])
    import torch
    with CKPT_LOCK:
        checkpoint = _load_checkpoint_for_base(model_path, "model")
        checkpoint["info"] = params["info"]
        temporary = model_path.with_suffix(".tmp.pth")
        torch.save(checkpoint, str(temporary))
        os.replace(temporary, model_path)
    LOGGER.info("Model info updated: %s", model_path)
    return envelope("ckpt.info", "Model info updated",
                    {"modelPath": str(model_path), "info": params["info"]})


@app.post("/api/models/delete")
def model_delete(body: dict):
    params = parse_body({"modelPath": str}, body)
    model_path = existing_file(params["modelPath"], ".pth", CONFIG["weightRoot"])
    _model_in_weight_root(model_path)
    model_path.unlink()
    LOGGER.info("Model deleted: %s", model_path)
    return envelope("ckpt.delete", "Model file deleted (its .index was left untouched)",
                    {"modelPath": str(model_path), "deleted": True})


@app.post("/api/models/rename")
def model_rename(body: dict):
    params = parse_body({"modelPath": str, "newName": str}, body)
    model_path = existing_file(params["modelPath"], ".pth", CONFIG["weightRoot"])
    _model_in_weight_root(model_path)
    name = _model_output_name(params["newName"])
    target = model_path.parent / f"{name}.pth"
    if target.exists():
        raise HTTPException(409, f"A model already exists there: {target}")
    model_path.rename(target)
    LOGGER.info("Model renamed: %s -> %s", model_path, target)
    return envelope("ckpt.rename", "Model renamed",
                    {"modelPath": str(target), "previousPath": str(model_path)})



def _assets_summary(root):
    """What a registered assets folder actually provides, counted on disk."""
    inventory = pretrained_inventory()
    hubert_names = ("config.json", "preprocessor_config.json", "pytorch_model.bin")
    hubert_present = sum(1 for name in hubert_names
                         if _file_looks_complete(root / "hubert_base" / name))
    weights = _model_files(root / "weights") if (root / "weights").is_dir() else []
    indices = (sorted((root / "indices").rglob("*.index"))
               if (root / "indices").is_dir() else [])
    pymss_ready = []
    for model_id, entries in PYMSS_MODEL_DOWNLOADS.items():
        if all(_file_looks_complete(root / "pymss_weights" / dest)
               for _rel, dest, _size in entries):
            pymss_ready.append(model_id)
    uvr5_files = (sorted(path.name for path in (root / "uvr5_weights").iterdir()
                         if path.is_file())
                  if (root / "uvr5_weights").is_dir() else [])
    return {
        "assetsRoot": str(root),
        "pretrainedPresent": inventory["presentCount"],
        "pretrainedTotal": inventory["totalCount"],
        "pretrainedVariants": inventory["variants"],
        "hubertPresent": hubert_present, "hubertTotal": len(hubert_names),
        "voiceModels": len(weights), "indices": len(indices),
        "pymssReadyModels": pymss_ready,
        "uvr5Files": uvr5_files,
        # Legacy UVR5 .pth weights are recognised and reported, but the
        # separation engine here is PyMSS; claiming they separate would
        # be a fake green. pymss_weights in the same folder do work.
        "uvr5Note": ("Legacy UVR5 weights found; this app separates with "
                     "PyMSS, so use pymss_weights from the same folder."
                     if uvr5_files else ""),
    }


def register_assets(paths):
    """Register an existing official RVC assets tree for in-place use.

    Accepts the assets folder, the package root containing it, a known
    subfolder (pretrained, pretrained_v2, hubert_base, weights, indices,
    pymss_weights, uvr5_weights), or pretrained .pth files inside a
    pretrained/pretrained_v2 folder. Nothing is copied or downloaded.
    Anything else is rejected with the reason and what to select instead.
    """
    if type(paths) is not list or not paths or not all(
            type(item) is str and item.strip() for item in paths):
        raise HTTPException(
            400,
            "Select your official RVC assets folder (or its pretrained / "
            "pretrained_v2 folder, or pretrained .pth files inside one). / "
            "پوشه‌ی assets پکیج رسمی RVC را انتخاب کن (یا پوشه‌ی pretrained / "
            "pretrained_v2 آن، یا فایل‌های .pth وزن آماده داخل یکی از آن‌ها).")
    roots, rejected = [], []
    for raw in paths:
        path = Path(raw.strip()).expanduser()
        if not path.is_absolute():
            path = (ENGINE_DIR / path)
        path = path.resolve()
        if path.is_file():
            if not PRETRAINED_NAME.match(path.name):
                rejected.append({
                    "path": str(path),
                    "reason": "not a standard pretrained weight name "
                              "(expected e.g. D32k.pth or f0G40k.pth); "
                              "voice models go through Import model"})
                continue
            if path.parent.name.lower() not in {"pretrained", "pretrained_v2"}:
                rejected.append({
                    "path": str(path),
                    "reason": f"{path.name} exists in both v1 and v2, so its "
                              "version cannot be told from the file alone; "
                              "select the pretrained (v1) or pretrained_v2 "
                              "(v2) folder, or the whole assets folder"})
                continue
            if not _file_looks_complete(path):
                rejected.append({
                    "path": str(path),
                    "reason": "file looks incomplete/truncated (not a whole "
                              "checkpoint archive); re-extract or re-download it"})
                continue
            roots.append(path.parent.parent)
        elif path.is_dir():
            if path.name.lower() in ASSETS_SUBDIRS:
                roots.append(path.parent)
            elif any((path / name).is_dir() for name in ASSETS_SUBDIRS):
                roots.append(path)
            elif (path / "assets").is_dir() and any(
                    (path / "assets" / name).is_dir() for name in ASSETS_SUBDIRS):
                roots.append(path / "assets")
            else:
                rejected.append({
                    "path": str(path),
                    "reason": "no RVC asset folders inside (expected "
                              "pretrained, pretrained_v2, hubert_base, "
                              "weights, indices or pymss_weights); select "
                              "the assets folder of the official package"})
        else:
            rejected.append({"path": str(path), "reason": "path does not exist"})
    unique = []
    for root in roots:
        if root not in unique:
            unique.append(root)
    if not unique:
        reasons = "; ".join(f"{item['path']}: {item['reason']}" for item in rejected)
        raise HTTPException(
            400,
            "Nothing was registered. " + reasons +
            " / چیزی ثبت نشد؛ پوشه‌ی assets پکیج رسمی RVC یا پوشه‌ی "
            "pretrained/pretrained_v2 آن را انتخاب کن.")
    if len(unique) > 1:
        raise HTTPException(
            400,
            "The selection spans several assets folders "
            f"({[str(root) for root in unique]}); register one official "
            "package at a time so versions are never mixed.")
    root = unique[0]
    value = dict(CONFIG, assetsRoot=str(root))
    # Older saved configs may lack newer keys; fill from defaults so the
    # strict schema save cannot fail on a missing field.
    for key, fallback in default_config().items():
        value.setdefault(key, fallback)
    save_config(value)
    summary = _assets_summary(root)
    summary["hubertLink"] = _link_hubert_assets()
    summary["rejected"] = rejected
    LOGGER.info(
        "Official assets registered in place: %s (pretrained %d/%d, "
        "hubert %d/%d, voice models %d, indices %d, pymss ready %s)",
        root, summary["pretrainedPresent"], summary["pretrainedTotal"],
        summary["hubertPresent"], summary["hubertTotal"],
        summary["voiceModels"], summary["indices"],
        summary["pymssReadyModels"])
    return summary


@app.post("/api/assets/register")
def assets_register(body: dict):
    params = parse_body({"paths": list}, body)
    summary = register_assets(params["paths"])
    return envelope(
        "assets.register",
        f"Official RVC assets recognised in place: pretrained "
        f"{summary['pretrainedPresent']}/{summary['pretrainedTotal']}, "
        f"HuBERT {summary['hubertPresent']}/{summary['hubertTotal']}, "
        f"{summary['voiceModels']} voice models, {summary['indices']} indices",
        summary)


@app.get("/api/assets/status")
def assets_status():
    root = external_assets_root()
    if root is None:
        return envelope("assets.status", "No official assets folder registered",
                        {"assetsRoot": "", "registered": False})
    summary = _assets_summary(root)
    summary["registered"] = True
    return envelope("assets.status", "Official assets folder registered", summary)


@app.post("/api/models/import")
def model_import(body: dict):
    """Copy a local .pth (and optional .index) into the model root."""
    params = parse_body({"sourcePath": str, "name": str, "indexPath": str}, body)
    source = existing_file(params["sourcePath"], ".pth")
    if PRETRAINED_NAME.match(source.name):
        # A pretrained weight is not a voice model: copying it into the
        # model root made it vanish (the model scan excludes pretrained
        # names and pretrained recognition never looked there). Register
        # its official assets folder in place instead, so all 24 variants
        # and the dependency status recognise it immediately.
        summary = register_assets([str(source)])
        return envelope(
            "ckpt.import",
            f"Pretrained weights recognised in place "
            f"({summary['pretrainedPresent']}/{summary['pretrainedTotal']} "
            f"variants from {summary['assetsRoot']}); nothing was copied",
            {"pretrained": True, "modelPath": str(source), **summary})
    name = valid_name(params["name"].strip() or source.stem, "model name")
    destination_dir = Path(CONFIG["weightRoot"]).expanduser().resolve() / name
    destination_dir.mkdir(parents=True, exist_ok=True)
    target = destination_dir / source.name
    if target.exists():
        raise HTTPException(409, f"Model already imported there: {target}")
    shutil.copy2(source, target)
    imported = [str(target)]
    if params["indexPath"].strip():
        index_source = existing_file(params["indexPath"], ".index")
        index_target = destination_dir / index_source.name
        if not index_target.exists():
            shutil.copy2(index_source, index_target)
        imported.append(str(index_target))
    LOGGER.info("Model imported: %s -> %s", source, target)
    return envelope("ckpt.import", "Local model imported into the model root",
                    {"modelPath": str(target), "destinationDir": str(destination_dir),
                     "imported": imported})


ONNX_OPSETS = {16, 17}


def _export_model_onnx(model_path, output, expected_sr, opset):
    """Export the RVC generator (net_g.infer) to ONNX with a dynamic time axis.

    This upstream ships no ONNX exporter, so the graph is traced directly from
    the checkpoint using the same model construction as infer.rtrvc.get_synthesizer.
    """
    import torch
    from torch import nn

    from infer.module.models import (
        SynthesizerTrnMs256NSFsid,
        SynthesizerTrnMs256NSFsid_nono,
        SynthesizerTrnMs768NSFsid,
        SynthesizerTrnMs768NSFsid_nono,
    )

    checkpoint = torch.load(str(model_path), map_location="cpu")
    weight = checkpoint.get("weight")
    if not isinstance(weight, dict) or "emb_g.weight" not in weight:
        raise HTTPException(400, "Checkpoint has no weight/emb_g.weight; cannot export")
    config = list(checkpoint["config"])
    config[-3] = weight["emb_g.weight"].shape[0]
    if_f0 = int(checkpoint.get("f0", 1))
    version = checkpoint.get("version", "v1")
    if version == "v1":
        model_cls = SynthesizerTrnMs256NSFsid if if_f0 == 1 else SynthesizerTrnMs256NSFsid_nono
    elif version == "v2":
        model_cls = SynthesizerTrnMs768NSFsid if if_f0 == 1 else SynthesizerTrnMs768NSFsid_nono
    else:
        raise HTTPException(400, f"Unknown model version: {version}")
    try:
        tgt_sr = int(checkpoint["config"][-1])
    except (TypeError, ValueError):
        raise HTTPException(400, "Checkpoint config does not carry a numeric sample rate")
    if tgt_sr != expected_sr:
        raise HTTPException(400, f"Model native sample rate is {tgt_sr} Hz but {expected_sr} Hz was requested")

    net_g = model_cls(*config, is_half=False)
    del net_g.enc_q
    net_g.load_state_dict(weight, strict=False)
    net_g = net_g.float().eval()
    net_g.remove_weight_norm()

    frames = 256
    phone_dim = int(net_g.enc_p.emb_phone.in_features)
    phone = torch.randn(1, frames, phone_dim)
    lengths = torch.tensor([frames], dtype=torch.long)
    sid = torch.tensor([0], dtype=torch.long)
    if if_f0 == 1:

        class ExportWrapper(nn.Module):
            def __init__(self, net):
                super().__init__()
                self.net = net

            def forward(self, features, features_length, pitch, pitchf, speaker_id):
                return self.net.infer(features, features_length, pitch, pitchf, speaker_id)[0]

        pitch = torch.randint(1, 256, (1, frames), dtype=torch.long)
        pitchf = torch.rand(1, frames) * 300 + 100
        inputs = (phone, lengths, pitch, pitchf, sid)
        input_names = ["features", "features_length", "pitch", "pitchf", "speaker_id"]
        dynamic_axes = {
            "features": {1: "frames"},
            "pitch": {1: "frames"},
            "pitchf": {1: "frames"},
            "audio": {2: "samples"},
        }
    else:

        class ExportWrapperNoF0(nn.Module):
            def __init__(self, net):
                super().__init__()
                self.net = net

            def forward(self, features, features_length, speaker_id):
                return self.net.infer(features, features_length, speaker_id)[0]

        inputs = (phone, lengths, sid)
        input_names = ["features", "features_length", "speaker_id"]
        dynamic_axes = {"features": {1: "frames"}, "audio": {2: "samples"}}

    try:
        import onnx
    except ImportError as error:
        raise HTTPException(
            409,
            "ONNX export needs the 'onnx' package, which is not installed. "
            "Install 'ONNX Export (onnx)' from System & Dependencies, then try again.",
        ) from error
    wrapper = ExportWrapper(net_g) if if_f0 == 1 else ExportWrapperNoF0(net_g)
    torch.onnx.export(
        wrapper, inputs, str(output),
        input_names=input_names, output_names=["audio"],
        dynamic_axes=dynamic_axes, opset_version=opset, do_constant_folding=True,
    )
    if not output.is_file() or output.stat().st_size == 0:
        raise RuntimeError("ONNX export produced no output file")
    # Verify the graph we just wrote; an unverified export is not success.
    graph = onnx.load(str(output))
    onnx.checker.check_model(graph)
    return {
        "outputPath": str(output),
        "version": version,
        "ifF0": if_f0,
        "sampleRate": tgt_sr,
        "opsetVersion": opset,
        "sizeBytes": output.stat().st_size,
    }


@app.post("/api/models/export-onnx")
def model_export_onnx(body: dict):
    params = parse_body(ONNX_SCHEMA, body)
    if params["opsetVersion"] not in ONNX_OPSETS:
        raise HTTPException(400, "ONNX export supports opset 16 and 17; the generator samples random noise, which needs opset 15 or newer")
    if params["sampleRate"] not in SAMPLE_RATES:
        raise HTTPException(400, "sampleRate must be one of: 32k, 40k, 48k")
    model_path = existing_file(params["sourceModelPath"], ".pth", CONFIG["weightRoot"])
    output = Path(params["outputOnnxPath"]).expanduser()
    if output.suffix.lower() != ".onnx":
        raise HTTPException(400, "outputOnnxPath must end with .onnx")
    output = (ENGINE_DIR / output).resolve() if not output.is_absolute() else output.resolve()
    if output.exists():
        raise HTTPException(409, f"Output file already exists: {output}")
    output.parent.mkdir(parents=True, exist_ok=True)
    require_dependencies("ONNX export", ["pytorch-core", "onnx-export"])
    with CKPT_LOCK:
        result = _export_model_onnx(model_path, output, SAMPLE_RATES[params["sampleRate"]], int(params["opsetVersion"]))
    return envelope("ckpt.export_onnx", "ONNX graph exported", result)


def _size_label(size):
    return f"{size / (1024 * 1024):.1f} MB" if size >= 1024 * 1024 else f"{size / 1024:.1f} KB"


def _modified_label(path):
    return datetime.fromtimestamp(path.stat().st_mtime, timezone.utc).isoformat().replace("+00:00", "Z")


def _sr_label(value):
    text = str(value)
    if text in SAMPLE_RATES:
        return text
    try:
        return {32000: "32k", 40000: "40k", 48000: "48k"}[int(value)]
    except (KeyError, TypeError, ValueError):
        raise ValueError(f"Unknown model sample rate: {value}")


# Official pretrained base weights: assets/pretrained is v1, assets/pretrained_v2
# is v2; each holds f0/no-f0 x G/D x 32k/40k/48k (12 files, 24 in total).
PRETRAINED_NAME = re.compile(r"^(f0)?([GD])(32k|40k|48k)\.pth$", re.IGNORECASE)
PRETRAINED_DIRS = {"v1": "assets/pretrained", "v2": "assets/pretrained_v2"}
# Training checkpoints (G_2333333.pth) and pretrained files are never voice models.
_TRAINING_CKPT_NAME = re.compile(r"^[GD]_\d+\.pth$", re.IGNORECASE)
_MODEL_SCAN_SKIP_DIRS = {"pretrained", "pretrained_v2", "logs", "mute", "__pycache__", ".git"}


def _walk_limited(root, max_depth):
    """Yield files under root up to max_depth directory levels; no symlinks."""
    if not root.is_dir():
        return
    for dirpath, dirnames, filenames in os.walk(root, followlinks=False):
        current = Path(dirpath)
        depth = len(current.relative_to(root).parts) if current != root else 0
        dirnames[:] = sorted(
            name for name in dirnames
            if depth < max_depth and not (current / name).is_symlink()
        )
        for name in sorted(filenames):
            yield current / name


def pretrained_inventory():
    """Map every standard pretrained variant to the user's file, if present.

    Files the user downloaded by hand are recognised in assets/pretrained
    (v1) and assets/pretrained_v2 (v2), including nested copies such as
    pretrained_v2/pretrained_v2/... from an extracted archive. The nearest
    pretrained/pretrained_v2 ancestor decides the version.
    """
    found = {}
    legacy_roots = _legacy_data_roots() if "_legacy_data_roots" in globals() else []
    assets_root = external_assets_root()
    for version, relative in PRETRAINED_DIRS.items():
        roots = [ENGINE_DIR / relative] + [
            legacy / "engine" / relative for legacy in legacy_roots]
        if assets_root is not None:
            # Registered official package, used in place, never copied.
            roots.append(assets_root / Path(relative).name)
        for root in roots:
            for path in _walk_limited(root, 3):
                match = PRETRAINED_NAME.match(path.name)
                if not match or not _file_looks_complete(path):
                    continue
                file_version = version
                for ancestor in path.parents:
                    if ancestor.name == "pretrained_v2":
                        file_version = "v2"
                        break
                    if ancestor.name == "pretrained":
                        file_version = "v1"
                        break
                    if ancestor == root:
                        break
                key = (file_version, bool(match.group(1)), match.group(3).lower(), match.group(2).upper())
                # Prefer the canonical location over a nested/legacy duplicate.
                canonical = ENGINE_DIR / PRETRAINED_DIRS[file_version] / path.name
                if key not in found or path == canonical:
                    found[key] = path
    variants = []
    for version in ("v1", "v2"):
        for if_f0 in (True, False):
            for rate in ("32k", "40k", "48k"):
                for kind in ("G", "D"):
                    path = found.get((version, if_f0, rate, kind))
                    variants.append({
                        "version": version, "ifF0": if_f0, "sampleRate": rate, "kind": kind,
                        "fileName": f"{'f0' if if_f0 else ''}{kind}{rate}.pth",
                        "present": path is not None,
                        "filePath": str(path) if path else "",
                    })
    present = sum(1 for variant in variants if variant["present"])
    return {
        "variants": variants, "presentCount": present, "totalCount": len(variants),
        "downloadable": "all 24 variants (v1/v2, F0/no-F0) from the official "
                        "lj1995/VoiceConversionWebUI repository; hand-placed "
                        "files and a registered official assets folder are "
                        "recognised in place and never re-downloaded",
    }


def _pretrained_path(version, if_f0, sample_rate, kind):
    for variant in pretrained_inventory()["variants"]:
        if (variant["version"], variant["ifF0"], variant["sampleRate"], variant["kind"]) == (version, if_f0, sample_rate, kind):
            return Path(variant["filePath"]) if variant["present"] else None
    return None


def _resolve_pretrained(params, key, kind):
    """Use the user's existing pretrained file; never demand a re-download."""
    value = params[key]
    if not value:
        return None  # explicit train-from-scratch stays allowed
    try:
        return existing_file(value, ".pth")
    except HTTPException:
        pass
    found = _pretrained_path(params["version"], params["ifF0"], params["sampleRate"], kind)
    if found is not None:
        return found
    name = f"{'f0' if params['ifF0'] else ''}{kind}{params['sampleRate']}.pth"
    folder = PRETRAINED_DIRS[params["version"]]
    hint = ("download 'pretrained-all' (or pretrained-v2-f0) from System & Dependencies")
    raise HTTPException(
        409,
        f"Pretrained {kind} weights not found: {value}. Expected {name} for "
        f"{params['version']} {'F0' if params['ifF0'] else 'no-F0'} {params['sampleRate']}; {hint}, "
        "or clear the path to train from scratch.",
    )


def _model_files(weight_root):
    """Voice-model .pth files, recursive to a bounded depth.

    Downloaded voice models commonly arrive as a folder (model .pth plus
    .index and extras), so a top-level-only scan misses them entirely.
    Pretrained folders, training logs and G_/D_ checkpoints are excluded.
    """
    files = []
    if not weight_root.is_dir():
        return files
    for dirpath, dirnames, filenames in os.walk(weight_root, followlinks=False):
        current = Path(dirpath)
        depth = len(current.relative_to(weight_root).parts) if current != weight_root else 0
        dirnames[:] = sorted(
            name for name in dirnames
            if depth < 4 and name.lower() not in _MODEL_SCAN_SKIP_DIRS
            and not (current / name).is_symlink()
        )
        for name in sorted(filenames):
            if not name.lower().endswith(".pth"):
                continue
            if _TRAINING_CKPT_NAME.match(name) or PRETRAINED_NAME.match(name):
                continue
            files.append(current / name)
    return sorted(files)


def model_inventory():
    # Finished clone weights/indices belong in the user's chosen folders
    # even when training finished while the app was closed.
    synced_outputs = _sync_training_outputs()
    models, checkpoints, indices, errors = [], [], [], []
    weight_root = Path(CONFIG["weightRoot"]).expanduser().resolve()
    # The engine's own weights folder is always scanned too: training
    # writes the finished clone there first, and a custom/stale weightRoot
    # must never make the user's own clone invisible in conversion.
    model_roots = [weight_root]
    engine_weights = (ENGINE_DIR / "assets/weights").resolve()
    if engine_weights not in model_roots:
        model_roots.append(engine_weights)
    assets_root = external_assets_root()
    if assets_root is not None and (assets_root / "weights").is_dir():
        external_weights = (assets_root / "weights").resolve()
        if external_weights not in model_roots:
            model_roots.append(external_weights)
    model_files = []
    seen_models = set()
    for root in model_roots:
        for path in _model_files(root):
            if path.resolve() not in seen_models:
                seen_models.add(path.resolve())
                model_files.append((path, root))
    per_folder = {}
    for path, _root in model_files:
        per_folder[path.parent] = per_folder.get(path.parent, 0) + 1
    for path, root in model_files:
        relative = path.relative_to(root)
        if path.parent == root:
            name = path.stem
        elif per_folder[path.parent] == 1:
            name = str(relative.parent)
        else:
            # Several .pth in one folder: each is listed, folder + file.
            name = f"{relative.parent} / {path.stem}"
        model = {
            "id": hashlib.sha1(str(path).encode()).hexdigest()[:16], "name": name,
            "fileName": path.name, "filePath": str(path), "relativePath": str(relative),
            "version": "unknown", "sampleRate": "unknown", "ifF0": None,
            "metadataKnown": False, "associatedIndexPath": "", "speakerInfo": [],
            "sizeLabel": _size_label(path.stat().st_size), "modifiedLabel": _modified_label(path),
            "note": "",
        }
        try:
            checkpoint = _torch_load(path)
            version = checkpoint.get("version", "v1")
            if version not in {"v1", "v2"}:
                raise ValueError(f"Unknown model version: {version}")
            model_config = checkpoint.get("config") or [None]
            model.update({
                "version": version,
                "sampleRate": _sr_label(checkpoint.get("sr") if checkpoint.get("sr") is not None else model_config[-1]),
                "ifF0": bool(checkpoint.get("f0", 1)), "metadataKnown": True,
                "note": str(checkpoint.get("info", "")),
                "speakerInfo": [
                    {"id": int(item["id"]), "name": str(item["name"])}
                    for item in checkpoint.get("speaker_info", [])
                    if isinstance(item, dict) and "id" in item and "name" in item
                ],
            })
        except ModuleNotFoundError:
            # Without torch the file is still identified; metadata is
            # honestly unknown instead of the model vanishing from the list.
            model["note"] = "Metadata unread: PyTorch Core is not installed (System & Dependencies)"
        except Exception as error:
            # A model whose metadata cannot be read still exists; dropping
            # it made the scanned list empty although the clone was there.
            errors.append({"filePath": str(path), "error": f"{type(error).__name__}: {error}"})
            model["note"] = f"Metadata unread: {type(error).__name__}: {error}"
        models.append(model)
    logs_root = ENGINE_DIR / "logs"
    for exp_dir in sorted(path for path in logs_root.iterdir() if path.is_dir()) if logs_root.is_dir() else []:
        try:
            config = json.loads((exp_dir / "config.json").read_text(encoding="utf-8")) if (exp_dir / "config.json").is_file() else {}
            adapter = config.get("adapter", {})
            version = adapter.get("version", "v2" if (exp_dir / "3_feature768").is_dir() else "v1")
            sample_rate = adapter.get("sampleRate", _sr_label(config.get("data", {}).get("sampling_rate", 40000)))
            for generator in sorted(exp_dir.glob("G_*.pth")):
                step_text = generator.stem[2:]
                if not step_text.isdigit():
                    continue
                step = int(step_text)
                epoch, if_f0 = None, bool(adapter["ifF0"]) if "ifF0" in adapter else None
                try:
                    data = _torch_load(generator)
                    epoch = int(data.get("iteration", 0))
                    weights = data.get("model", {})
                    if if_f0 is None:
                        if_f0 = any("emb_pitch" in key for key in weights)
                    if step == 2333333:
                        extracted = sorted(weight_root.glob(f"{exp_dir.name}_e{epoch}_s*.pth"))
                        match = re.search(r"_s(\d+)\.pth$", extracted[-1].name) if extracted else None
                        step = int(match.group(1)) if match else -1
                except ModuleNotFoundError:
                    pass  # checkpoint still listed; epoch/F0 honestly unknown
                discriminator = exp_dir / f"D_{step_text}.pth"
                checkpoints.append({
                    "id": hashlib.sha1(str(generator).encode()).hexdigest()[:16], "expName": exp_dir.name,
                    "generatorFile": str(generator), "discriminatorFile": str(discriminator) if discriminator.is_file() else "",
                    "epoch": epoch, "step": step, "stepAvailable": step >= 0, "sampleRate": sample_rate,
                    "version": version, "ifF0": if_f0, "sizeLabel": _size_label(generator.stat().st_size),
                })
        except Exception as error:
            errors.append({"filePath": str(exp_dir), "error": f"{type(error).__name__}: {error}"})
    index_roots = []
    extra_index_roots = []
    if assets_root is not None:
        extra_index_roots = [assets_root / "indices", assets_root / "weights"]
    for root in (Path(CONFIG["indexRoot"]).expanduser(), ENGINE_DIR / "assets/indices", logs_root, weight_root, *extra_index_roots):
        root = root.resolve()
        if root.is_dir() and root not in index_roots:
            index_roots.append(root)
    seen_indices = set()
    for root in index_roots:
        for path in sorted(root.rglob("*.index")):
            resolved = path.resolve()
            if resolved in seen_indices:
                continue
            seen_indices.add(resolved)
            version = "v2" if "v2" in path.name else "v1" if "v1" in path.name else "unknown"
            vector_count = "unknown"
            try:
                import faiss
                index = faiss.read_index(str(path))
                version = {256: "v1", 768: "v2"}.get(index.d) or version
                if version == "unknown":
                    raise ValueError(f"Unknown index dimension: {index.d}")
                vector_count = str(index.ntotal)
            except ModuleNotFoundError:
                pass  # identified by file; dimension unread without Faiss
            except Exception as error:
                errors.append({"filePath": str(path), "error": f"{type(error).__name__}: {error}"})
                continue
            added_match = re.search(r"added_(?:IVF\d+_Flat_nprobe_\d+|FlatL2)_(.+?)_v[12](?:_spkid\d+)?\.index$", path.name)
            exp_name = (added_match.group(1) if added_match else
                        path.name.split("_added_")[0] if "_added_" in path.name
                        else path.parent.name)
            indices.append({
                "id": hashlib.sha1(str(resolved).encode()).hexdigest()[:16], "fileName": path.name,
                "filePath": str(resolved), "expName": exp_name, "version": version,
                "vectorCount": vector_count, "sizeLabel": _size_label(path.stat().st_size),
            })
    for model in models:
        folder = Path(model["filePath"]).parent
        same_folder = [item for item in indices if Path(item["filePath"]).parent == folder]
        model_stem = Path(model["fileName"]).stem
        ranked = sorted(same_folder, key=lambda item: (
            0 if model_stem in item["fileName"] else 1 if "_added_" in item["fileName"] else 2,
            item["fileName"],
        ))
        if ranked:
            model["associatedIndexPath"] = ranked[0]["filePath"]
            continue
        matches = [item for item in indices if model_stem in item["fileName"] or item["expName"] == re.sub(r"_e\d+_s\d+$", "", model_stem)]
        if matches:
            model["associatedIndexPath"] = matches[0]["filePath"]
    # Newest clone first, so conversion can auto-select the fresh model.
    models.sort(key=lambda item: Path(item["filePath"]).stat().st_mtime, reverse=True)
    indices.sort(key=lambda item: Path(item["filePath"]).stat().st_mtime, reverse=True)
    pretrained = pretrained_inventory()
    LOGGER.info(
        "Model scan: %d models, %d checkpoints, %d indices, %d errors, "
        "pretrained %d/%d recognised (weight root %s)",
        len(models), len(checkpoints), len(indices), len(errors),
        pretrained["presentCount"], pretrained["totalCount"], weight_root,
    )
    for entry in errors:
        LOGGER.warning("Model scan could not read %s: %s", entry["filePath"], entry["error"])
    return {
        "models": models, "checkpoints": checkpoints, "indices": indices, "errors": errors,
        "pretrained": pretrained, "syncedOutputs": synced_outputs,
    }


@app.get("/api/models/inventory")
def models_inventory():
    return envelope("models.scan", "Model, checkpoint and index files scanned", model_inventory())


MODEL_DOWNLOAD_EXTENSIONS = {".pth", ".index", ".zip"}


def _hf_repo_file_entries(repo_id):
    """Downloadable files in a Hugging Face repo, with sizes when known."""
    if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_.-]*/[A-Za-z0-9][A-Za-z0-9_.-]*", repo_id or ""):
        raise HTTPException(400, "Invalid Hugging Face repository id; use owner/name")
    url = f"https://huggingface.co/api/models/{repo_id}?blobs=true"
    request = urllib.request.Request(url, headers={"User-Agent": "PeDitX-RVC-Studio/0.1.14"})
    try:
        with DOWNLOAD_OPENER.open(request, timeout=30) as response:
            data = json.loads(response.read().decode("utf-8"))
    except Exception as error:
        raise _download_error(url, error) from error
    files = []
    for sibling in data.get("siblings", []):
        name = sibling.get("rfilename", "")
        if Path(name).suffix.lower() in MODEL_DOWNLOAD_EXTENSIONS:
            size = sibling.get("size")
            files.append({"path": name,
                          "sizeBytes": size if isinstance(size, int) else None,
                          "sizeLabel": _size_label(size) if isinstance(size, int) else "unknown size"})
    if not files:
        raise HTTPException(404, f"No .pth, .index or .zip model files in Hugging Face repo {repo_id}")
    return files


def _hf_repo_files(repo_id):
    return [entry["path"] for entry in _hf_repo_file_entries(repo_id)]


def _extract_model_zip(archive, destination_dir):
    """Extract a downloaded model zip, refusing traversal and huge packs."""
    extracted = []
    with zipfile.ZipFile(archive) as bundle:
        members = [m for m in bundle.infolist() if not m.is_dir()]
        if sum(m.file_size for m in members) > 4 * 1024**3:
            raise RuntimeError("Model archive exceeds the extraction safety limit")
        for member in members:
            name = _safe_archive_name(member.filename)
            if Path(name).suffix.lower() not in {".pth", ".index"}:
                continue
            target = destination_dir.joinpath(*PurePosixPath(name).parts)
            target.parent.mkdir(parents=True, exist_ok=True)
            with bundle.open(member) as source, target.open("wb") as output:
                shutil.copyfileobj(source, output, 1024 * 1024)
            extracted.append(str(target))
    if not extracted:
        raise RuntimeError("Model archive contains no .pth or .index files")
    return extracted


def download_voice_model(body):
    """Download a voice model from a direct link or a Hugging Face repo.

    Files land in a folder named by the user inside the configured model
    root (weightRoot), downloads resume through _stream_download, zips are
    extracted in place, and the refreshed inventory is returned so the new
    folder model (with its .index) is recognised immediately.
    """
    params = parse_body({"source": str, "name": str, "files": list}, body)
    source = params["source"].strip()
    name = valid_name(params["name"].strip(), "model name")
    if not source:
        raise HTTPException(400, "Give a direct download link or a Hugging Face repository id (owner/name)")
    destination_dir = Path(CONFIG["weightRoot"]).expanduser().resolve() / name
    operation_id = f"model-download:{name}"
    with DOWNLOADS_LOCK:
        if DOWNLOADS:
            active = next(iter(DOWNLOADS))
            raise HTTPException(409, f"{active} is already downloading/installing; operations run one at a time, wait for it to finish or cancel it first.")
        event = threading.Event()
        DOWNLOADS[operation_id] = event
    downloaded, extracted = [], []
    try:
        destination_dir.mkdir(parents=True, exist_ok=True)
        if source.startswith("https://"):
            filename = Path(urllib.parse.urlparse(source).path).name
            if Path(filename).suffix.lower() not in MODEL_DOWNLOAD_EXTENSIONS:
                raise HTTPException(400, "Direct link must point to a .pth, .index or .zip file")
            target = destination_dir / filename
            if not _file_looks_complete(target):
                _stream_download(source, target, event)
            downloaded.append(str(target))
            if target.suffix.lower() == ".zip":
                extracted = _extract_model_zip(target, destination_dir)
        else:
            available = _hf_repo_files(source)
            selected = [str(item) for item in params["files"]]
            if selected:
                unknown = [item for item in selected if item not in available]
                if unknown:
                    raise HTTPException(400, f"Selected files are not in {source}: {unknown}")
                available = selected
            for relative in available:
                if Path(relative).suffix.lower() not in MODEL_DOWNLOAD_EXTENSIONS:
                    continue
                target = destination_dir.joinpath(*PurePosixPath(_safe_archive_name(relative)).parts)
                if not _file_looks_complete(target):
                    url = f"https://huggingface.co/{source}/resolve/main/{urllib.parse.quote(relative)}"
                    _stream_download(url, target, event)
                downloaded.append(str(target))
                if target.suffix.lower() == ".zip":
                    extracted += _extract_model_zip(target, destination_dir)
        inventory = model_inventory()
        recognised = [m for m in inventory["models"] if Path(m["filePath"]).parent == destination_dir
                      or destination_dir in Path(m["filePath"]).parents]
        LOGGER.info("Voice model downloaded: %s from %s (%d files, %d recognised)",
                    name, source, len(downloaded), len(recognised))
        return {"name": name, "destinationDir": str(destination_dir),
                "downloaded": downloaded, "extracted": extracted,
                "models": recognised, "inventory": inventory}
    except Exception as error:
        LOGGER.error("Voice model download failed: %s from %s: %s: %s",
                     name, source, type(error).__name__, error)
        raise
    finally:
        with DOWNLOADS_LOCK:
            DOWNLOADS.pop(operation_id, None)
            DOWNLOAD_PROGRESS.pop(operation_id, None)


MODEL_DOWNLOAD_STATE = {"state": "idle", "detail": "", "error": "", "result": None}
MODEL_DOWNLOAD_THREAD = None


def _model_download_worker(body):
    try:
        result = download_voice_model(body)
        # Inventory is large; the UI refreshes it after completion.
        result = {key: value for key, value in result.items() if key != "inventory"}
        with DOWNLOADS_LOCK:
            MODEL_DOWNLOAD_STATE.update({"state": "succeeded", "result": result, "error": ""})
    except Exception as error:
        with DOWNLOADS_LOCK:
            MODEL_DOWNLOAD_STATE.update({
                "state": "cancelled" if "cancelled" in str(error) else "failed",
                "error": f"{type(error).__name__}: {error}"[:800]})


@app.post("/api/models/hf-files")
def models_hf_files(body: dict):
    params = parse_body({"repoId": str}, body)
    files = _hf_repo_file_entries(params["repoId"].strip())
    return envelope("models.hf_files", "Hugging Face repository files listed",
                    {"repoId": params["repoId"].strip(), "files": files})


@app.post("/api/models/download")
def models_download(body: dict):
    global MODEL_DOWNLOAD_THREAD
    parse_body({"source": str, "name": str, "files": list}, body)
    with DOWNLOADS_LOCK:
        if MODEL_DOWNLOAD_STATE["state"] == "running" or DOWNLOADS:
            raise HTTPException(409, "A download/install operation is already running; "
                                     "wait for it or cancel it first")
        MODEL_DOWNLOAD_STATE.update({"state": "running", "detail": "", "error": "",
                                     "result": None})
    MODEL_DOWNLOAD_THREAD = threading.Thread(
        target=_model_download_worker, args=(body,), daemon=True,
        name="rvc-model-download")
    MODEL_DOWNLOAD_THREAD.start()
    return envelope("models.download",
                    "Voice model download started; progress arrives via "
                    "/api/models/download/status",
                    {"state": "running"})


@app.get("/api/models/download/status")
def models_download_status():
    with DOWNLOADS_LOCK:
        state = dict(MODEL_DOWNLOAD_STATE)
    state["progress"] = download_progress_snapshot()
    return envelope("models.download.status", "Voice model download state", state)


@app.post("/api/models/download/cancel")
def models_download_cancel(body: dict):
    parse_body({}, body)
    with DOWNLOADS_LOCK:
        for key, event in DOWNLOADS.items():
            if key.startswith("model-download:"):
                event.set()
    return envelope("models.download.cancel",
                    "Model download cancellation requested; the partial file "
                    "is kept so the next download resumes it",
                    {"cancellationRequested": True})


def _command_version(binary):
    # The app's own FFmpeg install lives in DATA_DIR/bin and is not on PATH;
    # check there first so a correctly installed pack is not reported missing.
    bundled = DATA_DIR / "bin" / (f"{binary}.exe" if os.name == "nt" else binary)
    executable = str(bundled) if bundled.is_file() else shutil.which(binary)
    if not executable:
        return "Missing (not installed in the app folder and not on PATH)"
    try:
        result = subprocess.run([executable, "-version"], capture_output=True, text=True, timeout=5, check=False)
        first_line = (result.stdout or result.stderr).splitlines()[0]
        return f"Available ({executable}: {first_line})" if result.returncode == 0 else f"Error (exit {result.returncode}): {first_line}"
    except (OSError, subprocess.TimeoutExpired, IndexError) as error:
        return f"Unavailable: {type(error).__name__}: {error}"


def _ram_total():
    try:
        if os.name == "nt":
            # Windows has no os.sysconf; ask the OS directly. Without this
            # the probe always reported RAM as "Unavailable" on the only
            # platform this app targets.
            import ctypes

            class _MemoryStatus(ctypes.Structure):
                _fields_ = [
                    ("dwLength", ctypes.c_ulong),
                    ("dwMemoryLoad", ctypes.c_ulong),
                    ("ullTotalPhys", ctypes.c_ulonglong),
                    ("ullAvailPhys", ctypes.c_ulonglong),
                    ("ullTotalPageFile", ctypes.c_ulonglong),
                    ("ullAvailPageFile", ctypes.c_ulonglong),
                    ("ullTotalVirtual", ctypes.c_ulonglong),
                    ("ullAvailVirtual", ctypes.c_ulonglong),
                    ("ullAvailExtendedVirtual", ctypes.c_ulonglong),
                ]

            status = _MemoryStatus()
            status.dwLength = ctypes.sizeof(_MemoryStatus)
            if not ctypes.windll.kernel32.GlobalMemoryStatusEx(ctypes.byref(status)):
                return "Unavailable"
            return f"{status.ullTotalPhys / 1024**3:.1f} GiB"
        if hasattr(os, "sysconf"):
            value = os.sysconf("SC_PAGE_SIZE") * os.sysconf("SC_PHYS_PAGES")
        else:
            return "Unavailable"
        return f"{value / 1024**3:.1f} GiB"
    except Exception:
        return "Unavailable"


def _cpu_info():
    model = platform.processor() or platform.machine()
    if os.name == "nt":
        # platform.processor() on Windows is a family string, not the CPU
        # name; the registry carries the real ProcessorNameString.
        try:
            import winreg

            with winreg.OpenKey(
                winreg.HKEY_LOCAL_MACHINE,
                r"HARDWARE\DESCRIPTION\System\CentralProcessor\0",
            ) as key:
                name = str(winreg.QueryValueEx(key, "ProcessorNameString")[0]).strip()
            if name:
                model = name
        except Exception:
            pass
    flags = []
    if Path("/proc/cpuinfo").is_file():
        text = Path("/proc/cpuinfo").read_text(encoding="utf-8", errors="replace")
        for line in text.splitlines():
            if line.lower().startswith(("model name", "hardware")):
                model = line.split(":", 1)[1].strip()
                break
        flag_line = next((line for line in text.splitlines() if line.startswith(("flags", "Features"))), "")
        present = set(flag_line.split())
        flags = [name for name in ("avx2", "fma", "avx512f", "neon", "asimd") if name in present]
    return model, f"{platform.machine()} · {os.cpu_count() or 1} logical CPUs" + (" · " + "/".join(flags) if flags else "")


def _nvidia_smi_gpu():
    """Physical NVIDIA GPU via nvidia-smi — the driver answers even when the
    installed PyTorch build has no CUDA support, so hardware detection never
    depends on torch.cuda.is_available()."""
    if not shutil.which("nvidia-smi"):
        return None
    try:
        result = subprocess.run(
            ["nvidia-smi", "--query-gpu=name,memory.total,driver_version", "--format=csv,noheader,nounits"],
            capture_output=True, text=True, timeout=5, check=False)
    except (OSError, subprocess.TimeoutExpired):
        return None
    if result.returncode != 0 or not result.stdout.strip():
        return None
    try:
        name, memory_mib, driver = [part.strip() for part in result.stdout.strip().splitlines()[0].split(",")]
    except (ValueError, IndexError):
        return None
    try:
        vram = f"{float(memory_mib) / 1024:.1f} GiB"
    except ValueError:
        vram = "Unavailable"
    return {"gpuModel": name, "vramTotal": vram, "gpuDriverVersion": driver or "Unavailable"}


def _windows_gpu_info():
    """Physical GPU on Windows via CIM, for AMD/Intel cards and machines
    where neither CUDA nor nvidia-smi answers. Returns None when unknown."""
    if os.name != "nt":
        return None
    try:
        result = subprocess.run(
            ["powershell", "-NoProfile", "-NonInteractive", "-Command",
             "Get-CimInstance Win32_VideoController | "
             "Select-Object -First 1 Name,AdapterRAM,DriverVersion | ConvertTo-Json -Compress"],
            capture_output=True, text=True, timeout=10, check=False)
        if result.returncode != 0 or not result.stdout.strip():
            return None
        data = json.loads(result.stdout)
        if isinstance(data, list):
            data = data[0] if data else {}
        name = str(data.get("Name") or "").strip()
        if not name:
            return None
        lowered = name.lower()
        vendor = ("nvidia" if "nvidia" in lowered else
                  "amd" if ("amd" in lowered or "radeon" in lowered) else
                  "intel" if "intel" in lowered else "unknown")
        ram = data.get("AdapterRAM")
        vram = f"{float(ram) / 1024**3:.1f} GiB" if isinstance(ram, (int, float)) and ram > 0 else "Unavailable"
        return {"gpuVendor": vendor, "gpuModel": name, "vramTotal": vram,
                "gpuDriverVersion": str(data.get("DriverVersion") or "Unavailable")}
    except Exception:
        return None


def system_profile():
    system = "windows" if platform.system() == "Windows" else "unprobed"
    machine = platform.machine().lower()
    architecture = "arm64" if machine in {"arm64", "aarch64"} else "x86_64" if machine in {"x86_64", "amd64"} else "unprobed"
    cpu_model, cpu_capabilities = _cpu_info()
    profile = {
        "id": "local", "label": f"{platform.system()} {platform.release()}", "isProbed": True,
        "os": system, "osVersion": platform.platform(), "architecture": architecture,
        "cpuModel": cpu_model, "cpuCapabilities": cpu_capabilities, "ramTotal": _ram_total(),
        "gpuVendor": "none", "gpuModel": "None detected", "vramTotal": "0 GiB", "gpuDriverVersion": "N/A",
        "acceleratorBackend": "cpu", "acceleratorVersion": "CPU", "acceleratorCompatibility": "CPU inference supported",
        "pythonVersion": platform.python_version(), "pytorchVersion": "Unavailable", "torchaudioVersion": "Unavailable",
        "ffmpegStatus": _command_version("ffmpeg"), "ffprobeStatus": _command_version("ffprobe"),
        "pretrainedWeightsStatus": "0 / 24 pretrained files recognised (v2 F0: 0 / 6)",
    }
    try:
        import torch
        profile["pytorchVersion"] = torch.__version__
        try:
            import torchaudio
            profile["torchaudioVersion"] = torchaudio.__version__
        except Exception as error:
            profile["torchaudioVersion"] = f"Unavailable: {type(error).__name__}: {error}"
        if torch.cuda.is_available():
            properties = torch.cuda.get_device_properties(0)
            profile.update({
                "gpuVendor": "nvidia",
                "gpuModel": torch.cuda.get_device_name(0), "vramTotal": f"{properties.total_memory / 1024**3:.1f} GiB",
                "acceleratorBackend": "cuda",
                "acceleratorVersion": getattr(torch.version, "cuda", None) or "Unknown",
                "acceleratorCompatibility": "Available to the installed PyTorch runtime",
            })
            if profile["gpuVendor"] == "nvidia" and shutil.which("nvidia-smi"):
                result = subprocess.run(["nvidia-smi", "--query-gpu=driver_version", "--format=csv,noheader"], capture_output=True, text=True, timeout=5)
                profile["gpuDriverVersion"] = result.stdout.strip() or "Unavailable"
        elif system == "windows":
            try:
                import torch_directml
                torch_directml.device(torch_directml.default_device())
                profile.update({"gpuVendor": "unknown", "gpuModel": "DirectML adapter", "vramTotal": "Unavailable", "acceleratorBackend": "directml", "acceleratorVersion": getattr(torch_directml, "__version__", "Unknown"), "acceleratorCompatibility": "DirectML device created successfully"})
            except Exception:
                pass
    except Exception as error:
        profile["pytorchVersion"] = f"Unavailable: {type(error).__name__}: {error}"
        profile["acceleratorCompatibility"] = "PyTorch import failed; CPU backend unavailable until runtime is repaired"
    if profile["gpuVendor"] == "none":
        nvidia_hw = _nvidia_smi_gpu()
        if nvidia_hw is not None:
            # A physical NVIDIA card is present, but no PyTorch accelerator is
            # active (CPU wheel, or torch not installed yet). Report the hardware
            # honestly and point at the CUDA wheel instead of pretending the
            # machine has no GPU. acceleratorBackend stays "cpu" — that is what
            # the runtime actually uses until the CUDA wheel is installed.
            profile.update({"gpuVendor": "nvidia", **nvidia_hw})
            profile["acceleratorCompatibility"] = (
                "NVIDIA GPU detected via nvidia-smi, but the installed PyTorch runtime has no CUDA support; "
                "install the CUDA PyTorch wheel (GPU Acceleration) to enable GPU inference and training"
            )
    if profile["gpuVendor"] == "none":
        windows_gpu = _windows_gpu_info()
        if windows_gpu is not None:
            profile.update(windows_gpu)
            if profile["acceleratorBackend"] == "cpu":
                profile["acceleratorCompatibility"] = (
                    "GPU detected, but the installed PyTorch runtime uses the CPU; "
                    "install the CUDA wheel (NVIDIA) or DirectML runtime to use it"
                )
    try:
        inventory = pretrained_inventory()
        v2_f0_present = sum(
            1 for v in inventory["variants"] if v["version"] == "v2" and v["ifF0"] and v["present"])
        profile["pretrainedWeightsStatus"] = (
            f"{inventory['presentCount']} / {inventory['totalCount']} pretrained files recognised "
            f"(v2 F0: {v2_f0_present} / 6)"
        )
    except Exception as error:
        profile["pretrainedWeightsStatus"] = f"Unavailable: {type(error).__name__}: {error}"
    profile["label"] = f"{platform.system()} · {profile['gpuModel']} · {profile['acceleratorBackend'].upper()}"
    return profile


@app.post("/api/system/probe")
def probe_system(body: dict):
    parse_body({}, body)
    return envelope("system.probe", "Local system probed", system_profile())


DEPENDENCY_IDS = {
    "python-runtime", "pytorch-core", "fairseq-core", "hubert-base", "astraf0-weights", "faiss-index",
    "pretrained-v2-f0", "pretrained-all", "training-toolkit", "cuda-pytorch-wheel",
    "directml-runtime", "ffmpeg-ffprobe", "onnx-export",
    "librosa-soundfile", "sounddevice-portaudio", "uvr5-weights-pack",
}
HF_ROOT = "https://huggingface.co/lj1995/VoiceConversionWebUI/resolve/main"
SOURCE_PAGES = {
    "hubert-base": "https://huggingface.co/lj1995/VoiceConversionWebUI/tree/main/hubert_base", "astraf0-weights": ASTRAF0_URL,
    "pretrained-v2-f0": "https://huggingface.co/lj1995/VoiceConversionWebUI/tree/main/pretrained_v2",
    "pretrained-all": "https://huggingface.co/lj1995/VoiceConversionWebUI/tree/main/pretrained",
    "ffmpeg-ffprobe": f"{HF_ROOT}/ffmpeg.exe",
    "uvr5-weights-pack": "https://huggingface.co/baicai1145/pymss",
}
DESTINATION_LABELS = {
    "hubert-base": "assets/hubert_base", "astraf0-weights": "assets/astraf0.pt",
    "pretrained-v2-f0": "assets/pretrained_v2", "pretrained-all": "assets/pretrained",
    "ffmpeg-ffprobe": "bin/ffmpeg",
    "uvr5-weights-pack": "assets/pymss_weights",
}
FILE_DEPENDENCIES = set(SOURCE_PAGES)
# Pip packages for module dependencies; pins follow the proven Windows runtime
# recipe (torch 2.4.1 family). CPU is the default fallback; the CUDA wheel is
# installed from the matching PyTorch index when the user picks it.
CPU_TORCH_INDEX = "https://download.pytorch.org/whl/cpu"
CUDA_TORCH_INDEX = "https://download.pytorch.org/whl/cu124"
MODULE_INDEX_URLS = {"cuda-pytorch-wheel": CUDA_TORCH_INDEX}
MODULE_DEPENDENCIES = {
    # numba/threadpoolctl power the AstraF0 CPU fast path
    # (infer/astraf0_cpu); without them it silently falls back to the
    # slower PyTorch pitch path, so they ship with the core runtime
    # every conversion/realtime/extraction gate already requires.
    "pytorch-core": ["torch==2.4.1+cpu", "torchaudio==2.4.1+cpu", "numpy>=1.26.4,<2",
                     "numba>=0.60,<1", "threadpoolctl>=3.5,<4"],
    "cuda-pytorch-wheel": ["torch==2.4.1+cu124", "torchaudio==2.4.1+cu124", "numpy>=1.26.4,<2"],
    # The upstream py3.12 engine uses transformers for HuBERT; fairseq and
    # omegaconf are no longer imported. The id is kept for API compatibility.
    "fairseq-core": ["transformers>=4.49.0,<4.50"],
    "faiss-index": ["faiss-cpu>=1.13.0,<2", "numpy>=1.26.4,<2"],
    "training-toolkit": ["tensorboard>=2.19.0", "scipy>=1.13.1,<2", "scikit-learn>=1.6.0,<2", "matplotlib>=3.8.2,<4"],
    "librosa-soundfile": [
        "librosa>=0.10.2,<0.11", "soundfile>=0.13.0,<1", "av>=15.1.0,<16",
        "ffmpeg-python>=0.2.0,<1", "PyYAML>=6.0", "tqdm>=4.67.0,<5",
    ],
    "sounddevice-portaudio": ["sounddevice>=0.5.0,<1"],
    "directml-runtime": ["torch-directml==0.2.5.dev240914"],
    # torch.onnx.export needs the onnx package; without it the export
    # control was broken, so it is a real installable dependency now.
    "onnx-export": ["onnx>=1.16,<2"],
}
# Dependencies this runtime cannot fulfil; explicit errors instead of silent
# no-ops. This is a Windows-only app: CUDA and DirectML are the GPU paths.
UNSUPPORTED_DEPENDENCIES = {
    "python-runtime": "The Python runtime is downloaded and managed automatically by the app",
}
DOWNLOADS = {}
DOWNLOADS_LOCK = threading.RLock()
DOWNLOAD_PROGRESS = {}
INSTALL_ALL_STATE = {"state": "idle", "current": "", "completed": [],
                     "failed": [], "optionalFailed": [], "total": 0, "detail": ""}
# The real cause of the last failed install/download per dependency
# (host, HTTP reason, pip tail). Status used to show only the follow-up
# "missing files" verification line, hiding why the download failed.
LAST_DEPENDENCY_ERRORS = {}
# Free space each dependency needs on the data drive before its download or
# pip install starts (download + installed copy + staging headroom). The
# staged CUDA swap keeps the live torch and a second full copy, so it is
# the largest; starting it on a nearly full C: drive used to die mid-pip
# with a raw "Errno 28 No space left on device".
_GIB = 1024 ** 3
DEPENDENCY_DISK_REQUIREMENTS = {
    "cuda-pytorch-wheel": 10 * _GIB,
    "pytorch-core": 3 * _GIB,
    "directml-runtime": 1 * _GIB,
    "training-toolkit": 2 * _GIB,
    "fairseq-core": 1 * _GIB,
    "faiss-index": _GIB // 2,
    "librosa-soundfile": 1 * _GIB,
    "onnx-export": _GIB // 2,
    "sounddevice-portaudio": _GIB // 4,
    "hubert-base": 1 * _GIB,
    "astraf0-weights": _GIB // 4,
    "pretrained-v2-f0": 1 * _GIB,
    "pretrained-all": 3 * _GIB,
    "uvr5-weights-pack": 5 * _GIB,
    "ffmpeg-ffprobe": _GIB // 4,
}


def _format_gib(byte_count):
    return f"{byte_count / _GIB:.1f} GB"


def _free_disk_bytes(path):
    """Free bytes on the drive holding path (nearest existing ancestor)."""
    probe = Path(path)
    while not probe.exists() and probe.parent != probe:
        probe = probe.parent
    try:
        return shutil.disk_usage(probe).free
    except OSError:
        return None


def _disk_space_message(dependency_id, required, free):
    name = DEPENDENCY_DISPLAY_NAMES.get(dependency_id, dependency_id)
    return (
        f"Not enough free disk space for {name}: it needs about "
        f"{_format_gib(required)} free on the drive holding the app data "
        f"folder ({DATA_DIR}), but only {_format_gib(free)} is free. "
        "Free up space on that drive, or move the app data folder to a "
        "drive with more room (Settings > Storage & Data Location > "
        "Change Location, e.g. drive E:; already-downloaded files stay "
        "in the old folder, so move them yourself if you want to keep "
        "them), then retry. / "
        f"فضای آزاد دیسک برای {name} کافی نیست: حدود "
        f"{_format_gib(required)} فضای آزاد روی درایو پوشه‌ی دیتای "
        f"برنامه ({DATA_DIR}) لازم است ولی فقط {_format_gib(free)} آزاد "
        "است. روی همان درایو فضا آزاد کنید یا پوشه‌ی دیتای برنامه را "
        "به درایوی با فضای بیشتر منتقل کنید (تنظیمات > محل ذخیره‌سازی "
        "داده‌ها > تغییر محل، مثلاً درایو E:؛ فایل‌های دانلودشده در "
        "پوشه‌ی قبلی می‌مانند و اگر می‌خواهید نگهشان دارید خودتان "
        "منتقلشان کنید)، بعد دوباره تلاش کنید."
    )


def _require_disk_space(dependency_id):
    """Fail before a large download/install if the data drive is full."""
    required = DEPENDENCY_DISK_REQUIREMENTS.get(dependency_id)
    if not required:
        return
    free = _free_disk_bytes(DATA_DIR)
    if free is not None and free < required:
        raise RuntimeError(_disk_space_message(dependency_id, required, free))


def _is_no_space_error(error):
    return isinstance(error, OSError) and error.errno == errno.ENOSPC

INSTALL_ALL_THREAD = None


def _set_download_progress(operation, **fields):
    with DOWNLOADS_LOCK:
        DOWNLOAD_PROGRESS[operation] = {**DOWNLOAD_PROGRESS.get(operation, {}), **fields}


def download_progress_snapshot():
    with DOWNLOADS_LOCK:
        return {"active": sorted(DOWNLOADS), "operations": dict(DOWNLOAD_PROGRESS),
                "installAll": dict(INSTALL_ALL_STATE)}
ALLOWED_DOWNLOAD_HOSTS = {"huggingface.co", "github.com", "objects.githubusercontent.com", "release-assets.githubusercontent.com", "raw.githubusercontent.com"}


def _normal_destination(value):
    if type(value) is not str or "\\" in value or "\x00" in value:
        raise HTTPException(400, "Invalid dependency destination")
    path = PurePosixPath(value)
    if path.is_absolute() or ".." in path.parts:
        raise HTTPException(400, "Dependency destination traversal is forbidden")
    normalized = "/".join(part for part in path.parts if part not in {".", ""})
    return normalized.rstrip("/")


def validate_dependency_request(dependency_id, body):
    params = parse_body({"sourceUrl": str, "destPath": str}, body)
    if dependency_id not in DEPENDENCY_IDS:
        raise HTTPException(404, f"Unknown dependency: {dependency_id}")
    if dependency_id not in FILE_DEPENDENCIES:
        raise HTTPException(501, f"Download of {dependency_id} is unsupported; install it in an external Python environment and restart the adapter")
    expected_url = SOURCE_PAGES[dependency_id]
    if params["sourceUrl"].rstrip("/") != expected_url.rstrip("/"):
        raise HTTPException(400, f"sourceUrl must be the catalog URL: {expected_url}")
    if _normal_destination(params["destPath"]) != DESTINATION_LABELS[dependency_id]:
        raise HTTPException(400, f"destPath must be the fixed catalog destination: {DESTINATION_LABELS[dependency_id]}")
    return params


def _validate_remote_url(url):
    parsed = urllib.parse.urlparse(url)
    host = (parsed.hostname or "").lower()
    if parsed.scheme != "https" or not (host in ALLOWED_DOWNLOAD_HOSTS or host.endswith(".huggingface.co") or host.endswith(".hf.co")):
        raise RuntimeError(f"Download URL/redirect host is not allowlisted: {url}")


class SafeRedirectHandler(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, request, file_pointer, code, message, headers, new_url):
        _validate_remote_url(new_url)
        return super().redirect_request(request, file_pointer, code, message, headers, new_url)


DOWNLOAD_OPENER = urllib.request.build_opener(SafeRedirectHandler())


def _current_download_operation():
    with DOWNLOADS_LOCK:
        return next(iter(DOWNLOADS), "download")


def _check_cancel(event):
    if event.is_set():
        raise HTTPException(
            409,
            "Dependency operation cancelled; completed files remain and the "
            "partial file is kept so the next download can resume it",
        )


def _file_looks_complete(path, expected_size=None):
    """Cheap completeness check so a truncated model is never 'installed'.

    Existence alone is not enough: an interrupted copy or an old partial
    file used to be skipped by every later download and reported ready.
    Torch checkpoints and mute.zip are zip archives, so a missing central
    directory (the usual truncation signature) is detectable without
    loading the model. User-provided files of a different size still pass
    as long as the archive structure is intact.
    """
    try:
        if not path.is_file() or path.stat().st_size == 0:
            return False
        if expected_size is not None and path.stat().st_size != expected_size:
            return False
        suffix = path.suffix.lower()
        if suffix in {".zip", ".pt", ".pth", ".ckpt"}:
            return zipfile.is_zipfile(path)
        if suffix == ".json":
            json.loads(path.read_text(encoding="utf-8"))
        elif suffix == ".exe":
            with path.open("rb") as handle:
                return handle.read(2) == b"MZ"
        elif suffix in {".yaml", ".yml"}:
            path.read_text(encoding="utf-8")
        return True
    except (OSError, ValueError, UnicodeDecodeError):
        return False


def _download_error(url, error):
    host = urllib.parse.urlparse(url).hostname or url
    name = Path(urllib.parse.urlparse(url).path).name or host
    if isinstance(error, urllib.error.HTTPError):
        reason = f"HTTP {error.code} {error.reason}"
        if error.code == 429:
            reason += " (rate limited by the host; wait a few minutes and retry)"
    elif isinstance(error, urllib.error.URLError):
        reason = str(error.reason)
    else:
        reason = f"{type(error).__name__}: {error}"
    LOGGER.error("Download failed: %s from %s (%s): %s", name, host, url, reason)
    return RuntimeError(
        f"Could not download {name} from {host}: {reason}. "
        "Check the internet connection (and proxy/VPN if this host is "
        "filtered on your network), then retry; completed files are kept "
        "and the partial file resumes where it stopped."
    )


def _stream_download(url, destination, event, max_bytes=2 * 1024**3, expected_size=None):
    """Download with resume and bounded retries on transient failures.

    Model hosts are slow or intermittently unreachable on some networks;
    deleting the partial file and failing the whole pack on the first
    hiccup made large weights practically undownloadable there.
    """
    _validate_remote_url(url)
    destination.parent.mkdir(parents=True, exist_ok=True)
    temporary = destination.with_name(destination.name + ".part")
    last_error = None
    for attempt in range(3):
        _check_cancel(event)
        offset = temporary.stat().st_size if temporary.is_file() else 0
        if expected_size is not None and offset > expected_size:
            temporary.unlink(missing_ok=True)
            offset = 0
        headers = {"User-Agent": "PeDitX-RVC-Studio/0.1.14", "Accept": "*/*"}
        if offset:
            headers["Range"] = f"bytes={offset}-"
        request = urllib.request.Request(url, headers=headers)
        try:
            with DOWNLOAD_OPENER.open(request, timeout=30) as response:
                _validate_remote_url(response.geturl())
                status = getattr(response, "status", 200)
                if offset and status == 200:
                    offset = 0  # server ignored the Range header; start over
                length = response.headers.get("Content-Length")
                try:
                    length = int(length) if length is not None else None
                except ValueError:
                    length = None
                total_expected = offset + length if length is not None else expected_size
                if total_expected is not None and total_expected > max_bytes:
                    raise RuntimeError(f"Download exceeds the {max_bytes}-byte safety limit: {url}")
                total = offset
                with temporary.open("ab" if offset else "wb") as output:
                    while True:
                        _check_cancel(event)
                        chunk = response.read(256 * 1024)
                        if not chunk:
                            break
                        total += len(chunk)
                        _set_download_progress(
                            _current_download_operation(),
                            file=destination.name, downloadedBytes=total,
                            totalBytes=total_expected,
                            percent=(round(total / total_expected * 100, 1)
                                     if total_expected else None))
                        if total > max_bytes:
                            raise RuntimeError(f"Download exceeds the {max_bytes}-byte safety limit: {url}")
                        output.write(chunk)
            if total == 0:
                raise RuntimeError(f"Downloaded an empty file: {url}")
            if total_expected is not None and total != total_expected:
                raise ConnectionError(f"download cut off at {total} of {total_expected} bytes")
            if expected_size is not None and total != expected_size:
                temporary.unlink(missing_ok=True)
                raise RuntimeError(
                    f"{destination.name} failed size verification "
                    f"(expected {expected_size} bytes, got {total}); the corrupt file was removed"
                )
            os.replace(temporary, destination)
            return
        except HTTPException:
            raise  # cancellation: keep the partial file for resume
        except urllib.error.HTTPError as error:
            if error.code == 416 and offset:
                # Range past the end: the partial file may already be whole.
                if expected_size is not None and offset == expected_size:
                    os.replace(temporary, destination)
                    return
                temporary.unlink(missing_ok=True)
                last_error = error
                continue
            if error.code not in {408, 429} and error.code < 500:
                raise _download_error(url, error) from error
            last_error = error
        except (urllib.error.URLError, ConnectionError, TimeoutError, OSError) as error:
            last_error = error
        if attempt < 2:
            for _ in range(10 * (attempt + 1)):
                _check_cancel(event)
                time.sleep(0.2)
    raise _download_error(url, last_error) from last_error


def _legacy_data_roots():
    """Previous data folders whose complete files are adopted, not re-downloaded.

    The data root can move (Settings > data folder, a reinstall that lost
    settings.json): the user's hand-placed pretrained weights and earlier
    downloads then sit in the old tree while verification looks in the new
    one and everything reads as missing. Known previous locations are
    searched and complete files copied over; originals are never touched.
    """
    roots = []
    for raw in os.getenv("RVC_LEGACY_DATA_DIRS", "").split(os.pathsep):
        if raw.strip():
            roots.append(Path(raw.strip()).expanduser())
    if os.name == "nt":
        for drive in "CDEFGHIJKLMNOPQRSTUVWXYZ":
            roots.append(Path(f"{drive}:\\ai\\PeDitX-RVC-Studio-Data"))
            roots.append(Path(f"{drive}:\\PeDitX-RVC-Studio-Data"))
    seen, unique = set(), []
    for root in roots:
        try:
            resolved = root.resolve()
        except OSError:
            continue
        if resolved != DATA_DIR and str(resolved) not in seen and resolved.is_dir():
            seen.add(str(resolved))
            unique.append(resolved)
    return unique


def _adopt_legacy_file(destination):
    """Copy a complete copy of destination from a previous data folder."""
    try:
        relative = destination.resolve().relative_to(ENGINE_DIR.resolve())
    except ValueError:
        return False
    for root in _legacy_data_roots():
        for candidate in (root / "engine" / relative, root / relative):
            if _file_looks_complete(candidate):
                destination.parent.mkdir(parents=True, exist_ok=True)
                shutil.copy2(candidate, destination)
                LOGGER.info("Adopted %s from previous data folder %s",
                            destination.name, candidate)
                return True
    return False


def _download_files(files, event, force=False):
    downloaded, skipped = [], []
    for entry in files:
        url, destination = entry[0], entry[1]
        expected_size = entry[2] if len(entry) > 2 else None
        # A structurally complete file is kept even at a different size:
        # weights the user placed themselves are never overwritten. The
        # pinned size only integrity-checks files this app downloads.
        if not force and _file_looks_complete(destination):
            skipped.append(str(destination))
            continue
        if not force and _adopt_legacy_file(destination):
            skipped.append(str(destination))
            continue
        _stream_download(url, destination, event, expected_size=expected_size)
        downloaded.append(str(destination))
    return downloaded, skipped


def _dependency_files(dependency_id):
    if dependency_id == "hubert-base":
        return [
            (f"{HF_ROOT}/hubert_base/{name}", ENGINE_DIR / "assets/hubert_base" / name)
            for name in ("config.json", "preprocessor_config.json", "pytorch_model.bin")
        ]
    if dependency_id == ASTRAF0_DEPENDENCY_ID:
        return [(ASTRAF0_URL, astraf0_path(), ASTRAF0_SIZE)]
    if dependency_id in {"pretrained-v2-f0", "pretrained-all"}:
        # Official upstream source: lj1995/VoiceConversionWebUI holds
        # pretrained/ (v1) and pretrained_v2/ (v2), each with f0/no-f0
        # G/D at 32k/40k/48k. Existing hand-placed files are reused.
        variants = [("v2", True)] if dependency_id == "pretrained-v2-f0" else [
            (version, if_f0) for version in ("v1", "v2") for if_f0 in (True, False)]
        files = []
        for version, if_f0 in variants:
            folder = "pretrained" if version == "v1" else "pretrained_v2"
            for kind in ("G", "D"):
                for rate in ("32k", "40k", "48k"):
                    name = f"{'f0' if if_f0 else ''}{kind}{rate}.pth"
                    destination = _pretrained_path(version, if_f0, rate, kind) or (
                        ENGINE_DIR / PRETRAINED_DIRS[version] / name)
                    files.append((f"{HF_ROOT}/{folder}/{name}", destination))
        files.append((f"{HF_ROOT}/mute.zip", download_root() / "mute.zip"))
        return files
    return []


def _safe_archive_name(name):
    normalized = name.replace("\\", "/")
    path = PurePosixPath(normalized)
    if "\x00" in name or path.is_absolute() or ".." in path.parts or re.match(r"^[A-Za-z]:", normalized):
        raise RuntimeError(f"Unsafe archive member: {name}")
    return normalized


def extract_ffmpeg_archive(archive, destination_dir, event=None):
    event = event or threading.Event()
    wanted = {}
    with tarfile.open(archive, "r:*") as bundle:
        members = bundle.getmembers()
        if sum(member.size for member in members) > 1024**3 or any(member.size > 512 * 1024**2 for member in members):
            raise RuntimeError("FFmpeg archive exceeds the extraction safety limit")
        for member in members:
            _safe_archive_name(member.name)
        for member in members:
            binary = PurePosixPath(member.name).name
            if binary not in {"ffmpeg", "ffprobe"}:
                continue
            if not member.isfile():
                raise RuntimeError(f"Archive binary is not a regular file: {member.name}")
            wanted[binary] = member
        if set(wanted) != {"ffmpeg", "ffprobe"}:
            raise RuntimeError("FFmpeg archive does not contain both ffmpeg and ffprobe")
        destination_dir.mkdir(parents=True, exist_ok=True)
        for binary, member in wanted.items():
            _check_cancel(event)
            target = destination_dir / binary
            temporary = target.with_suffix(".part")
            try:
                source = bundle.extractfile(member)
                with source, temporary.open("wb") as output:
                    while True:
                        _check_cancel(event)
                        chunk = source.read(1024 * 1024)
                        if not chunk:
                            break
                        output.write(chunk)
                temporary.chmod(0o755)
                os.replace(temporary, target)
            finally:
                temporary.unlink(missing_ok=True)
    return [str(destination_dir / name) for name in ("ffmpeg", "ffprobe")]


def _install_mute_bundle(event):
    archive = download_root() / "mute.zip"
    with zipfile.ZipFile(archive) as bundle:
        if sum(member.file_size for member in bundle.infolist()) > 1024**3:
            raise RuntimeError("Mute archive exceeds the extraction safety limit")
        for member in bundle.infolist():
            _safe_archive_name(member.filename)
        for member in bundle.infolist():
            if member.is_dir():
                continue
            _check_cancel(event)
            relative = PurePosixPath(member.filename.replace("\\", "/"))
            parts = list(relative.parts)
            while parts and parts[0].lower() in {"logs", "mute"}:
                parts.pop(0)
            if not parts:
                continue
            base = (ENGINE_DIR / "logs/mute").resolve()
            target = base / Path(*parts)
            if base not in target.resolve().parents:
                raise RuntimeError("Mute archive traversal rejected")
            target.parent.mkdir(parents=True, exist_ok=True)
            with bundle.open(member) as source, target.open("wb") as output:
                shutil.copyfileobj(source, output, 1024 * 1024)


def _download_ffmpeg(event, force=False):
    if os.name == "nt":
        files = [(f"{HF_ROOT}/{name}.exe", DATA_DIR / "bin" / f"{name}.exe") for name in ("ffmpeg", "ffprobe")]
        return _download_files(files, event, force)
    raise HTTPException(501, "Automatic FFmpeg download is Windows-only in this app")


MODULE_INSTALL_SCHEMA = {"localWheelPaths": list, "indexUrl": str}

def _module_install_options(options):
    """Validate user-controlled module install options (no silent fallbacks)."""
    parsed = parse_optional_body(MODULE_INSTALL_SCHEMA, options or {})
    wheels = parsed.get("localWheelPaths", [])
    for raw in wheels:
        if type(raw) is not str:
            raise HTTPException(400, "localWheelPaths must contain strings")
        wheel = Path(raw).expanduser()
        if not wheel.is_absolute() or wheel.suffix.lower() != ".whl":
            raise HTTPException(400, f"localWheelPaths must be absolute .whl files: {raw}")
        if not wheel.is_file() or wheel.stat().st_size == 0:
            raise HTTPException(404, f"Local wheel not found or empty: {wheel}")
    parsed["localWheelPaths"] = [str(Path(raw).expanduser()) for raw in wheels]
    parsed.setdefault("indexUrl", "")
    index_url = parsed["indexUrl"]
    if index_url:
        uri = urllib.parse.urlparse(index_url)
        if uri.scheme not in {"http", "https"} or not uri.netloc:
            raise HTTPException(400, "indexUrl must be an absolute http(s) URL")
    return parsed


def _ensure_pip():
    """Bootstrap pip lazily, only when a dependency install needs it.

    Read-only endpoints (model inventory, status, ...) must never depend on
    pip: a runtime whose pip is missing or broken still has to list models.
    The app owns this Python runtime, so PEP 668's externally-managed marker
    (present in some standalone builds) must not block installs into it.
    """
    probe = subprocess.run([sys.executable, "-I", "-m", "pip", "--version"],
                           capture_output=True, text=True)
    if probe.returncode == 0:
        return
    attempts = []
    for args in (["-I", "-m", "ensurepip", "--upgrade", "--default-pip"],
                 ["-I", "-m", "ensurepip", "--default-pip"]):
        result = subprocess.run([sys.executable, *args], capture_output=True, text=True)
        attempts.append(result)
        if result.returncode == 0:
            recheck = subprocess.run([sys.executable, "-I", "-m", "pip", "--version"],
                                     capture_output=True, text=True)
            if recheck.returncode == 0:
                return
            attempts.append(recheck)
    tail = "\n".join(
        (r.stdout + r.stderr).strip()[-500:] for r in attempts if (r.stdout + r.stderr).strip())
    raise RuntimeError(
        "pip is missing or broken in the app Python runtime and ensurepip "
        "could not restore it, so dependencies cannot be installed. Model "
        "listing and other read-only pages keep working. Restart the app to "
        "retry the runtime bootstrap; if it keeps failing, delete the "
        f"python-runtime folder in the data folder and restart.\n{tail}")


# --- Safe PyTorch flavour swaps -------------------------------------------
# pip cannot uninstall the torch build this long-running backend has already
# imported: on Windows its DLLs are locked, so a CPU -> CUDA install used to
# die mid-uninstall ("Moving to ... from pip-uninstall-...") and could leave
# a half-removed torch. A flavour swap therefore never touches the live
# site-packages: the new build is staged with pip --target, a marker is
# written, and the Rust shell swaps it in on the next start, before the
# backend (and its torch import) exists, with rollback if the swap fails.
TORCH_DEPENDENCIES = {"pytorch-core": "cpu", "cuda-pytorch-wheel": "cu"}


def _distribution_version(name):
    try:
        return importlib.metadata.version(name)
    except importlib.metadata.PackageNotFoundError:
        return None


def _torch_flavour(version):
    if not version:
        return None
    if "+cu" in version:
        return "cu"
    if "+cpu" in version:
        return "cpu"
    return "other"


def _torch_disk_state():
    torch_version = _distribution_version("torch")
    audio_version = _distribution_version("torchaudio")
    return {
        "torch": torch_version,
        "torchaudio": audio_version,
        "flavour": _torch_flavour(torch_version),
        "audioFlavour": _torch_flavour(audio_version),
        "loaded": "torch" in sys.modules,
    }


def _pending_torch_swap():
    marker = DATA_DIR / "pending-torch-swap.json"
    try:
        data = json.loads(marker.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    if not isinstance(data, dict) or data.get("dependencyId") not in TORCH_DEPENDENCIES:
        return None
    staging = Path(str(data.get("staging", "")))
    if not (staging / "site-packages" / "torch" / "__init__.py").is_file():
        return None
    return data


def _pip_error_summary(log_path, dependency_id, returncode):
    """Readable cause from a pip log, not hundreds of rollback lines."""
    try:
        text = log_path.read_bytes()[-60000:].decode("utf-8", "replace")
    except OSError:
        text = ""
    markers = ("ERROR:", "PermissionError", "WinError", "OSError",
               "Could not install", "No matching distribution",
               "timed out", "Connection", "No space left",
               "externally-managed", "Access is denied")
    picked = []
    for line in text.splitlines():
        line = line.strip()
        if not line or line.startswith(("Moving to ", "Successfully uninstalled")):
            continue
        if any(marker in line for marker in markers) and line not in picked:
            picked.append(line[:300])
    if not picked:
        picked = [line.strip()[:300] for line in text.splitlines()
                  if line.strip() and not line.strip().startswith("Moving to ")][-3:]
    cause = " | ".join(picked[-4:]) or "pip gave no error line; see the full log"
    if "No space left" in cause or "Errno 28" in cause:
        required = DEPENDENCY_DISK_REQUIREMENTS.get(dependency_id, 0)
        free = _free_disk_bytes(DATA_DIR)
        if required and free is not None:
            return (f"pip install failed for {dependency_id} (exit code "
                    f"{returncode}). "
                    + _disk_space_message(dependency_id, required, free)
                    + f" Full log: {log_path}")
        return (f"pip install failed for {dependency_id} (exit code "
                f"{returncode}): the disk filled up during install "
                "(No space left on device). Free up space on the drive "
                f"holding {DATA_DIR}, or move the app data folder to "
                "another drive (Settings > Storage & Data Location > "
                f"Change Location), then retry. Full log: {log_path}")
    hint = ""
    if any(word in cause for word in ("PermissionError", "WinError", "Access is denied")):
        hint = (" Existing package files are in use; restart the app and retry "
                "so the swap happens before PyTorch is loaded.")
    elif any(word in cause for word in ("timed out", "Connection", "No matching")):
        hint = (" The package index (pypi.org / download.pytorch.org) may be "
                "slow or filtered on this network; check the connection or "
                "proxy/VPN and retry.")
    return (f"pip install failed for {dependency_id} (exit code {returncode}). "
            f"Cause: {cause}.{hint} Full log: {log_path}")


def _run_pip(command, dependency_id, event, log_path):
    log_path.parent.mkdir(parents=True, exist_ok=True)
    with log_path.open("wb") as log:
        process = subprocess.Popen(command, stdout=log, stderr=subprocess.STDOUT)
        _set_download_progress(dependency_id, file=f"pip install {dependency_id}",
                               percent=None, detail="pip running; see log tail")
        try:
            while process.poll() is None:
                _check_cancel(event)
                tail = _log_tail(log_path, 2000).strip()
                _set_download_progress(
                    dependency_id,
                    detail=tail.splitlines()[-1] if tail else "pip running")
                time.sleep(0.5)
        except BaseException:
            _kill_tree(process)
            raise
    return process.returncode


def _stage_torch_swap(dependency_id, command, event):
    """Install the other torch flavour beside the live one; swap on restart."""
    staging = DATA_DIR / "pending-torch-swap"
    site = staging / "site-packages"
    shutil.rmtree(staging, ignore_errors=True)
    site.mkdir(parents=True, exist_ok=True)
    staged_command = [*command, "--ignore-installed", "--target", str(site)]
    log_path = DATA_DIR / "logs" / f"pip-{dependency_id}.log"
    returncode = _run_pip(staged_command, dependency_id, event, log_path)
    if returncode != 0:
        # One retry: a filtered/slow index is the common cause, and the
        # live torch was never touched, so retrying cannot corrupt it.
        returncode = _run_pip(staged_command, dependency_id, event, log_path)
    flavour = TORCH_DEPENDENCIES[dependency_id]
    staged_ok = (site / "torch" / "__init__.py").is_file() and any(
        f"+{flavour}" in entry.name
        for entry in site.glob("torch-*.dist-info"))
    if returncode != 0 or not staged_ok:
        shutil.rmtree(staging, ignore_errors=True)
        if returncode != 0:
            raise RuntimeError(_pip_error_summary(log_path, dependency_id, returncode))
        raise RuntimeError(
            f"Staged PyTorch for {dependency_id} did not verify on disk; "
            "the existing PyTorch was left untouched, retry the install")
    marker = {"dependencyId": dependency_id, "flavour": flavour,
              "staging": str(staging)}
    (DATA_DIR / "pending-torch-swap.json").write_text(
        json.dumps(marker), encoding="utf-8")
    label = "CUDA" if flavour == "cu" else "CPU"
    return {"dependencyId": dependency_id, "verified": False,
            "restartRequired": True,
            "checks": {"activation": (
                f"{label} PyTorch is downloaded and staged; restart the app "
                "to activate it safely (the running PyTorch cannot be "
                "replaced while its files are in use)")}}


def _stage_torch_swap_result(dependency_id):
    flavour = TORCH_DEPENDENCIES[dependency_id]
    label = "CUDA" if flavour == "cu" else "CPU"
    return {"dependencyId": dependency_id, "verified": False,
            "restartRequired": True,
            "checks": {"activation": (
                f"{label} PyTorch is downloaded and staged; restart the app "
                "to activate it safely (the running PyTorch cannot be "
                "replaced while its files are in use)")}}


# PyTorch 2.4.1 in this runtime needs numpy 1.x. Several packs installed
# after it (training toolkit, librosa/av, transformers, onnx, ...) resolve
# against the newest numpy their metadata allows, and pip happily upgraded
# numpy to 2.x, breaking verification and the engine. Every pip install
# therefore carries this as a hard constraint, and a repair explicitly
# reinstalls the correct numpy instead of leaving the user in an error loop.
NUMPY_CONSTRAINT = "numpy>=1.26.4,<2"


def _pip_constraints_path():
    path = DATA_DIR / "cache" / "pip-constraints.txt"
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(NUMPY_CONSTRAINT + "\n", encoding="utf-8")
    return path


def _specs_with_numpy_guard(specs, installed_numpy, force=False):
    """Add the correct numpy to the install when it is broken or repairing."""
    specs = list(specs)
    if any(spec.startswith("numpy") for spec in specs):
        return specs
    broken = bool(installed_numpy) and not _spec_satisfied(
        installed_numpy, ">=1.26.4,<2")
    if broken or force:
        specs.append(NUMPY_CONSTRAINT)
    return specs


def _pip_command(dependency_id, opts, specs, force=False):
    command = [sys.executable, "-m", "pip", "install", "--no-input",
               "--disable-pip-version-check", "--break-system-packages",
               "--timeout", "120", "--retries", "5",
               # Explicit: pip config in the Windows profile must not send
               # the wheel cache back to C: when data lives elsewhere.
               "--cache-dir", str(DATA_DIR / "cache" / "pip"),
               # Hard constraint: no pack may upgrade numpy past 1.x.
               "-c", str(_pip_constraints_path())]
    if force:
        command.append("--force-reinstall")
    # User-controlled index (their pip.ini mirror, an explicit URL or local
    # wheels) always wins; the curated PyTorch index is only the default.
    if opts["localWheelPaths"]:
        command += opts["localWheelPaths"]
    else:
        # Only the PyTorch builds need the PyTorch wheel index. Adding it
        # to every pack made unrelated installs (SciPy, Faiss, ...) stall
        # or fail whenever download.pytorch.org was slow or filtered,
        # even though those packages come from PyPI.
        index_url = opts["indexUrl"] or MODULE_INDEX_URLS.get(dependency_id)
        if dependency_id == "pytorch-core" and not opts["indexUrl"]:
            index_url = CPU_TORCH_INDEX
        if index_url:
            command += ["--extra-index-url", index_url]
        command += specs
    return command


def _install_python_packages(dependency_id, event, force=False, options=None):
    if dependency_id == "directml-runtime" and os.name != "nt":
        raise HTTPException(501, "DirectML runtime is Windows-only")
    opts = _module_install_options(options)
    _ensure_pip()
    specs = _specs_with_numpy_guard(
        MODULE_DEPENDENCIES[dependency_id],
        _distribution_version("numpy"), force=force)
    if dependency_id in TORCH_DEPENDENCIES:
        target = TORCH_DEPENDENCIES[dependency_id]
        state = _torch_disk_state()
        pending = _pending_torch_swap()
        if pending and pending["dependencyId"] == dependency_id and not force:
            # Already downloaded and staged; do not download it again.
            return _stage_torch_swap_result(dependency_id)
        torch_ok = bool(state["torch"]) and _spec_satisfied(state["torch"], "==2.4.1")
        audio_ok = bool(state["torchaudio"]) and _spec_satisfied(
            state["torchaudio"], "==2.4.1")
        # pytorch-core is satisfied by either flavour: installing it must
        # never downgrade a working CUDA build back to CPU.
        flavour_ok = torch_ok and audio_ok and (
            dependency_id == "pytorch-core"
            or (state["flavour"] == target and state["audioFlavour"] == target))
        if flavour_ok and not force:
            try:
                return verify_dependency(dependency_id, load=False)
            except Exception:
                # Only the non-torch extras are missing; install just those
                # in place instead of reinstalling (and uninstalling) torch.
                specs = [spec for spec in specs
                         if not spec.startswith(("torch==", "torchaudio=="))]
                if not specs:
                    raise
        elif state["torch"] or state["loaded"]:
            # A flavour swap (or repair) over an existing/loaded torch:
            # stage it and let the shell swap on restart. The live build
            # stays intact if staging fails or is cancelled.
            command = _pip_command(dependency_id, opts, specs, force=False)
            return _stage_torch_swap(dependency_id, command, event)
    command = _pip_command(dependency_id, opts, specs, force=force)
    log_path = DATA_DIR / "logs" / f"pip-{dependency_id}.log"
    returncode = _run_pip(command, dependency_id, event, log_path)
    if returncode != 0 and dependency_id in TORCH_DEPENDENCIES:
        returncode = _run_pip(command, dependency_id, event, log_path)
    if returncode != 0:
        raise RuntimeError(_pip_error_summary(log_path, dependency_id, returncode))
    # Newly installed packages live in site-packages; drop import caches so
    # verification (and later inference) sees them in this long-running server.
    importlib.invalidate_caches()
    return verify_dependency(dependency_id, load=dependency_id not in {"pytorch-core", "cuda-pytorch-wheel"})


def download_dependency(dependency_id, force=False, options=None):
    ensure_dirs()
    with DOWNLOADS_LOCK:
        if DOWNLOADS:
            # One mutating operation at a time: parallel pip installs into
            # the same runtime corrupt each other's packages, and parallel
            # model downloads saturate a slow connection into timeouts.
            active = next(iter(DOWNLOADS))
            raise HTTPException(
                409,
                f"{active} is already downloading/installing; dependency "
                "operations run one at a time, wait for it to finish or "
                "cancel it first.",
            )
        event = threading.Event()
        DOWNLOADS[dependency_id] = event
    LOGGER.info("Dependency operation started: %s (force=%s)", dependency_id, force)
    try:
        if not force:
            try:
                verify_dependency(dependency_id, load=False)
            except Exception:
                _require_disk_space(dependency_id)
        else:
            _require_disk_space(dependency_id)
        if dependency_id in MODULE_DEPENDENCIES:
            verification = _install_python_packages(dependency_id, event, force, options)
            LAST_DEPENDENCY_ERRORS.pop(dependency_id, None)
            LOGGER.info("Dependency operation succeeded: %s", dependency_id)
            return {
                "dependencyId": dependency_id, "verification": verification,
                "restartRequired": bool(verification.get("restartRequired")),
                "cancelled": False,
            }
        if dependency_id == "ffmpeg-ffprobe":
            downloaded, skipped = _download_ffmpeg(event, force)
        elif dependency_id == "uvr5-weights-pack":
            downloaded, skipped = _download_pymss(_pymss_entries(PYMSS_MODEL_DOWNLOADS), event, force)
        else:
            downloaded, skipped = _download_files(_dependency_files(dependency_id), event, force)
            if dependency_id == ASTRAF0_DEPENDENCY_ID and str(astraf0_path()) in downloaded:
                # Size was already pinned by the stream; the git blob
                # SHA-1 proves the bytes are the official checkpoint,
                # not a same-size substitute. A file the user placed
                # themselves (skipped) is never touched.
                if _git_blob_sha1(astraf0_path()) != ASTRAF0_BLOB_SHA1:
                    astraf0_path().unlink(missing_ok=True)
                    raise RuntimeError(
                        "astraf0.pt failed SHA-1 verification against the official "
                        "KdaiP/AstraF0 checkpoint; the corrupt file was removed, retry the download"
                    )
            if dependency_id in {"pretrained-v2-f0", "pretrained-all"}:
                _install_mute_bundle(event)
        # A download is only a success when the result verifies on disk;
        # never report installed for files that are missing or truncated.
        try:
            verification = verify_dependency(dependency_id, load=False)
        except Exception as error:
            raise RuntimeError(
                f"{dependency_id} download finished but verification failed: {error}"
            ) from error
        LAST_DEPENDENCY_ERRORS.pop(dependency_id, None)
        LOGGER.info(
            "Dependency operation succeeded: %s (downloaded %d, already present %d)",
            dependency_id, len(downloaded), len(skipped),
        )
        return {
            "dependencyId": dependency_id, "downloaded": downloaded, "skipped": skipped,
            "verification": verification,
            "restartRequired": False, "cancelled": False,
        }
    except OSError as error:
        if not _is_no_space_error(error):
            raise
        required = DEPENDENCY_DISK_REQUIREMENTS.get(dependency_id, 0)
        free = _free_disk_bytes(DATA_DIR)
        message = (_disk_space_message(dependency_id, required, free)
                   if required and free is not None else
                   "The disk filled up during download (No space left on "
                   f"device). Free up space on the drive holding {DATA_DIR}, "
                   "or move the app data folder to another drive "
                   "(Settings > Storage & Data Location > Change Location), "
                   "then retry; completed files are kept and the partial "
                   "file resumes where it stopped.")
        LOGGER.error("Dependency operation failed: %s: %s", dependency_id, message)
        LAST_DEPENDENCY_ERRORS[dependency_id] = message
        raise RuntimeError(message) from error
    except urllib.error.URLError as error:
        LOGGER.error("Dependency operation failed: %s: %s", dependency_id, error)
        LAST_DEPENDENCY_ERRORS[dependency_id] = f"Dependency download failed: {error}"
        raise RuntimeError(f"Dependency download failed: {error}") from error
    except Exception as error:
        LOGGER.error(
            "Dependency operation failed: %s: %s: %s",
            dependency_id, type(error).__name__, error,
        )
        if not isinstance(error, HTTPException):  # cancellation is not a failure cause
            LAST_DEPENDENCY_ERRORS[dependency_id] = f"{type(error).__name__}: {error}"
        raise
    finally:
        with DOWNLOADS_LOCK:
            DOWNLOADS.pop(dependency_id, None)
            DOWNLOAD_PROGRESS.pop(dependency_id, None)


def _git_blob_sha1(path):
    digest = hashlib.sha1(b"blob %d\0" % path.stat().st_size)
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def _require_files(paths):
    missing = [str(path) for path in paths if not _file_looks_complete(path)]
    if missing:
        raise RuntimeError(f"Missing or incomplete files: {missing}")
    return [str(path) for path in paths]


# Module -> (distribution, version spec) actually required on disk. The
# status check used to accept any importable name at any version, so an
# old or half-installed pack showed green and failed later at runtime.
MODULE_CHECKS = {
    "pytorch-core": [("torch", "torch", "==2.4.1"), ("torchaudio", "torchaudio", "==2.4.1"),
                     ("numpy", "numpy", ">=1.26.4,<2"),
                     ("numba", "numba", ">=0.60,<1"),
                     ("threadpoolctl", "threadpoolctl", ">=3.5,<4")],
    "fairseq-core": [("transformers", "transformers", ">=4.49.0,<4.50")],
    "faiss-index": [("faiss", "faiss-cpu", ">=1.13.0,<2")],
    "training-toolkit": [("tensorboard", "tensorboard", ">=2.19.0"),
                         ("scipy", "scipy", ">=1.13.1,<2"),
                         ("sklearn", "scikit-learn", ">=1.6.0,<2"),
                         ("matplotlib", "matplotlib", ">=3.8.2,<4")],
    "cuda-pytorch-wheel": [("torch", "torch", "==2.4.1")],
    "directml-runtime": [("torch_directml", "torch-directml", "==0.2.5.dev240914")],
    "librosa-soundfile": [("librosa", "librosa", ">=0.10.2,<0.11"),
                          ("soundfile", "soundfile", ">=0.13.0,<1"),
                          ("av", "av", ">=15.1.0,<16"),
                          ("ffmpeg", "ffmpeg-python", ">=0.2.0,<1"),
                          ("yaml", "PyYAML", ">=6.0"),
                          ("tqdm", "tqdm", ">=4.67.0,<5")],
    "sounddevice-portaudio": [("sounddevice", "sounddevice", ">=0.5.0,<1")],
    "onnx-export": [("onnx", "onnx", ">=1.16,<2")],
}


def _version_key(version):
    parts = []
    for piece in re.split(r"[.+!_-]", str(version)):
        parts.append((0, int(piece), "") if piece.isdigit() else (1, 0, piece))
    return parts


def _spec_satisfied(version, spec):
    # Local version labels (+cpu/+cu124) are build flavour, not ordering.
    base = str(version).split("+")[0]
    for clause in spec.split(","):
        clause = clause.strip()
        for operator in ("==", ">=", "<=", ">", "<"):
            if clause.startswith(operator):
                wanted = clause[len(operator):]
                left, right = _version_key(base), _version_key(wanted)
                length = max(len(left), len(right))
                left += [(0, 0, "")] * (length - len(left))
                right += [(0, 0, "")] * (length - len(right))
                ok = {"==": left == right, ">=": left >= right, "<=": left <= right,
                      ">": left > right, "<": left < right}[operator]
                if not ok:
                    return False
                break
    return True


def verify_dependency(dependency_id, load=True):
    """load=False only looks on disk: importing torch here would lock its DLLs against pip."""
    if dependency_id not in DEPENDENCY_IDS:
        raise HTTPException(404, f"Unknown dependency: {dependency_id}")
    checks = {}
    if dependency_id == "hubert-base":
        # Same destination list the downloader writes to: download and
        # verification can never point at different folders. A registered
        # official assets folder's hubert_base counts in place too.
        destinations = [dest for _url, dest in _dependency_files("hubert-base")]
        candidates = [destinations]
        root = external_assets_root()
        if root is not None:
            candidates.append([root / "hubert_base" / dest.name
                               for dest in destinations])
        last_error = None
        for candidate in candidates:
            try:
                checks["files"] = _require_files(candidate)
                for path in candidate:
                    if path.suffix == ".json":
                        json.loads(path.read_text(encoding="utf-8"))
                break
            except Exception as error:
                last_error = error
        else:
            raise last_error
    elif dependency_id == ASTRAF0_DEPENDENCY_ID:
        path = astraf0_path()
        checks["astraf0"] = f"AstraF0 0.1.0 checkpoint ({ASTRAF0_SIZE} bytes)"
        checks["files"] = _require_files([path])
        if path.stat().st_size != ASTRAF0_SIZE:
            raise RuntimeError(
                f"astraf0.pt is {path.stat().st_size} bytes, expected {ASTRAF0_SIZE} "
                "(official AstraF0 0.1.0 checkpoint); repair this dependency to download it again"
            )
    elif dependency_id in {"pretrained-v2-f0", "pretrained-all"}:
        # The mute bundle is part of this dependency: without it training
        # stops later even though all six checkpoints are present.
        inventory = pretrained_inventory()
        v2_f0 = [v for v in inventory["variants"] if v["version"] == "v2" and v["ifF0"]]
        wanted = inventory["variants"] if dependency_id == "pretrained-all" else v2_f0
        checks["pretrainedVariants"] = (
            f"{inventory['presentCount']} / {inventory['totalCount']} pretrained files recognised "
            f"(v2 F0: {sum(1 for v in v2_f0 if v['present'])} / 6); {inventory['downloadable']}"
        )
        missing = [f"{v['version']}/{v['fileName']}" for v in wanted if not v["present"]]
        if missing:
            raise RuntimeError(
                f"Missing pretrained files: {missing}; download this dependency, "
                "place them by hand in assets/pretrained or assets/pretrained_v2/, "
                "or register your official RVC assets folder in Model Workshop "
                "(Use existing RVC assets) so they are recognised in place"
            )
        mute = ENGINE_DIR / "logs/mute"
        checks["files"] = _require_files([
            *[Path(v["filePath"]) for v in wanted],
            mute / "0_gt_wavs/mute40k.wav",
            mute / "3_feature768/mute.npy",
            mute / "2a_f0/mute.wav.npy",
            mute / "2b-f0nsf/mute.wav.npy",
        ])
    elif dependency_id == "ffmpeg-ffprobe":
        for binary in ("ffmpeg", "ffprobe"):
            status = _command_version(binary)
            if not status.startswith("Available"):
                raise RuntimeError(status)
            checks[binary] = status
    elif dependency_id == "python-runtime":
        checks["executable"] = sys.executable
        checks["version"] = platform.python_version()
    elif dependency_id == "uvr5-weights-pack":
        checks["files"] = _require_files(
            [dest for _url, dest, _size in _pymss_entries(PYMSS_MODEL_DOWNLOADS)])
    else:
        for name, distribution, spec in MODULE_CHECKS[dependency_id]:
            if not load and importlib.util.find_spec(name) is None:
                raise ImportError(f"No module named '{name}'")
            try:
                version = importlib.metadata.version(distribution)
            except importlib.metadata.PackageNotFoundError:
                raise ImportError(
                    f"Package '{distribution}' is not installed (module '{name}' is a leftover)"
                ) from None
            if not _spec_satisfied(version, spec):
                if distribution == "numpy":
                    raise RuntimeError(
                        f"numpy {version} is installed, but this app needs "
                        "numpy 1.x (>=1.26.4,<2) for its PyTorch 2.4.1 "
                        "engine; another package upgraded it. Press Repair "
                        "on this row: it reinstalls the correct numpy 1.x "
                        "(restart the app afterwards if it asks). / "
                        f"نسخه‌ی numpy نصب‌شده {version} است، ولی این برنامه "
                        "برای موتور PyTorch 2.4.1 به numpy نسخه‌ی ۱ "
                        "(>=1.26.4,<2) نیاز دارد و یک بسته‌ی دیگر آن را "
                        "ارتقا داده است. دکمه‌ی تعمیر (Repair) همین ردیف را "
                        "بزن: numpy درست را دوباره نصب می‌کند (اگر خواست، "
                        "بعدش برنامه را دوباره راه‌اندازی کن).")
                raise RuntimeError(
                    f"{distribution} {version} is installed but {spec} is required; "
                    "repair this dependency to reinstall it"
                )
            if load:
                module = importlib.import_module(name)
                checks[name] = str(getattr(module, "__version__", version))
            else:
                checks[name] = version
        if dependency_id in TORCH_DEPENDENCIES:
            pending = _pending_torch_swap()
            if pending and pending["dependencyId"] == dependency_id:
                label = "CUDA" if pending["flavour"] == "cu" else "CPU"
                raise RuntimeError(
                    f"{label} PyTorch is downloaded and staged; restart the "
                    "app to activate it safely")
        if dependency_id == "cuda-pytorch-wheel":
            audio_dist = _distribution_version("torchaudio") or ""
            if "+cu" not in audio_dist:
                raise RuntimeError(
                    f"Installed torchaudio distribution is {audio_dist or 'missing'}; "
                    "no CUDA build on disk")
            # Disk truth, not the live module: the probe imports torch into this
            # long-running server, so sys.modules can still hold the previous
            # CPU build after pip replaced it on disk.
            torch_dist = importlib.metadata.version("torch")
            checks["torch"] = torch_dist
            if "+cu" not in torch_dist:
                raise RuntimeError(f"Installed torch distribution is {torch_dist}; no CUDA build on disk")
            live = sys.modules.get("torch")
            if live is not None and not getattr(getattr(live, "version", None), "cuda", None):
                checks["activation"] = (
                    "CUDA build installed, but this server still holds the previous PyTorch in memory; "
                    "restart the app to activate GPU acceleration"
                )
    return {"dependencyId": dependency_id, "verified": True, "checks": checks, "restartRequired": False}


def dependency_action(action, dependency_id, body):
    if dependency_id not in DEPENDENCY_IDS:
        raise HTTPException(404, f"Unknown dependency: {dependency_id}")
    mutating = action in {"download", "install", "repair"}
    if mutating and dependency_id in UNSUPPORTED_DEPENDENCIES:
        raise HTTPException(501, UNSUPPORTED_DEPENDENCIES[dependency_id])
    is_module = dependency_id in MODULE_DEPENDENCIES
    if is_module and mutating:
        # The Download button sends the catalog sourceUrl/destPath for every
        # row; those are file-dependency fields. Ignore them for pip modules
        # instead of failing the whole button with "unknown fields".
        module_body = {key: body.get(key) for key in MODULE_INSTALL_SCHEMA if key in body}
        options = _module_install_options(module_body)
    if is_module and mutating and not PRODUCTION:
        raise HTTPException(501, f"Refusing to mutate the development Python environment for {dependency_id}; install the packages externally and restart the adapter")
    if action == "download":
        if not is_module:
            validate_dependency_request(dependency_id, body)
        result = download_dependency(dependency_id, options=options if is_module else None)
        summary = "Python packages installed into the app runtime" if is_module else "Dependency files downloaded and installed"
    else:
        # Module install accepts the user-controlled install options
        # (localWheelPaths/indexUrl); every other non-download action still
        # requires a strictly empty body.
        if not (is_module and action in {"install", "repair"}):
            parse_body({}, body)
        if action == "verify":
            try:
                result = verify_dependency(dependency_id)
            except (ImportError, RuntimeError, OSError, ValueError, json.JSONDecodeError) as error:
                raise HTTPException(409, f"Verification failed for {dependency_id}: {error}") from error
            summary = "Dependency verification passed"
        elif action == "cancel":
            with DOWNLOADS_LOCK:
                event = DOWNLOADS.get(dependency_id)
                if not event:
                    raise HTTPException(409, f"No active download operation for {dependency_id}")
                event.set()
            result = {"dependencyId": dependency_id, "cancellationRequested": True}
            summary = "Dependency download cancellation requested"
        elif action == "install":
            if is_module:
                result = download_dependency(dependency_id, options=options)
                summary = "Python packages installed into the app runtime"
            elif dependency_id in FILE_DEPENDENCIES:
                # Install = download the catalog files when missing, then
                # verify. Never a fake success: verification must pass.
                try:
                    result = verify_dependency(dependency_id)
                except Exception:
                    result = download_dependency(dependency_id)
                    try:
                        verify_dependency(dependency_id)
                    except Exception as error:
                        raise HTTPException(409, f"Files are still not ready after download: {error}") from error
                summary = "Dependency files downloaded and installed"
            else:
                raise HTTPException(501, f"No install action for {dependency_id}")
        elif action == "repair":
            if is_module or dependency_id in FILE_DEPENDENCIES:
                result = download_dependency(dependency_id, True, options if is_module else None)
                summary = "Python packages reinstalled into the app runtime" if is_module else "Dependency files downloaded again and repaired"
            else:
                raise HTTPException(501, f"No repair action for {dependency_id}")
        else:
            raise ValueError(action)
    return envelope(f"dependency.{action}:{dependency_id}", summary, result)


# Everything the main path needs, in dependency order. GPU packs and the
# optional separation/ONNX packs are opt-in flags, never forced.
# pretrained-v2-f0 is what the main clone/train path needs; all 24 variants
# stay an optional row instead of blocking install-all behind ~1.7 GB.
INSTALL_ALL_REQUIRED = [
    "pytorch-core", "fairseq-core", "hubert-base", ASTRAF0_DEPENDENCY_ID,
    "faiss-index", "pretrained-v2-f0", "training-toolkit", "ffmpeg-ffprobe",
    "librosa-soundfile", "sounddevice-portaudio",
]
# The default separation model is part of the main path; the full
# five-model PyMSS pack remains optional.
INSTALL_ALL_DEFAULT_PYMSS_MODEL = "vocals-bs-roformer-368"


def _install_all_worker(include_optional, include_gpu):
    # (kind, id, required) — a failure never stops the remaining steps:
    # one filtered host used to leave every later row unattempted while
    # the UI showed a bare "missing files" line for each of them.
    plan = []
    if include_gpu:
        # CUDA first: installing the CPU core first and swapping flavours
        # afterwards downloads torch twice and replaces files the backend
        # has already loaded. If CUDA fails, the CPU core below is the
        # fallback; if it succeeds, pytorch-core only adds its extras.
        plan.append(("dependency", "cuda-pytorch-wheel", False))
    plan += [("dependency", dependency_id, True) for dependency_id in INSTALL_ALL_REQUIRED]
    plan.append(("pymss-model", INSTALL_ALL_DEFAULT_PYMSS_MODEL, True))
    if include_optional:
        plan += [("dependency", "uvr5-weights-pack", False),
                 ("dependency", "pretrained-all", False),
                 ("dependency", "onnx-export", False)]
    with DOWNLOADS_LOCK:
        INSTALL_ALL_STATE.update({"state": "running", "current": "",
                                  "completed": [], "failed": [],
                                  "optionalFailed": [],
                                  "total": len(plan), "detail": ""})
    for kind, item_id, required in plan:
        with DOWNLOADS_LOCK:
            if INSTALL_ALL_STATE["state"] == "cancelling":
                break
            INSTALL_ALL_STATE["current"] = item_id
        try:
            if kind == "pymss-model":
                missing = [dest.name for _url, dest, _size in _pymss_entries([item_id])
                           if not _file_looks_complete(dest)]
                if missing:
                    download_pymss_weights([item_id])
                    detail = "installed"
                else:
                    detail = "already installed"
            else:
                try:
                    verify_dependency(item_id, load=False)
                    detail = "already installed"
                except Exception:
                    result = download_dependency(item_id)
                    detail = ("staged; restart the app to activate"
                              if result.get("restartRequired") else "installed")
            with DOWNLOADS_LOCK:
                INSTALL_ALL_STATE["completed"].append(
                    {"dependencyId": item_id, "detail": detail})
        except Exception as error:
            LOGGER.error("Install-all failed at %s: %s", item_id, error)
            entry = {"dependencyId": item_id,
                     "error": f"{type(error).__name__}: {error}"[:2000]}
            with DOWNLOADS_LOCK:
                INSTALL_ALL_STATE["failed" if required else "optionalFailed"].append(entry)
            # keep going: later steps may still succeed
    with DOWNLOADS_LOCK:
        cancelled = INSTALL_ALL_STATE["state"] == "cancelling"
        INSTALL_ALL_STATE.update({
            "state": "cancelled" if cancelled else
                     "failed" if INSTALL_ALL_STATE["failed"] else "succeeded",
            "current": "",
            "detail": "cancelled by user" if cancelled else "",
        })


@app.post("/api/dependencies/install-all")
def dependency_install_all(body: dict):
    global INSTALL_ALL_THREAD
    params = parse_body({"includeOptional": bool, "includeGpu": bool}, body)
    with DOWNLOADS_LOCK:
        if INSTALL_ALL_STATE["state"] in {"running", "cancelling"} or DOWNLOADS:
            raise HTTPException(409, "A dependency operation is already running; "
                                     "wait for it or cancel it first")
    INSTALL_ALL_THREAD = threading.Thread(
        target=_install_all_worker,
        args=(params["includeOptional"], params["includeGpu"]),
        daemon=True, name="rvc-install-all")
    INSTALL_ALL_THREAD.start()
    return envelope("dependencies.install_all",
                    "Installing all required dependencies in order; progress "
                    "arrives via /api/dependencies/progress",
                    download_progress_snapshot())


@app.post("/api/dependencies/install-all/cancel")
def dependency_install_all_cancel(body: dict):
    parse_body({}, body)
    with DOWNLOADS_LOCK:
        if INSTALL_ALL_STATE["state"] == "running":
            INSTALL_ALL_STATE["state"] = "cancelling"
        for event in DOWNLOADS.values():
            event.set()
    return envelope("dependencies.install_all.cancel",
                    "Install-all cancellation requested; completed dependencies stay installed",
                    download_progress_snapshot())


@app.get("/api/dependencies/progress")
def dependency_progress():
    return envelope("dependencies.progress", "Live dependency operation progress",
                    download_progress_snapshot())


@app.get("/api/dependencies/status")
def dependency_status():
    """Real per-dependency state from the local backend, never catalog guesses."""
    statuses = {}
    with DOWNLOADS_LOCK:
        active = set(DOWNLOADS)
    for dependency_id in sorted(DEPENDENCY_IDS):
        if dependency_id in active:
            statuses[dependency_id] = {"verified": False, "active": True, "detectedVersion": "In progress", "detail": ""}
            continue
        try:
            # Presence check only: files on disk or package metadata.
            # No checksum and no import test is performed here.
            result = verify_dependency(dependency_id, load=False)
            values = [str(value) for value in result["checks"].values() if isinstance(value, str)]
            statuses[dependency_id] = {
                "verified": True,
                "detectedVersion": (values[0][:80] if values else "Verified locally"),
                "detail": "",
            }
        except Exception as error:
            pending = _pending_torch_swap()
            staged = bool(pending and pending["dependencyId"] == dependency_id)
            statuses[dependency_id] = {
                "verified": False,
                "detectedVersion": "Restart to activate" if staged else "Not installed",
                "detail": f"{type(error).__name__}: {error}"[:300],
                "lastError": LAST_DEPENDENCY_ERRORS.get(dependency_id, ""),
                "pendingRestart": staged,
            }
    return envelope("dependencies.status", "Local dependency status", statuses)


@app.post("/api/dependencies/{dependency_id}/download")
def dependency_download(dependency_id: str, body: dict):
    return dependency_action("download", dependency_id, body)


@app.post("/api/dependencies/{dependency_id}/install")
def dependency_install(dependency_id: str, body: dict):
    return dependency_action("install", dependency_id, body)


@app.post("/api/dependencies/{dependency_id}/repair")
def dependency_repair(dependency_id: str, body: dict):
    return dependency_action("repair", dependency_id, body)


@app.post("/api/dependencies/{dependency_id}/verify")
def dependency_verify(dependency_id: str, body: dict):
    return dependency_action("verify", dependency_id, body)


@app.post("/api/dependencies/{dependency_id}/cancel")
def dependency_cancel(dependency_id: str, body: dict):
    return dependency_action("cancel", dependency_id, body)


# --- Recording studio -------------------------------------------------------
# Takes recorded in the app live under DATA_DIR/recordings/<category>/ with a
# small index.json for tags/selection, so a training dataset can be built
# from the best takes without hunting through folders by hand.

RECORDING_EXTENSIONS = {".wav", ".webm", ".ogg", ".mp3", ".m4a"}

# Two independent voice-clone projects: singing and speaking datasets are
# never mixed. Each has ready-made categories, a small pilot checklist to
# validate the recording chain first, and a full target of 30-45 useful
# minutes. Progress is always computed from the real files on disk.
VOICE_PROJECTS = {
    "singing": {
        "titleEn": "Singing",
        "titleFa": "خوانندگی",
        "categories": [
            ("natural", "Natural Singing", "خوانندگی طبیعی"),
            ("low-register", "Low Register", "محدوده‌ی بم"),
            ("mid-register", "Mid Register", "محدوده‌ی میانی"),
            ("high-register", "High Register", "محدوده‌ی بالا و اوج"),
            ("sustained-notes", "Sustained Notes", "نت‌های کشیده"),
            ("vibrato", "Vibrato", "ویبره"),
            ("melisma-runs", "Melisma & Runs", "تحریر و ران"),
            ("falsetto", "Falsetto", "فالستو"),
            ("chest-voice", "Chest Voice", "صدای سینه‌ای"),
            ("head-voice", "Head Voice", "صدای سر"),
            ("belt", "Belt", "بلت و اجرای قدرتمند"),
            ("soft-singing", "Soft Singing", "خوانندگی آرام"),
            ("breathiness", "Breathiness", "اجرای نفس‌دار"),
            ("vocal-fry", "Vocal Fry", "وکال فرای"),
            ("rap", "Rap", "رپ و اجرای ریتمیک"),
            ("emotional", "Emotional Singing", "خوانندگی احساسی"),
            ("rock-metal", "Rock / Metal", "راک و متال"),
        ],
        "pilot": [
            ("natural", "Natural singing", "خوانندگی طبیعی", ["natural"], 30),
            ("low", "Low register", "محدوده‌ی بم", ["low-register"], 20),
            ("mid", "Mid register", "محدوده‌ی میانی", ["mid-register"], 20),
            ("high", "High register", "محدوده‌ی بالا", ["high-register"], 20),
            ("techniques", "Techniques (runs, vibrato, falsetto, emotional)",
             "تکنیک‌ها (تحریر، ویبره، فالستو، احساسی)",
             ["melisma-runs", "vibrato", "falsetto", "emotional"], 60),
        ],
    },
    "speaking": {
        "titleEn": "Speaking",
        "titleFa": "گفتار و دوبله",
        "categories": [
            ("natural-speech", "Natural Speech", "صحبت روزمره"),
            ("narration", "Narration", "نریشن"),
            ("documentary", "Documentary", "گویندگی مستند"),
            ("storytelling", "Storytelling", "داستان‌گویی"),
            ("commercial", "Commercial", "تبلیغاتی و پرانرژی"),
            ("neutral-dubbing", "Neutral Dubbing", "دوبله‌ی خنثی"),
            ("emotional-dubbing", "Emotional Dubbing", "دوبله‌ی احساسی"),
            ("angry", "Angry", "عصبانیت"),
            ("sad", "Sad", "غمگین"),
            ("happy", "Happy", "خوشحال"),
            ("whispering", "Whispering", "نجوا"),
            ("shouting", "Shouting", "فریاد"),
            ("deep-voice", "Deep Voice", "صدای بم"),
            ("soft-voice", "Soft Voice", "صدای آرام"),
            ("character-voices", "Character Voices", "شخصیت‌پردازی صوتی"),
            ("laughing", "Laughing", "خنده‌ی طبیعی"),
            ("crying", "Crying", "گریه و بغض"),
            ("breathing", "Breathing", "تنفس طبیعی"),
        ],
        "pilot": [
            ("natural", "Natural speech", "صحبت طبیعی", ["natural-speech"], 45),
            ("narration", "Narration", "نریشن", ["narration"], 30),
            ("character-emotion", "Character & emotion (angry, sad, whisper, energetic)",
             "شخصیت و احساس (عصبانیت، غم، نجوا، پرانرژی)",
             ["angry", "sad", "whispering", "commercial"], 60),
        ],
    },
}
VOICE_FULL_TARGET_MIN_SECONDS = 30 * 60
VOICE_FULL_TARGET_MAX_SECONDS = 45 * 60

# --- Voice profiles ---------------------------------------------------------
# The app is for everyone, not one singer: each person (or studio client)
# has a profile with its own Singing and Speaking projects, categories,
# dataset and final models. Nothing is named after the app author.
#   profiles.json (in DATA_DIR): [{id, name, slug, createdIso}], active id
#   recordings: <recordingsRoot>/profiles/<profileId>/<project>/<category>/
#   experiment/model names: <slug>-singing / <slug>-speaking
# The slug is fixed at creation (ASCII, safe in engine paths); the display
# name is free text (Persian welcome) and can be renamed any time. Hundreds
# of profiles are just folders plus one small JSON list.
def _profiles_path():
    return DATA_DIR / "profiles.json"
_PROFILES_LOCK = threading.RLock()


def _profile_slug(name, taken):
    slug = re.sub(r"[^a-z0-9]+", "-", str(name).strip().lower()).strip("-")
    if not slug:
        slug = "voice"
    base = slug
    suffix = 2
    while slug in taken:
        slug = f"{base}-{suffix}"
        suffix += 1
    return slug


def _save_profiles(state):
    path = _profiles_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_suffix(".tmp")
    temporary.write_text(
        json.dumps(state, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    os.replace(temporary, path)


def _load_profiles_state():
    path = _profiles_path()
    if path.is_file():
        try:
            data = json.loads(path.read_text(encoding="utf-8"))
            if type(data) is dict and isinstance(data.get("profiles"), list) \
                    and data["profiles"]:
                return data
        except (OSError, ValueError):
            LOGGER.warning("Profiles file unreadable; rebuilding it")
    return None


def _migrate_legacy_recordings(profile):
    """Move pre-profile takes into the first profile, losing nothing.

    Legacy layout was recordings/<project>/<category>/ (plus unassigned
    recordings/<category>/). Directories are renamed in place inside the
    same recordings root and index keys follow; external registered takes
    keep their files and only gain the profile tag.
    """
    root = recordings_root()
    target_root = root / "profiles" / profile["id"]
    index = _recordings_index()
    moved = 0
    if root.is_dir():
        for project in VOICE_PROJECTS:
            source = root / project
            if source.is_dir():
                target = target_root / project
                target.parent.mkdir(parents=True, exist_ok=True)
                if target.exists():
                    for child in sorted(source.rglob("*")):
                        if child.is_file():
                            dest = target / child.relative_to(source)
                            dest.parent.mkdir(parents=True, exist_ok=True)
                            if not dest.exists():
                                child.rename(dest)
                                moved += 1
                else:
                    source.rename(target)
                    moved += sum(1 for path in target.rglob("*") if path.is_file())
        # Unassigned legacy category folders (not profiles/projects/index).
        for child in sorted(root.iterdir()):
            if child.is_dir() and child.name not in {"profiles", *VOICE_PROJECTS}:
                target = target_root / child.name
                target.parent.mkdir(parents=True, exist_ok=True)
                if not target.exists():
                    child.rename(target)
                    moved += sum(1 for path in target.rglob("*") if path.is_file())
    # Index keys follow the moved files; every legacy entry belongs to the
    # first profile.
    root_text = str(root)
    new_index = {}
    for key, meta in index.items():
        meta = dict(meta)
        meta.setdefault("profileId", profile["id"])
        new_key = key
        for project in VOICE_PROJECTS:
            old_prefix = str(root / project)
            if key.startswith(old_prefix + os.sep):
                new_key = str(target_root / project) + key[len(old_prefix):]
                break
        else:
            if key.startswith(root_text + os.sep) \
                    and not key.startswith(str(root / "profiles") + os.sep):
                relative = key[len(root_text) + 1:]
                if os.sep in relative:
                    new_key = str(target_root / relative)
        new_index[new_key] = meta
    _save_recordings_index(new_index)
    if moved:
        LOGGER.info("Legacy recordings migrated into profile %s: %d files",
                    profile["id"], moved)
    return moved


def _migrate_legacy_voice_names(profile):
    """Rename legacy PeDitX-* dataset/experiment/model artifacts.

    Best effort and never destructive: an artifact is renamed only when
    the generic target does not exist yet; anything skipped stays where it
    is and keeps working under its old name.
    """
    renamed = []
    for project, legacy in (("singing", "PeDitX-Singing"),
                            ("speaking", "PeDitX-Speaking")):
        generic = f"{profile['slug']}-{project}"
        pairs = [
            (DATA_DIR / "datasets" / legacy, DATA_DIR / "datasets" / generic),
            (ENGINE_DIR / "logs" / legacy, ENGINE_DIR / "logs" / generic),
            (ENGINE_DIR / "assets" / "weights" / f"{legacy}.pth",
             ENGINE_DIR / "assets" / "weights" / f"{generic}.pth"),
        ]
        weight_root = Path(CONFIG["weightRoot"]).expanduser()
        if weight_root.is_absolute():
            pairs.append((weight_root / f"{legacy}.pth",
                          weight_root / f"{generic}.pth"))
        for source, target in pairs:
            try:
                if source.exists() and not target.exists():
                    target.parent.mkdir(parents=True, exist_ok=True)
                    source.rename(target)
                    renamed.append(f"{source} -> {target}")
            except OSError as error:
                LOGGER.warning("Legacy voice artifact not renamed %s: %s",
                               source, error)
        # Index files carry the experiment name as a prefix.
        for folder in (ENGINE_DIR / "assets" / "indices",
                       Path(CONFIG["indexRoot"]).expanduser()):
            try:
                if folder.is_dir():
                    for path in sorted(folder.glob(f"{legacy}*.index")):
                        target = folder / (generic + path.name[len(legacy):])
                        if not target.exists():
                            path.rename(target)
                            renamed.append(f"{path} -> {target}")
            except OSError as error:
                LOGGER.warning("Legacy index not renamed in %s: %s", folder, error)
    if renamed:
        LOGGER.info("Legacy voice artifacts renamed: %s", "; ".join(renamed))
    return renamed


def ensure_profiles():
    """Load profiles, creating + migrating the first one when needed."""
    with _PROFILES_LOCK:
        state = _load_profiles_state()
        if state is not None:
            ids = {item["id"] for item in state["profiles"]}
            if state.get("activeProfileId") not in ids:
                state["activeProfileId"] = state["profiles"][0]["id"]
                _save_profiles(state)
            return state
        profile = {
            "id": "profile-1",
            "name": "My Voice",
            "slug": _profile_slug("My Voice", set()),
            "createdIso": utc_now(),
        }
        state = {"profiles": [profile], "activeProfileId": profile["id"]}
        _save_profiles(state)
        # Existing data (the author's included) becomes this profile's;
        # the name is generic and renameable in the UI.
        _migrate_legacy_recordings(profile)
        _migrate_legacy_voice_names(profile)
        return state


def _profile_by_id(state, profile_id):
    for profile in state["profiles"]:
        if profile["id"] == profile_id:
            return profile
    return None


def resolve_profile(profile_id=""):
    state = ensure_profiles()
    wanted = str(profile_id or "").strip() or state["activeProfileId"]
    profile = _profile_by_id(state, wanted)
    if profile is None:
        raise HTTPException(400, f"Unknown voice profile: {wanted}")
    return profile


def profile_exp_name(profile, project):
    return f"{profile['slug']}-{project}"


def list_profiles():
    state = ensure_profiles()
    return {
        "profiles": [
            {**profile,
             "singingExpName": profile_exp_name(profile, "singing"),
             "speakingExpName": profile_exp_name(profile, "speaking")}
            for profile in state["profiles"]
        ],
        "activeProfileId": state["activeProfileId"],
    }


def create_profile(body):
    params = parse_body({"name": str}, body)
    name = params["name"].strip()
    if not name or len(name) > 80:
        raise HTTPException(400, "Profile name must be 1-80 characters")
    with _PROFILES_LOCK:
        state = ensure_profiles()
        taken = {item["slug"] for item in state["profiles"]}
        numbers = [int(item["id"].split("-")[-1]) for item in state["profiles"]
                   if item["id"].startswith("profile-")
                   and item["id"].split("-")[-1].isdigit()]
        profile = {
            "id": f"profile-{max(numbers, default=0) + 1}",
            "name": name,
            "slug": _profile_slug(name, taken),
            "createdIso": utc_now(),
        }
        state["profiles"].append(profile)
        state["activeProfileId"] = profile["id"]
        _save_profiles(state)
    LOGGER.info("Voice profile created: %s (%s)", profile["name"], profile["id"])
    return {**list_profiles(), "profile": profile}


def rename_profile(body):
    params = parse_body({"id": str, "name": str}, body)
    name = params["name"].strip()
    if not name or len(name) > 80:
        raise HTTPException(400, "Profile name must be 1-80 characters")
    with _PROFILES_LOCK:
        state = ensure_profiles()
        profile = _profile_by_id(state, params["id"].strip())
        if profile is None:
            raise HTTPException(400, f"Unknown voice profile: {params['id']}")
        # Display name only: slug/id (and therefore existing datasets and
        # models) stay stable, so renaming never orphans trained work.
        profile["name"] = name
        _save_profiles(state)
    return {**list_profiles(), "profile": profile}


def set_active_profile(body):
    params = parse_body({"id": str}, body)
    with _PROFILES_LOCK:
        state = ensure_profiles()
        if _profile_by_id(state, params["id"].strip()) is None:
            raise HTTPException(400, f"Unknown voice profile: {params['id']}")
        state["activeProfileId"] = params["id"].strip()
        _save_profiles(state)
    return list_profiles()


def valid_voice_project(value):
    project = str(value or "").strip().lower()
    if project and project not in VOICE_PROJECTS:
        raise HTTPException(
            400, "Unknown voice project; use 'singing', 'speaking' or empty "
                 "for an unassigned recording")
    return project


def _recording_project_of(path, meta):
    project = str(meta.get("project") or "").strip().lower()
    if project in VOICE_PROJECTS:
        return project
    try:
        parts = path.relative_to(recordings_root()).parts
    except ValueError:
        return ""
    # profiles/<id>/<project>/<category>/file
    if len(parts) >= 4 and parts[0] == "profiles" and parts[2] in VOICE_PROJECTS:
        return parts[2]
    if len(parts) >= 3 and parts[0] in VOICE_PROJECTS:
        return parts[0]
    return ""


def _recording_profile_of(path, meta):
    profile_id = str(meta.get("profileId") or "").strip()
    if profile_id:
        return profile_id
    try:
        parts = path.relative_to(recordings_root()).parts
    except ValueError:
        return ""
    if len(parts) >= 3 and parts[0] == "profiles":
        return parts[1]
    return ""


_duration_cache = {}


def _recording_duration_seconds(path):
    """Real duration of a take, or None when it cannot be measured.

    WAV is read with the standard library; other formats go through the
    app's ffprobe when present. Nothing is guessed from file size.
    """
    try:
        stat = path.stat()
    except OSError:
        return None
    key = (str(path), stat.st_size, stat.st_mtime_ns)
    if key in _duration_cache:
        return _duration_cache[key]
    duration = None
    if path.suffix.lower() == ".wav":
        try:
            with wave.open(str(path), "rb") as handle:
                rate = handle.getframerate()
                if rate:
                    duration = handle.getnframes() / rate
        except (wave.Error, EOFError, OSError):
            duration = None
    if duration is None:
        ffmpeg = _ffmpeg_executable()
        ffprobe = None
        if ffmpeg:
            candidate = Path(ffmpeg).with_name(
                "ffprobe.exe" if os.name == "nt" else "ffprobe")
            ffprobe = str(candidate) if candidate.is_file() else shutil.which("ffprobe")
        if ffprobe:
            try:
                result = subprocess.run(
                    [ffprobe, "-v", "error", "-show_entries", "format=duration",
                     "-of", "csv=p=0", str(path)],
                    capture_output=True, text=True, timeout=15, check=False)
                duration = float((result.stdout or "").strip())
            except (OSError, ValueError, subprocess.SubprocessError):
                duration = None
    if duration is not None and duration < 0:
        duration = None
    _duration_cache[key] = duration
    return duration


def _voice_projects_summary(recordings, profile):
    summary = []
    for project_id, spec in VOICE_PROJECTS.items():
        mine = [item for item in recordings if item["project"] == project_id]
        categories = []
        for category_id, label_en, label_fa in spec["categories"]:
            takes = [item for item in mine if item["category"] == category_id]
            categories.append({
                "id": category_id, "labelEn": label_en, "labelFa": label_fa,
                "count": len(takes),
                "seconds": round(sum(item["durationSeconds"] or 0 for item in takes), 1),
                "selectedSeconds": round(sum(
                    item["durationSeconds"] or 0 for item in takes if item["selected"]), 1),
            })
        by_category = {item["id"]: item["seconds"] for item in categories}
        pilot = []
        for pilot_id, label_en, label_fa, category_ids, target in spec["pilot"]:
            seconds = round(sum(by_category.get(cid, 0) for cid in category_ids), 1)
            pilot.append({
                "id": pilot_id, "labelEn": label_en, "labelFa": label_fa,
                "targetSeconds": target, "seconds": seconds,
                "done": seconds >= target,
            })
        summary.append({
            "id": project_id, "expName": profile_exp_name(profile, project_id),
            "titleEn": f"{profile['name']} — {spec['titleEn']}",
            "titleFa": f"{profile['name']} — {spec['titleFa']}",
            "count": len(mine),
            "totalSeconds": round(sum(item["durationSeconds"] or 0 for item in mine), 1),
            "selectedSeconds": round(sum(
                item["durationSeconds"] or 0 for item in mine if item["selected"]), 1),
            "fullTargetMinSeconds": VOICE_FULL_TARGET_MIN_SECONDS,
            "fullTargetMaxSeconds": VOICE_FULL_TARGET_MAX_SECONDS,
            "categories": categories, "pilot": pilot,
        })
    return summary


def recordings_root():
    configured = str(CONFIG.get("recordingsRoot") or "").strip()
    if configured:
        return Path(configured).expanduser().resolve()
    return (DATA_DIR / "recordings").resolve()


def _recordings_index():
    path = recordings_root() / "index.json"
    if path.is_file():
        try:
            data = json.loads(path.read_text(encoding="utf-8"))
            if type(data) is dict:
                return data
        except (OSError, ValueError):
            LOGGER.warning("Recordings index unreadable; starting a fresh one")
    return {}


def _save_recordings_index(index):
    root = recordings_root()
    root.mkdir(parents=True, exist_ok=True)
    (root / "index.json").write_text(json.dumps(index, ensure_ascii=False, indent=2), encoding="utf-8")


def _recording_path(value):
    root = recordings_root()
    path = Path(value).expanduser().resolve()
    if path.suffix.lower() not in RECORDING_EXTENSIONS:
        raise HTTPException(403, "Recording path is outside the recordings folder")
    if root in path.parents:
        return path
    # A take registered in place (scanned from the user's own folder,
    # never copied) is reachable only through its index entry.
    meta = _recordings_index().get(str(path), {})
    if meta.get("external"):
        return path
    raise HTTPException(403, "Recording path is outside the recordings folder")


def valid_category(value):
    """Recording category: Persian names are welcome here.

    Categories are only folders under the recordings root, so unicode
    letters are safe; path separators and traversal are not.
    """
    category = str(value or "").strip() or "default"
    if (len(category) > 64 or category in {".", ".."}
            or any(char in category for char in '/\\:*?"<>|\x00')):
        raise HTTPException(
            400, "Invalid category; use up to 64 characters without path separators")
    return category


def save_recording(body):
    params = parse_body({"category": str, "tags": str, "format": str,
                         "audioBase64": str, "project": str,
                         "profileId": str}, body)
    profile = resolve_profile(params["profileId"])
    project = valid_voice_project(params["project"])
    category = valid_category(params["category"])
    extension = "." + params["format"].strip().lower().lstrip(".")
    if extension not in RECORDING_EXTENSIONS:
        raise HTTPException(415, f"Unsupported recording format: {params['format']}")
    try:
        audio = base64.b64decode(params["audioBase64"], validate=True)
    except Exception as error:
        raise HTTPException(400, "audioBase64 is not valid base64") from error
    if not audio or len(audio) > 100 * 1024 * 1024:
        raise HTTPException(400, "Recording is empty or larger than 100 MB")
    # Each profile keeps its own tree
    # (recordings/profiles/<id>/<project>/<category>) so one person's
    # takes can never land in another profile's dataset.
    base = recordings_root() / "profiles" / profile["id"]
    folder = base / project / category if project else base / category
    folder.mkdir(parents=True, exist_ok=True)
    stamp = datetime.now(timezone.utc).strftime("%Y%m%d-%H%M%S")
    path = folder / f"take-{stamp}-{uuid.uuid4().hex[:6]}{extension}"
    path.write_bytes(audio)
    index = _recordings_index()
    tags = [tag.strip() for tag in params["tags"].split(",") if tag.strip()]
    index[str(path)] = {"category": category, "tags": tags, "selected": False,
                        "project": project, "profileId": profile["id"],
                        "createdIso": utc_now()}
    _save_recordings_index(index)
    LOGGER.info("Recording saved: %s (%d bytes, profile %s, project %s, category %s)",
                path, len(audio), profile["id"], project or "-", category)
    return {"path": str(path), "category": category, "tags": tags,
            "project": project, "profileId": profile["id"],
            "sizeBytes": len(audio),
            "durationSeconds": _recording_duration_seconds(path)}


def list_recordings(profile_id=""):
    profile = resolve_profile(profile_id)
    index = _recordings_index()
    recordings = []
    root = recordings_root()
    if root.is_dir():
        for path in sorted(root.rglob("*")):
            if path.is_file() and path.suffix.lower() in RECORDING_EXTENSIONS:
                meta = index.get(str(path), {})
                recordings.append({
                    "path": str(path), "fileName": path.name,
                    "category": meta.get("category", path.parent.name),
                    "project": _recording_project_of(path, meta),
                    "profileId": _recording_profile_of(path, meta),
                    "tags": meta.get("tags", []),
                    "selected": bool(meta.get("selected", False)),
                    "createdIso": meta.get("createdIso", ""),
                    "sizeLabel": _size_label(path.stat().st_size),
                    "durationSeconds": _recording_duration_seconds(path),
                    "external": False,
                })
    # Takes registered in place from the user's own folders: listed and
    # usable for training, but the files stay exactly where they are.
    known = {item["path"] for item in recordings}
    for key, meta in sorted(index.items()):
        if not meta.get("external") or key in known:
            continue
        path = Path(key)
        if not path.is_file() or path.suffix.lower() not in RECORDING_EXTENSIONS:
            continue
        recordings.append({
            "path": str(path), "fileName": path.name,
            "category": meta.get("category", path.parent.name),
            "project": _recording_project_of(path, meta),
            "profileId": _recording_profile_of(path, meta),
            "tags": meta.get("tags", []),
            "selected": bool(meta.get("selected", False)),
            "createdIso": meta.get("createdIso", ""),
            "sizeLabel": _size_label(path.stat().st_size),
            "durationSeconds": _recording_duration_seconds(path),
            "external": True,
        })
    # One profile at a time: other people's takes never appear here.
    recordings = [item for item in recordings
                  if item["profileId"] == profile["id"]]
    categories = sorted({item["category"] for item in recordings})
    return {"recordings": recordings, "categories": categories,
            "selectedCount": sum(1 for item in recordings if item["selected"]),
            "projects": _voice_projects_summary(recordings, profile),
            "profile": profile,
            "recordingsRoot": str(root)}


def select_recording(body):
    params = parse_body({"path": str, "selected": bool}, body)
    path = _recording_path(params["path"])
    if not path.is_file():
        raise HTTPException(404, f"Recording not found: {params['path']}")
    index = _recordings_index()
    meta = index.setdefault(str(path), {"category": path.parent.name, "tags": []})
    meta["selected"] = params["selected"]
    _save_recordings_index(index)
    return {"path": str(path), "selected": params["selected"]}


def delete_recording(body):
    params = parse_body({"path": str}, body)
    path = _recording_path(params["path"])
    index = _recordings_index()
    meta = index.pop(str(path), {})
    external = bool(meta.get("external"))
    if not external:
        path.unlink(missing_ok=True)
    # An external take is only unregistered; the user's raw file is never
    # deleted by the app.
    _save_recordings_index(index)
    LOGGER.info("Recording %s: %s", "unregistered" if external else "deleted", path)
    return {"path": str(path), "deleted": not external, "unregistered": external}


def update_recording(body):
    """Edit a take's project/category (moves the file) and/or tags."""
    params = parse_body({"path": str, "category": str, "tags": str,
                         "project": str}, body)
    path = _recording_path(params["path"])
    if not path.is_file():
        raise HTTPException(404, f"Recording not found: {params['path']}")
    project = valid_voice_project(params["project"])
    category = valid_category(params["category"])
    tags = [tag.strip() for tag in params["tags"].split(",") if tag.strip()]
    index = _recordings_index()
    meta = index.pop(str(path), {})
    profile = resolve_profile(_recording_profile_of(path, meta))
    base = recordings_root() / "profiles" / profile["id"]
    folder = base / project / category if project else base / category
    if meta.get("external"):
        # Registered in place: only the label changes, the file never moves.
        folder = path.parent
    if folder != path.parent:
        folder.mkdir(parents=True, exist_ok=True)
        target = folder / path.name
        if target.exists():
            target = folder / f"{path.stem}-{uuid.uuid4().hex[:6]}{path.suffix}"
        path.rename(target)
        path = target
    meta.update({"category": category, "tags": tags, "project": project,
                 "profileId": profile["id"]})
    meta.setdefault("selected", False)
    index[str(path)] = meta
    _save_recordings_index(index)
    return {"path": str(path), "category": category, "tags": tags,
            "project": project, "profileId": profile["id"]}


def send_recordings_to_dataset(body):
    """Copy takes into a training dataset folder.

    Singing and speaking are separate models with separate datasets: a
    dataset is built from one voice project only, and a selection spanning
    both projects is refused instead of silently mixing them.
    """
    params = parse_body({"expName": str, "category": str, "project": str,
                         "allProject": bool, "profileId": str}, body)
    profile = resolve_profile(params["profileId"])
    project = valid_voice_project(params["project"])
    # Validation order is fixed: first the singing/speaking mix check,
    # then the experiment-name check, then the empty-selection check.
    # When singing and speaking takes are mixed, that is the real problem
    # the user must see, even if the experiment name is also invalid; and
    # an invalid experiment name is reported before an empty selection.
    listing = list_recordings(profile["id"])["recordings"]
    if params["allProject"]:
        if not project:
            raise HTTPException(
                400, "Choose the Singing or Speaking project first; a whole "
                     "dataset is built from one project only")
        # Categories are organisation and quality control only, never
        # training labels: the approved (selected) takes from every
        # category of this one model combine into its single dataset.
        chosen = [item for item in listing
                  if item["project"] == project and item["selected"]]
    elif params["category"].strip():
        chosen = [item for item in listing
                  if item["category"] == params["category"].strip()
                  and (not project or item["project"] == project)]
    else:
        chosen = [item for item in listing if item["selected"]
                  and (not project or item["project"] == project)]
    projects_present = {item["project"] for item in chosen if item["project"]}
    if len(projects_present) > 1:
        raise HTTPException(
            400,
            "Singing and speaking takes are selected together. They are two "
            "separate models (Singing and Speaking) and must "
            "never share one dataset; send each project separately.")
    exp_raw = params["expName"].strip()
    if not exp_raw and project:
        exp_raw = profile_exp_name(profile, project)
    try:
        exp_name = valid_name(exp_raw, "expName")
    except HTTPException:
        raise HTTPException(
            400,
            "Experiment name must use ASCII letters, digits, dot, underscore "
            "or dash (the training engine uses it in file paths and logs, "
            "where Persian names break upstream tools). The recording "
            "category itself may be Persian.") from None
    if not chosen:
        if params["allProject"]:
            raise HTTPException(
                400, "No approved takes in this project yet: tick the good "
                     "takes across its categories first, then send them "
                     "together to the single training dataset")
        raise HTTPException(400, "No recordings chosen: select takes or give a category first")
    dataset_dir = (DATA_DIR / "datasets" / exp_name).resolve()
    dataset_dir.mkdir(parents=True, exist_ok=True)
    copied = []
    for item in chosen:
        source = Path(item["path"])
        # Browser takes are webm/opus; the training dataset is always wav,
        # converted with the app's ffmpeg, never assumed readable upstream.
        target = dataset_dir / f"{source.stem}.wav"
        if source.suffix.lower() == ".wav":
            if not (target.exists() and target.stat().st_size == source.stat().st_size):
                shutil.copy2(source, target)
        elif not target.exists():
            _convert_audio_to_wav(source, target)
        copied.append(str(target))
    LOGGER.info("Dataset %s: %d recordings copied to %s", exp_name, len(copied), dataset_dir)
    return {"expName": exp_name, "datasetDir": str(dataset_dir), "copied": copied,
            "format": "wav", "project": project, "profileId": profile["id"],
            "totalSeconds": round(sum(
                item["durationSeconds"] or 0 for item in chosen), 1)}


def change_recordings_root(body):
    """Point samples/recordings at a user-chosen folder.

    Existing takes move only when the user explicitly asks; otherwise they
    stay in the old folder and the report says so plainly. External
    registered takes are never moved either way.
    """
    params = parse_body({"path": str, "moveExisting": bool}, body)
    raw = params["path"].strip()
    if not raw:
        raise HTTPException(400, "Choose a folder for samples and recordings first")
    new_root = Path(raw).expanduser().resolve()
    old_root = recordings_root()
    if new_root == old_root:
        return {"recordingsRoot": str(new_root), "moved": 0, "leftBehind": 0,
                "unchanged": True}
    if old_root in new_root.parents or new_root in old_root.parents:
        raise HTTPException(
            400, "The new recordings folder must not be inside the current "
                 "one or contain it; choose a separate folder")
    try:
        new_root.mkdir(parents=True, exist_ok=True)
    except OSError as error:
        raise HTTPException(
            400, f"Cannot create the recordings folder {new_root}: {error}") from error
    index = _recordings_index()
    moved = 0
    left_behind = 0
    renamed = []
    if old_root.is_dir():
        takes = [path for path in sorted(old_root.rglob("*"))
                 if path.is_file() and path.suffix.lower() in RECORDING_EXTENSIONS]
        if params["moveExisting"]:
            new_index_path = new_root / "index.json"
            merged = {}
            if new_index_path.is_file():
                try:
                    data = json.loads(new_index_path.read_text(encoding="utf-8"))
                    if type(data) is dict:
                        merged = data
                except (OSError, ValueError):
                    merged = {}
            for path in takes:
                target = new_root / path.relative_to(old_root)
                target.parent.mkdir(parents=True, exist_ok=True)
                if target.exists():
                    target = target.with_name(
                        f"{target.stem}-{uuid.uuid4().hex[:6]}{target.suffix}")
                    renamed.append(str(target))
                shutil.copy2(path, target)
                meta = index.pop(str(path), {})
                merged[str(target)] = meta
                path.unlink()
                moved += 1
            # External registrations survive the move untouched.
            for key, meta in index.items():
                if meta.get("external"):
                    merged.setdefault(key, meta)
            (new_root / "index.json").write_text(
                json.dumps(merged, ensure_ascii=False, indent=2), encoding="utf-8")
        else:
            left_behind = len(takes)
    value = copy.deepcopy(CONFIG)
    value["recordingsRoot"] = str(new_root)
    save_config(value)
    LOGGER.info("Recordings root %s -> %s (moved %d, left behind %d)",
                old_root, new_root, moved, left_behind)
    return {"recordingsRoot": str(new_root), "previousRoot": str(old_root),
            "moved": moved, "leftBehind": left_behind, "renamed": renamed,
            "unchanged": False}


def _normalise_folder_name(value):
    return re.sub(r"[^a-z0-9]+", "-", str(value).strip().lower()).strip("-")


def _category_aliases(project):
    aliases = {}
    for category_id, label_en, _label_fa in VOICE_PROJECTS[project]["categories"]:
        names = {category_id, _normalise_folder_name(label_en)}
        for suffix in ("-voice", "-singing", "-speech", "-dubbing", "-notes"):
            if category_id.endswith(suffix):
                names.add(category_id[:-len(suffix)])
        for name in names:
            aliases.setdefault(name, category_id)
    return aliases


def _infer_project_category(path, base, fallback_project, fallback_category):
    """Map a file's folders to a Singing/Speaking category when possible.

    Understands trees like 01-Original-Recordings/Singing/Low-Register/…
    and Speaking/Narration/…; otherwise falls back to the chosen project
    and the parent folder name.
    """
    try:
        parts = list(path.relative_to(base).parts[:-1])
    except ValueError:
        parts = list(path.parts[:-1])
    normalised = [_normalise_folder_name(part) for part in parts]
    for position, part in enumerate(normalised):
        if part in VOICE_PROJECTS:
            project = part
            aliases = _category_aliases(project)
            for later in normalised[position + 1:]:
                if later in aliases:
                    return project, aliases[later]
            return project, fallback_category or (
                parts[-1] if parts else "default")
    project = fallback_project
    if project:
        aliases = _category_aliases(project)
        for part in reversed(normalised):
            if part in aliases:
                return project, aliases[part]
    category = fallback_category or (parts[-1] if parts else "default")
    return project, category


def import_recordings(body):
    """Bring samples in from elsewhere: files or whole folders.

    Copy mode copies into the recordings root (the raw original is never
    moved or touched); register mode scans in place and only records the
    path. Every file is reported as imported or skipped with a reason.
    """
    params = parse_body({"paths": list, "project": str, "category": str,
                         "mode": str, "profileId": str}, body)
    profile = resolve_profile(params["profileId"])
    fallback_project = valid_voice_project(params["project"])
    fallback_category = params["category"].strip()
    mode = params["mode"].strip().lower()
    if mode not in {"copy", "register"}:
        raise HTTPException(400, "Import mode must be 'copy' or 'register'")
    if not params["paths"] or not all(type(item) is str for item in params["paths"]):
        raise HTTPException(400, "Choose at least one audio file or folder to import")
    candidates = []
    skipped = []
    for raw in params["paths"]:
        source = Path(raw).expanduser()
        if source.is_dir():
            base = source.resolve()
            for path in sorted(base.rglob("*")):
                if path.is_file():
                    candidates.append((path, base))
        elif source.is_file():
            candidates.append((source.resolve(), source.resolve().parent))
        else:
            skipped.append({"source": raw, "reason": "not found"})
    if len(candidates) > 2000:
        raise HTTPException(
            400, f"That selection has {len(candidates)} files; import at most "
                 "2000 at a time so the report stays readable")
    index = _recordings_index()
    imported = []
    for path, base in candidates:
        if path.suffix.lower() not in RECORDING_EXTENSIONS:
            skipped.append({"source": str(path),
                            "reason": f"unsupported format {path.suffix or '(none)'}"})
            continue
        if not path.stat().st_size:
            skipped.append({"source": str(path), "reason": "empty file"})
            continue
        project, category = _infer_project_category(
            path, base, fallback_project, fallback_category)
        try:
            category = valid_category(category)
        except HTTPException:
            skipped.append({"source": str(path),
                            "reason": f"unusable category name {category!r}"})
            continue
        if mode == "register":
            if str(path) in index:
                skipped.append({"source": str(path), "reason": "already registered"})
                continue
            index[str(path)] = {"category": category, "tags": [],
                                "selected": False, "project": project,
                                "profileId": profile["id"],
                                "external": True, "createdIso": utc_now()}
            imported.append({"source": str(path), "path": str(path),
                             "project": project, "category": category,
                             "mode": mode})
            continue
        base = recordings_root() / "profiles" / profile["id"]
        folder = base / project / category if project else base / category
        folder.mkdir(parents=True, exist_ok=True)
        target = folder / path.name
        if target.exists() and target.stat().st_size == path.stat().st_size:
            skipped.append({"source": str(path),
                            "reason": "already imported (same name and size)"})
            continue
        if target.exists():
            target = folder / f"{path.stem}-{uuid.uuid4().hex[:6]}{path.suffix}"
        shutil.copy2(path, target)
        index[str(target)] = {"category": category, "tags": [],
                              "selected": False, "project": project,
                              "profileId": profile["id"],
                              "createdIso": utc_now()}
        imported.append({"source": str(path), "path": str(target),
                         "project": project, "category": category,
                         "mode": mode})
    _save_recordings_index(index)
    LOGGER.info("Recordings import (%s): %d imported, %d skipped",
                mode, len(imported), len(skipped))
    return {"imported": imported, "skipped": skipped, "mode": mode,
            "profileId": profile["id"],
            "recordingsRoot": str(recordings_root())}


@app.get("/api/profiles")
def profiles_list():
    return envelope("profiles.list", "Voice profiles listed", list_profiles())


@app.post("/api/profiles")
def profiles_create(body: dict):
    return envelope("profiles.create", "Voice profile created", create_profile(body))


@app.post("/api/profiles/rename")
def profiles_rename(body: dict):
    return envelope("profiles.rename", "Voice profile renamed", rename_profile(body))


@app.post("/api/profiles/active")
def profiles_active(body: dict):
    return envelope("profiles.active", "Active voice profile set",
                    set_active_profile(body))


@app.get("/api/recordings")
def recordings_list(profileId: str = ""):
    return envelope("recordings.list", "Recordings listed",
                    list_recordings(profileId))


@app.post("/api/recordings")
def recordings_save(body: dict):
    return envelope("recordings.save", "Recording saved", save_recording(body))


@app.post("/api/recordings/select")
def recordings_select(body: dict):
    return envelope("recordings.select", "Recording selection updated", select_recording(body))


@app.post("/api/recordings/delete")
def recordings_delete(body: dict):
    return envelope("recordings.delete", "Recording deleted", delete_recording(body))


@app.post("/api/recordings/update")
def recordings_update(body: dict):
    return envelope("recordings.update", "Recording category/tags updated",
                    update_recording(body))


@app.post("/api/recordings/send-to-dataset")
def recordings_send(body: dict):
    return envelope("recordings.dataset", "Recordings copied to training dataset",
                    send_recordings_to_dataset(body))


@app.post("/api/recordings/root")
def recordings_root_change(body: dict):
    return envelope("recordings.root", "Recordings folder changed",
                    change_recordings_root(body))


@app.post("/api/recordings/import")
def recordings_import(body: dict):
    return envelope("recordings.import", "Recordings imported",
                    import_recordings(body))


@app.get("/api/config")
def get_global_config():
    return envelope("config.load", "Global configuration loaded", copy.deepcopy(CONFIG))


@app.put("/api/config")
def put_global_config(body: dict):
    return envelope("config.save", "Global configuration saved", save_config(body))


AUDIO_MEDIA_TYPES = {
    ".wav": "audio/wav", ".flac": "audio/flac", ".mp3": "audio/mpeg",
    ".m4a": "audio/mp4", ".ogg": "audio/ogg", ".opus": "audio/ogg",
    ".aac": "audio/aac", ".wma": "audio/x-ms-wma", ".webm": "audio/webm",
}


@app.get("/api/health")
async def backend_health():
    # Async on purpose: the readiness ping must answer even when every
    # sync-endpoint worker thread is busy with heavy work (model scans,
    # dependency verification, imports). Pinging /api/config instead made
    # a busy backend look dead and piled up queued polls in the webview.
    return envelope("backend.health", "Backend is answering", {"ok": True})


@app.get("/api/audio")
async def local_audio(path: str):
    # Async on purpose: serving a finished song must not queue behind the
    # shared threadpool that runs the sync heavy endpoints. FileResponse
    # streams from disk without holding a worker thread.
    audio_path = resolve_audio_path(path)
    # Inline with the real name/type so playback and download both work;
    # no-store so a re-conversion at the same path is never served stale.
    return FileResponse(
        audio_path,
        media_type=AUDIO_MEDIA_TYPES.get(audio_path.suffix.lower(),
                                         "application/octet-stream"),
        filename=audio_path.name,
        content_disposition_type="inline",
        headers={"Cache-Control": "no-store"},
    )


BACKEND_KEEP_ALIVE_SECONDS = 75


def _worker_main(argv):
    if len(argv) == 3 and argv[1] == "--batch-worker":
        return batch_worker(argv[2])
    if len(argv) == 3 and argv[1] == "--single-worker":
        return single_worker(argv[2])
    if len(argv) == 3 and argv[1] == "--one-click-worker":
        return one_click_worker(argv[2])
    if len(argv) == 3 and argv[1] == "--flat-index-worker":
        return flat_index_worker(argv[2])
    if len(argv) == 3 and argv[1] == "--mix-worker":
        return mix_worker(argv[2])
    return None


if __name__ == "__main__":
    worker_result = _worker_main(sys.argv)
    if worker_result is not None:
        raise SystemExit(worker_result)
    import uvicorn
    ensure_dirs()
    port = int(os.getenv("RVC_API_PORT", "8765"))
    if not 1 <= port <= 65535:
        raise ValueError("RVC_API_PORT must be 1..65535")
    try:
        # Long keep-alive: uvicorn's 5 s default closes idle pooled
        # connections that the webview then reuses for the next preview
        # fetch, which surfaces as an intermittent "Failed to fetch"
        # even though the backend is up. The app is local and single
        # user, so holding idle loopback sockets is harmless.
        uvicorn.run(app, host="127.0.0.1", port=port, log_level="info",
                    timeout_keep_alive=BACKEND_KEEP_ALIVE_SECONDS)
    finally:
        cleanup_tasks()
