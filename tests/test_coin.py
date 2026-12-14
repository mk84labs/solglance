import sys
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from solglance.cache import FileCache
from solglance.service import Service


class StubCg:
    def get_json(self, path, params=None, ttl=0):
        return {
            "id": "bonk",
            "name": "Bonk",
            "symbol": "bonk",
            "image": {"small": "https://x/bonk.png"},
            "platforms": {"solana": "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263"},
            "asset_platform_id": "solana",
            "market_cap_rank": 160,
            "categories": ["Solana Ecosystem", "Meme", "Dog"],
            "description": {"en": "<a href='x'>Bonk</a> is a meme coin. It lives on Solana. Third sentence here."},
            "market_data": {
                "current_price": {"usd": 0.00002},
                "price_change_percentage_24h": 3.5,
                "market_cap": {"usd": 1500000000},
            },
        }


class CoinInfoTest(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp())
        cfg = SimpleNamespace(plan="demo", cache_dir=self.tmp)
        self.service = Service(cfg, StubCg(), None, FileCache(self.tmp / "c"))

    def test_bonk(self):
        coin = self.service.coin_info("bonk")["coin"]
        self.assertTrue(coin["on_solana"])
        self.assertEqual(coin["rank"], 160)
        self.assertNotIn("<", coin["about"])
        self.assertLessEqual(len(coin["about"]), 300)
        self.assertIn("Solana Ecosystem", coin["ecosystem"])

    def test_bad(self):
        with self.assertRaises(ValueError):
            self.service.coin_info("BAD ID!")


if __name__ == "__main__":
    unittest.main()
