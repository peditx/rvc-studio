import sys
import types
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

# server imports FastAPI at module load; the builder installs the adapter
# requirements, but keep this test runnable without them like test_server.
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

import server


class TorchRuntimeTests(unittest.TestCase):
    def test_missing_torch_is_not_supported(self):
        # CI has no torch installed: absence must read as unsupported,
        # not as a supported runtime.
        with mock.patch.dict(sys.modules, {"torch": None}):
            self.assertFalse(server.torch_import_version_is_supported())

    def test_supported_and_unsupported_versions(self):
        self.assertTrue(server.torch_import_version_is_supported("2.4.1+cpu"))
        self.assertTrue(server.torch_import_version_is_supported("2.4.1+cu124"))
        self.assertFalse(server.torch_import_version_is_supported("2.5.0"))
        self.assertFalse(server.torch_import_version_is_supported(""))


if __name__ == "__main__":
    unittest.main()
