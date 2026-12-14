import unittest
from pathlib import Path

WEB = Path(__file__).resolve().parents[1] / "web"


class CollapsedBarTests(unittest.TestCase):
    def test_collapsed_date_is_compact(self):
        app = (WEB / "app.js").read_text(encoding="utf-8")
        start = app.index("const date = $(\"chrome-date\");\n  if (date && state.collapsed)")
        body = app[start:start + 700]
        self.assertIn('weekday: "short", month: "short", day: "numeric"', body)
        self.assertNotIn("formatWhen(zn.civil", body)

    def test_collapsed_pill_has_no_inset_top_highlight(self):
        css = (WEB / "styles.css").read_text(encoding="utf-8")
        self.assertIn('html:not([data-theme="light"]) body.shell-desk .card.is-collapsed { box-shadow: 0 14px 34px rgba(2, 6, 16, 0.45); }', css)


if __name__ == "__main__":
    unittest.main()
