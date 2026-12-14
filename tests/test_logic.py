"""Offline checks for address handling and trade profit."""

import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from solglance.logic import (  # noqa: E402
    classify_changes,
    compare_value,
    is_solana_address,
    looks_like_secret,
    mcap_multiple,
    ui_amount,
)
from solglance.solana import parse_tx as parse_solana_tx  # noqa: E402

WALLET = "FCjWV8NQraH5j9xqPVm3i7gH92dkybGTGCoGuza6n8Qa"


class AddressTests(unittest.TestCase):
    def test_public_address(self):
        self.assertTrue(is_solana_address(WALLET))

    def test_phrase_is_secret(self):
        phrase = "alpha beta gamma delta epsilon zeta eta theta iota kappa lambda mu"
        self.assertTrue(looks_like_secret(phrase))
        self.assertFalse(is_solana_address(phrase))

    def test_keypair_length_is_secret(self):
        secret = "1" * 64
        self.assertTrue(looks_like_secret(secret))
        self.assertFalse(is_solana_address(secret))

    def test_hex_key_is_secret(self):
        self.assertTrue(looks_like_secret("ab" * 32))

    def test_junk(self):
        self.assertFalse(is_solana_address("hello"))
        self.assertFalse(is_solana_address(""))


class MathTests(unittest.TestCase):
    def test_ui_amount_none_uses_string(self):
        self.assertEqual(ui_amount({"uiAmount": None, "uiAmountString": "0", "amount": "0", "decimals": 6}), 0)

    def test_compare_and_mcap(self):
        self.assertAlmostEqual(compare_value(1000, 2, 5), 2500)
        self.assertIsNone(compare_value(1000, None, 5))
        self.assertAlmostEqual(mcap_multiple(100, 2500), 25)
        self.assertIsNone(mcap_multiple(0, 10))
        self.assertIsNone(mcap_multiple(None, 10))

    def test_classify_priced_swap_and_ignore_dust(self):
        changes = {"SOL": 0.5, "BONK": -1000, "DUST": 1}
        prices = {"SOL": 100, "BONK": None, "DUST": 0.001}
        event = classify_changes(changes, prices)
        self.assertEqual(event["kind"], "swap")
        self.assertEqual(event["got_mint"], "SOL")
        self.assertAlmostEqual(event["usd"], 50)

    def test_classify_ambiguous_is_skipped(self):
        changes = {"SOL": -1, "BONK": 10, "WIF": 2}
        prices = {"SOL": 100, "BONK": 1, "WIF": 1}
        self.assertIsNone(classify_changes(changes, prices))


class ParseTests(unittest.TestCase):
    def test_real_shape_sell(self):
        tx = {
            "blockTime": 1796400649,
            "transaction": {"message": {"accountKeys": [{"pubkey": WALLET, "signer": True}]}},
            "meta": {
                "err": None,
                "fee": 13858,
                "preBalances": [48078274],
                "postBalances": [994249643],
                "preTokenBalances": [
                    {
                        "owner": WALLET,
                        "mint": "BB843oCDKgqZyQXiGfF5RAHF1ZYsEBQx8oxGq5dPZqHq",
                        "uiTokenAmount": {
                            "amount": "310682261962",
                            "decimals": 6,
                            "uiAmount": 310682.261962,
                            "uiAmountString": "310682.261962",
                        },
                    }
                ],
                "postTokenBalances": [
                    {
                        "owner": WALLET,
                        "mint": "BB843oCDKgqZyQXiGfF5RAHF1ZYsEBQx8oxGq5dPZqHq",
                        "uiTokenAmount": {
                            "amount": "0",
                            "decimals": 6,
                            "uiAmount": None,
                            "uiAmountString": "0",
                        },
                    }
                ],
            },
        }
        parsed = parse_solana_tx(tx, WALLET)
        self.assertAlmostEqual(parsed["changes"]["SOL"], 0.946185227, places=6)
        self.assertAlmostEqual(parsed["changes"]["BB843oCDKgqZyQXiGfF5RAHF1ZYsEBQx8oxGq5dPZqHq"], -310682.261962, places=3)

    def test_failed_tx_ignored(self):
        self.assertIsNone(parse_solana_tx({"meta": {"err": {"InstructionError": [0, "Oops"]}}}, WALLET))


if __name__ == "__main__":
    unittest.main()
