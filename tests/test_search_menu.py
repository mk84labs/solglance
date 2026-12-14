"""Token suggestion menus stay under their field, and saved calendar notes preview on hover."""

import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


class SearchMenuPlacementTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.app = (ROOT / "web" / "app.js").read_text(encoding="utf-8")

    def test_fixed_menu_accounts_for_backdrop_filter_containing_block(self):
        self.assertIn("function fixedOrigin(menu)", self.app)
        self.assertIn("cs.backdropFilter", self.app)
        self.assertIn('menu.style.left = rect.left - origin.left + "px";', self.app)

    def test_all_what_if_and_favorite_inputs_use_the_shared_search_menu(self):
        for field in ("dream-coin", "swap-a", "swap-b", "size-hold", "size-target"):
            self.assertIn('bindSearch($("' + field + '")', self.app)
        html = (ROOT / "web" / "index.html").read_text(encoding="utf-8")
        self.assertIn('id="fav-menu"', html)
        self.assertIn('.combo > .menu, .wsearch > .menu', self.app)


class NoteHoverPreviewTests(unittest.TestCase):
    def test_note_preview_markup_and_timing(self):
        html = (ROOT / "web" / "index.html").read_text(encoding="utf-8")
        app = (ROOT / "web" / "app.js").read_text(encoding="utf-8")
        css = (ROOT / "web" / "styles.css").read_text(encoding="utf-8")
        self.assertIn('id="note-tip"', html)
        self.assertIn('id="note-tip-text" dir="auto"', html)
        self.assertIn("wireNoteTip(button, cell.date, iso)", app)
        self.assertIn("showNoteTip(button, date, text), 950)", app)
        self.assertIn('button.addEventListener("mouseleave", hideNoteTip);', app)
        self.assertIn(".note-tip {", css)


if __name__ == "__main__":
    unittest.main()
