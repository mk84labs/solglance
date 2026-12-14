"""Token logo proxy: strict URL validation and a local disk-backed cache."""

import json
import sys
import tempfile
import threading
import unittest
import urllib.error
import urllib.request
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
from types import SimpleNamespace
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from solglance import logos
from solglance.cache import FileCache
from solglance.server import make_server

GOOD = "https://coin-images.coingecko.com/coins/images/1/large/bitcoin.png"
ASSETS = "https://assets.coingecko.com/coins/images/1/large/bitcoin.png"
MAX_BYTES = 512 * 1024


class StubService:
    def __init__(self, root):
        self.cfg = SimpleNamespace(public=False)
        self.cache = FileCache(root)


class _RedirectHandler(BaseHTTPRequestHandler):
    def do_GET(self):  # noqa: N802
        self.send_response(302)
        self.send_header("Location", "https://evil.example/x.png")
        self.send_header("Content-Length", "0")
        self.end_headers()

    def log_message(self, fmt: str, *args) -> None:
        pass


class LogoCacheTests(unittest.TestCase):
    def start(self, service):
        server = make_server(service, 0)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        return "http://127.0.0.1:%d" % server.server_address[1]

    def call(self, base, path):
        request = urllib.request.Request(base + path)
        try:
            with urllib.request.urlopen(request, timeout=10) as response:
                return response.status, response.read(), response.headers
        except urllib.error.HTTPError as exc:
            return exc.code, exc.read(), exc.headers

    def test_missing_u_is_400(self):
        with tempfile.TemporaryDirectory() as tmp:
            base = self.start(StubService(Path(tmp)))
            status, body, _ = self.call(base, "/api/logo")
            self.assertEqual(status, 400)
            self.assertEqual(json.loads(body.decode("utf-8")), {"ok": False, "error": "bad_logo_url"})

    def test_bad_urls_are_400_and_never_fetch(self):
        bad = (
            "http://coin-images.coingecko.com/coins/images/1/large/bitcoin.png",
            "https://evil.example/bitcoin.png",
            "https://coin-images.coingecko.com.evil.example/bitcoin.png",
            "https://coin-images.coingecko.com:443/coins/images/1/large/bitcoin.png",
            "https://evil.example@coin-images.coingecko.com/coins/images/1/large/bitcoin.png",
            "https://coin-images.coingecko.com@evil.example/bitcoin.png",
            "ftp://coin-images.coingecko.com/bitcoin.png",
            "",
        )
        with tempfile.TemporaryDirectory() as tmp:
            base = self.start(StubService(Path(tmp)))
            with mock.patch("solglance.logos.fetch_logo") as fetch:
                for url in bad:
                    status, _, _ = self.call(base, "/api/logo?u=" + urllib.request.quote(url))
                    self.assertEqual(status, 400, url)
                fetch.assert_not_called()

    def test_miss_fetches_and_disk_hit_does_not_refetch(self):
        with tempfile.TemporaryDirectory() as tmp:
            base = self.start(StubService(Path(tmp)))
            png = b"\x89PNG\r\n\x1a\nfake"
            with mock.patch(
                "solglance.logos.fetch_logo", return_value=(png, "image/png")
            ) as fetch:
                status, body, headers = self.call(base, "/api/logo?u=" + urllib.request.quote(GOOD))
                self.assertEqual(status, 200)
                self.assertEqual(body, png)
                self.assertEqual(headers.get("Content-Type"), "image/png")
                self.assertEqual(headers.get("Cache-Control"), "public, max-age=604800")
                self.assertEqual(headers.get("Content-Length"), str(len(png)))
                self.assertEqual(fetch.call_count, 1)

                # A second request is served from disk, with no network call.
                status, body, _ = self.call(base, "/api/logo?u=" + urllib.request.quote(GOOD))
                self.assertEqual(status, 200)
                self.assertEqual(body, png)
                self.assertEqual(fetch.call_count, 1)

    def test_assets_host_is_allowed_and_cached_separately(self):
        with tempfile.TemporaryDirectory() as tmp:
            base = self.start(StubService(Path(tmp)))
            with mock.patch(
                "solglance.logos.fetch_logo", return_value=(b"jpg", "image/jpeg")
            ) as fetch:
                status, body, headers = self.call(base, "/api/logo?u=" + urllib.request.quote(ASSETS))
                self.assertEqual(status, 200)
                self.assertEqual(body, b"jpg")
                self.assertEqual(headers.get("Content-Type"), "image/jpeg")
                self.assertEqual(fetch.call_count, 1)

    def test_cache_files_are_written_under_the_logos_dir(self):
        from solglance.logos import key_for

        with tempfile.TemporaryDirectory() as tmp:
            service = StubService(Path(tmp))
            base = self.start(service)
            with mock.patch("solglance.logos.fetch_logo", return_value=(b"png", "image/png")):
                self.call(base, "/api/logo?u=" + urllib.request.quote(GOOD))
            key = key_for(GOOD)
            logos_dir = Path(tmp) / "logos"
            self.assertTrue((logos_dir / (key + ".bin")).is_file())
            self.assertEqual((logos_dir / (key + ".bin")).read_bytes(), b"png")
            self.assertEqual((logos_dir / (key + ".ct")).read_text(encoding="utf-8"), "image/png")

    def test_second_request_served_from_disk_while_offline(self):
        with tempfile.TemporaryDirectory() as tmp:
            base = self.start(StubService(Path(tmp)))
            png = b"\x89PNG\r\n\x1a\nfake"
            with mock.patch(
                "solglance.logos.fetch_logo", return_value=(png, "image/png")
            ) as fetch:
                status, body, _ = self.call(base, "/api/logo?u=" + urllib.request.quote(GOOD))
                self.assertEqual(status, 200)
                self.assertEqual(body, png)
                self.assertEqual(fetch.call_count, 1)

            def offline(url):
                raise urllib.error.URLError("offline")

            # The upstream is now down, but the cached copy must still be served.
            with mock.patch("solglance.logos.fetch_logo", side_effect=offline):
                status, body, _ = self.call(base, "/api/logo?u=" + urllib.request.quote(GOOD))
            self.assertEqual(status, 200)
            self.assertEqual(body, png)

    def test_non_image_content_type_rejected_and_not_cached(self):
        with tempfile.TemporaryDirectory() as tmp:
            service = StubService(Path(tmp))
            base = self.start(service)
            key = logos.key_for(GOOD)
            with mock.patch(
                "solglance.logos.fetch_logo", return_value=(b"<html>oops</html>", "text/html")
            ):
                status, body, _ = self.call(base, "/api/logo?u=" + urllib.request.quote(GOOD))
            self.assertEqual(status, 502)
            self.assertEqual(json.loads(body.decode("utf-8")), {"ok": False, "error": "logo_fetch_failed"})
            self.assertFalse((Path(tmp) / "logos" / (key + ".bin")).exists())

            # Nothing was cached, so a healthy retry fetches again.
            with mock.patch(
                "solglance.logos.fetch_logo", return_value=(b"png", "image/png")
            ) as fetch:
                status, body, _ = self.call(base, "/api/logo?u=" + urllib.request.quote(GOOD))
                self.assertEqual(status, 200)
                self.assertEqual(body, b"png")
                self.assertEqual(fetch.call_count, 1)

    def test_oversized_payload_rejected_and_not_cached(self):
        with tempfile.TemporaryDirectory() as tmp:
            service = StubService(Path(tmp))
            base = self.start(service)
            key = logos.key_for(GOOD)
            big = b"x" * (MAX_BYTES + 1)
            with mock.patch(
                "solglance.logos.fetch_logo", return_value=(big, "image/png")
            ):
                status, body, _ = self.call(base, "/api/logo?u=" + urllib.request.quote(GOOD))
            self.assertEqual(status, 502)
            self.assertEqual(json.loads(body.decode("utf-8")), {"ok": False, "error": "logo_fetch_failed"})
            self.assertFalse((Path(tmp) / "logos" / (key + ".bin")).exists())

    def test_upstream_404_maps_to_404(self):
        with tempfile.TemporaryDirectory() as tmp:
            base = self.start(StubService(Path(tmp)))
            with mock.patch("solglance.logos.fetch_logo", side_effect=logos.LogoNotFound()):
                status, body, _ = self.call(base, "/api/logo?u=" + urllib.request.quote(GOOD))
            self.assertEqual(status, 404)
            self.assertEqual(json.loads(body.decode("utf-8")), {"ok": False, "error": "logo_not_found"})

    def test_redirect_to_non_whitelisted_host_rejected(self):
        server = HTTPServer(("127.0.0.1", 0), _RedirectHandler)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        self.addCleanup(server.shutdown)
        self.addCleanup(server.server_close)
        url = "http://127.0.0.1:%d/logo.png" % server.server_address[1]
        with self.assertRaises(logos.LogoUnavailable):
            logos.fetch_logo(url)

    def test_cached_non_image_content_type_is_ignored(self):
        # A stale entry whose stored content type is not image/* must not be served.
        with tempfile.TemporaryDirectory() as tmp:
            service = StubService(Path(tmp))
            store = logos.LogoStore(service.cache.root)
            key = logos.key_for(GOOD)
            store.save(key, b"png", "text/html")
            base = self.start(service)
            with mock.patch(
                "solglance.logos.fetch_logo", return_value=(b"png", "image/png")
            ) as fetch:
                status, body, _ = self.call(base, "/api/logo?u=" + urllib.request.quote(GOOD))
            self.assertEqual(status, 200)
            self.assertEqual(body, b"png")
            self.assertEqual(fetch.call_count, 1)


if __name__ == "__main__":
    unittest.main()
