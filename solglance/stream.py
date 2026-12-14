"""Live spot prices from CoinGecko's WebSocket. Optional; polling is the fallback."""

from __future__ import annotations

import json
import logging
import queue
import threading
import time

log = logging.getLogger("solglance")

WS_URL = "wss://stream.coingecko.com/v1"
CHANNEL = json.dumps({"channel": "CGSimplePrice"})

try:  # optional dependency
    import websocket
except Exception:  # pragma: no cover
    websocket = None


def parse_price(msg) -> dict | None:
    """Pick the price object out of a stream message, or None."""
    if not isinstance(msg, dict):
        return None
    data = msg.get("data")
    if isinstance(data, str):
        try:
            data = json.loads(data)
        except ValueError:
            data = None
    if not isinstance(data, dict):
        data = msg
    if not data.get("i"):
        return None
    return {
        "id": data.get("i"),
        "price": data.get("p"),
        "change_24h": data.get("pp"),
        "market_cap": data.get("m"),
        "at": data.get("t"),
    }


class PriceStream:
    def __init__(self, api_key: str, enabled: bool):
        self.api_key = api_key or ""
        self.enabled = bool(enabled and self.api_key and websocket)
        self._lock = threading.Lock()
        self._prices: dict[str, dict] = {}
        self._watch: set[str] = {"solana"}
        self._listeners: list[queue.Queue] = []
        self._send_lock = threading.Lock()
        self._conn = None
        self._connected = False
        self._last_event = 0.0
        self._thread = None

    # consumers -------------------------------------------------------
    def add_listener(self) -> queue.Queue:
        q: queue.Queue = queue.Queue(maxsize=100)
        with self._lock:
            self._listeners.append(q)
        return q

    def remove_listener(self, q: queue.Queue) -> None:
        with self._lock:
            if q in self._listeners:
                self._listeners.remove(q)

    def snapshot(self) -> dict:
        with self._lock:
            return {"live": self._connected, "prices": dict(self._prices), "at": self._last_event}

    def set_watch(self, ids) -> None:
        clean = {str(c) for c in ids if c}
        with self._lock:
            if clean == self._watch:
                return
            self._watch = clean
        self._send_tokens()

    # internals -------------------------------------------------------
    def start(self) -> None:
        if not self.enabled or self._thread:
            return
        self._thread = threading.Thread(target=self._run, name="cg-stream", daemon=True)
        self._thread.start()

    def _publish(self, payload: dict) -> None:
        msg = json.dumps(payload)
        with self._lock:
            self._last_event = time.time()
            listeners = list(self._listeners)
        for q in listeners:
            try:
                q.put_nowait(msg)
            except queue.Full:
                pass

    def _run(self) -> None:
        backoff = 3
        while True:
            try:
                self._connect_once()
            except Exception as exc:  # noqa: BLE001 - reconnect on anything
                log.info("stream disconnected: %s", type(exc).__name__)
            self._connected = False
            self._conn = None
            time.sleep(backoff)
            backoff = min(backoff * 2, 60)

    def _connect_once(self) -> None:
        ws = websocket.create_connection(
            WS_URL, header={"x-cg-pro-api-key": self.api_key}, timeout=10
        )
        self._conn = ws
        ws.settimeout(1.0)
        ws.send(json.dumps({"command": "subscribe", "identifier": CHANNEL}))
        self._connected = True
        self._send_tokens()
        while True:
            try:
                raw = ws.recv()
            except websocket.WebSocketTimeoutException:
                continue
            if not raw:
                raise ConnectionError("closed")
            try:
                msg = json.loads(raw)
            except ValueError:
                continue
            row = parse_price(msg)
            if row is None:
                continue
            with self._lock:
                self._prices[row["id"]] = row
            self._publish({"type": "price", "coin": row})

    def _send_tokens(self) -> None:
        ws = self._conn
        if not ws or not self._connected:
            return
        with self._lock:
            ids = sorted(self._watch)
        if not ids:
            return
        data = json.dumps({"coin_id": ids, "vs_currencies": ["usd"], "action": "set_tokens"})
        try:
            with self._send_lock:
                ws.send(json.dumps({"command": "message", "identifier": CHANNEL, "data": data}))
        except Exception:  # noqa: BLE001 - a send failure just means reconnect
            pass
