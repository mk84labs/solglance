import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from solglance.stream import parse_price


class TestStream(unittest.TestCase):
    def test_top_level_payload(self):
        row = parse_price({"i": "bitcoin", "p": 1.5, "pp": -2.0, "m": 100, "t": 123})
        self.assertEqual(row["id"], "bitcoin")
        self.assertEqual(row["price"], 1.5)
        self.assertEqual(row["change_24h"], -2.0)
        self.assertEqual(row["market_cap"], 100)

    def test_nested_string_payload(self):
        row = parse_price({"data": '{"i": "solana", "p": 56.2}'})
        self.assertEqual(row["id"], "solana")
        self.assertEqual(row["price"], 56.2)

    def test_control_messages_ignored(self):
        self.assertIsNone(parse_price({"type": "welcome"}))
        self.assertIsNone(parse_price({"type": "confirm_subscription"}))
        self.assertIsNone(parse_price({"code": 3000, "message": "ok"}))
        self.assertIsNone(parse_price("nope"))


if __name__ == "__main__":
    unittest.main()
