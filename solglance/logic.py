"""Address checks and trade math.

A sale counts toward profit only for the quantity whose buy is also in the
trades we replay. Today's coin balance priced at an old date is not used.
"""

from __future__ import annotations

import re

WSOL = "So11111111111111111111111111111111111111112"
USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v"
USDT = "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB"
QUOTES = frozenset({"SOL", USDC, USDT})

_B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz"
_B58_INDEX = {ch: i for i, ch in enumerate(_B58)}
_HEX_KEY = re.compile(r"^[0-9a-fA-F]{64,}$")


def normalize_mint(mint: str) -> str:
    if mint in (WSOL, "SOL"):
        return "SOL"
    return mint


def b58decode(text: str) -> bytes:
    if not text:
        raise ValueError("empty")
    zeros = 0
    for ch in text:
        if ch == "1":
            zeros += 1
        else:
            break
    number = 0
    for ch in text:
        try:
            number = number * 58 + _B58_INDEX[ch]
        except KeyError as exc:
            raise ValueError("bad character") from exc
    if number:
        body = number.to_bytes((number.bit_length() + 7) // 8, "big")
    else:
        body = b""
    return b"\x00" * zeros + body


def b58encode(data: bytes) -> str:
    zeros = 0
    for byte in data:
        if byte == 0:
            zeros += 1
        else:
            break
    number = int.from_bytes(data, "big")
    out = []
    while number:
        number, rem = divmod(number, 58)
        out.append(_B58[rem])
    return "1" * zeros + "".join(reversed(out))


def looks_like_secret(text: str) -> bool:
    """True for a recovery phrase or an exported keypair. Never store these."""
    raw = (text or "").strip()
    if not raw:
        return False
    words = [word for word in raw.replace(",", " ").split() if word]
    if len(words) >= 12 and all(word.isalpha() for word in words):
        return True
    compact = "".join(raw.split())
    if _HEX_KEY.fullmatch(compact):
        return True
    if " " in raw:
        return False
    try:
        decoded = b58decode(compact)
    except ValueError:
        return False
    # Public addresses are 32 bytes. Wallet exports of the keypair are 64.
    return len(decoded) == 64


def is_solana_address(text: str) -> bool:
    raw = (text or "").strip()
    if not raw or looks_like_secret(raw):
        return False
    try:
        decoded = b58decode(raw)
    except ValueError:
        return False
    return len(decoded) == 32


def ui_amount(token_amount: dict | None) -> float:
    if not token_amount:
        return 0.0
    ui = token_amount.get("uiAmount")
    if isinstance(ui, (int, float)):
        return float(ui)
    text = token_amount.get("uiAmountString")
    if text not in (None, ""):
        return float(text)
    amount = token_amount.get("amount")
    decimals = token_amount.get("decimals")
    if amount is None or decimals is None:
        return 0.0
    return int(amount) / (10 ** int(decimals))


def mcap_multiple(hold_mcap: float | None, target_mcap: float | None) -> float | None:
    if hold_mcap is None or target_mcap is None:
        return None
    if hold_mcap <= 0 or target_mcap <= 0:
        return None
    return target_mcap / hold_mcap


def compare_value(usd: float, price_then: float | None, price_now: float | None) -> float | None:
    if price_then is None or price_now is None:
        return None
    if price_then <= 0 or price_now < 0:
        return None
    return usd / price_then * price_now


def _swap_usd(spent: dict, got: dict) -> float | None:
    for leg in (spent, got):
        if leg["mint"] in QUOTES and leg["usd"] is not None:
            return float(leg["usd"])
    if spent["usd"] is not None:
        return float(spent["usd"])
    if got["usd"] is not None:
        return float(got["usd"])
    return None


def classify_changes(changes: dict[str, float], prices: dict[str, float | None], dust_usd: float = 0.05) -> dict | None:
    """Turn a transaction's balance changes into one swap or one transfer out.

    Anything ambiguous (more than one coin in and one coin out) is skipped.
    """
    legs = []
    for mint, delta in changes.items():
        if abs(delta) < 1e-12:
            continue
        price = prices.get(mint)
        usd = None if price is None else abs(delta) * float(price)
        legs.append({"mint": mint, "delta": float(delta), "price": price, "usd": usd})

    material = []
    for leg in legs:
        if leg["usd"] is None or leg["usd"] >= dust_usd:
            material.append(leg)
    if not material:
        return None

    incoming = [leg for leg in material if leg["delta"] > 0]
    outgoing = [leg for leg in material if leg["delta"] < 0]
    if len(incoming) == 1 and len(outgoing) == 1:
        spent = outgoing[0]
        got = incoming[0]
        return {
            "kind": "swap",
            "spent_mint": spent["mint"],
            "spent_qty": abs(spent["delta"]),
            "got_mint": got["mint"],
            "got_qty": abs(got["delta"]),
            "usd": _swap_usd(spent, got),
        }
    if len(incoming) == 0 and len(outgoing) == 1:
        leg = outgoing[0]
        if leg["usd"] is None or leg["usd"] >= dust_usd:
            return {"kind": "transfer_out", "mint": leg["mint"], "qty": abs(leg["delta"])}
    return None


