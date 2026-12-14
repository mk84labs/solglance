import { messages, fill } from "./i18n.js";
import { DEVNET_TOKENS, TOKENS, payValiditySeconds, tokenInfo, tokenLogo } from "./tokens.js";

const LANGS = ["en", "fa", "es", "pt", "tr", "zh", "hi", "ar"];
const LANG_NAMES = {
  en: "English",
  fa: "فارسی",
  es: "Español",
  pt: "Português",
  tr: "Türkçe",
  zh: "中文",
  hi: "हिन्दी",
  ar: "العربية",
};
const LOCALES = { fa: "fa-IR", es: "es-ES", pt: "pt-BR", tr: "tr-TR", zh: "zh-CN", hi: "hi-IN", ar: "ar" };

const params = new URLSearchParams(location.search);
const state = {
  url: params.get("url") || "",
  recipient: params.get("recipient") || "",
  amount: params.get("amount") || "",
  token: params.get("token") || "SOL",
  fiat: params.get("fiat") || "USD",
  fiatAmount: params.get("fiat_amount") || "",
  reference: params.get("reference") || "",
  label: params.get("label") || "",
  message: params.get("message") || "",
  shop: params.get("shop") || "",
  network: params.get("network") === "devnet" ? "devnet" : "mainnet",
  until: Number(params.get("until")) || Date.now() + 30 * 60 * 1000,
  quoteUntil: Number(params.get("quote_until")) || 0,
  requested: Number(params.get("amount")) || 0,
  base: 0,
  currentReference: params.get("reference") || "",
  currentAmount: params.get("amount") || "",
  note: null,
  extra: "",
  paidLate: false,
  paidTime: 0,
  lang: "en",
  tz: params.get("tz") || "",
  paid: null,
  demo: false,
  poll: null,
  tick: null,
  readyTimer: null,
  switching: false,
  rate: Number(params.get("rate")) || 0,
  priceAge: Number(params.get("price_age")) || 0,
  createdAt: (() => {
    const sent = Number(params.get("created_at"));
    if (sent > 0) return sent * 1000;
    const end = Number(params.get("quote_until"));
    if (end > 0) return end - payValiditySeconds(params.get("token") || "SOL") * 1000;
    return Date.now();
  })(),
};

const allowed = (() => {
  const pool = state.network === "devnet" ? DEVNET_TOKENS : TOKENS.map((row) => row.symbol);
  const asked = (params.get("tokens") || "").split(",").map((s) => s.trim().toUpperCase()).filter(Boolean);
  const list = (asked.length ? asked : pool).filter((s) => pool.includes(s) && tokenInfo(s));
  if (!list.includes(state.token) && tokenInfo(state.token)) list.unshift(state.token);
  return Array.from(new Set(list));
})();

try {
  const stored = localStorage.getItem("solglanceCustomerLang");
  const initial = stored || params.get("lang") || "en";
  state.lang = LANGS.includes(initial) ? initial : "en";
} catch {
  state.lang = LANGS.includes(params.get("lang") || "") ? params.get("lang") : "en";
}

const $ = (id) => document.getElementById(id);

function t(key) {
  const pack = messages[state.lang] || {};
  return pack[key] || messages.en[key] || key;
}

function soundEnabled() {
  try {
    return localStorage.getItem("solglanceMuted") !== "1";
  } catch {
    return true;
  }
}

let audioCtx = null;

function chime() {
  if (!soundEnabled()) return;
  try {
    audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
    const now = audioCtx.currentTime;
    [880, 1318].forEach((freq, index) => {
      const osc = audioCtx.createOscillator();
      const gain = audioCtx.createGain();
      const at = now + index * 0.13;
      osc.frequency.value = freq;
      gain.gain.setValueAtTime(0.0001, at);
      gain.gain.exponentialRampToValueAtTime(0.07, at + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, at + 0.2);
      osc.connect(gain).connect(audioCtx.destination);
      osc.start(at);
      osc.stop(at + 0.22);
    });
  } catch {
    /* no audio output is fine */
  }
}

function recordPaid(amount, token) {
  try {
    const list = JSON.parse(localStorage.getItem("solglancePayments") || "[]");
    if (!Array.isArray(list)) return;
    if (list.some((row) => row && row.reference === state.reference)) return;
    const requested = Number(state.amount) || 0;
    const received = Number(amount) || 0;
    const quotedFiat = Number(state.fiatAmount) || 0;
    const actualFiat = requested > 0 ? Math.round(quotedFiat * (received / requested) * 100) / 100 : quotedFiat;
    list.push({
      at: Date.now(),
      reference: state.reference,
      fiat: state.fiat,
      fiat_amount: actualFiat,
      token,
      amount,
    });
    localStorage.setItem("solglancePayments", JSON.stringify(list.slice(-200)));
  } catch {
    /* storage may be unavailable */
  }
}

function locale() {
  return LOCALES[state.lang] || "en";
}

// The widget's chosen place wins; the machine's own zone is the fallback.
function payZone() {
  const tz = state.tz;
  if (!tz) return undefined;
  try {
    new Intl.DateTimeFormat("en", { timeZone: tz });
    return tz;
  } catch {
    return undefined;
  }
}

function money(value, fiat) {
  const number = Number(value);
  if (!Number.isFinite(number)) return "";
  return new Intl.NumberFormat(locale(), { style: "currency", currency: fiat, maximumFractionDigits: 2 }).format(number);
}

function payTolerance(token) {
  return 10 ** -((tokenInfo(token) || {}).decimals || 9);
}

function payFormat(value, token) {
  const digits = (tokenInfo(token) || {}).decimals || 9;
  const [whole, frac = ""] = Number(value).toFixed(digits).split(".");
  const trimmed = frac.replace(/0+$/, "");
  if (!trimmed) return whole;
  return whole + "." + (trimmed.length < 2 ? trimmed.padEnd(2, "0") : trimmed);
}

function timeText(ms) {
  return new Intl.DateTimeFormat(locale(), { hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone: payZone() }).format(new Date(ms));
}

function drawQr(uri) {
  const qr = window.qrcode(0, "M");
  qr.addData(uri);
  qr.make();
  const count = qr.getModuleCount();
  const margin = 3;
  const size = count + margin * 2;
  let path = "";
  for (let row = 0; row < count; row += 1) {
    for (let col = 0; col < count; col += 1) {
      if (qr.isDark(row, col)) path += "M" + (col + margin) + " " + (row + margin) + "h1v1h-1z";
    }
  }
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", "0 0 " + size + " " + size);
  svg.setAttribute("shape-rendering", "crispEdges");
  svg.setAttribute("role", "img");
  svg.setAttribute("aria-label", t("payScanAny"));
  const bg = document.createElementNS(ns, "rect");
  bg.setAttribute("width", String(size));
  bg.setAttribute("height", String(size));
  bg.setAttribute("fill", "#FFFFFF");
  const dark = document.createElementNS(ns, "path");
  dark.setAttribute("d", path);
  dark.setAttribute("fill", "#000000");
  svg.append(bg, dark);
  $("cust-qr").replaceChildren(svg);
}

function render() {
  document.documentElement.lang = state.lang;
  document.documentElement.dir = state.lang === "fa" || state.lang === "ar" ? "rtl" : "ltr";
  $("cust-title").textContent = state.label || t("payInvoice");
  const desc = String(state.message || "").trim();
  $("cust-desc").textContent = desc;
  $("cust-desc").hidden = !desc;
  $("cust-fiat").textContent = money(state.fiatAmount, state.fiat);
  $("cust-token").textContent = state.amount + " " + state.token;
  paintRate();
  const logo = $("cust-token-logo");
  const src = tokenLogo(state.token);
  logo.hidden = !src;
  if (src) {
    logo.src = src;
    logo.alt = state.token;
  }
  renderTokenSwitch();
  $("cust-scan").textContent = t("payScanAny");
  $("cust-valid").textContent = fill(t("payValidUntil"), { time: timeText(state.until) });
  $("cust-ready-title").textContent = t("payReadyNext");
  $("cust-demo").textContent = t("demoTag");
  $("cust-shop").hidden = !state.shop;
  $("cust-shop").textContent = state.shop;
  $("cust-devnet").hidden = state.network !== "devnet";
  $("cust-devnet").textContent = t("devnetBadge");
  $("cust-requested").textContent = fill(t("payRequestedLine"), {
    amount: state.amount,
    token: state.token,
    fiat: money(state.fiatAmount, state.fiat),
  });
  $("cust-label").hidden = !state.label;
  $("cust-label").textContent = state.label;
  paintPaid();
  renderNote();
  if (state.url) drawQr(state.url);
  renderTimer();
  renderLangList();
}

function rateText(rate, fiat) {
  const price = Number(rate);
  if (!Number.isFinite(price) || price <= 0) return "";
  if (price >= 1) return money(price, fiat);
  return new Intl.NumberFormat(locale(), { style: "currency", currency: fiat, maximumSignificantDigits: 4 }).format(price);
}

function paintRate() {
  const el = $("cust-rate");
  if (!el) return;
  const price = rateText(state.rate, state.fiat);
  if (!price) {
    el.hidden = true;
    el.textContent = "";
    return;
  }
  el.textContent =
    fill(t("payRate"), { token: state.token, price }) +
    (state.priceAge > 0 ? " · " + fill(t("payPriceAge"), { s: String(state.priceAge) }) : "") +
    " · " + t("paySource");
  el.hidden = false;
}

function renderTokenSwitch() {
  const host = $("cust-tokens");
  if (!host) return;
  const show = allowed.length > 1 && !state.paid;
  host.hidden = !show;
  host.replaceChildren();
  if (!show) return;
  for (const symbol of allowed) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "tokenchip";
    button.setAttribute("aria-pressed", symbol === state.token ? "true" : "false");
    button.disabled = state.switching;
    const image = document.createElement("img");
    image.className = "tokenlogo";
    image.alt = "";
    image.src = tokenLogo(symbol);
    image.addEventListener("error", () => image.remove());
    const text = document.createElement("span");
    text.textContent = symbol;
    button.append(image, text);
    button.addEventListener("click", () => switchToken(symbol));
    host.append(button);
  }
}

function applySwitch(data) {
  const token = String(data.token || "").toUpperCase();
  if (!tokenInfo(token) || !data.reference) return;
  state.token = token;
  if (typeof data.label === "string") state.label = data.label;
  if (typeof data.message === "string") state.message = data.message;
  if (data.tz) state.tz = String(data.tz);
  state.amount = String(data.amount || "");
  state.requested = Number(state.amount) || 0;
  state.url = data.url || state.url;
  state.reference = data.reference;
  state.currentReference = data.reference;
  state.currentAmount = state.amount;
  state.base = 0;
  state.note = null;
  state.rate = Number(data.rate) || 0;
  state.priceAge = Number(data.price_age) || 0;
  const valid = Number(data.expires_in) || payValiditySeconds(token);
  state.until = Number(data.expires_at) > 0 ? Number(data.expires_at) : Date.now() + valid * 1000;
  state.quoteUntil = state.until;
  state.createdAt = Number(data.created_at) > 0 ? Number(data.created_at) * 1000 : state.until - valid * 1000;
  $("cust-paid").hidden = true;
  $("cust-live").hidden = false;
  stopWatching();
  render();
  startWatching();
}

async function switchToken(symbol) {
  if (symbol === state.token || state.switching || state.paid) return;
  state.switching = true;
  renderTokenSwitch();
  try {
    const response = await fetch("/api/pay", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        recipient: state.recipient,
        fiat_amount: state.fiatAmount,
        fiat: state.fiat,
        token: symbol,
        network: state.network,
        label: state.label,
      }),
    });
    const data = await response.json();
    if (!response.ok || data.ok === false || !data.url) throw new Error("switch");
    applySwitch({
      reference: data.reference,
      amount: data.amount,
      token: data.token,
      url: data.url,
      expires_in: data.expires_in,
      rate: data.rate,
      price_age: data.price_age,
    });
    if (channel) {
      channel.postMessage({
        type: "switch",
        reference: data.reference,
        amount: data.amount,
        token: data.token,
        url: data.url,
        rate: data.rate,
        price_age: data.price_age,
        fiat_amount: state.fiatAmount,
        expires_in: data.expires_in,
        expires_at: state.until,
        created_at: Math.floor(state.createdAt / 1000),
      });
    }
  } catch {
    showNote("slow", null);
  } finally {
    state.switching = false;
    render();
  }
}

function renderTimer() {
  const el = $("cust-timer");
  if (!el) return;
  if (state.paid) {
    el.hidden = true;
    return;
  }
  const left = state.until - Date.now();
  if (left <= 0) {
    el.hidden = false;
    el.textContent = t("payExpiredQuote");
    return;
  }
  const total = Math.ceil(left / 1000);
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  el.textContent = minutes + ":" + String(seconds).padStart(2, "0");
}

function renderLangList() {
  const list = $("cust-langs");
  list.replaceChildren();
  for (const code of LANGS) {
    const li = document.createElement("li");
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = LANG_NAMES[code];
    button.setAttribute("aria-current", code === state.lang ? "true" : "false");
    button.addEventListener("click", () => {
      state.lang = code;
      try {
        localStorage.setItem("solglanceCustomerLang", code);
      } catch {
        /* storage may be unavailable */
      }
      list.hidden = true;
      $("cust-lang").setAttribute("aria-expanded", "false");
      if (state.paid) {
        $("cust-paid-amount").textContent = state.paid.amount + " " + state.paid.token;
        $("cust-demo").hidden = !state.paid.demo;
      }
      render();
    });
    li.append(button);
    list.append(li);
  }
}

function renderNote() {
  const el = $("cust-note");
  const note = state.note;
  if (!note) {
    el.hidden = true;
    return;
  }
  if (note.kind === "underpaid") {
    el.textContent = fill(t("payRemaining"), { ...note.data, token: state.token });
  } else if (note.kind === "failed") {
    el.textContent = t("payTxFailed");
  } else if (note.kind === "mismatch") {
    const received = note.data.received || {};
    el.textContent = note.data.reason === "token"
      ? fill(t("payMismatchToken"), { amount: received.amount || "?", symbol: received.symbol || received.token || "?", token: state.token })
      : fill(t("payMismatchRecipient"), { amount: received.amount || "?", token: state.token });
  } else {
    el.textContent = t("paySlow");
  }
  el.hidden = false;
}

function showNote(kind, data) {
  state.note = { kind, data };
  renderNote();
}

function clearNote() {
  state.note = null;
  renderNote();
}

function paintPaid() {
  if (!state.paid) {
    $("cust-time").textContent = "";
    return;
  }
  $("cust-paid-title").textContent = state.paidLate ? t("payPaidLate") : t("payPaidTitle");
  $("cust-paid-amount").textContent = fill(t("payReceivedLine"), { amount: state.paid.amount, token: state.paid.token });
  $("cust-extra").hidden = !state.extra || Number(state.extra) <= 0;
  $("cust-extra").textContent = state.extra ? fill(t("payExtra"), { extra: state.extra }) : "";
  $("cust-demo").hidden = !state.paid.demo;
  let when = "";
  if (state.paidTime > 0) {
    try {
      when = new Intl.DateTimeFormat(locale(), { hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone: payZone() }).format(new Date(state.paidTime));
    } catch {
      when = "";
    }
  }
  $("cust-time").textContent = when;
}

function showPaid(amount, token, demo = false, extra = "", blockTime = 0) {
  state.paid = { amount, token, demo };
  state.demo = demo;
  state.extra = extra;
  state.paidTime = Number(blockTime) > 0 ? Number(blockTime) * 1000 : Date.now();
  state.paidLate = state.quoteUntil > 0 && Date.now() > state.quoteUntil;
  state.note = null;
  chime();
  $("cust-live").hidden = true;
  $("cust-ready").hidden = true;
  $("cust-paid").hidden = false;
  paintPaid();
  state.paid.at = Date.now();
  document.title = t("payPaidTitle");
  clearTimeout(state.readyTimer);
  state.readyTimer = setTimeout(showReady, 10000);
}

function showReady() {
  $("cust-live").hidden = true;
  $("cust-paid").hidden = true;
  $("cust-ready").hidden = false;
  document.title = t("payReadyNext");
}

async function check() {
  if (state.paid || !state.currentReference || !state.recipient) return;
  if (Date.now() > state.until + 10 * 60 * 1000) {
    stopWatching();
    return;
  }
  const query = new URLSearchParams({
    reference: state.currentReference,
    recipient: state.recipient,
    amount: state.currentAmount,
    token: state.token,
    network: state.network,
    created_at: String(Math.floor(state.createdAt / 1000)),
  });
  try {
    const response = await fetch("/api/pay/status?" + query.toString());
    const data = await response.json();
    if (!data) return;
    if (data.state === "paid" && data.payment) {
      const token = data.payment.token || state.token;
      const received = Number(data.payment.amount) || 0;
      const total = state.base + received;
      const tolerance = payTolerance(token);
      if (total >= state.requested - tolerance) {
        stopWatching();
        recordPaid(total, token);
        const extra = total - state.requested > tolerance ? payFormat(total - state.requested, token) : "";
        showPaid(payFormat(total, token), token, false, extra, data.payment.block_time);
        return;
      }
      // This remainder was only partly paid; the widget sends a new one for the rest.
      state.base = total;
      state.currentReference = "";
      showNote("underpaid", { got: payFormat(total, token), want: state.amount, short: payFormat(state.requested - total, token) });
      return;
    }
    if (data.state === "underpaid") {
      const received = Number(data.amount) || 0;
      const total = state.base + received;
      if (total >= state.requested - payTolerance(state.token)) {
        // A dust-sized shortfall is settled: no remainder request is worth making.
        stopWatching();
        recordPaid(total, state.token);
        showPaid(payFormat(total, state.token), state.token, false, "");
        return;
      }
      showNote("underpaid", { got: payFormat(total, state.token), want: state.amount, short: payFormat(state.requested - total, state.token) });
      return;
    }
    if (data.state === "failed") {
      showNote("failed", null);
      return;
    }
    if (data.state === "mismatch") {
      showNote("mismatch", data);
      return;
    }
    clearNote();
  } catch {
    // RPC trouble is not a verdict; keep waiting with a slow hint.
    showNote("slow", null);
  }
}

function startWatching() {
  state.tick = setInterval(renderTimer, 1000);
  state.poll = setInterval(check, 3000);
  check();
}

function stopWatching() {
  if (state.tick) clearInterval(state.tick);
  if (state.poll) clearInterval(state.poll);
  state.tick = null;
  state.poll = null;
}

$("cust-close").addEventListener("click", () => window.close());
$("cust-lang").addEventListener("click", () => {
  const list = $("cust-langs");
  const open = list.hidden;
  list.hidden = !open;
  $("cust-lang").setAttribute("aria-expanded", String(open));
});
document.addEventListener("click", (event) => {
  const list = $("cust-langs");
  if (list.hidden) return;
  if (!$("cust-lang").contains(event.target) && !list.contains(event.target)) {
    list.hidden = true;
    $("cust-lang").setAttribute("aria-expanded", "false");
  }
});

const channel = "BroadcastChannel" in window ? new BroadcastChannel("solglance-pay") : null;
if (channel) {
  channel.onmessage = (event) => {
    const data = event.data || {};
    if (data.type === "switch" && data.fromWidget) {
      applySwitch(data);
    }
    if (data.type === "demo-paid") {
      stopWatching();
      showPaid(data.amount || state.amount, data.token || state.token, true);
    }
    if (data.type === "remainder") {
      state.base = Number(data.received) || 0;
      state.currentReference = data.reference || "";
      state.currentAmount = data.amount || "";
      if (data.url) {
        state.url = data.url;
        drawQr(data.url);
      }
      showNote("underpaid", {
        got: payFormat(state.base, state.token),
        want: data.requested || state.amount,
        short: data.short || "",
      });
    }
    if (data.type === "accepted") {
      stopWatching();
      recordPaid(Number(data.amount) || 0, data.token || state.token);
      showPaid(data.amount, data.token || state.token, false, "");
    }
    if (data.type === "cancel") {
      // A cancelled request must leave no stale quote behind: drop the watcher and
      // fall back to the idle "ready for the next payment" screen.
      if (state.paid) return;
      stopWatching();
      clearTimeout(state.readyTimer);
      state.paid = null;
      state.note = null;
      state.currentReference = "";
      showReady();
    }
  };
}

render();
if (state.currentReference && state.recipient) {
  startWatching();
} else {
  // Opened without a request (or by hand): show the idle screen instead of
  // polling /api/pay/status with an empty recipient.
  showReady();
}
