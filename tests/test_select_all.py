"""Ctrl+A selects the text of a focused field, even in the desktop widget."""

import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

ROOT = Path(__file__).resolve().parents[1]


class SelectAllTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.app = (ROOT / "web" / "app.js").read_text(encoding="utf-8")
        cls.css = (ROOT / "web" / "styles.css").read_text(encoding="utf-8")
        cls.host = (ROOT / "host" / "WidgetForm.cs").read_text(encoding="utf-8")

    def test_the_page_selects_the_field_on_ctrl_a(self):
        self.assertIn("el.select()", self.app)
        self.assertIn("event.ctrlKey || event.metaKey", self.app)

    def test_fields_keep_a_text_selection(self):
        self.assertIn("input, textarea { user-select: text; }", self.css)

    def test_the_widget_forwards_modifiers(self):
        self.assertIn('obj["modifiers"] = mods', self.host)


if __name__ == "__main__":
    unittest.main()
