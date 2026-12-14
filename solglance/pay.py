"""Solana Pay transfer requests: amounts, links and payment checks.

The card builds a request; the payer's own wallet signs and sends it. Nothing
here holds a key or submits a transaction.
"""

from __future__ import annotations

import secrets
from decimal import Decimal, InvalidOperation, ROUND_CEILING, ROUND_HALF_UP
from urllib.parse import quote

from solglance.logic import b58encode

SYSTEM_PROGRAM = "11111111111111111111111111111111"
TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"
USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v"
DEVNET_USDC_MINT = "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU"
FIATS = ("USD", "EUR", "GBP")
MAX_FIAT = Decimal("1000000")
MAX_TOKEN_QTY = Decimal("1000000000000")
# Every mint below is on Jupiter's verified list, on CoinGecko (top 250 by market
# cap) and its decimals were read from the mint account on mainnet.
TOKENS = {
    "SOL": {"mint": "So11111111111111111111111111111111111111112", "decimals": 9, "coin": "solana", "stable": False},
    "USDC": {"mint": USDC_MINT, "decimals": 6, "coin": "usd-coin", "stable": True},
    "USDT": {"mint": "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB", "decimals": 6, "coin": "tether", "stable": True},
    "JUP": {"mint": "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN", "decimals": 6, "coin": "jupiter-exchange-solana", "stable": False},
    "BONK": {"mint": "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263", "decimals": 5, "coin": "bonk", "stable": False},
    "PYTH": {"mint": "HZ1JovNiVvGrGNiiYvEozEVgZ58xaU3RKwX8eACQBCt3", "decimals": 6, "coin": "pyth-network", "stable": False},
    "JTO": {"mint": "jtojtomepa8beP8AuQc6eXt5FriJwfFMwQx2v2f9mCL", "decimals": 9, "coin": "jito-governance-token", "stable": False},
    "WIF": {"mint": "EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm", "decimals": 6, "coin": "dogwifcoin", "stable": False},
}
DEVNET_TOKENS = ("SOL", "USDC")
TOKEN_DECIMALS = {symbol: row["decimals"] for symbol, row in TOKENS.items()}
# Stablecoin quotes hold for 30 minutes, volatile ones for 5, then the card re-quotes.
STABLE_SECONDS = 30 * 60
VOLATILE_SECONDS = 5 * 60


def new_reference() -> str:
    """A fresh 32-byte public key in base58. It is not a secret."""
    return b58encode(secrets.token_bytes(32))


def fiat_amount(raw) -> Decimal:
    try:
        amount = Decimal(str(raw).strip())
    except (InvalidOperation, ValueError) as exc:
        raise ValueError("bad_amount") from exc
    if not amount.is_finite() or amount <= 0 or amount > MAX_FIAT:
        raise ValueError("bad_amount")
    return amount


def token_quantity(raw) -> Decimal:
    try:
        amount = Decimal(str(raw).strip())
    except (InvalidOperation, ValueError) as exc:
        raise ValueError("bad_amount") from exc
    if not amount.is_finite() or amount <= 0 or amount > MAX_TOKEN_QTY:
        raise ValueError("bad_amount")
    return amount


def token_amount(amount: Decimal, rate, token: str) -> str:
    if token not in TOKENS:
        raise ValueError("bad_token")
    try:
        price = Decimal(str(rate))
    except (InvalidOperation, ValueError) as exc:
        raise ValueError("bad_rate") from exc
    if not price.is_finite() or price <= 0:
        raise ValueError("bad_rate")
    # Round up at the token's own smallest unit so the seller is never short.
    # SOL quotes stop at six decimals so a phone wallet never truncates the
    # amount it reads from the Solana Pay URI.
    digits = 6 if token == "SOL" else TOKENS[token]["decimals"]
    step = Decimal(1).scaleb(-digits)
    qty = (amount / price).quantize(step, rounding=ROUND_CEILING)
    if qty <= 0:
        raise ValueError("bad_amount")
    return _plain(qty)


def token_seconds(token: str) -> int:
    if token not in TOKENS:
        raise ValueError("bad_token")
    return STABLE_SECONDS if TOKENS[token]["stable"] else VOLATILE_SECONDS


def token_coin(token: str) -> str:
    if token not in TOKENS:
        raise ValueError("bad_token")
    return TOKENS[token]["coin"]


def token_mint(token: str, network: str = "mainnet") -> str:
    if token not in TOKENS:
        raise ValueError("bad_token")
    if network == "devnet":
        if token not in DEVNET_TOKENS:
            raise ValueError("bad_token")
        return DEVNET_USDC_MINT if token == "USDC" else TOKENS[token]["mint"]
    return TOKENS[token]["mint"]


def usdc_mint(network: str = "mainnet") -> str:
    return DEVNET_USDC_MINT if network == "devnet" else USDC_MINT


def build_url(
    recipient: str,
    amount: str,
    reference: str,
    token: str = "SOL",
    label: str = "",
    message: str = "",
    mint: str = USDC_MINT,
) -> str:
    fields = [("amount", amount)]
    if token != "SOL":
        fields.append(("spl-token", mint))
    fields.append(("reference", reference))
    if label:
        fields.append(("label", label))
    if message:
        fields.append(("message", message))
    query = "&".join(quote(key, safe="") + "=" + quote(str(value), safe="") for key, value in fields)
    return "solana:" + quote(recipient, safe="") + "?" + query


def format_quantity(value, token: str) -> str:
    """A token amount in UI units, rounded up to the token's smallest unit."""
    if token not in TOKEN_DECIMALS:
        raise ValueError("bad_token")
    step = Decimal(1).scaleb(-TOKEN_DECIMALS[token])
    return _plain(Decimal(str(value)).quantize(step, rounding=ROUND_CEILING))


def _plain(value: Decimal) -> str:
    text = format(value, "f")
    if "." in text:
        text = text.rstrip("0").rstrip(".")
    return text


def _raw(amount: str, decimals: int) -> int:
    return int((Decimal(str(amount)) * (10 ** decimals)).to_integral_value(rounding=ROUND_HALF_UP))


def _account_keys(tx: dict) -> list[str]:
    message = ((tx.get("transaction") or {}).get("message") or {})
    keys = []
    for item in message.get("accountKeys") or []:
        key = item.get("pubkey") if isinstance(item, dict) else item
        if key:
            keys.append(key)
    loaded = ((tx.get("meta") or {}).get("loadedAddresses") or {})
    keys.extend(loaded.get("writable") or [])
    keys.extend(loaded.get("readonly") or [])
    return keys


def _token_rows(meta: dict, field: str) -> dict[int, dict]:
    rows = {}
    for row in meta.get(field) or []:
        index = row.get("accountIndex")
        if isinstance(index, int):
            rows[index] = row
    return rows


KNOWN_SYMBOLS = {row["mint"]: symbol for symbol, row in TOKENS.items()}
KNOWN_SYMBOLS[DEVNET_USDC_MINT] = "USDC"


def _short_mint(mint: str) -> str:
    return KNOWN_SYMBOLS.get(mint) or (mint[:4] + "…" if mint else "")


def _received_amount(raw: int, decimals: int) -> str:
    return _plain(Decimal(raw).scaleb(-decimals))


def inspect_payment(
    tx: dict | None, recipient: str, amount: str, token: str, mint: str = USDC_MINT
) -> dict | None:
    """Classify what a transaction did for this request.

    Outcomes: paid, underpaid, mismatch (token or recipient) and failed. None
    when the transaction holds no transfer this request could be about.
    """
    if not isinstance(tx, dict):
        return None
    meta = tx.get("meta") or {}
    body = tx.get("transaction") or {}
    signatures = body.get("signatures") or []
    signature = signatures[0] if signatures else ""
    instructions = ((body.get("message") or {}).get("instructions") or [])
    block_time = tx.get("blockTime")
    if meta.get("err"):
        return {"outcome": "failed", "signature": signature, "block_time": block_time}

    if token not in TOKENS:
        raise ValueError("bad_token")
    expected = token
    need = _raw(amount, TOKEN_DECIMALS[expected])
    keys = _account_keys(tx)
    pre = _token_rows(meta, "preTokenBalances")
    post = _token_rows(meta, "postTokenBalances")

    moves = []
    for ix in instructions:
        if not isinstance(ix, dict):
            continue
        program = ix.get("programId")
        parsed = ix.get("parsed")
        if not isinstance(parsed, dict):
            # A memo or other program can carry a plain-string parsed body.
            continue
        info = parsed.get("info") or {}
        kind = parsed.get("type")
        if program == SYSTEM_PROGRAM and kind == "transfer":
            try:
                raw = int(info.get("lamports"))
            except (TypeError, ValueError):
                continue
            moves.append(
                {
                    "token": "SOL",
                    "symbol": "SOL",
                    "decimals": TOKEN_DECIMALS["SOL"],
                    "raw": raw,
                    "to_recipient": info.get("destination") == recipient,
                }
            )
        elif program == TOKEN_PROGRAM and kind in ("transfer", "transferChecked"):
            destination = info.get("destination")
            if not destination or destination not in keys:
                continue
            index = keys.index(destination)
            row = post.get(index) or pre.get(index) or {}
            move_mint = info.get("mint") if kind == "transferChecked" else row.get("mint")
            if not move_mint:
                continue
            decimals = None
            if kind == "transferChecked":
                decimals = (info.get("tokenAmount") or {}).get("decimals")
            if decimals is None:
                decimals = (row.get("uiTokenAmount") or {}).get("decimals")
            try:
                decimals = int(decimals) if decimals is not None else 6
            except (TypeError, ValueError):
                decimals = 6
            raw = (info.get("tokenAmount") or {}).get("amount") if kind == "transferChecked" else info.get("amount")
            try:
                raw = int(raw)
            except (TypeError, ValueError):
                continue
            moves.append(
                {
                    "token": KNOWN_SYMBOLS.get(move_mint, "SPL"),
                    "symbol": _short_mint(move_mint),
                    "mint": move_mint,
                    "decimals": decimals,
                    "raw": raw,
                    "to_recipient": row.get("owner") == recipient,
                }
            )

    if not moves:
        return None

    def matches_expected(move: dict) -> bool:
        if expected == "SOL":
            return move["token"] == "SOL"
        return move.get("mint") == mint

    underpaid = None
    for move in moves:
        if not move["to_recipient"] or not matches_expected(move):
            continue
        received = _received_amount(move["raw"], move["decimals"])
        if move["raw"] >= need:
            extra = _received_amount(move["raw"] - need, move["decimals"])
            return {
                "outcome": "paid",
                "token": expected,
                "amount": received,
                "extra": "" if move["raw"] == need else extra,
                "signature": signature,
                "block_time": block_time,
            }
        if underpaid is None:
            underpaid = {
                "outcome": "underpaid",
                "token": expected,
                "amount": received,
                "requested": _plain(Decimal(str(amount))),
                "shortfall": _received_amount(need - move["raw"], TOKEN_DECIMALS[expected]),
                "signature": signature,
                "block_time": block_time,
            }
    if underpaid is not None:
        return underpaid

    wrong_token = next((m for m in moves if m["to_recipient"]), None)
    if wrong_token is not None:
        return {
            "outcome": "mismatch",
            "reason": "token",
            "received": {
                "amount": _received_amount(wrong_token["raw"], wrong_token["decimals"]),
                "symbol": wrong_token["symbol"],
                "token": wrong_token["token"],
            },
            "signature": signature,
            "block_time": block_time,
        }
    wrong_place = moves[0]
    return {
        "outcome": "mismatch",
        "reason": "recipient",
        "received": {
            "amount": _received_amount(wrong_place["raw"], wrong_place["decimals"]),
            "symbol": wrong_place["symbol"],
            "token": wrong_place["token"],
        },
        "signature": signature,
        "block_time": block_time,
    }


# Phantom Mobile can drop the reference account from a simple transfer. A
# recent transfer of the right token to the recipient is still that payment;
# allow for wallet decimal truncation but nothing larger than a 5% overpay.
MOBILE_SHORTFALL = Decimal("0.995")
MOBILE_EXCESS = Decimal("1.05")


def validate_recipient_payment(
    tx: dict | None, recipient: str, amount: str, token: str, mint: str = USDC_MINT
) -> dict | None:
    """A settled payment for this request when the money carried no reference.

    Only the amount window differs from `validate_payment`: mobile wallets may
    truncate the last decimals, and a much larger transfer is someone else's.
    """
    found = inspect_payment(tx, recipient, amount, token, mint)
    if not found or found.get("outcome") not in ("paid", "underpaid"):
        return None
    need = Decimal(str(amount))
    received = Decimal(str(found["amount"]))
    if need <= 0 or received < need * MOBILE_SHORTFALL or received > need * MOBILE_EXCESS:
        return None
    return {
        "token": found["token"],
        "amount": found["amount"],
        "signature": found["signature"],
        "block_time": found.get("block_time"),
        "extra": found.get("extra", "") if found.get("outcome") == "paid" else "",
    }


def validate_payment(tx: dict | None, recipient: str, amount: str, token: str) -> dict | None:
    """Only the settled case: at least `amount` of `token` to `recipient`."""
    found = inspect_payment(tx, recipient, amount, token)
    if not found or found.get("outcome") != "paid":
        return None
    return {
        "token": found["token"],
        "amount": found["amount"],
        "signature": found["signature"],
        "block_time": found.get("block_time"),
        "extra": found.get("extra", ""),
    }
