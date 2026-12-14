"""The orbital clock draws as soon as WebView2 gives it a layout."""

import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

ROOT = Path(__file__).resolve().parents[1]


class ClockLayoutTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.clock = (ROOT / "web" / "clock.js").read_text(encoding="utf-8")
        cls.app = (ROOT / "web" / "app.js").read_text(encoding="utf-8")
        cls.host = (ROOT / "host" / "WidgetForm.cs").read_text(encoding="utf-8")

    def test_leaving_home_retires_the_overlay_at_once(self):
        self.assertIn("function hideNow()", self.clock)
        self.assertIn("hide: hideNow", self.clock)
        self.assertIn("homeClock.hide()", self.app)
        self.assertIn("homeClock = mountClock(", self.app)

    def test_returning_home_shows_the_clock_at_once(self):
        self.assertIn("function showNow()", self.clock)
        self.assertIn("show: showNow", self.clock)
        self.assertIn("homeClock.show()", self.app)

    def test_the_widget_drops_the_overlay_atomically_on_the_off_message(self):
        start = self.host.index("private void OnClockOverlay")
        off_body = self.host[self.host.index("\n        else", start):self.host.index("private void ApplyPending", start)]
        self.assertIn("_pendKind = 2", off_body)
        self.assertNotIn("BlitBase();", off_body)
        applied = self.host[self.host.index("private void ApplyPending"):]
        self.assertIn("_clkActive = false", applied)
        self.assertIn("_pendKind != 2", self.host)

    def test_the_on_message_waits_for_the_home_capture(self):
        start = self.host.index("private void OnClockOverlay")
        on_body = self.host[start:self.host.index("\n        else", start)]
        self.assertIn("_pendKind = 1", on_body)
        # The clock must ride the capture of the Home tab, never the stale frame
        # that still shows the tab we just left.
        self.assertNotIn("_clkActive = true", on_body)
        self.assertNotIn("BlitBase();", on_body)
        applied = self.host[self.host.index("private void ApplyPending"):]
        self.assertIn("_clkActive = true", applied)

    def test_the_initial_bridge_keeps_asking_until_it_arrives(self):
        self.assertIn("function requestBridge()", self.clock)
        self.assertIn("setTimeout(requestBridge,400)", self.clock)
        self.assertIn("webview.postMessage({type:'clockBridge'})", self.clock)
        self.assertIn("bridge.tries=0; requestBridge();", self.clock)

    def test_the_dom_clock_stays_until_bridge_frames_are_live(self):
        start = self.clock.index("onBridgeBuffer=(e)=>{")
        end = self.clock.index("webview.addEventListener('sharedbufferreceived'", start)
        self.assertNotIn("visibility", self.clock[start:end])
        self.assertIn("bridge.copied=true", self.clock)
        self.assertIn("if(next.on&&bridge.copied) canvas.style.visibility='hidden';", self.clock)

    def test_the_handshake_is_logged_without_debug(self):
        self.assertIn('LogEvent("clockBridge")', self.host)
        self.assertIn('LogEvent("clockOverlay "', self.host)

    def test_repeated_layout_messages_never_hide_the_clock(self):
        self.assertIn("bool changed = collapsed != _collapsed;", self.host)
        self.assertIn("if (changed)", self.host)

    def test_a_late_layout_still_draws(self):
        self.assertIn("new ResizeObserver", self.clock)
        self.assertIn("requestAnimationFrame(nudge)", self.clock)
        self.assertIn("window.addEventListener('load',onLoad)", self.clock)

    def test_the_loop_is_scheduled_before_the_first_draw(self):
        boot_loop = self.clock.index("\n  raf=setTimeout(loop")
        first_draw = self.clock.index("\n  draw();")
        self.assertLess(boot_loop, first_draw)
        self.assertIn("if(!layoutReady())", self.clock)

    def test_the_backing_store_follows_the_device_pixel_ratio(self):
        self.assertIn("function syncCanvasSize()", self.clock)
        self.assertIn("syncCanvasSize();\n    const dark=", self.clock)


if __name__ == "__main__":
    unittest.main()
