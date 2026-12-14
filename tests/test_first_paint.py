"""The shell class must be set before first paint so the browser card never flashes full width."""

import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


class FirstPaintTests(unittest.TestCase):
    def test_shell_class_is_set_inline_before_the_card(self):
        html = (ROOT / "web" / "index.html").read_text(encoding="utf-8")
        body = html.index("<body>")
        card = html.index('<main class="card">')
        inline = html.index("document.body.classList.add(\"shell-\"", body)
        self.assertLess(body, inline)
        self.assertLess(inline, card)
        snippet = html[body:card]
        self.assertIn('s==="py"?"py":s==="app"?"app":s==="layer"?"layer":"desk"', snippet)

    def test_app_uses_the_same_shell_mapping(self):
        app = (ROOT / "web" / "app.js").read_text(encoding="utf-8")
        self.assertIn('state.shell === "py" ? "py" : state.shell === "app" ? "app" : state.shell === "layer" ? "layer" : "desk"', app)


if __name__ == "__main__":
    unittest.main()
