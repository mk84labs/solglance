import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from solglance.coingecko import CoinGecko
from solglance.service import Service

MINT = "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263"


class FakeCG:
    platforms = {"bonk": {"solana": MINT}}
    markets = [{"total_supply": 638831357.9, "symbol": "sol", "name": "Solana"}]

    def get_json(self, path, params=None, ttl=None, use_cache=True, base=None):
        if path == "/coins/markets":
            coin = (params or {}).get("ids")
            if coin == "bitcoin":
                return [{"total_supply": 19900000.0, "symbol": "btc", "name": "Bitcoin"}]
            return self.markets
        return {}

    def coin_platforms(self, coin_id):
        return self.platforms.get(coin_id, {})

    def gt_token_pool(self, mint):
        return "POOL1"

    def gt_token_info(self, mint):
        return {
            "symbol": "bonk",
            "name": "Bonk",
            "image_url": "https://example.invalid/bonk.png",
            "price_usd": 0.000002,
            "market_cap_usd": 170000000.0,
            "volume_usd": {"h24": "750000"},
            "total_supply": 8799426240402730901.0,
        }

    def gt_pool_info(self, pool):
        # Stub numbers only: not the real main BONK market.
        return {
            "pool_created_at": "2026-05-01T00:00:04Z",
            "reserve_in_usd": "191979.76",
            "volume_usd": {"h24": "123"},
        }


class FakeSol:
    def __init__(self, mint_authority, freeze_authority):
        self.mint_authority = mint_authority
        self.freeze_authority = freeze_authority

    def mint_info(self, mint):
        return {
            "mint_authority": self.mint_authority,
            "freeze_authority": self.freeze_authority,
            "supply": "8799426240402730901",
            "decimals": 5,
        }


class EmptyCG:
    def gt_token_info(self, mint):
        return None

    def gt_pool_info(self, pool):
        return None

    def gt_token_pool(self, mint):
        return ""


class EmptySol:
    def mint_info(self, mint):
        return None


class TwoPoolCG(CoinGecko):
    """Real pool selection over a thin recent pool listed before a deep older one."""

    POOLS = {
        "THN111111111111111111": {
            "address": "THN111111111111111111",
            "reserve_in_usd": "189889",
            "pool_created_at": "2026-05-01T00:00:04Z",
        },
        "DP11111111111111111111": {
            "address": "DP11111111111111111111",
            "reserve_in_usd": "4200000",
            "pool_created_at": "2023-01-01T00:00:00Z",
        },
    }

    def __init__(self):
        pass

    def get_json(self, path, params=None, ttl=60, use_cache=True, base=None):
        if path.endswith("/pools"):
            return {"data": [{"attributes": row} for row in self.POOLS.values()]}
        if "/pools/" in path:
            return {"data": {"attributes": self.POOLS[path.rsplit("/", 1)[1]]}}
        return {"data": {"attributes": {"symbol": "bonk", "name": "Bonk"}}}


class TokenCheckTests(unittest.TestCase):
    def test_the_deepest_pool_is_used(self):
        svc = Service(cfg=None, cg=TwoPoolCG(), sol=EmptySol(), cache=None)
        out = svc.token_check(MINT)
        self.assertEqual(out["liquidity"], 4200000.0)
        self.assertEqual(out["pool_created_at"], "2023-01-01T00:00:00Z")

    def test_a_given_pool_is_kept(self):
        svc = Service(cfg=None, cg=TwoPoolCG(), sol=EmptySol(), cache=None)
        self.assertEqual(svc.token_check(MINT, "THN111111111111111111")["liquidity"], 189889.0)

    def test_renounced_token(self):
        svc = Service(cfg=None, cg=FakeCG(), sol=FakeSol(None, None), cache=None)
        out = svc.token_check(MINT, "DP11111111111111111111")
        self.assertTrue(out["ok"])
        self.assertEqual(out["symbol"], "BONK")
        self.assertIsNone(out["mint_authority"])
        self.assertIsNone(out["freeze_authority"])
        self.assertTrue(out["mint_checked"])
        self.assertAlmostEqual(out["liquidity"], 191979.76)
        self.assertEqual(out["volume_24h"], 750000.0)
        self.assertAlmostEqual(out["supply"], 87994262404027.31)

    def test_active_authority_is_reported_as_an_address(self):
        svc = Service(cfg=None, cg=FakeCG(), sol=FakeSol("AuthAddr", None), cache=None)
        out = svc.token_check(MINT)
        self.assertEqual(out["mint_authority"], "AuthAddr")
        self.assertIsNone(out["freeze_authority"])

    def test_an_invalid_coin_id_is_rejected(self):
        svc = Service(cfg=None, cg=FakeCG(), sol=FakeSol(None, None), cache=None)
        with self.assertRaises(ValueError) as caught:
            svc.token_check("", coin="Not A Coin!")
        self.assertEqual(str(caught.exception), "bad_coin")

    def test_an_invalid_pool_is_rejected(self):
        svc = Service(cfg=None, cg=FakeCG(), sol=FakeSol(None, None), cache=None)
        with self.assertRaises(ValueError) as caught:
            svc.token_check(MINT, pool="0OIl not base58")
        self.assertEqual(str(caught.exception), "bad_request")

    def test_a_mint_that_is_not_base58_is_rejected(self):
        svc = Service(cfg=None, cg=FakeCG(), sol=FakeSol(None, None), cache=None)
        with self.assertRaises(ValueError) as caught:
            svc.token_check("0" * 40)
        self.assertEqual(str(caught.exception), "bad_mint")

    def test_native_sol_has_supply_and_no_authorities(self):
        svc = Service(cfg=None, cg=FakeCG(), sol=FakeSol(None, None), cache=None)
        out = svc.token_check("", native=True)
        self.assertTrue(out["ok"])
        self.assertTrue(out["native"])
        self.assertEqual(out["symbol"], "SOL")
        self.assertAlmostEqual(out["supply"], 638831357.9)
        self.assertNotIn("mint_authority", out)

    def test_a_favourite_resolves_its_solana_mint(self):
        svc = Service(cfg=None, cg=FakeCG(), sol=FakeSol(None, None), cache=None)
        out = svc.token_check("", coin="bonk")
        self.assertTrue(out["ok"])
        self.assertEqual(out["symbol"], "BONK")
        self.assertIsNotNone(out["pool_age_days"])
        self.assertGreater(out["pool_age_days"], 0)
        self.assertIsNone(out["mint_authority"])

    def test_a_coin_with_no_solana_mint_is_reported_as_off_chain(self):
        svc = Service(cfg=None, cg=FakeCG(), sol=FakeSol(None, None), cache=None)
        out = svc.token_check("", coin="bitcoin")
        self.assertTrue(out["ok"])
        self.assertTrue(out["offchain"])
        self.assertEqual(out["name"], "Bitcoin")
        self.assertAlmostEqual(out["supply"], 19900000.0)
        self.assertNotIn("mint_authority", out)

    def test_coin_solana_is_treated_as_native(self):
        svc = Service(cfg=None, cg=FakeCG(), sol=FakeSol(None, None), cache=None)
        out = svc.token_check("", coin="solana")
        self.assertTrue(out["native"])

    def test_bad_mint(self):
        svc = Service(cfg=None, cg=FakeCG(), sol=FakeSol(None, None), cache=None)
        with self.assertRaisesRegex(ValueError, "bad_mint"):
            svc.token_check("short")

    def test_no_data(self):
        svc = Service(cfg=None, cg=EmptyCG(), sol=EmptySol(), cache=None)
        out = svc.token_check(MINT)
        self.assertFalse(out["ok"])
        self.assertEqual(out["error"], "no_data")

    def test_supply_falls_back_to_the_api_when_the_mint_is_unreadable(self):
        svc = Service(cfg=None, cg=FakeCG(), sol=EmptySol(), cache=None)
        out = svc.token_check(MINT)
        self.assertAlmostEqual(out["supply"], 8799426240402730901.0)
        self.assertFalse(out["mint_checked"])


if __name__ == "__main__":
    unittest.main()
