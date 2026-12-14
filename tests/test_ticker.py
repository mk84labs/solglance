"""The home ticker draws a fixed, sober market list ordered by market cap."""

import sys
import unittest
from pathlib import Path
from types import SimpleNamespace

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from solglance.errors import UpstreamError  # noqa: E402
from solglance.service import Service  # noqa: E402


class FakeCG:
    def __init__(self, rows, error=None):
        self.rows = rows
        self.error = error

    def markets(self, ids, use_cache=True, ttl=60):
        if self.error:
            raise self.error
        return self.rows


def service(rows, error=None):
    return Service(SimpleNamespace(plan="demo", public=False), FakeCG(rows, error), None, None)


ROWS = [
    {
        "id": "bonk",
        "symbol": "bonk",
        "name": "Bonk",
        "current_price": 0.01,
        "price_change_percentage_24h": 3.5,
        "market_cap": 900_000_000,
    },
    {
        "id": "solana",
        "symbol": "sol",
        "name": "Solana",
        "current_price": 150.0,
        "price_change_percentage_24h": -1.2,
        "market_cap": 90_000_000_000,
    },
    {
        "id": "fartcoin",
        "symbol": "fartcoin",
        "name": "Fartcoin",
        "current_price": 1.0,
        "price_change_percentage_24h": 40.0,
        "market_cap": 5_000_000_000,
    },
]


class TickerTests(unittest.TestCase):
    def test_only_the_fixed_list_is_kept_and_sorted_by_market_cap(self):
        out = service(ROWS).default_ticker()
        symbols = [token["symbol"] for token in out["tokens"]]
        self.assertEqual(symbols, ["SOL", "BONK"])
        self.assertAlmostEqual(out["tokens"][0]["price_usd"], 150.0)
        self.assertAlmostEqual(out["tokens"][1]["change_24h"], 3.5)

    def test_upstream_failure_yields_an_empty_ticker(self):
        out = service(ROWS, UpstreamError("rate_limit", "slow down", 429)).default_ticker()
        self.assertEqual(out["tokens"], [])


if __name__ == "__main__":
    unittest.main()
