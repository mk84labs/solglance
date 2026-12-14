"""Payment status outcomes across several reference signatures."""

import json
import sys
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from solglance import pay  # noqa: E402
from solglance.cache import FileCache  # noqa: E402
from solglance.service import Service  # noqa: E402

FIXTURES = Path(__file__).resolve().parent / "fixtures"
REF = "E9Kp2vBzUoJqvYqYzHn1TzS4vB7wC9oPqR2sT3uV4wX5"
RECIPIENT = "FCjWV8NQraH5j9xqPVm3i7gH92dkybGTGCoGuza6n8Qa"
QUERY = {"reference": REF, "recipient": RECIPIENT, "amount": "0.05", "token": "SOL"}


def load(name: str) -> dict:
    return json.loads((FIXTURES / name).read_text(encoding="utf-8"))


class FakeSol:
    def __init__(self, txs: dict):
        self.txs = txs
        self.calls = 0

    def signatures(self, reference, limit):
        return [{"signature": key} for key in self.txs]

    def transaction(self, signature):
        self.calls += 1
        return self.txs[signature]


def service(txs: dict) -> Service:
    tmp = tempfile.TemporaryDirectory()
    cache = FileCache(Path(tmp.name))
    svc = Service(SimpleNamespace(plan="demo", public=False), None, FakeSol(txs), cache)
    svc._tmp = tmp
    return svc


BLOCK = 1796800000


class PhantomSol:
    """Phantom Mobile drops the reference key, so only the recipient has the tx."""

    def __init__(self, txs: dict, rows: dict):
        self.txs = txs
        self.rows = rows
        self.calls = 0
        self.lookups = []

    def signatures(self, address, limit):
        self.lookups.append((address, limit))
        return self.rows.get(address, [])[:limit]

    def transaction(self, signature):
        self.calls += 1
        return self.txs.get(signature)


def phantom_service(rows: dict, txs: dict):
    tmp = tempfile.TemporaryDirectory()
    sol = PhantomSol(txs, rows)
    svc = Service(SimpleNamespace(plan="demo", public=False), None, sol, FileCache(Path(tmp.name)))
    svc._tmp = tmp
    return svc, sol


class StatusTests(unittest.TestCase):
    def test_waiting_when_nothing_landed(self):
        self.assertEqual(service({}).payment_status(QUERY)["state"], "waiting")

    def test_paid(self):
        out = service({"s1": load("pay-sol-valid.json")}).payment_status(QUERY)
        self.assertEqual(out["state"], "paid")
        self.assertEqual(out["payment"]["amount"], "0.05")
        self.assertEqual(out["payment"]["extra"], "")
        self.assertEqual(out["payment"]["token"], "SOL")

    def test_failed_only(self):
        tx = load("pay-sol-valid.json")
        tx["meta"]["err"] = {"InstructionError": [0, {"Custom": 1}]}
        out = service({"s1": tx}).payment_status(QUERY)
        self.assertEqual(out["state"], "failed")

    def test_a_later_paid_wins_over_a_failed_attempt(self):
        failed = load("pay-sol-valid.json")
        failed["meta"]["err"] = {"InstructionError": [0, {"Custom": 1}]}
        out = service({"a": failed, "b": load("pay-sol-valid.json")}).payment_status(QUERY)
        self.assertEqual(out["state"], "paid")

    def test_underpaid(self):
        out = service({"s1": load("pay-sol-too-small.json")}).payment_status(QUERY)
        self.assertEqual(out["state"], "underpaid")
        self.assertEqual(out["amount"], "0.001")
        self.assertEqual(out["requested"], "0.05")
        self.assertEqual(out["shortfall"], "0.049")

    def test_recipient_mismatch(self):
        out = service({"s1": load("pay-sol-wrong-recipient.json")}).payment_status(QUERY)
        self.assertEqual(out["state"], "mismatch")
        self.assertEqual(out["reason"], "recipient")
        self.assertEqual(out["received"]["amount"], "0.05")

    def test_token_mismatch(self):
        query = dict(QUERY, amount="12.5", token="USDC")
        out = service({"s1": load("pay-usdc-wrong-mint.json")}).payment_status(query)
        self.assertEqual(out["state"], "mismatch")
        self.assertEqual(out["reason"], "token")
        self.assertEqual(out["received"]["symbol"], "USDT")

    def test_devnet_uses_its_own_rpc_and_mint(self):
        tx = load("pay-usdc-valid.json")
        text = json.dumps(tx).replace(pay.USDC_MINT, pay.DEVNET_USDC_MINT)
        devnet_tx = json.loads(text)
        svc = service({})
        svc.sol_devnet = FakeSol({"d1": devnet_tx})
        query = dict(QUERY, amount="12.5", token="USDC", network="devnet")
        self.assertEqual(svc.payment_status(query)["state"], "paid")
        self.assertEqual(svc.sol.calls, 0)
        # the same devnet-minted transfer is a token mismatch on mainnet
        main_query = dict(query, network="mainnet")
        svc2 = service({"m1": devnet_tx})
        self.assertEqual(svc2.payment_status(main_query)["state"], "mismatch")

    def test_paid_result_is_cached(self):
        svc = service({"s1": load("pay-sol-valid.json")})
        svc.payment_status(QUERY)
        calls = svc.sol.calls
        self.assertEqual(svc.payment_status(QUERY)["state"], "paid")
        self.assertEqual(svc.sol.calls, calls)


class PhantomMobileTests(unittest.TestCase):
    """A reference-less transfer is found on the recipient, but only when fresh."""

    def query(self, created_at=BLOCK - 30):
        return dict(QUERY, created_at=str(created_at))

    def test_reference_less_transfer_is_matched_on_the_recipient(self):
        tx = load("pay-sol-valid.json")
        rows = {RECIPIENT: [{"signature": "s1", "blockTime": BLOCK, "err": None}]}
        svc, sol = phantom_service(rows, {"s1": tx})
        out = svc.payment_status(self.query())
        self.assertEqual(out["state"], "paid")
        self.assertEqual(out["payment"]["amount"], "0.05")
        self.assertEqual(out["payment"]["token"], "SOL")
        self.assertEqual(out["payment"]["signature"], tx["transaction"]["signatures"][0])
        self.assertIn((REF, 6), sol.lookups)

    def test_transfers_older_than_the_quote_are_skipped(self):
        rows = {RECIPIENT: [{"signature": "s1", "blockTime": BLOCK - 120, "err": None}]}
        svc, sol = phantom_service(rows, {"s1": load("pay-sol-valid.json")})
        self.assertEqual(svc.payment_status(self.query(created_at=BLOCK))["state"], "waiting")
        self.assertEqual(sol.calls, 0)

    def test_failed_recipient_transfer_is_skipped(self):
        rows = {RECIPIENT: [{"signature": "s1", "blockTime": BLOCK, "err": {"Custom": 1}}]}
        svc, sol = phantom_service(rows, {"s1": load("pay-sol-valid.json")})
        self.assertEqual(svc.payment_status(self.query())["state"], "waiting")
        self.assertEqual(sol.calls, 0)

    def test_the_fallback_needs_created_at(self):
        rows = {RECIPIENT: [{"signature": "s1", "blockTime": BLOCK, "err": None}]}
        svc, sol = phantom_service(rows, {"s1": load("pay-sol-valid.json")})
        self.assertEqual(svc.payment_status(QUERY)["state"], "waiting")
        self.assertEqual(sol.lookups, [(REF, 6)])

    def test_a_small_wallet_rounding_shortfall_still_pays(self):
        tx = load("pay-sol-valid.json")
        tx["transaction"]["message"]["instructions"][0]["parsed"]["info"]["lamports"] = 49800000
        rows = {RECIPIENT: [{"signature": "s1", "blockTime": BLOCK, "err": None}]}
        svc, _ = phantom_service(rows, {"s1": tx})
        out = svc.payment_status(self.query())
        self.assertEqual(out["state"], "paid")
        self.assertEqual(out["payment"]["amount"], "0.0498")

    def test_a_much_larger_transfer_is_not_this_payment(self):
        tx = load("pay-sol-valid.json")
        tx["transaction"]["message"]["instructions"][0]["parsed"]["info"]["lamports"] = 60000000
        rows = {RECIPIENT: [{"signature": "s1", "blockTime": BLOCK, "err": None}]}
        svc, _ = phantom_service(rows, {"s1": tx})
        self.assertEqual(svc.payment_status(self.query())["state"], "waiting")

    def test_a_wrong_token_transfer_never_matches(self):
        tx = load("pay-usdc-wrong-mint.json")
        rows = {RECIPIENT: [{"signature": "s1", "blockTime": BLOCK, "err": None}]}
        svc, _ = phantom_service(rows, {"s1": tx})
        query = dict(QUERY, amount="12.5", token="USDC", created_at=str(BLOCK - 30))
        self.assertEqual(svc.payment_status(query)["state"], "waiting")


if __name__ == "__main__":
    unittest.main()
