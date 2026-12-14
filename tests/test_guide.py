"""Closing the first-run guide any way (Skip, Don't show again, Done) must stick across reloads."""

import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


class GuideTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.app = (ROOT / "web" / "app.js").read_text(encoding="utf-8")

    def test_skip_persists_dismissal(self):
        self.assertIn('"guide-skip").addEventListener("click", () => closeGuide(true));', self.app)
        self.assertNotIn("closeGuide(false)", self.app)

    def test_never_and_done_persist_dismissal(self):
        self.assertIn('"guide-never").addEventListener("click", () => closeGuide(true));', self.app)
        self.assertIn("closeGuide(true);", self.app)

    def test_guide_opens_only_when_not_dismissed_and_stays_reachable(self):
        self.assertIn('if (localStorage.getItem(GUIDE_KEY) !== "1") setTimeout(openGuide, 1400);', self.app)
        self.assertIn('localStorage.setItem(GUIDE_KEY, "1");', self.app)
        self.assertIn('"guide-open").addEventListener("click", openGuide);', self.app)


class WalletMenuTests(unittest.TestCase):
    def test_add_wallet_button_closes_the_wallet_menu(self):
        app = (ROOT / "web" / "app.js").read_text(encoding="utf-8")
        start = app.index('$("wallet-add-btn").addEventListener("click"')
        body = app[start:start + 200]
        self.assertIn("closeWalletMenu();", body)
        self.assertLess(body.index("closeWalletMenu();"), body.index("addOpen = !addOpen;"))


class PayAddressButtonsTests(unittest.TestCase):
    def test_request_editor_has_save_and_clear(self):
        html = (ROOT / "web" / "index.html").read_text(encoding="utf-8")
        self.assertIn('id="pay-addr-save"', html)
        self.assertIn('id="pay-addr-clear"', html)
        self.assertIn('id="pay-addr-change"', html)

    def test_save_locks_and_clear_empties_the_merchant_address(self):
        app = (ROOT / "web" / "app.js").read_text(encoding="utf-8")
        self.assertIn('$("pay-addr-save").addEventListener("click"', app)
        self.assertIn('$("pay-addr-clear").addEventListener("click"', app)
        self.assertIn('next === "pay-addr-clear"', app)


class SettingsAndShareTests(unittest.TestCase):
    def test_settings_has_a_save_button_that_persists_and_closes(self):
        html = (ROOT / "web" / "index.html").read_text(encoding="utf-8")
        app = (ROOT / "web" / "app.js").read_text(encoding="utf-8")
        self.assertIn('id="settings-save"', html)
        self.assertLess(html.index('id="accept-tokens"'), html.index('id="settings-save"'))
        start = app.index('$("settings-save").addEventListener("click"')
        body = app[start:start + 1200]
        for key in ("solglanceLang", "solglanceCal", "solglanceTheme", "solglanceMuted", "solglanceShopName", "solglanceNetwork"):
            self.assertIn(key, body)
        self.assertIn("saveAccepted(acceptedTokens())", body)
        self.assertIn('$("settings-pop").hidden = true', body)

    def test_share_image_sits_right_under_the_answer(self):
        html = (ROOT / "web" / "index.html").read_text(encoding="utf-8")
        self.assertEqual(html.count('id="share-answer"'), 1)
        self.assertLess(html.index('id="answer"'), html.index('id="share-answer"'))
        self.assertLess(html.index('id="share-answer"'), html.index('id="answer-dim"'))
        self.assertLess(html.index('id="share-answer"'), html.index('id="answer-nums"'))


class TodayAndAlertTests(unittest.TestCase):
    def test_home_calendar_has_a_localized_today_button(self):
        html = (ROOT / "web" / "index.html").read_text(encoding="utf-8")
        app = (ROOT / "web" / "app.js").read_text(encoding="utf-8")
        i18n = (ROOT / "web" / "i18n.js").read_text(encoding="utf-8")
        self.assertIn('id="mini-today"', html)
        self.assertIn('id="mini-today" class="mini-today" data-i18n="today" hidden', html)
        self.assertIn('$("mini-today").addEventListener("click"', app)
        self.assertIn("miniAnchor = civilToday();", app)
        self.assertEqual(i18n.count("\n    today:"), 8)

    def test_new_labels_exist_in_all_eight_languages(self):
        i18n = (ROOT / "web" / "i18n.js").read_text(encoding="utf-8")
        for key in ("noteSave", "payClear", "today"):
            self.assertEqual(i18n.count("\n    " + key + ":"), 8, key)

    def test_alert_toast_auto_dismisses_and_clears_fired_alerts(self):
        app = (ROOT / "web" / "app.js").read_text(encoding="utf-8")
        css = (ROOT / "web" / "styles.css").read_text(encoding="utf-8")
        self.assertIn("alertToastTimer = setTimeout(dismissAlertToast, 8000);", app)
        self.assertIn('$("alert-toast-x").addEventListener("click", () => {\n  dismissAlertToast();', app.replace("\r\n", "\n"))
        self.assertIn("function clearFiredAlerts()", app)
        self.assertIn("bottom: 112px", css)


class ContextMenuTests(unittest.TestCase):
    def test_custom_context_menu_exists_with_localized_items(self):
        html = (ROOT / "web" / "index.html").read_text(encoding="utf-8")
        i18n = (ROOT / "web" / "i18n.js").read_text(encoding="utf-8")
        self.assertIn('id="ctx-menu"', html)
        for action, key in (("refresh", "refresh"), ("settings", "settings"), ("learn", "tabLearn"), ("pin", "pinOn")):
            self.assertIn('data-ctx="' + action + '"', html)
            self.assertEqual(i18n.count("\n    " + key + ":"), 8, key)

    def test_context_menu_keeps_native_menu_for_text_fields(self):
        app = (ROOT / "web" / "app.js").read_text(encoding="utf-8")
        self.assertIn('document.addEventListener("contextmenu"', app)
        self.assertIn("input, textarea, select, [contenteditable]", app)
        self.assertIn("event.preventDefault();", app[app.index('document.addEventListener("contextmenu"'):])


class CollapseAndCtxSettingsTests(unittest.TestCase):
    def test_browser_collapse_stays_at_the_top(self):
        css = (ROOT / "web" / "styles.css").read_text(encoding="utf-8")
        self.assertIn("body.shell-desk:has(.card.is-collapsed) { align-items: flex-start; }", css)

    def test_ctx_menu_click_does_not_close_settings(self):
        app = (ROOT / "web" / "app.js").read_text(encoding="utf-8").replace("\r\n", "\n")
        start = app.index('$("ctx-menu").addEventListener("click"')
        body = app[start:start + 1200]
        self.assertIn("event.stopPropagation();", body)
        self.assertLess(body.index("event.stopPropagation();"), body.index('action === "settings"'))


if __name__ == "__main__":
    unittest.main()
