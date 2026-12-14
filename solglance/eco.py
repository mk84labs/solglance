"""Pure parsers for the Solana ecosystem endpoint."""

from __future__ import annotations

import statistics
from typing import Any

SOLANA_SECTORS = (
    "solana-meme-coins",
    "pump-fun",
    "letsbonk-fun-ecosystem",
    "metadao-launchpad",
    "liquid-staked-sol",
    "liquid-restaked-sol",
    "token-2022",
    "jupiter-dtf",
)


def _float(value: Any) -> float | None:
    try:
        return float(value)
    except (TypeError, ValueError):
        return None


def parse_tps(samples: Any) -> float | None:
    if not isinstance(samples, list):
        return None
    tx = 0
    secs = 0.0
    for s in samples:
        if not isinstance(s, dict):
            continue
        n = _float(s.get("numTransactions"))
        p = _float(s.get("samplePeriodSecs"))
        if n is not None and p is not None and p > 0:
            tx += n
            secs += p
    if secs <= 0:
        return None
    return tx / secs


def slot_seconds(samples: Any) -> float:
    if not isinstance(samples, list):
        return 0.4
    slots = 0
    secs = 0.0
    for s in samples:
        if not isinstance(s, dict):
            continue
        n = _float(s.get("numSlots"))
        p = _float(s.get("samplePeriodSecs"))
        if n is not None and p is not None and n > 0:
            slots += n
            secs += p
    if slots <= 0:
        return 0.4
    return secs / slots


def typical_fee_sol(fees: Any) -> float | None:
    if not isinstance(fees, list):
        return None
    values = []
    for f in fees:
        if isinstance(f, dict):
            v = _float(f.get("prioritizationFee"))
            if v is not None:
                values.append(v)
    if not values:
        priority = 0.0
    else:
        priority = statistics.median(values)
    lamports = 5000 + priority * 200000 / 1e6
    return lamports / 1e9


def staked_pct(supply: Any, vote_accounts: Any) -> float | None:
    total = None
    if isinstance(supply, dict):
        value = supply.get("value")
        if isinstance(value, dict):
            total = _float(value.get("total"))
    if total is None or total <= 0:
        return None
    staked = 0.0
    if isinstance(vote_accounts, dict):
        for key in ("current", "delinquent"):
            rows = vote_accounts.get(key)
            if isinstance(rows, list):
                for row in rows:
                    if isinstance(row, dict):
                        v = _float(row.get("activatedStake"))
                        if v is not None:
                            staked += v
    return round(100 * staked / total, 1)


def epoch_progress(info: Any, sec_per_slot: float) -> dict | None:
    if not isinstance(info, dict):
        return None
    epoch = info.get("epoch")
    slot_index = _float(info.get("slotIndex"))
    slots_in_epoch = _float(info.get("slotsInEpoch"))
    if epoch is None or slot_index is None or slots_in_epoch is None or slots_in_epoch <= 0:
        return None
    pct = round(100 * slot_index / slots_in_epoch, 1)
    hours = (slots_in_epoch - slot_index) * sec_per_slot / 3600
    return {"epoch": epoch, "epoch_pct": pct, "epoch_hours_left": round(hours, 1)}


def parse_sectors(categories: Any, wanted: tuple[str, ...] = SOLANA_SECTORS, limit: int = 6) -> list[dict]:
    if not isinstance(categories, list):
        return []
    rows = []
    for c in categories:
        if not isinstance(c, dict):
            continue
        cid = c.get("id")
        if cid not in wanted:
            continue
        mcap = _float(c.get("market_cap"))
        if mcap is None or mcap <= 0:
            continue
        top3 = []
        for coin in c.get("top_3_coins") or []:
            if isinstance(coin, str):
                top3.append(coin)
            elif isinstance(coin, dict):
                img = coin.get("image")
                if isinstance(img, str):
                    top3.append(img)
            if len(top3) == 3:
                break
        rows.append({
            "id": cid,
            "name": (c.get("name") or "").strip(),
            "market_cap": mcap,
            "change_24h": _float(c.get("market_cap_change_24h")),
            "volume_24h": _float(c.get("volume_24h")),
            "top3": top3,
            "url": f"https://www.coingecko.com/en/categories/{cid}",
        })
    rows.sort(key=lambda r: r["market_cap"], reverse=True)
    return rows[:limit]


def parse_pools(payload: Any, limit: int = 6) -> list[dict]:
    if not isinstance(payload, dict):
        return []
    data = payload.get("data")
    if not isinstance(data, list):
        return []
    rows = []
    for item in data:
        if not isinstance(item, dict):
            continue
        attrs = item.get("attributes")
        if not isinstance(attrs, dict):
            continue
        name = attrs.get("name")
        address = attrs.get("address")
        if not isinstance(name, str) or not isinstance(address, str):
            continue
        dex = None
        rel = item.get("relationships")
        if isinstance(rel, dict):
            dex_data = rel.get("dex")
            if isinstance(dex_data, dict):
                dex_inner = dex_data.get("data")
                if isinstance(dex_inner, dict):
                    dex = dex_inner.get("id")
        price_change = attrs.get("price_change_percentage")
        h24 = None
        if isinstance(price_change, dict):
            h24 = _float(price_change.get("h24"))
        volume = attrs.get("volume_usd")
        h24_volume = None
        if isinstance(volume, dict):
            h24_volume = _float(volume.get("h24"))
        rows.append({
            "name": name,
            "address": address,
            "dex": dex,
            "price": _float(attrs.get("base_token_price_usd")),
            "change_24h": h24,
            "volume_24h": h24_volume,
            "url": f"https://www.geckoterminal.com/solana/pools/{address}",
        })
        if len(rows) == limit:
            break
    return rows
