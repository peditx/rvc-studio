"""Headless real-time voice conversion worker for PeDitX RVC Studio.

Launched by server.py as:  python realtime_worker.py <request.json>
with RVC_WORKER=1 in the environment. It ports the audio loop of the
upstream realtime_gui.py (FreeSimpleGUI + sounddevice) to a headless
process:

    microphone -> noise gate -> resample to 16k -> infer.rtrvc.RVC
    conversion -> output resample -> optional output gate -> loudness mix
    -> SOLA crossfade -> speaker output.

Progress heartbeats are written atomically to <dataDir>/tasks/
realtime-status.json so the desktop app polls real stream state (never
simulated). Hard errors go to the task log and to the status file.
"""

import json
import os
import sys
import threading
import time
import traceback
from pathlib import Path


class StatusWriter:
    """Best-effort atomic heartbeat file for the /api/realtime/status endpoint."""

    def __init__(self, path):
        self.path = Path(path)
        self.lock = threading.Lock()

    def write(self, **fields):
        try:
            self.path.parent.mkdir(parents=True, exist_ok=True)
            payload = {"updatedAt": time.time(), **fields}
            temporary = self.path.with_suffix(".tmp")
            temporary.write_text(json.dumps(payload), encoding="utf-8")
            os.replace(temporary, self.path)
        except OSError:
            pass  # status is best-effort; the task log carries hard errors


def read_request(argv):
    if len(argv) != 2 or not argv[1].endswith(".json"):
        raise ValueError("usage: realtime_worker.py <request.json>")
    with open(argv[1], encoding="utf-8") as handle:
        return json.load(handle)


def resolve_device(request):
    """Mirror server.py _apply_runtime_config device mapping, headless."""
    import torch

    requested = request["device"]
    if requested == "auto":
        device = "cuda:0" if torch.cuda.is_available() else "cpu"
    elif requested == "dml":
        import torch_directml

        device = torch_directml.device(torch_directml.default_device())
    else:
        device = requested
    is_half = bool(request["isHalf"]) and str(device).startswith("cuda")
    return device, is_half


class RealtimeSession:
    """Faithful headless port of the realtime_gui.py GUI stream pipeline."""

    def __init__(self, request, status):
        self.request = request
        self.status = status
        self.block_count = 0
        self.last_inference_ms = None
        self.callback_error = None
        self.stream = None

    def setup(self):
        request = self.request
        engine_dir = Path(request["engineDir"])
        sys.path.insert(0, str(engine_dir))
        os.chdir(engine_dir)
        os.environ.setdefault("RVC_CUDA_GRAPH", "0")
        os.environ.setdefault("OPENBLAS_NUM_THREADS", "1")
        os.environ["OMP_NUM_THREADS"] = str(max(1, int(request["cpuThreads"])))

        import numpy as np
        import sounddevice as sd
        import torch
        import torchaudio.transforms as tat
        from tools.torchgate import TorchGate

        from infer import rtrvc as rvc_for_realtime
        from infer.cli import create_config

        self.sd = sd
        self.torch = torch
        self.tat = tat

        device, is_half = resolve_device(request)
        config = create_config()
        config.device = device
        config.is_half = is_half
        torch.set_num_threads(max(1, int(request["cpuThreads"])))

        # Device selection: exact names as enumerated by the adapter, mapped
        # to the first matching index (same rule as realtime_gui.set_devices).
        devices = sd.query_devices()

        # Windows lists one device name under several host APIs.
        host_apis = [entry["name"] for entry in sd.query_hostapis()]

        def find_index(name, channel_key):
            for entry in devices:
                if (entry["name"] == name and entry[channel_key] > 0
                        and host_apis[entry["hostapi"]] == request["hostApi"]):
                    return entry["index"]
            raise ValueError(f"Audio device not found: {name}")

        input_index = find_index(request["inputDevice"], "max_input_channels")
        output_index = find_index(request["outputDevice"], "max_output_channels")
        sd.default.device = [input_index, output_index]
        self.channels = int(
            min(
                devices[input_index]["max_input_channels"],
                devices[output_index]["max_output_channels"],
                2,
            )
        )
        print(
            f"Devices: in={input_index} ({request['inputDevice']}) "
            f"out={output_index} ({request['outputDevice']}) channels={self.channels}",
            flush=True,
        )

        self.rvc = rvc_for_realtime.RVC(
            request["pitch"],
            request["formantShift"],
            request["modelPath"],
            request["indexPath"],
            request["indexRate"],
            config,
        )
        if getattr(self.rvc, "net_g", None) is None:
            raise RuntimeError(
                "Model failed to load in the real-time engine; see the traceback above"
            )

        # 40000 means "model native" (tgt_sr); 48000 means "device sync"
        # (input device default rate), mirroring the gui sr_type options.
        if request["sampleRate"] == 48000:
            samplerate = int(
                sd.query_devices(device=input_index)["default_samplerate"]
            )
        else:
            samplerate = int(self.rvc.tgt_sr)
        self.samplerate = samplerate

        zc = samplerate // 100
        self.zc = zc
        self.block_frame = (
            int(np.round(request["blockTime"] * samplerate / zc)) * zc
        )
        self.block_frame_16k = 160 * self.block_frame // zc
        self.crossfade_frame = (
            int(np.round(request["crossfadeLength"] * samplerate / zc)) * zc
        )
        self.sola_buffer_frame = min(self.crossfade_frame, 4 * zc)
        self.sola_search_frame = zc
        self.extra_frame = (
            int(np.round(request["extraTime"] * samplerate / zc)) * zc
        )

        self.input_wav = torch.zeros(
            self.extra_frame
            + self.crossfade_frame
            + self.sola_search_frame
            + self.block_frame,
            device=config.device,
            dtype=torch.float32,
        )
        self.input_wav_denoise = self.input_wav.clone()
        self.input_wav_res = torch.zeros(
            160 * self.input_wav.shape[0] // zc,
            device=config.device,
            dtype=torch.float32,
        )
        self.rms_buffer = np.zeros(4 * zc, dtype="float32")
        self.sola_buffer = torch.zeros(
            self.sola_buffer_frame, device=config.device, dtype=torch.float32
        )
        self.sola_den_kernel = torch.ones(
            1, 1, self.sola_buffer_frame, device=config.device, dtype=torch.float32
        )
        self.nr_buffer = self.sola_buffer.clone()
        self.output_buffer = self.input_wav.clone()
        self.skip_head = self.extra_frame // zc
        self.return_length = (
            self.block_frame + self.sola_buffer_frame + self.sola_search_frame
        ) // zc
        self.fade_in_window = (
            torch.sin(
                0.5
                * np.pi
                * torch.linspace(
                    0.0,
                    1.0,
                    steps=self.sola_buffer_frame,
                    device=config.device,
                    dtype=torch.float32,
                )
            )
            ** 2
        )
        self.fade_out_window = 1 - self.fade_in_window
        self.resampler = tat.Resample(
            orig_freq=samplerate, new_freq=16000, dtype=torch.float32
        ).to(config.device)
        if self.rvc.tgt_sr != samplerate:
            self.resampler2 = tat.Resample(
                orig_freq=int(self.rvc.tgt_sr),
                new_freq=samplerate,
                dtype=torch.float32,
            ).to(config.device)
        else:
            self.resampler2 = None
        if request["inputNoiseReduce"] or request["outputNoiseReduce"]:
            self.tg = TorchGate(
                sr=samplerate, n_fft=4 * zc, prop_decrease=0.9
            ).to(config.device)
        else:
            self.tg = None

        extra_settings = None
        if (
            "wasapi" in request["hostApi"].lower()
            and request["exclusiveMode"]
            and sys.platform == "win32"
        ):
            extra_settings = sd.WasapiSettings(exclusive=True)
        self.stream = sd.Stream(
            callback=self.audio_callback,
            blocksize=self.block_frame,
            samplerate=samplerate,
            channels=self.channels,
            dtype="float32",
            extra_settings=extra_settings,
        )

    def start(self):
        self.stream.start()
        print(
            f"Realtime stream started: {self.samplerate} Hz, "
            f"block={self.block_frame}, f0=AstraF0",
            flush=True,
        )
        self.status.write(state="running", samplerate=self.samplerate)
        try:
            while True:
                time.sleep(0.5)
                if self.callback_error is not None:
                    raise self.callback_error
                if not self.stream.active:
                    raise RuntimeError("Audio stream closed unexpectedly (device error?)")
        except KeyboardInterrupt:
            print("Realtime stream interrupted by user", flush=True)

    def audio_callback(self, indata, outdata, frames, times, status):
        import librosa
        import numpy as np
        import torch
        import torch.nn.functional as F

        from tools.cuda_graph import run_cuda_graph

        request = self.request
        try:
            start_time = time.perf_counter()
            indata = librosa.to_mono(indata.T)
            if request["thresholdDb"] > -60:
                indata = np.append(self.rms_buffer, indata)
                rms = librosa.feature.rms(
                    y=indata, frame_length=4 * self.zc, hop_length=self.zc
                )[:, 2:]
                self.rms_buffer[:] = indata[-4 * self.zc :]
                indata = indata[2 * self.zc - self.zc // 2 :]
                db_threshold = (
                    librosa.amplitude_to_db(rms, ref=1.0)[0] < request["thresholdDb"]
                )
                for i in range(db_threshold.shape[0]):
                    if db_threshold[i]:
                        indata[i * self.zc : (i + 1) * self.zc] = 0
                indata = indata[self.zc // 2 :]
            self.input_wav[: -self.block_frame] = self.input_wav[
                self.block_frame :
            ].clone()
            self.input_wav[-indata.shape[0] :] = torch.from_numpy(indata).to(
                self.rvc.device
            )
            self.input_wav_res[: -self.block_frame_16k] = self.input_wav_res[
                self.block_frame_16k :
            ].clone()
            if request["inputNoiseReduce"]:
                self.input_wav_denoise[: -self.block_frame] = (
                    self.input_wav_denoise[self.block_frame :].clone()
                )
                input_wav = self.input_wav[
                    -self.sola_buffer_frame - self.block_frame :
                ]
                input_wav = self.tg(
                    input_wav.unsqueeze(0), self.input_wav.unsqueeze(0)
                ).squeeze(0)
                input_wav[: self.sola_buffer_frame] *= self.fade_in_window
                input_wav[: self.sola_buffer_frame] += (
                    self.nr_buffer * self.fade_out_window
                )
                self.input_wav_denoise[-self.block_frame :] = input_wav[
                    : self.block_frame
                ]
                self.nr_buffer[:] = input_wav[self.block_frame :]
                resample_input = self.input_wav_denoise[
                    -self.block_frame - 2 * self.zc :
                ]
                self.input_wav_res[-self.block_frame_16k - 160 :] = run_cuda_graph(
                    self.resampler,
                    "realtime-input-resample",
                    lambda audio: self.resampler(audio),
                    resample_input,
                )[160:]
            else:
                resample_input = self.input_wav[-indata.shape[0] - 2 * self.zc :]
                self.input_wav_res[
                    -160 * (indata.shape[0] // self.zc + 1) :
                ] = run_cuda_graph(
                    self.resampler,
                    "realtime-input-resample",
                    lambda audio: self.resampler(audio),
                    resample_input,
                )[160:]
            # Upstream RVC.infer takes no pitch-method argument anymore;
            # AstraF0 runs inside the engine for F0 models.
            infer_wav = self.rvc.infer(
                self.input_wav_res,
                self.block_frame_16k,
                self.skip_head,
                self.return_length,
            )
            if self.resampler2 is not None:
                infer_wav = run_cuda_graph(
                    self.resampler2,
                    "realtime-output-resample",
                    lambda audio: self.resampler2(audio),
                    infer_wav,
                )
            if request["outputNoiseReduce"]:
                self.output_buffer[: -self.block_frame] = self.output_buffer[
                    self.block_frame :
                ].clone()
                self.output_buffer[-self.block_frame :] = infer_wav[
                    -self.block_frame :
                ]
                infer_wav = self.tg(
                    infer_wav.unsqueeze(0), self.output_buffer.unsqueeze(0)
                ).squeeze(0)
            if request["rmsMixRate"] < 1:
                if request["inputNoiseReduce"]:
                    input_wav = self.input_wav_denoise[self.extra_frame :]
                else:
                    input_wav = self.input_wav[self.extra_frame :]
                rms1 = librosa.feature.rms(
                    y=input_wav[: infer_wav.shape[0]].cpu().numpy(),
                    frame_length=4 * self.zc,
                    hop_length=self.zc,
                )
                rms1 = torch.from_numpy(rms1).to(self.rvc.device)
                rms1 = F.interpolate(
                    rms1.unsqueeze(0),
                    size=infer_wav.shape[0] + 1,
                    mode="linear",
                    align_corners=True,
                )[0, 0, :-1]
                rms2 = librosa.feature.rms(
                    y=infer_wav[:].cpu().numpy(),
                    frame_length=4 * self.zc,
                    hop_length=self.zc,
                )
                rms2 = torch.from_numpy(rms2).to(self.rvc.device)
                rms2 = F.interpolate(
                    rms2.unsqueeze(0),
                    size=infer_wav.shape[0] + 1,
                    mode="linear",
                    align_corners=True,
                )[0, 0, :-1]
                rms2 = torch.max(rms2, torch.zeros_like(rms2) + 1e-3)
                infer_wav *= torch.pow(
                    rms1 / rms2, 1.0 - request["rmsMixRate"]
                )
            # SOLA algorithm from https://github.com/yxlllc/DDSP-SVC
            conv_input = infer_wav[
                None, None, : self.sola_buffer_frame + self.sola_search_frame
            ]
            cor_nom = F.conv1d(conv_input, self.sola_buffer[None, None, :])
            cor_den = torch.sqrt(
                F.conv1d(conv_input**2, self.sola_den_kernel) + 1e-8
            )
            if sys.platform == "darwin":
                _, sola_offset = torch.max(cor_nom[0, 0] / cor_den[0, 0])
                sola_offset = sola_offset.item()
            else:
                sola_offset = torch.argmax(cor_nom[0, 0] / cor_den[0, 0])
            infer_wav = infer_wav[sola_offset:]
            infer_wav[: self.sola_buffer_frame] *= self.fade_in_window
            infer_wav[: self.sola_buffer_frame] += (
                self.sola_buffer * self.fade_out_window
            )
            self.sola_buffer[:] = infer_wav[
                self.block_frame : self.block_frame + self.sola_buffer_frame
            ]
            outdata[:] = (
                infer_wav[: self.block_frame]
                .repeat(self.channels, 1)
                .t()
                .cpu()
                .numpy()
            )
            total_time = time.perf_counter() - start_time
            self.last_inference_ms = int(total_time * 1000)
            self.block_count += 1
            if self.block_count % 4 == 0:
                self.status.write(
                    state="running",
                    inferenceMs=self.last_inference_ms,
                    blocks=self.block_count,
                )
            if self.block_count % 400 == 0:
                print(
                    f"Realtime heartbeat: {self.block_count} blocks, "
                    f"last inference {self.last_inference_ms} ms",
                    flush=True,
                )
        except Exception:
            # Keep the stream object alive but surface the error deterministically:
            # zero the output, remember the failure, let the main loop exit.
            outdata.fill(0)
            if self.callback_error is None:
                self.callback_error = RuntimeError(
                    "Realtime audio callback failed:\n" + traceback.format_exc()
                )
                print(self.callback_error, flush=True)

    def stop(self):
        if self.stream is not None:
            try:
                self.stream.abort()
                self.stream.close()
            except Exception:
                pass
            self.stream = None


def main(argv):
    status = None
    session = None
    try:
        request = read_request(argv)
        status = StatusWriter(Path(request["dataDir"]) / "tasks" / "realtime-status.json")
        status.write(state="loading")
        print(f"Realtime worker started: {json.dumps(request, sort_keys=True)}", flush=True)
        session = RealtimeSession(request, status)
        session.setup()
        session.start()
        status.write(state="stopped", blocks=session.block_count)
        return 0
    except Exception:
        error = traceback.format_exc()
        print(error, flush=True)
        if status is not None:
            status.write(state="error", error=error.strip().splitlines()[-1])
        return 1
    finally:
        if session is not None:
            session.stop()


if __name__ == "__main__":
    sys.exit(main(sys.argv))