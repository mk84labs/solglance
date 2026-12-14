"""A new request drops the old note but keeps the merchant's own details."""

import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

APP = Path(__file__).resolve().parents[1] / "web" / "app.js"


def pay_reset_body() -> str:
    source = APP.read_text(encoding="utf-8")
    start = source.index("function payReset()")
    end = source.index("\n}", start)
    return source[start:end]


class NewRequestTests(unittest.TestCase):
    def test_the_new_request_clears_the_note(self):
        self.assertIn('$("pay-message").value = ""', pay_reset_body())

    def test_the_new_request_keeps_the_shop_name_and_address(self):
        body = pay_reset_body()
        self.assertNotIn('$("pay-label").value = ""', body)
        self.assertNotIn('$("pay-address").value = ""', body)

    def test_the_new_request_button_uses_that_reset(self):
        source = APP.read_text(encoding="utf-8")
        self.assertIn('$("pay-new").addEventListener("click", payReset)', source)


if __name__ == "__main__":
    unittest.main()
