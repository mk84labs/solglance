import sys
import tempfile
import types
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from solglance.cache import FileCache
from solglance.service import Service
from solglance.weather import DEFAULT_PLACE, load_place, save_place


class StubCG:
    def __init__(self):
        self.calls = 0

    def get_json(self, *args, **kwargs):
        self.calls += 1
        raise AssertionError("network should not be called")


class WeatherTests(unittest.TestCase):
    def test_default_place(self):
        with tempfile.TemporaryDirectory() as tmp:
            place = load_place(Path(tmp))
            self.assertEqual(place["name"], "London")
            self.assertEqual(place["country"], "United Kingdom")
            self.assertAlmostEqual(place["lat"], DEFAULT_PLACE["lat"])

    def test_save_load_roundtrip(self):
        with tempfile.TemporaryDirectory() as tmp:
            saved = save_place(
                Path(tmp),
                {"name": "Berlin", "admin1": "Berlin", "country": "Germany", "lat": 52.52, "lon": 13.41},
            )
            loaded = load_place(Path(tmp))
            self.assertEqual(loaded, saved)
            self.assertEqual(loaded["name"], "Berlin")

    def test_bad_lat(self):
        with tempfile.TemporaryDirectory() as tmp:
            with self.assertRaises(ValueError):
                save_place(Path(tmp), {"name": "X", "lat": 200, "lon": 0})


class ServiceTests(unittest.TestCase):
    def _service(self, tmp, plan):
        cfg = types.SimpleNamespace(plan=plan, cache_dir=Path(tmp))
        cg = StubCG()
        cache = FileCache(Path(tmp) / "c")
        return Service(cfg, cg, None, cache), cg

    def test_places_short_query_no_network(self):
        with tempfile.TemporaryDirectory() as tmp:
            service, cg = self._service(tmp, "demo")
            result = service.places("a", "en")
            self.assertEqual(result["places"], [])
            self.assertEqual(cg.calls, 0)


if __name__ == "__main__":
    unittest.main()
