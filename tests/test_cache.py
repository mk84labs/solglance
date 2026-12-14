"""The disk cache writes whole files and stays inside a byte budget."""

import sys
import tempfile
import time
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from solglance import cache as cache_module
from solglance.cache import FileCache


class CacheTests(unittest.TestCase):
    def test_a_write_replaces_the_file_and_leaves_no_temp_file(self):
        with tempfile.TemporaryDirectory() as tmp:
            cache = FileCache(Path(tmp))
            cache.set("key", {"price": 1.5}, 60)
            self.assertEqual(cache.get("key"), {"price": 1.5})
            self.assertEqual(list(Path(tmp).rglob("*.tmp")), [])

    def test_the_cache_evicts_the_oldest_files_over_its_budget(self):
        with tempfile.TemporaryDirectory() as tmp:
            cache = FileCache(Path(tmp))
            with mock.patch.object(cache_module, "CACHE_MAX_BYTES", 3000), mock.patch.object(
                cache_module, "PRUNE_EVERY", 1
            ):
                for index in range(10):
                    cache.set(f"key{index}", "x" * 800, 3600)
                    time.sleep(0.01)
            files = [path for path in Path(tmp).rglob("*") if path.is_file()]
            self.assertLessEqual(sum(path.stat().st_size for path in files), 3000)
            self.assertEqual(cache.get("key9"), "x" * 800)


if __name__ == "__main__":
    unittest.main()
