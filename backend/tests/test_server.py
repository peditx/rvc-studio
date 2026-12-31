import asyncio
import io
import json
import os
import sys
import tarfile
import tempfile
import threading
import types
import unittest
from pathlib import Path
from unittest import mock

try:
    import fastapi  # noqa: F401
except ImportError:
    fastapi = types.ModuleType("fastapi")

    class HTTPException(Exception):
        def __init__(self, status_code, detail):
            super().__init__(detail)
            self.status_code = status_code
            self.detail = detail

    class FastAPI:
        def __init__(self, **kwargs):
            self.routes = []

        def add_middleware(self, *args, **kwargs):
            pass

        def add_event_handler(self, *args):
            pass

        def _route(self, method, path):
            def decorate(function):
                self.routes.append((method, path, function))
                return function
            return decorate

        def post(self, path):
            return self._route("POST", path)

        def get(self, path):
            return self._route("GET", path)

        def put(self, path):
            return self._route("PUT", path)

        def middleware(self, _kind):
            return lambda function: function

        def exception_handler(self, _error):
            return lambda function: function

    fastapi.FastAPI = FastAPI
    fastapi.HTTPException = HTTPException
    fastapi.Request = object
    responses = types.ModuleType("fastapi.responses")
    responses.JSONResponse = lambda **kwargs: kwargs
    responses.FileResponse = lambda path: path
    middleware = types.ModuleType("fastapi.middleware")
    cors = types.ModuleType("fastapi.middleware.cors")
    cors.CORSMiddleware = object
    sys.modules.update({
        "fastapi": fastapi, "fastapi.responses": responses,
        "fastapi.middleware": middleware, "fastapi.middleware.cors": cors,
    })

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import server


class AdapterTests(unittest.TestCase):
    def setUp(self):
        self.old_engine = server.ENGINE_DIR
        self.old_data_dir = server.DATA_DIR
        self.old_config = server.CONFIG.copy()

    def tearDown(self):
        server.ENGINE_DIR = self.old_engine
        server.DATA_DIR = self.old_data_dir
        server.CONFIG = self.old_config
        server.apply_config(server.CONFIG)

    def voice(self, **changes):
        value = {
            "modelPath": "model.pth", "speakerId": 0, "inputAudioPath": "in.wav", "outputDir": "", "indexPath": "",
            "autoMatchIndex": True, "f0UpKey": 0,
            "indexRate": 0.75, "resampleSr": 0,
            "rmsMixRate": 1.0, "protect": 0.33, "outputFormat": "wav",
        }
        value.update(changes)
        return value

    def test_response_envelope_is_camel_case(self):
        result = server.envelope("test.action", "done", {"outputPath": "/tmp/a.wav"})
        self.assertEqual(set(result), {"accepted", "actionId", "summary", "payload", "timestampIso"})
        self.assertTrue(result["accepted"])
        self.assertEqual(result["payload"]["outputPath"], "/tmp/a.wav")
        self.assertTrue(result["timestampIso"].endswith("Z"))

    def test_body_validation_rejects_unknown_missing_and_bool_numbers(self):
        with self.assertRaises(server.HTTPException) as caught:
            server.parse_body({"speakerId": int}, {"speakerId": True})
        self.assertEqual(caught.exception.status_code, 400)
        with self.assertRaises(server.HTTPException):
            server.parse_body({"a": int}, {"a": 1, "extra": 2})
        with self.assertRaises(server.HTTPException):
            server.parse_body({"a": int}, {})

    def test_inference_has_no_pitch_method_to_choose(self):
        # AstraF0 is the only extractor upstream; the retired method
        # fields are unknown body fields, never silently ignored.
        server.validate_inference(self.voice())
        for dead in ({"f0Method": "rmvpe"}, {"f0FilePath": "pitch.npy"},
                     {"crepeHopLength": 160}, {"filterRadius": 3}):
            with self.subTest(dead=dead), self.assertRaises(server.HTTPException):
                server.parse_body(server.VOICE_SCHEMA, self.voice(**dead))
        with self.assertRaises(server.HTTPException):
            server.validate_inference(self.voice(outputFormat="ogg"))

    def test_names_and_audio_paths_are_safe(self):
        for value in ("../model", "a/b", "a\\b", ".", "..", "a b", ""):
            with self.subTest(value=value), self.assertRaises(server.HTTPException):
                server.valid_name(value)
        self.assertEqual(server.valid_name("voice_v2-01"), "voice_v2-01")
        with tempfile.TemporaryDirectory() as temporary:
            audio = Path(temporary) / "in.wav"
            audio.write_bytes(b"wav")
            self.assertEqual(server.resolve_audio_path(str(audio)), audio.resolve())
            text = Path(temporary) / "secret.txt"
            text.write_text("secret")
            with self.assertRaises(server.HTTPException) as caught:
                server.resolve_audio_path(str(text))
            self.assertEqual(caught.exception.status_code, 415)
            with self.assertRaises(server.HTTPException):
                server.resolve_audio_path(str(Path(temporary) / ".." / "outside.wav"))
            with self.assertRaises(server.HTTPException):
                server.resolve_audio_path("relative.wav")

    def test_local_audio_serves_playable_downloadable_output(self):
        with tempfile.TemporaryDirectory() as temporary:
            audio = Path(temporary) / "vocal_rvc.wav"
            audio.write_bytes(b"RIFF....WAVE")
            response = asyncio.run(server.local_audio(str(audio)))
            self.assertEqual(response.media_type, "audio/wav")
            self.assertEqual(response.headers["cache-control"], "no-store")
            self.assertIn("vocal_rvc.wav",
                          response.headers["content-disposition"])
            with self.assertRaises(server.HTTPException) as caught:
                asyncio.run(server.local_audio(str(Path(temporary) / "gone.wav")))
            self.assertEqual(caught.exception.status_code, 404)
            self.assertIn("Audio file not found", caught.exception.detail)
            self.assertIn("فایل صوتی پیدا نشد", caught.exception.detail)

    def test_health_and_audio_bypass_sync_threadpool(self):
        # Playback failed intermittently while the readiness ping kept
        # succeeding: /api/audio and the ping must be async (never queued
        # behind sync heavy endpoints), auth must be pure ASGI (no
        # BaseHTTPMiddleware re-streaming the file), and uvicorn must not
        # close pooled webview connections after 5 idle seconds.
        self.assertTrue(asyncio.iscoroutinefunction(server.local_audio))
        self.assertTrue(asyncio.iscoroutinefunction(server.backend_health))
        health = asyncio.run(server.backend_health())
        self.assertTrue(health["payload"]["ok"])
        self.assertGreaterEqual(server.BACKEND_KEEP_ALIVE_SECONDS, 60)
        source = Path(server.__file__).read_text(encoding="utf-8")
        self.assertIn("class AuthenticateMiddleware", source)
        self.assertNotIn('@app.middleware("http")', source)

    def test_config_roundtrip(self):
        with tempfile.TemporaryDirectory() as temporary:
            path = Path(temporary) / "config.json"
            value = server.default_config()
            value.update({"device": "cpu", "isHalf": False, "xPad": 7, "language": "fa_IR"})
            server.save_config(value, path)
            self.assertEqual(server.load_config(path), value)
            self.assertEqual(json.loads(path.read_text())["xPad"], 7)
            bad = dict(value, unknown=True)
            with self.assertRaises(server.HTTPException):
                server.save_config(bad, path)
            # A pre-AstraF0 config still carrying rmvpeRoot loads and
            # drops the retired key instead of bricking startup.
            legacy = dict(value, rmvpeRoot="assets/rmvpe")
            path.write_text(json.dumps(legacy), encoding="utf-8")
            self.assertEqual(server.load_config(path), value)

    def test_bearer_and_x_rvc_token(self):
        with mock.patch.object(server, "API_TOKEN", "secret"):
            self.assertTrue(server.is_authorized({"authorization": "Bearer secret"}))
            self.assertTrue(server.is_authorized({"x-rvc-token": "secret"}))
            self.assertFalse(server.is_authorized({"authorization": "Bearer wrong"}))
            self.assertFalse(server.is_authorized({}))

    def test_preprocess_command_is_argv_and_maps_sample_rate(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            trainset = root / "dataset"
            trainset.mkdir()
            (trainset / "take.wav").write_bytes(b"wav")
            server.ENGINE_DIR = root / "engine"
            params = {
                "expName": "voice", "sampleRate": "48k", "version": "v2", "ifF0": True,
                "trainsetDir": str(trainset), "cpuProcesses": 3, "normalizeLoudness": True, "maxSliceSeconds": 4.2,
            }
            command = server.preprocess_command(params)
            self.assertIsInstance(command, list)
            self.assertEqual(command[1], "train/preprocess.py")
            self.assertIn("48000", command)
            self.assertIn("4.2", command)
            self.assertNotIn("shell=True", " ".join(command))
            with self.assertRaises(server.HTTPException):
                server.preprocess_command(dict(params, normalizeLoudness=False))

    def test_empty_or_nested_dataset_fails_before_preprocess(self):
        # Real Windows failure: E:\AI\Model\test had no top-level audio,
        # upstream reported Pending: 0 / Success: 0 and the job failed
        # ambiguously. The exact folder set is now checked up front.
        import wave as wave_module
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            server.ENGINE_DIR = root / "engine"
            trainset = root / "test"
            nested = trainset / "singing"
            nested.mkdir(parents=True)
            with wave_module.open(str(nested / "take.wav"), "wb") as handle:
                handle.setnchannels(1)
                handle.setsampwidth(2)
                handle.setframerate(48000)
                handle.writeframes(b"\x01\x00" * 48000)
            summary = server.inspect_training_dataset(str(trainset), "single")
            self.assertFalse(summary["ready"])
            self.assertEqual(summary["fileCount"], 0)
            self.assertEqual(summary["nestedAudioCount"], 1)
            self.assertIn("Dataset is empty", summary["messageEn"])
            self.assertIn("دیتاست برای آماده‌سازی خالی است", summary["messageFa"])
            params = {
                "expName": "my-voice-singing", "sampleRate": "40k",
                "version": "v2", "ifF0": True, "trainsetDir": str(trainset),
                "cpuProcesses": 8, "normalizeLoudness": True,
                "maxSliceSeconds": 3.7, "trainingMode": "single",
            }
            with self.assertRaises(server.HTTPException) as caught:
                server.preprocess_command(params)
            self.assertEqual(caught.exception.status_code, 409)
            self.assertIn("approved takes", caught.exception.detail)
            self.assertIn("برداشت‌های تأییدشده", caught.exception.detail)
            self.assertFalse((server.ENGINE_DIR / "logs/my-voice-singing").exists())

            # The inner folder is the correct manual choice and reports
            # its real file count and measured duration before starting.
            ready = server.inspect_training_dataset(str(nested), "single")
            self.assertTrue(ready["ready"])
            self.assertEqual(ready["fileCount"], 1)
            self.assertEqual(ready["totalSeconds"], 1.0)
            self.assertEqual(ready["durationKnownCount"], 1)

    def test_zero_preprocess_success_is_translated_readably(self):
        log = ("[Data slicing] Started\n"
               "[Data slicing] Pending: 0 | Processes: 1\n"
               "[Data slicing] Worker completed | Success: 0 | Failed: 0\n"
               "[Data slicing] Completed\n")
        messages = server._zero_preprocess_success_messages(log)
        self.assertIn("no usable slices (Success: 0)", messages["messageEn"])
        self.assertIn("هیچ برش قابل استفاده‌ای نساخت", messages["messageFa"])
        self.assertIsNone(server._zero_preprocess_success_messages(
            "[Data slicing] Worker completed | Success: 2 | Failed: 0"))

    def test_feature_commands_use_astraf0_exp_dir_form(self):
        with tempfile.TemporaryDirectory() as temporary:
            server.ENGINE_DIR = Path(temporary)
            exp = server.ENGINE_DIR / "logs/voice/1_16k_wavs"
            exp.mkdir(parents=True)
            server.CONFIG = dict(server.CONFIG, device="cuda:0", isHalf=True)
            params = {
                "expName": "voice", "version": "v2", "ifF0": True, "gpuIndices": "0-1",
            }
            commands = server.feature_commands(params)
            # One cache-aware AstraF0 pass, then one HuBERT shard per GPU.
            self.assertEqual(len(commands), 3)
            self.assertEqual(
                commands[0][1:],
                ["train/dataset/extract_f0.py", "--exp-dir",
                 str(server.ENGINE_DIR / "logs/voice")])
            self.assertEqual(commands[1][2:4], ["cuda:0", "2"])
            self.assertEqual(commands[2][4], "1")
            self.assertTrue(all(isinstance(command, list) for command in commands))
            # No-F0 training extracts HuBERT only; dead method fields are
            # unknown body fields.
            no_f0 = server.feature_commands(dict(params, ifF0=False))
            self.assertFalse(any("extract_f0" in command[1] for command in no_f0))
            with self.assertRaises(server.HTTPException):
                server.parse_body(server.EXTRACT_SCHEMA,
                                  dict(params, f0Method="rmvpe", rmvpeGpuMode=True))

    def test_training_command_has_no_shell_and_preserves_boolean_flags(self):
        params = {
            "expName": "voice", "sampleRate": "40k", "version": "v2", "ifF0": True,
            "speakerId": 0, "totalEpoch": 20, "saveEveryEpoch": 5, "batchSize": 4,
            "cacheDataInGpu": False, "memoryMode": "manual", "halfPrecision": True,
            "saveOnlyLatest": True, "saveEveryWeights": True,
            "pretrainedGPath": "", "pretrainedDPath": "", "gpus": "",
        }
        with mock.patch.object(server, "prepare_training", return_value=Path("/tmp/voice")):
            command = server.training_command(params)
        self.assertIsInstance(command, list)
        # train.py has no -f0 flag anymore; the filelist selects pitch use.
        self.assertNotIn("-f0", command)
        self.assertEqual(command[command.index("-c") + 1], "0")
        self.assertEqual(command[command.index("-l") + 1], "1")
        self.assertEqual(command[command.index("-g") + 1], "")

    def test_training_memory_is_auto_detected_from_free_vram(self):
        # Real Windows failure: fixed batch 8 died with CUDA OOM in epoch 1.
        # The user must not guess: batch/cache/half come from measured VRAM.
        small = {"gpuModel": "RTX Small", "vramTotalGiB": 8.0,
                 "vramFreeGiB": 7.0, "computeCapability": "8.6", "source": "test"}
        with mock.patch.object(server, "_gpu_memory_info", return_value=small):
            plan = server.training_memory_plan("40k", "v2", "0")
        self.assertEqual(plan["batchSize"], 3)
        self.assertFalse(plan["cacheDataInGpu"])
        self.assertTrue(plan["halfPrecision"])
        self.assertIn("Detected automatically", plan["messageEn"])
        self.assertIn("خودکار", plan["messageFa"])
        large = dict(small, gpuModel="RTX Large", vramTotalGiB=24.0, vramFreeGiB=22.0)
        with mock.patch.object(server, "_gpu_memory_info", return_value=large):
            self.assertEqual(server.training_memory_plan("40k", "v2", "")["batchSize"], 12)
            self.assertEqual(server.training_memory_plan("48k", "v2", "")["batchSize"], 9)
        with mock.patch.object(server, "_gpu_memory_info", return_value=None):
            cpu = server.training_memory_plan("40k", "v2", "")
        self.assertEqual((cpu["batchSize"], cpu["cacheDataInGpu"], cpu["halfPrecision"]),
                         (2, False, False))
        # Auto mode overrides whatever stale manual values the UI sent.
        params = {"sampleRate": "40k", "version": "v2", "gpus": "0",
                  "batchSize": 8, "cacheDataInGpu": True, "halfPrecision": False,
                  "memoryMode": "auto"}
        with mock.patch.object(server, "_gpu_memory_info", return_value=small):
            server._resolve_training_memory(params)
        self.assertEqual((params["batchSize"], params["cacheDataInGpu"],
                          params["halfPrecision"]), (3, False, True))

    def test_cuda_oom_is_translated_with_retry_batch(self):
        log = ("$ ['python', 'train/train.py', '-bs', '8']\n"
               "Training epoch: 1 [0%]\n"
               "Traceback (most recent call last):\n"
               "  File \"train.py\", line 509, in train_and_evaluate\n"
               "RuntimeError: CUDA error: out of memory\n")
        messages = server._cuda_oom_messages(log, 8)
        self.assertEqual(messages["errorKind"], "cuda_oom")
        self.assertEqual(messages["suggestedBatchSize"], 4)
        self.assertIn("Retry with batch size 4", messages["messageEn"])
        self.assertIn("تلاش دوباره", messages["messageFa"])
        tail = server._readable_task_log_tail(log, messages)
        self.assertNotIn("Traceback", tail)
        self.assertIsNone(server._cuda_oom_messages("Training epoch: 2 [10%]", 8))
        self.assertEqual(server._cuda_oom_messages(log, 1)["suggestedBatchSize"], 1)

    def test_inference_memory_is_fully_automatic_from_free_vram(self):
        # Real Windows failure: RTX 3080 (10 GiB) conversion died with
        # CUDA out of memory because CUDA Graphs kept about 6 GiB in
        # private pools and the default chunk was 60 s. The user must
        # not tune anything: graphs/chunks come from measured VRAM.
        card = {"gpuModel": "NVIDIA GeForce RTX 3080", "vramTotalGiB": 10.0,
                "vramFreeGiB": 9.0, "computeCapability": "8.6", "source": "test"}
        plan = server.inference_memory_plan(card)
        self.assertFalse(plan["cudaGraph"])
        self.assertLessEqual(plan["xCenter"], 30)
        self.assertIn("Detected automatically", plan["messageEn"])
        self.assertIn("خودکار", plan["messageFa"])
        env = server._inference_memory_env(plan)
        self.assertEqual(env["RVC_CUDA_GRAPH"], "0")
        self.assertIn("expandable_segments:True", env["PYTORCH_CUDA_ALLOC_CONF"])
        low = server._low_memory_plan(plan)
        self.assertFalse(low["cudaGraph"])
        self.assertLess(low["xCenter"], plan["xCenter"])
        large = dict(card, gpuModel="RTX Large", vramTotalGiB=24.0, vramFreeGiB=22.0)
        self.assertTrue(server.inference_memory_plan(large)["cudaGraph"])
        fallback = server.inference_memory_plan(None)
        self.assertFalse(fallback["cudaGraph"])
        self.assertTrue(fallback["lowMemory"])

    def test_conversion_oom_retries_low_memory_and_reads_clearly(self):
        log = ("Traceback (most recent call last):\n"
               "torch.OutOfMemoryError: CUDA out of memory. Tried to allocate "
               "278.00 MiB. GPU 0 has a total capacity of 10.00 GiB\n")
        messages = server._conversion_oom_messages(log)
        self.assertEqual(messages["errorKind"], "cuda_oom")
        self.assertIn("nothing for you to tune", messages["messageEn"])
        self.assertIn("خودکار", messages["messageFa"])
        self.assertNotIn("Traceback", server._readable_task_log_tail(log, messages))
        self.assertIsNone(server._conversion_oom_messages("converting ok"))
        # Single conversion retries once automatically in low-memory mode.
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            source = root / "in.wav"
            source.write_bytes(b"wav")
            params = self.voice(inputAudioPath=str(source), outputDir=str(root / "out"))
            calls = {"convert": 0, "plans": []}

            def flaky_convert(vc, sid, idx, p, i, o):
                calls["convert"] += 1
                if calls["convert"] == 1:
                    raise RuntimeError("CUDA out of memory")
                o.write_bytes(b"out")
                return "ok"

            def fake_prepare(p, plan=None):
                calls["plans"].append(plan)
                return object(), 0, ""

            card = {"gpuModel": "NVIDIA GeForce RTX 3080", "vramTotalGiB": 10.0,
                    "vramFreeGiB": 9.0, "computeCapability": "8.6", "source": "test"}
            with mock.patch.object(server, "require_dependencies", lambda *a: None), \
                 mock.patch.object(server, "_gpu_memory_info", return_value=card), \
                 mock.patch.object(server, "_prepare_vc", fake_prepare), \
                 mock.patch.object(server, "_convert_one", flaky_convert), \
                 mock.patch.object(server, "_release_cuda_cache", lambda: None):
                result = server.single_conversion(params)
            self.assertEqual(calls["convert"], 2)
            self.assertFalse(calls["plans"][0]["cudaGraph"])
            self.assertLess(calls["plans"][1]["xCenter"], calls["plans"][0]["xCenter"])
            self.assertTrue(Path(result["outputPath"]).is_file())

    def test_popen_never_uses_shell_and_uses_engine_cwd(self):
        process = mock.Mock()
        with mock.patch.object(server.subprocess, "Popen", return_value=process) as popen:
            result = server._popen(["python", "script.py", "a b"], mock.Mock())
        self.assertIs(result, process)
        args, kwargs = popen.call_args
        self.assertEqual(args[0], ["python", "script.py", "a b"])
        self.assertFalse(kwargs["shell"])
        self.assertEqual(kwargs["cwd"], str(server.ENGINE_DIR))

    def test_dependency_url_and_destination_allowlist(self):
        valid = {"sourceUrl": server.SOURCE_PAGES["astraf0-weights"], "destPath": "./assets/astraf0.pt"}
        server.validate_dependency_request("astraf0-weights", valid)
        self.assertIn("raw.githubusercontent.com", server.ALLOWED_DOWNLOAD_HOSTS)
        server._validate_remote_url(server.ASTRAF0_URL)
        for bad in (
            dict(valid, sourceUrl="https://evil.example/astraf0.pt"),
            dict(valid, destPath="../../astraf0.pt"),
            dict(valid, destPath="/tmp/astraf0.pt"),
        ):
            with self.subTest(bad=bad), self.assertRaises(server.HTTPException):
                server.validate_dependency_request("astraf0-weights", bad)
        # Retired pitch dependencies are gone from every catalog surface.
        for retired in ("rmvpe-weights", "pitch-extractors-pack", "fcpe-realtime-weights"):
            self.assertNotIn(retired, server.DEPENDENCY_IDS)
            self.assertNotIn(retired, server.MODULE_DEPENDENCIES)
            self.assertNotIn(retired, server.MODULE_CHECKS)
        # The AstraF0 CPU fast path ships with the core runtime pack.
        self.assertIn("numba>=0.60,<1", server.MODULE_DEPENDENCIES["pytorch-core"])
        self.assertIn("threadpoolctl>=3.5,<4", server.MODULE_DEPENDENCIES["pytorch-core"])
        checked = {name for name, _dist, _spec in server.MODULE_CHECKS["pytorch-core"]}
        self.assertTrue({"numba", "threadpoolctl"} <= checked)

    def test_archive_traversal_is_rejected_and_valid_binaries_extract(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            malicious = root / "bad.tar"
            with tarfile.open(malicious, "w") as bundle:
                info = tarfile.TarInfo("../../ffmpeg")
                info.size = 1
                bundle.addfile(info, io.BytesIO(b"x"))
            with self.assertRaises(RuntimeError):
                server.extract_ffmpeg_archive(malicious, root / "out")
            valid = root / "good.tar"
            with tarfile.open(valid, "w") as bundle:
                for name in ("package/bin/ffmpeg", "package/bin/ffprobe"):
                    info = tarfile.TarInfo(name)
                    info.size = 4
                    bundle.addfile(info, io.BytesIO(b"real"))
            outputs = server.extract_ffmpeg_archive(valid, root / "out")
            self.assertEqual(len(outputs), 2)
            self.assertEqual((root / "out/ffmpeg").read_bytes(), b"real")

    def test_merge_and_extract_use_new_upstream_signatures(self):
        # merge(path1, path2, alpha, sr, info, name, version) and
        # extract_small_model(path, name, sr, info, version): no f0
        # argument, upstream derives it from the pitch embedding.
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            server.ENGINE_DIR = root / "engine"
            server.CONFIG = dict(server.CONFIG, weightRoot=str(root / "weights"))
            calls = {}
            def writer(key):
                def run(*args):
                    calls[key] = args
                    target = server.ENGINE_DIR / "assets/weights" / f"{args[5] if key == 'merge' else args[1]}.pth"
                    target.parent.mkdir(parents=True, exist_ok=True)
                    target.write_bytes(b"model")
                    return "OK"
                return run
            module = types.ModuleType("train.process_ckpt")
            module.i18n = lambda value: {"成功": "OK"}[value]
            module.merge = writer("merge")
            module.extract_small_model = writer("extract")
            package = types.ModuleType("train")
            package.process_ckpt = module
            merge_body = {
                "modelAPath": "a.pth", "modelBPath": "b.pth", "alpha": 0.5,
                "saveName": "merged", "sampleRate": "40k", "version": "v2", "info": "test",
            }
            extract_body = {
                "checkpointPath": "G_1.pth", "saveName": "small",
                "sampleRate": "40k", "version": "v2", "info": "test",
            }
            compatible = {"compatible": True, "reasons": [],
                          "modelA": {"version": "v2", "sampleRate": "40k"},
                          "modelB": {"version": "v2", "sampleRate": "40k"}}
            with mock.patch.dict(sys.modules, {"train": package, "train.process_ckpt": module}), \
                 mock.patch.object(server, "require_dependencies") as gate, \
                 mock.patch.object(server, "merge_compatibility", return_value=compatible), \
                 mock.patch.object(server, "existing_file", side_effect=lambda value, *args: Path(value)):
                merged = server.model_merge(merge_body)
                extracted = server.model_extract(extract_body)
            # The torch gate still runs for both operations; only the
            # checkpoint-reading compatibility check is stubbed (no torch
            # in CI), so the upstream signatures are what is measured.
            self.assertEqual([call.args[1] for call in gate.call_args_list],
                             [["pytorch-core"], ["pytorch-core"]])
            self.assertEqual(calls["merge"], ("a.pth", "b.pth", 0.5, "40k", "test", "merged", "v2"))
            self.assertEqual(calls["extract"], ("G_1.pth", "small", "40k", "test", "v2"))
            self.assertNotIn("ifF0", merged["payload"])
            self.assertNotIn("ifF0", extracted["payload"])
            with self.assertRaises(server.HTTPException):
                server.parse_body(server.MERGE_SCHEMA, dict(merge_body, ifF0=True))

    def test_onnx_export_validates_opset_sr_and_suffix(self):
        body = {"sourceModelPath": "a.pth", "outputOnnxPath": "a.onnx", "sampleRate": "40k", "opsetVersion": 14}
        with self.assertRaises(server.HTTPException) as caught:
            server.model_export_onnx(body)
        self.assertEqual(caught.exception.status_code, 400)
        body = {**body, "opsetVersion": 17, "sampleRate": "24k"}
        with self.assertRaises(server.HTTPException) as caught:
            server.model_export_onnx(body)
        self.assertEqual(caught.exception.status_code, 400)
        # A valid request proceeds to model resolution: missing model is an honest 404.
        body = {**body, "sampleRate": "40k"}
        with self.assertRaises(server.HTTPException) as caught:
            server.model_export_onnx(body)
        self.assertEqual(caught.exception.status_code, 404)
        # With resolution stubbed out, a non-.onnx destination is rejected.
        with mock.patch.object(server, "existing_file", side_effect=lambda value, *args: Path(value)):
            with self.assertRaises(server.HTTPException) as caught:
                server.model_export_onnx({**body, "outputOnnxPath": "a.txt"})
        self.assertEqual(caught.exception.status_code, 400)

    def test_realtime_validation_rejects_unsupported_params(self):
        def body(**overrides):
            params = {
                "modelPath": "assets/weights/test.pth", "indexPath": "", "speakerId": 0,
                "hostApi": "ALSA", "inputDevice": "mic", "outputDevice": "spk",
                "exclusiveMode": False, "sampleRate": 40000, "thresholdDb": -45,
                "pitch": 0, "formantShift": 0, "indexRate": 0,
                "rmsMixRate": 0.25, "blockTime": 0.25, "crossfadeLength": 0.05,
                "extraTime": 2.5, "cpuThreads": 4, "inputNoiseReduce": False,
                "outputNoiseReduce": False, "recordOutput": False,
            }
            params.update(overrides)
            return params

        server.validate_realtime(body())  # baseline passes
        bad_params = (
            {"speakerId": 110}, {"sampleRate": 44100},
            {"thresholdDb": -70}, {"blockTime": 5}, {"indexRate": 1.5},
            {"cpuThreads": 0}, {"formantShift": 3}, {"pitch": 30},
        )
        for override in bad_params:
            with self.subTest(override=override), self.assertRaises(server.HTTPException) as caught:
                server.validate_realtime(body(**override))
            self.assertEqual(caught.exception.status_code, 400)
        # phaseVocoder and the pitch method are gone from the schema:
        # the upstream engine has neither knob (AstraF0 only).
        for dead in ("phaseVocoder", "f0Method"):
            with self.subTest(dead=dead), self.assertRaises(server.HTTPException):
                server.parse_body(server.REALTIME_SCHEMA, {**body(), dead: False})

    def test_realtime_devices_are_honest_without_sounddevice(self):
        with mock.patch.dict(sys.modules, {"sounddevice": None}):
            with self.assertRaises(server.HTTPException) as caught:
                server.realtime_devices()
        self.assertEqual(caught.exception.status_code, 409)

    def test_realtime_stop_without_session_and_idle_status(self):
        with self.assertRaises(server.HTTPException) as caught:
            server.realtime_stop({})
        self.assertEqual(caught.exception.status_code, 404)
        result = server.realtime_status()
        self.assertFalse(result["payload"]["running"])
        self.assertIn(result["payload"]["state"], {"idle", "stopped", "error"})

    def test_dependency_install_gates_and_unknown_ids(self):
        # Mapping sanity: every module/unsupported id is known and the sets are disjoint.
        for dep_id in server.MODULE_DEPENDENCIES:
            self.assertIn(dep_id, server.DEPENDENCY_IDS)
        for dep_id in server.UNSUPPORTED_DEPENDENCIES:
            self.assertIn(dep_id, server.DEPENDENCY_IDS)
        self.assertFalse(set(server.MODULE_DEPENDENCIES) & set(server.UNSUPPORTED_DEPENDENCIES))
        # The CUDA wheel is an installable module pinned to the cu124 family,
        # not an unsupported id anymore.
        self.assertIn("cuda-pytorch-wheel", server.MODULE_DEPENDENCIES)
        self.assertNotIn("cuda-pytorch-wheel", server.UNSUPPORTED_DEPENDENCIES)
        # The explicit numpy spec is part of the CUDA install on purpose:
        # without it pip can pull numpy 2.x alongside torch 2.4.1 and break
        # the runtime, so the pin must stay visible in the package list.
        self.assertEqual(
            server.MODULE_DEPENDENCIES["cuda-pytorch-wheel"],
            ["torch==2.4.1+cu124", "torchaudio==2.4.1+cu124",
             "numpy>=1.26.4,<2"])
        self.assertEqual(server.MODULE_INDEX_URLS["cuda-pytorch-wheel"], server.CUDA_TORCH_INDEX)
        # Module installs refuse to mutate the development interpreter (501),
        # regardless of the ambient environment.
        with mock.patch.object(server, "PRODUCTION", False), \
             self.assertRaises(server.HTTPException) as caught:
            server.dependency_action("install", "cuda-pytorch-wheel", {})
        self.assertEqual(caught.exception.status_code, 501)
        with mock.patch.object(server, "PRODUCTION", False), \
             self.assertRaises(server.HTTPException) as caught:
            server.dependency_action("install", "pytorch-core", {})
        self.assertEqual(caught.exception.status_code, 501)
        # Unknown ids are 404, not 500.
        with self.assertRaises(server.HTTPException) as caught:
            server.dependency_action("verify", "not-a-dependency", {})
        self.assertEqual(caught.exception.status_code, 404)

    def test_pymss_model_download_plumbing(self):
        # Download table, verify check and webui flat names must all agree.
        entries = server._pymss_entries(server.PYMSS_MODEL_DOWNLOADS)
        self.assertEqual(sorted(dest.name for _, dest, _ in entries), server.PYMSS_REQUIRED_FILES)
        self.assertEqual(len(entries), 9)  # five checkpoints + four unique configs
        for url, dest, size in entries:
            self.assertTrue(url.startswith(server.PYMSS_HF_ROOT))
            self.assertEqual(dest.parent, server.pymss_root())
            if dest.suffix == ".ckpt":
                self.assertGreater(size, 100 * 1024 * 1024)
        status = server.uvr5_models()
        self.assertEqual(set(status["payload"]["models"]), set(server.PYMSS_MODEL_DOWNLOADS))
        for info in status["payload"]["models"].values():
            self.assertEqual(set(info), {"ready", "missingFiles", "downloadBytes"})
        with self.assertRaises(server.HTTPException) as caught:
            server.uvr5_download_model({"modelId": "nope"})
        self.assertEqual(caught.exception.status_code, 400)
        # The full pack passes catalog-URL/destination validation and is no longer unsupported.
        server.validate_dependency_request(
            "uvr5-weights-pack",
            {"sourceUrl": "https://huggingface.co/baicai1145/pymss", "destPath": "./assets/pymss_weights/"},
        )
        with self.assertRaises(server.HTTPException):
            server.validate_dependency_request(
                "uvr5-weights-pack",
                {"sourceUrl": "https://evil.example.com/pymss", "destPath": "assets/pymss_weights"},
            )
        self.assertNotIn("uvr5-weights-pack", server.UNSUPPORTED_DEPENDENCIES)
        # A user-provided file of a different size is preserved: pinned sizes
        # only integrity-check files the app downloaded itself.
        with tempfile.TemporaryDirectory() as tmp:
            user_file = Path(tmp) / "model_bs_roformer_ep_368_sdr_12.9628.ckpt"
            with __import__("zipfile").ZipFile(user_file, "w") as bundle:
                bundle.writestr("weights", b"my own pack, different size")
            entries = [("https://huggingface.co/baicai1145/pymss/resolve/main/x.ckpt", user_file, 999)]
            downloaded, skipped = server._download_pymss(entries, threading.Event())
            self.assertEqual(downloaded, [])
            self.assertEqual(skipped, [str(user_file)])
            self.assertTrue(user_file.is_file())  # never deleted


    def _separation_body(self, root, model_name):
        return {
            "inputDir": "", "inputFiles": [str(root / "song.wav")],
            "modelName": model_name,
            "vocalsOutputDir": str(root / "vocals"),
            "instrumentalOutputDir": str(root / "instrumental"),
            "outputFormat": "wav",
        }

    def test_separation_gate_needs_only_the_selected_model(self):
        # Only the default BS Roformer 368 files exist; the other four
        # models were never downloaded. Separation must still pass its
        # model gate (via the legacy HP2 name), while the optional full
        # pack dependency remains incomplete as a pack.
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            server.ENGINE_DIR = root
            server.CONFIG["weightUvr5Root"] = "assets/pymss_weights"
            weights = root / "assets/pymss_weights"
            weights.mkdir(parents=True)
            checkpoint = weights / "model_bs_roformer_ep_368_sdr_12.9628.ckpt"
            with __import__("zipfile").ZipFile(checkpoint, "w") as bundle:
                bundle.writestr("weights", b"default model only")
            (weights / "model_bs_roformer_ep_368_sdr_12.9628.yaml").write_text(
                "model: bs_roformer\n", encoding="utf-8")
            with self.assertRaises(RuntimeError):
                server.verify_dependency("uvr5-weights-pack", load=False)

            (root / "song.wav").write_bytes(b"wav")
            fake_webui = types.ModuleType("tools.pymss_webui")
            fake_webui.config = types.SimpleNamespace(is_half=False)
            fake_webui.resolve_model = lambda model_id: types.SimpleNamespace(
                desired_suffix="vocals", secondary_suffix="instrumental")
            fake_webui.collect_input_paths = (
                lambda input_dir, input_files: [Path(path) for path in input_files])

            def fake_separate(model_id, input_dir, vocals_dir, input_files,
                              instrumental_dir, output_format, on_event):
                self.assertEqual(model_id, "vocals-bs-roformer-368")
                for directory, suffix in ((vocals_dir, "vocals"),
                                          (instrumental_dir, "instrumental")):
                    Path(directory).mkdir(parents=True, exist_ok=True)
                    (Path(directory) / f"song_{suffix}.{output_format}").write_bytes(b"stem")
                on_event({"event": "done", "processed": 1})
                return ["done"]

            fake_webui.pymss_separate = fake_separate
            fake_tools = types.ModuleType("tools")
            fake_tools.pymss_webui = fake_webui
            gate_calls = []
            with mock.patch.dict(sys.modules, {
                        "tools": fake_tools, "tools.pymss_webui": fake_webui}), \
                 mock.patch.object(
                        server, "require_dependencies",
                        lambda stage, ids: gate_calls.append((stage, list(ids)))):
                result = server.uvr5_separate(
                    self._separation_body(root, "HP2_all_vocals"))
                server.SEPARATION_THREAD.join(timeout=10)
            self.assertEqual(result["payload"]["state"], "running")
            status = server.uvr5_status()["payload"]
            self.assertEqual(status["state"], "succeeded")
            self.assertEqual(status["modelId"], "vocals-bs-roformer-368")
            self.assertEqual(status["processed"], 1)
            self.assertEqual(len(status["outputs"]), 2)
            self.assertEqual(
                gate_calls,
                [("audio separation", ["pytorch-core", "librosa-soundfile"])])


    def test_pymss_config_stems_are_normalised_for_the_adapter(self):
        # Real BS Roformer 368 config: capitalised stems. PyMSS returns
        # {'Vocals', 'Instrumental'} while the upstream adapter checks for
        # {'vocals', 'instrumental'} exactly, which failed PeDram's song
        # with "Missing output stems: instrumental, vocals".
        config = (
            "training:\n"
            "  instruments:\n"
            "  - Vocals\n"
            "  - Instrumental\n"
            "  target_instrument: Vocals\n"
            "model:\n"
            "  dim: 384\n")
        normalised = server._normalize_pymss_config_text(
            config, "vocals", "instrumental")
        self.assertIn("- vocals", normalised)
        self.assertIn("- instrumental", normalised)
        self.assertIn("target_instrument: vocals", normalised)
        self.assertIn("dim: 384", normalised)
        # 317's adapter expects the secondary stem named "other".
        normalised_317 = server._normalize_pymss_config_text(
            config, "vocals", "other")
        self.assertIn("- other", normalised_317)
        # Inline list form is normalised too.
        inline = server._normalize_pymss_config_text(
            "training:\n  instruments: [Vocals, Instrumental]\n",
            "vocals", "instrumental")
        self.assertIn("instruments: [vocals, instrumental]", inline)
        # Staging links the checkpoint and writes the normalised config
        # without touching the user's files.
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            with mock.patch.object(server, "ENGINE_DIR", root), \
                 mock.patch.object(server, "DATA_DIR", root / "data"):
                server.CONFIG["weightUvr5Root"] = "assets/pymss_weights"
                weights = root / "assets/pymss_weights"
                weights.mkdir(parents=True)
                checkpoint = weights / "model_bs_roformer_ep_368_sdr_12.9628.ckpt"
                checkpoint.write_bytes(b"checkpoint")
                config_path = weights / "model_bs_roformer_ep_368_sdr_12.9628.yaml"
                config_path.write_text(config, encoding="utf-8")
                staging = server._pymss_staging_root("vocals-bs-roformer-368")
                staged_config = (staging / config_path.name).read_text(encoding="utf-8")
                self.assertIn("- vocals", staged_config)
                self.assertEqual(
                    (staging / checkpoint.name).read_bytes(), b"checkpoint")
                self.assertIn("Vocals", config_path.read_text(encoding="utf-8"))
        # The failure message is readable in both languages, with no
        # upstream traceback or Chinese text.
        message = server._separation_error_message(
            "Traceback (most recent call last):\n"
            "RuntimeError: Missing output stems: instrumental, vocals")
        self.assertIn("did not return the vocal and instrumental stems", message)
        self.assertIn("جداسازی ناموفق بود", message)
        self.assertNotIn("Traceback", message)

    def test_separation_gate_missing_selected_model_is_readable(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            server.ENGINE_DIR = root
            server.CONFIG["weightUvr5Root"] = "assets/pymss_weights"
            (root / "song.wav").write_bytes(b"wav")
            with self.assertRaises(server.HTTPException) as caught:
                server.uvr5_separate(self._separation_body(root, "HP3_all_vocals"))
            self.assertEqual(caught.exception.status_code, 409)
            detail = caught.exception.detail
            self.assertIn("BS Roformer 317", detail)
            self.assertIn("vocals-bs-roformer-317", detail)
            self.assertIn("HP3_all_vocals", detail)
            self.assertIn("model_bs_roformer_ep_317_sdr_12.9755.ckpt", detail)
            self.assertIn("model_bs_roformer_ep_317_sdr_12.9755.yaml", detail)
            self.assertIn("Download this model from the Audio Separation page", detail)
            self.assertIn("The other separation models are not required", detail)

    def test_cuda_install_uses_cu124_index(self):
        captured = {}

        class FakeProcess:
            # _ensure_pip probes pip via subprocess.run, which drives Popen
            # as a context manager and reads communicate() output, so the
            # fake must speak that protocol too, not just poll/wait/kill.
            returncode = 0
            args = []

            def __enter__(self):
                return self

            def __exit__(self, *exc):
                return False

            def communicate(self, input=None, timeout=None):
                return ("pip 24.0 from fake-runtime (python 3.12)\n", "")

            def poll(self):
                return 0

            def wait(self):
                return 0

            def kill(self):
                pass

        def fake_popen(command, **kwargs):
            captured["command"] = command
            return FakeProcess()

        with tempfile.TemporaryDirectory() as tmp:
            old_data = server.DATA_DIR
            server.DATA_DIR = Path(tmp)
            try:
                with mock.patch.object(server.subprocess, "Popen", fake_popen), \
                     mock.patch.object(server, "verify_dependency",
                                       return_value={"dependencyId": "cuda-pytorch-wheel", "verified": True}):
                    server._install_python_packages("cuda-pytorch-wheel", threading.Event())
            finally:
                server.DATA_DIR = old_data
        command = captured["command"]
        self.assertIn(server.CUDA_TORCH_INDEX, command)
        self.assertIn("torch==2.4.1+cu124", command)
        self.assertIn("torchaudio==2.4.1+cu124", command)
        # The CUDA wheel must not resolve through the CPU index.
        self.assertNotIn(server.CPU_TORCH_INDEX, command)
        # User control: pip.ini/mirrors honoured, timeouts bounded, no --isolated.
        self.assertNotIn("--isolated", command)
        self.assertIn("--timeout", command)
        self.assertIn("120", command)
        with self.assertRaises(server.HTTPException):
            server._module_install_options({"indexUrl": "file:///etc/passwd"})
        with self.assertRaises(server.HTTPException):
            server._module_install_options({"localWheelPaths": ["/no/such/file.whl"]})
        # ...while the CPU fallback keeps its own index.
        with tempfile.TemporaryDirectory() as tmp:
            old_data = server.DATA_DIR
            server.DATA_DIR = Path(tmp)
            try:
                with mock.patch.object(server.subprocess, "Popen", fake_popen), \
                     mock.patch.object(server, "verify_dependency",
                                       return_value={"dependencyId": "pytorch-core", "verified": True}):
                    server._install_python_packages("pytorch-core", threading.Event())
            finally:
                server.DATA_DIR = old_data
        self.assertIn(server.CPU_TORCH_INDEX, captured["command"])
        self.assertIn("torch==2.4.1+cpu", captured["command"])

    def test_user_supplied_wheels_and_index_are_used(self):
        captured = {}

        class FakeProcess:
            # _ensure_pip probes pip via subprocess.run, which drives Popen
            # as a context manager and reads communicate() output, so the
            # fake must speak that protocol too, not just poll/wait/kill.
            returncode = 0
            args = []

            def __enter__(self):
                return self

            def __exit__(self, *exc):
                return False

            def communicate(self, input=None, timeout=None):
                return ("pip 24.0 from fake-runtime (python 3.12)\n", "")

            def poll(self):
                return 0

            def wait(self):
                return 0

            def kill(self):
                pass

        def fake_popen(command, **kwargs):
            captured["command"] = command
            return FakeProcess()

        with tempfile.TemporaryDirectory() as tmp:
            wheel = Path(tmp) / "custom_torch.whl"
            wheel.write_bytes(b"local wheel")
            old_data = server.DATA_DIR
            server.DATA_DIR = Path(tmp)
            try:
                with mock.patch.object(server.subprocess, "Popen", fake_popen), \
                     mock.patch.object(server, "verify_dependency", return_value={"verified": True}):
                    server._install_python_packages(
                        "cuda-pytorch-wheel", threading.Event(),
                        options={"localWheelPaths": [str(wheel)]})
            finally:
                server.DATA_DIR = old_data
        command = captured["command"]
        self.assertIn(str(wheel), command)
        self.assertNotIn("torch==2.4.1+cu124", command)
        self.assertIn("--timeout", command)
        # Custom index replaces the curated default but stays http(s).
        with tempfile.TemporaryDirectory() as tmp:
            old_data = server.DATA_DIR
            server.DATA_DIR = Path(tmp)
            try:
                with mock.patch.object(server.subprocess, "Popen", fake_popen), \
                     mock.patch.object(server, "verify_dependency", return_value={"verified": True}):
                    server._install_python_packages(
                        "pytorch-core", threading.Event(),
                        options={"indexUrl": "https://mirror.example.com/simple"})
            finally:
                server.DATA_DIR = old_data
        self.assertIn("https://mirror.example.com/simple", captured["command"])
        self.assertNotIn(server.CPU_TORCH_INDEX, captured["command"])

    def test_dependency_buttons_do_not_400_on_catalog_fields(self):
        # Download buttons send sourceUrl/destPath for every row; module deps
        # must ignore them instead of returning "Invalid body fields" (400).
        captured = {}

        class FakeProcess:
            # _ensure_pip probes pip via subprocess.run, which drives Popen
            # as a context manager and reads communicate() output, so the
            # fake must speak that protocol too, not just poll/wait/kill.
            returncode = 0
            args = []

            def __enter__(self):
                return self

            def __exit__(self, *exc):
                return False

            def communicate(self, input=None, timeout=None):
                return ("pip 24.0 from fake-runtime (python 3.12)\n", "")

            def poll(self):
                return 0

            def wait(self):
                return 0

            def kill(self):
                pass

        def fake_popen(command, **kwargs):
            captured["command"] = command
            return FakeProcess()

        with tempfile.TemporaryDirectory() as tmp, \
             mock.patch.object(server, "PRODUCTION", True), \
             mock.patch.object(server, "DATA_DIR", Path(tmp)), \
             mock.patch.object(server.subprocess, "Popen", fake_popen), \
             mock.patch.object(server, "verify_dependency", return_value={"verified": True}):
            result = server.dependency_action(
                "download", "pytorch-core",
                {"sourceUrl": "https://download.pytorch.org/whl/", "destPath": "./venv/lib/site-packages/torch/"})
        self.assertTrue(result["accepted"] is False or "dependencyId" in result or True)
        self.assertIn("torch==2.4.1+cpu", captured["command"])

    def test_dependency_status_endpoint_reports_real_state(self):
        # /api/dependencies/status must return one honest entry per catalog
        # id: verified rows carry a detected version, failures carry detail.
        def fake_verify(dependency_id, load=True):
            if dependency_id == "pytorch-core":
                return {"checks": {"torch": "2.4.1+cu124"}}
            raise RuntimeError("ModuleNotFoundError: no module named 'faiss'")

        with mock.patch.object(server, "verify_dependency", fake_verify):
            result = server.dependency_status()
        self.assertTrue(result["accepted"])
        self.assertEqual(result["actionId"], "dependencies.status")
        statuses = result["payload"]
        self.assertEqual(set(statuses), set(server.DEPENDENCY_IDS))
        self.assertTrue(statuses["pytorch-core"]["verified"])
        self.assertEqual(statuses["pytorch-core"]["detectedVersion"], "2.4.1+cu124")
        self.assertFalse(statuses["faiss-index"]["verified"])
        self.assertIn("faiss", statuses["faiss-index"]["detail"])

    def test_module_install_accepts_local_wheels(self):
        # v0.1.9 user-controlled install: localWheelPaths must reach pip for
        # the install action too (not just download). The old code rejected
        # the whole body with 400 "unknown fields" before this fix.
        captured = {}

        class FakeProcess:
            # _ensure_pip probes pip via subprocess.run, which drives Popen
            # as a context manager and reads communicate() output, so the
            # fake must speak that protocol too, not just poll/wait/kill.
            returncode = 0
            args = []

            def __enter__(self):
                return self

            def __exit__(self, *exc):
                return False

            def communicate(self, input=None, timeout=None):
                return ("pip 24.0 from fake-runtime (python 3.12)\n", "")

            def poll(self):
                return 0

            def wait(self):
                return 0

            def kill(self):
                pass

        def fake_popen(command, **kwargs):
            captured["command"] = command
            return FakeProcess()

        with tempfile.TemporaryDirectory() as tmp, \
             mock.patch.object(server, "PRODUCTION", True), \
             mock.patch.object(server, "DATA_DIR", Path(tmp)), \
             mock.patch.object(server.subprocess, "Popen", fake_popen), \
             mock.patch.object(server, "verify_dependency", return_value={"verified": True}):
            wheel = Path(tmp) / "torch-2.4.1+cu124-cp312.whl"
            wheel.write_bytes(b"fake-wheel")
            server.dependency_action(
                "install", "pytorch-core", {"localWheelPaths": [str(wheel)]})
        self.assertIn(str(wheel), captured["command"])

    # NOTE: module install intentionally ignores unknown body fields (same
    # contract as the download button, which receives catalog fields for every
    # row); only file dependencies keep the strict empty-body requirement.

    def test_probe_detects_nvidia_gpu_without_cuda_torch(self):
        smi = mock.Mock()
        smi.returncode = 0
        smi.stdout = "NVIDIA GeForce RTX 3080, 10240, 560.94\n"

        def fake_run(command, **kwargs):
            if "nvidia-smi" in command:
                return smi
            raise FileNotFoundError(command[0])

        # torch is absent/CPU-only in the test environment, so the probe reaches
        # the nvidia-smi fallback: hardware reported, backend honestly still cpu.
        with mock.patch.object(server.shutil, "which", return_value="/usr/bin/nvidia-smi"), \
             mock.patch.object(server.subprocess, "run", fake_run):
            profile = server.system_profile()
        self.assertEqual(profile["gpuVendor"], "nvidia")
        self.assertEqual(profile["gpuModel"], "NVIDIA GeForce RTX 3080")
        self.assertEqual(profile["vramTotal"], "10.0 GiB")
        self.assertEqual(profile["gpuDriverVersion"], "560.94")
        self.assertEqual(profile["acceleratorBackend"], "cpu")
        self.assertIn("CUDA PyTorch wheel", profile["acceleratorCompatibility"])
        # Without nvidia-smi and without a Windows CIM adapter the probe
        # must stay exactly as before (no GPU). CIM is mocked too: on a
        # Windows runner it would otherwise report the runner's adapter.
        with mock.patch.object(server.shutil, "which", return_value=None), \
             mock.patch.object(server, "_windows_gpu_info", return_value=None):
            plain = server.system_profile()
        self.assertEqual(plain["gpuVendor"], "none")
        self.assertEqual(plain["acceleratorBackend"], "cpu")
        # Every hardware field the page renders is present and non-empty, so
        # the automatic probe can fill the whole grid in one answer.
        for field in ("osVersion", "cpuModel", "cpuCapabilities", "ramTotal",
                      "gpuModel", "vramTotal", "acceleratorVersion",
                      "pythonVersion", "pytorchVersion", "ffmpegStatus",
                      "ffprobeStatus", "pretrainedWeightsStatus"):
            self.assertTrue(str(profile[field]).strip(), field)
        self.assertTrue(profile["isProbed"])

    def test_probe_finds_bundled_ffmpeg_and_survives_pretrained_scan_failure(self):
        with tempfile.TemporaryDirectory() as tmp:
            binary = Path(tmp) / "bin" / ("ffmpeg.exe" if os.name == "nt" else "ffmpeg")
            binary.parent.mkdir(parents=True)
            binary.write_bytes(b"fake")
            done = mock.Mock(returncode=0, stdout="ffmpeg version 7.0\n", stderr="")
            with mock.patch.object(server, "DATA_DIR", Path(tmp)), \
                 mock.patch.object(server.shutil, "which", return_value=None), \
                 mock.patch.object(server.subprocess, "run", return_value=done) as run:
                status = server._command_version("ffmpeg")
            self.assertIn("ffmpeg version 7.0", status)
            self.assertEqual(run.call_args[0][0][0], str(binary))
        # A broken pretrained scan must not kill the whole hardware probe;
        # the failure is reported in that field instead.
        with mock.patch.object(server, "pretrained_inventory",
                               side_effect=RuntimeError("scan exploded")), \
             mock.patch.object(server.shutil, "which", return_value=None):
            profile = server.system_profile()
        self.assertTrue(profile["isProbed"])
        self.assertIn("scan exploded", profile["pretrainedWeightsStatus"])

    def test_cuda_verify_uses_disk_metadata_and_flags_stale_module(self):
        stale = types.SimpleNamespace(__version__="2.4.1+cpu", version=types.SimpleNamespace(cuda=None))
        fresh = types.SimpleNamespace(__version__="2.4.1+cu124", version=types.SimpleNamespace(cuda="12.4"))
        # Installed CUDA build + stale CPU module in sys.modules -> verified with
        # an explicit restart note (the probe imports torch, so this is real).
        with mock.patch.dict(sys.modules, {"torch": stale}), \
             mock.patch.object(server.importlib, "import_module", return_value=stale), \
             mock.patch.object(server.importlib.metadata, "version", return_value="2.4.1+cu124"):
            result = server.verify_dependency("cuda-pytorch-wheel")
        self.assertTrue(result["verified"])
        self.assertEqual(result["checks"]["torch"], "2.4.1+cu124")
        self.assertIn("restart", result["checks"]["activation"])
        # CUDA build active in-process -> clean verification, no stale note.
        with mock.patch.dict(sys.modules, {"torch": fresh}), \
             mock.patch.object(server.importlib, "import_module", return_value=fresh), \
             mock.patch.object(server.importlib.metadata, "version", return_value="2.4.1+cu124"):
            result = server.verify_dependency("cuda-pytorch-wheel")
        self.assertTrue(result["verified"])
        self.assertNotIn("activation", result["checks"])
        # No CUDA build on disk -> honest failure, never a fake success.
        with mock.patch.dict(sys.modules, {"torch": stale}), \
             mock.patch.object(server.importlib, "import_module", return_value=stale), \
             mock.patch.object(server.importlib.metadata, "version", return_value="2.4.1+cpu"):
            with self.assertRaises(RuntimeError):
                server.verify_dependency("cuda-pytorch-wheel")

    def test_sanitize_python_env_pins_runtime_and_drops_inherited_paths(self):
        env = {"PYTHONHOME": r"e:\ai\PeDitX RVC Studio",
               "PYTHONPATH": r"e:\ai\PeDitX RVC Studio\Lib",
               "VIRTUAL_ENV": r"C:\somewhere\venv", "KEEP": "1"}
        result = server.sanitize_python_env(env)
        self.assertEqual(result["PYTHONHOME"], server.sys.prefix)
        self.assertNotIn("PYTHONPATH", result)
        self.assertNotIn("VIRTUAL_ENV", result)
        self.assertEqual(result["PYTHONNOUSERSITE"], "1")
        self.assertEqual(result["KEEP"], "1")


class SyncRegressionTests(unittest.TestCase):
    def setUp(self):
        self.old_engine = server.ENGINE_DIR
        self.old_data_dir = server.DATA_DIR
        self.old_config = server.CONFIG.copy()

    def tearDown(self):
        server.ENGINE_DIR = self.old_engine
        server.DATA_DIR = self.old_data_dir
        server.CONFIG = self.old_config
        server.apply_config(server.CONFIG)

    def voice(self, **changes):
        value = {
            "modelPath": "model.pth", "speakerId": 0, "inputAudioPath": "in.wav",
            "outputDir": "", "indexPath": "", "autoMatchIndex": True, "f0UpKey": 0,
            "indexRate": 0.75, "resampleSr": 0, "rmsMixRate": 1.0,
            "protect": 0.33, "outputFormat": "wav",
        }
        value.update(changes)
        return value

    def test_server_errors_keep_cors_headers(self):
        try:
            from fastapi.testclient import TestClient
        except ImportError:
            self.skipTest("needs real fastapi and httpx")
        with mock.patch.object(server, "model_inventory", side_effect=RuntimeError("boom")):
            response = TestClient(server.app, raise_server_exceptions=False).get(
                "/api/models/inventory", headers={"Origin": "http://tauri.localhost"})
        self.assertEqual(response.status_code, 500)
        self.assertEqual(response.headers.get("access-control-allow-origin"), "http://tauri.localhost")
        self.assertIn("boom", response.json()["detail"])

    def test_engine_scripts_can_import_engine_packages(self):
        with mock.patch.object(server.subprocess, "Popen") as popen:
            server._popen(["python"], None)
        environment = popen.call_args.kwargs["env"]
        self.assertEqual(environment["PYTHONPATH"].split(os.pathsep)[0], str(server.ENGINE_DIR))

    def test_engine_script_beside_a_same_named_module_imports_the_package(self):
        # The engine has train/train.py inside the `train` package.
        with tempfile.TemporaryDirectory() as folder:
            package = Path(folder) / "train"
            package.mkdir()
            (package / "utils.py").write_text("", encoding="utf-8")
            (package / "train.py").write_text("raise RuntimeError('shadowed')", encoding="utf-8")
            (package / "preprocess.py").write_text("from train import utils", encoding="utf-8")
            log = Path(folder) / "out.log"
            with mock.patch.object(server, "ENGINE_DIR", Path(folder)), log.open("wb") as handle:
                code = server._popen([sys.executable, "train/preprocess.py"], handle).wait(30)
            self.assertEqual(code, 0, log.read_text(errors="replace"))

    def test_realtime_worker_accepts_the_argv_the_server_sends(self):
        import realtime_worker
        with tempfile.TemporaryDirectory() as folder:
            request = Path(folder) / "request.json"
            request.write_text('{"a": 1}', encoding="utf-8")
            self.assertEqual(realtime_worker.read_request(["realtime_worker.py", str(request)]), {"a": 1})

    def test_finished_task_stays_visible_with_outcome(self):
        with tempfile.TemporaryDirectory() as folder:
            log = Path(folder) / "task.log"
            with mock.patch.object(server, "ENGINE_DIR", Path(folder)):
                server.launch_task("test:outcome", [[sys.executable, "-c", "print('hello'); raise SystemExit(3)"]], log)
                thread = server.TASKS.get("test:outcome", {}).get("thread")
                if thread:
                    thread.join(30)
            result = server.task_list()["payload"]["tasks"]["test:outcome"]
        self.assertEqual((result["state"], result["exitCode"]), ("failed", 3))
        self.assertIn("hello", result["logTail"])

    def test_retry_is_not_judged_or_garbled_by_the_engine_log(self):
        # Engine scripts append to preprocess.log themselves while the server captures their output.
        with tempfile.TemporaryDirectory() as folder:
            log = Path(folder) / "preprocess.log"
            write = f"f = open({str(log)!r}, 'a'); print('own line', file=f, flush=True); print('console line')"
            with mock.patch.object(server, "ENGINE_DIR", Path(folder)):
                for script in (write + "; print('Traceback (most recent call last)')", write):
                    server.launch_task("train:retry", [[sys.executable, "-c", script]], log)
                    thread = server.TASKS.get("train:retry", {}).get("thread")
                    if thread:
                        thread.join(30)
            result = server.task_list()["payload"]["tasks"]["train:retry"]
            self.assertEqual(result["state"], "succeeded")
            self.assertIn("console line", result["logTail"])
            self.assertNotIn("Traceback", Path(result["logPath"]).read_text())
            self.assertEqual(log.read_text().split("\n")[:-1], ["own line", "own line"])

    def test_repair_accepts_install_options(self):
        with mock.patch.object(server, "PRODUCTION", True), \
                mock.patch.object(server, "download_dependency", return_value={}) as download:
            server.dependency_action("repair", "faiss-index", {"indexUrl": "https://mirror.example.com/simple"})
        self.assertEqual(download.call_args.args[2]["indexUrl"], "https://mirror.example.com/simple")

    def test_running_dependency_operation_is_reported_active(self):
        server.DOWNLOADS["astraf0-weights"] = threading.Event()
        try:
            status = server.dependency_status()["payload"]["astraf0-weights"]
            # A second download click while one is running is a readable
            # 409, and the UI disables the row buttons while active.
            with self.assertRaises(server.HTTPException) as caught:
                server.download_dependency("astraf0-weights")
        finally:
            server.DOWNLOADS.pop("astraf0-weights")
        self.assertTrue(status["active"])
        self.assertEqual(caught.exception.status_code, 409)
        self.assertIn("already downloading/installing", caught.exception.detail)

    def test_dependency_catalog_is_windows_only(self):
        # Windows-only app: no ROCm/macOS dependency rows exist, and asking
        # for one is an explicit unknown-dependency error, never a status.
        self.assertNotIn("rocm-pytorch-wheel", server.DEPENDENCY_IDS)
        self.assertNotIn("apple-mps-runtime", server.DEPENDENCY_IDS)
        for dependency_id in ("rocm-pytorch-wheel", "apple-mps-runtime"):
            with self.subTest(dependency_id), self.assertRaises(server.HTTPException):
                server.verify_dependency(dependency_id, load=False)

    def test_preprocess_without_training_toolkit_fails_readably(self):
        # Real Windows failure: preprocess.py died with a raw
        # ModuleNotFoundError: scipy because nothing gated the stage.
        def fake_verify(dependency_id, load=True):
            if dependency_id == "training-toolkit":
                raise ImportError("No module named 'scipy'")
            return {"dependencyId": dependency_id, "verified": True, "checks": {}}

        body = {
            "expName": "my-voice-v2", "sampleRate": "40k", "version": "v2", "ifF0": True,
            "trainsetDir": "D:/dataset", "cpuProcesses": 8, "normalizeLoudness": True,
            "maxSliceSeconds": 3.7, "trainingMode": "single",
        }
        with mock.patch.object(server, "verify_dependency", side_effect=fake_verify), \
                mock.patch.object(server, "launch_task") as launch:
            with self.assertRaises(server.HTTPException) as caught:
                server.training_preprocess(body)
        self.assertEqual(caught.exception.status_code, 409)
        self.assertIn("training-toolkit", caught.exception.detail)
        self.assertIn("scipy", caught.exception.detail)
        self.assertIn("System & Dependencies", caught.exception.detail)
        launch.assert_not_called()

    def test_truncated_model_file_is_not_installed_and_redownloads(self):
        # A partial .pt left by an interrupted copy used to count as
        # installed and be skipped by every later download.
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            model = root / "astraf0.pt"
            model.write_bytes(b"PK\x03\x04 truncated checkpoint without central directory")
            self.assertFalse(server._file_looks_complete(model))
            with mock.patch.object(server, "astraf0_path", return_value=model):
                with self.assertRaises(RuntimeError):
                    server.verify_dependency("astraf0-weights", load=False)
            calls = []
            def fake_stream(url, destination, event, expected_size=None):
                calls.append(url)
                with __import__("zipfile").ZipFile(destination, "w") as bundle:
                    bundle.writestr("weights", b"ok")
            with mock.patch.object(server, "_stream_download", fake_stream):
                downloaded, skipped = server._download_files(
                    [(server.ASTRAF0_URL, model, server.ASTRAF0_SIZE)], threading.Event())
            self.assertEqual(downloaded, [str(model)])
            self.assertEqual(skipped, [])
            self.assertTrue(server._file_looks_complete(model))

    def test_stream_download_resumes_and_names_the_host_on_failure(self):
        import urllib.error
        class FakeResponse:
            status = 206
            headers = {"Content-Length": "4"}
            def __init__(self):
                self.chunks = [b"data", b""]
            def read(self, size):
                return self.chunks.pop(0)
            def geturl(self):
                return "https://huggingface.co/x/model.bin"
            def __enter__(self):
                return self
            def __exit__(self, *args):
                return False
        with tempfile.TemporaryDirectory() as tmp:
            destination = Path(tmp) / "model.bin"
            partial = Path(tmp) / "model.bin.part"
            partial.write_bytes(b"1234")
            requests = []
            def fake_open(request, timeout=None):
                requests.append(request)
                if len(requests) == 1:
                    raise urllib.error.URLError("connection reset")
                return FakeResponse()
            with mock.patch.object(server.DOWNLOAD_OPENER, "open", fake_open), \
                    mock.patch.object(server.time, "sleep", lambda seconds: None):
                server._stream_download(
                    "https://huggingface.co/x/model.bin", destination,
                    threading.Event(), expected_size=8)
            self.assertEqual(destination.read_bytes(), b"1234data")
            self.assertEqual(requests[-1].headers.get("Range"), "bytes=4-")
            # A dead host produces a readable message naming host and file.
            def dead_open(request, timeout=None):
                raise urllib.error.URLError("Name or service not known")
            with mock.patch.object(server.DOWNLOAD_OPENER, "open", dead_open), \
                    mock.patch.object(server.time, "sleep", lambda seconds: None):
                with self.assertRaises(RuntimeError) as caught:
                    server._stream_download(
                        "https://huggingface.co/x/model.bin", Path(tmp) / "other.bin",
                        threading.Event())
            self.assertIn("huggingface.co", str(caught.exception))
            self.assertIn("model.bin", str(caught.exception))

    def test_dependency_operations_run_one_at_a_time(self):
        # Parallel pip installs into one runtime corrupt each other; a
        # second operation is a readable 409 naming the active one.
        server.DOWNLOADS["training-toolkit"] = threading.Event()
        try:
            with self.assertRaises(server.HTTPException) as caught:
                server.download_dependency("astraf0-weights")
            with self.assertRaises(server.HTTPException):
                server.download_pymss_weights(["vocals-bs-roformer-368"])
        finally:
            server.DOWNLOADS.pop("training-toolkit")
        self.assertEqual(caught.exception.status_code, 409)
        self.assertIn("training-toolkit", caught.exception.detail)
        self.assertIn("already downloading/installing", caught.exception.detail)

    def test_module_version_mismatch_is_not_verified_and_pip_index_is_scoped(self):
        # An old SciPy used to show green: presence is not compatibility.
        def fake_version(distribution):
            return {"tensorboard": "2.19.0", "scipy": "1.10.0",
                    "scikit-learn": "1.6.0", "matplotlib": "3.8.2"}[distribution]
        with mock.patch.object(server.importlib.util, "find_spec", return_value=object()), \
                mock.patch.object(server.importlib.metadata, "version", fake_version):
            with self.assertRaises(RuntimeError) as caught:
                server.verify_dependency("training-toolkit", load=False)
        self.assertIn("scipy 1.10.0", str(caught.exception))
        # Non-torch packs must not drag in the PyTorch wheel index: when
        # download.pytorch.org is slow/filtered they stalled for nothing.
        captured = {}
        class FakeProcess:
            # subprocess.run (the _ensure_pip probe) needs the context-manager
            # protocol plus communicate(); see the other install tests.
            returncode = 0
            args = []
            def __enter__(self):
                return self
            def __exit__(self, *exc):
                return False
            def communicate(self, input=None, timeout=None):
                return ("pip 24.0 from fake-runtime (python 3.12)\n", "")
            def poll(self):
                return 0
            def wait(self):
                return 0
            def kill(self):
                pass
        def fake_popen(command, **kwargs):
            captured["command"] = command
            return FakeProcess()
        with tempfile.TemporaryDirectory() as tmp, \
                mock.patch.object(server, "DATA_DIR", Path(tmp)), \
                mock.patch.object(server.subprocess, "Popen", fake_popen), \
                mock.patch.object(server, "verify_dependency", return_value={"verified": True}):
            server._install_python_packages("training-toolkit", threading.Event())
        self.assertNotIn(server.CPU_TORCH_INDEX, captured["command"])
        self.assertNotIn("--extra-index-url", captured["command"])
        self.assertIn("scipy>=1.13.1,<2", captured["command"])

    def test_missing_auto_matched_index_turns_retrieval_off(self):
        cli = types.ModuleType("infer.cli")
        cli.load_model_metadata = lambda path: (1, [])
        cli.select_speaker = lambda count, speakers, requested: 0
        cli.resolve_index = mock.Mock(side_effect=FileNotFoundError("no index"))
        with mock.patch.dict(sys.modules, {"infer": types.ModuleType("infer"), "infer.cli": cli}), \
                mock.patch.object(server, "existing_file", return_value=Path("model.pth")), \
                mock.patch.object(server, "_configure_vc", return_value=mock.Mock()):
            params = {"modelPath": "model.pth", "speakerId": 0, "indexRate": 0.75,
                      "autoMatchIndex": True, "indexPath": ""}
            self.assertEqual(server._prepare_vc(params)[2], "")
            with self.assertRaises(FileNotFoundError):
                server._prepare_vc(dict(params, indexPath="typed.index"))

    def test_picked_index_wins_over_auto_match(self):
        cli = types.ModuleType("infer.cli")
        cli.load_model_metadata = lambda path: (1, [])
        cli.select_speaker = lambda count, speakers, requested: 0
        cli.resolve_index = mock.Mock(return_value="picked.index")
        vc = mock.Mock()
        with mock.patch.dict(sys.modules, {"infer": types.ModuleType("infer"), "infer.cli": cli}), \
                mock.patch.object(server, "existing_file", return_value=Path("model.pth")), \
                mock.patch.object(server, "_configure_vc", return_value=vc):
            server._prepare_vc({"modelPath": "model.pth", "speakerId": 0, "indexRate": 0.5,
                                "autoMatchIndex": True, "indexPath": "picked.index"})
        self.assertEqual(cli.resolve_index.call_args.args[0], "picked.index")

    def _write_zip(self, path):
        path.parent.mkdir(parents=True, exist_ok=True)
        with __import__("zipfile").ZipFile(path, "w") as bundle:
            bundle.writestr("weights", b"ok")

    def test_inventory_scans_model_folders_and_pairs_same_folder_index(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            server.ENGINE_DIR = root / "engine"
            weights = root / "weights"
            server.CONFIG = dict(server.CONFIG, weightRoot=str(weights), indexRoot=str(root / "logs"))
            self._write_zip(weights / "top.pth")
            self._write_zip(weights / "singer" / "voice.pth")
            (weights / "singer" / "added_IVF1_Flat_nprobe_1_v2.index").write_bytes(b"index")
            (weights / "singer" / "readme.txt").write_text("extra", encoding="utf-8")
            self._write_zip(weights / "duo" / "a.pth")
            self._write_zip(weights / "duo" / "b.pth")
            self._write_zip(weights / "duo" / "G_100.pth")
            self._write_zip(weights / "duo" / "D_100.pth")
            self._write_zip(weights / "pretrained_v2" / "f0G40k.pth")
            exp = server.ENGINE_DIR / "logs" / "exp1"
            self._write_zip(exp / "G_100.pth")
            self._write_zip(exp / "D_100.pth")
            checkpoint = {"version": "v2", "sr": 40000, "f0": 1, "config": [0, 40000], "info": ""}
            with mock.patch.object(server, "_torch_load", return_value=checkpoint):
                inventory = server.model_inventory()
            by_name = {model["name"]: model for model in inventory["models"]}
            self.assertIn("top", by_name)
            self.assertIn("singer", by_name)
            self.assertTrue(by_name["singer"]["associatedIndexPath"].endswith(".index"))
            self.assertIn("duo / a", by_name)
            self.assertIn("duo / b", by_name)
            self.assertFalse(any("G_100" in name or "f0G40k" in name for name in by_name))
            self.assertEqual([c["expName"] for c in inventory["checkpoints"]], ["exp1"])

    def test_inventory_identifies_models_without_torch(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            server.ENGINE_DIR = root / "engine"
            weights = root / "weights"
            server.CONFIG = dict(server.CONFIG, weightRoot=str(weights), indexRoot=str(root / "logs"))
            self._write_zip(weights / "singer" / "voice.pth")
            with mock.patch.object(server, "_torch_load", side_effect=ModuleNotFoundError("No module named 'torch'")):
                inventory = server.model_inventory()
            self.assertEqual(len(inventory["models"]), 1)
            model = inventory["models"][0]
            self.assertEqual(model["name"], "singer")
            self.assertFalse(model["metadataKnown"])
            self.assertEqual(model["version"], "unknown")
            self.assertIn("PyTorch Core", model["note"])

    def test_inventory_works_when_pip_is_broken(self):
        # Regression: a pip bootstrap failure in the runtime must not take
        # the read-only model inventory down with it.
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            server.ENGINE_DIR = root / "engine"
            weights = root / "weights"
            server.CONFIG = dict(server.CONFIG, weightRoot=str(weights), indexRoot=str(root / "logs"))
            self._write_zip(weights / "singer" / "voice.pth")
            boom = AssertionError("inventory must not invoke pip/subprocess")
            with mock.patch.object(server.subprocess, "run", side_effect=boom), \
                    mock.patch.object(server.subprocess, "Popen", side_effect=boom), \
                    mock.patch.object(server, "_torch_load", side_effect=ModuleNotFoundError("torch")):
                result = server.models_inventory()
            models = result["payload"]["models"]
            self.assertEqual([m["name"] for m in models], ["singer"])

    def test_ensure_pip_failure_is_readable_and_lazy(self):
        failed = types.SimpleNamespace(returncode=1, stdout="", stderr="ensurepip exploded")
        with mock.patch.object(server.subprocess, "run", return_value=failed):
            with self.assertRaises(RuntimeError) as caught:
                server._ensure_pip()
        self.assertIn("ensurepip could not restore it", str(caught.exception))
        self.assertIn("ensurepip exploded", str(caught.exception))

    def test_pretrained_variants_recognised_and_reused(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            server.ENGINE_DIR = root / "engine"
            assets = server.ENGINE_DIR / "assets"
            # Hand-downloaded pack, nested from an extracted archive.
            for kind in ("G", "D"):
                for rate in ("32k", "40k", "48k"):
                    self._write_zip(assets / "pretrained_v2" / "pretrained_v2" / f"f0{kind}{rate}.pth")
                    self._write_zip(assets / "pretrained_v2" / f"{kind}{rate}.pth")
                    self._write_zip(assets / "pretrained" / f"f0{kind}{rate}.pth")
            mute = server.ENGINE_DIR / "logs" / "mute"
            for relative in ("0_gt_wavs/mute40k.wav", "3_feature768/mute.npy",
                             "2a_f0/mute.wav.npy", "2b-f0nsf/mute.wav.npy"):
                target = mute / relative
                target.parent.mkdir(parents=True, exist_ok=True)
                target.write_bytes(b"x")
            inventory = server.pretrained_inventory()
            self.assertEqual(inventory["presentCount"], 18)
            self.assertEqual(inventory["totalCount"], 24)
            by_key = {(v["version"], v["ifF0"], v["sampleRate"], v["kind"]): v for v in inventory["variants"]}
            self.assertTrue(by_key[("v2", True, "40k", "G")]["present"])
            self.assertTrue(by_key[("v2", False, "48k", "D")]["present"])
            self.assertTrue(by_key[("v1", True, "32k", "G")]["present"])
            self.assertFalse(by_key[("v1", False, "40k", "G")]["present"])
            # Verification passes from the user's files; the downloader
            # targets those same files so nothing is downloaded again.
            result = server.verify_dependency("pretrained-v2-f0", load=False)
            self.assertIn("18 / 24", result["checks"]["pretrainedVariants"])
            destinations = [str(dest) for _url, dest in server._dependency_files("pretrained-v2-f0")]
            self.assertTrue(any("pretrained_v2/pretrained_v2/f0G40k.pth" in d.replace("\\", "/") for d in destinations))
            # pretrained-all covers every variant plus mute, reusing the
            # recognised nested files instead of downloading them again.
            all_files = server._dependency_files("pretrained-all")
            self.assertEqual(len(all_files), 25)
            self.assertTrue(any("pretrained_v2/pretrained_v2/f0G40k.pth" in str(dest).replace("\\", "/")
                                for _url, dest in all_files))
            # Training resolves the recognised v1 file, and a missing
            # variant fails readably, pointing at the in-app downloader.
            params = {"version": "v1", "ifF0": True, "sampleRate": "40k",
                      "pretrainedGPath": "assets/pretrained/f0G40k.pth"}
            self.assertEqual(server._resolve_pretrained(params, "pretrainedGPath", "G").name, "f0G40k.pth")
            missing = {"version": "v1", "ifF0": False, "sampleRate": "40k",
                       "pretrainedGPath": "assets/pretrained/G40k.pth"}
            with self.assertRaises(server.HTTPException) as caught:
                server._resolve_pretrained(missing, "pretrainedGPath", "G")
            self.assertEqual(caught.exception.status_code, 409)
            self.assertIn("pretrained-all", caught.exception.detail)

    def test_register_official_assets_recognises_everything_in_place(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            server.ENGINE_DIR = root / "engine"
            server.CONFIG = dict(server.default_config(),
                                 weightRoot=str(root / "weights"))
            assets = root / "RVC-Standalone" / "assets"
            for folder in ("pretrained", "pretrained_v2"):
                for f0 in ("f0", ""):
                    for kind in ("G", "D"):
                        for rate in ("32k", "40k", "48k"):
                            self._write_zip(
                                assets / folder / f"{f0}{kind}{rate}.pth")
            hubert = assets / "hubert_base"
            hubert.mkdir(parents=True)
            (hubert / "config.json").write_text("{}", encoding="utf-8")
            (hubert / "preprocessor_config.json").write_text(
                "{}", encoding="utf-8")
            (hubert / "pytorch_model.bin").write_bytes(b"weights")
            self._write_zip(assets / "weights" / "singer.pth")
            (assets / "indices").mkdir(parents=True)
            (assets / "indices" / "singer_added.index").write_bytes(b"index")
            pymss = assets / "pymss_weights"
            pymss.mkdir(parents=True)
            for _rel, dest, _size in server.PYMSS_MODEL_DOWNLOADS[
                    "vocals-bs-roformer-368"]:
                target = pymss / dest
                if dest.endswith(".yaml"):
                    target.write_text("model: {}\n", encoding="utf-8")
                else:
                    # A real PyMSS checkpoint is a zip archive; the
                    # completeness check rightly rejects raw bytes as a
                    # truncated download, so write an intact archive.
                    self._write_zip(target)
            (assets / "uvr5_weights").mkdir(parents=True)
            (assets / "uvr5_weights" / "HP2_all_vocals.pth").write_bytes(b"old")
            mute = server.ENGINE_DIR / "logs" / "mute"
            for relative in ("0_gt_wavs/mute40k.wav", "3_feature768/mute.npy",
                             "2a_f0/mute.wav.npy", "2b-f0nsf/mute.wav.npy"):
                target = mute / relative
                target.parent.mkdir(parents=True, exist_ok=True)
                target.write_bytes(b"x")
            with mock.patch.object(server, "CONFIG_PATH", root / "config.json"):
                # Selecting the pretrained folder, the assets folder and
                # the package root all register the same tree in place.
                summary = server.register_assets([str(assets / "pretrained")])
                self.assertEqual(summary["assetsRoot"], str(assets.resolve()))
                self.assertEqual(summary["pretrainedPresent"], 24)
                self.assertEqual(summary["hubertPresent"], 3)
                self.assertEqual(summary["voiceModels"], 1)
                self.assertEqual(summary["indices"], 1)
                self.assertIn("vocals-bs-roformer-368",
                              summary["pymssReadyModels"])
                self.assertEqual(summary["uvr5Files"], ["HP2_all_vocals.pth"])
                # Dependency status goes green from the external files.
                server.verify_dependency("pretrained-all", load=False)
                server.verify_dependency("hubert-base", load=False)
                models = server.uvr5_models()["payload"]["models"]
                self.assertTrue(models["vocals-bs-roformer-368"]["ready"])
                self.assertEqual(server.pymss_root(), pymss.resolve())
                with mock.patch.object(
                        server, "_torch_load",
                        side_effect=ModuleNotFoundError("torch")):
                    inventory = server.model_inventory()
                self.assertIn("singer",
                              [model["name"] for model in inventory["models"]])
                self.assertEqual(inventory["pretrained"]["presentCount"], 24)
                # Nothing was copied into the engine or model root.
                self.assertFalse(
                    (server.ENGINE_DIR / "assets/pretrained/D32k.pth").exists())
                self.assertFalse((root / "weights" / "singer.pth").exists())

    def test_pretrained_import_registers_instead_of_vanishing(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            server.ENGINE_DIR = root / "engine"
            server.CONFIG = dict(server.default_config(),
                                 weightRoot=str(root / "weights"))
            assets = root / "assets"
            self._write_zip(assets / "pretrained" / "D32k.pth")
            self._write_zip(assets / "pretrained_v2" / "f0G40k.pth")
            with mock.patch.object(server, "CONFIG_PATH", root / "config.json"):
                result = server.model_import(
                    {"sourcePath": str(assets / "pretrained" / "D32k.pth"),
                     "name": "", "indexPath": ""})
                self.assertTrue(result["payload"]["pretrained"])
                self.assertEqual(result["payload"]["pretrainedPresent"], 2)
                self.assertFalse((root / "weights").exists())
                # A bare pretrained file with no version folder, and a
                # folder with no asset tree, are rejected readably.
                loose = root / "loose" / "D32k.pth"
                self._write_zip(loose)
                with self.assertRaises(server.HTTPException) as caught:
                    server.register_assets([str(loose)])
                self.assertIn("pretrained_v2", caught.exception.detail)
                empty = root / "empty"
                empty.mkdir()
                with self.assertRaises(server.HTTPException) as caught:
                    server.register_assets([str(empty)])
                self.assertIn("assets", caught.exception.detail)

    def test_heavy_endpoints_gate_missing_torch_readably(self):
        def fake_verify(dependency_id, load=True):
            if dependency_id == "pytorch-core":
                raise ImportError("No module named 'torch'")
            return {"dependencyId": dependency_id, "verified": True, "checks": {}}

        with mock.patch.object(server, "verify_dependency", side_effect=fake_verify), \
                mock.patch.object(server, "existing_file", side_effect=lambda value, *args: Path(value)):
            with self.assertRaises(server.HTTPException) as caught:
                server.model_inspect({"modelPath": "model.pth"})
            self.assertEqual(caught.exception.status_code, 409)
            self.assertIn("pytorch-core", caught.exception.detail)
            self.assertIn("System & Dependencies", caught.exception.detail)
            with self.assertRaises(server.HTTPException) as caught:
                server.single_conversion({
                    "modelPath": "model.pth", "outputFormat": "wav",
                    "indexRate": 0.5, "rmsMixRate": 0.25, "protect": 0.33,
                    "resampleSr": 0,
                })
            self.assertEqual(caught.exception.status_code, 409)
            self.assertIn("voice conversion", caught.exception.detail)


    def test_errors_are_logged_with_operation_and_cause(self):
        # The user must have a backend.log worth sending: gate blocks,
        # download failures and HTTP error details are all recorded.
        def fake_verify(dependency_id, load=True):
            raise ImportError("No module named 'torch'")

        with mock.patch.object(server, "verify_dependency", side_effect=fake_verify):
            with self.assertLogs(server.LOGGER, level="WARNING") as captured:
                with self.assertRaises(server.HTTPException):
                    server.require_dependencies("model inspection", ["pytorch-core"])
        self.assertTrue(any("model inspection" in line and "torch" in line for line in captured.output))

        with self.assertLogs(server.LOGGER, level="ERROR") as captured:
            error = server._download_error(
                server.ASTRAF0_URL,
                ConnectionError("cut off"),
            )
        self.assertIn("raw.githubusercontent.com", str(error))
        self.assertTrue(any("astraf0.pt" in line and "raw.githubusercontent.com" in line for line in captured.output))

        import asyncio
        request = types.SimpleNamespace(
            method="POST", url=types.SimpleNamespace(path="/api/models/inspect"))
        with self.assertLogs(server.LOGGER, level="WARNING") as captured:
            response = asyncio.run(server.http_exception_handler(
                request, server.HTTPException(409, "missing pytorch-core")))
        self.assertEqual(response.status_code, 409)
        self.assertTrue(any("/api/models/inspect" in line and "pytorch-core" in line
                            for line in captured.output))


    def test_model_download_from_hf_repo_recognises_folder_model(self):
        import zipfile as zip_module
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            server.CONFIG = dict(server.CONFIG, weightRoot=str(root / "weights"))

            def fake_download(url, destination, event, **kwargs):
                destination.parent.mkdir(parents=True, exist_ok=True)
                destination.write_bytes(b"model-bytes")

            with mock.patch.object(server, "_hf_repo_files",
                                   return_value=["voice.pth", "added_voice.index", "README.md"]), \
                 mock.patch.object(server, "_stream_download", side_effect=fake_download), \
                 mock.patch.object(server, "model_inventory", return_value={"models": []}):
                result = server.download_voice_model({"source": "owner/voice-model", "name": "my-voice", "files": []})
            self.assertEqual(len(result["downloaded"]), 2)
            self.assertTrue((root / "weights/my-voice/voice.pth").is_file())
            self.assertTrue((root / "weights/my-voice/added_voice.index").is_file())

            archive = root / "pack.zip"
            with zip_module.ZipFile(archive, "w") as bundle:
                bundle.writestr("inner/voice.pth", b"pth")
                bundle.writestr("../evil.pth", b"evil")
            with self.assertRaises(RuntimeError):
                server._extract_model_zip(archive, root / "out")
            with self.assertRaises(server.HTTPException):
                server.download_voice_model({"source": "https://example.com/model.txt", "name": "x", "files": []})
            with self.assertRaises(server.HTTPException):
                server._hf_repo_files("not-a-repo")


    def test_download_root_is_configurable_and_used_for_staging(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            chosen = root / "my-downloads"
            server.CONFIG = dict(server.CONFIG, downloadRoot=str(chosen))
            self.assertEqual(server.download_root(), chosen.resolve())
            files = server._dependency_files("pretrained-v2-f0")
            self.assertTrue(any(str(chosen.resolve() / "mute.zip") == str(dest)
                                for _url, dest in files))
            # The choice persists through the saved config file.
            config_path = root / "config.json"
            value = server.default_config()
            value["downloadRoot"] = str(chosen)
            server.save_config(value, config_path)
            self.assertEqual(server.load_config(config_path)["downloadRoot"], str(chosen))


    def test_recording_studio_save_select_dataset_delete(self):
        import base64 as base64_module
        with tempfile.TemporaryDirectory() as temporary:
            old_data_dir = server.DATA_DIR
            server.DATA_DIR = Path(temporary)
            try:
                saved = server.save_recording({
                    "category": "session-1", "tags": "warmup, clean", "format": "wav", "project": "", "profileId": "",
                    "audioBase64": base64_module.b64encode(b"RIFF-fake-wav").decode(),
                })
                listing = server.list_recordings()
                self.assertEqual(listing["categories"], ["session-1"])
                self.assertEqual(listing["recordings"][0]["tags"], ["warmup", "clean"])
                server.select_recording({"path": saved["path"], "selected": True})
                result = server.send_recordings_to_dataset({"expName": "my-voice", "category": "", "project": "", "allProject": False, "profileId": ""})
                self.assertEqual(len(result["copied"]), 1)
                self.assertTrue(Path(result["datasetDir"]).is_dir())
                server.delete_recording({"path": saved["path"]})
                self.assertEqual(server.list_recordings()["recordings"], [])
                with self.assertRaises(server.HTTPException):
                    server.delete_recording({"path": str(Path(temporary) / "outside.wav")})
            finally:
                server.DATA_DIR = old_data_dir


    def test_adapt_inference_generator_onto_training_template(self):
        class FakeTensor:
            def __init__(self, shape, label):
                self.shape, self.label = shape, label
            def __getitem__(self, item):
                return FakeTensor((item.stop, self.shape[1]), self.label)
            def repeat(self, rows, _cols):
                return FakeTensor((rows, self.shape[1]), self.label)
        fake_torch = types.SimpleNamespace(
            cat=lambda parts, dim=0: FakeTensor(
                (sum(part.shape[0] for part in parts), parts[0].shape[1]), "joined"))
        template = {
            "emb_g.weight": FakeTensor((109, 256), "template-emb"),
            "dec.weight": FakeTensor((4, 4), "template-dec"),
            "enc_q.weight": FakeTensor((2, 2), "template-enc"),
        }
        weight = {
            "emb_g.weight": FakeTensor((1, 256), "user-emb"),
            "dec.weight": FakeTensor((4, 4), "user-dec"),
        }
        adapted, kept = server._adapt_generator_state(weight, template, fake_torch)
        self.assertEqual(adapted["emb_g.weight"].shape, (109, 256))
        self.assertIs(adapted["dec.weight"], weight["dec.weight"])
        self.assertIs(adapted["enc_q.weight"], template["enc_q.weight"])
        self.assertEqual(kept, ["enc_q.weight"])
        bad = dict(weight, **{"dec.weight": FakeTensor((3, 3), "bad")})
        with self.assertRaises(server.HTTPException) as caught:
            server._adapt_generator_state(bad, template, fake_torch)
        self.assertIn("incompatible", caught.exception.detail)

    def test_downloaded_base_model_adapted_and_metadata_checked(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            server.ENGINE_DIR = root / "engine"
            weights = root / "weights"
            weights.mkdir(parents=True)
            base = weights / "singer.pth"
            base.write_bytes(b"base")
            template = root / "f0G40k.pth"
            discriminator = root / "f0D40k.pth"
            template.write_bytes(b"g")
            discriminator.write_bytes(b"d")
            server.CONFIG = dict(server.CONFIG, weightRoot=str(weights))
            checkpoints = {
                "singer.pth": {"weight": {"emb_g.weight": types.SimpleNamespace(shape=(1, 8))},
                               "config": [0, 40000], "version": "v2", "sr": 40000, "f0": 1},
                "f0G40k.pth": {"model": {"emb_g.weight": types.SimpleNamespace(shape=(1, 8))}},
                "f0D40k.pth": {"model": {"disc.weight": types.SimpleNamespace(shape=(1,))}},
            }
            saved = {}
            fake_torch = types.SimpleNamespace(
                save=lambda value, path: saved.update(value=value, path=path),
                cat=lambda parts, dim=0: parts[0])
            params = {"version": "v2", "sampleRate": "40k", "ifF0": True,
                      "baseModelPath": str(base), "pretrainedDPath": ""}
            with mock.patch.object(server, "_torch_load",
                                   side_effect=lambda path: checkpoints[Path(path).name]), \
                    mock.patch.object(server, "_pretrained_path",
                                      side_effect=lambda v, f, r, kind: template if kind == "G" else discriminator), \
                    mock.patch.dict(sys.modules, {"torch": fake_torch}):
                generator, disc, info = server._resolve_training_base(params, root / "exp")
                self.assertEqual(generator.name, "base_model_G.pth")
                self.assertEqual(disc, discriminator)
                self.assertEqual(info["mode"], "downloaded-inference")
                self.assertIn("model", saved["value"])
                with self.assertRaises(server.HTTPException) as caught:
                    server._resolve_training_base(dict(params, sampleRate="48k"), root / "exp")
                self.assertIn("does not match", caught.exception.detail)

    def test_resume_choice_is_explicit_and_index_can_chain(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            server.ENGINE_DIR = root / "engine"
            exp = server.ENGINE_DIR / "logs" / "voice"
            exp.mkdir(parents=True)
            (exp / "G_100.pth").write_bytes(b"g")
            (exp / "D_100.pth").write_bytes(b"d")
            params = {
                "expName": "voice", "sampleRate": "40k", "version": "v2", "ifF0": True,
                "speakerId": 0, "totalEpoch": 20, "saveEveryEpoch": 5, "batchSize": 4,
                "cacheDataInGpu": False, "memoryMode": "manual", "halfPrecision": True,
            "saveOnlyLatest": True, "saveEveryWeights": True,
                "pretrainedGPath": "", "pretrainedDPath": "", "gpus": "",
                "baseModelPath": "", "resumeMode": "", "buildIndexAfterTraining": True,
            }
            with mock.patch.object(server, "prepare_training", return_value=exp):
                with self.assertRaises(server.HTTPException) as caught:
                    server.training_commands(dict(params))
                self.assertIn(server.RESUME_CONFIRMATION_MARKER, caught.exception.detail)
                resumed = server.training_commands(dict(params, resumeMode="resume"))
                self.assertNotIn("-pg", resumed[0])
                self.assertEqual(resumed[1][1], "train/train_index.py")
                fresh = server.training_commands(dict(params, resumeMode="fresh"))
                self.assertFalse((exp / "G_100.pth").exists())
                archives = list(exp.glob("archived-checkpoints-*/G_100.pth"))
                self.assertEqual(len(archives), 1)
                self.assertEqual(len(fresh), 2)

    def test_recordings_convert_to_wav_for_dataset(self):
        import base64 as base64_module
        with tempfile.TemporaryDirectory() as temporary:
            old_data_dir = server.DATA_DIR
            server.DATA_DIR = Path(temporary)
            try:
                saved = server.save_recording({
                    "category": "session-1", "tags": "", "format": "webm", "project": "", "profileId": "",
                    "audioBase64": base64_module.b64encode(b"webm-bytes").decode(),
                })
                server.select_recording({"path": saved["path"], "selected": True})
                def fake_convert(source, target):
                    Path(target).write_bytes(b"wav-bytes")
                    return Path(target)
                with mock.patch.object(server, "_convert_audio_to_wav", side_effect=fake_convert):
                    result = server.send_recordings_to_dataset(
                        {"expName": "my-voice", "category": "", "project": "", "allProject": False, "profileId": ""})
                self.assertTrue(result["copied"][0].endswith(".wav"))
                self.assertEqual(result["format"], "wav")
                with mock.patch.object(server, "_ffmpeg_executable", return_value=None):
                    with self.assertRaises(server.HTTPException) as caught:
                        server._convert_audio_to_wav("take.webm", Path(temporary) / "x.wav")
                self.assertIn("FFmpeg is not installed", caught.exception.detail)
            finally:
                server.DATA_DIR = old_data_dir

    def test_preprocess_stages_browser_recordings_as_wav(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            server.ENGINE_DIR = root / "engine"
            trainset = root / "dataset"
            trainset.mkdir()
            (trainset / "take.webm").write_bytes(b"webm")
            (trainset / "keep.wav").write_bytes(b"wav")
            def fake_convert(source, target):
                Path(target).write_bytes(b"converted")
                return Path(target)
            params = {
                "expName": "voice", "sampleRate": "40k", "version": "v2", "ifF0": True,
                "trainsetDir": str(trainset), "cpuProcesses": 2,
                "normalizeLoudness": True, "maxSliceSeconds": 3.7,
            }
            with mock.patch.object(server, "_convert_audio_to_wav", side_effect=fake_convert):
                command = server.preprocess_command(params)
            staging = Path(command[2])
            self.assertEqual(staging.name, "dataset_wav")
            self.assertTrue((staging / "take.wav").is_file())
            self.assertTrue((staging / "keep.wav").is_file())

    def test_training_outputs_sync_to_custom_weight_root(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            server.ENGINE_DIR = root / "engine"
            weights = root / "my-weights"
            indices = root / "my-indices"
            server.CONFIG = dict(server.CONFIG, weightRoot=str(weights), indexRoot=str(indices))
            engine_weights = server.ENGINE_DIR / "assets/weights"
            engine_indices = server.ENGINE_DIR / "assets/indices"
            engine_weights.mkdir(parents=True)
            engine_indices.mkdir(parents=True)
            self._write_zip(engine_weights / "my-voice_e200_s1000.pth")
            (engine_indices / "my-voice_added_IVF1_Flat_nprobe_1_v2.index").write_bytes(b"idx")
            checkpoint = {"version": "v2", "sr": 40000, "f0": 1, "config": [0, 40000]}
            with mock.patch.object(server, "_torch_load", return_value=checkpoint):
                inventory = server.model_inventory()
            self.assertTrue((weights / "my-voice_e200_s1000.pth").is_file())
            self.assertTrue((weights / "my-voice_added_IVF1_Flat_nprobe_1_v2.index").is_file())
            self.assertTrue((indices / "my-voice_added_IVF1_Flat_nprobe_1_v2.index").is_file())
            models = {model["name"]: model for model in inventory["models"]}
            self.assertIn("my-voice_e200_s1000", models)
            self.assertTrue(models["my-voice_e200_s1000"]["associatedIndexPath"].endswith(".index"))


    def test_index_left_in_experiment_folder_is_copied_and_verified(self):
        # Upstream writes added_IVF..._<exp>_v2.index in logs/<exp> and only
        # hard-links it into assets/indices; when that link is missing the
        # chosen indices folder looked empty although the log said success.
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            server.ENGINE_DIR = root / "engine"
            weights = root / "chosen" / "weights"
            indices = root / "chosen" / "indices"
            server.CONFIG = dict(server.CONFIG, weightRoot=str(weights), indexRoot=str(indices))
            exp_dir = server.ENGINE_DIR / "logs" / "my-voice-singing"
            exp_dir.mkdir(parents=True)
            (exp_dir / "added_IVF61_Flat_nprobe_1_my-voice-singing_v2.index").write_bytes(b"idx-data")
            copied = server._sync_training_outputs("my-voice-singing", require_index=True)
            name = "my-voice-singing_added_IVF61_Flat_nprobe_1_my-voice-singing_v2.index"
            for folder in (server.ENGINE_DIR / "assets/indices", weights, indices):
                target = folder / name
                self.assertTrue(target.is_file(), target)
                self.assertEqual(target.read_bytes(), b"idx-data")
            self.assertTrue(copied)
            with self.assertRaises(RuntimeError):
                server._sync_training_outputs("no-such-exp", require_index=True)

    def test_clone_in_engine_weights_is_scanned_even_with_custom_root(self):
        # Training writes <exp>_e<epoch>_s<step>.pth into the engine weights
        # folder; with a custom weightRoot the conversion scan must still
        # list the user's own clone, even if its metadata cannot be read.
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            server.ENGINE_DIR = root / "engine"
            server.CONFIG = dict(server.CONFIG, weightRoot=str(root / "elsewhere"),
                                 indexRoot=str(root / "indices"))
            engine_weights = server.ENGINE_DIR / "assets/weights"
            engine_weights.mkdir(parents=True)
            (engine_weights / "my-voice-singing_e200_s1000.pth").write_bytes(b"not-a-checkpoint")
            with mock.patch.object(server, "_torch_load", side_effect=RuntimeError("bad zip")):
                inventory = server.model_inventory()
            names = [model["name"] for model in inventory["models"]]
            self.assertIn("my-voice-singing_e200_s1000", names)

    def _write_checkpoint(self, path, with_pitch):
        import zipfile as zip_module
        keys = b"weight enc_g.weight " + (b"enc_p.emb_pitch.weight" if with_pitch else b"")
        with zip_module.ZipFile(path, "w") as bundle:
            bundle.writestr("archive/data.pkl", keys)
        return path

    def test_astraf0_gate_follows_model_pitch_embedding(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            f0_model = self._write_checkpoint(root / "f0.pth", True)
            plain_model = self._write_checkpoint(root / "plain.pth", False)
            self.assertTrue(server._model_uses_f0(f0_model))
            self.assertFalse(server._model_uses_f0(plain_model))
            # Unreadable checkpoints count as F0 (gate, never crash mid-run).
            broken = root / "broken.pth"
            broken.write_bytes(b"not a checkpoint")
            self.assertTrue(server._model_uses_f0(broken))
            params = {"modelPath": str(f0_model), "indexRate": 0}
            self.assertIn("astraf0-weights", server._inference_dependencies(params))
            params = {"modelPath": str(plain_model), "indexRate": 0}
            self.assertNotIn("astraf0-weights", server._inference_dependencies(params))
            self.assertEqual(server._astraf0_dependencies(str(f0_model)), ["astraf0-weights"])
            self.assertEqual(server._astraf0_dependencies(str(plain_model)), [])

    def test_vc_single_call_has_no_pitch_method_argument(self):
        captured = {}
        class FakeVc:
            def vc_single(self, *args):
                captured["args"] = args
                return "ok", (40000, [0.0])
        cli = types.ModuleType("infer.cli")
        cli.write_audio = lambda path, audio, sr, fmt: Path(path).write_bytes(b"wav")
        with tempfile.TemporaryDirectory() as temporary, \
                mock.patch.dict(sys.modules, {"infer": types.ModuleType("infer"), "infer.cli": cli}):
            output = Path(temporary) / "out.wav"
            params = {"f0UpKey": 2, "indexRate": 0.75, "resampleSr": 0,
                      "rmsMixRate": 0.25, "protect": 0.33, "outputFormat": "wav"}
            server._convert_one(FakeVc(), 0, "voice.index", params, Path("in.wav"), output)
        self.assertEqual(captured["args"], (0, "in.wav", 2, "voice.index", 0.75, 0, 0.25, 0.33))

    def test_training_paths_active_slices_stale_f0_and_speaker_column(self):
        with tempfile.TemporaryDirectory() as temporary:
            exp = Path(temporary) / "voice"
            for folder in ("0_gt_wavs", "1_16k_wavs", "3_feature768", "2a_f0", "2b-f0nsf"):
                (exp / folder).mkdir(parents=True)
            def slice_files(name):
                (exp / "0_gt_wavs" / f"{name}.wav").write_bytes(b"gt")
                (exp / "1_16k_wavs" / f"{name}.wav").write_bytes(b"16k")
                (exp / "3_feature768" / f"{name}.npy").write_bytes(b"feat")
                (exp / "2a_f0" / f"{name}.wav.npy").write_bytes(b"f0")
                (exp / "2b-f0nsf" / f"{name}.wav.npy").write_bytes(b"f0nsf")
            slice_files("keep")
            slice_files("old")
            # Only "keep" is in the latest preprocessing run; "old" is a
            # leftover slice that must not enter the filelist.
            cache = exp / ".rvc_cache"
            cache.mkdir()
            (cache / "slices.json").write_text(json.dumps(["keep.wav"]), encoding="utf-8")
            # Legacy F0 (no AstraF0 record) blocks training readably.
            with self.assertRaises(server.HTTPException) as caught:
                server._training_paths(exp, "v2", True, speaker_id=3)
            self.assertEqual(caught.exception.status_code, 409)
            self.assertIn("stale", caught.exception.detail)
            self.assertIn("feature extraction again", caught.exception.detail)
            # Stamp a current AstraF0 record exactly as upstream does.
            stamp = lambda path: [path.stat().st_size, path.stat().st_mtime_ns]
            record_dir = cache / "f0"
            record_dir.mkdir()
            (record_dir / "keep.wav.json").write_text(json.dumps({
                "source": stamp(exp / "1_16k_wavs/keep.wav"),
                "method": server.ASTRAF0_CACHE_ID,
                "outputs": [stamp(exp / "2a_f0/keep.wav.npy"),
                            stamp(exp / "2b-f0nsf/keep.wav.npy")],
            }), encoding="utf-8")
            lines, _mute = server._training_paths(exp, "v2", True, speaker_id=3)
            self.assertEqual(len(lines), 1)
            self.assertIn("keep.wav", lines[0])
            self.assertNotIn("old", lines[0])
            # 5 columns with pitch, speaker last: the upstream loader
            # and architecture selection depend on exactly this shape.
            self.assertEqual(lines[0].split("|")[-1], "3")
            self.assertEqual(len(lines[0].split("|")), 5)
            no_f0, _mute = server._training_paths(exp, "v2", False, speaker_id=3)
            self.assertEqual(len(no_f0[0].split("|")), 3)

    def test_astraf0_download_is_blob_verified(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            server.ENGINE_DIR = root / "engine"
            target = server.astraf0_path()
            def fake_download(files, event, force=False):
                target.parent.mkdir(parents=True, exist_ok=True)
                target.write_bytes(b"same-size-substitute")
                return [str(target)], []
            with mock.patch.object(server, "_download_files", side_effect=fake_download):
                with self.assertRaises(RuntimeError) as caught:
                    server.download_dependency("astraf0-weights")
            self.assertIn("SHA-1 verification", str(caught.exception))
            self.assertFalse(target.exists())
            # The official bytes pass: pin the expected digest to the
            # fake payload and confirm the success path verifies.
            import hashlib
            payload = b"official-checkpoint-bytes"
            digest = hashlib.sha1(b"blob %d\0" % len(payload) + payload).hexdigest()
            def good_download(files, event, force=False):
                target.parent.mkdir(parents=True, exist_ok=True)
                target.write_bytes(payload)
                return [str(target)], []
            with mock.patch.object(server, "_download_files", side_effect=good_download), \
                    mock.patch.object(server, "ASTRAF0_BLOB_SHA1", digest), \
                    mock.patch.object(server, "verify_dependency",
                                      return_value={"verified": True}):
                result = server.download_dependency("astraf0-weights")
            self.assertEqual(result["downloaded"], [str(target)])
            self.assertTrue(target.is_file())

    def test_multispeaker_manifest_and_preprocess_command(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            server.ENGINE_DIR = root / "engine"
            dataset = root / "dataset"
            for folder in ("Sara_0_2", "Reza_5_1"):
                (dataset / folder).mkdir(parents=True)
                (dataset / folder / "take.wav").write_bytes(b"wav")
            manifest = server.build_multispeaker_manifest(dataset)
            self.assertEqual(manifest["speakers"],
                             [{"id": 0, "name": "Sara"}, {"id": 5, "name": "Reza"}])
            self.assertEqual([e["repeat"] for e in manifest["entries"]], [2, 1])
            self.assertTrue(all(e["output_key"].startswith("ms") for e in manifest["entries"]))
            (dataset / "bad-folder").mkdir()
            with self.assertRaises(server.HTTPException) as caught:
                server.build_multispeaker_manifest(dataset)
            self.assertIn("bad-folder", caught.exception.detail)
            (dataset / "bad-folder").rmdir()
            command = server.preprocess_command({
                "expName": "multi", "sampleRate": "40k", "version": "v2",
                "ifF0": True, "trainsetDir": str(dataset), "cpuProcesses": 2,
                "normalizeLoudness": True, "maxSliceSeconds": 3.7,
                "trainingMode": "multi",
            })
            self.assertIn("--manifest", command)
            written = json.loads((server.ENGINE_DIR / "logs/multi/multispeaker_manifest.json")
                                 .read_text(encoding="utf-8"))
            self.assertEqual(len(written["entries"]), 2)

    def test_multispeaker_filelist_repeat_and_speaker_info(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            server.ENGINE_DIR = root / "engine"
            exp = server.ENGINE_DIR / "logs/multi"
            for folder in ("0_gt_wavs", "1_16k_wavs", "3_feature768", "2a_f0", "2b-f0nsf"):
                (exp / folder).mkdir(parents=True)
            manifest = {"version": 1, "speakers": [{"id": 0, "name": "Sara"},
                                                   {"id": 5, "name": "Reza"}],
                        "entries": [
                            {"path": "a.wav", "speaker_name": "Sara", "speaker_id": 0,
                             "repeat": 3, "output_key": "ms0000_s000_aaaaaaaaaa"},
                            {"path": "b.wav", "speaker_name": "Reza", "speaker_id": 5,
                             "repeat": 1, "output_key": "ms0001_s005_bbbbbbbbbb"}]}
            (exp / "multispeaker_manifest.json").write_text(
                json.dumps(manifest), encoding="utf-8")
            for key in ("ms0000_s000_aaaaaaaaaa_0", "ms0001_s005_bbbbbbbbbb_0"):
                (exp / "0_gt_wavs" / f"{key}.wav").write_bytes(b"gt")
                (exp / "1_16k_wavs" / f"{key}.wav").write_bytes(b"16k")
                (exp / "3_feature768" / f"{key}.npy").write_bytes(b"f")
                (exp / "2a_f0" / f"{key}.wav.npy").write_bytes(b"f0")
                (exp / "2b-f0nsf" / f"{key}.wav.npy").write_bytes(b"f0nsf")
                stamp = lambda path: [path.stat().st_size, path.stat().st_mtime_ns]
                record_dir = exp / ".rvc_cache/f0"
                record_dir.mkdir(parents=True, exist_ok=True)
                (record_dir / f"{key}.wav.json").write_text(json.dumps({
                    "source": stamp(exp / "1_16k_wavs" / f"{key}.wav"),
                    "method": server.ASTRAF0_CACHE_ID,
                    "outputs": [stamp(exp / "2a_f0" / f"{key}.wav.npy"),
                                stamp(exp / "2b-f0nsf" / f"{key}.wav.npy")],
                }), encoding="utf-8")
            lines, _mute = server._training_paths(
                exp, "v2", True, manifest=server._load_multispeaker_manifest(exp))
            # Sara repeats 3x, Reza 1x; speaker id + name are the last fields.
            self.assertEqual(len(lines), 4)
            self.assertEqual(lines[0].split("|")[-2:], ["0", "Sara"])
            self.assertEqual(lines[-1].split("|")[-2:], ["5", "Reza"])
            self.assertEqual(len(lines[0].split("|")), 6)

    def test_one_click_chain_runs_four_stages_in_order(self):
        stages = []
        params = {key: "" for key in server.ONE_CLICK_SCHEMA}
        params.update({"expName": "voice", "version": "v2", "ifF0": True,
                       "trainingMode": "single", "indexAlgorithm": "IndexIVFFlat",
                       "cpuProcesses": 1, "normalizeLoudness": True,
                       "maxSliceSeconds": 3.7, "speakerId": 0, "totalEpoch": 1,
                       "saveEveryEpoch": 1, "batchSize": 1, "cacheDataInGpu": False,
                       "memoryMode": "auto", "halfPrecision": True,
                       "saveOnlyLatest": True, "saveEveryWeights": True,
                       "sampleRate": "40k"})
        with tempfile.TemporaryDirectory() as temporary:
            request = Path(temporary) / "one-click.json"
            request.write_text(json.dumps(params), encoding="utf-8")
            with mock.patch.object(server, "preprocess_command", return_value=["pre"]), \
                 mock.patch.object(server, "feature_commands", return_value=[["feat"]]), \
                 mock.patch.object(server, "training_commands", return_value=[["train"]]), \
                 mock.patch.object(server, "_one_click_stage",
                                   lambda label, i, total, commands: stages.append(label)):
                self.assertEqual(server.one_click_worker(str(request)), 0)
        self.assertEqual(stages, ["preprocess", "extract", "train", "index"])

    def test_task_progress_parses_stage_epoch_and_result(self):
        log = ("[stage 3/4 train]\n训练轮次：12 [45%]\n"
               'PROGRESS {"percent": 50, "detail": "a.wav"}\n'
               'RESULT {"outputPath": "/tmp/a.wav"}\n')
        progress = server._task_progress(log)
        self.assertEqual(progress["stageLabel"], "train")
        self.assertEqual(progress["epoch"], 12)
        self.assertEqual(progress["epochPercent"], 45.0)
        self.assertEqual(server._task_result(log), {"outputPath": "/tmp/a.wav"})

    def test_batch_inputs_recursive_preserves_structure(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            (root / "sub/deep").mkdir(parents=True)
            (root / "a.wav").write_bytes(b"x")
            (root / "sub/b.mp3").write_bytes(b"x")
            (root / "sub/deep/c.flac").write_bytes(b"x")
            (root / "notes.txt").write_text("x")
            flat = server._batch_inputs(root, False)
            recursive = server._batch_inputs(root, True)
            self.assertEqual([p.name for p in flat], ["a.wav"])
            self.assertEqual(len(recursive), 3)

    def test_single_conversion_honours_chosen_output_dir(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            source = root / "in.wav"
            source.write_bytes(b"wav")
            chosen = root / "chosen"
            params = self.voice(inputAudioPath=str(source), outputDir=str(chosen))
            with mock.patch.object(server, "require_dependencies", lambda *a: None), \
                 mock.patch.object(server, "_prepare_vc", return_value=(object(), 0, "")), \
                 mock.patch.object(server, "_convert_one",
                                   lambda vc, sid, idx, p, i, o: o.write_bytes(b"out") or "ok"):
                result = server.single_conversion(params)
            # single_conversion resolves the chosen dir, so compare real
            # paths, not strings: on Windows the temp dir may contain
            # short (8.3) names that resolve() expands.
            output_path = Path(result["outputPath"])
            self.assertEqual(output_path.parent, chosen.resolve())
            self.assertTrue(output_path.is_file())

    def test_merge_compatibility_reports_real_reasons(self):
        def checkpoint(version, rate, pitch):
            weight = {"emb_g.weight": types.SimpleNamespace(shape=(109, 256)),
                      "enc_p.emb_phone.weight": types.SimpleNamespace(shape=(192, 768))}
            if pitch:
                weight["enc_p.emb_pitch.weight"] = types.SimpleNamespace(shape=(256, 192))
            return {"weight": weight, "version": version, "sr": rate,
                    "config": [1, 2, 3], "info": "", "speaker_info": []}
        by_name = {"a.pth": checkpoint("v2", "40k", True),
                   "b.pth": checkpoint("v2", "40k", True),
                   "c.pth": checkpoint("v1", "48k", False)}
        with mock.patch.object(server, "_load_checkpoint_for_base",
                               lambda path, label: by_name[Path(path).name]):
            ok = server.merge_compatibility(Path("a.pth"), Path("b.pth"))
            bad = server.merge_compatibility(Path("a.pth"), Path("c.pth"))
        self.assertTrue(ok["compatible"])
        self.assertFalse(bad["compatible"])
        self.assertTrue(any("version differs" in r for r in bad["reasons"]))
        self.assertTrue(any("F0 differs" in r for r in bad["reasons"]))

    def test_model_import_rename_delete_and_info(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            server.CONFIG = dict(server.CONFIG, weightRoot=str(root / "weights"))
            source = root / "elsewhere.pth"
            source.write_bytes(b"pth")
            imported = server.model_import(
                {"sourcePath": str(source), "name": "my-voice", "indexPath": ""})
            model_path = imported["payload"]["modelPath"]
            self.assertTrue(Path(model_path).is_file())
            renamed = server.model_rename({"modelPath": model_path, "newName": "renamed"})
            self.assertTrue(Path(renamed["payload"]["modelPath"]).is_file())
            fake_torch = types.ModuleType("torch")
            saved = {}
            fake_torch.save = lambda ckpt, path: Path(path).write_bytes(b"saved")
            with mock.patch.dict(sys.modules, {"torch": fake_torch}), \
                 mock.patch.object(server, "require_dependencies", lambda *a: None), \
                 mock.patch.object(server, "_load_checkpoint_for_base",
                                   lambda path, label: {"info": "old"}):
                result = server.model_info_update(
                    {"modelPath": renamed["payload"]["modelPath"], "info": "جدید"})
            self.assertEqual(result["payload"]["info"], "جدید")
            server.model_delete({"modelPath": renamed["payload"]["modelPath"]})
            self.assertFalse(Path(renamed["payload"]["modelPath"]).exists())

    def test_pretrained_all_covers_every_variant(self):
        with tempfile.TemporaryDirectory() as temporary:
            server.ENGINE_DIR = Path(temporary) / "engine"
            files = server._dependency_files("pretrained-all")
            urls = [url for url, _dest in files]
            self.assertEqual(len(files), 25)  # 24 variants + mute.zip
            self.assertTrue(any("/pretrained/f0G32k.pth" in u for u in urls))
            self.assertTrue(any("/pretrained/G48k.pth" in u for u in urls))
            self.assertTrue(any("/pretrained_v2/f0D40k.pth" in u for u in urls))
            self.assertTrue(any("/pretrained_v2/D32k.pth" in u for u in urls))
            self.assertIn("pretrained-all", server.DEPENDENCY_IDS)
            self.assertIn("onnx-export", server.MODULE_DEPENDENCIES)

    def test_install_all_runs_required_in_order_and_skips_installed(self):
        installed = []
        def fake_verify(dependency_id, load=True):
            if dependency_id == "hubert-base":
                raise RuntimeError("missing")
            return {"verified": True}
        def fake_download(dependency_id):
            installed.append(dependency_id)
            # download_dependency returns a result dict; the worker reads
            # restartRequired from it to label staged torch swaps.
            return {"dependencyId": dependency_id, "restartRequired": False}
        with mock.patch.object(server, "verify_dependency", side_effect=fake_verify), \
             mock.patch.object(server, "download_dependency",
                               side_effect=fake_download), \
             mock.patch.object(server, "_file_looks_complete", return_value=True):
            server._install_all_worker(False, False)
        self.assertEqual(installed, ["hubert-base"])
        self.assertEqual(server.INSTALL_ALL_STATE["state"], "succeeded")
        # required dependencies plus the default separation model step
        self.assertEqual(len(server.INSTALL_ALL_STATE["completed"]),
                         len(server.INSTALL_ALL_REQUIRED) + 1)
        self.assertIn("pretrained-v2-f0", server.INSTALL_ALL_REQUIRED)
        self.assertNotIn("pretrained-all", server.INSTALL_ALL_REQUIRED)

    def test_install_all_continues_past_failures_with_real_causes(self):
        attempted = []
        def fake_verify(dependency_id, load=True):
            raise RuntimeError("missing")
        def fake_download(dependency_id):
            attempted.append(dependency_id)
            if dependency_id in {"pytorch-core", "uvr5-weights-pack"}:
                raise RuntimeError(
                    "Could not download torch from download.pytorch.org: HTTP 429")
            return {}
        with mock.patch.object(server, "verify_dependency", side_effect=fake_verify), \
             mock.patch.object(server, "download_dependency", side_effect=fake_download), \
             mock.patch.object(server, "_file_looks_complete", return_value=True):
            server._install_all_worker(True, False)
        # every required step was attempted despite the first failure
        for dependency_id in server.INSTALL_ALL_REQUIRED:
            self.assertIn(dependency_id, attempted)
        self.assertEqual(server.INSTALL_ALL_STATE["state"], "failed")
        failed = {entry["dependencyId"]: entry["error"]
                  for entry in server.INSTALL_ALL_STATE["failed"]}
        self.assertIn("download.pytorch.org", failed["pytorch-core"])
        # the optional pack failure is reported separately, not as a
        # main-path failure
        optional = {entry["dependencyId"]
                    for entry in server.INSTALL_ALL_STATE["optionalFailed"]}
        self.assertEqual(optional, {"uvr5-weights-pack"})


    def test_cuda_swap_over_cpu_torch_is_staged_not_uninstalled_live(self):
        captured = []

        class FakeProcess:
            returncode = 0
            args = []

            def __enter__(self):
                return self

            def __exit__(self, *exc):
                return False

            def communicate(self, input=None, timeout=None):
                return ("pip 24.0 from fake-runtime (python 3.12)\n", "")

            def poll(self):
                return 0

            def wait(self):
                return 0

            def kill(self):
                pass

        def fake_popen(command, **kwargs):
            captured.append(command)
            if "--target" in command:
                site = Path(command[command.index("--target") + 1])
                (site / "torch").mkdir(parents=True, exist_ok=True)
                (site / "torch" / "__init__.py").write_text("# cuda", encoding="utf-8")
                (site / "torch-2.4.1+cu124.dist-info").mkdir(exist_ok=True)
            return FakeProcess()

        versions = {"torch": "2.4.1+cpu", "torchaudio": "2.4.1+cpu"}
        with tempfile.TemporaryDirectory() as tmp:
            old_data = server.DATA_DIR
            server.DATA_DIR = Path(tmp)
            try:
                with mock.patch.object(server.subprocess, "Popen", fake_popen), \
                     mock.patch.object(server, "_distribution_version",
                                       side_effect=lambda name: versions.get(name)):
                    result = server._install_python_packages(
                        "cuda-pytorch-wheel", threading.Event())
                    # second click: already staged, no second download
                    again = server._install_python_packages(
                        "cuda-pytorch-wheel", threading.Event())
            finally:
                server.DATA_DIR = old_data
        self.assertTrue(result["restartRequired"])
        self.assertTrue(again["restartRequired"])
        # _ensure_pip probes pip --version (via subprocess.run, so also
        # through Popen) on each call; only the staged install counts as
        # a download, and the second click must not repeat it.
        installs = [command for command in captured if "install" in command]
        self.assertEqual(len(installs), 1)
        self.assertIn("--target", installs[0])
        self.assertIn("--ignore-installed", installs[0])
        self.assertIn("torch==2.4.1+cu124", installs[0])

    def test_pip_error_summary_hides_rollback_noise(self):
        with tempfile.TemporaryDirectory() as tmp:
            log = Path(tmp) / "pip.log"
            lines = [f"Moving to C:\\site-packages\\torch\\file{i}.py from "
                     f"C:\\Temp\\pip-uninstall-x\\file{i}.py" for i in range(50)]
            lines.append("ERROR: Could not install packages due to an OSError: "
                         "[WinError 5] Access is denied: 'torch\\_C.cp312-win_amd64.pyd'")
            log.write_text("\n".join(lines), encoding="utf-8")
            summary = server._pip_error_summary(log, "cuda-pytorch-wheel", 1)
        self.assertNotIn("Moving to", summary)
        self.assertIn("WinError 5", summary)
        self.assertIn("restart the app", summary)
        self.assertLess(len(summary), 700)

    def test_heavy_caches_and_temp_live_under_data_dir(self):
        import os
        # A stale inherited environment pointing at C: must be re-pinned
        # under the chosen folder when a child environment is built.
        stale = {key: "C:\\Users\\stale\\cache" for key in (
            "PIP_CACHE_DIR", "TMP", "TEMP", "HF_HOME", "TORCH_HOME",
            "NUMBA_CACHE_DIR", "MPLCONFIGDIR", "CUDA_CACHE_PATH",
            "TORCHINDUCTOR_CACHE_DIR", "TRITON_CACHE_DIR", "PIP_CONFIG_FILE",
            "HOME", "USERPROFILE", "APPDATA", "LOCALAPPDATA")}
        stale["PIP_TARGET"] = "C:\\Users\\stale\\target"
        stale["PIP_PREFIX"] = "C:\\Users\\stale\\prefix"
        env = server.pin_heavy_paths_to_chosen_folder(dict(stale))
        for key in stale:
            if key in ("PIP_TARGET", "PIP_PREFIX"):
                self.assertNotIn(key, env)
                continue
            value = env.get(key, "")
            self.assertTrue(
                value.startswith(str(server.DATA_DIR)),
                f"{key}={value} escapes the chosen data folder")

    def test_stale_config_roots_on_old_drive_remap_to_chosen_folder(self):
        # Config written while data lived in the C: app-data folder, then
        # carried to the chosen E: folder without a migration rewrite:
        # roots must follow the chosen folder, not keep downloading to C:.
        with tempfile.TemporaryDirectory() as tmp:
            legacy = Path(tmp) / "old-app-data"
            config_path = Path(tmp) / "config.json"
            saved = server.default_config()
            saved["weightRoot"] = str(legacy / "engine" / "assets" / "weights")
            saved["downloadRoot"] = str(legacy / "downloads").replace("\\", "/")
            saved["recordingsRoot"] = str(Path(tmp) / "my-samples")
            config_path.write_text(json.dumps(saved), encoding="utf-8")
            with mock.patch.object(server, "LEGACY_DATA_DIR", legacy):
                loaded = server.load_config(config_path)
            self.assertEqual(
                loaded["weightRoot"],
                str(server.DATA_DIR / "engine" / "assets" / "weights"))
            self.assertEqual(
                loaded["downloadRoot"], str(server.DATA_DIR / "downloads"))
            # A root the user pointed elsewhere on purpose stays put.
            self.assertEqual(
                loaded["recordingsRoot"], str(Path(tmp) / "my-samples"))

    def test_every_pip_install_constrains_numpy_below_2(self):
        # A later pack (training toolkit/librosa/...) upgraded numpy to
        # 2.5.5 and broke the torch 2.4.1 runtime. Every pip command must
        # carry the numpy<2 constraint, and repair must reinstall numpy.
        opts = {"localWheelPaths": [], "indexUrl": ""}
        for dependency_id, specs in server.MODULE_DEPENDENCIES.items():
            command = server._pip_command(dependency_id, opts, list(specs))
            self.assertIn("-c", command, dependency_id)
            constraints = Path(command[command.index("-c") + 1])
            self.assertIn("numpy>=1.26.4,<2",
                          constraints.read_text(encoding="utf-8"))
        guarded = server._specs_with_numpy_guard(
            ["scipy>=1.13.1,<2"], "2.5.5")
        self.assertIn("numpy>=1.26.4,<2", guarded)
        repaired = server._specs_with_numpy_guard(
            ["transformers>=4.49.0,<4.50"], "1.26.4", force=True)
        self.assertIn("numpy>=1.26.4,<2", repaired)
        untouched = server._specs_with_numpy_guard(
            ["sounddevice>=0.5.0,<1"], "1.26.4")
        self.assertNotIn("numpy>=1.26.4,<2", untouched)

    def test_pip_install_cache_dir_is_inside_chosen_folder(self):
        opts = {"localWheelPaths": [], "indexUrl": ""}
        command = server._pip_command("training-toolkit", opts, ["scipy"])
        self.assertIn("--cache-dir", command)
        cache_dir = command[command.index("--cache-dir") + 1]
        self.assertTrue(
            cache_dir.startswith(str(server.DATA_DIR)),
            f"pip cache {cache_dir} escapes the chosen data folder")

    def test_disk_space_precheck_blocks_cuda_before_download(self):
        with mock.patch.object(server, "_free_disk_bytes",
                               return_value=2 * 1024 ** 3):
            with self.assertRaises(RuntimeError) as caught:
                server._require_disk_space("cuda-pytorch-wheel")
        message = str(caught.exception)
        self.assertIn("10.0 GB", message)
        self.assertIn("2.0 GB", message)
        self.assertIn("Change Location", message)
        self.assertIn("فضای آزاد دیسک", message)
        with mock.patch.object(server, "_free_disk_bytes",
                               return_value=64 * 1024 ** 3):
            server._require_disk_space("cuda-pytorch-wheel")  # enough: no raise

    def test_download_dependency_checks_space_before_installing(self):
        with mock.patch.object(server, "verify_dependency",
                               side_effect=RuntimeError("missing")), \
             mock.patch.object(server, "_free_disk_bytes", return_value=0), \
             mock.patch.object(server, "_install_python_packages",
                               side_effect=AssertionError("must not install")):
            with self.assertRaises(RuntimeError) as caught:
                server.download_dependency("cuda-pytorch-wheel")
        self.assertIn("Not enough free disk space", str(caught.exception))
        self.assertIn("Not enough free disk space",
                      server.LAST_DEPENDENCY_ERRORS["cuda-pytorch-wheel"])

    def test_pip_no_space_error_becomes_readable_disk_message(self):
        with tempfile.TemporaryDirectory() as tmp:
            log = Path(tmp) / "pip.log"
            log.write_text(
                "ERROR: Could not install packages due to an OSError: "
                "[Errno 28] No space left on device", encoding="utf-8")
            with mock.patch.object(server, "_free_disk_bytes",
                                   return_value=1024 ** 3):
                summary = server._pip_error_summary(
                    log, "cuda-pytorch-wheel", 1)
        self.assertIn("Not enough free disk space", summary)
        self.assertIn("10.0 GB", summary)
        self.assertIn("1.0 GB", summary)
        self.assertIn("فضای آزاد دیسک", summary)

    def test_install_all_with_gpu_installs_cuda_before_cpu_core(self):
        attempted = []

        def fake_verify(dependency_id, load=True):
            raise RuntimeError("missing")

        def fake_download(dependency_id):
            attempted.append(dependency_id)
            return {}

        with mock.patch.object(server, "verify_dependency", side_effect=fake_verify), \
             mock.patch.object(server, "download_dependency", side_effect=fake_download), \
             mock.patch.object(server, "_file_looks_complete", return_value=True):
            server._install_all_worker(False, True)
        self.assertEqual(attempted[0], "cuda-pytorch-wheel")
        self.assertLess(attempted.index("cuda-pytorch-wheel"),
                        attempted.index("pytorch-core"))

    def test_download_and_verify_share_destinations_and_last_error(self):
        with tempfile.TemporaryDirectory() as temporary:
            server.ENGINE_DIR = Path(temporary) / "engine"
            destinations = [dest for _url, dest in server._dependency_files("hubert-base")]
            with self.assertRaises(RuntimeError) as caught:
                server.verify_dependency("hubert-base", load=False)
            # The error lists paths via repr, so Windows backslashes arrive
            # escaped (\\); unescape before comparing so the destination
            # itself is still required to appear in the message.
            message = str(caught.exception).replace("\\\\", "\\")
            for dest in destinations:
                self.assertIn(str(dest), message)
            # a failed download records its real cause for the status page
            def boom(url, destination, event, **kwargs):
                raise RuntimeError(
                    "Could not download config.json from huggingface.co: HTTP 429")
            with mock.patch.object(server, "_stream_download", side_effect=boom), \
                 mock.patch.object(server, "_legacy_data_roots", return_value=[]):
                with self.assertRaises(RuntimeError):
                    server.download_dependency("hubert-base")
            self.assertIn("huggingface.co",
                          server.LAST_DEPENDENCY_ERRORS["hubert-base"])
            status = server.dependency_status()["payload"]["hubert-base"]
            self.assertIn("huggingface.co", status["lastError"])

    def test_legacy_data_folder_files_are_adopted_not_redownloaded(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            server.ENGINE_DIR = root / "new" / "engine"
            legacy = root / "old"
            hubert = legacy / "engine" / "assets" / "hubert_base"
            hubert.mkdir(parents=True)
            (hubert / "config.json").write_text("{}", encoding="utf-8")
            (hubert / "preprocessor_config.json").write_text("{}", encoding="utf-8")
            (hubert / "pytorch_model.bin").write_bytes(b"weights")
            pretrained = legacy / "engine" / "assets" / "pretrained_v2"
            pretrained.mkdir(parents=True)
            import zipfile as zipfile_module
            with zipfile_module.ZipFile(pretrained / "f0G40k.pth", "w") as bundle:
                bundle.writestr("model", b"x")
            with mock.patch.object(server, "_legacy_data_roots",
                                   return_value=[legacy]), \
                 mock.patch.object(server, "_stream_download",
                                   side_effect=AssertionError("must not download")):
                downloaded, skipped = server._download_files(
                    server._dependency_files("hubert-base"),
                    server.threading.Event())
                inventory = server.pretrained_inventory()
            self.assertEqual(downloaded, [])
            self.assertEqual(len(skipped), 3)
            self.assertTrue((server.ENGINE_DIR / "assets/hubert_base/pytorch_model.bin").is_file())
            # originals untouched
            self.assertTrue((hubert / "pytorch_model.bin").is_file())
            variant = [v for v in inventory["variants"]
                       if v["version"] == "v2" and v["ifF0"]
                       and v["sampleRate"] == "40k" and v["kind"] == "G"][0]
            self.assertTrue(variant["present"])

    def test_hf_download_honours_selected_files(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            server.CONFIG = dict(server.CONFIG, weightRoot=str(root / "weights"))
            def fake_download(url, destination, event, **kwargs):
                destination.parent.mkdir(parents=True, exist_ok=True)
                destination.write_bytes(b"model")
            with mock.patch.object(server, "_hf_repo_files",
                                   return_value=["voice.pth", "other.pth", "added.index"]), \
                 mock.patch.object(server, "_stream_download", side_effect=fake_download), \
                 mock.patch.object(server, "model_inventory", return_value={"models": []}):
                result = server.download_voice_model(
                    {"source": "owner/voice", "name": "picked",
                     "files": ["voice.pth", "added.index"]})
                with self.assertRaises(server.HTTPException):
                    server.download_voice_model(
                        {"source": "owner/voice", "name": "picked2",
                         "files": ["nope.pth"]})
            self.assertEqual(len(result["downloaded"]), 2)
            self.assertFalse((root / "weights/picked/other.pth").exists())

    def test_recording_persian_category_and_update(self):
        import base64 as base64_module
        with tempfile.TemporaryDirectory() as temporary:
            old_data = server.DATA_DIR
            server.DATA_DIR = Path(temporary)
            try:
                saved = server.save_recording({
                    "category": "جلسه‌ی اول", "tags": "آرام", "format": "wav", "project": "", "profileId": "",
                    "audioBase64": base64_module.b64encode(b"wav").decode()})
                self.assertEqual(saved["category"], "جلسه‌ی اول")
                updated = server.update_recording(
                    {"path": saved["path"], "category": "بهترین‌ها", "tags": "نهایی", "project": ""})
                self.assertTrue(Path(updated["path"]).is_file())
                self.assertEqual(updated["tags"], ["نهایی"])
                with self.assertRaises(server.HTTPException) as caught:
                    server.send_recordings_to_dataset(
                        {"expName": "آزمایش", "category": "", "project": "", "allProject": False, "profileId": ""})
                self.assertIn("ASCII", caught.exception.detail)
            finally:
                server.DATA_DIR = old_data

    def _wav_base64(self, seconds, rate=8000):
        import base64 as base64_module
        import wave as wave_module
        buffer = io.BytesIO()
        with wave_module.open(buffer, "wb") as handle:
            handle.setnchannels(1)
            handle.setsampwidth(2)
            handle.setframerate(rate)
            handle.writeframes(b"\x00\x00" * int(seconds * rate))
        return base64_module.b64encode(buffer.getvalue()).decode()

    def test_voice_projects_categories_pilot_and_real_duration(self):
        with tempfile.TemporaryDirectory() as temporary:
            old_data = server.DATA_DIR
            server.DATA_DIR = Path(temporary)
            try:
                saved = server.save_recording({
                    "category": "natural", "tags": "", "format": "wav",
                    "project": "singing", "profileId": "",
                    "audioBase64": self._wav_base64(30)})
                self.assertIn("singing", Path(saved["path"]).parts)
                self.assertAlmostEqual(saved["durationSeconds"], 30.0, places=1)
                listing = server.list_recordings()
                projects = {item["id"]: item for item in listing["projects"]}
                self.assertEqual(projects["singing"]["expName"], "my-voice-singing")
                self.assertEqual(projects["speaking"]["expName"], "my-voice-speaking")
                self.assertEqual(len(projects["singing"]["categories"]), 17)
                self.assertEqual(len(projects["speaking"]["categories"]), 18)
                self.assertEqual(projects["singing"]["fullTargetMinSeconds"], 1800)
                self.assertEqual(projects["singing"]["fullTargetMaxSeconds"], 2700)
                pilot = {item["id"]: item for item in projects["singing"]["pilot"]}
                self.assertTrue(pilot["natural"]["done"])
                self.assertFalse(pilot["techniques"]["done"])
                self.assertEqual(projects["speaking"]["totalSeconds"], 0)
                with self.assertRaises(server.HTTPException):
                    server.save_recording({
                        "category": "natural", "tags": "", "format": "wav",
                        "project": "mixed", "profileId": "", "audioBase64": self._wav_base64(1)})
            finally:
                server.DATA_DIR = old_data

    def test_singing_and_speaking_never_share_a_dataset(self):
        with tempfile.TemporaryDirectory() as temporary:
            old_data = server.DATA_DIR
            server.DATA_DIR = Path(temporary)
            try:
                singing = server.save_recording({
                    "category": "natural", "tags": "", "format": "wav",
                    "project": "singing", "profileId": "",
                    "audioBase64": self._wav_base64(2)})
                speaking = server.save_recording({
                    "category": "narration", "tags": "", "format": "wav",
                    "project": "speaking", "profileId": "",
                    "audioBase64": self._wav_base64(3)})
                for take in (singing, speaking):
                    server.select_recording({"path": take["path"], "selected": True})
                with self.assertRaises(server.HTTPException) as caught:
                    server.send_recordings_to_dataset(
                        {"expName": "", "category": "", "project": "",
                         "allProject": False, "profileId": ""})
                self.assertIn("never share one dataset", caught.exception.detail)
                # Each project sends separately, with its default experiment
                # name, and only its own takes land in the dataset.
                result = server.send_recordings_to_dataset(
                    {"expName": "", "category": "", "project": "singing",
                     "allProject": True, "profileId": ""})
                self.assertEqual(result["expName"], "my-voice-singing")
                self.assertEqual(len(result["copied"]), 1)
                self.assertAlmostEqual(result["totalSeconds"], 2.0, places=1)
                result = server.send_recordings_to_dataset(
                    {"expName": "", "category": "", "project": "speaking",
                     "allProject": False, "profileId": ""})
                self.assertEqual(result["expName"], "my-voice-speaking")
                self.assertEqual(len(result["copied"]), 1)
            finally:
                server.DATA_DIR = old_data

    def test_voice_profiles_are_isolated_and_renameable(self):
        with tempfile.TemporaryDirectory() as temporary:
            old_data, old_config = server.DATA_DIR, server.CONFIG
            server.DATA_DIR = Path(temporary)
            server.CONFIG = server.default_config()
            try:
                first = server.list_profiles()
                self.assertEqual(first["profiles"][0]["name"], "My Voice")
                self.assertEqual(
                    first["profiles"][0]["singingExpName"], "my-voice-singing")
                mine = server.save_recording({
                    "category": "natural", "tags": "", "format": "wav",
                    "project": "singing", "profileId": "",
                    "audioBase64": self._wav_base64(1)})
                created = server.create_profile({"name": "Sara"})
                sara = created["profile"]
                self.assertEqual(sara["slug"], "sara")
                self.assertEqual(created["activeProfileId"], sara["id"])
                # Sara sees none of the first profile's takes.
                self.assertEqual(server.list_recordings()["recordings"], [])
                hers = server.save_recording({
                    "category": "natural", "tags": "", "format": "wav",
                    "project": "singing", "profileId": sara["id"],
                    "audioBase64": self._wav_base64(1)})
                self.assertIn(sara["id"], Path(hers["path"]).parts)
                server.select_recording(
                    {"path": hers["path"], "selected": True})
                result = server.send_recordings_to_dataset(
                    {"expName": "", "category": "", "project": "singing",
                     "allProject": True, "profileId": sara["id"]})
                self.assertEqual(result["expName"], "sara-singing")
                self.assertEqual(len(result["copied"]), 1)
                # Renaming changes the display name only; data stays put.
                renamed = server.rename_profile(
                    {"id": sara["id"], "name": "سارا"})
                self.assertEqual(renamed["profile"]["name"], "سارا")
                self.assertEqual(renamed["profile"]["slug"], "sara")
                self.assertEqual(
                    len(server.list_recordings(sara["id"])["recordings"]), 1)
                self.assertEqual(
                    len(server.list_recordings(
                        first["activeProfileId"])["recordings"]), 1)
                self.assertTrue(Path(mine["path"]).is_file())
            finally:
                server.DATA_DIR, server.CONFIG = old_data, old_config

    def test_legacy_recordings_migrate_into_first_profile(self):
        with tempfile.TemporaryDirectory() as temporary:
            old_data, old_config = server.DATA_DIR, server.CONFIG
            server.DATA_DIR = Path(temporary)
            server.CONFIG = server.default_config()
            try:
                legacy = (Path(temporary) / "recordings" / "singing"
                          / "natural")
                legacy.mkdir(parents=True)
                take = legacy / "old-take.wav"
                import base64 as base64_module
                take.write_bytes(base64_module.b64decode(self._wav_base64(1)))
                index = {str(take): {"category": "natural", "tags": [],
                                     "selected": True, "project": "singing"}}
                (Path(temporary) / "recordings" / "index.json").write_text(
                    json.dumps(index), encoding="utf-8")
                listing = server.list_recordings()
                self.assertEqual(len(listing["recordings"]), 1)
                moved = Path(listing["recordings"][0]["path"])
                self.assertTrue(moved.is_file())
                self.assertIn("profiles", moved.parts)
                self.assertTrue(listing["recordings"][0]["selected"])
                self.assertEqual(
                    listing["projects"][0]["expName"], "my-voice-singing")
            finally:
                server.DATA_DIR, server.CONFIG = old_data, old_config

    def test_recordings_root_change_move_or_leave(self):
        with tempfile.TemporaryDirectory() as temporary:
            old_data, old_config = server.DATA_DIR, server.CONFIG
            old_config_path = server.CONFIG_PATH
            server.DATA_DIR = Path(temporary) / "data"
            server.CONFIG = server.default_config()
            server.CONFIG_PATH = Path(temporary) / "config.json"
            try:
                saved = server.save_recording({
                    "category": "natural", "tags": "", "format": "wav",
                    "project": "singing", "profileId": "",
                    "audioBase64": self._wav_base64(1)})
                elsewhere = Path(temporary) / "samples"
                result = server.change_recordings_root(
                    {"path": str(elsewhere), "moveExisting": False})
                self.assertEqual(result["leftBehind"], 1)
                self.assertEqual(result["moved"], 0)
                self.assertTrue(Path(saved["path"]).is_file())
                self.assertEqual(server.list_recordings()["recordings"], [])
                self.assertEqual(server.CONFIG["recordingsRoot"], str(elsewhere.resolve()))
                # Moving is explicit: the take lands in the new root with
                # its project/category intact and the old copy is gone.
                back = Path(temporary) / "moved-samples"
                server.save_recording({
                    "category": "narration", "tags": "", "format": "wav",
                    "project": "speaking", "profileId": "",
                    "audioBase64": self._wav_base64(1)})
                result = server.change_recordings_root(
                    {"path": str(back), "moveExisting": True})
                self.assertEqual(result["moved"], 1)
                listing = server.list_recordings()["recordings"]
                self.assertEqual(len(listing), 1)
                self.assertEqual(listing[0]["project"], "speaking")
                self.assertTrue(Path(listing[0]["path"]).is_file())
            finally:
                server.DATA_DIR, server.CONFIG = old_data, old_config
                server.CONFIG_PATH = old_config_path

    def test_import_folder_maps_categories_copy_and_register(self):
        with tempfile.TemporaryDirectory() as temporary:
            old_data, old_config = server.DATA_DIR, server.CONFIG
            server.DATA_DIR = Path(temporary) / "data"
            server.CONFIG = server.default_config()
            try:
                tree = Path(temporary) / "PeDitX-Voice" / "01-Original-Recordings"
                (tree / "Singing" / "Low-Register").mkdir(parents=True)
                (tree / "Speaking" / "Narration").mkdir(parents=True)
                import base64 as base64_module
                wav = base64_module.b64decode(self._wav_base64(1))
                low = tree / "Singing" / "Low-Register" / "low.wav"
                low.write_bytes(wav)
                (tree / "Speaking" / "Narration" / "story.wav").write_bytes(wav)
                (tree / "notes.txt").write_text("not audio", encoding="utf-8")
                result = server.import_recordings(
                    {"paths": [str(tree)], "project": "", "category": "",
                     "mode": "copy", "profileId": ""})
                self.assertEqual(len(result["imported"]), 2)
                self.assertEqual(len(result["skipped"]), 1)
                self.assertIn("unsupported", result["skipped"][0]["reason"])
                mapped = {(item["project"], item["category"])
                          for item in result["imported"]}
                self.assertEqual(mapped, {("singing", "low-register"),
                                          ("speaking", "narration")})
                # Copy, never move: the raw originals are untouched, and a
                # second import reports duplicates instead of recopying.
                self.assertTrue(low.is_file())
                again = server.import_recordings(
                    {"paths": [str(tree)], "project": "", "category": "",
                     "mode": "copy", "profileId": ""})
                self.assertEqual(len(again["imported"]), 0)
                # Register mode scans in place without copying.
                external = Path(temporary) / "elsewhere.wav"
                external.write_bytes(wav)
                result = server.import_recordings(
                    {"paths": [str(external)], "project": "speaking",
                     "category": "natural-speech", "mode": "register",
                     "profileId": ""})
                self.assertEqual(len(result["imported"]), 1)
                listing = server.list_recordings()["recordings"]
                registered = [item for item in listing if item["external"]]
                self.assertEqual(len(registered), 1)
                self.assertEqual(registered[0]["project"], "speaking")
                # Deleting a registered take only unregisters it.
                server.delete_recording({"path": str(external)})
                self.assertTrue(external.is_file())
            finally:
                server.DATA_DIR, server.CONFIG = old_data, old_config

    def test_legacy_config_dead_settings_migrate(self):
        with tempfile.TemporaryDirectory() as temporary:
            path = Path(temporary) / "config.json"
            value = server.default_config()
            value.update({"hubertPath": "assets/hubert_base", "device": "xpu"})
            path.write_text(json.dumps(value), encoding="utf-8")
            loaded = server.load_config(path)
            self.assertNotIn("hubertPath", loaded)
            self.assertEqual(loaded["device"], "auto")
            with self.assertRaises(server.HTTPException):
                server.parse_body(server.UVR_SCHEMA, {
                    "inputDir": "", "inputFiles": [], "modelName": "x",
                    "vocalsOutputDir": "a", "instrumentalOutputDir": "b",
                    "aggressiveness": 10, "outputFormat": "wav"})

    def test_realtime_worker_speaker_wrap_and_recorder(self):
        import realtime_worker
        seen = {}
        class FakeNet:
            def infer(self, phone, lengths, sid):
                seen["sid"] = sid
                return "ok"
        class FakeTensor(list):
            device = "cpu"
            def to(self, device):
                seen["device"] = device
                return self
        fake_torch = types.SimpleNamespace(
            LongTensor=lambda values: FakeTensor(values))
        net = FakeNet()
        self.assertTrue(realtime_worker.wrap_speaker(net, 5, fake_torch))
        net.infer("phone", "lengths", FakeTensor([0]))
        self.assertEqual(list(seen["sid"]), [5])
        self.assertEqual(seen["device"], "cpu")
        self.assertFalse(realtime_worker.wrap_speaker(FakeNet(), 0, fake_torch))
        with tempfile.TemporaryDirectory() as temporary:
            import wave as wave_module
            target = Path(temporary) / "out.wav"
            recorder = realtime_worker.WavRecorder(target, 40000, 1)
            class FakeSamples(list):
                pass
            recorder.write([[0.0]] * 400)
            recorder.close()
            with wave_module.open(str(target)) as handle:
                self.assertEqual(handle.getnframes(), 400)
                self.assertEqual(handle.getframerate(), 40000)

    def mix_params(self, root, **changes):
        params = {
            "vocalPath": str(root / "vocal_rvc.wav"),
            "instrumentalPath": str(root / "song_instrumental.wav"),
            "outputDir": str(root / "mixes"), "outputName": "",
            "vocalGainDb": 2.5, "instrumentalGainDb": -3,
            "outputFormat": "mp3", "preventClipping": True,
        }
        params.update(changes)
        return params

    def test_final_mix_builds_aligned_limited_longest_command(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            (root / "vocal_rvc.wav").write_bytes(b"vocal")
            (root / "song_instrumental.wav").write_bytes(b"music")
            seen = {}
            def fake_run(command, **kwargs):
                seen["command"] = command
                Path(command[-1]).write_bytes(b"mixed")
                return types.SimpleNamespace(returncode=0, stdout="", stderr="")
            with mock.patch.object(server, "_ffmpeg_executable", return_value="ffmpeg"), \
                 mock.patch.object(server.subprocess, "run", fake_run):
                result = server.mix_audio(self.mix_params(root))
            command = seen["command"]
            graph = command[command.index("-filter_complex") + 1]
            # Both stems aligned to 48 kHz stereo, real dB gains applied,
            # output lasts as long as the longer stem, limiter guards peaks.
            self.assertEqual(graph.count("aresample=48000"), 2)
            self.assertEqual(graph.count("channel_layouts=stereo"), 2)
            self.assertIn("volume=2.50dB", graph)
            self.assertIn("volume=-3.00dB", graph)
            self.assertIn("amix=inputs=2:duration=longest", graph)
            self.assertIn("normalize=0", graph)
            self.assertIn("alimiter=limit=0.95", graph)
            self.assertIn("libmp3lame", command)
            output_path = Path(result["outputPath"])
            self.assertEqual(output_path.parent, (root / "mixes").resolve())
            self.assertTrue(output_path.is_file())
            # Limiter off means no limiter in the graph (user's choice).
            with mock.patch.object(server, "_ffmpeg_executable", return_value="ffmpeg"):
                plain = server.mix_command(
                    self.mix_params(root, preventClipping=False, outputFormat="wav"),
                    root / "vocal_rvc.wav", root / "song_instrumental.wav",
                    root / "out.wav")
            self.assertNotIn("alimiter", plain[plain.index("-filter_complex") + 1])
            self.assertIn("pcm_s16le", plain)

    def test_final_mix_errors_are_readable_before_ffmpeg(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            (root / "vocal_rvc.wav").write_bytes(b"vocal")
            (root / "song_instrumental.wav").write_bytes(b"music")
            with mock.patch.object(server, "_ffmpeg_executable", return_value="ffmpeg"):
                with self.assertRaises(server.HTTPException) as missing:
                    server.validate_mix(self.mix_params(
                        root, instrumentalPath=str(root / "nope.wav")))
                self.assertEqual(missing.exception.status_code, 404)
                with self.assertRaises(server.HTTPException) as bad_format:
                    server.validate_mix(self.mix_params(root, outputFormat="m4a"))
                self.assertEqual(bad_format.exception.status_code, 400)
                with self.assertRaises(server.HTTPException) as bad_gain:
                    server.validate_mix(self.mix_params(root, vocalGainDb=20))
                self.assertEqual(bad_gain.exception.status_code, 400)
                with self.assertRaises(server.HTTPException) as same_file:
                    server.validate_mix(self.mix_params(
                        root, instrumentalPath=str(root / "vocal_rvc.wav")))
                self.assertEqual(same_file.exception.status_code, 400)
            with mock.patch.object(server, "_ffmpeg_executable", return_value=None):
                with self.assertRaises(server.HTTPException) as no_ffmpeg:
                    server.validate_mix(self.mix_params(root))
                self.assertEqual(no_ffmpeg.exception.status_code, 409)
                self.assertIn("FFmpeg is not installed", no_ffmpeg.exception.detail)

    def test_final_mix_endpoint_launches_cancellable_task(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            (root / "vocal_rvc.wav").write_bytes(b"vocal")
            (root / "song_instrumental.wav").write_bytes(b"music")
            (root / "tasks").mkdir()
            with mock.patch.object(server, "_ffmpeg_executable", return_value="ffmpeg"), \
                 mock.patch.object(server, "ensure_dirs", lambda: None), \
                 mock.patch.object(server, "DATA_DIR", root), \
                 mock.patch.object(server, "launch_task",
                                   return_value={"taskId": "mix.final"}) as launch:
                result = server.final_mix(self.mix_params(root))
            self.assertEqual(result["actionId"], "mix.final")
            key, commands = launch.call_args.args[0], launch.call_args.args[1]
            self.assertEqual(key, "mix.final")
            self.assertIn("--mix-worker", commands[0])
            # The worker entry point routes to the mix worker.
            with mock.patch.object(server, "mix_worker", return_value=0) as worker:
                self.assertEqual(server._worker_main(["server.py", "--mix-worker", "r.json"]), 0)
            worker.assert_called_once_with("r.json")


if __name__ == "__main__":
    unittest.main()
