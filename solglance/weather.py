"""Weather from Open-Meteo (no key) and the saved place file."""

from __future__ import annotations

import json
import urllib.parse
import urllib.request
from pathlib import Path

from solglance.cache import FileCache
from solglance.errors import UpstreamError

UA = {"user-agent": "SolGlance/1.0"}
DEFAULT_PLACE = {
    "name": "London",
    "timezone": "Europe/London",
    "admin1": "England",
    "country": "United Kingdom",
    "lat": 51.5074,
    "lon": -0.1278,
}


def _get_json(url: str) -> dict:
    req = urllib.request.Request(url, headers=UA)
    try:
        with urllib.request.urlopen(req, timeout=15) as response:
            return json.loads(response.read().decode("utf-8"))
    except Exception as exc:
        raise UpstreamError("network", "weather request failed") from exc


def geocode(cache: FileCache, q: str, lang: str) -> list[dict]:
    q = (q or "").strip()
    if not q:
        return []
    lang = "fa" if lang == "fa" else "en"
    key = f"geo2:{lang}:{q.lower()}"
    cached = cache.get(key)
    if isinstance(cached, list):
        return cached
    params = urllib.parse.urlencode({"name": q, "count": 5, "language": lang, "format": "json"})
    data = _get_json("https://geocoding-api.open-meteo.com/v1/search?" + params)
    rows = []
    for item in data.get("results") or []:
        if item.get("latitude") is None or item.get("longitude") is None:
            continue
        rows.append(
            {
                "name": item.get("name") or "",
                "admin1": item.get("admin1") or "",
                "country": item.get("country") or "",
                "lat": item["latitude"],
                "lon": item["longitude"],
                "timezone": item.get("timezone") or "",
            }
        )
    cache.set(key, rows, 86400)
    return rows


def _stale_forecast(cache: FileCache, key: str) -> dict | None:
    data, ts = cache.get_stale_with_meta(key)
    if not isinstance(data, dict):
        return None
    return {
        **data,
        "stale": True,
        "offline": True,
        "cached_at": int(ts) if ts is not None else None,
    }


def forecast(cache: FileCache, lat: float, lon: float) -> dict:
    lat = round(float(lat), 2)
    lon = round(float(lon), 2)
    key = f"wx2:{lat}:{lon}"
    cached = cache.get(key)
    if isinstance(cached, dict):
        return cached
    params = urllib.parse.urlencode(
        {
            "latitude": lat,
            "longitude": lon,
            "current": "temperature_2m,weather_code,is_day,wind_speed_10m",
            "daily": "weather_code,temperature_2m_max,temperature_2m_min",
            "timezone": "auto",
            "forecast_days": 3,
        }
    )
    try:
        data = _get_json("https://api.open-meteo.com/v1/forecast?" + params)
        cur = data.get("current") or {}
        daily = data.get("daily") or {}
        dates = daily.get("time") or []
        codes = daily.get("weather_code") or []
        highs = daily.get("temperature_2m_max") or []
        lows = daily.get("temperature_2m_min") or []
        days = []
        for i, day in enumerate(dates):
            days.append(
                {
                    "date": day,
                    "code": codes[i] if i < len(codes) else None,
                    "max": highs[i] if i < len(highs) else None,
                    "min": lows[i] if i < len(lows) else None,
                }
            )
        result = {
            "current": {
                "temp": cur.get("temperature_2m"),
                "code": cur.get("weather_code"),
                "is_day": cur.get("is_day"),
                "wind": cur.get("wind_speed_10m"),
            },
            "days": days,
            "timezone": data.get("timezone") or "",
            "utc_offset_seconds": data.get("utc_offset_seconds"),
        }
    except UpstreamError:
        stale = _stale_forecast(cache, key)
        if stale is not None:
            return stale
        raise
    except Exception as exc:
        raise UpstreamError("network", "weather parse failed") from exc
    cache.set(key, result, 900)
    return result


def load_place(cache_dir) -> dict:
    path = Path(cache_dir) / "place.json"
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except Exception:
        return dict(DEFAULT_PLACE)
    if not isinstance(data, dict) or not isinstance(data.get("name"), str) or not data["name"].strip():
        return dict(DEFAULT_PLACE)
    try:
        lat = float(data.get("lat"))
        lon = float(data.get("lon"))
    except (TypeError, ValueError):
        return dict(DEFAULT_PLACE)
    if not (-90 <= lat <= 90 and -180 <= lon <= 180):
        return dict(DEFAULT_PLACE)
    return {
        "name": data["name"].strip(),
        "admin1": data.get("admin1") or "",
        "country": data.get("country") or "",
        "lat": lat,
        "lon": lon,
        "timezone": data.get("timezone") or DEFAULT_PLACE["timezone"],
    }


def normalize_place(body: dict) -> dict:
    if not isinstance(body, dict):
        raise ValueError("bad_place")
    name = body.get("name")
    if not isinstance(name, str) or not name.strip() or len(name.strip()) > 80:
        raise ValueError("bad_place")
    lat = body.get("lat")
    lon = body.get("lon")
    for value in (lat, lon):
        if isinstance(value, bool) or not isinstance(value, (int, float)):
            raise ValueError("bad_place")
    lat = float(lat)
    lon = float(lon)
    if not (-90 <= lat <= 90 and -180 <= lon <= 180):
        raise ValueError("bad_place")
    place = {
        "name": name.strip(),
        "admin1": str(body.get("admin1") or ""),
        "country": str(body.get("country") or ""),
        "lat": lat,
        "lon": lon,
        "timezone": str(body.get("timezone") or DEFAULT_PLACE["timezone"]),
    }
    return place


def save_place(cache_dir, body: dict) -> dict:
    place = normalize_place(body)
    path = Path(cache_dir) / "place.json"
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(place, ensure_ascii=False), encoding="utf-8")
    return place
