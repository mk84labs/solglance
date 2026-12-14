"""Offline checks for search: mint resolution, secret guard, images."""

import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from solglance.cache import FileCache  # noqa: E402
from solglance.coingecko import CoinGecko  # noqa: E402
from solglance.service import Service  # noqa: E402

BONK = "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263"


class StubCG(CoinGecko):
    def __init__(self, cache):
        self.cache = cache
        self.cfg = type("C", (), {"cg_base": "x", "cg_header": {}})()
        self.calls = []

    def get_json(self, path, params=None, ttl=60, use_cache=True, base=None):
        self.calls.append(path)
        if path.startswith("/coins/solana/contract/"):
            return {
                "id": "bonk",
                "symbol": "bonk",
                "name": "Bonk",
                "image": {"small": "https://img/bonk.png", "thumb": "https://img/bonk-t.png"},
            }
        if path == "/search":
            return {
                "coins": [
                    {"id": "solana", "symbol": "sol", "name": "Solana", "thumb": "https://img/sol.png"}
                ]
            }
        return {}


class TestSearch(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.cache = FileCache(Path(self.tmp.name))
        self.cg = StubCG(self.cache)
        cfg = type("Cfg", (), {"plan": "free", "api_key": None})()
        self.svc = Service(cfg, self.cg, None, self.cache)

    def tearDown(self):
        self.tmp.cleanup()

    def test_mint_not_truncated_and_has_image(self):
        out = self.svc.search(BONK)
        self.assertEqual(len(out["coins"]), 1)
        coin = out["coins"][0]
        self.assertEqual(coin["mint"], BONK)
        self.assertEqual(coin["kind"], "contract")
        self.assertEqual(coin["image"], "https://img/bonk.png")

    def test_secret_rejected_without_network(self):
        phrase = "alpha beta gamma delta epsilon zeta eta theta iota kappa lambda mu"
        with self.assertRaises(ValueError) as ctx:
            self.svc.search(phrase)
        self.assertEqual(str(ctx.exception), "secret")
        self.assertEqual(self.cg.calls, [])

    def test_name_search_has_images(self):
        out = self.svc.search("sol")
        self.assertEqual(out["coins"][0]["image"], "https://img/sol.png")
        self.assertEqual(out["coins"][0]["kind"], "name")


if __name__ == "__main__":
    unittest.main()
