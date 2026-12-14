"""Demo faucet: transfer layout, key storage and endpoint limits."""

import base64
import json
import os
import sys
import tempfile
import threading
import time
import unittest
import urllib.error
import urllib.request
from decimal import Decimal
from pathlib import Path
from types import SimpleNamespace
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import solglance.server as server_module  # noqa: E402
from solders.hash import Hash  # noqa: E402
from solders.keypair import Keypair  # noqa: E402
from solders.pubkey import Pubkey  # noqa: E402
from solders.transaction import Transaction  # noqa: E402

from solglance import faucet  # noqa: E402
from solglance.errors import UpstreamError  # noqa: E402
from solglance.logic import b58decode, b58encode  # noqa: E402
from solglance.server import make_server  # noqa: E402

RECIPIENT = "FCjWV8NQraH5j9xqPVm3i7gH92dkybGTGCoGuza6n8Qa"


class FundSendTests(unittest.TestCase):
    def test_fund_signs_a_transfer_with_solders(self):
        seed = bytes(range(32))
        blockhash = "11111111111111111111111111111111"
        sent = {}

        class StubSol:
            def call(self, method, params, timeout=30):
                if method == "getBalance":
                    return {"value": 10**9}
                if method == "getLatestBlockhash":
                    return {"value": {"blockhash": blockhash}}
                if method == "sendTransaction":
                    sent["tx"] = params[0]
                    return "sig-1"
                raise AssertionError(method)

        with mock.patch.dict(os.environ, {"SOLGLANCE_DEMO_FAUCET_KEY": b58encode(seed)}):
            out = faucet.fund(StubSol(), RECIPIENT, 20_000_000)
        self.assertEqual(out["signature"], "sig-1")
        self.assertEqual(out["amount"], "0.02")
        self.assertEqual(out["lamports"], 20_000_000)
        self.assertEqual(out["from"], str(Keypair.from_seed(seed).pubkey()))
        transaction = Transaction.from_bytes(base64.b64decode(sent["tx"]))
        payer = Keypair.from_seed(seed)
        self.assertEqual(transaction.message.account_keys[0], payer.pubkey())
        self.assertEqual(transaction.message.account_keys[1], Pubkey.from_string(RECIPIENT))
        self.assertEqual(transaction.message.recent_blockhash, Hash.from_string(blockhash))
        self.assertEqual(len(transaction.signatures), 1)
        self.assertEqual(transaction.signatures[0], payer.sign_message(bytes(transaction.message)))
        data = bytes(transaction.message.instructions[0].data)
        self.assertEqual(len(data), 12)
        self.assertEqual(int.from_bytes(data[4:12], "little"), 20_000_000)

    def test_an_empty_faucet_is_reported(self):
        class EmptySol:
            def call(self, method, params, timeout=30):
                return {"value": 0} if method == "getBalance" else None

        with mock.patch.dict(os.environ, {"SOLGLANCE_DEMO_FAUCET_KEY": b58encode(bytes(range(32)))}):
            with self.assertRaises(UpstreamError) as caught:
                faucet.fund(EmptySol(), RECIPIENT, 20_000_000)
        self.assertEqual(caught.exception.code, "faucet_empty")

    def test_a_low_faucet_is_not_called_empty(self):
        class LowSol:
            def call(self, method, params, timeout=30):
                return {"value": 20_000_000} if method == "getBalance" else None

        with mock.patch.dict(os.environ, {"SOLGLANCE_DEMO_FAUCET_KEY": b58encode(bytes(range(32)))}):
            with self.assertRaises(UpstreamError) as caught:
                faucet.fund(LowSol(), RECIPIENT, 25_000_000)
        self.assertEqual(caught.exception.code, "faucet_low")

    def test_missing_solders_is_a_clean_error(self):
        blocked = {name: None for name in ("solders", "solders.hash", "solders.keypair",
                                            "solders.pubkey", "solders.system_program", "solders.transaction")}
        with mock.patch.dict(sys.modules, blocked):
            with self.assertRaises(UpstreamError) as caught:
                faucet._solders()
        self.assertEqual(caught.exception.code, "faucet_off")

    def test_a_bad_amount_is_rejected(self):
        with mock.patch.dict(os.environ, {"SOLGLANCE_DEMO_FAUCET_KEY": b58encode(bytes(range(32)))}):
            for amount in (0, -1, faucet.MAX_LAMPORTS + 1):
                with self.assertRaises(ValueError):
                    faucet.fund(object(), RECIPIENT, amount)


class KeyStorageTests(unittest.TestCase):
    def test_generates_a_local_key_file(self):
        with tempfile.TemporaryDirectory() as tmp:
            with mock.patch.dict(os.environ, {}, clear=False):
                os.environ.pop("SOLGLANCE_DEMO_FAUCET_KEY", None)
                faucet.faucet_address(Path(tmp))
            data = json.loads((Path(tmp) / "keys" / "devnet-faucet.json").read_text(encoding="utf-8"))
            seed = b58decode(data["secret"])
            self.assertEqual(data["public"], str(Keypair.from_seed(seed).pubkey()))
            self.assertEqual(faucet.faucet_address(Path(tmp)), data["public"])

    def test_environment_seed_wins(self):
        seed = bytes(range(32))
        with mock.patch.dict(os.environ, {"SOLGLANCE_DEMO_FAUCET_KEY": b58encode(seed)}):
            keypair = faucet.faucet_keypair(Path(tempfile.gettempdir()))
        self.assertEqual(bytes(keypair), bytes(Keypair.from_seed(seed)))


class StubService:
    def __init__(self, error=None, confirmed=True):
        self.cfg = SimpleNamespace(plan="public", public=False)
        self.calls = 0
        self.error = error
        self.confirmed = confirmed
        self.amounts = []

    def devnet_fund(self, address, lamports):
        self.calls += 1
        self.amounts.append(lamports)
        if self.error:
            raise self.error
        return {"ok": True, "signature": "sig", "amount": "0.02", "lamports": lamports}

    def devnet_signature_status(self, signature):
        return {"ok": True, "status": "confirmed" if self.confirmed else "", "confirmed": self.confirmed, "err": False}


class FundEndpointTests(unittest.TestCase):
    def start(self, error=None, confirmed=True):
        stub = StubService(error, confirmed)
        srv = make_server(stub, 0)
        port = srv.server_address[1]
        thread = threading.Thread(target=srv.serve_forever, daemon=True)
        thread.start()
        self.addCleanup(srv.server_close)
        self.addCleanup(srv.shutdown)
        return stub, srv, f"http://127.0.0.1:{port}"

    def post(self, base, body, path="/api/devnet/fund"):
        data = json.dumps(body).encode()
        request = urllib.request.Request(base + path, data=data, method="POST")
        request.add_header("content-type", "application/json")
        try:
            with urllib.request.urlopen(request, timeout=10) as response:
                return response.status, json.loads(response.read().decode())
        except urllib.error.HTTPError as exc:
            return exc.code, json.loads(exc.read().decode() or "{}")

    def fund(self, base, amount="0.02"):
        return self.post(base, {"address": RECIPIENT, "network": "devnet", "amount": amount})

    def test_six_per_hour_then_limited(self):
        stub, _, base = self.start()
        for _ in range(server_module.FUND_PER_HOUR):
            status, data = self.fund(base)
            self.assertEqual(status, 200, data)
        status, data = self.fund(base)
        self.assertEqual(status, 429)
        self.assertEqual(data["error"], "fund_limit")
        self.assertGreater(data["retry_after"], 0)
        self.assertEqual(stub.calls, server_module.FUND_PER_HOUR)

    def test_the_fund_covers_the_payment_plus_a_fee(self):
        stub, _, base = self.start()
        status, data = self.fund(base, "0.1")
        self.assertEqual(status, 200, data)
        self.assertEqual(stub.amounts, [101_000_000])
        self.assertTrue(data.get("ticket"))
        status, data = self.fund(base, "0.249")
        self.assertEqual(status, 200, data)
        self.assertEqual(stub.amounts[-1], 250_000_000)

    def test_an_amount_over_the_cap_is_refused(self):
        stub, _, base = self.start()
        status, data = self.fund(base, "0.3")
        self.assertEqual(status, 400)
        self.assertEqual(data["error"], "amount_too_large")
        self.assertEqual(stub.calls, 0)

    def test_devnet_only(self):
        stub, _, base = self.start()
        status, data = self.post(base, {"address": RECIPIENT, "network": "mainnet", "amount": "0.02"})
        self.assertEqual(status, 400)
        self.assertEqual(data["error"], "bad_network")
        self.assertEqual(stub.calls, 0)

    def test_daily_cap(self):
        stub, srv, base = self.start()
        now = time.monotonic()
        day = time.strftime("%Y-%m-%d")
        srv.fund_spends = [
            {"ip": f"10.0.0.{index}", "sol": Decimal("0.001"), "at": now, "day": day, "signature": "sig"}
            for index in range(server_module.FUND_PER_DAY)
        ]
        status, data = self.fund(base)
        self.assertEqual(status, 429)
        self.assertEqual(data["error"], "fund_limit")
        self.assertEqual(stub.calls, 0)

    def test_a_cancelled_fund_still_counts(self):
        stub, srv, base = self.start()
        status, data = self.fund(base)
        self.assertEqual(status, 200, data)
        status, _ = self.post(base, {"ticket": data["ticket"]}, "/api/devnet/fund/cancel")
        self.assertEqual(status, 200)
        self.assertEqual(len(srv.fund_spends), 1)
        self.assertEqual(srv.fund_pending, {})

    def test_fund_cancel_loop_cannot_bypass_the_cap(self):
        stub, srv, base = self.start()
        for _ in range(server_module.FUND_PER_HOUR):
            status, data = self.fund(base)
            self.assertEqual(status, 200, data)
            status, _ = self.post(base, {"ticket": data["ticket"]}, "/api/devnet/fund/cancel")
            self.assertEqual(status, 200)
        status, data = self.fund(base)
        self.assertEqual(status, 429)
        self.assertEqual(data["error"], "fund_limit")
        self.assertEqual(stub.calls, server_module.FUND_PER_HOUR)

    def test_a_fund_is_counted_as_soon_as_it_is_sent(self):
        stub, srv, base = self.start()
        status, data = self.fund(base)
        self.assertEqual(status, 200, data)
        self.assertEqual(len(srv.fund_spends), 1)
        self.assertEqual(srv.fund_spends[0]["signature"], "sig")
        self.assertEqual(srv.fund_pending, {})
        status, done = self.post(base, {"ticket": data["ticket"]}, "/api/devnet/fund/confirm")
        self.assertEqual(status, 200)
        self.assertTrue(done["counted"])
        self.assertEqual(len(srv.fund_spends), 1)

    def test_skipping_confirm_still_counts(self):
        stub, srv, base = self.start(confirmed=False)
        for _ in range(server_module.FUND_PER_HOUR):
            status, data = self.fund(base)
            self.assertEqual(status, 200, data)
        self.assertEqual(len(srv.fund_spends), server_module.FUND_PER_HOUR)
        status, data = self.fund(base)
        self.assertEqual(status, 429)
        self.assertEqual(data["error"], "fund_limit")

    def test_a_failed_send_is_not_counted(self):
        _, srv, base = self.start(UpstreamError("faucet_low", "low"))
        status, data = self.fund(base)
        self.assertEqual(status, 503)
        self.assertEqual(srv.fund_spends, [])
        self.assertEqual(srv.fund_pending, {})

    def test_empty_faucet_falls_back(self):
        _, _, base = self.start(UpstreamError("faucet_empty", "empty"))
        status, data = self.fund(base)
        self.assertEqual(status, 503)
        self.assertEqual(data["error"], "faucet_empty")

    def test_a_low_faucet_has_its_own_error(self):
        _, _, base = self.start(UpstreamError("faucet_low", "low"))
        status, data = self.fund(base)
        self.assertEqual(status, 503)
        self.assertEqual(data["error"], "faucet_low")

    def test_a_faucet_without_solders_returns_json(self):
        _, _, base = self.start(UpstreamError("faucet_off", "no solders"))
        status, data = self.fund(base)
        self.assertEqual(status, 503)
        self.assertEqual(data["error"], "faucet_off")


if __name__ == "__main__":
    unittest.main()
