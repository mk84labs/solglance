"""Wallet value, trade profit, and the two what-if questions."""

from __future__ import annotations

import logging
from decimal import Decimal
import re
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime, timedelta, timezone

from solglance.coingecko import CoinGecko, _float
from solglance.config import Settings
from solglance.errors import UpstreamError
from solglance.logic import (
    QUOTES,
    classify_changes,
    compare_value,
    is_solana_address,
    looks_like_secret,
    mcap_multiple,
    normalize_mint,
)
from solglance.eco import epoch_progress, parse_pools, parse_sectors, parse_tps, slot_seconds, staked_pct, typical_fee_sol
from solglance import faucet, pay
from solglance.solana import Solana
from solglance.weather import forecast, geocode, load_place, normalize_place, save_place

log = logging.getLogger("solglance")

_COIN_ID = re.compile(r"^[a-z0-9-]{1,80}$")
_POOL = re.compile(r"^[1-9A-HJ-NP-Za-km-z]{20,60}$")
STABLES = {"usdt", "usdc", "usd1", "pyusd", "usds", "dai", "fdusd", "usde"}
_TAG = re.compile(r"<[^>]+>")
_SENT = re.compile(r"(?<=[.!?])\s+")


def _clean_about(text: str) -> str:
    text = _TAG.sub(" ", text or "")
    text = re.sub(r"\s+", " ", text).strip()
    if not text:
        return ""
    parts = _SENT.split(text)
    out = " ".join(parts[:2]).strip()
    if len(out) > 300:
        out = out[:299].rsplit(" ", 1)[0].rstrip(",;:") + "…"
    return out


class Service:
    def __init__(self, cfg: Settings, cg: CoinGecko, sol: Solana, cache):
        self.cfg = cfg
        self.cg = cg
        self.sol = sol
        self.cache = cache
        devnet_urls = getattr(cfg, "devnet_rpc_urls", ())
        self.sol_devnet = Solana(devnet_urls, cache) if devnet_urls else None

    def weather(self, lang: str = "en", place: dict | None = None) -> dict:
        place = place or load_place(self.cfg.cache_dir)
        data = forecast(self.cache, place["lat"], place["lon"])
        return {"ok": True, "place": place, **data}

    def staking(self) -> dict:
        cached = self.cache.get("inflation")
        if cached is not None:
            return {"ok": True, "inflation_pct": cached}
        try:
            res = self.sol.call("getInflationRate", [])
            pct = round(float(res["total"]) * 100, 2)
        except UpstreamError:
            return {"ok": True, "inflation_pct": None}
        self.cache.set("inflation", pct, ttl=6 * 3600)
        return {"ok": True, "inflation_pct": pct}

    def places(self, q: str, lang: str) -> dict:
        q = (q or "").strip()
        if len(q) < 2 or len(q) > 60:
            return {"ok": True, "places": []}
        return {"ok": True, "places": geocode(self.cache, q, lang)}

    def coin_info(self, coin_id: str) -> dict:
        cid = _coin_id(coin_id)
        if not cid:
            raise ValueError("bad_coin")
        key = f"coininfo:{cid}"
        cached = self.cache.get(key)
        if cached is not None:
            return cached
        data = self.cg.get_json(
            f"/coins/{cid}",
            {
                "localization": "false",
                "tickers": "false",
                "market_data": "true",
                "community_data": "false",
                "developer_data": "false",
                "sparkline": "false",
            },
            ttl=300,
        )
        md = data.get("market_data") or {}
        image = data.get("image") or {}
        platforms = data.get("platforms") or {}
        on_sol = cid == "solana" or data.get("asset_platform_id") == "solana" or bool(platforms.get("solana"))
        eco = []
        cats = [c for c in data.get("categories") or [] if isinstance(c, str)]
        cats.sort(key=lambda c: "Solana" not in c)
        for cat in cats:
            if isinstance(cat, str) and ("Ecosystem" in cat or "Meme" in cat):
                eco.append(cat)
            if len(eco) >= 2:
                break
        about = _clean_about((data.get("description") or {}).get("en") or "")
        payload = {
            "ok": True,
            "coin": {
                "coin_id": cid,
                "name": data.get("name") or cid,
                "symbol": (data.get("symbol") or "").upper(),
                "image": image.get("small"),
                "price_usd": (md.get("current_price") or {}).get("usd"),
                "change_24h": md.get("price_change_percentage_24h"),
                "rank": data.get("market_cap_rank") or None,
                "market_cap": (md.get("market_cap") or {}).get("usd"),
                "on_solana": on_sol,
                "ecosystem": eco,
                "about": about,
            },
        }
        self.cache.set(key, payload, 300)
        return payload

    def set_place(self, body: dict, keep: bool = True) -> dict:
        """keep=True writes the choice to disk (desktop); keep=False only returns it (visitors)."""
        place = save_place(self.cfg.cache_dir, body) if keep else normalize_place(body)
        return {"ok": True, "place": place}

    def search(self, query: str) -> dict:
        query = (query or "").strip()
        if len(query) < 1:
            return {"ok": True, "coins": []}
        if looks_like_secret(query):
            raise ValueError("secret")
        if is_solana_address(query):
            info = self.cg.coin_by_mint(query, with_image=True)
            if not info:
                return {"ok": True, "coins": []}
            return {
                "ok": True,
                "coins": [
                    {
                        "coin_id": info.get("id"),
                        "symbol": info.get("symbol") or "",
                        "name": info.get("name") or "",
                        "image": info.get("image"),
                        "mint": info.get("mint") or query,
                        "pool": info.get("pool"),
                        "kind": "contract",
                    }
                ],
            }
        if len(query) > 80:
            query = query[:80]
        return {"ok": True, "coins": self.cg.search(query)}

    def global_summary(self) -> dict:
        out = {"ok": True, "fear_greed": None, "total_mcap_usd": None,
               "mcap_change_24h": None, "btc_dominance": None, "sol": None,
               "updated_at": None}
        try:
            data = (self.cg.get_json("/global", ttl=300) or {}).get("data") or {}
        except Exception:
            data = {}
        fg = data.get("fear_and_greed_index")
        if isinstance(fg, dict) and fg.get("value") is not None:
            try:
                val = int(fg.get("value"))
            except (TypeError, ValueError):
                val = None
            if val is not None:
                sent = fg.get("sentiment")
                allowed = ("extreme_fear", "fear", "neutral", "greed", "extreme_greed")
                if sent not in allowed:
                    if val <= 30:
                        sent = "extreme_fear"
                    elif val <= 45:
                        sent = "fear"
                    elif val <= 55:
                        sent = "neutral"
                    elif val <= 70:
                        sent = "greed"
                    else:
                        sent = "extreme_greed"
                out["fear_greed"] = {"value": val, "sentiment": sent}
        tmc = data.get("total_market_cap") or {}
        out["total_mcap_usd"] = _float(tmc.get("usd"))
        out["mcap_change_24h"] = _float(data.get("market_cap_change_percentage_24h_usd"))
        mcp = data.get("market_cap_percentage") or {}
        out["btc_dominance"] = _float(mcp.get("btc"))
        out["updated_at"] = data.get("updated_at")
        try:
            rows = self.cg.markets(["solana"], ttl=25) or []
            if rows:
                r = rows[0]
                out["sol"] = {"price": _float(r.get("current_price")),
                              "change_24h": _float(r.get("price_change_percentage_24h")),
                              "market_cap": _float(r.get("market_cap")),
                              "image": r.get("image")}
        except Exception:
            out["sol"] = None
        return out

    def favorites(self, ids_csv: str) -> dict:
        import re
        pat = re.compile(r"^[a-z0-9-]{1,64}$")
        seen = []
        for raw in (ids_csv or "").split(","):
            cid = raw.strip()
            if cid and pat.match(cid) and cid not in seen:
                seen.append(cid)
            if len(seen) >= 10:
                break
        coins = []
        if seen:
            try:
                rows = self.cg.markets(seen, ttl=25) or []
            except Exception:
                rows = []
            by_id = {r.get("id"): r for r in rows}
            for cid in seen:
                r = by_id.get(cid)
                if not r:
                    continue
                coins.append({"id": r.get("id"), "symbol": r.get("symbol"),
                              "name": r.get("name"), "image": r.get("image"),
                              "price": _float(r.get("current_price")),
                              "change_24h": _float(r.get("price_change_percentage_24h"))})
        return {"ok": True, "coins": coins}

    def _sol_universe(self, extra_pct="7d,30d"):
        base = {"vs_currency": "usd", "order": "market_cap_desc", "page": 1}
        try:
            lst = self.cg.get_json("/coins/list", {"include_platform": "true"}, ttl=86400)
        except Exception:
            lst = None
        if isinstance(lst, list):
            plat = {c["id"]: list((c.get("platforms") or {}).keys()) for c in lst if c.get("id")}
        else:
            plat = None
        excl = set()
        for cat in ("stablecoins", "solana-meme-coins", "meme-token", "trump-affiliated-tokens") + _SOL_EXCLUDE_CATS:
            try:
                p = dict(base)
                p.update({"category": cat, "per_page": 250, "sparkline": "false"})
                for r in self.cg.get_json("/coins/markets", p, ttl=86400) or []:
                    if r.get("id"):
                        excl.add(r["id"])
            except Exception:
                pass
        p = dict(base)
        p.update({"category": "solana-ecosystem", "per_page": 100,
                  "price_change_percentage": extra_pct, "sparkline": "false"})
        rows = self.cg.get_json("/coins/markets", p, ttl=1800) or []
        kept = []
        for r in rows:
            rid = r.get("id")
            if not rid or rid in excl:
                continue
            if plat is not None:
                if not (rid == "solana" or (plat.get(rid) and plat[rid][0] == "solana")):
                    continue
            if rid != "solana":
                if _SOL_EXCLUDE_NAME.search(r.get("name") or ""):
                    continue
                if _SOL_EXCLUDE_SYM.search(r.get("symbol") or ""):
                    continue
            kept.append(r)
        kept = [r for r in self._pool_map(self._sol_cat_ok, kept) if r]
        return kept, len(rows), plat is not None

    def _pool_map(self, fn, items):
        with ThreadPoolExecutor(max_workers=4) as ex:
            return list(ex.map(fn, items))

    def _sol_cat_ok(self, r):
        """Drop a row when CoinGecko's own categories for the coin call it a
        liquid-staking, bridge, wrapped, tokenized, stable or meme asset."""
        if r.get("id") == "solana":
            return r
        try:
            d = self.cg.get_json(
                "/coins/" + r["id"],
                {"localization": "false", "tickers": "false", "market_data": "false",
                 "community_data": "false", "developer_data": "false"}, ttl=86400)
        except Exception:
            return r
        for c in (d or {}).get("categories") or []:
            if _SOL_EXCLUDE_COINCAT.search(c or ""):
                return None
        return r

    def sol_eco(self) -> dict:
        def network() -> dict | None:
            try:
                cached = self.cache.get("eco:network")
                if cached is not None:
                    return cached
                samples = self.sol.call("getRecentPerformanceSamples", [10])
                fees = self.sol.call("getRecentPrioritizationFees", [])
                info = self.sol.call("getEpochInfo", [])
                tps = parse_tps(samples)
                sec_per_slot = slot_seconds(samples)
                fee_sol = typical_fee_sol(fees)
                price = None
                try:
                    price = self.cg.simple_price(["solana"]).get("solana")
                except Exception:
                    price = None
                fee_usd = fee_sol * price if fee_sol is not None and price is not None else None
                staked = self.cache.get("eco:staked")
                if staked is None:
                    try:
                        supply = self.sol.call("getSupply", [{"excludeNonCirculatingAccountsList": True}])
                        vote_accounts = self.sol.call("getVoteAccounts", [])
                        staked = staked_pct(supply, vote_accounts)
                        if staked is not None:
                            self.cache.set("eco:staked", staked, 1800)
                    except Exception:
                        staked = None
                ep = epoch_progress(info, sec_per_slot)
                result = {
                    "tps": tps,
                    "fee_sol": fee_sol,
                    "fee_usd": fee_usd,
                    "staked_pct": staked,
                    "epoch": ep.get("epoch") if ep else None,
                    "epoch_pct": ep.get("epoch_pct") if ep else None,
                    "epoch_hours_left": ep.get("epoch_hours_left") if ep else None,
                }
                self.cache.set("eco:network", result, 60)
                return result
            except Exception as exc:
                log.info("sol_eco network failed: %s", exc)
                return None

        def sectors() -> list[dict] | None:
            try:
                cached = self.cache.get("eco:sectors")
                if cached is not None:
                    return cached
                data = self.cg.get_json("/coins/categories", ttl=600)
                parsed = parse_sectors(data)
                if parsed:
                    self.cache.set("eco:sectors", parsed, 600)
                return parsed
            except Exception as exc:
                log.info("sol_eco sectors failed: %s", exc)
                return None

        def pools() -> list[dict] | None:
            try:
                cached = self.cache.get("eco:pools")
                if cached is not None:
                    return cached
                data = self.cg.gt_json("/networks/solana/trending_pools", {"page": 1}, ttl=180)
                parsed = parse_pools(data)
                if parsed:
                    self.cache.set("eco:pools", parsed, 180)
                return parsed
            except Exception as exc:
                log.info("sol_eco pools failed: %s", exc)
                return None

        with ThreadPoolExecutor(max_workers=3) as ex:
            net_future = ex.submit(network)
            sec_future = ex.submit(sectors)
            pool_future = ex.submit(pools)
            net = net_future.result()
            sec = sec_future.result()
            pool = pool_future.result()
        return {"ok": True, "network": net, "sectors": sec, "pools": pool}

    def sol_movers(self) -> dict:
        rows, total, native = self._sol_universe("24h,7d,30d")
        sol_row = next((r for r in rows if r.get("id") == "solana"), None)
        sol = None
        if sol_row:
            sol = {
                "image": sol_row.get("image"),
                "price": _float(sol_row.get("current_price")),
                "chg_24h": _float(sol_row.get("price_change_percentage_24h_in_currency")),
                "chg_7d": _float(sol_row.get("price_change_percentage_7d_in_currency")),
                "chg_30d": _float(sol_row.get("price_change_percentage_30d_in_currency")),
                "market_cap": _float(sol_row.get("market_cap")),
                "rank": sol_row.get("market_cap_rank"),
                "high_24h": _float(sol_row.get("high_24h")),
                "low_24h": _float(sol_row.get("low_24h")),
            }
        week, month = [], []
        for r in rows:
            rid = r.get("id")
            sym = (r.get("symbol") or "")
            p7 = _float(r.get("price_change_percentage_7d_in_currency"))
            p30 = _float(r.get("price_change_percentage_30d_in_currency"))
            base_row = {"id": rid, "symbol": sym.upper(), "name": r.get("name"),
                        "image": r.get("image"), "price": _float(r.get("current_price")),
                        "rank": r.get("market_cap_rank")}
            if p7 is not None:
                week.append(dict(base_row, pct=p7))
            if p30 is not None:
                month.append(dict(base_row, pct=p30))
        week.sort(key=lambda x: x["pct"], reverse=True)
        month.sort(key=lambda x: x["pct"], reverse=True)
        top = []
        for r in rows[:6]:
            top.append({"id": r.get("id"), "symbol": (r.get("symbol") or "").upper(),
                        "name": r.get("name"), "image": r.get("image"),
                        "price": _float(r.get("current_price")),
                        "pct": _float(r.get("price_change_percentage_24h_in_currency")),
                        "rank": r.get("market_cap_rank")})
        universe = len(rows)
        return {"ok": True, "week": week[:5], "month": month[:5], "top": top, "sol": sol,
                "universe": universe, "considered": total,
                "native_checked": native, "thin": universe < 10, "source": "coingecko"}

    def daydream(self, query: dict) -> dict:
        usd = _usd(query.get("usd") or 100)
        coin_id = _coin_id(query.get("id"))
        symbol = (query.get("symbol") or "").upper()
        name = query.get("name") or ""
        pool = query.get("pool")
        mint = query.get("mint")
        if mint and mint != "SOL" and not is_solana_address(mint):
            raise ValueError("bad_mint")
        if not coin_id and mint:
            try:
                info = self.cg.coin_by_mint(mint) or {}
                coin_id = _coin_id(info.get("id"))
                symbol = symbol or (info.get("symbol") or "").upper()
                name = name or (info.get("name") or "")
            except Exception:
                pass
        pool_mode = False
        if not coin_id:
            if pool and _POOL.match(pool):
                pool_mode = True
            else:
                raise ValueError("bad_coin")
        if pool_mode:
            now = self.cg.pool_now_price(pool)
        else:
            now = self.cg.simple_price([coin_id]).get(coin_id)
        windows = []
        for key, days in (("d1", 1), ("d7", 7), ("d30", 30), ("y1", 365)):
            if pool_mode:
                h = self.cg.pool_day_price(pool, datetime.now(timezone.utc).date() - timedelta(days=days))
                status, then = h["status"], h.get("price")
            else:
                try:
                    status, then = self.cg.price_at(coin_id, time.time() - days * 86400)
                except UpstreamError as e:
                    if getattr(e, "code", None) == "rate_limit":
                        raise
                    status, then = "missing", None
            windows.append(_dream_row(key, days, None, status, then, now, usd))
        if query.get("date"):
            day = _day(query["date"])
            if pool_mode:
                h = self.cg.pool_day_price(pool, day)
                windows.insert(0, _dream_row("custom", None, day.isoformat(),
                                             h["status"], h.get("price"), now, usd))
            else:
                try:
                    h = self.cg.price_on_date(coin_id, day)
                    status, then = h["status"], h.get("price")
                except UpstreamError as e:
                    if getattr(e, "code", None) == "rate_limit":
                        raise
                    status, then = "missing", None
                windows.insert(0, _dream_row("custom", None, day.isoformat(),
                                             status, then, now, usd))
        return {"ok": True, "usd": usd,
                "coin": {"coin_id": coin_id, "symbol": symbol, "name": name},
                "price_now": now, "windows": windows}

    def _coin_market_row(self, coin: str) -> dict:
        try:
            rows = self.cg.get_json("/coins/markets", {"vs_currency": "usd", "ids": coin}, ttl=120)
        except UpstreamError:
            return {}
        return (rows or [{}])[0] if rows else {}

    def token_check(self, mint: str, pool: str = "", native: bool = False, coin: str = "") -> dict:
        """Raw on-chain facts about one token. No score, no rating, no advice."""
        coin = (coin or "").strip().lower()
        if coin and not _coin_id(coin):
            raise ValueError("bad_coin")
        pool = (pool or "").strip()
        if pool and not _POOL.match(pool):
            raise ValueError("bad_request")
        if not mint and coin == "solana":
            native = True
        if native:
            row = self._coin_market_row("solana")
            return {
                "ok": True,
                "native": True,
                "symbol": "SOL",
                "supply": _float(row.get("total_supply")),
                "mint_checked": False,
            }
        if not mint and coin:
            # A favourite or ecosystem row only carries a CoinGecko id. Find its Solana mint;
            # if it has none, this asset is native to another chain and there is nothing on
            # Solana to read — say that instead of showing empty rows.
            mint = (self.cg.coin_platforms(coin) or {}).get("solana") or ""
            if not mint:
                row = self._coin_market_row(coin)
                return {
                    "ok": True,
                    "offchain": True,
                    "symbol": str(row.get("symbol") or "").upper(),
                    "name": row.get("name") or "",
                    "supply": _float(row.get("total_supply")),
                    "mint_checked": False,
                }
        mint = (mint or "").strip()
        if not mint or not is_solana_address(mint):
            raise ValueError("bad_mint")
        info = self.cg.gt_token_info(mint) or {}
        if not pool:
            pool = self.cg.gt_token_pool(mint)
        pool_info = self.cg.gt_pool_info(pool) if pool else {}
        account = self.sol.mint_info(mint) or {}

        if not info and not account:
            return {"ok": False, "error": "no_data"}

        volume = info.get("volume_usd")
        vol_h24 = _float(volume.get("h24")) if isinstance(volume, dict) else _float(volume)
        if vol_h24 is None:
            pool_vol = pool_info.get("volume_usd")
            vol_h24 = _float(pool_vol.get("h24")) if isinstance(pool_vol, dict) else None

        liquidity = _float(pool_info.get("reserve_in_usd"))
        if liquidity is None:
            liquidity = _float(info.get("total_reserve_in_usd"))

        created = pool_info.get("pool_created_at")
        age_days = None
        if created:
            try:
                age_days = (datetime.now(timezone.utc) - datetime.fromisoformat(
                    str(created).replace("Z", "+00:00"))).days
            except ValueError:
                age_days = None

        supply = None
        if account.get("supply"):
            try:
                supply = int(account["supply"]) / (10 ** int(account.get("decimals") or 0))
            except (TypeError, ValueError, ZeroDivisionError):
                supply = None
        if supply is None:
            supply = _float(info.get("total_supply"))

        return {
            "ok": True,
            "symbol": str(info.get("symbol") or "").upper(),
            "name": info.get("name") or "",
            "image": info.get("image_url") or "",
            "price": _float(info.get("price_usd")),
            "market_cap": _float(info.get("market_cap_usd")),
            "volume_24h": vol_h24,
            "liquidity": liquidity,
            "supply": supply,
            "pool_created_at": created,
            "pool_age_days": age_days,
            "mint_authority": account.get("mint_authority"),
            "freeze_authority": account.get("freeze_authority"),
            "mint_checked": bool(account),
        }

    def coin_stats(self, coin_id: str) -> dict:
        cid = _coin_id(coin_id)
        if not cid:
            raise ValueError("bad_coin")
        d = self.cg.get_json(
            f"/coins/{cid}",
            {
                "localization": "false",
                "tickers": "false",
                "market_data": "true",
                "community_data": "true",
                "developer_data": "true",
                "sparkline": "false",
            },
            ttl=600,
        )
        md = d.get("market_data") or {}

        def usd(k):
            return _float((md.get(k) or {}).get("usd"))

        def dt(k):
            return ((md.get(k) or {}).get("usd") or "")[:10] or None

        periods = {}
        for key, days in (("d7", 7), ("d30", 30), ("y1", 365)):
            try:
                pts = self.cg.chart_prices(cid, 90 if days <= 90 else 365)
            except UpstreamError as e:
                if getattr(e, "code", None) == "rate_limit":
                    raise
                pts = []
            cutoff_ms = (time.time() - days * 86400) * 1000
            win = [p for p in pts if p[0] >= cutoff_ms]
            if len(win) < 2:
                periods[key] = None
                continue
            hi = max(win, key=lambda p: p[1])
            lo = min(win, key=lambda p: p[1])
            periods[key] = {
                "high": hi[1],
                "high_date": datetime.fromtimestamp(hi[0] / 1000, timezone.utc).date().isoformat(),
                "low": lo[1],
                "low_date": datetime.fromtimestamp(lo[0] / 1000, timezone.utc).date().isoformat(),
                "points": len(win),
            }

        reliability = {
            "rank": d.get("market_cap_rank"),
            "market_cap": usd("market_cap"),
            "volume_24h": usd("total_volume"),
            "coingecko_score": _float(d.get("coingecko_score")),
            "liquidity_score": _float(d.get("liquidity_score")),
            "community_score": _float(d.get("community_score")),
            "developer_score": _float(d.get("developer_score")),
            "public_interest_score": _float(d.get("public_interest_score")),
            "genesis_date": d.get("genesis_date"),
        }

        return {
            "ok": True,
            "coin_id": cid,
            "day": {"high": usd("high_24h"), "low": usd("low_24h")},
            "ath": {"price": usd("ath"), "date": dt("ath_date"), "pct": usd("ath_change_percentage")},
            "atl": {"price": usd("atl"), "date": dt("atl_date"), "pct": usd("atl_change_percentage")},
            "periods": periods,
            "reliability": reliability,
        }

    # The home ticker keeps a fixed, sober list instead of whatever memes are trending.
    TICKER_IDS = (
        "solana",
        "usd-coin",
        "jupiter-exchange-solana",
        "jito-governance-token",
        "bonk",
        "pyth-network",
        "raydium",
        "dogwifcoin",
    )

    def default_ticker(self) -> dict:
        try:
            rows = self.cg.markets(list(self.TICKER_IDS), ttl=120)
        except UpstreamError:
            rows = []
        tokens = []
        for row in rows:
            coin_id = row.get("id")
            if coin_id not in self.TICKER_IDS:
                continue
            tokens.append(
                {
                    "coin_id": coin_id,
                    "symbol": str(row.get("symbol") or "").upper(),
                    "name": row.get("name") or "",
                    "image": row.get("image"),
                    "price_usd": _float(row.get("current_price")),
                    "change_24h": _float(row.get("price_change_percentage_24h")),
                    "market_cap": _float(row.get("market_cap")) or 0,
                }
            )
        tokens.sort(key=lambda token: token["market_cap"], reverse=True)
        return {"ok": True, "tokens": tokens}

    def trending(self) -> dict:
        rows, kind = self._trending_rows()
        return {"ok": True, "list_kind": kind, "tokens": rows}

    def _trending_rows(self) -> tuple[list[dict], str]:
        if self.cfg.api_key:
            try:
                rows = self._trending_from_cg()
                if rows:
                    return rows, "trending"
            except UpstreamError as exc:
                log.info("coingecko trending failed: %s", exc.code)
                if exc.code == "rate_limit":
                    raise
        try:
            rows = self._trending_from_gt()
            if rows:
                return rows, "trending"
        except UpstreamError as exc:
            log.info("geckoterminal trending failed: %s", exc.code)
            if exc.code == "rate_limit":
                raise
        return self._trending_from_markets(), "active"

    def _trending_from_cg(self) -> list[dict]:
        data = self.cg.get_json(
            "/onchain/networks/solana/trending_pools",
            {"include": "base_token", "duration": "24h", "page": 1},
            ttl=120,
        )
        included = {}
        for item in data.get("included") or []:
            if item.get("id"):
                included[item["id"]] = item
        return self._pools_to_rows(data.get("data") or [], included, "coingecko-onchain")

    def _trending_from_gt(self) -> list[dict]:
        data = self.cg.gt_json("/networks/solana/trending_pools", {"page": 1, "duration": "24h"}, ttl=120)
        return self._pools_to_rows(data.get("data") or [], {}, "geckoterminal")

    def _pools_to_rows(self, pools: list, included: dict, source: str) -> list[dict]:
        now = datetime.now(timezone.utc)

        def build(apply_filter: bool) -> list[dict]:
            candidates = []
            for pool in pools:
                attrs = pool.get("attributes") or {}
                name = attrs.get("name") or ""
                symbol = name.split("/")[0].strip()
                if not symbol or symbol.upper() in ("SOL", "WSOL", "USDC", "USDT"):
                    continue
                volume = attrs.get("volume_usd")
                vol_h24 = _float(volume.get("h24")) if isinstance(volume, dict) else _float(volume)
                reserve = _float(attrs.get("reserve_in_usd"))
                created = attrs.get("pool_created_at")
                age_days = None
                if created:
                    try:
                        age_days = (now - datetime.fromisoformat(str(created).replace("Z", "+00:00"))).days
                    except ValueError:
                        age_days = None
                if apply_filter:
                    if vol_h24 is not None and vol_h24 < 150_000:
                        continue
                    if reserve is not None and reserve < 100_000:
                        continue
                    if age_days is not None and age_days < 3:
                        continue
                rel = ((pool.get("relationships") or {}).get("base_token") or {}).get("data") or {}
                token_id = rel.get("id") or ""
                mint = token_id.split("_", 1)[1] if "_" in token_id else ""
                extra = included.get(token_id) or {}
                extra_attrs = extra.get("attributes") or {}
                if extra_attrs.get("symbol"):
                    symbol = str(extra_attrs["symbol"]).upper()
                change = attrs.get("price_change_percentage") or {}
                h24 = _float(change.get("h24")) if isinstance(change, dict) else None
                candidates.append(
                    (
                        vol_h24 or 0,
                        {
                            "symbol": symbol.upper(),
                            "name": extra_attrs.get("name") or symbol,
                            "mint": mint or None,
                            "pool": attrs.get("address"),
                            "price_usd": _float(attrs.get("base_token_price_usd")),
                            "change_24h": h24,
                            "coin_id": None,
                            "source": source,
                        },
                    )
                )
            candidates.sort(key=lambda pair: pair[0], reverse=True)
            rows = []
            seen = set()
            for _, row in candidates:
                key = row.get("mint") or row.get("symbol")
                if key in seen:
                    continue
                seen.add(key)
                rows.append(row)
                if len(rows) >= 8:
                    break
            return rows

        rows = build(True)
        if not rows:
            rows = build(False)
        return rows

    def _trending_from_markets(self) -> list[dict]:
        data = self.cg.get_json(
            "/coins/markets",
            {
                "vs_currency": "usd",
                "category": "solana-ecosystem",
                "order": "volume_desc",
                "per_page": 40,
                "page": 1,
                "sparkline": "false",
                "price_change_percentage": "24h",
            },
            ttl=120,
        )
        rows = []
        if not isinstance(data, list):
            return rows
        for coin in data:
            symbol = str(coin.get("symbol") or "").lower()
            if symbol in STABLES:
                continue
            rows.append(
                {
                    "symbol": symbol.upper(),
                    "name": coin.get("name") or symbol.upper(),
                    "mint": None,
                    "pool": None,
                    "price_usd": coin.get("current_price"),
                    "change_24h": coin.get("price_change_percentage_24h"),
                    "coin_id": coin.get("id"),
                    "market_cap_usd": coin.get("market_cap"),
                    "source": "coingecko-markets",
                }
            )
            if len(rows) >= 8:
                break
        return rows

    def wallet_value(self, address: str, fresh: bool = False) -> dict:
        wallet = self._wallet(address)
        use_cache = not fresh
        cache_key = f"wallet-value:{wallet}"
        if use_cache:
            cached = self.cache.get(cache_key)
            if isinstance(cached, dict):
                return cached
        with ThreadPoolExecutor(max_workers=3) as pool:
            sol_f = pool.submit(self.cg.simple_price, ["solana"], use_cache=use_cache)
            tokens_f = pool.submit(self.sol.token_accounts, wallet)
            lamports = self.sol.balance(wallet)
            tokens, tokens_unavailable = tokens_f.result()
            try:
                sol_price = (sol_f.result() or {}).get("solana")
            except UpstreamError as exc:
                if exc.code == "rate_limit":
                    raise
                sol_price = None
        sol_amount = lamports / 1_000_000_000
        merged: dict[str, float] = {}
        for row in tokens:
            mint = row.get("mint")
            if not mint:
                continue
            merged[mint] = merged.get(mint, 0.0) + float(row["amount"])

        try:
            prices = self.cg.token_prices(list(merged), use_cache=use_cache) if merged else {}
        except UpstreamError as exc:
            if exc.code == "rate_limit" or not merged:
                raise
            prices = {}

        need = [mint for mint in merged if prices.get(mint) is not None][:8]
        infos: dict[str, dict | None] = {}
        if need:
            def fetch_info(mint: str):
                try:
                    return mint, self.cg.coin_by_mint(mint, with_image=True)
                except UpstreamError:
                    return mint, None

            with ThreadPoolExecutor(max_workers=min(6, len(need))) as pool:
                for mint, info in pool.map(fetch_info, need):
                    infos[mint] = info
        try:
            sol_image = (self.cg.coin_by_mint("SOL", with_image=True) or {}).get("image")
        except UpstreamError:
            sol_image = None

        holdings = []
        unpriced = 0
        small = 0
        total = 0.0
        priced_any = False
        if sol_amount > 1e-6:
            usd = None if sol_price is None else sol_amount * sol_price
            if usd is None:
                unpriced += 1
            else:
                priced_any = True
                total += usd
            holdings.append(
                {
                    "symbol": "SOL",
                    "name": "Solana",
                    "mint": None,
                    "image": sol_image,
                    "amount": sol_amount,
                    "usd": usd,
                    "priced": usd is not None,
                    "coin_id": "solana",
                }
            )
        for mint, amount in merged.items():
            key = normalize_mint(mint)
            if key == "SOL":
                price = sol_price
                symbol, name, coin_id = "wSOL", "Wrapped SOL", "solana"
            else:
                price = prices.get(mint)
                info = infos.get(mint)
                symbol = (info or {}).get("symbol") or (mint[:4] + "…" + mint[-4:])
                name = (info or {}).get("name") or symbol
                coin_id = (info or {}).get("id")
            usd = None if price is None else amount * price
            if usd is None:
                unpriced += 1
            elif usd < 0.01:
                small += 1
                continue
            else:
                priced_any = True
                total += usd
            holdings.append(
                {
                    "symbol": symbol,
                    "name": name,
                    "mint": mint,
                    "image": (info or {}).get("image"),
                    "amount": amount,
                    "usd": usd,
                    "priced": usd is not None,
                    "coin_id": coin_id,
                }
            )
        priced_rows = [row for row in holdings if row["priced"]]
        unpriced_rows = [row for row in holdings if not row["priced"]]
        priced_rows.sort(key=lambda row: -(row["usd"] or 0))
        visible = priced_rows[:8] + unpriced_rows[:4]
        hidden = max(0, len(holdings) - len(visible))
        payload = {
            "ok": True,
            "address": wallet,
            "total_usd": total if priced_any else None,
            "partial": unpriced > 0 or tokens_unavailable,
            "unpriced_count": unpriced,
            "hidden_count": hidden,
            "small_count": small,
            "tokens_unavailable": tokens_unavailable,
            "holdings": visible,
            "sol_amount": sol_amount,
        }
        self.cache.set(cache_key, payload, 30)
        return payload

    def latest_trades(self, address: str, limit=6) -> dict:
        wallet = self._wallet(address)
        try:
            count = int(limit)
        except (TypeError, ValueError):
            count = 6
        count = max(1, min(count, 10))
        today = datetime.now(timezone.utc).date()
        start = today - timedelta(days=7)
        data = self.cg.get_json(
            f"/onchain/networks/solana/wallets/{wallet}/trades",
            {"from": start.isoformat(), "to": today.isoformat(), "per_page": 100},
            ttl=60,
        )
        ordered = sorted(
            data.get("data") or [],
            key=lambda row: (row.get("attributes") or {}).get("block_timestamp") or "",
            reverse=True,
        )
        rows = []
        seen = set()
        for row in ordered:
            signature = (row.get("attributes") or {}).get("tx_hash")
            if signature and signature in seen:
                continue
            if signature:
                seen.add(signature)
            rows.append(row)
            if len(rows) >= count:
                break
        mints = set()
        for row in rows:
            attrs = row.get("attributes") or {}
            for key in ("from_token_address", "to_token_address"):
                if attrs.get(key):
                    mints.add(attrs[key])
        infos = {}
        need = list(mints)[:10]
        if need:
            def fetch_info(mint: str):
                try:
                    return mint, self.cg.coin_by_mint(mint)
                except UpstreamError:
                    return mint, None

            with ThreadPoolExecutor(max_workers=min(6, len(need))) as pool:
                for mint, info in pool.map(fetch_info, need):
                    infos[mint] = info

        def symbol_of(mint: str | None) -> str:
            if not mint:
                return "?"
            info = infos.get(mint) or {}
            return info.get("symbol") or (mint[:4] + "…" + mint[-4:])

        out = []
        for row in rows:
            attrs = row.get("attributes") or {}
            stamp = attrs.get("block_timestamp")
            when = None
            if stamp:
                try:
                    when = int(datetime.fromisoformat(stamp.replace("Z", "+00:00")).timestamp())
                except ValueError:
                    when = None
            out.append(
                {
                    "signature": attrs.get("tx_hash"),
                    "time": when,
                    "from": {
                        "symbol": symbol_of(attrs.get("from_token_address")),
                        "amount": _float(attrs.get("from_token_amount")),
                    },
                    "to": {
                        "symbol": symbol_of(attrs.get("to_token_address")),
                        "amount": _float(attrs.get("to_token_amount")),
                    },
                    "dex": attrs.get("pool_dex"),
                    "pool": attrs.get("pool_address"),
                    "usd": _float(attrs.get("volume_in_usd")),
                }
            )
        return {"ok": True, "address": wallet, "kind": "trades", "rows": out}

    def recent_transactions(self, address: str, limit=6) -> dict:
        wallet = self._wallet(address)
        try:
            count = int(limit)
        except (TypeError, ValueError):
            count = 6
        count = max(1, min(count, 10))
        sigs = [row for row in self.sol.signatures(wallet, count) if row.get("signature")][:count]

        def load(signature: str):
            try:
                return self.sol.parsed_transaction(signature, wallet)
            except UpstreamError:
                return None

        if sigs:
            with ThreadPoolExecutor(max_workers=min(4, len(sigs))) as pool:
                parsed = list(pool.map(load, [row["signature"] for row in sigs]))
        else:
            parsed = []
        changes_by_sig = []
        mints = set()
        for item in parsed:
            filtered = {}
            for mint, delta in ((item or {}).get("changes") or {}).items():
                if mint == "SOL" and abs(delta) < 0.0005:
                    continue
                filtered[mint] = delta
                if mint != "SOL":
                    mints.add(mint)
            changes_by_sig.append(filtered)
        infos = {}
        need = list(mints)[:8]
        if need:
            def fetch_info(mint: str):
                try:
                    return mint, self.cg.coin_by_mint(mint)
                except UpstreamError:
                    return mint, None

            with ThreadPoolExecutor(max_workers=min(6, len(need))) as pool:
                for mint, info in pool.map(fetch_info, need):
                    infos[mint] = info
        rows = []
        for row, changes in zip(sigs, changes_by_sig):
            parts = []
            for mint, delta in changes.items():
                if mint == "SOL":
                    parts.append({"symbol": "SOL", "amount": delta})
                    continue
                info = infos.get(mint) or {}
                symbol = info.get("symbol") or (mint[:4] + "…" + mint[-4:])
                parts.append({"symbol": symbol, "amount": delta})
            rows.append(
                {
                    "signature": row["signature"],
                    "time": row.get("blockTime"),
                    "failed": bool(row.get("err")),
                    "memo": row.get("memo"),
                    "changes": parts,
                }
            )
        return {"ok": True, "address": wallet, "rows": rows}

    def recent_activity(self, address: str, limit=6) -> dict:
        wallet = self._wallet(address)
        try:
            count = int(limit)
        except (TypeError, ValueError):
            count = 6
        count = max(1, min(count, 10))
        swaps = []
        if self.cfg.plan == "pro":
            try:
                swaps = self.latest_trades(wallet, count).get("rows") or []
            except UpstreamError:
                swaps = []
        raw = self.recent_transactions(wallet, max(count, 8)).get("rows") or []
        swap_sigs = {row.get("signature") for row in swaps if row.get("signature")}
        items = []
        for row in swaps:
            items.append({"type": "swap", **row})
        for row in raw:
            signature = row.get("signature")
            if not signature or signature in swap_sigs:
                continue
            if row.get("failed"):
                items.append(
                    {
                        "type": "failed",
                        "signature": signature,
                        "time": row.get("time"),
                        "memo": row.get("memo"),
                    }
                )
                continue
            changes = row.get("changes") or []
            if not changes:
                continue
            items.append(
                {
                    "type": "transfer",
                    "signature": signature,
                    "time": row.get("time"),
                    "memo": row.get("memo"),
                    "changes": changes,
                }
            )
        items.sort(key=lambda item: item.get("time") or 0, reverse=True)
        return {"ok": True, "address": wallet, "kind": "activity", "rows": items[:count]}

    def _load_wallet_events(self, wallet: str, fresh: bool = False) -> dict:
        """The wallet's swap events, from CoinGecko when the plan allows it, else from Solana."""
        month_start = time.time() - 30 * 86400
        source = "solana"
        all_time = None
        rate_limited = False
        cg_events: list[dict] = []

        if self.cfg.plan == "pro":
            try:
                cg_events, all_time = self._events_from_coingecko(wallet, fresh)
            except UpstreamError as exc:
                log.info("coingecko wallet pnl unavailable: %s", exc.code)
                if exc.code == "rate_limit":
                    rate_limited = True

        if cg_events or all_time is not None:
            source = "coingecko"
            events = cg_events
            sig_list: list[str] = []
            parsed_rows: list[dict] = []
            incomplete = rate_limited
            exhausted = True
            covers = True
            times = [event["time"] for event in events if event.get("time")]
            oldest = min(times) if times else None
            newest = max(times) if times else None
        else:
            limit = self.cfg.tx_limit
            signatures = self.sol.signatures(wallet, limit)
            sig_list = [row.get("signature") for row in signatures if row.get("signature") and not row.get("err")]
            incomplete = False
            parsed_rows = []

            def load(signature: str):
                try:
                    return self.sol.parsed_transaction(signature, wallet)
                except UpstreamError as exc:
                    return {"error": exc.code}

            with ThreadPoolExecutor(max_workers=4) as pool:
                loaded = list(pool.map(load, sig_list))
            for item in loaded:
                if not item:
                    continue
                if item.get("error"):
                    incomplete = True
                    continue
                if item.get("changes"):
                    parsed_rows.append(item)

            times = [row["time"] for row in parsed_rows if row.get("time")]
            oldest = min(times) if times else None
            newest = max(times) if times else None
            exhausted = len(signatures) < limit
            covers = bool(exhausted or (oldest is not None and oldest <= month_start))

            events, rate_limited = self._events_from_solana(parsed_rows)

        return {
            "events": events,
            "source": source,
            "all_time": all_time,
            "incomplete": incomplete or rate_limited,
            "exhausted": exhausted,
            "covers": covers,
            "oldest": oldest,
            "newest": newest,
            "month_start": month_start,
            "sig_count": len(sig_list),
            "parsed_count": len(parsed_rows),
        }

    def wallet_buy_replay(self, address: str, fresh: bool = False) -> dict:
        """Each real buy, priced again today from CoinGecko history. Facts only."""
        wallet = self._wallet(address)
        loaded = self._load_wallet_events(wallet, fresh)
        swaps = [
            event
            for event in loaded["events"]
            if event.get("kind") == "swap"
            and event.get("usd")
            and event.get("got_qty")
            and event.get("time")
            and event.get("got_mint")
            and event["got_mint"] not in QUOTES
        ]
        swaps.sort(key=lambda event: event["time"], reverse=True)
        picked = swaps[:8]
        pnl = loaded.get("all_time") or None
        if not picked:
            return {
                "ok": True,
                "address": wallet,
                "source": loaded["source"],
                "pnl": pnl,
                "cards": [],
                "unlisted": {"count": 0, "items": []},
            }

        # One metadata lookup per distinct token, then one batched price call.
        meta: dict[str, dict] = {}
        for event in picked:
            mint = event["got_mint"]
            if mint in meta:
                continue
            try:
                meta[mint] = self.cg.coin_by_mint(mint) or {}
            except UpstreamError:
                meta[mint] = {}
        ids = [meta[m].get("id") for m in meta if meta[m].get("id")]
        try:
            prices_now = self.cg.simple_price(ids) if ids else {}
        except UpstreamError:
            prices_now = {}

        def gt_price(mint: str) -> float | None:
            pool_lookup = getattr(self.cg, "gt_token_pool", None)
            price_lookup = getattr(self.cg, "pool_now_price", None)
            if not pool_lookup or not price_lookup:
                return None
            try:
                pool = pool_lookup(mint)
                if not pool:
                    return None
                return price_lookup(pool)
            except Exception:
                return None

        now = time.time()
        max_days = 3650 if self.cfg.plan == "pro" else 365
        cards = []
        unpriced = []
        for event in picked:
            mint = event["got_mint"]
            info = meta.get(mint) or {}
            coin_id = info.get("id") or ""
            symbol = str(info.get("symbol") or "").upper()
            name = info.get("name") or ""
            if not coin_id:
                info_lookup = getattr(self.cg, "gt_token_info", None)
                if info_lookup:
                    try:
                        gt_info = info_lookup(mint) or {}
                    except Exception:
                        gt_info = {}
                    symbol = symbol or str(gt_info.get("symbol") or "").upper()
                    name = name or (gt_info.get("name") or "")
            card = {
                "time": event["time"],
                "symbol": symbol,
                "name": name,
                "image": info.get("image") or None,
                "usd": round(float(event["usd"]), 2),
                "qty": float(event["got_qty"]),
                "signature": event.get("signature"),
            }
            if coin_id in ("solana", "usd-coin", "tether"):
                continue  # a shuffle into SOL or a stable, not a buy of a token
            price_then = float(event["usd"]) / float(event["got_qty"])
            price_now = prices_now.get(coin_id) if coin_id else None
            if price_now is None:
                price_now = gt_price(mint)
            value_now = compare_value(float(event["usd"]), price_then, price_now)
            if value_now is None:
                unpriced.append(
                    {
                        "time": event["time"],
                        "symbol": symbol,
                        "mint": mint,
                        "qty": float(event["got_qty"]),
                        "usd": round(float(event["usd"]), 2),
                        "signature": event.get("signature"),
                    }
                )
                continue
            card["status"] = "ok"
            card["price_now"] = price_now
            card["value_now"] = value_now
            card["pct"] = (value_now / float(event["usd"]) - 1) * 100

            age_days = (now - event["time"]) / 86400
            if coin_id and age_days <= max_days:
                days = max(1, int(age_days) + 1)
                try:
                    points = [p for p in self.cg.chart_prices(coin_id, days) if p[0] >= event["time"] * 1000]
                except UpstreamError:
                    points = []
                if points:
                    hi = max(points, key=lambda p: p[1])
                    lo = min(points, key=lambda p: p[1])
                    card["best"] = {"value": compare_value(float(event["usd"]), price_then, hi[1]), "at": hi[0] / 1000}
                    card["worst"] = {"value": compare_value(float(event["usd"]), price_then, lo[1]), "at": lo[0] / 1000}
            cards.append(card)
            if len(cards) >= 5:
                break

        return {
            "ok": True,
            "address": wallet,
            "source": loaded["source"],
            "incomplete": loaded["incomplete"],
            "pnl": pnl,
            "cards": cards,
            "unlisted": {"count": len(unpriced), "items": unpriced[:10]},
        }

    def _events_from_solana(self, parsed_rows: list[dict]) -> tuple[list[dict], bool]:
        mints = set()
        for row in parsed_rows:
            mints.update(row["changes"])
        coin_ids: dict[str, str] = {}
        lookups = 0
        rate_limited = False
        for mint in mints:
            if mint == "SOL":
                coin_ids[mint] = "solana"
                continue
            if mint in QUOTES:
                info = self.cg.coin_by_mint(mint)
                if info and info.get("id"):
                    coin_ids[mint] = info["id"]
                continue
            if lookups >= 8:
                continue
            try:
                info = self.cg.coin_by_mint(mint)
                lookups += 1
            except UpstreamError as exc:
                if exc.code == "rate_limit":
                    rate_limited = True
                    break
                continue
            if info and info.get("id"):
                coin_ids[mint] = info["id"]

        price_cache: dict[tuple[str, int], float | None] = {}

        def price_of(mint: str, when: float | None) -> float | None:
            if not when:
                return None
            coin_id = coin_ids.get(mint)
            if not coin_id:
                return None
            hour = int(when // 3600)
            key = (coin_id, hour)
            if key in price_cache:
                return price_cache[key]
            try:
                status, price = self.cg.price_at(coin_id, when)
            except UpstreamError as exc:
                if exc.code == "rate_limit":
                    raise
                price_cache[key] = None
                return None
            value = price if status == "ok" else None
            price_cache[key] = value
            return value

        events = []
        for row in parsed_rows:
            when = row.get("time")
            try:
                prices = {mint: price_of(mint, when) for mint in row["changes"]}
            except UpstreamError as exc:
                if exc.code == "rate_limit":
                    rate_limited = True
                    break
                raise
            classified = classify_changes(row["changes"], prices)
            if not classified or not when:
                continue
            classified["time"] = when
            events.append(classified)
        return events, rate_limited

    def _events_from_coingecko(self, wallet: str, fresh: bool = False) -> tuple[list[dict], dict | None]:
        today = datetime.now(timezone.utc).date()
        start = today - timedelta(days=30)
        with ThreadPoolExecutor(max_workers=2) as pool:
            trades_f = pool.submit(self._cg_trades, wallet, start, today, fresh)
            pnl_f = pool.submit(
                self.cg.get_json,
                f"/onchain/wallets/{wallet}/pnl",
                {"networks": "solana", "per_page": 1},
                300,
                not fresh,
            )
            trades = trades_f.result()
            pnl_data = pnl_f.result()
        events = []
        for trade in trades:
            attrs = trade.get("attributes") or {}
            when = _parse_time(attrs.get("block_timestamp"))
            usd = _float(attrs.get("volume_in_usd"))
            if when is None:
                continue
            events.append(
                {
                    "kind": "swap",
                    "time": when,
                    "spent_mint": attrs.get("from_token_address") or "",
                    "spent_qty": _float(attrs.get("from_token_amount")) or 0,
                    "got_mint": attrs.get("to_token_address") or "",
                    "got_qty": _float(attrs.get("to_token_amount")) or 0,
                    "usd": usd,
                }
            )
        attributes = ((pnl_data.get("data") or {}).get("attributes") or {})
        all_time = {
            "realized_usd": _float(attributes.get("total_realized_pnl_usd")),
            "unrealized_usd": _float(attributes.get("total_unrealized_pnl_usd")),
        }
        return events, all_time

    def _cg_trades(self, wallet: str, start: date, end: date, fresh: bool = False) -> list[dict]:
        rows = []
        cursor = None
        for _ in range(4):
            params = {
                "from": start.isoformat(),
                "to": end.isoformat(),
                "per_page": 100,
            }
            if cursor:
                params["cursor"] = cursor
            data = self.cg.get_json(
                f"/onchain/networks/solana/wallets/{wallet}/trades",
                params,
                ttl=300,
                use_cache=not fresh,
            )
            rows.extend(data.get("data") or [])
            cursor = (data.get("meta") or {}).get("next_cursor")
            if not cursor:
                break
        return rows

    def _rate(self, coin: str, fiat: str) -> tuple[float, int]:
        """One fiat rate per coin, fresh for 60 s and good for 10 min when upstream fails."""
        key = f"pay-rate:{coin}:{fiat.lower()}"
        entry = self.cache.get_stale(key)
        now = time.time()
        if isinstance(entry, dict) and entry.get("price") and now - float(entry.get("at") or 0) < 60:
            return float(entry["price"]), 0
        try:
            price = self.cg.simple_price([coin], vs=fiat.lower()).get(coin)
            if not price or price <= 0:
                raise UpstreamError("http", f"CoinGecko has no {coin} price in {fiat}")
        except UpstreamError:
            if isinstance(entry, dict) and entry.get("price"):
                age = int(now - float(entry.get("at") or 0))
                if age <= 600:
                    return float(entry["price"]), age
            raise
        self.cache.set(key, {"price": float(price), "at": now}, None)
        return float(price), 0

    def devnet_faucet_address(self) -> str:
        return faucet.faucet_address()

    def devnet_fund(self, address: str, lamports: int) -> dict:
        if not is_solana_address(address):
            raise ValueError("bad_address")
        if self.sol_devnet is None:
            raise UpstreamError("network", "Devnet is not configured")
        return faucet.fund(self.sol_devnet, address, lamports)

    def devnet_signature_status(self, signature: str) -> dict:
        raw = str(signature or "").strip()
        if not raw or len(raw) > 128:
            raise ValueError("bad_request")
        if self.sol_devnet is None:
            raise UpstreamError("network", "Devnet is not configured")
        result = self.sol_devnet.call(
            "getSignatureStatuses", [[raw], {"searchTransactionHistory": True}], timeout=20
        ) or {}
        rows = (result or {}).get("value") or []
        row = rows[0] if rows else None
        status = str((row or {}).get("confirmationStatus") or "")
        failed = bool((row or {}).get("err"))
        return {
            "ok": True,
            "status": status,
            "confirmed": status in ("confirmed", "finalized") and not failed,
            "err": failed,
        }

    def devnet_blockhash(self) -> dict:
        if self.sol_devnet is None:
            raise UpstreamError("network", "Devnet is not configured")
        result = self.sol_devnet.call("getLatestBlockhash", [{"commitment": "confirmed"}], timeout=20) or {}
        blockhash = ((result.get("value") or {}).get("blockhash")) or ""
        return {"ok": True, "blockhash": blockhash}

    def devnet_balance(self, address: str) -> dict:
        if not is_solana_address(address):
            raise ValueError("bad_address")
        if self.sol_devnet is None:
            raise UpstreamError("network", "Devnet is not configured")
        lamports = self.sol_devnet.call("getBalance", [address], timeout=20) or {}
        return {"ok": True, "lamports": int((lamports or {}).get("value") or 0)}

    def devnet_send(self, transaction: str) -> dict:
        raw = str(transaction or "").strip()
        if not raw or len(raw) > 2000:
            raise ValueError("bad_request")
        if self.sol_devnet is None:
            raise UpstreamError("network", "Devnet is not configured")
        try:
            signature = self.sol_devnet.call(
                "sendTransaction",
                [raw, {"encoding": "base64", "preflightCommitment": "confirmed"}],
                timeout=30,
            )
        except UpstreamError as exc:
            raise UpstreamError("send_failed", str(exc.message or exc), exc.status) from exc
        return {"ok": True, "signature": signature}

    def pay_quote(self, body: dict) -> dict:
        recipient = str(body.get("recipient") or "").strip()
        if looks_like_secret(recipient):
            raise ValueError("secret")
        if not is_solana_address(recipient):
            raise ValueError("bad_address")
        token = str(body.get("token") or "SOL").strip().upper()
        if token not in pay.TOKENS:
            raise ValueError("bad_token")
        network = str(body.get("network") or "mainnet").strip().lower()
        if network not in ("mainnet", "devnet"):
            raise ValueError("bad_network")
        if network == "devnet" and token not in pay.DEVNET_TOKENS:
            raise ValueError("bad_token")
        fiat = str(body.get("fiat") or "USD").strip().upper()
        if fiat not in pay.FIATS:
            raise ValueError("bad_fiat")
        reference = str(body.get("reference") or "").strip()
        if reference and not is_solana_address(reference):
            raise ValueError("bad_reference")
        reference = reference or pay.new_reference()
        # A remainder request names the token amount directly; a normal quote converts fiat.
        raw_token = str(body.get("token_amount") or "").strip()
        if raw_token:
            qty = pay.format_quantity(pay.token_quantity(raw_token), token)
            if Decimal(qty) <= 0:
                raise ValueError("bad_amount")
            rate = None
            price_age = 0
            fiat_amount = str(body.get("fiat_amount") or "")
        else:
            amount = pay.fiat_amount(body.get("fiat_amount"))
            rate, price_age = self._rate(pay.token_coin(token), fiat)
            qty = pay.token_amount(amount, rate, token)
            fiat_amount = str(amount)
        label = str(body.get("label") or "").strip()[:64]
        message = str(body.get("message") or "").strip()[:160]
        return {
            "ok": True,
            "reference": reference,
            "url": pay.build_url(recipient, qty, reference, token, label, message, mint=pay.token_mint(token, network)),
            "network": network,
            "amount": qty,
            "rate": rate,
            "fiat": fiat,
            "fiat_amount": fiat_amount,
            "token": token,
            "decimals": pay.TOKEN_DECIMALS[token],
            "mint": pay.token_mint(token, network),
            "price_age": price_age,
            "expires_in": pay.token_seconds(token),
            "share_validity": pay.token_seconds(token),
        }

    def payment_status(self, query: dict) -> dict:
        reference = str(query.get("reference") or "").strip()
        if not is_solana_address(reference):
            raise ValueError("bad_reference")
        recipient = str(query.get("recipient") or "").strip()
        if not is_solana_address(recipient):
            raise ValueError("bad_address")
        token = str(query.get("token") or "SOL").strip().upper()
        if token not in pay.TOKENS:
            raise ValueError("bad_token")
        network = str(query.get("network") or "mainnet").strip().lower()
        if network not in ("mainnet", "devnet"):
            raise ValueError("bad_network")
        sol = self.sol_devnet if network == "devnet" else self.sol
        if sol is None:
            raise UpstreamError("network", "Devnet is not configured")
        mint = pay.token_mint(token, network)
        amount = pay.token_quantity(query.get("amount"))
        try:
            created_at = float(str(query.get("created_at") or "").strip() or 0)
        except ValueError:
            created_at = 0.0
        cache_key = f"pay-status:{network}:{reference}"
        if created_at > 0:
            cache_key += f":{int(created_at)}"
        cached = self.cache.get(cache_key)
        if isinstance(cached, dict):
            return cached
        rank = {"paid": 3, "underpaid": 2, "mismatch": 1, "failed": 1}
        best = None
        for row in sol.signatures(reference, 6)[:4]:
            signature = row.get("signature") if isinstance(row, dict) else None
            if not signature:
                continue
            found = pay.inspect_payment(sol.transaction(signature), recipient, str(amount), token, mint)
            if not found:
                continue
            if best is None or rank.get(found.get("outcome"), 0) > rank.get(best.get("outcome"), 0):
                best = found
        if best is None and created_at > 0:
            # Phantom Mobile often leaves the reference out of simple transfers;
            # a recent transfer of this token to the recipient is still this payment.
            found = self._recent_recipient_payment(sol, recipient, amount, token, mint, created_at)
            if found:
                best = {**found, "outcome": "paid"}
        if best and best.get("outcome") == "paid":
            result = {
                "ok": True,
                "state": "paid",
                "payment": {
                    "token": best["token"],
                    "amount": best["amount"],
                    "signature": best["signature"],
                    "block_time": best.get("block_time"),
                    "extra": best.get("extra", ""),
                },
            }
            self.cache.set(cache_key, result, 600)
            return result
        if best:
            result = {"ok": True, "state": best.get("outcome"), **best}
            self.cache.set(cache_key, result, 5)
            return result
        result = {"ok": True, "state": "waiting"}
        self.cache.set(cache_key, result, 2)
        return result

    def _recent_recipient_payment(self, sol, recipient, amount, token, mint, created_at: float) -> dict | None:
        cutoff = created_at - 15
        for row in sol.signatures(recipient, 5)[:5]:
            if not isinstance(row, dict):
                continue
            signature = row.get("signature")
            block_time = row.get("blockTime")
            if not signature or row.get("err"):
                continue
            if not isinstance(block_time, (int, float)) or block_time < cutoff:
                continue
            found = pay.validate_recipient_payment(sol.transaction(signature), recipient, str(amount), token, mint)
            if found:
                return found
        return None

    def compare(self, body: dict) -> dict:
        usd = _usd(body.get("usd"))
        day = _day(body.get("date"))
        if day > datetime.now(timezone.utc).date():
            return {"ok": True, "usd": usd, "date": day.isoformat(), "a": {"status": "future"}, "b": {"status": "future"}}
        left = self._leg(body.get("a") or {}, day, with_now=False)
        right = self._leg(body.get("b") or {}, day, with_now=False)
        ids = [leg["coin_id"] for leg in (left, right) if leg.get("coin_id") and leg.get("status") == "ok"]
        nows = self.cg.simple_price(ids) if ids else {}
        for leg in (left, right):
            if leg.get("coin_id") and leg.get("status") == "ok":
                leg["price_now"] = nows.get(leg["coin_id"])
            if leg.get("status") == "ok" and leg.get("price_now") is None:
                leg["status"] = "no_price_now"
            if leg.get("status") == "ok":
                leg["value_now"] = compare_value(usd, leg.get("price_then"), leg.get("price_now"))
                if leg["value_now"] is None:
                    leg["status"] = "no_price_now"
        return {"ok": True, "usd": usd, "date": day.isoformat(), "a": left, "b": right}

    def _leg(self, raw: dict, day: date, with_now: bool = True) -> dict:
        coin_id = _coin_id(raw.get("coin_id"))
        symbol = str(raw.get("symbol") or "").upper()
        name = str(raw.get("name") or symbol or coin_id or "")
        pool = raw.get("pool") if isinstance(raw.get("pool"), str) and _POOL.match(raw.get("pool")) else None
        mint = raw.get("mint") if isinstance(raw.get("mint"), str) else None
        if not coin_id and mint:
            try:
                info = self.cg.coin_by_mint(mint)
            except UpstreamError as exc:
                if exc.code == "rate_limit":
                    raise
                info = None
            if info and info.get("id"):
                coin_id = info["id"]
                symbol = info.get("symbol") or symbol
                name = info.get("name") or name
        if coin_id:
            historic = self.cg.price_on_date(coin_id, day)
            symbol = historic.get("symbol") or symbol
            name = historic.get("name") or name
            now = self.cg.simple_price([coin_id]).get(coin_id) if with_now else None
            status = historic["status"]
            if with_now and status == "ok" and now is None:
                status = "no_price_now"
            return {
                "coin_id": coin_id,
                "symbol": symbol or coin_id,
                "name": name or coin_id,
                "status": status,
                "price_then": historic.get("price"),
                "price_now": now,
            }
        if pool:
            historic = self.cg.pool_day_price(pool, day)
            now = self.cg.pool_now_price(pool)
            status = historic["status"]
            if status == "ok" and now is None:
                status = "no_price_now"
            label = symbol or name or "This coin"
            return {
                "coin_id": None,
                "symbol": label,
                "name": name or label,
                "status": status,
                "price_then": historic.get("price"),
                "price_now": now,
            }
        return {"coin_id": None, "symbol": symbol or "?", "name": name or "?", "status": "missing"}

    def mcap(self, body: dict) -> dict:
        usd = _usd(body.get("usd"))
        hold = self._mcap_coin(body.get("hold") or {})
        target = self._mcap_coin(body.get("target") or {})
        if hold.get("status") != "ok" or target.get("status") != "ok":
            missing = hold if hold.get("status") != "ok" else target
            return {
                "ok": True,
                "status": "missing_mcap",
                "missing_name": missing.get("name") or missing.get("symbol") or "That coin",
                "usd": usd,
                "hold": hold,
                "target": target,
            }
        multiple = mcap_multiple(hold.get("market_cap"), target.get("market_cap"))
        if multiple is None:
            return {
                "ok": True,
                "status": "missing_mcap",
                "missing_name": hold.get("name") or "That coin",
                "usd": usd,
                "hold": hold,
                "target": target,
            }
        return {
            "ok": True,
            "status": "down" if multiple < 1 else "ok",
            "usd": usd,
            "multiple": multiple,
            "future_usd": usd * multiple,
            "hold": hold,
            "target": target,
        }

    def _mcap_coin(self, raw: dict) -> dict:
        coin_id = _coin_id(raw.get("coin_id"))
        symbol = str(raw.get("symbol") or "").upper()
        name = str(raw.get("name") or symbol or "")
        if not coin_id and raw.get("mint"):
            try:
                info = self.cg.coin_by_mint(str(raw.get("mint")))
            except UpstreamError:
                info = None
            if info and info.get("id"):
                coin_id = info["id"]
                symbol = info.get("symbol") or symbol
                name = info.get("name") or name
        if not coin_id:
            return {"status": "missing", "symbol": symbol or name or "That coin", "name": name or symbol or "That coin"}
        rows = self.cg.markets([coin_id])
        if not rows:
            return {"status": "missing", "symbol": symbol or coin_id, "name": name or coin_id, "coin_id": coin_id}
        row = rows[0]
        market_cap = _float(row.get("market_cap"))
        symbol = str(row.get("symbol") or symbol).upper()
        name = row.get("name") or name or symbol
        if market_cap is None or market_cap <= 0:
            return {"status": "missing", "symbol": symbol, "name": name, "coin_id": coin_id, "market_cap": None}
        return {
            "status": "ok",
            "symbol": symbol,
            "name": name,
            "coin_id": coin_id,
            "market_cap": market_cap,
            "circulating_supply": _float(row.get("circulating_supply")),
        }

    def _wallet(self, address: str) -> str:
        raw = (address or "").strip()
        if looks_like_secret(raw):
            raise ValueError("secret")
        if not is_solana_address(raw):
            raise ValueError("bad_address")
        return raw


def _iso(timestamp: float | None) -> str | None:
    if not timestamp:
        return None
    return datetime.fromtimestamp(timestamp, timezone.utc).date().isoformat()


def _parse_time(value) -> float | None:
    if not value:
        return None
    text = str(value).replace("Z", "+00:00")
    try:
        return datetime.fromisoformat(text).timestamp()
    except ValueError:
        return None


_SOL_EXCLUDE_CATS = ("wrapped-tokens", "bridged-tokens", "tokenized-gold",
                     "tokenized-commodities", "real-world-assets-rwa",
                     "xstocks-ecosystem", "tokenized-stock", "liquid-staked-sol",
                     "liquid-staking", "synthetic", "yield-bearing-tokens",
                     "tokenized-treasuries", "tokenized-products")
_SOL_EXCLUDE_NAME = re.compile(
    r"wrapped|bridged|tokenized|xstock|vault|staked|liquidity provider|\bfund\b|"
    r"government|bond|yield|gold|dollar|synthetic|reinsurance|\bclo\b|treasury|deposit",
    re.I)
_SOL_EXCLUDE_COINCAT = re.compile(
    r"liquid (re)?staking|bridge|wrapped|tokenized|stablecoin|meme|synthetic|vault|yield-bearing",
    re.I)
_SOL_EXCLUDE_SYM = re.compile(r"usd|btc|eur|chf", re.I)


def _dream_row(key, days, date, status, then, now, usd):
    row = {"key": key, "days": days, "date": date, "status": status,
           "price_then": then, "value_now": None, "gain": None, "pct": None}
    if status == "ok" and then is not None and then > 0:
        if now is None:
            row["status"] = "no_price_now"
        else:
            row["value_now"] = compare_value(usd, then, now)
            row["gain"] = row["value_now"] - usd
            row["pct"] = row["gain"] / usd * 100
    return row


def _usd(value) -> float:
    try:
        number = float(value)
    except (TypeError, ValueError) as exc:
        raise ValueError("bad_amount") from exc
    if not (number > 0) or number > 1_000_000_000_000:
        raise ValueError("bad_amount")
    return number


def _day(value) -> date:
    try:
        return datetime.strptime(str(value), "%Y-%m-%d").date()
    except ValueError as exc:
        raise ValueError("bad_date") from exc


def _coin_id(value) -> str | None:
    if not isinstance(value, str):
        return None
    text = value.strip().lower()
    if not _COIN_ID.match(text):
        return None
    return text
