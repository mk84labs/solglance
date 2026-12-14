"""The customer window shows the payer note under the merchant name."""

import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

WEB = Path(__file__).resolve().parents[1] / "web"


class CustomerNoteTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.html = (WEB / "customer.html").read_text(encoding="utf-8")
        cls.customer = (WEB / "customer.js").read_text(encoding="utf-8")
        cls.app = (WEB / "app.js").read_text(encoding="utf-8")

    def test_the_note_sits_between_the_name_and_the_amount(self):
        title = self.html.index('id="cust-title"')
        desc = self.html.index('id="cust-desc"')
        amount = self.html.index('id="cust-fiat"')
        self.assertLess(title, desc)
        self.assertLess(desc, amount)

    def test_the_customer_reads_the_note_from_the_url(self):
        self.assertIn('message: params.get("message") || ""', self.customer)

    def test_the_customer_renders_and_hides_the_note(self):
        self.assertIn('$("cust-desc")', self.customer)
        self.assertIn("hidden = !desc", self.customer)

    def test_live_switches_carry_the_note(self):
        self.assertIn("label: body.label", self.app)
        self.assertIn("message: body.message", self.app)
        self.assertIn('typeof data.message === "string"', self.customer)


if __name__ == "__main__":
    unittest.main()
