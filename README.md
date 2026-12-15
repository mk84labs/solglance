<div align="center">
  <img src="web/logo.png" width="72">
  <h1>SolGlance</h1>
  <p><b>A beautiful Windows desktop widget that takes Solana payments, plus live CoinGecko markets at a glance.</b></p>
  <p>
    <img src="https://img.shields.io/badge/License-MIT-blue.svg" alt="License: MIT">
    <img src="https://img.shields.io/badge/Windows-0078D6?logo=windows&logoColor=white" alt="Windows">
    <img src="https://img.shields.io/badge/Python-3.11+-3776AB?logo=python&logoColor=white" alt="Python 3.11+">
  </p>
  <p>
    <a href="https://solglance.mk84.business/"><b>Live Web Demo</b></a> ·
    <a href="#quick-start">Quick Start</a> ·
    <a href="https://github.com/mk84labs/solglance">Repository</a>
  </p>
  <p>▶ Demo video: <a href="https://x.com/MK84Labs/status/2132939247392878699">https://x.com/MK84Labs/status/2132939247392878699</a></p>
  <p><sub>Built for the CoinGecko x Superteam "Long Tail" hackathon, Consumer Apps track.</sub></p>
</div>

![SolGlance desktop widget toggling between full and collapsed bar](docs/solglance-collapse-demo.gif)

## Screenshots

| Home | Request (Devnet) | Solana |
|:---:|:---:|:---:|
| <img src="docs/screenshots/home.png" width="260" alt="Home tab: clock, calendar, weather, market overview and favourite coins"> | <img src="docs/screenshots/request.png" width="260" alt="Request tab on Devnet: Nova Cafe payment request for $4.50 with a Solana Pay QR code"> | <img src="docs/screenshots/solana.png" width="260" alt="Solana tab: SOL market data, network stats and main Solana tokens from CoinGecko"> |
| **Home** | **Request** (Devnet) | **Solana** |

## Try it in 60 seconds (for judges)

A real on-chain Devnet payment, no install and no wallet extension:

1. Open the live demo: **<https://solglance.mk84.business/>**
2. Click the **Settings** button in the top bar (the sliders icon). Under **Network**, choose **Devnet**. The badge **DEVNET · test money** appears.
3. Open the **Request** tab. If **Your Solana address** is empty, paste any valid Solana public address. Pick **SOL** as the token (the test wallet pays SOL only; SOL is also the default on Devnet), enter an amount, and press **Create request**.
4. Press **"Pay with a test wallet (Devnet)"**. The demo faucet funds a throwaway wallet, which signs and sends the payment on Devnet. The card flips to a green **Paid** with a Solscan (devnet) link.

The hosted demo runs the same server and UI in a browser with a CoinGecko Pro key. The Windows desktop widget itself (card drawn over the wallpaper, native customer window) is Windows-only.

## Windows desktop experience

`host/` is a .NET 8 WinForms + WebView2 host (`SolGlanceHost.exe`). It renders the web UI offscreen and draws it as a layered window over the wallpaper: pixels outside the rounded card are transparent and click-through. It starts the local Python server and loads `/?shell=layer`. When you want it out of the way, the widget collapses into a slim compact bar and expands again on click.

**Show to customer** opens `customer.html` in its own borderless WebView2 window (`CustomerWindow`, title "SolGlance · Request", has a taskbar entry). If a second monitor exists it is centered there, otherwise on the primary. In a plain browser it opens as a popup (`window.open`).

Installer: `setup/solglance.iss` (Inno Setup 6) → `SolGlance-Setup.exe`. Per-user install to `%LOCALAPPDATA%\SolGlance`, no admin. Autostart and desktop icon default OFF. Requires WebView2 Runtime and Python 3.11+. Does not create or copy a `.env`.

## Tabs

Five tabs: **Home**, **Request**, **Wallet**, **Solana**, **What if**. **Learn** is a panel opened from the help (?) button in the header.

### Home
Solar-system analog clock with seconds on the edge, mini calendar with day notes, weather from Open-Meteo (the chosen place's timezone drives the clock), Fear & Greed index, total market cap, BTC dominance, favourite coins with price alerts (a triggered alert rings a 3-note chime three times, unless sound is muted), and a trending ticker of Solana pools. Tap a token in the ticker, then **Token check**: pool age, liquidity, 24h volume, supply, mint/freeze authority status. Raw facts, no score.

### Request
Ask for any token you accept. The payer signs in their own wallet; this card only watches. See [Request & customer display workflow](#request--customer-display-workflow).

### Wallet
Paste a public Solana address, connect a browser wallet extension, or scan a WalletConnect QR (optional, needs a project ID). SOL and SPL holdings (Token and Token-2022) with logos and share of total; unpriced tokens listed separately. Latest swaps and transfers with detail view. Several saved wallets with a combined All wallets view. Buy replay priced with CoinGecko history. Read-only.

### Solana
SOL card with rank, market cap, 24h range; main tokens; best 7-day and 30-day results among Solana-native coins from the CoinGecko `solana-ecosystem` category (stablecoin/meme/wrapped/bridged/staked/tokenized filtered out); Solana sectors and trending pools; live network stats from Solana RPC (TPS, typical fee, SOL staked, epoch progress).

### What if
Modes: "If I had bought", "Instead of", "Reached size". Uses CoinGecko history; if there is no price that day the card says so and never interpolates. Yesterday/week/month/year windows and 24h–1y high/low. Shareable image. Ends with "past performance, not a prediction".

### Learn panel
A short guide for people new to wallets, linking to CoinGecko Learn and the Solana docs.

Settings: Language, Calendar, Dark/Light theme, Shop name, Network (Mainnet/Devnet), Accepted tokens.

## Request & customer display workflow

- **Tokens:** SOL, USDC, USDT, JUP, BONK, PYTH, JTO, WIF (mainnet); the seller ticks which ones they accept in Settings ("Accepted tokens"). Devnet: SOL and devnet USDC only.
- **Amount:** in USD, EUR or GBP, with optional label and message. Converted with the live CoinGecko rate; shows rate and token amount (rounded up at token decimals). Quote holds 30 min for stablecoins, 5 min for the rest, with refresh/re-quote.
- **Output:** QR code + copyable link; "Save image" invoice image; timer ring.
- **Merchant address lock:** once a valid address is entered (or picked from saved wallets), it collapses to a locked read-only line (name if saved + shortened address); editable only via the "Change" button.
- **Live request:** the form collapses to a summary with "Edit" (reopens the form) and "Cancel" (stops watching, tells the customer window to cancel, resets).
- **Customer window:** shop name, request note/message, fiat amount, token amount and logo, QR, countdown, and its own language switch with 8 languages (English, Español, Português (Brasil), Türkçe, Chinese (Simplified), Hindi, Persian and Arabic, with right-to-left layouts for Persian and Arabic). After payment it shows Paid with requested/received lines and time; when idle it shows "Ready for the next customer". The customer can switch token before paying (fresh reference; the widget follows).
- **Detection:** the server watches the reference over Solana RPC (`GET /api/pay/status`); checks recipient, amount ≥ quoted amount, SPL mint. Also detects Phantom Mobile transfers that drop the reference: when no reference signature matches, it checks the recipient's recent signatures after the request was created and matches the same token/mint within 0.5% below / 5% above the requested amount.
- **Outcomes shown honestly:** failed payment, wrong token, wrong recipient, underpaid (with remainder request and "Accept anyway"), late payment "Paid (after quote expired)", extra received. Chime on payment with mute. Paid card shows short signature + Solscan link, "See in wallet", "New request". Watching stops after 10 minutes.
- **Today's payments** line and history.
- **Timezone:** paid time, today's payment history, invoice "valid until", and the customer window countdown use the timezone of the weather place chosen on Home, falling back to the machine zone; the customer window receives the zone so both agree.
- **No keys held:** the app holds no keys for the merchant and signs nothing; the payer signs in their own wallet (Phantom, Solflare, any Solana Pay wallet).
- **Rate:** cached 60 s per coin and currency; if CoinGecko fails, the last good rate up to 10 minutes old is used and the card shows its age.

## Devnet sandbox

Settings has a Network switch: Mainnet (default) / Devnet. On Devnet prices still come from CoinGecko, the badge reads **DEVNET · test money**, payments are checked on the devnet Solana RPC, Solscan links use `?cluster=devnet`, and devnet payments never mix into Mainnet "Today" totals. Devnet offers SOL and devnet USDC only.

- **Test wallet button (browser view):** on Devnet, the button **"Pay with a test wallet (Devnet)"** appears. It creates a throwaway keypair in memory (never stored or sent); the server's demo faucet funds it via `POST /api/devnet/fund` (devnet only, limited per IP per hour and 25 per day server-wide), then the page signs and sends the payment. If the faucet is empty or limited, the card shows the test address to fund at <https://faucet.solana.com> and a **"Check funding & pay"** button.
- **Phantom:** enable Testnet mode → Devnet, get test SOL at <https://faucet.solana.com>, scan the QR.

## Offline / cache resilience

When the internet drops, Home cards, favourites, the ticker and weather fall back to the last good on-disk values; responses carry `stale`, `offline` and `cached_at`, and the page shows "Offline · cached Xm ago" / "Offline · retrying" in amber. Only real network failures are marked offline; HTTP 429 rate-limit fallbacks are not called offline.

Request shows a notice while offline: "You're offline. Creating and verifying a live Solana Pay request needs an internet connection, and will resume on its own."

A single-endpoint RPC/upstream error does not trigger the global connection banner.

Disk cache lives in `cache/` next to `app.py` (`cache/` is gitignored). For the installed desktop app that is `%LOCALAPPDATA%\SolGlance\cache`. Entries are written atomically (temp file + `os.replace`); the cache is capped at 256 MB and evicts its oldest files when it goes over.

### Local disk logo cache

CoinGecko image URLs in the UI are rewritten to `/api/logo?u=<url>`. `/api/logo` accepts only https URLs whose exact hostname is `coin-images.coingecko.com` or `assets.coingecko.com`; ports, credentials/userinfo and other schemes are rejected (not an open proxy). Redirects are followed only if the target is also whitelisted. Only `image/*` content types, non-empty, max 512 KB. Upstream 404 → `404 logo_not_found`; other failures → `502`.

Cached on disk under `<cache dir>/logos` keyed by sha256, written atomically (temp file + `os.replace`). Served with `Cache-Control: public, max-age=604800` (7 days), so logos already fetched keep showing when offline.

## How SolGlance uses CoinGecko

Market, token and pool data comes from CoinGecko and GeckoTerminal; Solana RPC supplies network stats, balances and payment checks, and Open-Meteo supplies weather. SolGlance works with no key (public API), with a free Demo key (enough to run your own copy), or with a paid key that unlocks more history, wallet endpoints and the live stream. Endpoints below are the ones the code calls; the Plan column says when each is used.

| Endpoint | Feature that uses it | Plan |
|---|---|---|
| `GET /simple/price` | **Home** favourites, **Solana** SOL card, **Wallet** buy replay, **What if**, **Request** fiat conversion (USD/EUR/GBP) | public / demo / pro |
| `GET /simple/token_price/solana` | **Wallet** SPL token holdings | public / demo / pro |
| `GET /coins/solana/contract/{mint}` | **Wallet** token names/logos, **What if** by mint/address | public / demo / pro |
| `GET /search` | **What if** and favourites "add a token" coin search | public / demo / pro |
| `GET /coins/markets` | **Home** favourites, **Solana** rankings and movers, coin cards | public / demo / pro |
| `GET /coins/list?include_platform=true` | **Solana** (find Solana-native coins) | public / demo / pro |
| `GET /coins/categories` | **Solana** sectors | public / demo / pro |
| `GET /coins/{id}` | Coin detail card, **What if** 7d/30d/1y stats, **Solana** category filter | public / demo / pro |
| `GET /coins/{id}/history?date=dd-mm-yyyy` | **What if** ("If I had bought", "Instead of") — price on the chosen day (about 365 days back without a pro key) | public / demo / pro |
| `GET /coins/{id}/market_chart` | **What if** yesterday/week/month/year windows, **Wallet** buy replay | public / demo / pro |
| `GET /global` | **Home** Fear & Greed, total market cap, BTC dominance | public / demo / pro |
| `GET /onchain/networks/solana/trending_pools` | **Home** trending ticker | any key |
| `GET /onchain/networks/solana/pools/{pool}` | **What if** for pool-only tokens | any key |
| `GET /onchain/networks/solana/pools/{pool}/ohlcv/day` | **What if** / **Wallet** buy replay for pool-only tokens | any key |
| `GET /onchain/networks/solana/wallets/{address}/trades` | **Wallet** swaps | pro |
| `GET /onchain/wallets/{address}/pnl` | **Wallet** activity / realized PnL | pro |
| `wss://stream.coingecko.com/v1`, channel `CGSimplePrice` | **Home** favourites and **Wallet** holdings live prices | pro |
| GeckoTerminal `/networks/solana/trending_pools` | **Home** trending ticker and **Solana** pools (ticker fallback without a key) | public |
| GeckoTerminal `/networks/solana/tokens/{mint}` and `/tokens/{mint}/pools` | **Token check** liquidity, volume, supply, pool | public |
| GeckoTerminal `/networks/solana/pools/{pool}` and `/pools/{pool}/ohlcv/day` | **Token check** pool age and reserves; price and candles fallback | public |

Request uses the same `simple/price` endpoint to convert a USD, EUR or GBP amount into the chosen token, and prints the live rate and the CoinGecko attribution next to the number. Its rate is cached for 60 seconds per coin and currency; if CoinGecko rate-limits or fails, the last good rate (up to 10 minutes old) is used and the card says how old it is. Prices are fetched by the server only — the page never calls CoinGecko.

Values SolGlance derives itself — the typical fee, share of SOL staked, portfolio shares, buy-replay results and What-if answers — are the app's own calculations from public API and RPC data, not figures reported by CoinGecko.

The local server caches responses on disk (TTLs from 25 seconds to 24 hours) so a refresh does not hammer the API. Hosted mode adds shared cache, request coalescing, and stale-cache fallback with 429 cooldown. When rate-limited, the card says so — never invents data. CoinGecko is credited with a "Prices by CoinGecko" footer and a source line under each data block. Data powered by [CoinGecko](https://www.coingecko.com/en/api).

## How Solana is used

For on-chain data that is not in the CoinGecko API, the local Python server reads Solana itself over JSON-RPC. It tries `SOLANA_RPC_URL` first if set, then `https://solana-rpc.publicnode.com`, then `https://api.mainnet-beta.solana.com`. Devnet uses `SOLANA_DEVNET_RPC_URL` if set, else `https://api.devnet.solana.com`.

- **Wallet**: SOL balance via `getBalance`; SPL token accounts via `getTokenAccountsByOwner` (jsonParsed) for both Token and Token-2022 programs. Prices come from CoinGecko.
- **Wallet activity**: recent signatures via `getSignaturesForAddress`, each read with `getTransaction` (jsonParsed). The wallet's SOL and token balance changes are classified into swaps and transfers. With a Pro CoinGecko plan, CoinGecko's on-chain wallet trades and PnL are used instead; without Pro data, Solana RPC is read.
- **Token check**: `getAccountInfo` (jsonParsed) on the mint account itself to read mint authority, freeze authority, supply and decimals. Pool age, liquidity and volume come from GeckoTerminal and CoinGecko on-chain data for Solana pools.
- **Network stats**: TPS from `getRecentPerformanceSamples`; typical fee = 5000-lamport base fee + median recent `getRecentPrioritizationFees` priority fee (for an assumed 200k compute units), converted to USD with the CoinGecko SOL price; SOL staked % = activated stake of vote accounts (`getVoteAccounts`) / total supply (`getSupply`); epoch and epoch progress/hours left from `getEpochInfo`. Staking explainer uses current network inflation from `getInflationRate`.
- **Request**: builds a Solana Pay `solana:` transfer request with a fresh random 32-byte reference, labelled `amount`, `spl-token` (every token except SOL) and optional `label`/`message`. While the card is open it polls `getSignaturesForAddress` on the reference and reads hits with `getTransaction` (jsonParsed), checking the destination (recipient), that the paid amount is at least the quoted token amount, and that an SPL transfer is of the requested mint into the recipient's token account; decimals come from the transaction itself, so 5-, 6- and 9-decimal tokens all verify. Devnet lists only SOL and devnet USDC. The link is signed and sent by the payer's own wallet.

Read-only on mainnet: only public addresses are read; the app never signs or sends a transaction. The only signed transactions are the Devnet sandbox ones (demo faucet funding and the throwaway test wallet), which move test SOL only.

## Quick Start

### Run from source

```bash
pip install -r requirements.txt   # optional: pywebview, websocket-client, solders
python app.py --browser           # opens a browser tab
python app.py --serve             # then open http://127.0.0.1:47321/?shell=desk
```

`run.bat` and `run.sh` are included. Optional: copy `.env.example` to `.env` next to `app.py` and set `COINGECKO_API_KEY` (Demo or Pro); see [Configuration](#configuration).

### Windows build / install

Build steps are in `setup/README.md`:

```bat
dotnet publish host/SolGlanceHost.csproj -c Release -r win-x64 --self-contained false -p:PublishSingleFile=true -p:IncludeNativeLibrariesForSelfExtract=true
:: copy output to setup\payload
iscc setup\solglance.iss
```

Output: `SolGlance-Setup.exe`. Per-user install to `%LOCALAPPDATA%\SolGlance`, no admin. Autostart and desktop icon default OFF. Requires WebView2 Runtime and Python 3.11+. Does not create or copy a `.env`.

## Configuration

Everything is optional; with no key the app runs on CoinGecko's public API. Copy `.env.example` to `.env` next to `app.py` and fill in what you need.

| Variable | Purpose |
|---|---|
| `COINGECKO_API_KEY` | CoinGecko API key |
| `COINGECKO_API_PLAN` | `public`, `demo`, or `pro` |
| `CG_PRO_KEY` | CoinGecko Pro API key; when set it wins over `COINGECKO_API_KEY` and calls go to the Pro API |
| `SOLANA_RPC_URL` | Custom Solana RPC endpoint |
| `SOLANA_DEVNET_RPC_URL` | Custom Solana devnet RPC endpoint |
| `SOLGLANCE_NETWORK` | `mainnet` or `devnet` |
| `SOLGLANCE_TX_LIMIT` | Transaction limit (10–80, default 40) |
| `SOLGLANCE_PORT` | Local server port (default 47321) |
| `WALLETCONNECT_PROJECT_ID` | WalletConnect project ID for QR connect |
| `SOLGLANCE_PUBLIC` | Set to `1` for hosted mode |
| `PORT` | Port for hosted mode |
| `SOLGLANCE_ENV_FILE` | Path to an env file |
| `SOLGLANCE_DEMO_FAUCET_KEY` | Devnet demo faucet secret, server-side only; otherwise generated in `keys/devnet-faucet.json` (gitignored) |

The key is read from `.env` next to `app.py`, sent only to CoinGecko in the `x-cg-demo-api-key` / `x-cg-pro-api-key` header, and never sent to the page. Without a key, the public API is used.

## Hosted / web mode

**Live demo: <https://solglance.mk84.business/>** — same server and UI in a browser, no install. It runs with a CoinGecko Pro key. The desktop widget itself (card over the wallpaper, native customer window) is Windows-only.

To host your own copy:

```bash
SOLGLANCE_PUBLIC=1 PORT=8000 python app.py --serve
```

`SOLGLANCE_PUBLIC=1` binds `0.0.0.0` and uses the platform's `PORT`. Put it behind a reverse proxy (Caddy in the hosted demo), since the per-client limiter reads the last `X-Forwarded-For` hop. `render.yaml` and `Procfile` are included; `requirements-hosted.txt` lists `websocket-client` and `solders`. Set keys in the host's environment, never in the repository. Hosted mode adds a shared cache, request coalescing and a stale-cache fallback with a cooldown after HTTP 429. Public mode rate-limits API calls per client (120 per 60 s, and 10 per 60 s on the costly endpoints: wallet, wallet replay, daydream, token check, search, coin and places), and caps the whole server at 240/25/12 upstream CoinGecko calls per minute on the Pro/Demo/public plan; over the cap it serves the cached copy instead of calling upstream.

## Project Structure

```
app.py                  entry point
run.bat, run.sh         launchers
requirements.txt        runtime deps
requirements-hosted.txt hosted deps
Procfile, render.yaml   hosted deployment
.env.example            config template
LICENSE                 MIT
solglance/              server package
  cache.py  coingecko.py  config.py  eco.py  errors.py  faucet.py
  logic.py  logos.py  pay.py  server.py  service.py
  solana.py  stream.py  weather.py
web/                    UI (plain HTML/JS/CSS)
  index.html  app.js  customer.html  customer.js  clock.js
  calendar.js  learn.js  i18n.js  styles.css  tokens.js
  logos/  fonts/  vendor/
host/                   C# Windows host (.NET 8 + WebView2)
setup/                  Inno Setup installer
tests/                  unittest suite
docs/screenshots/       home.png, request.png, solana.png
```

## Architecture

The Windows host (.NET 8, WinForms + WebView2; executable `SolGlanceHost.exe`) renders the web UI offscreen and draws it as a layered window over the wallpaper: a rounded card, click-through outside the card. It starts a local Python server (standard library only) on `127.0.0.1:47321`, which serves the UI and is the only component that talks to the outside world. The UI is plain HTML, JS and CSS with no framework.

```mermaid
flowchart LR
    H["Windows host<br/>.NET 8 + WebView2"] -- renders --> UI["Web UI<br/>web/"]
    UI -- "/api/*" --> S["Local Python server<br/>127.0.0.1:47321"]
    H -- starts --> S
    S --> CG["CoinGecko API"]
    S --> GT["GeckoTerminal"]
    S --> OM["Open-Meteo"]
    S --> RPC["Solana RPC"]
```

Server code lives in `solglance/` (CoinGecko client, Solana reads, service layer, HTTP routes, cache, price stream).

## Security & Privacy

- **No telemetry, no analytics, no accounts.** The app contacts only CoinGecko, GeckoTerminal, Open-Meteo and public Solana RPC endpoints (plus Reown's relay if you press the QR connect button).
- **Local by default.** Default bind is `127.0.0.1` (localhost only); only `SOLGLANCE_PUBLIC=1` binds all interfaces.
- **Keys stay local.** The API key is read from `.env` on the machine running the server and is sent only to CoinGecko. It is never written to the page, the logs or the repository; there is no key in this repository.
- **Read-only wallet.** The app only reads public addresses. There is no seed phrase and no private key for the merchant, and the app never signs or submits a merchant transaction; the server rejects input that looks like a seed phrase. The only keypair the server holds is the devnet demo faucet, which sends test SOL to the throwaway test wallet; that throwaway key is created in the browser's memory, signs only the devnet test payment, and is never stored or sent.
- **CSRF guard.** POST requests with a foreign `Origin` header are rejected (403), on loopback and hosted.
- **`/api/link` disabled in public mode.** The endpoint that hands a wallet's public address from the system browser back to the widget returns 404 in public mode.
- **Local storage.** Wallet addresses, favourites, alerts, language and calendar choice are kept in the browser storage of the widget on your machine. In the hosted demo, pasted addresses are sent to that server to read holdings, and the chosen weather place is kept per session cookie; use the desktop widget if you prefer everything local.
- **Honest data.** When CoinGecko is rate-limited or has no price, the card says so instead of inventing a number. Nothing here is investment advice.

## Languages

English, Español, Português (Brasil), Türkçe, Chinese (Simplified), Hindi, Persian (فارسی) and Arabic, with right-to-left layouts. Calendars: Gregorian, Jalali and Hijri.

## Tests

```bash
python -m unittest discover -s tests
```

275 tests, all passing.

## Roadmap

- Native desktop widget hosts for macOS and Linux alongside the Windows .NET / WebView2 host.
- Printable and shareable customer payment receipts with on-chain Solscan proof, plus CSV export of daily payments for shop bookkeeping.
- Multi-register sync so a shop can share live payment requests and daily totals across a counter tablet and back-office desktop.
- Optional auto-convert to USDC via Jupiter for merchants who accept SOL or SPL tokens without holding price volatility.

## Attribution

Market data © [CoinGecko](https://www.coingecko.com) and used under their API terms; the CoinGecko name and logo belong to CoinGecko. On-chain pool and token data from CoinGecko's on-chain API and [GeckoTerminal](https://www.geckoterminal.com). Weather by [Open-Meteo](https://open-meteo.com). Balances are read from public Solana RPC endpoints. Token logos in `web/logos/` belong to their respective projects and are used only to label the token. The Vazirmatn font (OFL) is bundled, and the vendored WalletConnect SDK is used under the WalletConnect Community License; see `web/vendor/`.

Demo video music: "Inspiring Advertising" by Rafael Krux, from [filmmusic.io](https://filmmusic.io/song/5515-inspiring-advertising/), licensed under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).

## License

Released under the [MIT License](LICENSE). Copyright (c) 2026 MK.