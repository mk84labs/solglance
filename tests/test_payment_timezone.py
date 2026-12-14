"""Payment times follow the widget's selected place, not the machine zone."""

import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

ROOT = Path(__file__).resolve().parents[1]


class PaymentTimezoneTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.app = (ROOT / "web" / "app.js").read_text(encoding="utf-8")
        cls.customer = (ROOT / "web" / "customer.js").read_text(encoding="utf-8")

    def test_the_widget_formats_payment_times_in_the_widget_zone(self):
        self.assertIn("function payTimeZone()", self.app)
        self.assertEqual(self.app.count("timeZone: payTimeZone()"), 3)

    def test_the_customer_window_receives_the_zone(self):
        self.assertIn('tz: payTimeZone() || ""', self.app)
        self.assertIn('tz: params.get("tz") || ""', self.customer)

    def test_the_customer_window_formats_with_that_zone(self):
        self.assertIn("function payZone()", self.customer)
        self.assertEqual(self.customer.count("timeZone: payZone()"), 2)


if __name__ == "__main__":
    unittest.main()
