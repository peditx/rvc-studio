<div align="center">

# 🎙️ PeDitX RVC Studio

[![English](https://img.shields.io/badge/🇺🇸_English-README-blue?style=for-the-badge)](README.md) [![فارسی](https://img.shields.io/badge/🇮🇷_فارسی-README--fa-green?style=for-the-badge)](README-fa.md)

[![PeDitX](https://img.shields.io/badge/PeDitX-Project-00C48C?style=for-the-badge&logo=data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSIyNCIgaGVpZ2h0PSIyNCIgdmlld0JveD0iMCAwIDI0IDI0Ij48cGF0aCBmaWxsPSIjMDBDNDhDIiBkPSJNMTIgMkM2LjQ4IDIgMiA2LjQ4IDIgMTJzNC40OCAxMCAxMCAxMCAxMC00LjQ4IDEwLTEwUzE3LjUyIDIgMTIgMnptMCAxOGMtNC40MSAwLTgtMy41OS04LThzMy41OS04IDgtOCA4IDMuNTkgOCA4LTMuNTkgOC04IDh6bTAtMTZjLTQuNDEgMC04IDMuNTktOCA4czMuNTkgOCA4IDggOCAzLjU5IDgtOC0zLjU5LTgtOHoiLz48L3N2Zz4=)](https://peditx.ir)
[![Website](https://img.shields.io/badge/Website-peditx.ir-00C48C?style=for-the-badge)](https://peditx.ir)
[![Release](https://img.shields.io/github/v/release/peditx/rvc-studio?style=for-the-badge&color=00C48C)](https://github.com/peditx/rvc-studio/releases)
[![License: MIT](https://img.shields.io/badge/License-MIT-00C48C?style=for-the-badge)](LICENSE)

**License: MIT** — [LICENSE](LICENSE) · the upstream RVC engine is also MIT (© 2023 liujing04)

**Version 0.1.19 · Windows only · English by default, Persian included**

**A native Tauri 2 desktop studio that trains a downloaded voice model on your own voice, builds your voice clone, and rebuilds other music and voice material with it**

[📥 Download (Windows)](https://github.com/peditx/rvc-studio/releases/latest) • [📖 Persian Documentation](README-fa.md) • [🐛 Report Issue](https://github.com/peditx/rvc-studio/issues)

</div>

---

## 🎯 What is this?

**PeDitX RVC Studio** is a **native desktop app for Windows** built around one complete journey: **take a downloaded voice model, train it with your own recorded voice so your voice replaces it, and use the resulting clone to rebuild other music or voice material** — then mix the converted vocal back onto the instrumental and export the finished song, all inside the app.

> **Important distinction:** RVC converts **recorded speech** into the target model's voice — it is **not** a text-to-speech engine. For dubbing and narration, you convert the spoken input audio.

### 🔧 What is it actually used for?
- **Your own singing clone**: record categorized singing takes, train a downloaded model on them, separate a song with BS Roformer, convert its vocal to your clone, and finish with the in-app Final Mix
- **Your own speaking clone**: a separate speaking model for dubbing, narration and character work — singing and speaking datasets are never mixed
- **Many people, one studio**: generic voice profiles for one person, ten people, a hundred people or a whole studio; the app author's name is never stamped on a user's voice or model
- **Local processing**: training and conversion run on your own machine. The Python runtime, packages and model weights download on first use; after that, your audio does not leave your PC
- **Your storage, your choice**: the storage folder is chosen before anything heavy installs, and the runtime, dependencies, models, datasets, checkpoints, clone weights, indices, caches and outputs all live in that chosen folder

### ⚙️ Technology under the hood
- **Engine**: [RVC (Retrieval-based Voice Conversion)](https://github.com/RVC-Project/Retrieval-based-Voice-Conversion-WebUI) — official upstream
- **Frontend**: Tauri 2 + React (native, fast, lightweight UI)
- **Backend**: FastAPI + Python 3.12 (token-secured, RESTful)
- **No Gradio** — everything inside the native app, light and fast

## 📸 Screenshots

![Install what the app needs — automatic hardware detection and dependency installation](docs/screenshots/install-dependencies.png)

![Train My Clone — one-click training pipeline](docs/screenshots/train-my-clone.png)

![Convert Vocal — rebuild a vocal with your trained clone](docs/screenshots/voice-conversion.png)

---

## 🎤 Singing & Building Voice Profiles

A **voice profile** is an RVC model trained on one specific singer or speaker — it captures their timbre so that any input voice can be converted into that profile. **Each singer needs their own trained profile.**

### The workflow inside the app

1. **Choose storage and a profile** — on first run, pick where everything heavy will live before any runtime, dependency or model download starts, then create or select a voice profile. Dependencies install automatically with visible progress, and an existing official RVC `assets` folder can be registered in place instead of re-downloading its weights.
2. **Get clean vocals** — record the singer a cappella (10+ minutes, 30–60 recommended; no music, noise or reverb), or use **Audio Separation (PyMSS)** to isolate the dry vocal stem from an existing song.
3. **Dataset Prep** (Training Pipeline) — before anything starts, the chosen folder is checked and the training page shows how many usable audio files and how much measured duration were found; an empty folder (or audio only in subfolders, which single-speaker preprocessing does not read) stops up front with a readable English/Persian message telling you to build the dataset from approved takes or choose the folder that directly contains the audio, instead of failing later as `Success: 0`. Then it slices, resamples and normalizes the recordings into training segments.
4. **Feature Extraction** — HuBERT features and AstraF0 pitch (f0) are extracted from the prepared dataset. Pitch extraction is automatic — there is no method to choose — and re-running this step regenerates stale pre-AstraF0 pitch in old experiments before training.
5. **Train / clone your voice** — in the Training Pipeline choose **Downloaded voice model → train with my voice (clone)** and pick a downloaded model as the base: its version/sample-rate/F0 are applied automatically, its inference weights are adapted to a training checkpoint, and the matching official pretrained discriminator is paired automatically (downloaded models carry none). Recordings sent from the Recording Studio arrive with the experiment name and dataset folder prefilled and are converted to WAV. If the experiment already has checkpoints you must explicitly choose resume (the new base is ignored) or archive-and-start-fresh. **A GPU is strongly recommended** — CPU training works but is slow.
6. **Build Index** — by default a fresh retrieval index is built right after training from your own extracted voice features (the downloaded model's index is never reused for your clone); it can also be built manually in step 4.
7. **Convert & sing** — finished clone weights and the fresh index are copied from the experiment folder into your chosen model/index folders and verified on disk (Voice Conversion also auto-selects the newest ready clone with its index); **Use my finished clone in Voice Conversion** selects them for you. In **Voice Conversion** (single file / batch) or **Real-Time** (live microphone), tune it:
   - **Pitch** (semitones): `0` keeps the register; `+12`/`-12` shift an octave; small adjustments match different vocal ranges.
   - **Index rate** fine-tunes the timbre; formant shift is available in Real-Time mode.
8. **Separate and finish the song** — **Separate a Song** splits a track into vocal and instrumental with BS Roformer (PyMSS), the vocal is converted with your clone, and **Final Mix** lays it back over the instrumental and exports the finished song. **Real-Time Voice** converts a live microphone with the same clone.

### Tips for better singing results

- Dry, clean, consistent recordings beat long messy ones — noise and reverb hurt quality.
- Train one profile per singer; blending timbres is only possible via **Model Merge** in the Model Workshop.
- For full songs: separate the backing track with PyMSS first, convert the vocal stem, then use **Final Mix** inside the app to lay the converted vocal over the instrumental and export the finished song — no DAW needed.

---

## ✨ Studio features

- **One-click training** — preprocessing → feature extraction → training → index as one chain with stage/epoch progress, log and Stop. **GPU memory is detected automatically**: batch size, GPU dataset cache and half precision are chosen from the card's real free VRAM (shown with the reason on the training page), so the user never guesses a batch size; manual values exist only under Advanced. If a run still hits CUDA out-of-memory, the failure is explained in English/Persian with a one-click retry at half the batch size instead of a raw traceback. **Multi-speaker training** follows upstream: one `Name_ID_Repeat` subfolder per speaker (ID 0–109), repeat weighting, and a separate retrieval index per speaker.
- **Model workshop** — inspect and edit a model's embedded info, check real A/B compatibility (version, sample rate, F0, config and tensor shapes) before merging, and import / rename / delete local models. ONNX export requires the optional `onnx-export` dependency and the result is verified with the ONNX checker.
- **Conversion** — recursive batch conversion that preserves folder structure with per-file results, a chosen output folder for single conversion, real waveform and duration decoded from the actual files, and progress/cancel for single conversion and separation. Separation model config stem names (such as capitalised Vocals/Instrumental in BS Roformer) are normalised to the names the engine expects before running, so the vocal and instrumental stems really are produced and handed to Final Mix; user files are never modified and separation failures are readable in English/Persian. **Conversion memory is fully automatic**: CUDA Graphs, audio chunk size and the CUDA allocator are chosen from the card's real free VRAM (graphs off and smaller chunks on a 10 GiB card, where graph private pools alone took about 6 GiB), single/batch conversion retries once automatically in low-memory mode on CUDA out-of-memory, realtime always runs with graphs off, and a still-failing run is explained in English/Persian instead of a raw traceback — the user tunes nothing. **Output playback/download is resilient**: fetching the converted file retries automatically with a fresh backend connection (its URL/token change on restart), a Download converted vocal button sits beside Master Output, and a still-failing fetch is explained in English/Persian with the cause and next step instead of a raw Failed to fetch.
- **Final Mix** — the converted cloned vocal is laid over the instrumental stem inside the app (FFmpeg): both stems align to 48 kHz stereo, vocal/music loudness adjust in real dB, an optional gentle limiter prevents clipping, output lasts as long as the longer stem, and WAV/MP3/FLAC export never overwrites an existing file. The instrumental arrives prefilled from Audio Separation and the converted vocal from Voice Conversion, with preview playback and progress/cancel.
- **Guided start** — the app opens on a step-by-step path (install dependencies → download a model → record your voice → train your clone → separate a song → convert the vocal → final mix) with each step's real status from the backend and a button to that section; advanced tools (model workshop, real-time, settings) sit in their own quieter menu group, and every section has a next-step button.
- **Dependencies** — **Install all required** installs every required pack in order with live progress and cancel shown in a bar at the top of every section (current step, pack, real download percent/size when known), including the v2 F0 pretrained pair set and the default BS Roformer 368 separation model; a failed step never stops the remaining steps, and each row shows the real download/install cause (host and reason), not a bare missing-files line. Complete files from a previous data folder are adopted instead of re-downloaded. The full 24-variant pretrained set and the five-model PyMSS pack stay optional rows whose failure does not fail the main path. All 24 pretrained variants (v1/v2, F0/no-F0) download from the official upstream Hugging Face repository; hand-placed files are recognised and never re-downloaded. If you already have the official RVC package, **Model Workshop → Use existing RVC assets** registers its `assets` folder (or its `pretrained`/`pretrained_v2` folder, or pretrained `.pth` files such as `D32k.pth`/`f0G40k.pth`) in place: all 24 pretrained weights, HuBERT, voice models in `weights`, `indices` and `pymss_weights` are recognised and used where they are, with no copying and no re-download, and the dependency rows go green from them. Legacy `uvr5_weights` are recognised and reported, but separation here is PyMSS, so they do not fake a green separation model. Model downloads from a Hugging Face repo let you pick which files to fetch, with progress and cancel. File downloads are accepted only from allowlisted hosts (Hugging Face and its CDN, GitHub and its release/raw hosts); Python packages come from PyPI / the PyTorch index. Every pip install carries a hard `numpy>=1.26.4,<2` constraint (PyTorch 2.4.1 needs numpy 1.x), so a later pack can no longer upgrade numpy to 2.x and break the runtime; Repair reinstalls the correct numpy and the staged swap removes the stale numpy 2.x metadata so verification goes green. Switching PyTorch between CPU and CUDA never uninstalls the build the running backend has loaded (its DLLs are locked on Windows): the new build is staged beside it and swapped in on the next app start, with rollback if the swap fails, and install-all with GPU installs CUDA first instead of downloading the CPU build and swapping afterwards.
- **Real-time** — pick the model and speaker from the scanned list, change pitch/formant/index rate/gate/mix/noise reduction live while streaming, see an estimated latency breakdown (block + crossfade + measured inference), and optionally record the converted output to WAV. The upstream VST plugin is a separate Windows C++ project and is **not** integrated yet.
- **Recording studio** — microphone selection, level meter, timer, pause/resume, per-take category/tag editing, and audio file import. English is the default language (the saved choice is kept). The training page opens with the same two model cards, the planned training steps with real status, category durations and the training folders, and builds the one combined dataset from approved takes without typing paths. Two independent voice projects are built in and shown as equal cards on the start page and in the recording studio (visible even before the backend answers, Singing selected by default): **Singing** (priority) and **Speaking** — per voice profile (see below), each with ready-made categories, a pilot checklist, real recorded-duration progress toward 30-45 useful minutes, and a recording guide. Categories only organise quality control — standard RVC does not learn category labels: all approved takes of one model combine into its single training dataset (`<profile>-singing` / `<profile>-speaking` -> one `.pth` + index), and singing/speaking can never share a dataset. The samples/recordings folder can be changed (moving existing takes only when explicitly chosen), and samples can be imported from files or whole folders (subfolders like `Singing/Low-Register` map automatically) by copy or by registering in place without copying; originals are never moved, and every import reports what was skipped and why.
- **Voice profiles (multi-user / studio)** — the app is for everyone: each person gets a profile (create/select/rename in the bar at the top of the app) with its own Singing and Speaking projects, categories, dataset and final models named after the profile (`<profile>-singing` / `<profile>-speaking`), never after the app author. Recordings live under `recordings/profiles/<profile-id>/…` and profiles never mix; dozens or hundreds of profiles are just folders plus one small `profiles.json`. Existing pre-profile data migrates automatically into a first profile named **My Voice** (rename it to your own name); legacy `PeDitX-Singing`/`PeDitX-Speaking` datasets, experiments and models are renamed to the generic profile names when the target is free, and nothing is deleted.

---

## 🪟 Windows Installer

Download from [GitHub Releases](https://github.com/peditx/rvc-studio/releases):

| Platform | Package |
|----------|---------|
| Windows | NSIS `.exe` installer (install directory is selectable) |

This is a Windows-only app. Linux and macOS are not supported.

- **Python 3.12 runtime downloads automatically** on first launch (CPython from astral-sh; CPU, plus DirectML on Windows). Every launch health-checks it (critical files plus an `encodings` smoke test) with an isolated `PYTHONHOME`; an incomplete or broken runtime is moved aside as `python-runtime.broken-<timestamp>` and reinstalled automatically, with the checked paths logged to `logs/backend.log`
- **Large model weights** (RVC `.pth` / `.index`) are downloaded separately via the **System & Dependencies** panel
- **Storage location is chosen before anything installs** — on first run the app asks where everything lives and downloads/installs nothing until you pick (e.g. a folder on E:); the installer folder alone never decided this. Settings → Storage & Data Location can change it later: the backend stops, existing files copy over if you agree (nothing is deleted from the old folder), config roots that pointed at the old drive are rewritten, and if heavy data still sits in the old default folder the app itself offers the migration. Everything heavy follows the chosen folder — runtime, engine, dependencies, models, datasets, outputs, pip/Hugging Face/torch/CUDA caches, temp files and profile-based cache defaults (HOME/APPDATA) — and stale clone/training roots from a previous location are remapped onto the chosen folder, so clone checkpoints, final weights and indices land exactly where you chose, never back on C:. Before a large dependency download/install (the staged CUDA PyTorch swap needs about 10 GB free) the app checks free space on the data drive and stops up front with the required/free amounts and the fix (free space or change the data location) instead of dying mid-install with a raw Errno 28
- **Self-downloaded weights work at any size** — files you place yourself (RVC `.pth` / `.index`, PyMSS separation checkpoints — e.g. a multi-GB pack from another app) are used as-is; pinned byte sizes only integrity-check files the app downloads itself from the upstream catalog, and user files are never modified or deleted
- **Upstream RVC**: the adapter targets commit `18fe9fc8e820b9845cdfdb3b20409f5f4b17113c` (AstraF0 pitch extraction). The submodule is pinned to that commit
- **AstraF0 weights** (`assets/astraf0.pt`, ~4.1 MB) download from System & Dependencies with size and SHA-1 verification against the official KdaiP/AstraF0 0.1.0 checkpoint; F0 models need them for conversion, real-time and training extraction, no-F0 models do not

---

## ✨ Features

| Feature | Status |
|---------|--------|
| **Single Inference** | Implemented (AstraF0 pitch extraction, automatic, fully automatic VRAM sizing); single conversion produced output on the author’s Windows GPU during 0.1.17 testing, and the 0.1.19 in-app playback reliability fix (async audio/health endpoints, pure-ASGI auth, long keep-alive) still awaits its retest |
| **Batch Conversion** | Implemented; end-to-end verification pending |
| **Model Merge / Extract** | Implemented; end-to-end verification pending |
| **PyMSS (UVR5) Separation** | Implemented with BS Roformer via PyMSS (only the selected model's weights are required; download per model, or use your own); the stem-name fix still awaits a clean end-to-end retest |
| **Faiss Index Build** | Implemented; end-to-end verification pending |
| **Clone-Voice Training** | Implemented (downloaded model as base with format adaptation, official discriminator pairing, explicit resume/fresh choice, WAV dataset handoff, automatic fresh index, outputs synced to the chosen model folder); training and index building were exercised on the author’s Windows machine in December 2026, but a complete first-run-to-finished-song run on a clean machine is not yet verified end-to-end |
| **Model Training** | Implemented; hand-placed v1/v2 F0 and no-F0 pretrained weights in `assets/pretrained` / `assets/pretrained_v2` (including subfolders) and a registered official package's assets folder are recognised and reused in place, all 24 variants have an in-app downloader, and a full training run is not yet verified end-to-end |
| **Model Inventory Scan** | Implemented (recursive `.pth` / `.index` detection, model folders paired with their same-folder index; files are identified even before PyTorch is installed, with metadata marked unknown) |
| **System Probe** | Implemented (hardware is detected automatically when the app opens and after installs finish — CPU, RAM, GPU/VRAM, accelerator, Python/PyTorch, FFmpeg and pretrained weights; NVIDIA cards detected via nvidia-smi even before CUDA is active, other Windows GPUs via CIM; a probe failure is shown on the dependencies page with its cause) |
| **GPU Acceleration (CUDA)** | Implemented (CUDA PyTorch wheel torch 2.4.1+cu124 from System & Dependencies; CPU runtime remains the fallback; a CPU/CUDA switch is staged and activated on restart, never uninstalled live); GPU verification pending |
| **Config Persistence** | Implemented (JSON config with UI) |
| **Audio Preview/Download** | Implemented (WAV • FLAC • MP3 • M4A) |
| **Realtime Conversion** | Implemented (sounddevice/PortAudio worker; install the `sounddevice-portaudio` dependency); live-audio verification pending |
| **ONNX Export** | Implemented (generator traced to ONNX, opset 16/17); exported graphs are not yet runtime-validated |

---

## ⚠️ Honest limitations

- **Windows only.** Linux and macOS are not supported.
- **The upstream VST plugin is not integrated yet** — it is a separate Windows C++ project that needs its own build, packaging and engine bridge.
- **Real-time conversion has no virtual-microphone output yet**, so other apps cannot pick the converted voice as a microphone device.
- **The installer is not code-signed and there is no auto-updater yet**; Windows may warn about an unknown publisher, and updates are downloaded from GitHub Releases.
- Several paths (batch conversion, model merge/extract, ONNX runtime validation, realtime live audio, and a clean-machine first-run-to-finished-song run) are implemented but **not yet verified end-to-end on real Windows hardware**; the feature table above says exactly which.

## 🛠 Development

**Requirements:** Node.js 22+, Rust stable, Python 3.12 (for local backend)

```bash
# Clone with RVC submodule
git clone --recurse-submodules https://github.com/peditx/rvc-studio.git
cd rvc-studio

# Install frontend deps
npm ci

# Run backend (separate terminal)
RVC_API_TOKEN=development python3 backend/server.py

# Run Tauri dev
VITE_RVC_API_TOKEN=development npm run tauri dev
```

**Browser-only preview** (requires same local backend):
```bash
npm run dev
```

---

## ✅ Checks

```bash
# TypeScript / Lint
npm run lint

# Production build
npm run build

# Backend tests (117 tests)
cd backend && python3 -m unittest discover -s tests -v

# Rust formatting
rustfmt --edition 2021 --check src-tauri/src/*.rs
```

> **Windows compilation & installer creation runs only on the builder account's GitHub Actions (`peditxos-passwall/rvc-studio-builder`), never on this repository's Actions.**
> Releases are published to this source repository.

---

## 📦 Upstream

| Component | Source | Commit |
|-----------|--------|--------|
| **RVC Engine** | [RVC-Project/Retrieval-based-Voice-Conversion-WebUI](https://github.com/RVC-Project/Retrieval-based-Voice-Conversion-WebUI) | submodule pinned to `18fe9fc8e820b9845cdfdb3b20409f5f4b17113c` |
| **License** | MIT (RVC upstream + PeDitX wrapper) | Root LICENSE · submodule LICENSE |

---

## 🌐 Links

| Link | Description |
|------|-------------|
| [🌐 PeDitX Website](https://peditx.ir) | Official PeDitX project site |
| [🐙 GitHub Source](https://github.com/peditx/rvc-studio) | Source code |
| [📦 Releases](https://github.com/peditx/rvc-studio/releases) | Windows installer downloads |

---

<div align="center">

**Built with ❤️ by [PeDitX](https://peditx.ir)**

</div>