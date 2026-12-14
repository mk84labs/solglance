"""Runtime settings. The API key stays in the environment, never in the page."""

from __future__ import annotations

import os
from dataclasses import dataclass
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent


def load_dotenv(path: Path | None = None) -> None:
    if path is None:
        env_path = ROOT / ".env"
        if not env_path.exists():
            alt = os.environ.get("SOLGLANCE_ENV_FILE")
            if alt:
                p = Path(alt)
                if p.exists():
                    env_path = p
    else:
        env_path = path
    if not env_path.exists():
        return
    for line in env_path.read_text(encoding="utf-8").splitlines():
        stripped = line.strip()
        if not stripped or stripped.startswith("#") or "=" not in stripped:
            continue
        key, value = stripped.split("=", 1)
        key = key.strip()
        value = value.strip().strip('"').strip("'")
        if key and key not in os.environ:
            os.environ[key] = value


@dataclass(frozen=True)
class Settings:
    api_key: str
    plan: str  # public, demo, or pro
    rpc_urls: tuple[str, ...]
    devnet_rpc_urls: tuple[str, ...]
    network: str  # mainnet or devnet
    tx_limit: int
    port: int
    cache_dir: Path
    # A hosted demo binds every interface and takes the port the platform gives it.
    host: str = "127.0.0.1"
    public: bool = False
    # WalletConnect project ID for the optional phone-QR connect. Blank hides that option.
    wc_project_id: str = ""

    @property
    def cg_base(self) -> str:
        if self.plan == "pro":
            return "https://pro-api.coingecko.com/api/v3"
        return "https://api.coingecko.com/api/v3"

    @property
    def cg_header(self) -> dict[str, str]:
        if not self.api_key:
            return {}
        if self.plan == "pro":
            return {"x-cg-pro-api-key": self.api_key}
        return {"x-cg-demo-api-key": self.api_key}


def walletconnect_project_id() -> str:
    # A project ID is 32 hex characters. Anything else is ignored, so a typo hides the option.
    value = os.environ.get("WALLETCONNECT_PROJECT_ID", "").strip()
    if 8 <= len(value) <= 64 and value.isalnum():
        return value
    return ""


def settings() -> Settings:
    load_dotenv()
    # CG_PRO_KEY wins when set: the Pro host and header, and the Pro features.
    pro_key = os.environ.get("CG_PRO_KEY", "").strip()
    key = pro_key or os.environ.get("COINGECKO_API_KEY", "").strip()
    plan = os.environ.get("COINGECKO_API_PLAN", "").strip().lower()
    if plan == "analyst":
        plan = "pro"
    if plan not in ("public", "demo", "pro"):
        plan = "demo" if key else "public"
    if plan == "public" and key:
        plan = "demo"
    if plan != "public" and not key:
        plan = "public"
    if pro_key:
        plan = "pro"

    custom_rpc = os.environ.get("SOLANA_RPC_URL", "").strip()
    urls = []
    if custom_rpc:
        urls.append(custom_rpc)
    for url in (
        "https://solana-rpc.publicnode.com",
        "https://api.mainnet-beta.solana.com",
    ):
        if url not in urls:
            urls.append(url)

    devnet_urls = []
    devnet_custom = os.environ.get("SOLANA_DEVNET_RPC_URL", "").strip()
    if devnet_custom:
        devnet_urls.append(devnet_custom)
    for url in ("https://api.devnet.solana.com",):
        if url not in devnet_urls:
            devnet_urls.append(url)
    network = os.environ.get("SOLGLANCE_NETWORK", "").strip().lower()
    if network not in ("mainnet", "devnet"):
        network = "mainnet"

    try:
        tx_limit = int(os.environ.get("SOLGLANCE_TX_LIMIT", "40"))
    except ValueError:
        tx_limit = 40
    tx_limit = max(10, min(tx_limit, 80))

    public = os.environ.get("SOLGLANCE_PUBLIC", "").strip() == "1"
    port_source = os.environ.get("PORT", "") if public else ""
    if not port_source:
        port_source = os.environ.get("SOLGLANCE_PORT", "47321")
    try:
        port = int(port_source)
    except ValueError:
        port = 47321

    return Settings(
        api_key=key,
        plan=plan,
        rpc_urls=tuple(urls),
        devnet_rpc_urls=tuple(devnet_urls),
        network=network,
        tx_limit=tx_limit,
        port=port,
        cache_dir=ROOT / "cache",
        host="0.0.0.0" if public else "127.0.0.1",
        public=public,
        wc_project_id=walletconnect_project_id(),
    )
