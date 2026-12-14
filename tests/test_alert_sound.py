import re
import unittest
from pathlib import Path

APP = Path(__file__).resolve().parents[1] / "web" / "app.js"


def body(app, name):
    start = app.index("function " + name + "(")
    end = app.index("\n}\n", start)
    return app[start:end]


class AlertSoundTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.app = APP.read_text(encoding="utf-8")

    def test_fired_alert_plays_the_alert_chime(self):
        toast = body(self.app, "showAlertToast")
        self.assertIn("alertChime();", toast)
        self.assertLess(toast.index("if (!toast) return;"), toast.index("alertChime();"))
        self.assertIn("showAlertToast(hit);", body(self.app, "checkAlerts"))

    def test_alert_chime_is_three_notes_and_respects_mute(self):
        chime = body(self.app, "alertChime")
        self.assertIn("if (!soundEnabled()) return;", chime)
        self.assertIn("getAudioContext()", chime)
        notes = re.search(r"\[([\d.,\s]+)\]\.forEach", chime).group(1)
        self.assertEqual(len([n for n in notes.split(",") if n.strip()]), 3)
        self.assertIn("0.16", chime)

    def test_alert_chime_rings_three_times_without_overlap(self):
        chime = body(self.app, "alertChime")
        self.assertIn("ring < 3;", chime)
        gap = float(re.search(r"base \+ ring \* ([\d.]+)", chime).group(1))
        # One ring lasts about 0.32 s (third note onset) + 0.9 s (its decay).
        self.assertGreaterEqual(gap, 0.32 + 0.9)
        self.assertIn("alertChimeNodes.push(osc);", chime)

    def test_alert_repeats_stop_when_closed_replaced_or_muted(self):
        stop = body(self.app, "stopAlertChime")
        self.assertIn("node.stop();", stop)
        self.assertIn("alertChimeNodes = [];", stop)
        self.assertIn("stopAlertChime();", body(self.app, "alertChime"))
        self.assertIn("stopAlertChime();", body(self.app, "dismissAlertToast"))
        self.assertIn("stopAlertChime();", body(self.app, "payToast"))
        self.assertGreaterEqual(self.app.count('if (!$("sound-toggle").checked) stopAlertChime();'), 2)

    def test_audio_context_is_shared_resumed_and_unlocked(self):
        helper = body(self.app, "getAudioContext")
        self.assertIn('payAudio.state === "suspended"', helper)
        self.assertIn("payAudio.resume()", helper)
        self.assertIn("getAudioContext()", body(self.app, "payChime"))
        self.assertNotIn("new (window.AudioContext", body(self.app, "payChime"))
        self.assertIn('window.addEventListener("pointerdown", unlockAudio', self.app)
        self.assertIn('window.addEventListener("keydown", unlockAudio', self.app)
        unlock = body(self.app, "unlockAudio")
        self.assertIn('removeEventListener("pointerdown", unlockAudio, true)', unlock)
        self.assertIn('removeEventListener("keydown", unlockAudio, true)', unlock)


if __name__ == "__main__":
    unittest.main()
