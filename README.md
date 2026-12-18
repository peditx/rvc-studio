# PeDitX RVC Studio

Native Tauri 2 desktop interface for the official Retrieval-based Voice Conversion engine. The React UI talks to a local, token-authenticated FastAPI adapter; it does not embed Gradio.

![PeDitX RVC Studio](docs/screenshot.png)

## Windows installer

Download the NSIS `.exe` from GitHub Releases. The installer includes CPython 3.12 and the CPU/DirectML Python runtime. Large voice-conversion and training weights are downloaded separately from **System & Dependencies**.

The current upstream supports `pm`, `rmvpe`, and `fcpe` inference. Realtime conversion and ONNX export report an explicit unsupported error rather than a false success.

## Development

Requirements: Node.js 22+, Rust stable, Python 3.12, and the packages in `backend/rvc/requirments_cpu_py312.txt`.

```bash
git submodule update --init --recursive
npm ci
python3 -m pip install -r backend/rvc/requirments_cpu_py312.txt
RVC_API_TOKEN=development python3 backend/server.py
```

In another terminal:

```bash
VITE_RVC_API_TOKEN=development npm run tauri dev
```

For a browser-only UI preview, use `npm run dev`. Browser preview is not the native app and requires the same local backend.

## Checks

```bash
npm run lint
npm run build
cd backend && python3 -m unittest discover -s tests -v
rustfmt --edition 2021 --check src-tauri/src/*.rs
```

Windows compilation and installer creation run only on GitHub Actions. The builder repository is `peditxos-passwall/rvc-studio-builder`; releases are published to this source repository.

## Upstream

`backend/rvc` is pinned to RVC-Project/Retrieval-based-Voice-Conversion-WebUI commit `81eed5e8f68b6bed1789f682fe78cdd324495afc`. Its license and notices remain in the submodule.
