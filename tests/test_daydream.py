import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from solglance.service import Service


class FakeCG:
    def simple_price(self, ids):
        return {i: 40.0 for i in ids}

    def price_at(self, cid, ts):
        return "ok", 50.0

    def price_on_date(self, cid, day):
        return {"status": "ok", "price": 25.0}

    def markets(self, *a, **k):
        return []

    def get_json(self, *a, **k):
        return []


class DaydreamTest(unittest.TestCase):
    def setUp(self):
        self.s = Service(cfg=None, cg=FakeCG(), sol=None, cache=None)

    def test_month_gain(self):
        d = self.s.daydream({"id": "solana", "usd": "100"})
        row = [w for w in d["windows"] if w["key"] == "d30"][0]
        self.assertEqual(row["value_now"], 80.0)
        self.assertEqual(row["gain"], -20.0)
        self.assertEqual(row["pct"], -20.0)

    def test_missing(self):
        self.s.cg.price_at = lambda cid, ts: ("missing", None)
        d = self.s.daydream({"id": "solana", "usd": "100"})
        row = [w for w in d["windows"] if w["key"] == "d7"][0]
        self.assertIsNone(row["price_then"])
        self.assertIsNone(row["gain"])
        self.assertEqual(row["status"], "missing")

    def test_unknown(self):
        with self.assertRaises(ValueError):
            self.s.daydream({"usd": "100"})

    def test_a_bad_mint_is_rejected(self):
        with self.assertRaises(ValueError) as caught:
            self.s.daydream({"usd": "100", "mint": "0" * 40})
        self.assertEqual(str(caught.exception), "bad_mint")

    def test_custom(self):
        d = self.s.daydream({"id": "solana", "usd": "100", "date": "2024-01-01"})
        self.assertEqual(d["windows"][0]["key"], "custom")
        self.assertEqual(d["windows"][0]["date"], "2024-01-01")

    def test_four_standard_windows_without_date(self):
        d = self.s.daydream({"id": "solana", "usd": "100"})
        self.assertEqual([w["key"] for w in d["windows"]], ["d1", "d7", "d30", "y1"])

    def test_custom_keeps_the_four_standard_windows(self):
        d = self.s.daydream({"id": "solana", "usd": "100", "date": "2024-01-01"})
        self.assertEqual([w["key"] for w in d["windows"]], ["custom", "d1", "d7", "d30", "y1"])


if __name__ == "__main__":
    unittest.main()
