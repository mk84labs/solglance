import os
import sys
import time
import unittest
from types import SimpleNamespace
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from solglance.logic import compare_value
from solglance.service import Service

WALLET = "H8BgJgae6qhMtf7BM2JtddywSQt11WdxHHxkGLNX5hss"
USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v"
BONK = "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263"
UNKNOWN = "So11111111111111111111111111111111111111113"
NOW = int(time.time())


def trade(to, usd, qty, hours_ago=50):
    return {
        "attributes": {
            "block_timestamp": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(NOW - hours_ago * 3600)),
            "volume_in_usd": str(usd),
            "from_token_address": USDC,
            "from_token_amount": str(usd),
            "to_token_address": to,
            "to_token_amount": str(qty),
        }
    }


class FakeCG:
    def __init__(self, trades, price_now=2.0, gt_price=None, gt_info=None):
        self.trades = trades
        self.price_now = price_now
        self.gt_price = gt_price
        self.gt_info = gt_info

    def gt_token_pool(self, mint):
        return "pool-" + mint if self.gt_price is not None else ""

    def pool_now_price(self, pool):
        return self.gt_price

    def gt_token_info(self, mint):
        return self.gt_info

    def get_json(self, path, params=None, ttl=60, use_cache=True, base=None):
        if "/trades" in path:
            return {"data": self.trades, "meta": {}}
        if "/pnl" in path:
            return {"data": {"attributes": {"total_realized_pnl_usd": 0.0, "total_unrealized_pnl_usd": 0.0}}}
        return {}

    def coin_by_mint(self, mint, with_image=False):
        if mint == BONK:
            return {"id": "bonk", "symbol": "BONK", "name": "Bonk", "image": None}
        if mint == USDC:
            return {"id": "usd-coin", "symbol": "USDC", "name": "USDC", "image": None}
        return None

    def simple_price(self, ids, use_cache=True):
        return {"bonk": self.price_now} if self.price_now is not None and "bonk" in ids else {}

    def chart_prices(self, coin_id, days):
        start = (NOW - 49 * 3600) * 1000
        return [
            (start, 1.0),
            (start + 3600 * 1000, 4.0),
            (start + 2 * 3600 * 1000, 0.5),
            (NOW * 1000, 2.0),
        ]


def service(trades, price_now=2.0, gt_price=None, gt_info=None):
    cfg = SimpleNamespace(plan="pro", tx_limit=40, api_key="k")
    return Service(cfg=cfg, cg=FakeCG(trades, price_now, gt_price, gt_info), sol=None, cache=None)


class BuyReplayTests(unittest.TestCase):
    def test_a_buy_is_repriced_with_the_same_compare_value(self):
        out = service([trade(BONK, 100, 100)]).wallet_buy_replay(WALLET)
        self.assertTrue(out["ok"])
        self.assertEqual(len(out["cards"]), 1)
        card = out["cards"][0]
        self.assertEqual(card["symbol"], "BONK")
        self.assertEqual(card["status"], "ok")
        expected = compare_value(100, 100 / 100, 2.0)
        self.assertAlmostEqual(card["value_now"], expected)
        self.assertAlmostEqual(card["value_now"], 200.0)
        self.assertAlmostEqual(card["pct"], 100.0)

    def test_best_and_worst_come_from_real_chart_points(self):
        card = service([trade(BONK, 100, 100)]).wallet_buy_replay(WALLET)["cards"][0]
        self.assertAlmostEqual(card["best"]["value"], 400.0)
        self.assertAlmostEqual(card["worst"]["value"], 50.0)
        self.assertIsNotNone(card["best"]["at"])
        self.assertIsNotNone(card["worst"]["at"])

    def test_geckoterminal_price_is_used_when_coingecko_has_none(self):
        out = service([trade(BONK, 100, 100)], price_now=None, gt_price=3.5).wallet_buy_replay(WALLET)
        card = out["cards"][0]
        self.assertEqual(card["status"], "ok")
        self.assertAlmostEqual(card["value_now"], 350.0)
        self.assertEqual(out["unlisted"]["count"], 0)

    def test_a_buy_with_no_price_anywhere_is_grouped(self):
        out = service([trade(BONK, 100, 100)], price_now=None).wallet_buy_replay(WALLET)
        self.assertEqual(out["cards"], [])
        self.assertEqual(out["unlisted"]["count"], 1)
        self.assertEqual(out["unlisted"]["items"][0]["symbol"], "BONK")

    def test_an_unresolvable_token_is_grouped(self):
        out = service([trade(UNKNOWN, 100, 10)]).wallet_buy_replay(WALLET)
        self.assertEqual(out["cards"], [])
        self.assertEqual(out["unlisted"]["count"], 1)

    def test_unpriced_trades_are_one_group(self):
        out = service([trade(UNKNOWN, 50, 5), trade(UNKNOWN, 70, 7)], price_now=None).wallet_buy_replay(WALLET)
        self.assertEqual(out["unlisted"]["count"], 2)
        self.assertEqual(len(out["unlisted"]["items"]), 2)

    def test_a_swap_into_a_stable_is_not_a_buy(self):
        out = service([trade(USDC, 100, 100)]).wallet_buy_replay(WALLET)
        self.assertEqual(out["cards"], [])

    def test_empty_history_is_an_empty_list(self):
        out = service([]).wallet_buy_replay(WALLET)
        self.assertTrue(out["ok"])
        self.assertEqual(out["cards"], [])
        self.assertEqual(out["unlisted"]["count"], 0)

    def test_pnl_is_passed_through_when_coingecko_returns_it(self):
        out = service([trade(BONK, 100, 100)]).wallet_buy_replay(WALLET)
        self.assertEqual(out["pnl"], {"realized_usd": 0.0, "unrealized_usd": 0.0})

    def test_pnl_is_absent_without_coingecko_data(self):
        svc = service([trade(BONK, 100, 100)])
        loaded = {"events": [], "source": "solana", "all_time": None, "incomplete": False,
                  "exhausted": True, "covers": True, "oldest": None, "newest": None}
        with mock.patch.object(svc, "_load_wallet_events", return_value=loaded):
            out = svc.wallet_buy_replay(WALLET)
        self.assertIsNone(out["pnl"])

    def test_a_bad_address_is_rejected(self):
        with self.assertRaisesRegex(ValueError, "bad_address"):
            service([]).wallet_buy_replay("nope")


if __name__ == "__main__":
    unittest.main()
