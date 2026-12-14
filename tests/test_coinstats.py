import os
import sys
import time
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from solglance.service import Service


class FakeCG:
    def get_json(self, path, params=None, ttl=None):
        return {
            "market_cap_rank": 1,
            "genesis_date": "2009-01-03",
            "market_data": {
                "high_24h": {"usd": 100.0},
                "low_24h": {"usd": 90.0},
                "ath": {"usd": 200.0},
                "ath_date": {"usd": "2021-11-10T00:00:00.000Z"},
                "ath_change_percentage": {"usd": -50.0},
                "atl": {"usd": 1.0},
                "atl_date": {"usd": "2010-07-17T00:00:00.000Z"},
                "atl_change_percentage": {"usd": 10000.0},
                "market_cap": {"usd": 1000000.0},
                "total_volume": {"usd": 50000.0},
            },
        }

    def chart_prices(self, cid, days):
        now = int(time.time() * 1000)
        if days <= 90:
            return [(now - i * 3600 * 1000, 100.0 + i) for i in range(90 * 24)]
        return [(now - i * 86400 * 1000, 100.0 + i) for i in range(365)]


def test_coinstats():
    svc = Service(cfg=None, cg=FakeCG(), sol=None, cache=None)
    s = svc.coin_stats("bitcoin")
    assert s["ath"]["date"] == "2021-11-10"
    assert s["atl"]["date"] == "2010-07-17"
    d7 = s["periods"]["d7"]
    assert d7 is not None
    assert d7["high"] == 100.0 + 7 * 24 - 1
    assert d7["low"] == 100.0
    rel = s["reliability"]
    assert rel["coingecko_score"] is None
    assert rel["liquidity_score"] is None
    assert rel["community_score"] is None
    assert rel["developer_score"] is None
    assert rel["public_interest_score"] is None


class EmptyCG(FakeCG):
    def chart_prices(self, cid, days):
        return []


def test_coinstats_empty_chart():
    svc = Service(cfg=None, cg=EmptyCG(), sol=None, cache=None)
    s = svc.coin_stats("bitcoin")
    assert s["periods"]["d7"] is None
    assert s["periods"]["d30"] is None
    assert s["periods"]["y1"] is None


class CoinStatsTests(unittest.TestCase):
    def test_stats(self):
        test_coinstats()

    def test_empty(self):
        test_coinstats_empty_chart()


if __name__ == "__main__":
    unittest.main()
