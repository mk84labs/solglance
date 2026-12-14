import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from solglance.service import Service


class FakeCG:
    def __init__(self):
        self.global_data = {
            "data": {
                "fear_and_greed_index": {"value": 12, "sentiment": "extreme_fear"},
                "total_market_cap": {"usd": 2.5e12},
                "market_cap_change_percentage_24h_usd": 1.5,
                "market_cap_percentage": {"btc": 52.3},
                "updated_at": 1700000000,
            }
        }
        self.markets_rows = {
            "solana": [{"id": "solana", "symbol": "sol", "name": "Solana",
                        "image": "x", "current_price": 100.0,
                        "price_change_percentage_24h": 2.0, "market_cap": 4e10}],
            "bitcoin": [{"id": "bitcoin", "symbol": "btc", "name": "Bitcoin",
                         "image": "b", "current_price": 60000.0,
                         "price_change_percentage_24h": 1.0, "market_cap": 1e12}],
        }
        self.cat_rows = {
            "stablecoins": [{"id": "usdc"}],
            "solana-meme-coins": [{"id": "bonk"}],
            "solana-ecosystem": [
                {"id": "solana", "symbol": "sol", "name": "Solana", "image": "s",
                 "current_price": 100.0, "market_cap_rank": 5,
                 "price_change_percentage_7d_in_currency": 10.0,
                 "price_change_percentage_30d_in_currency": 20.0},
                {"id": "usdc", "symbol": "usdc", "name": "USDC", "image": "u",
                 "current_price": 1.0, "market_cap_rank": 6,
                 "price_change_percentage_7d_in_currency": 0.0,
                 "price_change_percentage_30d_in_currency": 0.0},
                {"id": "bonk", "symbol": "bonk", "name": "Bonk", "image": "k",
                 "current_price": 0.01, "market_cap_rank": 7,
                 "price_change_percentage_7d_in_currency": 50.0,
                 "price_change_percentage_30d_in_currency": 60.0},
                {"id": "jup", "symbol": "jup", "name": "Jupiter", "image": "j",
                 "current_price": 1.0, "market_cap_rank": 8,
                 "price_change_percentage_7d_in_currency": 5.0,
                 "price_change_percentage_30d_in_currency": 15.0},
                {"id": "usdt", "symbol": "usdt", "name": "Tether", "image": "t",
                 "current_price": 1.0, "market_cap_rank": 9,
                 "price_change_percentage_7d_in_currency": 0.0,
                 "price_change_percentage_30d_in_currency": 0.0},
            ],
        }

    def get_json(self, path, params=None, ttl=60, **kw):
        params = params or {}
        if path == "/coins/list":
            return [{"id": "solana", "platforms": {}}, {"id": "jup", "platforms": {"solana": "x"}}, {"id": "bonk", "platforms": {"solana": "y"}}]
        if path == "/global":
            return self.global_data
        if path == "/coins/markets":
            cat = params.get("category")
            if cat:
                return self.cat_rows.get(cat, [])
            return []
        return {}

    def markets(self, ids, use_cache=True, ttl=60):
        out = []
        for i in ids:
            out.extend(self.markets_rows.get(i, []))
        return out


class TestMarket(unittest.TestCase):
    def setUp(self):
        self.svc = Service(cfg=None, cg=FakeCG(), sol=None, cache=None)

    def test_global_summary(self):
        g = self.svc.global_summary()
        self.assertTrue(g["ok"])
        self.assertEqual(g["fear_greed"]["value"], 12)
        self.assertEqual(g["fear_greed"]["sentiment"], "extreme_fear")
        self.assertEqual(g["total_mcap_usd"], 2.5e12)
        self.assertEqual(g["btc_dominance"], 52.3)
        self.assertEqual(g["sol"]["price"], 100.0)

    def test_global_missing_fng(self):
        self.svc.cg.global_data = {"data": {}}
        g = self.svc.global_summary()
        self.assertIsNone(g["fear_greed"])

    def test_favorites_filters(self):
        ids = "bitcoin,BAD!,bitcoin,solana," + ",".join("c%d" % i for i in range(10))
        f = self.svc.favorites(ids)
        self.assertTrue(f["ok"])
        got = [c["id"] for c in f["coins"]]
        self.assertIn("bitcoin", got)
        self.assertIn("solana", got)
        self.assertNotIn("BAD!", got)
        self.assertLessEqual(len(got), 8)

    def test_sol_movers_excludes(self):
        m = self.svc.sol_movers()
        self.assertTrue(m["ok"])
        week_ids = [r["id"] for r in m["week"]]
        month_ids = [r["id"] for r in m["month"]]
        for bad in ("usdc", "bonk", "usdt"):
            self.assertNotIn(bad, week_ids)
            self.assertNotIn(bad, month_ids)
        self.assertEqual(week_ids[0], "solana")
        self.assertEqual(month_ids[0], "solana")
        self.assertEqual(m["universe"], 2)


if __name__ == "__main__":
    unittest.main()
