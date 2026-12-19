<div align="center">

# 🎙️ PeDitX RVC Studio

[![English](https://img.shields.io/badge/🇺🇸_English-README-blue?style=for-the-badge)](README.md) [![فارسی](https://img.shields.io/badge/🇮🇷_فارسی-README--fa-green?style=for-the-badge)](README-fa.md)

[![PeDitX](https://img.shields.io/badge/PeDitX-Project-00C48C?style=for-the-badge&logo=data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSIyNCIgaGVpZ2h0PSIyNCIgdmlld0JveD0iMCAwIDI0IDI0Ij48cGF0aCBmaWxsPSIjMDBDNDhDIiBkPSJNMTIgMkM2LjQ4IDIgMiA2LjQ4IDIgMTJzNC40OCAxMCAxMCAxMCAxMC00LjQ4IDEwLTEwUzE3LjUyIDIgMTIgMnptMCAxOGMtNC40MSAwLTgtMy41OS04LThzMy41OS04IDgtOCA4IDMuNTkgOCA4LTMuNTkgOC04IDh6bTAtMTZjLTQuNDEgMC04IDMuNTktOCA4czMuNTkgOCA4IDggOCAzLjU5IDgtOC0zLjU5LTgtOHoiLz48L3N2Zz4=)](https://peditx.ir)
[![Website](https://img.shields.io/badge/Website-peditx.ir-00C48C?style=for-the-badge)](https://peditx.ir)
[![Release](https://img.shields.io/github/v/release/peditx/rvc-studio?style=for-the-badge&color=00C48C)](https://github.com/peditx/rvc-studio/releases)
[![License](https://img.shields.io/github/license/peditx/rvc-studio?style=for-the-badge&color=00C48C)](https://github.com/peditx/rvc-studio/blob/main/LICENSE)

**Native Tauri 2 Desktop App for Windows & Linux — Retrieval-based Voice Conversion (RVC)**

[📥 Download (Windows & Linux)](https://github.com/peditx/rvc-studio/releases/latest) • [📖 Persian Documentation](README-fa.md) • [🐛 Report Issue](https://github.com/peditx/rvc-studio/issues)

</div>

---

## 🎯 What is this?

**PeDitX RVC Studio** is a **native desktop app for Windows & Linux** that converts **one person's voice into another person's voice** (Voice Conversion).

### 🔧 What is it actually used for?
- **Voice dubbing**: recreate game / anime / movie voices with different actors' voices
- **Music & covers**: simulate singing in the style of famous singers
- **Content dubbing**: produce YouTube / educational videos with different voices
- **Fully offline**: everything runs on your own machine — no data ever leaves your PC

### ⚙️ Technology under the hood
- **Engine**: [RVC (Retrieval-based Voice Conversion)](https://github.com/RVC-Project/Retrieval-based-Voice-Conversion-WebUI) — official upstream
- **Frontend**: Tauri 2 + React (native, fast, lightweight UI)
- **Backend**: FastAPI + Python 3.12 (token-secured, RESTful)
- **No Gradio** — everything inside the native app, light and fast

![PeDitX RVC Studio](docs/screenshot.png)

---

## 🪟 Windows & 🐧 Linux Installers

Download from [GitHub Releases](https://github.com/peditx/rvc-studio/releases):

| Platform | Package |
|----------|---------|
| Windows | NSIS `.exe` installer (install directory is selectable) |
| Linux — Debian/Ubuntu | `.deb` package |
| Linux — any distro | `.AppImage` (portable, no install) |

- **Python 3.12 runtime downloads automatically** on first launch (CPython from astral-sh; CPU, plus DirectML on Windows)
- **Large model weights** (RVC `.pth` / `.index`) are downloaded separately via the **System & Dependencies** panel
- **Storage location is selectable** — Settings → Storage & Data Location: move runtime, engine, models and outputs to any drive (e.g. D:), open the data folder in one click, or drop models you downloaded yourself into it
- **Self-downloaded weights work at any size** — files you place yourself (RVC `.pth` / `.index`, PyMSS separation checkpoints — e.g. a multi-GB pack from another app) are used as-is; pinned byte sizes only integrity-check files the app downloads itself from the upstream catalog, and user files are never modified or deleted
- **Upstream RVC pinned** to commit `81eed5e8f68b6bed1789f682fe78cdd324495afc` (submodule)

---

## ✨ Features

| Feature | Status |
|---------|--------|
| **Single Inference** | ✅ `pm` • `rmvpe` • `fcpe` pitch extractors |
| **Batch Conversion** | ✅ Queue multiple files with progress |
| **Model Merge / Extract** | ✅ Checkpoint operations |
| **PyMSS (UVR5) Separation** | ✅ Vocal / Instrumental · weights auto-download per model (or use your own) |
| **Faiss Index Build** | ✅ Timbre retrieval |
| **Model Inventory Scan** | ✅ Auto-detect `.pth` / `.index` files |
| **System Probe** | ✅ CPU/GPU/DirectML detection |
| **Config Persistence** | ✅ JSON config with UI |
| **Audio Preview/Download** | ✅ WAV • FLAC • MP3 • M4A |
| **Realtime Conversion** | ✅ sounddevice/PortAudio worker (install the `sounddevice-portaudio` dependency; Linux also needs `libportaudio2`) |
| **ONNX Export** | ✅ Generator traced to ONNX (opset 16/17, dynamic time axis) |

---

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

# Backend tests (19 tests)
cd backend && python3 -m unittest discover -s tests -v

# Rust formatting
rustfmt --edition 2021 --check src-tauri/src/*.rs
```

> **Windows compilation & installer creation runs only on GitHub Actions.**  
> Builder repo: [`peditxos-passwall/rvc-studio-builder`](https://github.com/peditxos-passwall/rvc-studio-builder)  
> Releases are published to this source repository.

---

## 📦 Upstream

| Component | Source | Commit |
|-----------|--------|--------|
| **RVC Engine** | [RVC-Project/Retrieval-based-Voice-Conversion-WebUI](https://github.com/RVC-Project/Retrieval-based-Voice-Conversion-WebUI) | `81eed5e8f68b6bed1789f682fe78cdd324495afc` |
| **License** | Apache-2.0 (RVC) / MIT (PeDitX wrapper) | See submodule |

---

## 🌐 Links

| Link | Description |
|------|-------------|
| [🌐 PeDitX Website](https://peditx.ir) | Official PeDitX project site |
| [🐙 GitHub Source](https://github.com/peditx/rvc-studio) | Source code |
| [📦 Releases](https://github.com/peditx/rvc-studio/releases) | Windows installer downloads |
| [🏗 Builder CI](https://github.com/peditxos-passwall/rvc-studio-builder/actions) | Build pipeline |

---

<div align="center">

**Built with ❤️ by [PeDitX](https://peditx.ir)**

</div>