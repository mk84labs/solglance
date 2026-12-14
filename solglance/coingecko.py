"""CoinGecko client. Numbers come from the API or they are left blank."""

from __future__ import annotations

import json
import logging
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from collections import deque
from datetime import date, datetime, timezone

from solglance.cache import FileCache
from solglance.config import Settings
from solglance.errors import UpstreamError
from solglance.logic import USDC, USDT, WSOL

log = logging.getLogger("solglance")

GT_BASE = "https://api.geckoterminal.com/api/v2"

# Whole-server upstream calls per minute in hosted mode, kept below each plan's
# own quota so one visitor cannot push every other visitor into stale mode.
UPSTREAM_PER_MINUTE = {"pro": 240, "demo": 25, "public": 12}

# Ids checked against CoinGecko /simple/price while this app was built.
KNOWN_MINTS = {
    WSOL: {"id": "solana", "symbol": "SOL", "name": "Solana"},
    USDC: {"id": "usd-coin", "symbol": "USDC", "name": "USD Coin"},
    USDT: {"id": "tether", "symbol": "USDT", "name": "Tether"},
    "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263": {
        "id": "bonk",
        "symbol": "BONK",
        "name": "Bonk",
    },
    "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN": {
        "id": "jupiter-exchange-solana",
        "symbol": "JUP",
        "name": "Jupiter",
    },
    "EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm": {
        "id": "dogwifcoin",
        "symbol": "WIF",
        "name": "dogwifhat",
    },
    "4k3Dyjzvzp8eMZWUXbBCjEvwSkkk59S5iCNLY3QrkX6R": {
        "id": "raydium",
        "symbol": "RAY",
        "name": "Raydium",
    },
    "jtojtomepa8beP8AuQc6eXt5FriJwfFMwQx2v2f9mCL": {
        "id": "jito-governance-token",
        "symbol": "JTO",
        "name": "Jito",
    },
}


def _float(value) -> float | None:
    if value is None or value == "":
        return None
    try:
        return float(value)
    except (TypeError, ValueError):
        return None


def _pool_reserve(row: dict) -> float:
    return _float((row.get("attributes") or {}).get("reserve_in_usd")) or 0.0


_stale_flag = threading.local()


def mark_stale(cached_at: float | None = None, *, offline: bool = True) -> None:
    _stale_flag.value = True
    _stale_flag.at = cached_at
    _stale_flag.offline = bool(getattr(_stale_flag, "offline", False) or offline)


def take_stale() -> bool:
    value = getattr(_stale_flag, "value", False)
    _stale_flag.value = False
    _stale_flag.at = None
    _stale_flag.offline = False
    return value


def take_stale_meta() -> tuple[bool, float | None]:
    """Whether the last call was served stale, and when that data was cached."""
    value = getattr(_stale_flag, "value", False)
    at = getattr(_stale_flag, "at", None)
    _stale_flag.value = False
    _stale_flag.at = None
    _stale_flag.offline = False
    return value, at


def take_stale_info() -> tuple[bool, float | None, bool]:
    """Return (stale, cached_at, offline). Only network errors set offline=True."""
    value = getattr(_stale_flag, "value", False)
    at = getattr(_stale_flag, "at", None)
    offline = bool(getattr(_stale_flag, "offline", False))
    _stale_flag.value = False
    _stale_flag.at = None
    _stale_flag.offline = False
    return value, at, offline


class CoinGecko:
    def __init__(self, cfg: Settings, cache: FileCache):
        self.cfg = cfg
        self.cache = cache
        self._cooldown: dict[str, float] = {}
        self._cooldown_lock = threading.Lock()
        self._calls: deque[float] = deque()
        self._calls_lock = threading.Lock()
        self._key_locks: dict[str, threading.Lock] = {}
        self._key_locks_lock = threading.Lock()

    def _key_lock(self, cache_key: str) -> threading.Lock:
        with self._key_locks_lock:
            lock = self._key_locks.get(cache_key)
            if lock is None:
                lock = threading.Lock()
                self._key_locks[cache_key] = lock
            return lock

    def _in_cooldown(self, root: str) -> bool:
        with self._cooldown_lock:
            deadline = self._cooldown.get(root)
            return deadline is not None and deadline > time.time()

    def _set_cooldown(self, root: str, retry_after: int | None) -> None:
        seconds = retry_after if retry_after else 60
        seconds = min(max(seconds, 1), 300)
        with self._cooldown_lock:
            self._cooldown[root] = time.time() + seconds

    def _take_call_slot(self) -> bool:
        cap = UPSTREAM_PER_MINUTE.get(self.cfg.plan, UPSTREAM_PER_MINUTE["public"])
        now = time.monotonic()
        with self._calls_lock:
            while self._calls and now - self._calls[0] > 60:
                self._calls.popleft()
            if len(self._calls) >= cap:
                return False
            self._calls.append(now)
            return True

    def _stale_or_limit(self, cache_key: str):
        stale, cached_at = self.cache.get_stale_with_meta(cache_key)
        if stale is not None:
            mark_stale(cached_at, offline=False)
            return stale
        raise UpstreamError("rate_limit", "CoinGecko call budget spent", 429, 30)

    def _request(self, url: str, headers: dict[str, str]) -> tuple[int, str, dict]:
        req = urllib.request.Request(url, headers=headers)
        try:
            with urllib.request.urlopen(req, timeout=25) as response:
                raw = response.read().decode("utf-8")
                return response.status, raw, dict(response.headers)
        except urllib.error.HTTPError as exc:
            body = exc.read().decode("utf-8", errors="replace")
            return exc.code, body, dict(exc.headers or {})
        except urllib.error.URLError as exc:
            if isinstance(getattr(exc, "reason", None), TimeoutError):
                raise UpstreamError("network", "CoinGecko timed out") from exc
            raise UpstreamError("network", "CoinGecko could not be reached") from exc
        except (TimeoutError, OSError) as exc:
            raise UpstreamError("network", "CoinGecko timed out") from exc

    def _raise_for_status(self, status: int, body: str, headers: dict) -> None:
        retry = headers.get("Retry-After") or headers.get("retry-after")
        retry_after = None
        if retry:
            try:
                retry_after = int(float(retry))
            except ValueError:
                retry_after = None
        message = ""
        code_num = None
        try:
            payload = json.loads(body) if body else {}
        except json.JSONDecodeError:
            payload = {}
        err = payload.get("error") if isinstance(payload, dict) else None
        status_obj = payload.get("status") if isinstance(payload, dict) else None
        if isinstance(err, dict) and isinstance(err.get("status"), dict):
            status_obj = err["status"]
        elif isinstance(err, dict) and not status_obj:
            status_obj = err
        if isinstance(status_obj, dict):
            message = str(status_obj.get("error_message") or status_obj.get("message") or "")
            code_num = status_obj.get("error_code")
        if status == 429 or code_num in (429, "429"):
            raise UpstreamError("rate_limit", message or "CoinGecko rate limit", status, retry_after)
        lowered = message.lower()
        if code_num in (10012, "10012") or "time range" in lowered or "past 365" in lowered:
            raise UpstreamError("range", message or "That date is outside the public history window", status)
        if status == 404:
            raise UpstreamError("not_found", message or "Not found", status)
        if status >= 400:
            raise UpstreamError("http", message or f"CoinGecko returned {status}", status)

    def get_json(self, path: str, params: dict | None = None, ttl: int = 60, use_cache: bool = True, base: str | None = None):
        query = urllib.parse.urlencode({k: v for k, v in (params or {}).items() if v is not None})
        root = base or self.cfg.cg_base
        url = root + path + (("?" + query) if query else "")
        cache_key = "GET " + url
        hosted = self.cfg.public
        if hosted:
            if ttl < 120:
                ttl = 120
            elif ttl < 300 and ("trending" in path or "coins/markets" in path):
                ttl = 300
        if use_cache:
            cached = self.cache.get(cache_key)
            if cached is not None:
                return cached
        if not hosted:
            return self._fetch(url, cache_key, ttl, use_cache, base)
        lock = self._key_lock(cache_key)
        with lock:
            if use_cache:
                cached = self.cache.get(cache_key)
                if cached is not None:
                    return cached
            return self._fetch(url, cache_key, ttl, use_cache, base)

    def _fetch(self, url: str, cache_key: str, ttl: int, use_cache: bool, base: str | None):
        root = base or self.cfg.cg_base
        hosted = self.cfg.public
        if hosted and self._in_cooldown(root):
            return self._stale_or_limit(cache_key)
        if hosted and base is None and not self._take_call_slot():
            return self._stale_or_limit(cache_key)
        headers = {
            "accept": "application/json",
            "user-agent": "SolGlance/1.0",
        }
        if base is None:
            headers.update(self.cfg.cg_header)
        try:
            status, body, response_headers = self._request(url, headers)
            if status == 429 and not hosted:
                time.sleep(1.5)
                status, body, response_headers = self._request(url, headers)
            if status >= 400:
                self._raise_for_status(status, body, response_headers)
            try:
                data = json.loads(body)
            except json.JSONDecodeError as exc:
                raise UpstreamError("http", "CoinGecko returned data that was not JSON") from exc
        except UpstreamError as exc:
            if hosted and exc.code == "rate_limit":
                self._set_cooldown(root, exc.retry_after)
            # The widget must stay useful when the internet drops: serve the last
            # good answer from disk instead of blanking the Home cards.
            if exc.code != "not_found":
                stale, cached_at = self.cache.get_stale_with_meta(cache_key)
                if stale is not None:
                    mark_stale(cached_at, offline=(exc.code == "network"))
                    return stale
            raise
        self.cache.set(cache_key, data, ttl)
        return data

    def gt_json(self, path: str, params: dict | None = None, ttl: int = 120, use_cache: bool = True):
        return self.get_json(path, params, ttl=ttl, use_cache=use_cache, base=GT_BASE)

    def simple_price(self, ids: list[str], use_cache: bool = True, vs: str = "usd") -> dict[str, float]:
        clean = [item for item in ids if item]
        if not clean:
            return {}
        data = self.get_json(
            "/simple/price",
            {"ids": ",".join(clean), "vs_currencies": vs},
            ttl=60,
            use_cache=use_cache,
        )
        out = {}
        if not isinstance(data, dict):
            return out
        for coin_id in clean:
            row = data.get(coin_id) or {}
            price = _float(row.get(vs)) if isinstance(row, dict) else None
            if price is not None:
                out[coin_id] = price
        return out

    def token_prices(self, mints: list[str], use_cache: bool = True) -> dict[str, float]:
        clean = [mint for mint in mints if mint and mint != "SOL"]
        out: dict[str, float] = {}
        for start in range(0, len(clean), 40):
            batch = clean[start : start + 40]
            data = self.get_json(
                "/simple/token_price/solana",
                {"contract_addresses": ",".join(batch), "vs_currencies": "usd"},
                ttl=60,
                use_cache=use_cache,
            )
            if not isinstance(data, dict):
                continue
            for mint in batch:
                row = data.get(mint) or data.get(mint.lower()) or {}
                price = _float(row.get("usd")) if isinstance(row, dict) else None
                if price is not None:
                    out[mint] = price
        return out

    def coin_by_mint(self, mint: str, with_image: bool = False) -> dict | None:
        if mint in KNOWN_MINTS:
            entry = dict(KNOWN_MINTS[mint])
            if with_image:
                entry["image"] = self._mint_image(mint)
            return entry
        if mint == "SOL":
            entry = dict(KNOWN_MINTS[WSOL])
            if with_image:
                entry["image"] = self._mint_image(WSOL)
            return entry
        cache_key = f"mint-meta2:{mint}"
        cached = self.cache.get(cache_key)
        if cached is not None:
            return cached or None
        try:
            data = self.get_json(
                f"/coins/solana/contract/{mint}",
                {
                    "localization": "false",
                    "tickers": "false",
                    "market_data": "false",
                    "community_data": "false",
                    "developer_data": "false",
                    "sparkline": "false",
                },
                ttl=86400,
            )
        except UpstreamError as exc:
            if exc.code == "not_found":
                info = self._gt_token(mint)
                self.cache.set(cache_key, info or {}, 12 * 3600 if not info else 86400)
                return info
            raise
        image = data.get("image") or {}
        info = {
            "id": data.get("id"),
            "symbol": str(data.get("symbol") or "").upper(),
            "name": data.get("name") or "",
            "image": image.get("small") or image.get("thumb") or None,
        }
        if not info["id"]:
            self.cache.set(cache_key, {}, 12 * 3600)
            return None
        self.cache.set(cache_key, info, 7 * 86400)
        return info

    def _mint_image(self, mint: str) -> str | None:
        cache_key = f"mint-img:{mint}"
        cached = self.cache.get(cache_key)
        if cached is not None:
            return cached or None
        try:
            data = self.get_json(
                f"/coins/solana/contract/{mint}",
                {
                    "localization": "false",
                    "tickers": "false",
                    "market_data": "false",
                    "community_data": "false",
                    "developer_data": "false",
                    "sparkline": "false",
                },
                ttl=7 * 86400,
            )
        except UpstreamError:
            self.cache.set(cache_key, "", 3600)
            return None
        image = data.get("image") or {}
        url = image.get("small") or image.get("thumb") or ""
        self.cache.set(cache_key, url, 7 * 86400 if url else 3600)
        return url or None

    def coin_platforms(self, coin_id: str) -> dict:
        """Where a CoinGecko coin lives: {"solana": "<mint>", ...}."""
        try:
            data = self.get_json(
                f"/coins/{coin_id}",
                {
                    "localization": "false",
                    "tickers": "false",
                    "market_data": "false",
                    "community_data": "false",
                    "developer_data": "false",
                    "sparkline": "false",
                },
                ttl=21600,
            )
        except UpstreamError:
            return {}
        return data.get("platforms") or {}

    def gt_token_pool(self, mint: str) -> str:
        info = self._gt_token(mint) or {}
        return info.get("pool") or ""

    def gt_token_info(self, mint: str) -> dict | None:
        """Price, liquidity, volume and supply for one mint, as GeckoTerminal reports them."""
        try:
            data = self.gt_json(f"/networks/solana/tokens/{mint}", ttl=180)
        except UpstreamError:
            return None
        return (data.get("data") or {}).get("attributes") or None

    def gt_pool_info(self, pool: str) -> dict | None:
        """Creation time and reserves for one pool."""
        try:
            data = self.gt_json(f"/networks/solana/pools/{pool}", ttl=180)
        except UpstreamError:
            return None
        return (data.get("data") or {}).get("attributes") or None

    def _gt_token(self, mint: str) -> dict | None:
        try:
            data = self.get_json(
                f"/networks/solana/tokens/{mint}",
                ttl=86400,
                base=GT_BASE,
            )
        except UpstreamError:
            return None
        attrs = (data.get("data") or {}).get("attributes") or {}
        symbol = str(attrs.get("symbol") or "").upper()
        name = attrs.get("name") or ""
        if not symbol and not name:
            return None
        pool = None
        try:
            pools = self.get_json(
                f"/networks/solana/tokens/{mint}/pools",
                {"page": 1},
                ttl=86400,
                base=GT_BASE,
            )
            # The first row is not necessarily the main market: take the deepest pool
            # of this one page, so a check stays at a single request.
            rows = pools.get("data") or []
            if rows:
                best = max(rows, key=_pool_reserve)
                pool = (best.get("attributes") or {}).get("address") or best.get("id")
        except UpstreamError:
            pool = None
        return {
            "id": None,
            "symbol": symbol,
            "name": name or symbol,
            "image": attrs.get("image_url") or None,
            "mint": mint,
            "pool": pool,
        }

    def _known_by_name(self, query: str) -> dict | None:
        q = query.strip().lower()
        for mint, info in KNOWN_MINTS.items():
            if info["symbol"].lower() == q or info["name"].lower() == q:
                return {
                    "coin_id": info["id"],
                    "symbol": info["symbol"],
                    "name": info["name"],
                    "image": None,
                    "mint": mint,
                    "pool": None,
                    "kind": "name",
                }
        return None

    def search(self, query: str) -> list[dict]:
        q = query.strip()
        cache_key = f"search2:{q.lower()}"
        cached = self.cache.get(cache_key)
        if cached is not None:
            return cached
        try:
            data = self.get_json("/search", {"query": q}, ttl=1800)
        except UpstreamError as exc:
            if exc.code == "rate_limit":
                known = self._known_by_name(q)
                if known:
                    return [known]
            raise
        rows = []
        for coin in (data.get("coins") or [])[:8]:
            coin_id = coin.get("id")
            if not coin_id:
                continue
            rows.append(
                {
                    "coin_id": coin_id,
                    "symbol": str(coin.get("symbol") or "").upper(),
                    "name": coin.get("name") or coin_id,
                    "image": coin.get("thumb") or coin.get("large") or None,
                    "mint": None,
                    "pool": None,
                    "kind": "name",
                }
            )
        self.cache.set(cache_key, rows, 1800)
        return rows

    def markets(self, ids: list[str], use_cache: bool = True, ttl: int = 60) -> list[dict]:
        if not ids:
            return []
        data = self.get_json(
            "/coins/markets",
            {
                "vs_currency": "usd",
                "ids": ",".join(ids),
                "per_page": max(len(ids), 1),
                "page": 1,
                "sparkline": "false",
            },
            ttl=ttl,
            use_cache=use_cache,
        )
        return data if isinstance(data, list) else []

    def price_on_date(self, coin_id: str, day: date) -> dict:
        if day > datetime.now(timezone.utc).date():
            return {"status": "future"}
        stamp = day.strftime("%d-%m-%Y")
        try:
            data = self.get_json(
                f"/coins/{coin_id}/history",
                {"date": stamp, "localization": "false"},
                ttl=6 * 3600,
            )
        except UpstreamError as exc:
            if exc.code == "range":
                return {"status": "out_of_range" if self.cfg.plan != "pro" else "missing"}
            if exc.code == "not_found":
                return {"status": "missing"}
            raise
        market = data.get("market_data") or {}
        price = _float((market.get("current_price") or {}).get("usd"))
        info = {
            "name": data.get("name") or coin_id,
            "symbol": str(data.get("symbol") or "").upper(),
        }
        if price is None:
            return {"status": "not_listed", **info}
        return {"status": "ok", "price": price, **info}

    def chart_prices(self, coin_id: str, days: int) -> list[tuple[int, float]]:
        data = self.get_json(
            f"/coins/{coin_id}/market_chart",
            {"vs_currency": "usd", "days": str(days)},
            ttl=900,
        )
        points = []
        for row in data.get("prices") or []:
            if not isinstance(row, list) or len(row) < 2 or row[1] is None:
                continue
            points.append((int(row[0]), float(row[1])))
        return points

    def price_at(self, coin_id: str, timestamp: float) -> tuple[str, float | None]:
        age_days = (time.time() - timestamp) / 86400
        if age_days > 370 and self.cfg.plan != "pro":
            return "out_of_range", None
        days = 365 if age_days > 90 else 90
        try:
            points = self.chart_prices(coin_id, days)
        except UpstreamError as exc:
            if exc.code == "range":
                return "out_of_range", None
            if exc.code == "not_found":
                return "missing", None
            raise
        if not points:
            return "missing", None
        target = timestamp * 1000
        if points[0][0] > target + 2 * 86400 * 1000:
            return "not_listed", None
        nearest = min(points, key=lambda point: abs(point[0] - target))
        slack = 36 * 3600 * 1000 if days == 365 else 3 * 3600 * 1000
        if abs(nearest[0] - target) > slack:
            return "missing", None
        return "ok", nearest[1]

    def pool_day_price(self, pool: str, day: date) -> dict:
        """Daily close from CoinGecko on-chain pool data (GeckoTerminal when keyless)."""
        target = int(datetime(day.year, day.month, day.day, tzinfo=timezone.utc).timestamp())
        candles = self._pool_candles(pool)
        if candles is None:
            return {"status": "missing"}
        if not candles:
            return {"status": "pool_missing"}
        for candle in candles:
            if abs(int(candle[0]) - target) <= 20 * 3600:
                close = _float(candle[4])
                if close is None:
                    return {"status": "pool_missing"}
                return {"status": "ok", "price": close}
        oldest = min(int(candle[0]) for candle in candles)
        if target < oldest - 86400:
            return {"status": "pool_missing"}
        return {"status": "pool_missing"}

    def pool_now_price(self, pool: str) -> float | None:
        if self.cfg.api_key:
            try:
                data = self.get_json(f"/onchain/networks/solana/pools/{pool}", ttl=60)
                attrs = ((data.get("data") or {}).get("attributes") or {})
                price = _float(attrs.get("base_token_price_usd"))
                if price is not None:
                    return price
            except UpstreamError as exc:
                if exc.code not in ("http", "not_found", "rate_limit"):
                    log.info("pool now via coingecko failed: %s", exc.code)
                if exc.code == "rate_limit":
                    raise
        data = self.gt_json(f"/networks/solana/pools/{pool}", ttl=60)
        attrs = ((data.get("data") or {}).get("attributes") or {})
        return _float(attrs.get("base_token_price_usd"))

    def _pool_candles(self, pool: str) -> list | None:
        params = {"aggregate": 1, "limit": 180, "currency": "usd"}
        if self.cfg.api_key:
            try:
                data = self.get_json(
                    f"/onchain/networks/solana/pools/{pool}/ohlcv/day",
                    params,
                    ttl=900,
                )
                candles = (((data.get("data") or {}).get("attributes") or {}).get("ohlcv_list"))
                if isinstance(candles, list):
                    return candles
            except UpstreamError as exc:
                if exc.code == "rate_limit":
                    raise
        data = self.gt_json(f"/networks/solana/pools/{pool}/ohlcv/day", params, ttl=900)
        candles = (((data.get("data") or {}).get("attributes") or {}).get("ohlcv_list"))
        if isinstance(candles, list):
            return candles
        return None
