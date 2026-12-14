"""Open SolGlance: a small window on the desk, backed by a local server."""

from __future__ import annotations

import logging
import os
import shutil
import subprocess
import sys
import threading
import time
import webbrowser

from solglance.cache import FileCache
from solglance.coingecko import CoinGecko
from solglance.config import settings
from solglance.server import make_server
from solglance.service import Service
from solglance.solana import Solana
from solglance.stream import PriceStream

log = logging.getLogger("solglance")


def _port_is_free(port: int) -> bool:
    import socket

    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        try:
            sock.bind(("127.0.0.1", port))
        except OSError:
            return False
    return True


def _pick_port(preferred: int) -> int:
    for port in range(preferred, preferred + 10):
        if _port_is_free(port):
            return port
    return preferred


def _chrome_app(url: str) -> bool:
    names = (
        "google-chrome",
        "google-chrome-stable",
        "chromium",
        "chromium-browser",
        "msedge",
        "microsoft-edge",
    )
    candidates = [path for path in (shutil.which(name) for name in names) if path]
    candidates += [
        r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
        r"C:\Program Files\Microsoft\Edge\Application\msedge.exe",
        r"C:\Program Files\Google\Chrome\Application\chrome.exe",
    ]
    for path in candidates:
        if not path or not os.path.exists(path):
            continue
        try:
            subprocess.Popen(
                [path, f"--app={url}", "--window-size=470,860", "--new-window"],
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
            )
            return True
        except OSError:
            continue
    return False


def _pywebview(url: str) -> bool:
    try:
        import webview
    except ImportError:
        return False

    class WindowApi:
        def __init__(self):
            self.window = None

        def set_on_top(self, on: bool) -> None:
            if self.window is not None:
                self.window.on_top = bool(on)

        def close(self) -> None:
            if self.window is not None:
                self.window.destroy()

        def minimize(self) -> None:
            if self.window is not None:
                self.window.minimize()

    api = WindowApi()
    window = webview.create_window(
        "SolGlance",
        url,
        js_api=api,
        width=470,
        height=860,
        frameless=True,
        easy_drag=False,
        on_top=True,
        resizable=True,
        min_size=(400, 640),
    )
    api.window = window
    webview.start()
    return True


def main() -> None:
    logging.basicConfig(level=logging.INFO, format="%(message)s")
    cfg = settings()
    cache = FileCache(cfg.cache_dir)
    service = Service(cfg, CoinGecko(cfg, cache), Solana(cfg.rpc_urls, cache), cache)
    stream = PriceStream(cfg.api_key, enabled=cfg.plan == "pro")
    port = cfg.port if cfg.public else _pick_port(cfg.port)
    server = make_server(service, port, stream, host=cfg.host)
    thread = threading.Thread(target=server.serve_forever, name="solglance-http", daemon=True)
    thread.start()
    stream.start()
    log.info("Live stream: %s", "on" if stream.enabled else "off")
    base = f"http://127.0.0.1:{port}/"
    browser = "--browser" in sys.argv
    log.info("SolGlance is running at %s", base)
    log.info("CoinGecko plan: %s. Solana reads stay on this computer.", cfg.plan)
    if "--serve" in sys.argv:
        log.info("Serving only. Press Ctrl+C to quit.")
    elif browser:
        webbrowser.open(base + "?shell=desk")
    else:
        try:
            opened = _pywebview(base + "?shell=py")
        except Exception as exc:
            log.info("Desktop window unavailable (%s).", exc)
            opened = False
        if opened:
            server.shutdown()
            return
        if not _chrome_app(base + "?shell=app"):
            webbrowser.open(base + "?shell=desk")
    log.info("Leave this window open. Press Ctrl+C to quit.")
    try:
        while True:
            time.sleep(1)
    except KeyboardInterrupt:
        log.info("Stopped.")
    finally:
        server.shutdown()


if __name__ == "__main__":
    main()
