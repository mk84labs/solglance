"""Local disk-backed cache for token logos fetched from CoinGecko's image CDNs."""

from __future__ import annotations

import hashlib
import http.client
import logging
import os
import threading
import urllib.error
import urllib.request
from pathlib import Path
from urllib.parse import urlparse

log = logging.getLogger("solglance")

ALLOWED_HOSTS = frozenset({"coin-images.coingecko.com", "assets.coingecko.com"})
USER_AGENT = "Mozilla/5.0"
TIMEOUT = 5.0
MAX_BYTES = 512 * 1024


class BadLogoUrl(ValueError):
    """The ``u`` parameter is not a safe, allowed CoinGecko image URL."""


class LogoNotFound(Exception):
    """The upstream image returned 404."""


class LogoUnavailable(Exception):
    """The upstream image could not be fetched (network, size, type, redirect)."""


def safe_logo_url(raw: str) -> str:
    """Validate ``raw`` and return a normalized https URL for the fetch.

    Only an exact, lowercased hostname match in ``ALLOWED_HOSTS`` passes. Ports,
    credentials, userinfo tricks and any other scheme are all rejected so this
    endpoint cannot be used as an open proxy.
    """
    if not raw:
        raise BadLogoUrl()
    try:
        parsed = urlparse(raw)
        port = parsed.port  # raises ValueError on a malformed port
    except ValueError:
        raise BadLogoUrl() from None
    if parsed.scheme.lower() != "https":
        raise BadLogoUrl()
    if port is not None:
        raise BadLogoUrl()
    if parsed.username is not None or parsed.password is not None or "@" in parsed.netloc:
        raise BadLogoUrl()
    host = (parsed.hostname or "").lower()
    if host not in ALLOWED_HOSTS:
        raise BadLogoUrl()
    # Rebuild the URL from the validated parts so the actual request can only go
    # to the allowed host, with no port, credentials or other parser surprises.
    safe = "https://" + host + (parsed.path or "/")
    if parsed.query:
        safe += "?" + parsed.query
    return safe


def key_for(raw: str) -> str:
    """Disk key for a logo URL. The query is CoinGecko's cache-buster; strip it
    so a new ?timestamp does not write another copy of the same image."""
    parsed = urlparse(raw)
    base = parsed._replace(query="", fragment="").geturl()
    return hashlib.sha256(base.encode("utf-8")).hexdigest()


def clean_content_type(value: str) -> str:
    value = (value or "").split(";", 1)[0].strip()
    if not value or any(ord(char) < 33 or ord(char) > 126 for char in value):
        return "application/octet-stream"
    return value


class LogoStore:
    """Stores fetched logo bytes and their content type under a sha256 key."""

    def __init__(self, root: Path):
        self.root = root / "logos"
        self._lock = threading.Lock()

    def _paths(self, key: str) -> tuple[Path, Path]:
        return self.root / (key + ".bin"), self.root / (key + ".ct")

    def load(self, key: str) -> tuple[bytes, str] | None:
        data_path, ct_path = self._paths(key)
        if not data_path.is_file() or not ct_path.is_file():
            return None
        try:
            data = data_path.read_bytes()
            content_type = clean_content_type(ct_path.read_text(encoding="utf-8"))
        except OSError:
            return None
        if not data:
            return None
        if not content_type.lower().startswith("image/"):
            return None
        return data, content_type

    def save(self, key: str, data: bytes, content_type: str) -> None:
        data_path, ct_path = self._paths(key)
        content_type = clean_content_type(content_type)
        with self._lock:
            self.root.mkdir(parents=True, exist_ok=True)
            tmp_data = self.root / (key + ".bin.tmp")
            tmp_data.write_bytes(data)
            os.replace(tmp_data, data_path)
            tmp_ct = self.root / (key + ".ct.tmp")
            tmp_ct.write_text(content_type, encoding="utf-8")
            os.replace(tmp_ct, ct_path)


class _SafeRedirect(urllib.request.HTTPRedirectHandler):
    """Follow redirects only when the target is itself a safe, whitelisted URL."""

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        try:
            safe = safe_logo_url(newurl)
        except BadLogoUrl as exc:
            raise LogoUnavailable("redirect_not_allowed") from exc
        return urllib.request.Request(safe, headers={"User-Agent": USER_AGENT})


def validate_logo(data: bytes, content_type: str) -> str:
    """Enforce size, empty-body and image content-type rules.

    Returns the cleaned content type, or raises LogoUnavailable when the payload
    must not be served or cached.
    """
    content_type = clean_content_type(content_type)
    if len(data) > MAX_BYTES:
        raise LogoUnavailable("too_large")
    if not data:
        raise LogoUnavailable("empty")
    if not content_type.lower().startswith("image/"):
        raise LogoUnavailable("not_image")
    return content_type


def fetch_logo(url: str) -> tuple[bytes, str]:
    """Download a validated logo URL, returning (bytes, content_type).

    Raises LogoNotFound for an upstream 404 and LogoUnavailable for any other
    transport failure, including redirects to hosts outside the whitelist. The
    body is read up to MAX_BYTES + 1 so oversized responses can be detected by
    the caller without buffering an unbounded payload.
    """
    request = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    opener = urllib.request.build_opener(_SafeRedirect())
    try:
        with opener.open(request, timeout=TIMEOUT) as response:
            content_type = clean_content_type(response.headers.get("Content-Type") or "")
            data = response.read(MAX_BYTES + 1)
    except urllib.error.HTTPError as exc:
        if exc.code == 404:
            raise LogoNotFound() from exc
        raise LogoUnavailable() from exc
    except (urllib.error.URLError, OSError, http.client.HTTPException) as exc:
        raise LogoUnavailable() from exc
    return data, content_type
