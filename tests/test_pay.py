"""Offline checks for Solana Pay links, fiat conversion and payment validation."""

import json
import sys
import tempfile
import unittest
from decimal import Decimal
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from solglance.cache import FileCache  # noqa: E402
from solglance.logic import b58decode, b58encode, is_solana_address  # noqa: E402
from solglance.solana import Solana  # noqa: E402
from solglance.pay import (  # noqa: E402
    DEVNET_USDC_MINT,
    TOKENS,
    TOKEN_PROGRAM,
    USDC_MINT,
    build_url,
    fiat_amount,
    inspect_payment,
    new_reference,
    token_amount,
    token_mint,
    token_quantity,
    validate_payment,
)

FIXTURES = Path(__file__).resolve().parent / "fixtures"
RECIPIENT = "FCjWV8NQraH5j9xqPVm3i7gH92dkybGTGCoGuza6n8Qa"
REFERENCE = "E9Kp2vBzUoJqvYqYzHn1TzS4vB7wC9oPqR2sT3uV4wX5"


def load(name: str) -> dict:
    return json.loads((FIXTURES / name).read_text(encoding="utf-8"))


class Base58Tests(unittest.TestCase):
    def test_known_vector(self):
        self.assertEqual(b58encode(b"hello world"), "StV1DL6CwTryKyV")
        self.assertEqual(b58decode("StV1DL6CwTryKyV"), b"hello world")

    def test_leading_zero_bytes(self):
        self.assertEqual(b58encode(b"\x00" * 32), "1" * 32)
        self.assertEqual(b58decode("1" * 32), b"\x00" * 32)

    def test_empty(self):
        self.assertEqual(b58encode(b""), "")
        with self.assertRaises(ValueError):
            b58decode("")

    def test_round_trip(self):
        data = bytes(range(1, 33))
        self.assertEqual(b58decode(b58encode(data)), data)

    def test_reference_is_a_fresh_public_key(self):
        first = new_reference()
        second = new_reference()
        self.assertNotEqual(first, second)
        self.assertTrue(is_solana_address(first))
        self.assertEqual(len(b58decode(first)), 32)


class UrlTests(unittest.TestCase):
    def test_sol_link(self):
        url = build_url(RECIPIENT, "0.05", REFERENCE)
        self.assertEqual(url, "solana:" + RECIPIENT + "?amount=0.05&reference=" + REFERENCE)

    def test_usdc_link_has_mint(self):
        url = build_url(RECIPIENT, "12.5", REFERENCE, token="USDC")
        self.assertEqual(
            url,
            "solana:" + RECIPIENT + "?amount=12.5&spl-token=" + USDC_MINT + "&reference=" + REFERENCE,
        )

    def test_label_and_message_are_encoded(self):
        url = build_url(RECIPIENT, "1", REFERENCE, label="Coffee & tea", message="Table 4, 2 p.m.")
        self.assertIn("label=Coffee%20%26%20tea", url)
        self.assertIn("message=Table%204%2C%202%20p.m.", url)
        self.assertTrue(url.startswith("solana:" + RECIPIENT + "?amount=1&reference=" + REFERENCE))

    def test_empty_label_is_omitted(self):
        self.assertNotIn("label=", build_url(RECIPIENT, "1", REFERENCE, label="", message=""))


class ConversionTests(unittest.TestCase):
    def test_fiat_amount_rejects_junk(self):
        for raw in ("0", "-3", "abc", "", "1e40"):
            with self.assertRaises(ValueError):
                fiat_amount(raw)
        self.assertEqual(fiat_amount("12.50"), Decimal("12.50"))

    def test_token_quantity_rejects_junk(self):
        for raw in ("0", "-1", "x", ""):
            with self.assertRaises(ValueError):
                token_quantity(raw)

    def test_simple_conversion(self):
        self.assertEqual(token_amount(Decimal("100"), 200, "SOL"), "0.5")
        self.assertEqual(token_amount(Decimal("50"), 1, "USDC"), "50")

    def test_sol_rounds_up_at_six_decimals(self):
        self.assertEqual(token_amount(Decimal("1"), 3, "SOL"), "0.333334")
        self.assertEqual(token_amount(Decimal("2"), 3, "SOL"), "0.666667")

    def test_sol_quote_keeps_the_uri_short(self):
        self.assertEqual(token_amount(Decimal("1"), Decimal("56.59"), "SOL"), "0.017671")

    def test_usdc_rounds_up_at_six_decimals(self):
        self.assertEqual(token_amount(Decimal("10"), 3, "USDC"), "3.333334")
        self.assertEqual(token_amount(Decimal("2"), 3, "USDC"), "0.666667")

    def test_six_decimal_tokens_round_up(self):
        for token in ("USDT", "JUP", "PYTH", "WIF"):
            self.assertEqual(token_amount(Decimal("10"), 3, token), "3.333334", token)

    def test_bonk_rounds_up_at_five_decimals(self):
        self.assertEqual(token_amount(Decimal("10"), 3, "BONK"), "3.33334")
        self.assertEqual(token_amount(Decimal("1"), Decimal("0.0000001"), "BONK"), "10000000")

    def test_jto_rounds_up_at_nine_decimals(self):
        self.assertEqual(token_amount(Decimal("10"), 3, "JTO"), "3.333333334")

    def test_dust_below_one_step_rounds_up_to_one_step(self):
        self.assertEqual(token_amount(Decimal("0.000001"), 1000000, "SOL"), "0.000001")
        self.assertEqual(token_amount(Decimal("0.000001"), 1000000, "BONK"), "0.00001")

    def test_bad_rate_and_token(self):
        with self.assertRaises(ValueError):
            token_amount(Decimal("1"), 0, "SOL")
        with self.assertRaises(ValueError):
            token_amount(Decimal("1"), 5, "DOGE")


class TokenRegistryTests(unittest.TestCase):
    def test_the_catalog_is_complete_and_unique(self):
        self.assertEqual(set(TOKENS), {"USDC", "USDT", "SOL", "JUP", "BONK", "PYTH", "JTO", "WIF"})
        mints = [row["mint"] for row in TOKENS.values()]
        self.assertEqual(len(mints), len(set(mints)))
        for symbol, row in TOKENS.items():
            self.assertIn(row["decimals"], (5, 6, 9), symbol)
            self.assertTrue(row["coin"])
            self.assertTrue(is_solana_address(row["mint"]), symbol)

    def test_decimals_match_the_catalog(self):
        self.assertEqual(TOKENS["BONK"]["decimals"], 5)
        for symbol in ("USDC", "USDT", "JUP", "PYTH", "WIF"):
            self.assertEqual(TOKENS[symbol]["decimals"], 6, symbol)
        for symbol in ("SOL", "JTO"):
            self.assertEqual(TOKENS[symbol]["decimals"], 9, symbol)

    def test_stablecoins_are_the_dollar_tokens(self):
        stable = {symbol for symbol, row in TOKENS.items() if row["stable"]}
        self.assertEqual(stable, {"USDC", "USDT"})

    def test_the_devnet_only_lists_sol_and_usdc(self):
        self.assertEqual(token_mint("USDC", "devnet"), DEVNET_USDC_MINT)
        self.assertEqual(token_mint("SOL", "devnet"), TOKENS["SOL"]["mint"])
        with self.assertRaises(ValueError):
            token_mint("BONK", "devnet")

    def test_a_url_names_the_mint_for_every_spl_token(self):
        self.assertNotIn("spl-token=", build_url(RECIPIENT, "1", REFERENCE, token="SOL"))
        for symbol in ("USDC", "USDT", "JUP", "BONK", "PYTH", "JTO", "WIF"):
            url = build_url(RECIPIENT, "1", REFERENCE, token=symbol, mint=token_mint(symbol))
            self.assertIn("spl-token=" + token_mint(symbol), url, symbol)


def spl_transfer(mint: str, raw: int, decimals: int, owner: str = RECIPIENT) -> dict:
    destination = "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU"
    return {
        "blockTime": 1796800020,
        "transaction": {
            "signatures": ["5" + "x" * 87],
            "message": {
                "accountKeys": [
                    {"pubkey": "8Ck9n4XG3KQJk7sVf3VRiBzWfca1jtGzPWV7d1QfK2fA"},
                    {"pubkey": destination},
                    {"pubkey": TOKEN_PROGRAM},
                ],
                "instructions": [
                    {
                        "programId": TOKEN_PROGRAM,
                        "parsed": {
                            "type": "transferChecked",
                            "info": {
                                "mint": mint,
                                "destination": destination,
                                "tokenAmount": {"amount": str(raw), "decimals": decimals},
                            },
                        },
                    }
                ],
            },
        },
        "meta": {
            "err": None,
            "postTokenBalances": [
                {"accountIndex": 1, "mint": mint, "owner": owner, "uiTokenAmount": {"decimals": decimals, "amount": str(raw)}}
            ],
        },
    }


class MultiTokenPaymentTests(unittest.TestCase):
    def test_a_five_decimal_payment(self):
        mint = TOKENS["BONK"]["mint"]
        found = inspect_payment(spl_transfer(mint, 1_000_000, 5), RECIPIENT, "10", "BONK", mint)
        self.assertEqual(found["outcome"], "paid")
        self.assertEqual(found["amount"], "10")

    def test_a_nine_decimal_payment(self):
        mint = TOKENS["JTO"]["mint"]
        found = inspect_payment(spl_transfer(mint, 1_500_000_000, 9), RECIPIENT, "1.5", "JTO", mint)
        self.assertEqual(found["outcome"], "paid")
        self.assertEqual(found["amount"], "1.5")

    def test_a_six_decimal_payment(self):
        mint = TOKENS["PYTH"]["mint"]
        found = inspect_payment(spl_transfer(mint, 2_000_000, 6), RECIPIENT, "2", "PYTH", mint)
        self.assertEqual(found["outcome"], "paid")

    def test_an_underpaid_bonk_reports_the_shortfall(self):
        mint = TOKENS["BONK"]["mint"]
        found = inspect_payment(spl_transfer(mint, 900_000, 5), RECIPIENT, "10", "BONK", mint)
        self.assertEqual(found["outcome"], "underpaid")
        self.assertEqual(found["shortfall"], "1")

    def test_the_wrong_mint_is_a_mismatch(self):
        found = inspect_payment(spl_transfer(TOKENS["WIF"]["mint"], 1_000_000, 6), RECIPIENT, "1", "JUP", TOKENS["JUP"]["mint"])
        self.assertEqual(found["outcome"], "mismatch")
        self.assertEqual(found["reason"], "token")
        self.assertEqual(found["received"]["symbol"], "WIF")

    def test_an_unknown_token_is_refused(self):
        with self.assertRaises(ValueError):
            inspect_payment(spl_transfer(USDC_MINT, 1_000_000, 6), RECIPIENT, "1", "DOGE", USDC_MINT)


class ValidationTests(unittest.TestCase):
    def test_valid_sol_payment(self):
        found = validate_payment(load("pay-sol-valid.json"), RECIPIENT, "0.05", "SOL")
        self.assertIsNotNone(found)
        self.assertEqual(found["token"], "SOL")
        self.assertEqual(found["amount"], "0.05")
        self.assertTrue(found["signature"].startswith("5VERv8NM"))

    def test_sol_payment_above_request_is_accepted(self):
        found = validate_payment(load("pay-sol-valid.json"), RECIPIENT, "0.04", "SOL")
        self.assertIsNotNone(found)

    def test_sol_too_small(self):
        self.assertIsNone(validate_payment(load("pay-sol-too-small.json"), RECIPIENT, "0.05", "SOL"))

    def test_sol_wrong_recipient(self):
        self.assertIsNone(validate_payment(load("pay-sol-wrong-recipient.json"), RECIPIENT, "0.05", "SOL"))

    def test_valid_usdc_payment(self):
        found = validate_payment(load("pay-usdc-valid.json"), RECIPIENT, "12.5", "USDC")
        self.assertIsNotNone(found)
        self.assertEqual(found["token"], "USDC")
        self.assertEqual(found["amount"], "12.5")

    def test_usdc_wrong_mint(self):
        self.assertIsNone(validate_payment(load("pay-usdc-wrong-mint.json"), RECIPIENT, "12.5", "USDC"))

    def test_failed_transaction_is_ignored(self):
        tx = load("pay-sol-valid.json")
        tx["meta"]["err"] = {"InstructionError": [0, {"Custom": 1}]}
        self.assertIsNone(validate_payment(tx, RECIPIENT, "0.05", "SOL"))

    def test_missing_transaction(self):
        self.assertIsNone(validate_payment(None, RECIPIENT, "0.05", "SOL"))


class InspectTests(unittest.TestCase):
    def test_failed_transaction_is_reported(self):
        tx = load("pay-sol-valid.json")
        tx["meta"]["err"] = {"InstructionError": [0, {"Custom": 1}]}
        found = inspect_payment(tx, RECIPIENT, "0.05", "SOL")
        self.assertEqual(found["outcome"], "failed")

    def test_underpaid_reports_received_and_shortfall(self):
        found = inspect_payment(load("pay-sol-too-small.json"), RECIPIENT, "0.05", "SOL")
        self.assertEqual(found["outcome"], "underpaid")
        self.assertEqual(found["amount"], "0.001")
        self.assertEqual(found["requested"], "0.05")
        self.assertEqual(found["shortfall"], "0.049")

    def test_overpaid_reports_the_extra(self):
        found = inspect_payment(load("pay-sol-valid.json"), RECIPIENT, "0.04", "SOL")
        self.assertEqual(found["outcome"], "paid")
        self.assertEqual(found["amount"], "0.05")
        self.assertEqual(found["extra"], "0.01")

    def test_exact_payment_has_no_extra(self):
        found = inspect_payment(load("pay-sol-valid.json"), RECIPIENT, "0.05", "SOL")
        self.assertEqual(found["outcome"], "paid")
        self.assertEqual(found["extra"], "")

    def test_a_memo_instruction_is_ignored(self):
        tx = load("pay-sol-valid.json")
        tx["transaction"]["message"]["instructions"].insert(
            0, {"program": "spl-memo", "programId": "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr", "parsed": "2 Coffees"}
        )
        found = inspect_payment(tx, RECIPIENT, "0.05", "SOL")
        self.assertEqual(found["outcome"], "paid")

    def test_wrong_mint_is_a_token_mismatch(self):
        found = inspect_payment(load("pay-usdc-wrong-mint.json"), RECIPIENT, "12.5", "USDC")
        self.assertEqual(found["outcome"], "mismatch")
        self.assertEqual(found["reason"], "token")
        self.assertEqual(found["received"]["symbol"], "USDT")
        self.assertEqual(found["received"]["amount"], "12.5")

    def test_wrong_recipient_is_a_recipient_mismatch(self):
        found = inspect_payment(load("pay-sol-wrong-recipient.json"), RECIPIENT, "0.05", "SOL")
        self.assertEqual(found["outcome"], "mismatch")
        self.assertEqual(found["reason"], "recipient")
        self.assertEqual(found["received"]["amount"], "0.05")
        self.assertEqual(found["received"]["symbol"], "SOL")

    def test_validate_payment_only_settles_paid(self):
        self.assertIsNone(validate_payment(load("pay-sol-too-small.json"), RECIPIENT, "0.05", "SOL"))
        self.assertIsNone(validate_payment(load("pay-sol-wrong-recipient.json"), RECIPIENT, "0.05", "SOL"))


class CommitmentTests(unittest.TestCase):
    def make(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        sol = Solana(("http://127.0.0.1:1",), FileCache(Path(tmp.name)))
        calls = []

        def call(method, params, timeout=30):
            calls.append((method, params))
            return [] if method == "getSignaturesForAddress" else None

        sol.call = call
        return sol, calls

    def test_signatures_ask_for_confirmed(self):
        sol, calls = self.make()
        sol.signatures("addr", 3)
        self.assertTrue(calls)
        for method, params in calls:
            self.assertEqual(method, "getSignaturesForAddress")
            self.assertEqual(params[1]["commitment"], "confirmed")

    def test_transaction_asks_for_confirmed(self):
        sol, calls = self.make()
        sol.transaction("sig")
        self.assertEqual(calls[0][0], "getTransaction")
        self.assertEqual(calls[0][1][1]["commitment"], "confirmed")


if __name__ == "__main__":
    unittest.main()
