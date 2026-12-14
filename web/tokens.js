/** Accepted tokens. Every mint is on Jupiter's verified list, on CoinGecko's
 * top 250 by market cap, and its decimals were read from the mint account. */

export const TOKENS = [
  { symbol: "USDC", decimals: 6, stable: true, logo: "logos/usdc.png" },
  { symbol: "USDT", decimals: 6, stable: true, logo: "logos/usdt.png" },
  { symbol: "SOL", decimals: 9, stable: false, logo: "logos/sol.png" },
  { symbol: "JUP", decimals: 6, stable: false, logo: "logos/jup.png" },
  { symbol: "BONK", decimals: 5, stable: false, logo: "logos/bonk.jpg" },
  { symbol: "PYTH", decimals: 6, stable: false, logo: "logos/pyth.png" },
  { symbol: "JTO", decimals: 9, stable: false, logo: "logos/jto.png" },
  { symbol: "WIF", decimals: 6, stable: false, logo: "logos/wif.jpg" },
];

export const DEVNET_TOKENS = ["SOL", "USDC"];

export function tokenInfo(symbol) {
  return TOKENS.find((row) => row.symbol === symbol) || null;
}

export function tokenLogo(symbol) {
  return (tokenInfo(symbol) || {}).logo || "";
}

export function tokenDecimals(symbol) {
  return (tokenInfo(symbol) || {}).decimals || 9;
}

export function payValiditySeconds(symbol) {
  const info = tokenInfo(symbol);
  return info && info.stable ? 1800 : 300;
}
