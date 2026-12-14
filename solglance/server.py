"""Local-only HTTP server. The CoinGecko key never reaches the page."""

from __future__ import annotations

import json
import logging
import queue
import secrets
import threading
import time
from collections import deque
from datetime import datetime, timedelta
from decimal import Decimal, InvalidOperation, ROUND_CEILING
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse

from solglance import logos
from solglance.coingecko import take_stale, take_stale_info
from solglance.errors import UpstreamError
from solglance.logic import is_solana_address, looks_like_secret
from solglance.service import Service

log = logging.getLogger("solglance")

WEB = Path(__file__).resolve().parent.parent / "web"
MIME = {
    ".html": "text/html; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".webp": "image/webp",
    ".ico": "image/x-icon",
    ".woff2": "font/woff2",
    ".txt": "text/plain; charset=utf-8",
}


API_BURST = 120  # requests per window, public mode only
API_WINDOW = 60.0
# Each of these costs several upstream calls, so one client gets a smaller bucket.
EXPENSIVE_PATHS = frozenset(
    {
        "/api/wallet",
        "/api/wallet-replay",
        "/api/daydream",
        "/api/tokencheck",
        "/api/search",
        "/api/coin",
        "/api/places",
    }
)
EXPENSIVE_BURST = 10
FUND_PER_HOUR = 6  # per client address
FUND_HOUR_SOL = Decimal("1.5")
FUND_PER_DAY = 25  # whole server
FUND_DAY_SOL = Decimal("4")
FUND_MAX_SOL = Decimal("0.25")
FUND_FEE_SOL = Decimal("0.001")
FUND_PENDING_TTL = 120.0
MAX_SSE = 64  # concurrent live-price streams per server
MAX_BODY = 20_000


class _FundLimit(Exception):
    def __init__(self, retry_after: int):
        self.retry_after = max(60, int(retry_after))


class AppServer(ThreadingHTTPServer):
    def __init__(self, address, handler, service: Service, stream=None):
        super().__init__(address, handler)
        self.service = service
        self.stream = stream
        self.public = bool(getattr(service.cfg, "public", False))
        self.fav_watch: set[str] = set()
        self.wallet_watch: set[str] = set()
        # A wallet connected in the system browser hands its public address back to the
        # widget through here. Local loopback only, and it is cleared when read.
        self.link: dict | None = None
        # Hosted mode: one visitor must not see or change another's choices.
        self.places: dict[str, dict] = {}
        self.fav_by_sid: dict[str, set[str]] = {}
        self.wallet_by_sid: dict[str, set[str]] = {}
        self.hits: dict[str, deque] = {}
        self.expensive_hits: dict[str, deque] = {}
        self.fund_spends: list[dict] = []  # counted: ip, sol, at, day, signature, ticket
        self.fund_pending: dict[str, dict] = {}  # ticket -> the reservation, while the send is in flight
        self.fund_lock = threading.Lock()
        self._stream_lock = threading.Lock()
        self._stream_count = 0

    @staticmethod
    def _within(store: dict, key: str, limit: int, now: float) -> bool:
        """Sliding one-minute window per key. A miss does not count."""
        if len(store) > 5000:
            for old in list(store)[:1000]:
                store.pop(old, None)
        window = store.setdefault(key, deque())
        while window and now - window[0] > API_WINDOW:
            window.popleft()
        if len(window) >= limit:
            return False
        window.append(now)
        return True

    def allow(self, client: str, path: str, now: float) -> bool:
        if path in EXPENSIVE_PATHS and not self._within(self.expensive_hits, client, EXPENSIVE_BURST, now):
            return False
        return self._within(self.hits, client, API_BURST, now)

    def remember(self, store: dict, key: str, value) -> None:
        """Small bounded store: a public card must not grow without limit."""
        store[key] = value
        while len(store) > 5000:
            store.pop(next(iter(store)))

    def update_watch(self) -> None:
        if self.stream is None:
            return
        if self.public:
            watch = {"solana"}
            for group in (self.fav_by_sid, self.wallet_by_sid):
                for ids in group.values():
                    watch |= ids
            self.stream.set_watch(watch)
            return
        self.stream.set_watch(self.fav_watch | self.wallet_watch | {"solana"})

    def open_stream(self) -> bool:
        with self._stream_lock:
            if self._stream_count >= MAX_SSE:
                return False
            self._stream_count += 1
            return True

    def close_stream(self) -> None:
        with self._stream_lock:
            self._stream_count = max(0, self._stream_count - 1)


class Handler(BaseHTTPRequestHandler):
    server: AppServer
    # Keep the Python version out of the Server header.
    server_version = "SolGlance"
    sys_version = ""
    # A stalled client must not hold a request thread forever.
    timeout = 30

    def version_string(self) -> str:
        return self.server_version

    def log_message(self, fmt: str, *args) -> None:
        log.info("%s", fmt % args)

    def _sid(self) -> str:
        cookie = self.headers.get("Cookie") or ""
        for part in cookie.split(";"):
            bit = part.strip()
            if bit.startswith("solglance_sid="):
                return bit[len("solglance_sid="):][:40]
        return ""

    def _ensure_sid(self) -> str:
        sid = self._sid()
        if sid:
            return sid
        sid = secrets.token_hex(12)
        cookie = f"solglance_sid={sid}; Path=/; HttpOnly; SameSite=Lax"
        if self._is_https():
            cookie += "; Secure"
        self._set_cookie = cookie
        return sid

    def _is_https(self) -> bool:
        proto = (self.headers.get("X-Forwarded-Proto") or "").split(",")[0].strip().lower()
        return proto == "https"

    def _client(self) -> str:
        # Behind a proxy, trust the last X-Forwarded-For hop (Caddy appends the
        # address it saw) before X-Real-IP; never the first, client-supplied hop.
        hops = [part.strip() for part in (self.headers.get("X-Forwarded-For") or "").split(",") if part.strip()]
        if hops:
            return hops[-1]
        real = (self.headers.get("X-Real-IP") or "").strip()
        if real:
            return real
        return self.client_address[0] if self.client_address else ""

    def _limited(self, path: str = "") -> bool:
        """A hosted card shares one upstream quota; the desktop never limits itself."""
        if not self.server.public:
            return False
        return not self.server.allow(self._client(), path, time.monotonic())

    def do_GET(self) -> None:  # noqa: N802
        parsed = urlparse(self.path)
        self._set_cookie = ""
        if parsed.path.startswith("/api/"):
            if self._limited(parsed.path):
                self._send(429, {"ok": False, "error": "rate_limit", "retry_after": 60})
                return
            take_stale()
            self._api_get(parsed.path, parse_qs(parsed.query))
            return
        self._static(parsed.path)

    def do_POST(self) -> None:  # noqa: N802
        parsed = urlparse(self.path)
        self._set_cookie = ""
        if self._limited(parsed.path):
            self._send(429, {"ok": False, "error": "rate_limit", "retry_after": 60})
            return
        take_stale()
        raw_length = self.headers.get("Content-Length")
        if raw_length is None or raw_length.strip() == "":
            self._send(400, {"ok": False, "error": "bad_request"})
            return
        try:
            length = int(raw_length.strip())
        except ValueError:
            self._send(400, {"ok": False, "error": "bad_request"})
            return
        if length < 0:
            self._send(400, {"ok": False, "error": "bad_request"})
            return
        if length > MAX_BODY:
            self._send(413, {"ok": False, "error": "bad_request"})
            return
        raw = self.rfile.read(length) if length else b"{}"
        try:
            body = json.loads(raw.decode("utf-8"))
        except json.JSONDecodeError:
            self._send(400, {"ok": False, "error": "bad_request"})
            return
        if not isinstance(body, dict):
            self._send(400, {"ok": False, "error": "bad_request"})
            return
        self._api_post(parsed.path, body)

    def _api_get(self, path: str, query: dict) -> None:
        service = self.server.service
        # Hosted visitors share one Pro key; never let fresh=1 skip the cache there.
        fresh = (query.get("fresh") or ["0"])[0] == "1" and not self.server.public
        if path == "/api/stream":
            self._stream()
            return
        if path == "/api/logo":
            self._logo(query)
            return
        try:
            if path == "/api/health":
                payload = {
                    "ok": True,
                    "plan": service.cfg.plan,
                    "wc_project_id": getattr(service.cfg, "wc_project_id", ""),
                "network": getattr(service.cfg, "network", "mainnet"),
                }
            elif path == "/api/weather":
                place = self.server.places.get(self._ensure_sid()) if self.server.public else None
                payload = service.weather((query.get("lang") or ["en"])[0], place)
            elif path == "/api/coin":
                payload = service.coin_info((query.get("id") or [""])[0])
            elif path == "/api/staking":
                payload = service.staking()
            elif path == "/api/places":
                payload = service.places(
                    (query.get("q") or [""])[0], (query.get("lang") or ["en"])[0]
                )
            elif path == "/api/global":
                payload = service.global_summary()
            elif path == "/api/favs":
                payload = service.favorites((query.get("ids") or [""])[0])
                ids = {c["id"] for c in payload.get("coins", []) if c.get("id")}
                if self.server.public:
                    self.server.remember(self.server.fav_by_sid, self._ensure_sid(), ids)
                    self.server.update_watch()
                elif self.server.stream is not None:
                    self.server.fav_watch = ids
                    self.server.update_watch()
            elif path == "/api/watch":
                ids = [x for x in (query.get("ids") or [""])[0].split(",") if x]
                if self.server.public:
                    sid = self._ensure_sid()
                    self.server.remember(self.server.wallet_by_sid, sid, set(ids[:80]))
                    count = len(self.server.wallet_by_sid[sid])
                else:
                    self.server.wallet_watch = set(ids[:80])
                    count = len(self.server.wallet_watch)
                self.server.update_watch()
                payload = {"ok": True, "watch": count}
            elif path == "/api/sol-movers":
                payload = service.sol_movers()
            elif path == "/api/sol-eco":
                payload = service.sol_eco()
            elif path == "/api/tokencheck":
                payload = service.token_check(
                    (query.get("mint") or [""])[0],
                    (query.get("pool") or [""])[0],
                    native=(query.get("native") or [""])[0] == "1",
                    coin=(query.get("coin") or [""])[0],
                )
            elif path == "/api/daydream":
                payload = service.daydream({k: v[0] for k, v in query.items()})
            elif path == "/api/coinstats":
                payload = service.coin_stats((query.get("id") or [""])[0])
            elif path == "/api/ticker":
                payload = service.default_ticker()
            elif path == "/api/trending":
                payload = service.trending()
            elif path == "/api/search":
                payload = service.search((query.get("q") or [""])[0])
            elif path == "/api/wallet":
                payload = service.wallet_value((query.get("address") or [""])[0], fresh=fresh)
            elif path == "/api/wallet-replay":
                payload = service.wallet_buy_replay((query.get("address") or [""])[0], fresh=fresh)
            elif path == "/api/link":
                if self.server.public:
                    self._send(404, {"ok": False, "error": "disabled"})
                    return
                payload = {"ok": True, **(self.server.link or {})}
            elif path == "/api/txs":
                addr = (query.get("address") or [""])[0]
                limit = (query.get("limit") or ["6"])[0]
                payload = service.recent_activity(addr, limit)
            elif path == "/api/devnet/blockhash":
                payload = service.devnet_blockhash()
            elif path == "/api/devnet/txstatus":
                payload = service.devnet_signature_status((query.get("signature") or [""])[0])
            elif path == "/api/devnet/balance":
                payload = service.devnet_balance((query.get("address") or [""])[0])
            elif path == "/api/pay/status":
                payload = service.payment_status({k: v[0] for k, v in query.items()})
            else:
                self._send(404, {"ok": False, "error": "not_found"})
                return
        except Exception as exc:
            self._error(exc)
            return
        stale, cached_at, is_offline = take_stale_info()
        if stale and isinstance(payload, dict):
            payload = dict(payload)
            payload["stale"] = True
            if is_offline:
                payload["offline"] = True
            payload["cached_at"] = int(cached_at) if cached_at is not None else None
        self._send(200, payload)

    def _api_post(self, path: str, body: dict) -> None:
        service = self.server.service
        # Only this card's own pages may change anything: any web page the user visits could
        # otherwise POST here, both on loopback and on the hosted demo.
        origin = self.headers.get("Origin") or ""
        if origin:
            origin_host = (urlparse(origin).hostname or "").lower()
            host_header = self.headers.get("Host") or ""
            if host_header:
                same = origin_host == (urlparse("//" + host_header).hostname or "").lower()
            else:
                same = origin_host in ("127.0.0.1", "localhost", "::1")
            if not same:
                self._send(403, {"ok": False, "error": "origin"})
                return
        try:
            if path == "/api/compare":
                payload = service.compare(body)
            elif path == "/api/pay":
                payload = service.pay_quote(body)
            elif path == "/api/devnet/fund":
                payload = self._fund(body)
            elif path == "/api/devnet/fund/confirm":
                payload = self._fund_confirm(body)
            elif path == "/api/devnet/fund/cancel":
                payload = self._fund_cancel(body)
            elif path == "/api/devnet/send":
                payload = service.devnet_send(str(body.get("tx") or ""))
            elif path == "/api/mcap":
                payload = service.mcap(body)
            elif path == "/api/place":
                payload = service.set_place(body, keep=not self.server.public)
                if self.server.public and payload.get("place"):
                    self.server.remember(self.server.places, self._ensure_sid(), payload["place"])
            elif path == "/api/link":
                if self.server.public:
                    self._send(404, {"ok": False, "error": "disabled"})
                    return
                reason = str(body.get("error") or "")[:24]
                if reason:
                    self.server.link = {"error": reason, "at": time.time()}
                else:
                    address = str(body.get("address") or "").strip()
                    if looks_like_secret(address):
                        raise ValueError("secret")
                    if not is_solana_address(address):
                        raise ValueError("bad_address")
                    self.server.link = {"address": address, "at": time.time()}
                payload = {"ok": True}
            else:
                self._send(404, {"ok": False, "error": "not_found"})
                return
        except Exception as exc:
            self._error(exc)
            return
        stale, cached_at, is_offline = take_stale_info()
        if stale and isinstance(payload, dict):
            payload = dict(payload)
            payload["stale"] = True
            if is_offline:
                payload["offline"] = True
            payload["cached_at"] = int(cached_at) if cached_at is not None else None
        self._send(200, payload)

    def _prune_fund(self, now: float) -> None:
        ledger = self.server
        for ticket, row in list(ledger.fund_pending.items()):
            if now - row["at"] > FUND_PENDING_TTL:
                ledger.fund_pending.pop(ticket, None)
        ledger.fund_spends = [row for row in ledger.fund_spends if now - row["at"] <= 90000]

    def _fund(self, body: dict) -> dict:
        if str(body.get("network") or "") != "devnet":
            raise ValueError("bad_network")
        address = str(body.get("address") or "").strip()
        if not is_solana_address(address):
            raise ValueError("bad_address")
        try:
            amount = Decimal(str(body.get("amount")).strip())
        except (InvalidOperation, ValueError, AttributeError) as exc:
            raise ValueError("bad_amount") from exc
        if not amount.is_finite() or amount <= 0:
            raise ValueError("bad_amount")
        if amount > FUND_MAX_SOL - FUND_FEE_SOL:
            raise ValueError("amount_too_large")
        need = min(amount + FUND_FEE_SOL, FUND_MAX_SOL)
        now = time.monotonic()
        day = datetime.now().strftime("%Y-%m-%d")
        ip = self._client()
        ledger = self.server
        ticket = secrets.token_hex(8)
        with ledger.fund_lock:
            self._prune_fund(now)
            hour_rows = [
                row
                for row in ledger.fund_spends
                if row["ip"] == ip and now - row["at"] <= 3600
            ] + [row for row in ledger.fund_pending.values() if row["ip"] == ip]
            hour_sol = sum((row["sol"] for row in hour_rows), Decimal(0))
            if len(hour_rows) >= FUND_PER_HOUR or hour_sol + need > FUND_HOUR_SOL:
                oldest = min((row["at"] for row in hour_rows), default=now)
                raise _FundLimit(max(60, 3600 - (now - oldest)))
            day_rows = [row for row in ledger.fund_spends if row["day"] == day] + [
                row for row in ledger.fund_pending.values() if row["day"] == day
            ]
            day_sol = sum((row["sol"] for row in day_rows), Decimal(0))
            if len(day_rows) >= FUND_PER_DAY or day_sol + need > FUND_DAY_SOL:
                midnight = (datetime.now() + timedelta(days=1)).replace(hour=0, minute=0, second=0, microsecond=0)
                raise _FundLimit(int((midnight - datetime.now()).total_seconds()))
            lamports = int((need * Decimal(1_000_000_000)).to_integral_value(rounding=ROUND_CEILING))
            row = {"ip": ip, "sol": need, "at": now, "day": day, "signature": "", "ticket": ticket}
            ledger.fund_pending[ticket] = row
        try:
            payload = self.server.service.devnet_fund(address, lamports)
        except Exception:
            with ledger.fund_lock:
                ledger.fund_pending.pop(ticket, None)
            raise
        with ledger.fund_lock:
            # The transfer is out, so count it now: a client that never calls
            # /confirm must not get the allowance back. /cancel refunds it.
            ledger.fund_pending.pop(ticket, None)
            row["signature"] = str(payload.get("signature") or "")
            ledger.fund_spends.append(row)
        payload["ticket"] = ticket
        return payload

    def _fund_confirm(self, body: dict) -> dict:
        # Kept for older clients. The spend is already counted when the
        # transfer is sent, so there is nothing left to move.
        return {"ok": True, "counted": True}

    def _fund_cancel(self, body: dict) -> dict:
        # Drop an in-flight reservation only. Once SOL left the faucet the spend
        # is counted and stays counted: fund -> cancel must not reset the caps.
        ticket = str(body.get("ticket") or "").strip()
        with self.server.fund_lock:
            self.server.fund_pending.pop(ticket, None)
        return {"ok": True}

    def _error(self, exc: Exception) -> None:
        if isinstance(exc, _FundLimit):
            self._send(429, {"ok": False, "error": "fund_limit", "retry_after": exc.retry_after})
            return
        if isinstance(exc, ValueError):
            code = str(exc)
            if code in ("amount_too_large",):
                self._send(400, {"ok": False, "error": code})
                return
            if code == "fund_limit":
                self._send(429, {"ok": False, "error": code, "retry_after": 3600})
                return
            if code in (
                "secret",
                "bad_address",
                "bad_amount",
                "bad_date",
                "bad_place",
                "bad_coin",
                "bad_mint",
                "bad_token",
                "bad_fiat",
                "bad_reference",
                "bad_network",
                "bad_request",
            ):
                self._send(400, {"ok": False, "error": code})
                return
        if isinstance(exc, UpstreamError):
            if exc.code in ("faucet_empty", "faucet_low", "faucet_off"):
                self._send(503, {"ok": False, "error": exc.code})
                return
            if exc.code == "send_failed":
                # Upstream text can name RPC endpoints; the page only needs this.
                self._send(502, {"ok": False, "error": "send_failed", "message": "The transfer could not be sent. Please try again."})
                return
            status = 429 if exc.code == "rate_limit" else 502
            self._send(
                status,
                {
                    "ok": False,
                    "error": exc.code if exc.code in ("rate_limit", "range", "network") else "upstream",
                    "retry_after": exc.retry_after,
                },
            )
            return
        log.exception("request failed")
        self._send(500, {"ok": False, "error": "upstream"})

    def _common_headers(self) -> None:
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("X-Frame-Options", "DENY")
        self.send_header("Referrer-Policy", "no-referrer")

    def _write(self, data: bytes) -> bool:
        """Write without letting a closed tab raise through socketserver."""
        try:
            self.wfile.write(data)
            self.wfile.flush()
            return True
        except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError, OSError):
            return False

    def _sse_write(self, payload: dict) -> bool:
        return self._write(("data: " + json.dumps(payload) + "\n\n").encode("utf-8"))

    def _stream(self) -> None:
        stream = getattr(self.server, "stream", None)
        if stream is None or not stream.enabled:
            # 204 tells EventSource to stop reconnecting instead of retrying
            # every few seconds while the live stream is off.
            self.send_response(204)
            self._common_headers()
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            return
        if not self.server.open_stream():
            self.send_response(503)
            self._common_headers()
            self.send_header("Retry-After", "60")
            self.send_header("Content-Length", "0")
            self.end_headers()
            return
        self.send_response(200)
        self._common_headers()
        self.send_header("Content-Type", "text/event-stream; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Connection", "keep-alive")
        self.end_headers()
        listener = stream.add_listener()
        try:
            if not self._sse_write({"type": "hello", **stream.snapshot()}):
                return
            while True:
                try:
                    msg = listener.get(timeout=5)
                except queue.Empty:
                    if not self._write(b": ping\n\n"):
                        return
                    continue
                if not self._write(("data: " + msg + "\n\n").encode("utf-8")):
                    return
        except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError, OSError):
            pass
        finally:
            stream.remove_listener(listener)
            self.server.close_stream()

    def _logo(self, query: dict) -> None:
        raw = (query.get("u") or [""])[0]
        try:
            safe = logos.safe_logo_url(raw)
        except logos.BadLogoUrl:
            self._send(400, {"ok": False, "error": "bad_logo_url"})
            return
        store = logos.LogoStore(self.server.service.cache.root)
        key = logos.key_for(raw)
        cached = store.load(key)
        if cached is None:
            try:
                data, content_type = logos.fetch_logo(safe)
                content_type = logos.validate_logo(data, content_type)
            except logos.LogoNotFound:
                self._send(404, {"ok": False, "error": "logo_not_found"})
                return
            except logos.LogoUnavailable:
                self._send(502, {"ok": False, "error": "logo_fetch_failed"})
                return
            except Exception:
                log.exception("logo fetch failed")
                self._send(502, {"ok": False, "error": "logo_fetch_failed"})
                return
            try:
                store.save(key, data, content_type)
            except OSError:
                log.exception("logo cache write failed")
        else:
            data, content_type = cached
        self.send_response(200)
        self._common_headers()
        self.send_header("Content-Type", logos.clean_content_type(content_type))
        self.send_header("Cache-Control", "public, max-age=604800")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self._write(data)

    def _static(self, path: str) -> None:
        if path in ("", "/"):
            path = "/index.html"
        relative = path.lstrip("/")
        file_path = (WEB / relative).resolve()
        root = WEB.resolve()
        if file_path != root and root not in file_path.parents or not file_path.is_file():
            self._send(404, {"ok": False, "error": "not_found"})
            return
        data = file_path.read_bytes()
        mime = MIME.get(file_path.suffix.lower(), "application/octet-stream")
        self.send_response(200)
        self._common_headers()
        self.send_header("Content-Type", mime)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-cache")
        self.end_headers()
        self._write(data)

    def _send(self, status: int, payload: dict) -> None:
        data = json.dumps(payload).encode("utf-8")
        self.send_response(status)
        self._common_headers()
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        if getattr(self, "_set_cookie", ""):
            self.send_header("Set-Cookie", self._set_cookie)
        self.end_headers()
        self._write(data)


def make_server(service: Service, port: int, stream=None, host: str = "127.0.0.1") -> AppServer:
    return AppServer((host, port), Handler, service, stream)
