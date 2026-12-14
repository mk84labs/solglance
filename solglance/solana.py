"""Solana JSON-RPC reads. Public addresses and parsed transactions only."""

from __future__ import annotations

import json
import logging
import threading
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor

from solglance.cache import FileCache
from solglance.errors import UpstreamError
from solglance.logic import normalize_mint, ui_amount

log = logging.getLogger("solglance")

TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"
TOKEN_2022 = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb"


def _pubkey(key) -> str | None:
    if isinstance(key, str):
        return key
    if isinstance(key, dict):
        return key.get("pubkey")
    return None


def parse_tx(tx: dict | None, wallet: str) -> dict | None:
    """Net balance changes for one wallet. Failed transactions are ignored."""
    if not tx or not isinstance(tx, dict):
        return None
    meta = tx.get("meta") or {}
    if meta.get("err"):
        return None
    message = ((tx.get("transaction") or {}).get("message") or {})
    raw_keys = message.get("accountKeys") or []
    keys = [key for key in (_pubkey(item) for item in raw_keys) if key]
    pre_balances = meta.get("preBalances") or []
    if len(keys) != len(pre_balances):
        loaded = meta.get("loadedAddresses") or {}
        keys = keys + list(loaded.get("writable") or []) + list(loaded.get("readonly") or [])

    changes: dict[str, float] = {}
    if wallet in keys:
        index = keys.index(wallet)
        post_balances = meta.get("postBalances") or []
        if index < len(pre_balances) and index < len(post_balances):
            delta = (post_balances[index] - pre_balances[index]) / 1_000_000_000
            fee_payer = None
            for item in raw_keys:
                if isinstance(item, dict) and item.get("signer"):
                    fee_payer = item.get("pubkey")
                    break
            if fee_payer is None and keys:
                fee_payer = keys[0]
            if fee_payer == wallet:
                delta += (meta.get("fee") or 0) / 1_000_000_000
            if abs(delta) >= 1e-6:
                changes["SOL"] = delta

    before = _owned_tokens(meta.get("preTokenBalances"), wallet)
    after = _owned_tokens(meta.get("postTokenBalances"), wallet)
    for mint in set(before) | set(after):
        delta = after.get(mint, 0.0) - before.get(mint, 0.0)
        if abs(delta) > 0:
            changes[mint] = changes.get(mint, 0.0) + delta

    normalized: dict[str, float] = {}
    for mint, delta in changes.items():
        key = normalize_mint(mint)
        normalized[key] = normalized.get(key, 0.0) + delta
    normalized = {mint: delta for mint, delta in normalized.items() if abs(delta) >= 1e-10}
    if not normalized:
        return None
    return {"time": tx.get("blockTime"), "changes": normalized}


def _owned_tokens(rows, wallet: str) -> dict[str, float]:
    totals: dict[str, float] = {}
    for row in rows or []:
        if not isinstance(row, dict) or row.get("owner") != wallet:
            continue
        mint = row.get("mint")
        if not mint:
            continue
        totals[mint] = totals.get(mint, 0.0) + ui_amount(row.get("uiTokenAmount"))
    return totals


class Solana:
    def __init__(self, urls: tuple[str, ...], cache: FileCache):
        self.urls = urls
        self.cache = cache
        self._index = 0
        self._lock = threading.Lock()

    def _post(self, url: str, payload: dict, timeout: int = 30) -> dict:
        data = json.dumps(payload).encode("utf-8")
        req = urllib.request.Request(
            url,
            data=data,
            headers={"content-type": "application/json", "user-agent": "SolGlance/1.0"},
        )
        try:
            with urllib.request.urlopen(req, timeout=timeout) as response:
                raw = response.read()
        except urllib.error.HTTPError as exc:
            body = exc.read().decode("utf-8", errors="replace")
            if exc.code == 429:
                raise UpstreamError("rate_limit", "Solana asked us to slow down", exc.code)
            if exc.code in (401, 403):
                raise UpstreamError("blocked", body[:180] or "Solana RPC blocked this call", exc.code)
            raise UpstreamError("http", f"Solana RPC returned {exc.code}: {body[:140]}", exc.code) from exc
        except (TimeoutError, OSError) as exc:
            # URLError, socket timeouts and read failures all fail over RPC.
            raise UpstreamError("network", "Solana could not be reached") from exc
        try:
            return json.loads(raw.decode("utf-8"))
        except ValueError as exc:
            raise UpstreamError("http", "Solana returned data that was not JSON") from exc

    def call(self, method: str, params: list, timeout: int = 30):
        last: UpstreamError | None = None
        attempts = max(4, len(self.urls) * 2)
        for _ in range(attempts):
            with self._lock:
                url = self.urls[self._index % len(self.urls)]
            try:
                payload = self._post(url, {"jsonrpc": "2.0", "id": 1, "method": method, "params": params}, timeout)
            except UpstreamError as exc:
                last = exc
                if exc.code in ("rate_limit", "blocked", "http", "network"):
                    with self._lock:
                        self._index += 1
                    continue
                raise
            if isinstance(payload, dict) and payload.get("error"):
                err = payload["error"]
                message = str(err.get("message") or "Solana RPC error")
                code = err.get("code")
                if code == 429 or "too many" in message.lower():
                    last = UpstreamError("rate_limit", message, 429)
                    with self._lock:
                        self._index += 1
                    continue
                if "blocked" in message.lower() or code in (-32602, -32052):
                    last = UpstreamError("blocked", message)
                    with self._lock:
                        self._index += 1
                    continue
                if "maxSupportedTransactionVersion" in message:
                    raise UpstreamError("version", message)
                raise UpstreamError("http", message)
            return payload.get("result") if isinstance(payload, dict) else None
        raise last or UpstreamError("network", "Solana did not answer")

    def balance(self, address: str) -> int:
        result = self.call("getBalance", [address])
        return int((result or {}).get("value") or 0)

    def mint_info(self, mint: str) -> dict | None:
        """Mint authority, freeze authority and supply, read from the mint account itself."""
        try:
            result = self.call("getAccountInfo", [mint, {"encoding": "jsonParsed"}])
        except UpstreamError:
            return None
        info = (((result or {}).get("value") or {}).get("data") or {}).get("parsed") or {}
        info = info.get("info") or {}
        if not info:
            return None
        return {
            "mint_authority": info.get("mintAuthority"),
            "freeze_authority": info.get("freezeAuthority"),
            "supply": info.get("supply"),
            "decimals": info.get("decimals"),
        }

    def token_accounts(self, address: str) -> tuple[list[dict], bool]:
        """Return (holdings, tokens_unavailable)."""
        rows = []
        failed = 0
        programs = (TOKEN_PROGRAM, TOKEN_2022)
        with ThreadPoolExecutor(max_workers=2) as pool:
            futures = [
                pool.submit(
                    self.call,
                    "getTokenAccountsByOwner",
                    [address, {"programId": program}, {"encoding": "jsonParsed"}],
                    40,
                )
                for program in programs
            ]
            for program, future in zip(programs, futures):
                try:
                    result = future.result()
                except UpstreamError as exc:
                    log.info("token accounts failed on %s: %s", program[:8], exc.code)
                    failed += 1
                    continue
                for item in (result or {}).get("value") or []:
                    data = ((item.get("account") or {}).get("data") or {})
                    parsed = data.get("parsed") if isinstance(data, dict) else None
                    info = (parsed or {}).get("info") if isinstance(parsed, dict) else None
                    if not info:
                        continue
                    amount = ui_amount(info.get("tokenAmount"))
                    if amount <= 0:
                        continue
                    rows.append({"mint": info.get("mint"), "amount": amount})
        return rows, failed == 2

    def signatures(self, address: str, limit: int) -> list[dict]:
        empty: list[dict] = []
        for _ in range(max(1, len(self.urls))):
            result = self.call("getSignaturesForAddress", [address, {"limit": limit, "commitment": "confirmed"}])
            if isinstance(result, list) and result:
                return result
            if isinstance(result, list):
                empty = result
            with self._lock:
                self._index += 1
        return empty

    def transaction(self, signature: str) -> dict | None:
        options = {"encoding": "jsonParsed", "maxSupportedTransactionVersion": 1, "commitment": "confirmed"}
        try:
            return self.call("getTransaction", [signature, options], timeout=25)
        except UpstreamError as exc:
            if exc.code != "version":
                raise
            options["maxSupportedTransactionVersion"] = 0
            return self.call("getTransaction", [signature, options], timeout=25)

    def parsed_transaction(self, signature: str, wallet: str) -> dict | None:
        cache_key = f"parsed-tx2:{signature}"
        cached = self.cache.get(cache_key)
        if isinstance(cached, dict):
            if cached.get("skip"):
                return None
            return cached
        tx = self.transaction(signature)
        if not tx:
            return None
        parsed = parse_tx(tx, wallet)
        if parsed is None:
            self.cache.set(cache_key, {"skip": True}, 30 * 86400)
            return None
        self.cache.set(cache_key, parsed, 30 * 86400)
        return parsed
