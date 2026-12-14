"""Offline behaviour: last good cache values must survive a dropped connection."""

import json
import sys
import tempfile
import threading
import time
import unittest
import urllib.request
from pathlib import Path
from types import SimpleNamespace
from unittest import mock
from urllib.parse import parse_qs, urlparse

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from solglance import weather  # noqa: E402
from solglance.cache import FileCache  # noqa: E402
from solglance.coingecko import CoinGecko, take_stale_meta  # noqa: E402
from solglance.errors import UpstreamError  # noqa: E402
from solglance.server import make_server  # noqa: E402
from solglance.service import Service  # noqa: E402

BASE = "https://api.coingecko.com/api/v3"
GLOBAL_BODY = {
    "data": {
        "fear_and_greed_index": {"value": 27, "sentiment": "fear"},
        "total_market_cap": {"usd": 2.4e12},
        "market_cap_change_percentage_24h_usd": -0.8,
        "market_cap_percentage": {"btc": 53.1},
        "updated_at": 1700000000,
    }
}


def market_rows(ids):
    return [
        {
            "id": coin,
            "symbol": coin.split("-")[0],
            "name": coin.title(),
            "image": "x",
            "current_price": 10.0 + index,
            "price_change_percentage_24h": 1.5,
            "market_cap": 1e9 * (index + 1),
        }
        for index, coin in enumerate(ids)
    ]


def good_request(url, headers):
    if "/global" in url:
        return 200, json.dumps(GLOBAL_BODY), {}
    if "/coins/markets" in url:
        ids = parse_qs(urlparse(url).query).get("ids", [""])[0]
        return 200, json.dumps(market_rows(ids.split(","))), {}
    raise AssertionError("unexpected URL " + url)


def offline_request(url, headers=None):
    raise UpstreamError("network", "no internet")


def config(cache_dir):
    return SimpleNamespace(
        plan="demo",
        public=False,
        cache_dir=Path(cache_dir),
        cg_base=BASE,
        cg_header={},
        api_key="",
    )


def prime_site(tmp):
    """A CoinGecko that has answered once for global, favourites and the ticker."""
    cache = FileCache(Path(tmp) / "cache")
    cg = CoinGecko(config(tmp), cache)
    cg._request = good_request
    cg.get_json("/global", ttl=300)
    cg.markets(["solana"], ttl=25)
    cg.markets(["bitcoin", "solana"], ttl=25)
    cg.markets(list(Service.TICKER_IDS), ttl=120)
    return cache, cg


def go_offline(cache, cg):
    """Expire every entry, then make the network unreachable."""
    future = time.time() + 3600
    cg._request = offline_request
    return mock.patch("solglance.cache.time.time", return_value=future)


class CacheMetaTests(unittest.TestCase):
    def test_set_records_when_the_value_was_cached(self):
        with tempfile.TemporaryDirectory() as tmp:
            cache = FileCache(Path(tmp))
            cache.set("k", {"price": 1}, ttl=60)
            data, ts = cache.get_stale_with_meta("k")
            self.assertEqual(data, {"price": 1})
            self.assertIsNotNone(ts)
            self.assertLess(abs(ts - time.time()), 5)

    def test_old_cache_files_without_ts_stay_readable(self):
        with tempfile.TemporaryDirectory() as tmp:
            cache = FileCache(Path(tmp))
            path = cache._path("legacy")
            path.parent.mkdir(parents=True)
            path.write_text(json.dumps({"exp": None, "data": {"price": 2}}), encoding="utf-8")
            data, ts = cache.get_stale_with_meta("legacy")
            self.assertEqual(data, {"price": 2})
            self.assertIsNone(ts)

    def test_missing_key_returns_nothing(self):
        with tempfile.TemporaryDirectory() as tmp:
            self.assertEqual(FileCache(Path(tmp)).get_stale_with_meta("nope"), (None, None))


class HomeOfflineTests(unittest.TestCase):
    def test_global_summary_serves_the_cached_snapshot(self):
        with tempfile.TemporaryDirectory() as tmp:
            cache, cg = prime_site(tmp)
            service = Service(config(tmp), cg, None, cache)
            with go_offline(cache, cg):
                out = service.global_summary()
                stale, cached_at = take_stale_meta()
            self.assertEqual(out["fear_greed"]["value"], 27)
            self.assertEqual(out["btc_dominance"], 53.1)
            self.assertIsNotNone(out["sol"])
            self.assertTrue(stale)
            self.assertIsNotNone(cached_at)

    def test_favorites_keep_prices_instead_of_going_blank(self):
        with tempfile.TemporaryDirectory() as tmp:
            cache, cg = prime_site(tmp)
            service = Service(config(tmp), cg, None, cache)
            with go_offline(cache, cg):
                out = service.favorites("bitcoin,solana")
                stale, _ = take_stale_meta()
            self.assertEqual([coin["id"] for coin in out["coins"]], ["bitcoin", "solana"])
            self.assertTrue(all(coin["price"] is not None for coin in out["coins"]))
            self.assertTrue(stale)

    def test_ticker_keeps_its_snapshot(self):
        with tempfile.TemporaryDirectory() as tmp:
            cache, cg = prime_site(tmp)
            service = Service(config(tmp), cg, None, cache)
            with go_offline(cache, cg):
                out = service.default_ticker()
                stale, _ = take_stale_meta()
            self.assertTrue(out["tokens"])
            self.assertTrue(all(token["price_usd"] is not None for token in out["tokens"]))
            self.assertTrue(stale)


class WeatherOfflineTests(unittest.TestCase):
    def test_forecast_returns_the_cached_days_with_a_timestamp(self):
        with tempfile.TemporaryDirectory() as tmp:
            cache = FileCache(Path(tmp) / "cache")
            lat, lon = weather.DEFAULT_PLACE["lat"], weather.DEFAULT_PLACE["lon"]

            def good(url):
                return {
                    "current": {
                        "temperature_2m": 14.5,
                        "weather_code": 2,
                        "is_day": 1,
                        "wind_speed_10m": 8,
                    },
                    "daily": {
                        "time": ["2026-12-12"],
                        "weather_code": [2],
                        "temperature_2m_max": [16.0],
                        "temperature_2m_min": [9.0],
                    },
                    "timezone": "Europe/London",
                    "utc_offset_seconds": 0,
                }

            with mock.patch("solglance.weather._get_json", side_effect=good):
                live = weather.forecast(cache, lat, lon)
            self.assertEqual(live["current"]["temp"], 14.5)

            def down(url):
                raise UpstreamError("network", "no internet")

            future = time.time() + 3600
            with mock.patch("solglance.cache.time.time", return_value=future), mock.patch(
                "solglance.weather._get_json", side_effect=down
            ):
                stale = weather.forecast(cache, lat, lon)
            self.assertEqual(stale["current"]["temp"], 14.5)
            self.assertTrue(stale["offline"])
            self.assertTrue(stale["stale"])
            self.assertIsNotNone(stale["cached_at"])

    def test_forecast_still_raises_when_nothing_was_ever_cached(self):
        with tempfile.TemporaryDirectory() as tmp:
            cache = FileCache(Path(tmp) / "cache")

            def down(url):
                raise UpstreamError("network", "no internet")

            with mock.patch("solglance.weather._get_json", side_effect=down):
                with self.assertRaises(UpstreamError):
                    weather.forecast(cache, 1.0, 2.0)


class EndpointOfflineTests(unittest.TestCase):
    def serve(self, service):
        server = make_server(service, 0)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        return "http://127.0.0.1:%d" % server.server_address[1]

    def get(self, base, path):
        with urllib.request.urlopen(base + path, timeout=5) as response:
            return json.loads(response.read().decode("utf-8"))

    def test_global_and_weather_answer_with_offline_metadata(self):
        with tempfile.TemporaryDirectory() as tmp:
            cache, cg = prime_site(tmp)
            place = dict(weather.DEFAULT_PLACE)

            def good_weather(url):
                return {
                    "current": {"temperature_2m": 11.0, "weather_code": 3, "is_day": 0, "wind_speed_10m": 4},
                    "daily": {"time": [], "weather_code": [], "temperature_2m_max": [], "temperature_2m_min": []},
                    "timezone": "Europe/London",
                    "utc_offset_seconds": 0,
                }

            with mock.patch("solglance.weather._get_json", side_effect=good_weather):
                weather.forecast(cache, place["lat"], place["lon"])

            service = Service(config(tmp), cg, None, cache)
            base = self.serve(service)

            with go_offline(cache, cg), mock.patch(
                "solglance.weather._get_json", side_effect=offline_request
            ):
                global_body = self.get(base, "/api/global")
                weather_body = self.get(base, "/api/weather?lang=en")

            self.assertTrue(global_body["offline"])
            self.assertTrue(global_body["stale"])
            self.assertIsNotNone(global_body["cached_at"])
            self.assertEqual(global_body["fear_greed"]["value"], 27)
            self.assertIsNotNone(global_body["sol"])

            self.assertTrue(weather_body["offline"])
            self.assertTrue(weather_body["stale"])
            self.assertIsNotNone(weather_body["cached_at"])
            self.assertEqual(weather_body["current"]["temp"], 11.0)


class FrontendWiringTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        root = Path(__file__).resolve().parents[1]
        cls.app = (root / "web" / "app.js").read_text(encoding="utf-8")
        cls.html = (root / "web" / "index.html").read_text(encoding="utf-8")
        cls.css = (root / "web" / "styles.css").read_text(encoding="utf-8")
        cls.i18n = (root / "web" / "i18n.js").read_text(encoding="utf-8")

    def test_pill_has_an_offline_state_with_cache_age(self):
        self.assertIn("function noteHomeNet(source, data)", self.app)
        self.assertIn('t("offlineCached")', self.app)
        self.assertIn('t("offlineRetrying")', self.app)
        self.assertIn('classList.toggle("offline", state.offline)', self.app)
        self.assertIn(".live-pill.offline", self.css)

    def test_offline_responses_never_replace_known_numbers(self):
        self.assertIn("function mergeGlobal(prev, next)", self.app)
        self.assertIn("if (tokens.length || !isOfflinePayload(data)) state.ticker = tokens;", self.app)
        self.assertIn("const keepOld = isOfflinePayload(data) && !nextRows.length;", self.app)

    def test_connectivity_returning_refreshes_home_weather_and_ticker(self):
        online = self.app[self.app.index('window.addEventListener("online"'):]
        online = online[: online.index("});") + 3]
        for call in ("loadFavs(true)", "loadGlobal(true)", "loadTicker()", "loadWeather()"):
            self.assertIn(call, online)
        self.assertIn("offlineRetryTimer = setInterval(", self.app)
        self.assertIn("}, 15000);", self.app)

    def test_request_tab_explains_the_connection_requirement(self):
        self.assertIn('id="pay-offline"', self.html)
        self.assertIn("payOffline", self.i18n)
        self.assertIn("function marketOffline()", self.app)
        self.assertIn("notice.hidden = !blocked", self.app)
        self.assertIn("create.disabled = blocked", self.app)

    def test_every_language_has_the_new_copy(self):
        self.assertEqual(self.i18n.count("offlineCached:"), 8)
        self.assertEqual(self.i18n.count("offlineRetrying:"), 8)
        self.assertEqual(self.i18n.count("payOffline:"), 8)


if __name__ == "__main__":
    unittest.main()
