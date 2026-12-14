import sys
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from solglance.cache import FileCache
from solglance.eco import (
    epoch_progress,
    parse_pools,
    parse_sectors,
    parse_tps,
    slot_seconds,
    staked_pct,
    typical_fee_sol,
)
from solglance.service import Service


class EcoParsersTest(unittest.TestCase):
    def test_parse_tps(self):
        samples = [
            {"numTransactions": 100, "samplePeriodSecs": 2, "numSlots": 5},
            {"numTransactions": 300, "samplePeriodSecs": 3, "numSlots": 8},
        ]
        self.assertAlmostEqual(parse_tps(samples), 80.0)
        self.assertIsNone(parse_tps(None))
        self.assertIsNone(parse_tps([{"numTransactions": "x", "samplePeriodSecs": 1}]))

    def test_slot_seconds(self):
        samples = [
            {"numTransactions": 100, "samplePeriodSecs": 2, "numSlots": 5},
            {"numTransactions": 300, "samplePeriodSecs": 3, "numSlots": 8},
        ]
        self.assertAlmostEqual(slot_seconds(samples), 5 / 13)
        self.assertEqual(slot_seconds([]), 0.4)
        self.assertEqual(slot_seconds(None), 0.4)

    def test_typical_fee_sol(self):
        fees = [{"prioritizationFee": 100}, {"prioritizationFee": 200}, {"prioritizationFee": 300}]
        expected = (5000 + 200 * 200000 / 1e6) / 1e9
        self.assertAlmostEqual(typical_fee_sol(fees), expected)
        self.assertAlmostEqual(typical_fee_sol([]), 5000 / 1e9)
        self.assertIsNone(typical_fee_sol(None))

    def test_staked_pct(self):
        supply = {"value": {"total": 1000}}
        vote_accounts = {
            "current": [{"activatedStake": 100}, {"activatedStake": 50}],
            "delinquent": [{"activatedStake": 25}],
        }
        self.assertEqual(staked_pct(supply, vote_accounts), 17.5)
        self.assertIsNone(staked_pct(None, vote_accounts))
        self.assertIsNone(staked_pct({"value": {"total": 0}}, vote_accounts))

    def test_epoch_progress(self):
        info = {"epoch": 100, "slotIndex": 100, "slotsInEpoch": 400}
        result = epoch_progress(info, 0.4)
        self.assertEqual(result["epoch"], 100)
        self.assertEqual(result["epoch_pct"], 25.0)
        self.assertEqual(result["epoch_hours_left"], 0.0)
        self.assertIsNone(epoch_progress(None, 0.4))
        self.assertIsNone(epoch_progress({"epoch": 1}, 0.4))

    def test_parse_sectors_and_pools(self):
        categories = [
            {
                "id": "solana-meme-coins",
                "name": "Solana Meme Coins\t",
                "market_cap": 200,
                "market_cap_change_24h": 5.5,
                "volume_24h": 10,
                "top_3_coins": ["img1", "img2", "img3"],
            },
            {
                "id": "pump-fun",
                "name": "Pump Fun",
                "market_cap": 100,
                "market_cap_change_24h": None,
                "volume_24h": "bad",
                "top_3_coins": [],
            },
            {"id": "other", "name": "Other", "market_cap": 500},
        ]
        sectors = parse_sectors(categories)
        self.assertEqual(len(sectors), 2)
        self.assertEqual(sectors[0]["id"], "solana-meme-coins")
        self.assertEqual(sectors[0]["name"], "Solana Meme Coins")
        self.assertEqual(sectors[0]["top3"], ["img1", "img2", "img3"])
        self.assertIsNone(sectors[1]["change_24h"])
        self.assertIsNone(sectors[1]["volume_24h"])

        payload = {
            "data": [
                {
                    "attributes": {
                        "name": "Pool A",
                        "address": "addr1",
                        "base_token_price_usd": "1.23",
                        "price_change_percentage": {"h24": "4.5"},
                        "volume_usd": {"h24": "1000"},
                    },
                    "relationships": {"dex": {"data": {"id": "raydium"}}},
                },
                {
                    "attributes": {
                        "name": "Pool B",
                        "address": "addr2",
                        "base_token_price_usd": "bad",
                        "price_change_percentage": {"h24": None},
                        "volume_usd": {"h24": "bad"},
                    },
                    "relationships": {"dex": {"data": {"id": "orca"}}},
                },
            ]
        }
        pools = parse_pools(payload)
        self.assertEqual(len(pools), 2)
        self.assertEqual(pools[0]["price"], 1.23)
        self.assertEqual(pools[0]["change_24h"], 4.5)
        self.assertEqual(pools[0]["volume_24h"], 1000.0)
        self.assertEqual(pools[0]["dex"], "raydium")
        self.assertIsNone(pools[1]["price"])
        self.assertIsNone(pools[1]["change_24h"])
        self.assertIsNone(pools[1]["volume_24h"])


class StubCg:
    def simple_price(self, ids):
        return {"solana": 100.0}

    def get_json(self, path, params=None, ttl=0):
        return [
            {
                "id": "solana-meme-coins",
                "name": "Solana Meme Coins",
                "market_cap": 200,
                "market_cap_change_24h": 5.5,
                "volume_24h": 10,
                "top_3_coins": ["img1"],
            }
        ]

    def gt_json(self, path, params=None, ttl=0):
        return {
            "data": [
                {
                    "attributes": {
                        "name": "Pool A",
                        "address": "addr1",
                        "base_token_price_usd": "1.23",
                        "price_change_percentage": {"h24": "4.5"},
                        "volume_usd": {"h24": "1000"},
                    },
                    "relationships": {"dex": {"data": {"id": "raydium"}}},
                }
            ]
        }


class StubSol:
    def call(self, method, params):
        raise RuntimeError("rpc down")


class ServiceSolEcoTest(unittest.TestCase):
    def test_sol_eco_partial_failure(self):
        tmp = Path(tempfile.mkdtemp())
        cfg = SimpleNamespace(plan="demo", cache_dir=tmp)
        service = Service(cfg, StubCg(), StubSol(), FileCache(tmp / "c"))
        result = service.sol_eco()
        self.assertTrue(result["ok"])
        self.assertIsNone(result["network"])
        self.assertEqual(len(result["sectors"]), 1)
        self.assertEqual(len(result["pools"]), 1)


if __name__ == "__main__":
    unittest.main()
