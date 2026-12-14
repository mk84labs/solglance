"""Offline checks for the Pro key setting and the shared fiat rate cache."""

import os
import sys
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import solglance.config as config_module  # noqa: E402
from solglance import pay  # noqa: E402
from solglance.cache import FileCache  # noqa: E402
from solglance.config import settings  # noqa: E402
from solglance.errors import UpstreamError  # noqa: E402
from solglance.service import Service  # noqa: E402

RECIPIENT = "FCjWV8NQraH5j9xqPVm3i7gH92dkybGTGCoGuza6n8Qa"


class ProKeyTests(unittest.TestCase):
    def load(self, env):
        # No .env is read here: only the environment passed in decides the settings.
        with mock.patch.dict(os.environ, env, clear=True), mock.patch.object(
            config_module, "load_dotenv", lambda *args, **kwargs: None
        ):
            return settings()

    def test_pro_key_uses_the_pro_api(self):
        cfg = self.load({"CG_PRO_KEY": "gck_test_pro"})
        self.assertEqual(cfg.plan, "pro")
        self.assertEqual(cfg.api_key, "gck_test_pro")
        self.assertEqual(cfg.cg_base, "https://pro-api.coingecko.com/api/v3")
        self.assertEqual(cfg.cg_header, {"x-cg-pro-api-key": "gck_test_pro"})

    def test_no_pro_key_keeps_the_demo_setup(self):
        cfg = self.load({"COINGECKO_API_KEY": "gck_test_demo", "COINGECKO_API_PLAN": "demo"})
        self.assertEqual(cfg.plan, "demo")
        self.assertEqual(cfg.api_key, "gck_test_demo")
        self.assertEqual(cfg.cg_base, "https://api.coingecko.com/api/v3")
        self.assertEqual(cfg.cg_header, {"x-cg-demo-api-key": "gck_test_demo"})

    def test_no_keys_mean_public(self):
        cfg = self.load({})
        self.assertEqual(cfg.plan, "public")
        self.assertEqual(cfg.cg_base, "https://api.coingecko.com/api/v3")
        self.assertEqual(cfg.cg_header, {})


class RateCacheTests(unittest.TestCase):
    def make_service(self, price=2.0):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        cache = FileCache(Path(tmp.name))
        calls = []

        def simple_price(ids, use_cache=True, vs="usd"):
            calls.append((ids[0], vs))
            if cg.error is not None:
                raise cg.error
            return {ids[0]: cg.price}

        cg = SimpleNamespace(price=price, error=None, calls=calls, simple_price=simple_price)
        service = Service(SimpleNamespace(plan="demo", public=False), cg, None, cache)
        return service, cg

    def test_rate_is_cached_for_sixty_seconds(self):
        service, cg = self.make_service()
        with mock.patch("solglance.service.time.time", return_value=1000.0):
            self.assertEqual(service._rate("solana", "USD"), (2.0, 0))
        cg.price = 9.9
        with mock.patch("solglance.service.time.time", return_value=1030.0):
            self.assertEqual(service._rate("solana", "USD"), (2.0, 0))
        self.assertEqual(len(cg.calls), 1)

    def test_last_good_rate_is_served_when_upstream_fails(self):
        service, cg = self.make_service()
        with mock.patch("solglance.service.time.time", return_value=1000.0):
            service._rate("solana", "USD")
        cg.error = UpstreamError("rate_limit", "slow down", 429)
        with mock.patch("solglance.service.time.time", return_value=1120.0):
            self.assertEqual(service._rate("solana", "USD"), (2.0, 120))

    def test_stale_rate_expires_after_ten_minutes(self):
        service, cg = self.make_service()
        with mock.patch("solglance.service.time.time", return_value=1000.0):
            service._rate("solana", "USD")
        cg.error = UpstreamError("rate_limit", "slow down", 429)
        with mock.patch("solglance.service.time.time", return_value=1700.0):
            with self.assertRaises(UpstreamError):
                service._rate("solana", "USD")

    def test_entries_are_per_coin_and_fiat(self):
        service, cg = self.make_service()
        with mock.patch("solglance.service.time.time", return_value=1000.0):
            service._rate("solana", "USD")
            service._rate("solana", "EUR")
            service._rate("usd-coin", "USD")
        self.assertEqual([call[1] for call in cg.calls], ["usd", "eur", "usd"])

    def test_each_token_quotes_with_its_own_coin_and_decimals(self):
        service, cg = self.make_service(price=2.0)
        for token, coin, decimals in (
            ("SOL", "solana", 9),
            ("USDC", "usd-coin", 6),
            ("BONK", "bonk", 5),
            ("JTO", "jito-governance-token", 9),
        ):
            out = service.pay_quote({"recipient": RECIPIENT, "fiat_amount": "10", "fiat": "USD", "token": token})
            self.assertEqual(out["token"], token)
            self.assertEqual(out["decimals"], decimals, token)
            self.assertEqual(out["mint"], pay.TOKENS[token]["mint"], token)
            self.assertEqual(cg.calls[-1][0], coin, token)

    def test_devnet_accepts_only_sol_and_usdc(self):
        service, _ = self.make_service()
        with self.assertRaises(ValueError):
            service.pay_quote({"recipient": RECIPIENT, "fiat_amount": "10", "token": "BONK", "network": "devnet"})
        out = service.pay_quote({"recipient": RECIPIENT, "fiat_amount": "10", "token": "SOL", "network": "devnet"})
        self.assertEqual(out["token"], "SOL")

    def test_an_unknown_token_is_refused(self):
        service, _ = self.make_service()
        with self.assertRaises(ValueError):
            service.pay_quote({"recipient": RECIPIENT, "fiat_amount": "10", "token": "DOGE"})

    def test_a_devnet_quote_uses_the_devnet_usdc_mint(self):
        service, _ = self.make_service()
        out = service.pay_quote(
            {"recipient": RECIPIENT, "fiat_amount": "10", "fiat": "EUR", "token": "USDC", "network": "devnet"}
        )
        self.assertEqual(out["network"], "devnet")
        self.assertIn(pay.DEVNET_USDC_MINT, out["url"])

    def test_a_remainder_request_names_the_token_amount(self):
        service, cg = self.make_service()
        out = service.pay_quote({"recipient": RECIPIENT, "token": "USDC", "token_amount": "0.89", "fiat": "EUR"})
        self.assertEqual(out["amount"], "0.89")
        self.assertIn("amount=0.89", out["url"])
        self.assertIn("spl-token=", out["url"])
        self.assertEqual(out["fiat_amount"], "")
        self.assertEqual(len(cg.calls), 0)  # no price lookup for a token amount

    def test_a_remainder_request_rounds_up_to_the_token_precision(self):
        service, _ = self.make_service()
        out = service.pay_quote({"recipient": RECIPIENT, "token": "USDC", "token_amount": "0.8999999"})
        self.assertEqual(out["amount"], "0.9")
        out = service.pay_quote({"recipient": RECIPIENT, "token": "USDC", "token_amount": "0.0000001"})
        self.assertEqual(out["amount"], "0.000001")
        out = service.pay_quote({"recipient": RECIPIENT, "token": "SOL", "token_amount": "0.0000000001"})
        self.assertEqual(out["amount"], "0.000000001")

    def test_a_remainder_request_rejects_junk(self):
        service, _ = self.make_service()
        for raw in ("0", "-1", "abc", ""):
            with self.assertRaises(ValueError):
                service.pay_quote({"recipient": RECIPIENT, "token": "USDC", "token_amount": raw})

    def test_quote_validity_follows_the_token_class(self):
        service, _ = self.make_service()
        for token, seconds in (("SOL", 300), ("BONK", 300), ("USDC", 1800), ("USDT", 1800)):
            result = service.pay_quote({"recipient": RECIPIENT, "fiat_amount": "2", "fiat": "USD", "token": token})
            self.assertEqual(result["expires_in"], seconds, token)
            self.assertEqual(result["share_validity"], seconds, token)

    def test_quote_reports_the_price_age(self):
        service, cg = self.make_service()
        with mock.patch("solglance.service.time.time", return_value=1000.0):
            service._rate("solana", "USD")
        cg.error = UpstreamError("rate_limit", "slow down", 429)
        body = {"recipient": RECIPIENT, "fiat_amount": "2", "fiat": "USD", "token": "SOL"}
        with mock.patch("solglance.service.time.time", return_value=1075.0):
            result = service.pay_quote(body)
        self.assertEqual(result["price_age"], 75)
        self.assertEqual(result["rate"], 2.0)
        self.assertEqual(result["amount"], "1")


if __name__ == "__main__":
    unittest.main()
