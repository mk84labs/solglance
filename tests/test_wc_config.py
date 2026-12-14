import json
import os
import sys
import threading
import unittest
import urllib.request
from types import SimpleNamespace
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from solglance import config
from solglance.server import make_server


class WalletConnectConfigTest(unittest.TestCase):
    def project_id(self, value):
        with mock.patch.dict(os.environ, {"WALLETCONNECT_PROJECT_ID": value}, clear=False):
            return config.walletconnect_project_id()

    def test_valid_id_is_kept(self):
        self.assertEqual(self.project_id(" 0123456789abcdef0123456789abcdef "), "0123456789abcdef0123456789abcdef")

    def test_blank_or_bad_id_hides_the_option(self):
        self.assertEqual(self.project_id(""), "")
        self.assertEqual(self.project_id("   "), "")
        self.assertEqual(self.project_id("short"), "")
        self.assertEqual(self.project_id("has space and <script>"), "")

    def test_unset_means_hidden(self):
        with mock.patch.dict(os.environ, {}, clear=False):
            os.environ.pop("WALLETCONNECT_PROJECT_ID", None)
            self.assertEqual(config.walletconnect_project_id(), "")

    def test_env_example_has_the_key_empty(self):
        root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
        with open(os.path.join(root, ".env.example"), encoding="utf-8") as handle:
            lines = [line.strip() for line in handle if line.startswith("WALLETCONNECT_PROJECT_ID")]
        self.assertEqual(lines, ["WALLETCONNECT_PROJECT_ID="])

    def health(self, wc_project_id):
        cfg = SimpleNamespace(plan="public", public=False, wc_project_id=wc_project_id)
        srv = make_server(SimpleNamespace(cfg=cfg), 0)
        thread = threading.Thread(target=srv.serve_forever, daemon=True)
        thread.start()
        self.addCleanup(srv.server_close)
        self.addCleanup(srv.shutdown)
        url = f"http://127.0.0.1:{srv.server_address[1]}/api/health"
        with urllib.request.urlopen(url, timeout=10) as response:
            return json.loads(response.read().decode())

    def test_health_exposes_the_id_to_the_page(self):
        self.assertEqual(self.health("0123456789abcdef0123456789abcdef")["wc_project_id"], "0123456789abcdef0123456789abcdef")
        self.assertEqual(self.health("")["wc_project_id"], "")


if __name__ == "__main__":
    unittest.main()
