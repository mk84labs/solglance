import json
import os
import socket
import sys
import threading
import unittest
import urllib.error
import urllib.request
from types import SimpleNamespace

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import solglance.server as server_module
from solglance.server import make_server


class StubService:
    def __init__(self, public):
        self.cfg = SimpleNamespace(plan="public", public=public)
        self.weather_calls = []
        self.place_calls = []
        self.fav_calls = []
        self.fresh_calls = []

    def weather(self, lang="en", place=None):
        self.weather_calls.append(place)
        return {"ok": True, "place": place or {"name": "London"}, "temp_c": 10}

    def set_place(self, body, keep=True):
        self.place_calls.append(keep)
        return {"ok": True, "place": {"name": body.get("name")}}

    def favorites(self, ids):
        self.fav_calls.append(ids)
        return {"ok": True, "coins": [{"id": x} for x in ids.split(",") if x]}

    def wallet_value(self, address, fresh=False):
        self.fresh_calls.append(fresh)
        return {"ok": True, "address": address}

    def search(self, q):
        return {"ok": True, "query": q}


class HostedTests(unittest.TestCase):
    def start(self, public):
        stub = StubService(public)
        srv = make_server(stub, 0)
        port = srv.server_address[1]
        thread = threading.Thread(target=srv.serve_forever, daemon=True)
        thread.start()
        self.addCleanup(srv.server_close)
        self.addCleanup(srv.shutdown)
        return stub, f"http://127.0.0.1:{port}"

    def call(self, base, path, method="GET", body=None, cookie=None, origin=None):
        data = json.dumps(body).encode() if body is not None else None
        request = urllib.request.Request(base + path, data=data, method=method)
        request.add_header("content-type", "application/json")
        if cookie:
            request.add_header("Cookie", cookie)
        if origin:
            request.add_header("Origin", origin)
        try:
            with urllib.request.urlopen(request, timeout=10) as response:
                return response.status, json.loads(response.read().decode()), response.headers
        except urllib.error.HTTPError as exc:
            return exc.code, json.loads(exc.read().decode() or "{}"), exc.headers

    def test_link_is_disabled_when_hosted(self):
        _, base = self.start(public=True)
        status, payload, _ = self.call(base, "/api/link")
        self.assertEqual(status, 404)
        status, payload, _ = self.call(base, "/api/link", "POST", {"address": "x"})
        self.assertEqual(status, 404)

    def test_link_still_works_on_the_desktop(self):
        _, base = self.start(public=False)
        address = "H8BgJgae6qhMtf7BM2JtddywSQt11WdxHHxkGLNX5hss"
        status, _, _ = self.call(base, "/api/link", "POST", {"address": address})
        self.assertEqual(status, 200)
        status, payload, _ = self.call(base, "/api/link")
        self.assertEqual(payload.get("address"), address)

    def test_a_visitor_sets_their_own_place(self):
        stub, base = self.start(public=True)
        status, _, headers = self.call(base, "/api/weather")
        cookie = headers.get("Set-Cookie", "").split(";")[0]
        self.assertTrue(cookie.startswith("solglance_sid="))
        body = {"name": "Berlin", "lat": 52.5, "lon": 13.4}
        status, _, _ = self.call(base, "/api/place", "POST", body, cookie=cookie)
        self.assertEqual(status, 200)
        self.assertEqual(stub.place_calls, [False])
        self.call(base, "/api/weather", cookie=cookie)
        self.assertEqual(stub.weather_calls[-1]["name"], "Berlin")
        # A different visitor is not affected.
        self.call(base, "/api/weather")
        self.assertIsNone(stub.weather_calls[-1])

    def test_desktop_place_is_written_to_disk(self):
        stub, base = self.start(public=False)
        body = {"name": "Berlin", "lat": 52.5, "lon": 13.4}
        self.call(base, "/api/place", "POST", body)
        self.assertEqual(stub.place_calls, [True])

    def test_watches_from_two_visitors_are_kept_apart(self):
        stub, base = self.start(public=True)
        _, _, h1 = self.call(base, "/api/favs?ids=bitcoin")
        c1 = h1.get("Set-Cookie", "").split(";")[0]
        _, _, h2 = self.call(base, "/api/favs?ids=bonk")
        c2 = h2.get("Set-Cookie", "").split(";")[0]
        self.assertNotEqual(c1, c2)
        _, payload, _ = self.call(base, "/api/watch?ids=solana", cookie=c1)
        self.assertEqual(payload["watch"], 1)

    def test_the_api_is_rate_limited_when_hosted(self):
        _, base = self.start(public=True)
        original = server_module.API_BURST
        server_module.API_BURST = 3
        self.addCleanup(setattr, server_module, "API_BURST", original)
        codes = [self.call(base, "/api/health")[0] for _ in range(5)]
        self.assertEqual(codes[:3], [200, 200, 200])
        self.assertEqual(codes[3], 429)

    def test_costly_endpoints_get_a_stricter_bucket(self):
        _, base = self.start(public=True)
        original = server_module.EXPENSIVE_BURST
        server_module.EXPENSIVE_BURST = 2
        self.addCleanup(setattr, server_module, "EXPENSIVE_BURST", original)
        codes = [self.call(base, "/api/search?q=btc")[0] for _ in range(3)]
        self.assertEqual(codes, [200, 200, 429])
        # The cheaper endpoints still have their own, larger allowance.
        self.assertEqual(self.call(base, "/api/health")[0], 200)

    def test_the_costly_endpoint_list_matches_the_documented_set(self):
        expected = {
            "/api/wallet",
            "/api/wallet-replay",
            "/api/daydream",
            "/api/tokencheck",
            "/api/search",
            "/api/coin",
            "/api/places",
        }
        self.assertEqual(set(server_module.EXPENSIVE_PATHS), expected)

    def test_the_desktop_is_not_rate_limited(self):
        _, base = self.start(public=False)
        codes = [self.call(base, "/api/health")[0] for _ in range(150)]
        self.assertTrue(all(code == 200 for code in codes))

    def raw(self, base, request: bytes) -> bytes:
        host, port = base.replace("http://", "").split(":")
        with socket.create_connection((host, int(port)), timeout=5) as sock:
            sock.sendall(request)
            chunks = []
            while True:
                chunk = sock.recv(4096)
                if not chunk:
                    break
                chunks.append(chunk)
        return b"".join(chunks)

    def test_a_post_without_content_length_is_refused(self):
        _, base = self.start(public=False)
        reply = self.raw(
            base,
            b"POST /api/place HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n",
        )
        self.assertIn(b" 400 ", reply.split(b"\r\n", 1)[0])

    def test_a_post_with_a_bad_content_length_is_refused(self):
        _, base = self.start(public=False)
        for header in (b"Content-Length: -1", b"Content-Length: abc", b"Content-Length: 20001"):
            reply = self.raw(
                base,
                b"POST /api/place HTTP/1.1\r\nHost: x\r\nConnection: close\r\n"
                + header
                + b"\r\n\r\n",
            )
            expected = b" 413 " if header.endswith(b"20001") else b" 400 "
            self.assertIn(expected, reply.split(b"\r\n", 1)[0], header)

    def test_security_headers_and_no_python_version(self):
        _, base = self.start(public=False)
        _, _, headers = self.call(base, "/api/health")
        self.assertEqual(headers.get("X-Content-Type-Options"), "nosniff")
        self.assertEqual(headers.get("X-Frame-Options"), "DENY")
        self.assertEqual(headers.get("Referrer-Policy"), "no-referrer")
        self.assertEqual(headers.get("Server"), "SolGlance")

    def test_stream_is_204_when_disabled(self):
        _, base = self.start(public=False)
        request = urllib.request.Request(base + "/api/stream")
        with urllib.request.urlopen(request, timeout=5) as response:
            self.assertEqual(response.status, 204)
            self.assertEqual(response.read(), b"")

    def test_fresh_is_ignored_on_the_hosted_demo(self):
        stub, base = self.start(public=True)
        self.call(base, "/api/wallet?address=x&fresh=1")
        self.assertEqual(stub.fresh_calls, [False])

    def test_fresh_is_honoured_on_the_desktop(self):
        stub, base = self.start(public=False)
        self.call(base, "/api/wallet?address=x&fresh=1")
        self.assertEqual(stub.fresh_calls, [True])

    def test_a_cross_site_post_is_refused(self):
        _, base = self.start(public=False)
        status, payload, _ = self.call(
            base, "/api/place", "POST", {"name": "x"}, origin="https://evil.example"
        )
        self.assertEqual(status, 403)
        self.assertEqual(payload.get("error"), "origin")


if __name__ == "__main__":
    unittest.main()
