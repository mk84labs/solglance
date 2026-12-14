"""Small on-disk cache so a refresh does not hammer CoinGecko or Solana."""

from __future__ import annotations

import hashlib
import json
import os
import threading
import time
from pathlib import Path

# Keeps a long-lived hosted card from filling its disk. Pruning runs rarely
# because it walks the tree; the cache is disposable either way.
CACHE_MAX_BYTES = 256 * 1024 * 1024
PRUNE_EVERY = 200


class FileCache:
    def __init__(self, root: Path):
        self.root = root
        self.root.mkdir(parents=True, exist_ok=True)
        self._lock = threading.Lock()
        self._writes = 0

    def _path(self, key: str) -> Path:
        digest = hashlib.sha256(key.encode("utf-8")).hexdigest()
        folder = self.root / digest[:2]
        return folder / digest

    def get(self, key: str):
        path = self._path(key)
        with self._lock:
            if not path.exists():
                return None
            try:
                payload = json.loads(path.read_text(encoding="utf-8"))
            except (OSError, json.JSONDecodeError):
                return None
            exp = payload.get("exp")
            if exp is not None and exp < time.time():
                return None
            return payload.get("data")

    def get_stale(self, key: str):
        path = self._path(key)
        with self._lock:
            if not path.exists():
                return None
            try:
                payload = json.loads(path.read_text(encoding="utf-8"))
            except (OSError, json.JSONDecodeError):
                return None
            return payload.get("data")

    def get_stale_with_meta(self, key: str) -> tuple[object, float | None]:
        """Stale data plus the moment it was written; files from older builds have no ts."""
        path = self._path(key)
        with self._lock:
            if not path.exists():
                return None, None
            try:
                payload = json.loads(path.read_text(encoding="utf-8"))
            except (OSError, json.JSONDecodeError):
                return None, None
            ts = payload.get("ts")
            try:
                ts = float(ts) if ts is not None else None
            except (TypeError, ValueError):
                ts = None
            return payload.get("data"), ts

    def _sweep(self) -> None:
        """Drop the oldest files once the cache is over its byte budget."""
        entries = []
        total = 0
        for entry in self.root.rglob("*"):
            try:
                if not entry.is_file():
                    continue
                stat = entry.stat()
            except OSError:
                continue
            entries.append((stat.st_mtime, stat.st_size, entry))
            total += stat.st_size
        if total <= CACHE_MAX_BYTES:
            return
        entries.sort()
        target = CACHE_MAX_BYTES * 9 // 10
        for _, size, entry in entries:
            if total <= target:
                break
            try:
                entry.unlink()
                total -= size
            except OSError:
                pass

    def set(self, key: str, data, ttl: int | None) -> None:
        path = self._path(key)
        now = time.time()
        exp = None if ttl is None else now + ttl
        text = json.dumps({"exp": exp, "ts": now, "data": data}, separators=(",", ":"))
        tmp = path.with_name(f"{path.name}.{os.getpid()}.{threading.get_ident()}.tmp")
        with self._lock:
            path.parent.mkdir(parents=True, exist_ok=True)
            tmp.write_text(text, encoding="utf-8")
            os.replace(tmp, path)
            self._writes += 1
            if self._writes % PRUNE_EVERY == 0:
                self._sweep()
