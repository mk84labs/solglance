"""Demo faucet: a local devnet keypair that funds a test wallet with 0.02 SOL.

The secret lives in SOLGLANCE_DEMO_FAUCET_KEY or keys/devnet-faucet.json (both
kept out of git) and is never logged or returned. Only its public address is.
"""

from __future__ import annotations

import base64
import json
import logging
import os
import secrets
import time
from decimal import Decimal
from pathlib import Path

from solglance.config import ROOT
from solglance.errors import UpstreamError
from solglance.logic import b58decode, b58encode

log = logging.getLogger("solglance")

FAUCET_FEE_MARGIN = 10_000
FAUCET_LOW_LAMPORTS = 10_000_000
MAX_LAMPORTS = 250_000_000


def _read_seed(path: Path) -> bytes | None:
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    try:
        seed = b58decode(str(data.get("secret") or ""))
    except ValueError:
        return None
    return seed if len(seed) == 32 else None


def _solders():
    """Imported on first use: the app must start on a stdlib-only Python."""
    try:
        from solders.hash import Hash
        from solders.keypair import Keypair
        from solders.pubkey import Pubkey
        from solders.system_program import TransferParams, transfer
        from solders.transaction import Transaction
    except ImportError as exc:
        raise UpstreamError("faucet_off", "The demo faucet needs the solders package") from exc
    return Hash, Keypair, Pubkey, TransferParams, transfer, Transaction


def faucet_keypair(root: Path | None = None) -> Keypair:
    _, Keypair, _, _, _, _ = _solders()
    env = os.environ.get("SOLGLANCE_DEMO_FAUCET_KEY", "").strip()
    if env:
        try:
            seed = b58decode(env)
        except ValueError as exc:
            raise ValueError("bad_faucet_key") from exc
        if len(seed) != 32:
            raise ValueError("bad_faucet_key")
        return Keypair.from_seed(seed)
    path = (root or ROOT) / "keys" / "devnet-faucet.json"
    seed = _read_seed(path)
    if seed is not None:
        return Keypair.from_seed(seed)
    seed = secrets.token_bytes(32)
    keypair = Keypair.from_seed(seed)
    public = str(keypair.pubkey())
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(
            json.dumps({"secret": b58encode(seed), "public": public, "created": int(time.time())}),
            encoding="utf-8",
        )
    except OSError as exc:
        log.warning("could not save the demo faucet key: %s", exc.__class__.__name__)
    log.info("Demo faucet public address: %s", public)
    return keypair


def faucet_address(root: Path | None = None) -> str:
    return str(faucet_keypair(root).pubkey())


def fund(sol, address: str, lamports: int) -> dict:
    """Send `lamports` devnet SOL from the demo faucet to `address`."""
    amount = int(lamports)
    if amount <= 0 or amount > MAX_LAMPORTS:
        raise ValueError("bad_amount")
    Hash, _, Pubkey, TransferParams, transfer, Transaction = _solders()
    payer = faucet_keypair()
    payer_text = str(payer.pubkey())
    balance = sol.call("getBalance", [payer_text], timeout=20) or {}
    available = int((balance or {}).get("value") or 0)
    if available < amount + FAUCET_FEE_MARGIN:
        if available < FAUCET_LOW_LAMPORTS:
            raise UpstreamError("faucet_empty", "The demo faucet is empty")
        raise UpstreamError("faucet_low", "The demo faucet cannot cover this amount right now")
    latest = sol.call("getLatestBlockhash", [{"commitment": "confirmed"}], timeout=20) or {}
    blockhash_text = str(((latest.get("value") or {}).get("blockhash")) or "")
    if not blockhash_text:
        raise UpstreamError("network", "Devnet did not return a blockhash")
    instruction = transfer(
        TransferParams(
            from_pubkey=payer.pubkey(),
            to_pubkey=Pubkey.from_string(address),
            lamports=amount,
        )
    )
    transaction = Transaction.new_signed_with_payer(
        [instruction], payer.pubkey(), [payer], Hash.from_string(blockhash_text)
    )
    signature = sol.call(
        "sendTransaction",
        [base64.b64encode(bytes(transaction)).decode("ascii"), {"encoding": "base64", "preflightCommitment": "confirmed"}],
        timeout=30,
    )
    amount_text = format(Decimal(amount).scaleb(-9), "f").rstrip("0").rstrip(".")
    return {"ok": True, "signature": signature, "amount": amount_text, "lamports": amount, "from": payer_text}
