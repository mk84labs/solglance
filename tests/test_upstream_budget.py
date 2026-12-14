"""A hosted card caps how many CoinGecko calls the whole server makes."""

import sys
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from solglance import coingecko as cg_module
from solglance.cache import FileCache
from solglance.coingecko import CoinGecko, take_stale
from solglance.errors import UpstreamError


class UpstreamBudgetTests(unittest.TestCase):
    def make(self, public):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        cfg = SimpleNamespace(
            plan="pro",
            public=public,
            api_key="",
            cg_base="https://api.test/v3",
            cg_header={},
        )

        class Counting(CoinGecko):
            def __init__(self, settings, cache):
                super().__init__(settings, cache)
                self.calls = []

            def _request(self, url, headers):
                self.calls.append(url)
                return 200, '{"value": 1}', {}

        return Counting(cfg, FileCache(Path(tmp.name)))

    def test_hosted_calls_stop_at_the_cap(self):
        cg = self.make(public=True)
        with mock.patch.dict(cg_module.UPSTREAM_PER_MINUTE, {"pro": 2}):
            self.assertEqual(cg.get_json("/a"), {"value": 1})
            self.assertEqual(cg.get_json("/b"), {"value": 1})
            with self.assertRaises(UpstreamError) as ctx:
                cg.get_json("/c")
        self.assertEqual(ctx.exception.code, "rate_limit")
        self.assertEqual(len(cg.calls), 2)

    def test_an_expired_copy_is_served_instead_of_a_new_call(self):
        cg = self.make(public=True)
        cg.cache.set("GET https://api.test/v3/c", {"value": "old"}, -1)
        take_stale()
        with mock.patch.dict(cg_module.UPSTREAM_PER_MINUTE, {"pro": 1}):
            cg.get_json("/a")
            self.assertEqual(cg.get_json("/c"), {"value": "old"})
        self.assertTrue(take_stale())

    def test_the_desktop_has_no_server_side_cap(self):
        cg = self.make(public=False)
        with mock.patch.dict(cg_module.UPSTREAM_PER_MINUTE, {"pro": 1}):
            for path in ("/a", "/b", "/c"):
                self.assertEqual(cg.get_json(path), {"value": 1})
        self.assertEqual(len(cg.calls), 3)


if __name__ == "__main__":
    unittest.main()
