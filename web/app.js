import { fill, getLang, locale, setLang, t, tn } from "./i18n.js";
import { DEVNET_TOKENS, TOKENS, payValiditySeconds, tokenDecimals, tokenInfo, tokenLogo } from "./tokens.js";
import { LEARN } from "./learn.js";
import { mountClock } from "./clock.js";
import {
  addDays,
  calendarName,
  clampDate,
  dtf,
  formatWhen,
  formatWhenShort,
  fromISO,
  monthGrid,
  monthLength,
  monthStart,
  monthsOfYear,
  sameDay,
  sameDayInMonth,
  sameDayInYear,
  shiftMonth,
  shiftYear,
  supportedCalendars,
  todayCivil,
  toISO,
  yearLabel,
  yearStart,
  yearsBetween,
} from "./calendar.js";

let homeClock = null;

const state = {
  lang: localStorage.getItem("solglanceLang") || "en",
  calendar: localStorage.getItem("solglanceCal") || "gregory",
  shell: new URLSearchParams(location.search).get("shell") || "desk",
  tab: "home",
  lastTab: "home",
  mode: "dream",
  dream: { coin: null, date: null, parts: { day: "", month: "", year: "" } },
  pickTarget: "swap",
  stats: null,
  cursor: todayCivil(),
  pickCursor: null,
  pickOpen: false,
  pickView: "day",
  onTop: true,
  req: 0,
  value: null,
  trending: [],
  ticker: [],
  network: (() => {
    try {
      return localStorage.getItem("solglanceNetwork") === "devnet" ? "devnet" : "mainnet";
    } catch {
      return "mainnet";
    }
  })(),
  listKind: "trending",
  walletView: "",
  walletTotals: {},
  plan: "",
  weather: null,
  weatherError: null,
  swap: { usd: "100", date: addDays(todayCivil(), -1), a: null, b: null },
  size: { usd: "100", hold: null, target: null },
  answer: null,
  coinInfo: null,
  collapsed: localStorage.getItem("solglanceCollapsed") === "1",
  global: null,
  offline: false,
  cachedAt: 0,
  net: { global: false, favs: false, ticker: false, weather: false },
  favs: (() => {
    try {
      const v = JSON.parse(localStorage.getItem("solglanceFavs") || "null");
      return Array.isArray(v) ? v.filter((x) => typeof x === "string").slice(0, 10) : ["bitcoin", "ethereum", "solana"];
    } catch {
      return ["bitcoin", "ethereum", "solana"];
    }
  })(),
  favRows: [],
  favEditing: false,
  moversData: null,
  ecoData: null,
  ecoAt: null,
  ecoPromise: null,
  pay: {
    url: "",
    reference: "",
    recipient: "",
    amount: "",
    token: "SOL",
    fiat: "USD",
    fiatAmount: "",
    quoteUntil: 0,
    quoteSpan: 0,
    shareUntil: 0,
    pick: "SOL",
    addrEdit: false,
    rate: 0,
    priceAge: 0,
    shared: false,
    watchedAt: 0,
    poll: null,
    tick: null,
    parts: {},
    signatures: {},
    references: [],
    quotedAt: 0,
    remainder: null,
    creatingRemainder: false,
  },
};

const $ = (id) => document.getElementById(id);
const calendars = supportedCalendars();
if (!calendars.includes(state.calendar)) state.calendar = "gregory";

document.body.classList.add("shell-" + (state.shell === "py" ? "py" : state.shell === "app" ? "app" : state.shell === "layer" ? "layer" : "desk"));
window.addEventListener("pywebviewready", () => document.body.classList.add("shell-py"));

function money(value, signed = false) {
  if (value == null || !Number.isFinite(Number(value))) return t("dash");
  const number = Number(value);
  const abs = Math.abs(number);
  let max = 2;
  if (abs > 0 && abs < 1) max = Math.min(8, Math.max(2, Math.ceil(-Math.log10(abs)) + 2));
  const options = {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: Math.min(2, max),
    maximumFractionDigits: max,
  };
  if (signed) options.signDisplay = "exceptZero";
  return new Intl.NumberFormat(locale(), options).format(number);
}

function moneyCompact(value) {
  if (value == null || !Number.isFinite(Number(value))) return t("dash");
  return new Intl.NumberFormat(locale(), { style: "currency", currency: "USD", notation: "compact", maximumFractionDigits: 2 }).format(Number(value));
}

function formatNum(value) {
  return new Intl.NumberFormat(locale(), { maximumFractionDigits: 0 }).format(value);
}

function formatQty(value) {
  const abs = Math.abs(Number(value));
  const max = abs >= 1000 ? 2 : abs >= 1 ? 4 : 6;
  return new Intl.NumberFormat(locale(), { maximumFractionDigits: max }).format(value);
}

function formatMultiple(value) {
  const number = Number(value);
  const digits = Math.abs(number) >= 100 ? 1 : 2;
  return new Intl.NumberFormat(locale(), { minimumFractionDigits: digits, maximumFractionDigits: digits }).format(number) + "×";
}

function formatPct(value) {
  if (value == null || !Number.isFinite(Number(value))) return "";
  if (value !== 0 && Math.abs(value) < 0.1) return isoAmount("<0.1%");
  return new Intl.NumberFormat(locale(), { signDisplay: "exceptZero", maximumFractionDigits: 1 }).format(value) + "%";
}

// Inside right-to-left text a formatted amount ("$35,905,714,141.00", "12.5×") must stay one
// left-to-right run, or the bidi algorithm reorders its parts. Left-to-right isolates do that.
function isoAmount(text) {
  return document.documentElement.dir === "rtl" ? "\u2066" + text + "\u2069" : text;
}

function signClass(value) {
  if (value > 0 && Math.abs(value) >= 0.1) return "up";
  if (value < 0 && Math.abs(value) >= 0.1) return "down";
  return "";
}

function showDate(iso) {
  if (!iso) return t("dash");
  return formatWhen(fromISO(iso), state.calendar, locale());
}

function applyText() {
  setLang(state.lang);
  document.documentElement.lang = state.lang;
  document.documentElement.dir = state.lang === "fa" || state.lang === "ar" ? "rtl" : "ltr";
  document.title = t("appName");
  for (const el of document.querySelectorAll("[data-i18n]")) el.textContent = t(el.dataset.i18n);
  for (const el of document.querySelectorAll("[data-i18n-placeholder]")) el.placeholder = t(el.dataset.i18nPlaceholder);
  for (const el of document.querySelectorAll("[data-i18n-label]")) {
    const label = t(el.dataset.i18nLabel);
    el.setAttribute("aria-label", label);
    el.title = label;
  }
  refreshConnectPage();
  $("pin").textContent = state.onTop ? t("pinOff") : t("pinOn");
  $("pin").setAttribute("aria-label", state.onTop ? t("pinOff") : t("pinOn"));
  $("min").textContent = "–";
  $("min").setAttribute("aria-label", t("minimize"));
  $("close").textContent = "×";
  $("close").setAttribute("aria-label", t("close"));
  $("settings").setAttribute("aria-label", t("settings"));
  $("settings").title = t("settings");
  applyChrome();
  $("cal-prev").textContent = state.lang === "fa" || state.lang === "ar" ? "›" : "‹";
  $("cal-next").textContent = state.lang === "fa" || state.lang === "ar" ? "‹" : "›";
  $("cal-prev").setAttribute("aria-label", t("prevMonth"));
  $("cal-next").setAttribute("aria-label", t("nextMonth"));
  $("mini-prev").setAttribute("aria-label", t("prevMonth"));
  $("mini-next").setAttribute("aria-label", t("nextMonth"));
  const rtl = state.lang === "fa" || state.lang === "ar";
  $("mini-prev").textContent = rtl ? "›" : "‹";
  $("mini-next").textContent = rtl ? "‹" : "›";
  $("mini-title").setAttribute("aria-label", t("calendar"));
  $("note-text").placeholder = t("notePh");
  $("note-text").setAttribute("aria-label", t("noteTitle"));
  $("note-save").textContent = t("noteSave");
  $("note-del").textContent = t("noteDelete");
  $("alert-above").textContent = t("alertAbove");
  $("alert-below").textContent = t("alertBelow");
  $("alert-save").textContent = t("alertSave");
  $("alert-del").textContent = t("alertRemove");
  $("alert-cancel").textContent = t("alertCancel");
  $("alert-price").placeholder = t("alertPricePh");
  $("alert-toast-x").setAttribute("aria-label", t("close"));
  $("wallet-add-btn").setAttribute("aria-label", t("addWallet"));
  $("connect").setAttribute("aria-label", t("connectWallet"));
  $("refresh").setAttribute("aria-label", t("refresh"));
  $("refresh").title = t("refresh");
  $("wallet-copy").setAttribute("aria-label", t("copyAddress"));
  $("wallet-copy").title = t("copyAddress");
  const live = $("live-refresh");
  if (live) live.setAttribute("aria-label", t("refresh"));
  updateLiveAge();
  fillLangSelect();
  fillCalendarSelect();
  renderCalendar();
  renderMini();
  renderWalletBook();
  renderDateButton();
  renderToday();
  renderGlobal();
  renderFavs();
  renderFavListMenu();
  if (state.moversData) renderMovers(state.moversData);
  if (state.ecoData) renderEco(state.ecoData);
  renderDateButton();
  renderTrendHint();
  renderChips();
  renderGlance();
  renderWeather();
  if (state.alertError) showAlert(errorText(state.alertError));
  if (state.value) renderValue(state.value);
  refreshAnswer();
  renderCoin();
  renderLearn();
}

function renderCalendar() {
  const grid = monthGrid(state.cursor, state.calendar, locale());
  $("cal-title").textContent = grid.title;
  $("cal-full").textContent = formatWhen(civilToday(), state.calendar, locale());
  const box = $("cal-grid");
  box.replaceChildren();
  for (const name of grid.weekdays) {
    const cell = document.createElement("div");
    cell.className = "dow";
    cell.textContent = name;
    box.append(cell);
  }
  const today = civilToday();
  for (const cell of grid.cells) {
    if (!cell) {
      const blank = document.createElement("div");
      blank.className = "cell";
      box.append(blank);
      continue;
    }
    const button = document.createElement("button");
    button.type = "button";
    button.className = "cell" + (sameDay(cell.date, today) ? " today-cell" : "");
    button.textContent = cell.label;
    button.addEventListener("click", () => {
      state.swap.date = cell.date;
      renderDateButton();
    });
    box.append(button);
  }
}

const NOTES_KEY = "solglanceNotes";
let miniAnchor = todayCivil();
let noteDate = null;

function readNotes() {
  try {
    const raw = localStorage.getItem(NOTES_KEY);
    const obj = raw ? JSON.parse(raw) : {};
    return obj && typeof obj === "object" ? obj : {};
  } catch {
    return {};
  }
}

function writeNotes(map) {
  try {
    localStorage.setItem(NOTES_KEY, JSON.stringify(map));
  } catch {
    /* storage may be unavailable */
  }
  renderMini();
}

function renderMini() {
  const grid = $("mini-grid");
  if (!grid) return;
  const notes = readNotes();
  const g = monthGrid(miniAnchor, state.calendar, locale());
  $("mini-title").textContent = g.title;
  const todayBtn = $("mini-today");
  if (todayBtn) {
    const away = toISO(monthStart(miniAnchor, state.calendar)) !== toISO(monthStart(civilToday(), state.calendar));
    todayBtn.hidden = !away;
    todayBtn.textContent = t("today");
  }
  grid.replaceChildren();
  for (const name of g.weekdays) {
    const cell = document.createElement("div");
    cell.className = "mdow";
    cell.textContent = name;
    grid.append(cell);
  }
  const today = civilToday();
  for (const cell of g.cells) {
    if (!cell) {
      const blank = document.createElement("div");
      blank.className = "mcell empty";
      grid.append(blank);
      continue;
    }
    const iso = toISO(cell.date);
    const button = document.createElement("button");
    button.type = "button";
    button.className = "mcell" + (sameDay(cell.date, today) ? " today-cell" : "") + (notes[iso] ? " has-note" : "");
    button.textContent = cell.label;
    button.setAttribute("aria-label", formatWhen(cell.date, state.calendar, locale()));
    button.addEventListener("click", () => openNote(cell.date));
    if (notes[iso]) wireNoteTip(button, cell.date, iso);
    grid.append(button);
  }
  // Always six week rows, so switching months never changes the calendar height.
  while (grid.children.length < 7 + 42) {
    const blank = document.createElement("div");
    blank.className = "mcell empty";
    grid.append(blank);
  }
}

function openNote(date) {
  noteDate = date;
  const iso = toISO(date);
  const notes = readNotes();
  $("note-day").textContent = formatWhen(date, state.calendar, locale());
  $("note-text").value = notes[iso] || "";
  $("note-del").hidden = !notes[iso];
  $("note-pop").hidden = false;
  $("note-text").focus();
}

function closeNote() {
  $("note-pop").hidden = true;
  noteDate = null;
}

function saveNote(remove) {
  if (!noteDate) return;
  const notes = readNotes();
  const iso = toISO(noteDate);
  const text = $("note-text").value.trim();
  if (remove || !text) delete notes[iso];
  else notes[iso] = text;
  writeNotes(notes);
  closeNote();
}

const QUICK_DAYS = [1, 7, 30, 365];
const QUICK_KEY = { 1: "win_d1", 7: "win_d7", 30: "win_d30", 365: "win_y1" };

// Which quick chip (1, 7, 30 or 365 days back) a date is, or 0 when it is an ordinary day.
function quickDaysFor(date) {
  if (!date) return 0;
  const iso = toISO(date);
  return QUICK_DAYS.find((days) => toISO(addDays(civilToday(), -days)) === iso) || 0;
}

function renderQuickDates() {
  const box = $("dream-quick");
  if (!box) return;
  if (!box.childNodes.length) {
    for (const days of QUICK_DAYS) {
      const b = document.createElement("button");
      b.type = "button";
      b.dataset.days = String(days);
      b.addEventListener("click", (event) => {
        event.stopPropagation();
        const target = toISO(addDays(civilToday(), -days));
        const cur = state.dream.date ? toISO(state.dream.date) : "";
        state.dream.date = cur === target ? null : addDays(civilToday(), -days);
        syncDreamPartsFromDate();
        renderDateButton();
        if (state.dream.coin) runDream();
      });
      box.append(b);
    }
  }
  const cur = state.dream.date ? toISO(state.dream.date) : "";
  for (const b of box.querySelectorAll("button")) {
    const days = Number(b.dataset.days);
    b.textContent = t(QUICK_KEY[days]);
    b.classList.toggle("on", cur === toISO(addDays(civilToday(), -days)));
  }
}

const PICK_IDS = { dream: ["dp-d", "dp-m", "dp-y"], swap: ["sp-d", "sp-m", "sp-y"] };

function pickValue(target) {
  return target === "dream" ? state.dream.date : state.swap.date;
}

function setPickValue(target, date) {
  if (target === "dream") {
    state.dream.date = date;
    syncDreamPartsFromDate();
  } else state.swap.date = date;
}

function syncDreamPartsFromDate() {
  const date = state.dream.date;
  if (!date) {
    state.dream.parts = { day: "", month: "", year: "" };
    return;
  }
  const cal = state.calendar;
  state.dream.parts = {
    day: toISO(date),
    month: toISO(monthStart(date, cal)),
    year: toISO(yearStart(date, cal)),
  };
}

function renderDatePick(target, allowEmpty) {
  const [dId, mId, yId] = PICK_IDS[target];
  const dSel = $(dId), mSel = $(mId), ySel = $(yId);
  if (!dSel || !mSel || !ySel) return;
  const cal = state.calendar;
  const loc = locale();
  const range = pickRange();
  const value = pickValue(target);
  const anchor = value || civilToday();
  const has = !!value;
  const parts = target === "dream" ? state.dream.parts : null;
  const listAnchor = parts?.year ? fromISO(parts.year) : (parts?.month ? fromISO(parts.month) : anchor);
  ySel.replaceChildren();
  if (allowEmpty) ySel.append(new Option(t("dash"), ""));
  for (const y of yearsBetween(range.min, range.max, cal, loc).slice().reverse()) ySel.append(new Option(y.label, toISO(y.date)));
  ySel.setAttribute("aria-label", t("dpYear"));
  ySel.value = parts ? parts.year : has ? toISO(yearStart(anchor, cal)) : "";
  mSel.replaceChildren();
  if (allowEmpty) mSel.append(new Option(t("dash"), ""));
  for (const m of monthsOfYear(listAnchor, cal, loc)) mSel.append(new Option(m.label, toISO(m.start)));
  mSel.setAttribute("aria-label", t("dpMonth"));
  mSel.value = parts ? parts.month : has ? toISO(monthStart(anchor, cal)) : "";
  if (parts?.month && ![...mSel.options].some(o => o.value === parts.month)) {
    const storedMonthIndex = monthsOfYear(fromISO(parts.month), cal, loc).findIndex(m => toISO(m.start) === parts.month);
    const optionIndex = [...mSel.options].findIndex(o => {
      if (!o.value) return false;
      const optMonthIndex = monthsOfYear(fromISO(o.value), cal, loc).findIndex(m => toISO(m.start) === o.value);
      return optMonthIndex === storedMonthIndex;
    });
    if (optionIndex !== -1) {
      mSel.value = mSel.options[optionIndex].value;
      parts.month = mSel.value;
    }
  }
  dSel.replaceChildren();
  if (allowEmpty) dSel.append(new Option(t("dash"), ""));
  const dayAnchor = parts?.month
    ? (parts?.year
      ? (monthsOfYear(fromISO(parts.year), cal, loc)[monthsOfYear(fromISO(parts.month), cal, loc).findIndex(m => toISO(m.start) === parts.month)]?.start
        || (monthsOfYear(fromISO(parts.month), cal, loc).some(m => toISO(m.start) === parts.month) ? fromISO(parts.month) : anchor))
      : fromISO(parts.month))
    : (target === "dream" && allowEmpty && !parts?.month
      ? (monthsOfYear(parts?.year ? fromISO(parts.year) : anchor, cal, loc).find(m => monthLength(m.start, cal) === 31)?.start
        || monthsOfYear(parts?.year ? fromISO(parts.year) : anchor, cal, loc)[0].start)
      : anchor);
  const grid = monthGrid(dayAnchor, cal, loc);
  for (const day of grid.days) {
    const label = dtf(loc, { calendar: cal, timeZone: "UTC", day: "numeric" }).format(day);
    const option = new Option(label, toISO(day));
    option.disabled = target === "dream" && allowEmpty && !parts?.month
      ? false
      : day > range.max;
    dSel.append(option);
  }
  dSel.setAttribute("aria-label", t("dpDay"));
  dSel.value = parts ? parts.day : has ? toISO(value) : "";
  if (parts?.day && ![...dSel.options].some(o => o.value === parts.day)) {
    const storedDayNumber = Math.round((fromISO(parts.day) - monthStart(fromISO(parts.day), cal)) / 86400000) + 1;
    const optionIndex = [...dSel.options].findIndex(o => {
      if (!o.value) return false;
      const optDayNumber = Math.round((fromISO(o.value) - monthStart(fromISO(o.value), cal)) / 86400000) + 1;
      return optDayNumber === storedDayNumber;
    });
    if (optionIndex !== -1) {
      dSel.value = dSel.options[optionIndex].value;
      parts.day = dSel.value;
    }
  }
  syncDateButtons();
}

// The date boxes are page buttons over hidden selects: a native <select> popup is drawn by
// the OS and the desktop host cannot click into it, so the list is ours.
const DATE_DIGITS = /[0-9۰-۹٠-٩]/;

function latinDigits(text) {
  return String(text || "")
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0))
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660));
}

function syncDateButtons() {
  for (const button of document.querySelectorAll(".dpick")) {
    const select = $(button.dataset.for);
    if (!select) continue;
    const current = select.options[select.selectedIndex];
    const label = current ? current.textContent : "";
    button.replaceChildren();
    const text = document.createElement("span");
    text.textContent = label;
    button.append(text);
    button.setAttribute("aria-label", select.getAttribute("aria-label") || "");
  }
}

function applyTypedPick(select, mode, buffer) {
  const options = [...select.options].filter((option) => option.value && !option.disabled);
  let match = null;
  if (mode === "month") {
    const index = Number(buffer);
    if (index >= 1 && index <= options.length) match = options[index - 1];
  } else {
    match = options.find((option) => latinDigits(option.textContent).replace(/\D/g, "").startsWith(buffer));
  }
  if (!match) return false;
  select.value = match.value;
  select.dispatchEvent(new Event("change", { bubbles: true }));
  return true;
}

function openDateMenu(button) {
  const select = $(button.dataset.for);
  if (!select) return;
  closeAssetMenu();
  const menu = document.createElement("div");
  menu.className = "asset-menu floating dpmenu";
  menu.addEventListener("click", (event) => event.stopPropagation());
  [...select.options].forEach((option) => {
    const item = document.createElement("button");
    item.type = "button";
    item.className = "asset-mi" + (option.selected ? " primary" : "");
    item.disabled = option.disabled;
    item.textContent = option.textContent;
    item.addEventListener("click", () => {
      select.value = option.value;
      select.dispatchEvent(new Event("change", { bubbles: true }));
      closeAssetMenu();
      syncDateButtons();
    });
    menu.append(item);
  });
  document.body.append(menu);
  // Anchor under the button and keep the whole menu inside the card (not just the window):
  // open toward the button's far edge when there is no room, and scroll inside when short.
  const rect = button.getBoundingClientRect();
  const card = document.querySelector(".card");
  const box = card ? card.getBoundingClientRect() : { left: 0, right: window.innerWidth, top: 0, bottom: window.innerHeight };
  const bounds = {
    left: Math.max(box.left, 0) + 6,
    right: Math.min(box.right, window.innerWidth) - 6,
    top: Math.max(box.top, 0) + 6,
    bottom: Math.min(box.bottom, window.innerHeight) - 6,
  };
  const width = menu.offsetWidth || 210;
  const rtl = getComputedStyle(button).direction === "rtl";
  const preferred = rtl ? rect.right - width : rect.left;
  const flipped = rtl ? rect.left : rect.right - width;
  let left = preferred;
  if (left < bounds.left || left + width > bounds.right) left = flipped;
  left = Math.min(Math.max(bounds.left, left), Math.max(bounds.left, bounds.right - width));
  const below = bounds.bottom - (rect.bottom + 6);
  const above = rect.top - 6 - bounds.top;
  if (menu.offsetHeight > Math.max(below, above)) menu.style.maxHeight = Math.max(80, Math.max(below, above)) + "px";
  const height = menu.offsetHeight;
  const top = height <= below || below >= above ? rect.bottom + 6 : rect.top - 6 - height;
  menu.style.left = left + "px";
  menu.style.top = Math.max(bounds.top, top) + "px";
  const chosen = menu.querySelector(".primary");
  if (chosen) chosen.scrollIntoView({ block: "center" });
  // Marks a menu as open so a click outside closes it (see the document click listener).
  assetOpenKey = "date:" + button.dataset.for;
}

function attachDateTyping(control, select, mode) {
  let buffer = "";
  let timer = 0;
  control.addEventListener("keypress", (event) => {
    if (DATE_DIGITS.test(event.key)) event.preventDefault();
  });
  control.addEventListener("keydown", (event) => {
    if (event.key.length !== 1 || !DATE_DIGITS.test(event.key)) return;
    event.preventDefault();
    buffer = (buffer + latinDigits(event.key)).slice(-4);
    window.clearTimeout(timer);
    timer = window.setTimeout(() => {
      buffer = "";
    }, 1200);
    if (applyTypedPick(select, mode, buffer)) syncDateButtons();
  });
}

function initDateTyping() {
  for (const id of ["dp-d", "dp-m", "dp-y", "sp-d", "sp-m", "sp-y"]) {
    const select = $(id);
    if (!select) continue;
    const button = document.querySelector(`.dpick[data-for="${id}"]`);
    attachDateTyping(button || select, select, id.endsWith("m") ? "month" : "other");
  }
  document.addEventListener("click", (event) => {
    const button = event.target.closest(".dpick");
    if (!button) return;
    event.stopPropagation();
    openDateMenu(button);
  });
}

function onDatePickChange(target, which, allowEmpty) {
  if (target === "dream" && allowEmpty) {
    const loc = locale();
    const [dId, mId, yId] = PICK_IDS[target];
    const y = $(yId).value;
    const m = $(mId).value;
    const d = $(dId).value;
    const parts = state.dream.parts;
    if (which === "year") parts.year = y;
    else if (which === "month") parts.month = m;
    else if (which === "day") parts.day = d;

    if (parts.year && parts.month && parts.day) {
      const cal = state.calendar;
      const yearDate = fromISO(parts.year);
      const monthDate = fromISO(parts.month);
      const dayDate = fromISO(parts.day);
      const monthStartDate = monthStart(monthDate, cal);
      const dayNumber = Math.round((dayDate - monthStart(dayDate, cal)) / 86400000) + 1;
      const length = monthLength(monthStartDate, cal);
      const chosenDay = Math.min(dayNumber, length);
      const yearMonths = monthsOfYear(yearDate, cal, loc);
      const storedMonthIndex = monthsOfYear(monthDate, cal, loc).findIndex(m => toISO(m.start) === parts.month);
      const chosenMonthStart = yearMonths[storedMonthIndex]?.start;
      if (chosenDay !== dayNumber) {
        parts.day = toISO(addDays(chosenMonthStart, chosenDay - 1));
        const dSel = $(dId);
        if (dSel) dSel.value = parts.day;
      }
      if (!chosenMonthStart) {
        state.dream.date = null;
        renderDateButton();
        if (state.dream.coin) {
          paintAnswer(t("dreamNeedDate"), "warn", { type: "key", key: "dreamNeedDate" });
          const nums = $("answer-nums");
          if (nums) nums.replaceChildren();
        }
        return;
      }
      const date = addDays(chosenMonthStart, chosenDay - 1);
      const range = pickRange();
      if (date < range.min || date > range.max) {
        state.dream.date = null;
        renderDateButton();
        if (state.dream.coin) {
          paintAnswer(t("dreamNeedDate"), "warn", { type: "key", key: "dreamNeedDate" });
          const nums = $("answer-nums");
          if (nums) nums.replaceChildren();
        }
        return;
      }
      state.dream.date = date;
      renderDateButton();
      if (state.dream.coin) runDream();
    } else {
      state.dream.date = null;
      renderDateButton();
      if (state.dream.coin) {
        paintAnswer(t("dreamNeedDate"), "warn", { type: "key", key: "dreamNeedDate" });
        const nums = $("answer-nums");
        if (nums) nums.replaceChildren();
      }
    }
    return;
  }

  const [dId, mId, yId] = PICK_IDS[target];
  const y = $(yId).value;
  const m = $(mId).value;
  const d = $(dId).value;
  const prev = pickValue(target);
  let date = null;
  if (which === "year" && y) date = fromISO(y);
  else if (which === "month" && m) date = fromISO(m);
  else if (which === "day" && d) date = fromISO(d);
  if (date) {
    // The year/month options hold the first day of that year/month. Keep the day that was
    // picked (the last day of a shorter month), then stay inside the allowed dates.
    if (prev && which !== "day") {
      date = which === "year" ? sameDayInYear(prev, date, state.calendar) : sameDayInMonth(prev, date, state.calendar);
    }
    const range = pickRange();
    date = clampDate(date, range.min, range.max);
  }
  if (!date && !allowEmpty) date = civilToday();
  const changed = date && prev ? date.getTime() !== prev.getTime() : date !== prev;
  setPickValue(target, date);
  renderDateButton();
  if (changed) {
    if (target === "dream") {
      if (state.dream.coin) runDream();
    } else if (target === "swap" && state.swap.a && state.swap.b) {
      runSwap();
    }
  }
}

function renderDateButton() {
  renderQuickDates();
  renderDatePick("dream", true);
  renderDatePick("swap", false);
}

function pickRange() {
  const max = civilToday();
  const years = state.plan === "pro" ? 15 : 1;
  return { min: addDays(max, -365 * years), max };
}

function inRange(date, range) {
  return date >= range.min && date <= range.max;
}

function pickDate(date) {
  if (state.pickTarget === "dream") {
    state.dream.date = date;
    state.pickOpen = false;
    renderDateButton();
    renderPopover();
    if (state.dream.coin) runDream();
    return;
  }
  state.swap.date = date;
  state.pickOpen = false;
  renderDateButton();
  renderPopover();
}

function renderPopover() {
  const pop = $("popover");
  if (!state.pickOpen) {
    pop.hidden = true;
    return;
  }
  const range = pickRange();
  const anchor = state.pickCursor || state.swap.date;
  const cal = state.calendar;
  const loc = locale();
  pop.hidden = false;
  pop.replaceChildren();
  const head = document.createElement("div");
  head.className = "cal-head";
  const prev = document.createElement("button");
  prev.type = "button";
  prev.className = "cal-arrow";
  prev.textContent = state.lang === "fa" || state.lang === "ar" ? "›" : "‹";
  const title = document.createElement("button");
  title.type = "button";
  title.className = "cal-title ghost";
  const next = document.createElement("button");
  next.type = "button";
  next.className = "cal-arrow";
  next.textContent = state.lang === "fa" || state.lang === "ar" ? "‹" : "›";
  head.append(prev, title, next);
  pop.append(head);
  const view = state.pickView;

  if (view === "day") {
    const grid = monthGrid(anchor, cal, loc);
    title.textContent = grid.title;
    title.addEventListener("click", (event) => {
      event.stopPropagation();
      state.pickView = "month";
      renderPopover();
    });
    const prevStart = shiftMonth(anchor, cal, -1);
    const nextStart = shiftMonth(anchor, cal, 1);
    const prevEnd = addDays(nextStart, -1);
    prev.disabled = prevEnd < range.min;
    next.disabled = prevStart > range.max;
    prev.addEventListener("click", (event) => {
      event.stopPropagation();
      state.pickCursor = prevStart;
      renderPopover();
    });
    next.addEventListener("click", (event) => {
      event.stopPropagation();
      state.pickCursor = nextStart;
      renderPopover();
    });
    const week = document.createElement("div");
    week.className = "cal-week";
    for (const name of grid.weekdays) {
      const span = document.createElement("span");
      span.textContent = name;
      week.append(span);
    }
    pop.append(week);
    const days = document.createElement("div");
    days.className = "cal-grid";
    for (const cell of grid.cells) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "day cell";
      button.textContent = cell ? cell.label : "";
      if (!cell) {
        button.disabled = true;
      } else {
        if (sameDay(cell.date, state.swap.date)) button.classList.add("sel");
        if (sameDay(cell.date, range.max)) button.classList.add("is-today");
        if (!inRange(cell.date, range)) button.disabled = true;
        button.addEventListener("click", (event) => {
          event.stopPropagation();
          pickDate(cell.date);
        });
      }
      days.append(button);
    }
    pop.append(days);
    const quick = document.createElement("div");
    quick.className = "cal-quick";
    const yest = document.createElement("button");
    yest.type = "button";
    yest.className = "texty";
    yest.textContent = t("yesterday");
    yest.addEventListener("click", (event) => {
      event.stopPropagation();
      pickDate(addDays(range.max, -1));
    });
    const tod = document.createElement("button");
    tod.type = "button";
    tod.className = "texty";
    tod.textContent = t("today");
    tod.disabled = !inRange(range.max, range);
    tod.addEventListener("click", (event) => {
      event.stopPropagation();
      pickDate(range.max);
    });
    quick.append(yest, tod);
    pop.append(quick);
    return;
  }

  if (view === "month") {
    title.textContent = yearLabel(anchor, cal, loc);
    title.addEventListener("click", (event) => {
      event.stopPropagation();
      state.pickView = "year";
      renderPopover();
    });
    const prevYear = shiftYear(anchor, cal, -1);
    const nextYear = shiftYear(anchor, cal, 1);
    prev.disabled = addDays(nextYear, -1) < range.min;
    next.disabled = prevYear > range.max;
    prev.addEventListener("click", (event) => {
      event.stopPropagation();
      state.pickCursor = prevYear;
      renderPopover();
    });
    next.addEventListener("click", (event) => {
      event.stopPropagation();
      state.pickCursor = nextYear;
      renderPopover();
    });
    const grid = document.createElement("div");
    grid.className = "cal-months";
    const months = monthsOfYear(anchor, cal, loc);
    months.forEach((month, index) => {
      const end = index + 1 < months.length ? addDays(months[index + 1].start, -1) : addDays(month.start, 31);
      const button = document.createElement("button");
      button.type = "button";
      button.className = "cell";
      button.textContent = month.label;
      if (end < range.min || month.start > range.max) button.disabled = true;
      const nextStart = index + 1 < months.length ? months[index + 1].start : null;
      if (state.swap.date >= month.start && (nextStart === null || state.swap.date < nextStart)) button.classList.add("sel");
      button.addEventListener("click", (event) => {
        event.stopPropagation();
        state.pickCursor = month.start;
        state.pickView = "day";
        renderPopover();
      });
      grid.append(button);
    });
    pop.append(grid);
    return;
  }

  title.textContent = yearLabel(anchor, cal, loc);
  prev.disabled = true;
  next.disabled = true;
  const grid = document.createElement("div");
  grid.className = "cal-years";
  const years = yearsBetween(range.min, range.max, cal, loc);
  years.forEach((year, index) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "cell";
    button.textContent = year.label;
    const nextYear = index + 1 < years.length ? years[index + 1].date : null;
    if (state.swap.date >= year.date && (nextYear === null || state.swap.date < nextYear)) button.classList.add("sel");
    button.addEventListener("click", (event) => {
      event.stopPropagation();
      state.pickCursor = year.date;
      state.pickView = "month";
      renderPopover();
    });
    grid.append(button);
  });
  pop.append(grid);
}

function renderTrendHint() {
  if (state.mode === "dream") {
    $("trend-label").textContent = state.listKind === "active" ? t("trendingBusy") : t("trending");
    $("trend-hint").textContent = t("hintDream");
    return;
  }
  $("trend-label").textContent = state.listKind === "active" ? t("trendingBusy") : t("trending");
  $("trend-hint").textContent = state.mode === "swap" ? t("hintSwap") : t("hintSize");
}

function renderChips() {
  const box = $("chips");
  box.replaceChildren();
  for (const token of state.trending) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "chip";
    button.textContent = token.symbol;
    const pct = formatPct(token.change_24h);
    if (pct) {
      const small = document.createElement("small");
      small.textContent = pct;
      small.className = signClass(token.change_24h);
      button.append(small);
    }
    button.addEventListener("click", () => useToken(token, true));
    box.append(button);
  }
}

function coinRef(token) {
  return {
    coin_id: token.coin_id || null,
    symbol: token.symbol,
    name: token.name || token.symbol,
    pool: token.pool || null,
    mint: token.mint || null,
    image: token.image || null,
  };
}

function sameCoin(a, b) {
  if (!a || !b) return false;
  if (a.mint && b.mint) return a.mint === b.mint;
  if (a.coin_id && b.coin_id) return a.coin_id === b.coin_id;
  if (a.pool && b.pool) return a.pool === b.pool;
  return a.symbol && a.symbol === b.symbol;
}

function letterBubble(symbol, cls) {
  const span = document.createElement("span");
  span.className = cls;
  span.textContent = (symbol || "?").slice(0, 1).toUpperCase();
  return span;
}

function logoSrc(url) {
  return (typeof url === "string" && (url.startsWith("https://coin-images.coingecko.com/") || url.startsWith("https://assets.coingecko.com/"))) ? "/api/logo?u=" + encodeURIComponent(url) : url;
}

function logoEl(image, symbol, cls) {
  if (!image) return letterBubble(symbol, cls + " fallback");
  const img = document.createElement("img");
  img.className = cls;
  img.src = logoSrc(image);
  img.alt = "";
  img.loading = "lazy";
  img.referrerPolicy = "no-referrer";
  img.addEventListener("error", () => {
    img.replaceWith(letterBubble(symbol, cls + " fallback"));
  });
  return img;
}

function setComboLogo(combo, image, symbol) {
  const old = combo.querySelector(".combo-logo");
  if (old) old.remove();
  combo.classList.remove("has-logo");
  if (!image) return;
  const logo = logoEl(image, symbol, "combo-logo");
  combo.insertBefore(logo, combo.firstChild);
  combo.classList.add("has-logo");
}

function useToken(token, fresh = false) {
  if (state.mode === "dream") {
    if (fresh) {
      state.dream.date = null;
      syncDreamPartsFromDate();
      renderDateButton();
    }
    state.dream.coin = coinRef(token);
    $("dream-coin").value = token.symbol;
    setComboLogo($("combo-dream"), token.image, token.symbol);
    showCoin(state.dream.coin);
    runDream();
    return;
  }
  const picked = coinRef(token);
  showCoin(picked);
  const sol = { coin_id: "solana", symbol: "SOL", name: "Solana" };
  const bonk = { coin_id: "bonk", symbol: "BONK", name: "Bonk" };
  if (state.mode === "swap") {
    state.swap.a = picked;
    state.swap.b = sameCoin(picked, sol) ? bonk : sol;
    state.swap.date = addDays(civilToday(), -1);
    if (!$("swap-usd").value) $("swap-usd").value = "100";
    state.swap.usd = $("swap-usd").value;
    $("swap-a").value = picked.symbol;
    $("swap-b").value = state.swap.b.symbol;
    setComboLogo($("combo-a"), picked.image, picked.symbol);
    setComboLogo($("combo-b"), state.swap.b.image, state.swap.b.symbol);
    renderDateButton();
    runSwap();
    return;
  }
  if (!state.size.hold) {
    state.size.hold = picked;
    state.size.target = sameCoin(picked, sol) ? bonk : sol;
  } else {
    state.size.target = picked;
  }
  if (!$("size-usd").value) $("size-usd").value = "100";
  state.size.usd = $("size-usd").value;
  $("size-hold").value = state.size.hold.symbol;
  $("size-target").value = state.size.target.symbol;
  setComboLogo($("combo-hold"), state.size.hold.image, state.size.hold.symbol);
  setComboLogo($("combo-target"), state.size.target.image, state.size.target.symbol);
  runSize();
}

function syncConnBanner() {
  const el = $("conn-banner");
  if (!el) return;
  const onPay = state.tab === "pay";
  const payNotice = $("pay-offline");
  const payVisible = !!(onPay && payNotice && !payNotice.hidden);
  el.hidden = !state.connIssue || payVisible;
}

function showConnIssue() {
  state.connIssue = true;
  syncConnBanner();
}

function clearConnIssue() {
  state.connIssue = false;
  syncConnBanner();
}

async function api(path, options) {
  let response;
  try {
    response = await fetch(path, options);
  } catch (err) {
    showConnIssue();
    throw err;
  }
  let data = {};
  try {
    data = await response.json();
  } catch {
    data = {};
  }
  if (!response.ok || data.ok === false) {
    // Only show the global top connection banner on real local/network drops
    // (fetch throw in catch above); per-tab upstream/RPC hiccups already show
    // their own inline message without bouncing the whole widget header.
    const error = new Error(data.error || "upstream");
    error.code = data.error || "upstream";
    error.retryAfter = Number(data.retry_after) || 0;
    throw error;
  }
  clearConnIssue();
  return data;
}

function errorText(error) {
  const map = {
    secret: "secret",
    bad_address: "badAddress",
    rate_limit: "rateLimit",
    bad_amount: "badAmount",
    bad_date: "badDate",
    upstream: "upstream",
    network: "upstream",
    range: "upstream",
    bad_mint: "badAddress",
    bad_coin: "dreamNeedCoin",
    bad_place: "noPlaces",
    bad_token: "payFailed",
    bad_fiat: "payFailed",
    bad_reference: "payFailed",
  };
  return t(map[error.code] || "upstream");
}

function showAlert(text) {
  const alert = $("alert");
  if (!text) {
    state.alertError = null;
    alert.hidden = true;
    alert.textContent = "";
    return;
  }
  alert.hidden = false;
  alert.textContent = text;
}

const SAMPLE_WALLET = "9ZifroknFoYu4r6DUk6nYoJiUQnEyyoUyeAwjXbPoL2x";
const WALLETS_KEY = "solglanceWallets";
const WALLET_VIEW_KEY = "solglanceWalletView";
const TOTALS_KEY = "solglanceTotals";
const COPY_SVG = '<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><rect x="5" y="5" width="8" height="8" rx="2" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M3.5 10.5V4.5a1.5 1.5 0 0 1 1.5-1.5h6" fill="none" stroke="currentColor" stroke-width="1.4"/></svg>';
const CHECK_SVG = '<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path d="M3 8.5 6.5 12 13 4.5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>';

function readTotals() {
  try {
    const raw = localStorage.getItem(TOTALS_KEY);
    const obj = raw ? JSON.parse(raw) : {};
    return obj && typeof obj === "object" ? obj : {};
  } catch {
    return {};
  }
}

function saveTotals() {
  try {
    localStorage.setItem(TOTALS_KEY, JSON.stringify(state.walletTotals));
  } catch {
    /* ignore */
  }
}

function readWallets() {
  try {
    const raw = localStorage.getItem(WALLETS_KEY);
    const list = raw ? JSON.parse(raw) : [];
    if (!Array.isArray(list)) return [];
    return list
      .map((item) =>
        typeof item === "string"
          ? { address: item, name: "" }
          : { address: (item && item.address) || "", name: (item && item.name) || "" },
      )
      .filter((item) => item.address);
  } catch {
    return [];
  }
}

function saveWallets(list) {
  try {
    localStorage.setItem(WALLETS_KEY, JSON.stringify(list.slice(0, 8)));
  } catch {
    /* storage may be unavailable */
  }
  renderWalletBook();
}

function addWallet(address, name) {
  if (!address) return;
  const list = readWallets();
  const found = list.find((item) => item.address === address);
  if (found) {
    if (name != null) found.name = name;
  } else {
    list.unshift({ address, name: name || "" });
  }
  saveWallets(list);
}

function renameWallet(address, name) {
  const list = readWallets();
  const found = list.find((item) => item.address === address);
  if (!found) return;
  found.name = String(name || "").trim().slice(0, 24);
  saveWallets(list);
}

function walletLabel(item) {
  return item.name || shortAddr(item.address);
}

function shortAddr(address) {
  return address && address.length > 10 ? address.slice(0, 4) + "…" + address.slice(-4) : address;
}

function renderWalletBook() {
  const book = $("walletbook");
  if (!book) return;
  const list = readWallets();
  const form = $("lookup");
  const menu = $("walletpick-menu");
  if (!list.length) {
    book.hidden = true;
    if (menu) menu.hidden = true;
    if (form) form.hidden = false;
    $("lookup-cancel").hidden = true;
    return;
  }
  $("lookup-cancel").hidden = false;
  book.hidden = false;
  if (form) form.hidden = !addOpen;
  const all = state.walletView === "all";
  const current = all ? null : list.find((item) => item.address === state.walletView);
  const copyBtn = $("wallet-copy");
  if (copyBtn) copyBtn.hidden = all || !current;
  const requestBtn = $("wallet-request");
  if (requestBtn) requestBtn.hidden = all || !current;
  $("walletpick-name").textContent = all ? t("allWallets") : current ? walletLabel(current) : t("allWallets");
  const totals = list.map((item) => state.walletTotals[item.address]).filter((v) => typeof v === "number");
  let amount = null;
  if (all) {
    if (totals.length === list.length) amount = totals.reduce((sum, v) => sum + v, 0);
  } else if (current && typeof state.walletTotals[current.address] === "number") {
    amount = state.walletTotals[current.address];
  }
  $("walletpick-amt").textContent = typeof amount === "number" ? moneyCompact(amount) : "";
  menu.replaceChildren();
  if (list.length > 1) {
    menu.append(
      walletMenuRow(
        {
          address: "all",
          name: t("allWallets"),
          amount: totals.length === list.length ? totals.reduce((sum, v) => sum + v, 0) : null,
        },
        all,
        false,
      ),
    );
  }
  for (const item of list) {
    menu.append(
      walletMenuRow(
        {
          address: item.address,
          name: walletLabel(item),
          addr: shortAddr(item.address),
          full: item.address,
          amount: state.walletTotals[item.address],
        },
        state.walletView === item.address,
        true,
      ),
    );
  }
}

function walletMenuRow(item, active, actions) {
  const row = document.createElement("div");
  row.className = "wpick-row" + (active ? " on" : "");
  row.setAttribute("role", "option");
  row.setAttribute("aria-selected", active ? "true" : "false");
  const main = document.createElement("button");
  main.type = "button";
  main.className = "wpick-main";
  if (item.full) main.title = item.full;
  const name = document.createElement("span");
  name.className = "wpick-name";
  name.textContent = item.name;
  main.append(name);
  if (item.addr && item.addr !== item.name) {
    const addr = document.createElement("span");
    addr.className = "wpick-addr";
    addr.textContent = item.addr;
    main.append(addr);
  }
  main.addEventListener("click", () => {
    closeWalletMenu();
    selectWallet(item.address);
  });
  row.append(main);
  if (typeof item.amount === "number") {
    const amount = document.createElement("span");
    amount.className = "wpick-amt";
    amount.textContent = moneyCompact(item.amount);
    row.append(amount);
  }
  if (actions) {
    const edit = document.createElement("button");
    edit.type = "button";
    edit.className = "wpick-act";
    edit.textContent = "✎";
    edit.setAttribute("aria-label", t("renameWallet"));
    edit.addEventListener("click", (event) => {
      event.stopPropagation();
      closeWalletMenu();
      openRename(item.address);
    });
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "wpick-act";
    remove.textContent = "×";
    remove.setAttribute("aria-label", t("walletRemove"));
    remove.addEventListener("click", (event) => {
      event.stopPropagation();
      closeWalletMenu();
      removeWallet(item.address);
    });
    row.append(edit, remove);
  }
  return row;
}

function toggleWalletMenu(event) {
  if (event) event.stopPropagation();
  const menu = $("walletpick-menu");
  if (!menu) return;
  const open = menu.hidden;
  menu.hidden = !open;
  $("walletpick-btn").setAttribute("aria-expanded", open ? "true" : "false");
}

function closeWalletMenu() {
  const menu = $("walletpick-menu");
  if (!menu) return;
  menu.hidden = true;
  $("walletpick-btn").setAttribute("aria-expanded", "false");
}

let renameAddr = "";
let addOpen = false;

function openRename(address) {
  const item = readWallets().find((w) => w.address === address);
  if (!item) return;
  renameAddr = address;
  $("wname-input").value = item.name || "";
  $("wname").hidden = false;
  $("wname-input").focus();
}

function closeRename() {
  $("wname").hidden = true;
  renameAddr = "";
}

function saveRename() {
  if (renameAddr) renameWallet(renameAddr, $("wname-input").value);
  closeRename();
}

function selectWallet(view) {
  state.walletView = view;
  try {
    localStorage.setItem(WALLET_VIEW_KEY, view);
  } catch {
    /* ignore */
  }
  renderWalletBook();
  if (view === "all") {
    loadAllWallets(false);
    return;
  }
  $("address").value = view;
  lookup(false);
}

function removeWallet(address) {
  const list = readWallets().filter((x) => x.address !== address);
  saveWallets(list);
  if (list.length && state.walletView !== address && state.walletView !== "all") return;
  if (!list.length) {
    state.walletView = "";
    state.value = null;
    $("wallet-out").hidden = true;
    $("empty").hidden = false;
    renderSummary();
    return;
  }
  if (list.length === 1) selectWallet(list[0].address);
  else selectWallet("all");
  renderWalletBook();
}

function resetWalletPanels() {
  lastWalletLiveAt = 0;
  closeAssetMenu();
  showAlert("");
  $("empty").hidden = true;
  $("wallet-out").hidden = false;
  $("worth").textContent = t("loadingValue");
  $("worth-note").textContent = "";
  $("holdings").replaceChildren();
  $("wallet-summary").textContent = "";
  const calc = $("calc-info");
  if (calc) calc.hidden = true;
  $("calc-worth").textContent = "";
  const txSection = $("tx-section");
  if (txSection) txSection.hidden = true;
  const txBox = $("txs");
  if (txBox) txBox.replaceChildren();
  const replay = $("replay-section");
  if (replay) replay.hidden = true;
  renderPnl(null);
  const replayBox = $("replay-cards");
  if (replayBox) replayBox.replaceChildren();
}

function mergeWallets(results) {
  let total = 0;
  let anyTotal = false;
  let unpriced = 0;
  let hidden = 0;
  let unavailable = false;
  const map = new Map();
  const per = [];
  for (const item of results) {
    const value = item.data;
    if (value.total_usd != null) {
      total += value.total_usd;
      anyTotal = true;
    }
    unpriced += value.unpriced_count || 0;
    hidden += value.hidden_count || 0;
    if (value.tokens_unavailable) unavailable = true;
    per.push({ address: item.address, total: value.total_usd });
    for (const holding of value.holdings || []) {
      const key = holding.mint || holding.symbol;
      const row = map.get(key) || {
        symbol: holding.symbol,
        name: holding.name,
        mint: holding.mint,
        coin_id: holding.coin_id || "",
        image: holding.image || "",
        amount: 0,
        usd: 0,
        priced: false,
      };
      row.amount += Number(holding.amount) || 0;
      if (holding.priced && holding.usd != null) {
        row.usd += Number(holding.usd) || 0;
        row.priced = true;
      }
      map.set(key, row);
    }
  }
  const holdings = Array.from(map.values()).sort((a, b) => (b.usd || 0) - (a.usd || 0));
  for (const row of holdings) {
    if (!row.priced) row.usd = null;
  }
  return {
    address: null,
    total_usd: anyTotal ? total : null,
    holdings,
    unpriced_count: unpriced,
    hidden_count: hidden,
    tokens_unavailable: unavailable,
    per_wallets: per,
  };
}

async function loadAllWallets(fresh) {
  const list = readWallets();
  if (!list.length) {
    state.walletView = "";
    $("wallet-out").hidden = true;
    $("empty").hidden = false;
    renderWalletBook();
    return;
  }
  state.walletView = "all";
  try {
    localStorage.setItem(WALLET_VIEW_KEY, "all");
  } catch {
    /* ignore */
  }
  renderWalletBook();
  const id = ++state.req;
  resetWalletPanels();
  state.value = null;
  $("show").disabled = true;
  const results = await Promise.all(
    list.map((item) => {
      const address = item.address;
      return api(`/api/wallet?address=${encodeURIComponent(address)}&fresh=${fresh ? "1" : "0"}`).then(
        (data) => {
          state.walletTotals[address] = data.total_usd;
          saveTotals();
          renderWalletBook();
          return { ok: true, address, data };
        },
        (error) => ({ ok: false, address, error }),
      );
    }),
  );
  if (id !== state.req) return;
  $("show").disabled = false;
  const good = results.filter((item) => item.ok);
  if (!good.length) {
    const error = results[0].error;
    state.alertError = error;
    showAlert(errorText(error));
    $("wallet-out").hidden = true;
    $("empty").hidden = false;
    return;
  }
  for (const item of good) {
    state.walletTotals[item.address] = item.data.total_usd;
  }
  renderWalletBook();
  const merged = mergeWallets(good);
  state.value = merged;
  renderValue(merged);
  pushWatch();
  const txSection = $("tx-section");
  if (txSection) txSection.hidden = false;
  const replayAll = $("replay-section");
  if (replayAll) replayAll.hidden = true;
  const txBox = $("txs");
  if (txBox) {
    const note = document.createElement("p");
    note.className = "fine";
    note.textContent = t("activityAllNote");
    txBox.replaceChildren(note);
  }
  renderSummary();
  if (good.length < results.length) {
    const failed = results.find((item) => !item.ok);
    showAlert(errorText(failed.error));
  }
}

// Wallets the connect page knows about. `get` is the old window.* injection point, kept as a fallback.
const WALLET_CATALOG = [
  { id: "phantom", name: "Phantom", site: "https://phantom.app/", color: "#AB9FF2", ink: "#FFFFFF", get: () => window.phantom && window.phantom.solana },
  { id: "solflare", name: "Solflare", site: "https://solflare.com/", color: "#FFC10B", ink: "#1B1B1B", get: () => window.solflare },
  { id: "backpack", name: "Backpack", site: "https://backpack.app/", color: "#E33E3F", ink: "#FFFFFF", get: () => window.backpack },
  { id: "glow", name: "Glow", site: "https://glow.app/", color: "#6C4CF1", ink: "#FFFFFF", get: () => window.glow },
  { id: "trust", name: "Trust Wallet", site: "https://trustwallet.com/", color: "#0500FF", ink: "#FFFFFF", get: () => window.trustwallet && window.trustwallet.solana },
  { id: "exodus", name: "Exodus", site: "https://www.exodus.com/", color: "#5B3FD1", ink: "#FFFFFF", get: () => window.exodus && window.exodus.solana },
  { id: "jupiter", name: "Jupiter", site: "https://jup.ag/", color: "#C7F284", ink: "#10201A", get: () => window.jupiter && window.jupiter.solana },
];

// Wallet Standard: wallets announce themselves; we answer with a registry and say we are ready.
const standardWallets = new Set();
let walletStandardStarted = false;
let walletRefreshTimer = 0;

function normalizeWalletName(name) {
  return String(name || "").toLowerCase().replace(/[^a-z0-9]/g, "");
}

function catalogFor(name) {
  const n = normalizeWalletName(name);
  return WALLET_CATALOG.find((item) => n.startsWith(item.id)) || null;
}

function standardWalletUsable(wallet) {
  const connect = wallet && wallet.features && wallet.features["standard:connect"];
  if (!connect || typeof connect.connect !== "function") return false;
  return Array.isArray(wallet.chains) && wallet.chains.some((chain) => String(chain).startsWith("solana:"));
}

function onWalletsChanged() {
  window.clearTimeout(walletRefreshTimer);
  walletRefreshTimer = window.setTimeout(() => {
    initConnect();
    refreshConnectPage();
  }, 50);
}

function startWalletStandard() {
  if (walletStandardStarted) return;
  walletStandardStarted = true;
  const registry = {
    register(...items) {
      let added = false;
      for (const wallet of items) {
        if (wallet && !standardWallets.has(wallet)) {
          standardWallets.add(wallet);
          added = true;
        }
      }
      if (added) onWalletsChanged();
      return () => {
        for (const wallet of items) standardWallets.delete(wallet);
        onWalletsChanged();
      };
    },
  };
  window.addEventListener("wallet-standard:register-wallet", (event) => {
    const callback = event.detail;
    if (typeof callback !== "function") return;
    try {
      callback(registry);
    } catch {
      /* a broken wallet must not break the page */
    }
  });
  try {
    window.dispatchEvent(new CustomEvent("wallet-standard:app-ready", { detail: registry }));
  } catch {
    /* ignore */
  }
}

// Installed wallets: Wallet Standard first, then the old window.* providers; one entry per wallet name.
function detectedWallets() {
  const found = new Map();
  const seenProviders = new Set();
  for (const wallet of standardWallets) {
    if (!standardWalletUsable(wallet)) continue;
    const known = catalogFor(wallet.name);
    const key = known ? known.id : "x:" + normalizeWalletName(wallet.name);
    if (found.has(key)) continue;
    const icon = typeof wallet.icon === "string" && wallet.icon.startsWith("data:image/") ? wallet.icon : "";
    found.set(key, { key, name: known ? known.name : String(wallet.name || "Solana wallet"), known, standard: wallet, provider: null, icon, installed: true });
  }
  for (const item of WALLET_CATALOG) {
    const provider = item.get();
    if (!provider || typeof provider.connect !== "function") continue;
    seenProviders.add(provider);
    const entry = found.get(item.id);
    if (entry) {
      entry.provider = provider;
      continue;
    }
    found.set(item.id, { key: item.id, name: item.name, known: item, standard: null, provider, icon: "", installed: true });
  }
  if (!found.size) {
    const generic = window.solana;
    if (generic && typeof generic.connect === "function" && !seenProviders.has(generic)) {
      found.set("x:solana", { key: "x:solana", name: "Solana wallet", known: null, standard: null, provider: generic, icon: "", installed: true });
    }
  }
  const order = (entry) => {
    const index = WALLET_CATALOG.findIndex((item) => item.id === entry.key);
    return index < 0 ? WALLET_CATALOG.length : index;
  };
  return [...found.values()].sort((a, b) => order(a) - order(b) || a.name.localeCompare(b.name));
}

function accountAddress(key) {
  if (!key) return "";
  if (typeof key === "string") return key;
  return typeof key.toString === "function" ? key.toString() : "";
}

function hasWebView() {
  return !!(window.chrome && window.chrome.webview && window.chrome.webview.postMessage);
}

function inConnectFlow() {
  return new URLSearchParams(location.search).has("connect");
}

async function connectWallet(wallet) {
  let address = "";
  if (wallet.standard) {
    const result = await wallet.standard.features["standard:connect"].connect();
    const accounts = (result && result.accounts) || wallet.standard.accounts || [];
    address = accountAddress(accounts[0] && accounts[0].address);
  } else {
    const provider = wallet.provider;
    const result = await provider.connect();
    address = accountAddress((result && result.publicKey) || provider.publicKey);
  }
  await finishConnect(address);
}

async function finishConnect(address) {
  if (!address) return;
  addWallet(address);
  selectWallet(address);
  if (inConnectFlow()) {
    try {
      await api("/api/link", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ address }),
      });
      const done = $("connect-done");
      if (done) {
        done.textContent = t("connectSent");
        done.hidden = false;
      } else {
        showAlert(t("connectSent"));
      }
    } catch {
      /* the widget will simply keep waiting */
    }
  }
}

// ---- Phone QR (WalletConnect). Loaded only when pressed; reads the public address, never signs. ----
const WC_SOLANA_CHAIN = "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp";
const vendorLoads = new Map();
let qrAttempt = 0;
let qrCancel = null;

function qrAvailable() {
  return !!state.wcId;
}

function updateQrVisibility() {
  const box = $("connect-qr");
  if (box) box.hidden = !qrAvailable();
}

function loadVendorScript(src) {
  if (!vendorLoads.has(src)) {
    vendorLoads.set(
      src,
      new Promise((resolve, reject) => {
        const script = document.createElement("script");
        script.src = src;
        script.async = true;
        script.onload = () => resolve();
        script.onerror = () => {
          vendorLoads.delete(src);
          script.remove();
          reject(new Error("load"));
        };
        document.head.append(script);
      }),
    );
  }
  return vendorLoads.get(src);
}

function drawQr(uri, targetId = "connect-qr-code") {
  const qr = window.qrcode(0, "M");
  qr.addData(uri);
  qr.make();
  const count = qr.getModuleCount();
  const margin = 2;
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
  svg.setAttribute("aria-label", t(targetId === "pay-qr" ? "tabPay" : "connectQr"));
  const bg = document.createElementNS(ns, "rect");
  bg.setAttribute("width", String(size));
  bg.setAttribute("height", String(size));
  bg.setAttribute("fill", "#FFFFFF");
  const dark = document.createElementNS(ns, "path");
  dark.setAttribute("d", path);
  dark.setAttribute("fill", "#000000");
  svg.append(bg, dark);
  $(targetId).replaceChildren(svg);
}

function solanaAddressFromSession(session) {
  const ns = session && session.namespaces && session.namespaces.solana;
  const first = ns && ns.accounts && ns.accounts[0];
  const address = first ? String(first).split(":").pop() : "";
  return /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(address) ? address : "";
}

// End the WalletConnect session (and any half-open pairing) so nothing stays connected or stored.
async function dropWalletConnect(provider) {
  if (!provider) return;
  try {
    await provider.disconnect();
  } catch {
    /* no session was ever approved */
  }
  try {
    const pairing = provider.client && provider.client.core && provider.client.core.pairing;
    for (const item of (pairing && pairing.getPairings()) || []) {
      await pairing.disconnect({ topic: item.topic }).catch(() => {});
    }
  } catch {
    /* best effort */
  }
}

function endPhoneConnect() {
  qrAttempt += 1;
  if (qrCancel) qrCancel();
  qrCancel = null;
  const box = $("connect-qr-box");
  if (box) box.hidden = true;
  const button = $("connect-qr-btn");
  if (button) button.disabled = false;
}

async function startPhoneConnect() {
  if (!qrAvailable()) return;
  endPhoneConnect();
  const attempt = qrAttempt;
  const box = $("connect-qr-box");
  const msg = $("connect-qr-msg");
  const button = $("connect-qr-btn");
  box.hidden = false;
  $("connect-qr-code").replaceChildren();
  msg.textContent = t("connectQrPreparing");
  button.disabled = true;
  let provider = null;
  let timer = 0;
  try {
    await Promise.all([
      loadVendorScript("vendor/walletconnect-universal-provider.umd.js"),
      loadVendorScript("vendor/qrcode-generator.js"),
    ]);
    if (attempt !== qrAttempt) return;
    const mod = window["@walletconnect/universal-provider"];
    const Provider = (mod && (mod.UniversalProvider || mod.default)) || mod;
    provider = await Provider.init({
      projectId: state.wcId,
      metadata: {
        name: "SolGlance",
        description: t("connectLead"),
        url: location.origin,
        icons: [location.origin + "/logo.png"],
      },
    });
    if (attempt !== qrAttempt) return;
    provider.on("display_uri", (uri) => {
      if (attempt !== qrAttempt) return;
      drawQr(uri);
      msg.textContent = t("connectQrScan");
    });
    const stop = new Promise((_, reject) => {
      qrCancel = () => reject(new Error("cancel"));
      timer = window.setTimeout(() => reject(new Error("timeout")), 180000);
    });
    // Only the account is asked for: no methods, so no signing or transaction permission.
    const session = await Promise.race([
      provider.connect({ optionalNamespaces: { solana: { methods: [], chains: [WC_SOLANA_CHAIN], events: [] } } }),
      stop,
    ]);
    if (attempt !== qrAttempt) return;
    const address = solanaAddressFromSession(session);
    if (!address) throw new Error("no account");
    await dropWalletConnect(provider);
    provider = null;
    await finishConnect(address);
    box.hidden = true;
  } catch {
    if (attempt === qrAttempt) {
      $("connect-qr-code").replaceChildren();
      msg.textContent = t("connectQrFailed");
    }
  } finally {
    window.clearTimeout(timer);
    await dropWalletConnect(provider);
    if (attempt === qrAttempt) {
      qrCancel = null;
      button.disabled = false;
    }
  }
}

function bindPhoneConnect() {
  const button = $("connect-qr-btn");
  const cancel = $("connect-qr-cancel");
  if (button) button.addEventListener("click", () => startPhoneConnect());
  if (cancel) cancel.addEventListener("click", endPhoneConnect);
}

async function waitForBrowserLink(startedAt) {
  if (waitForBrowserLink.running) return;
  waitForBrowserLink.running = true;
  showAlert(t("connectWaiting"));
  const deadline = Date.now() + 180000;
  try {
    while (Date.now() < deadline) {
      await new Promise((r) => window.setTimeout(r, 2000));
      let data = null;
      try {
        data = await api("/api/link");
      } catch {
        continue;
      }
      if (!data || !data.at || data.at * 1000 < startedAt) continue;
      if (data.address) {
        showAlert("");
        addWallet(data.address);
        selectWallet(data.address);
        return;
      }
      if (data.error === "no_wallet") {
        showAlert(t("connectNoWallet"));
        return;
      }
    }
    showAlert("");
  } finally {
    waitForBrowserLink.running = false;
  }
}

function openInBrowserForConnect() {
  if (!hasWebView()) return;
  const url = location.origin + "/?shell=desk&connect=1";
  try {
    window.chrome.webview.postMessage({ type: "openExternal", url });
  } catch {
    return;
  }
  waitForBrowserLink(Date.now());
}

function walletIcon(row) {
  const box = document.createElement("span");
  box.className = "cicon";
  box.setAttribute("aria-hidden", "true");
  if (row.icon) {
    const img = document.createElement("img");
    img.src = row.icon;
    img.alt = "";
    box.append(img);
    return box;
  }
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", "0 0 28 28");
  const rect = document.createElementNS(ns, "rect");
  rect.setAttribute("width", "28");
  rect.setAttribute("height", "28");
  rect.setAttribute("rx", "8");
  rect.setAttribute("fill", (row.known && row.known.color) || "#64748B");
  const letter = document.createElementNS(ns, "text");
  letter.setAttribute("x", "14");
  letter.setAttribute("y", "19");
  letter.setAttribute("text-anchor", "middle");
  letter.setAttribute("font-size", "15");
  letter.setAttribute("font-weight", "700");
  letter.setAttribute("font-family", "system-ui, sans-serif");
  letter.setAttribute("fill", (row.known && row.known.ink) || "#FFFFFF");
  letter.textContent = row.name.slice(0, 1).toUpperCase();
  svg.append(rect, letter);
  box.append(svg);
  return box;
}

// Installed wallets first, then the supported ones that are not installed yet.
function connectRows() {
  const installed = detectedWallets();
  const have = new Set(installed.map((row) => row.key));
  const missing = WALLET_CATALOG.filter((item) => !have.has(item.id)).map((item) => ({
    key: item.id,
    name: item.name,
    known: item,
    site: item.site,
    icon: "",
    installed: false,
  }));
  return [...installed, ...missing];
}

function renderConnectPage() {
  const card = $("connect-page");
  if (!card) return;
  if (card.hidden) {
    card.hidden = false;
    setTab("wallet");
  }
  updateQrVisibility();
  const rows = connectRows();
  const signature = getLang() + "|" + rows.map((row) => row.key + (row.installed ? "+" : "-") + (row.icon ? "i" : "")).join(",");
  const list = $("connect-list");
  if (card.dataset.sig === signature) return;
  card.dataset.sig = signature;
  const active = document.activeElement;
  const activeKey = active && list.contains(active) && active.closest(".crow") ? active.closest(".crow").dataset.key : "";
  list.setAttribute("role", "list");
  list.setAttribute("aria-label", t("connectListLabel"));
  list.replaceChildren();
  for (const row of rows) {
    const item = document.createElement("div");
    item.className = "crow" + (row.installed ? " is-installed" : "");
    item.dataset.key = row.key;
    item.setAttribute("role", "listitem");
    const info = document.createElement("span");
    info.className = "cinfo";
    const name = document.createElement("span");
    name.className = "cname";
    name.textContent = row.name;
    info.append(name);
    let action;
    if (row.installed) {
      const tag = document.createElement("span");
      tag.className = "ctag";
      tag.textContent = t("connectInstalled");
      info.append(tag);
      action = document.createElement("button");
      action.type = "button";
      action.className = "cact primary";
      action.textContent = t("connectBtn");
      action.setAttribute("aria-label", fill(t("connectBtnFor"), { name: row.name }));
      action.addEventListener("click", () => {
        connectWallet(row).catch(() => {});
      });
    } else {
      action = document.createElement("a");
      action.className = "cact";
      action.href = row.site;
      action.target = "_blank";
      action.rel = "noopener";
      action.textContent = t("connectInstall");
      action.setAttribute("aria-label", fill(t("connectInstallFor"), { name: row.name }));
    }
    item.append(walletIcon(row), info, action);
    list.append(item);
    if (row.key === activeKey) action.focus();
  }
}

function refreshConnectPage() {
  const card = $("connect-page");
  if (card && !card.hidden) renderConnectPage();
}

// Opened from the widget: show the connect page and hand the address back when it lands.
function maybeWidgetConnect() {
  if (!inConnectFlow()) return;
  renderConnectPage();
  // Extensions inject late: look again during the first couple of seconds, and when the tab gets focus.
  [250, 600, 1000, 1600, 2200].forEach((delay) => window.setTimeout(refreshConnectPage, delay));
  window.addEventListener("focus", refreshConnectPage);
  window.setTimeout(() => {
    // With the phone QR available the user can still connect, so the widget keeps waiting.
    const done = $("connect-done");
    if (detectedWallets().length || qrAvailable() || (done && !done.hidden)) return;
    api("/api/link", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ error: "no_wallet" }),
    }).catch(() => {});
  }, 2500);
}

function openWalletPicker(anchor, wallets) {
  closeAssetMenu();
  const menu = document.createElement("div");
  menu.className = "asset-menu floating";
  menu.addEventListener("click", (event) => event.stopPropagation());
  for (const wallet of wallets) {
    const item = document.createElement("button");
    item.type = "button";
    item.className = "asset-mi";
    item.textContent = wallet.name;
    item.addEventListener("click", () => {
      closeAssetMenu();
      connectWallet(wallet).catch(() => {});
    });
    menu.append(item);
  }
  document.body.append(menu);
  const rect = anchor.getBoundingClientRect();
  const width = menu.offsetWidth || 180;
  const height = menu.offsetHeight || 120;
  const left = Math.min(Math.max(8, rect.left), window.innerWidth - width - 8);
  let top = rect.bottom + 6;
  if (top + height > window.innerHeight - 8) top = Math.max(8, rect.top - height - 6);
  menu.style.left = left + "px";
  menu.style.top = top + "px";
}

let connectBound = false;
const watchedProviders = new Set();

function onConnectClick(event) {
  event.stopPropagation();
  const anchor = event.currentTarget;
  const list = detectedWallets();
  if (qrAvailable()) {
    if (hasWebView()) {
      openInBrowserForConnect();
    } else {
      renderConnectPage();
    }
    return;
  }
  if (!list.length) {
    openInBrowserForConnect();
    return;
  }
  if (list.length > 1) {
    openWalletPicker(anchor, list);
    return;
  }
  connectWallet(list[0]).catch(() => {});
}

function initConnect() {
  const buttons = [$("connect"), $("connect-bar")].filter(Boolean);
  if (!buttons.length) return;
  const wallets = detectedWallets();
  const host = hasWebView();
  const show = wallets.length > 0 || host || qrAvailable();
  const labelKey = wallets.length || !host ? "connectWallet" : "connectInBrowser";
  for (const button of buttons) {
    button.hidden = !show;
    if (!show) continue;
    button.dataset.i18nLabel = labelKey;
    button.setAttribute("aria-label", t(labelKey));
    button.title = t(labelKey);
  }
  if (!show) return;
  for (const wallet of wallets) {
    if (!wallet.provider || watchedProviders.has(wallet.provider)) continue;
    watchedProviders.add(wallet.provider);
    if (typeof wallet.provider.on === "function") {
      wallet.provider.on("accountChanged", (key) => {
        const address = accountAddress(key);
        if (!address) return;
        addWallet(address);
        selectWallet(address);
      });
    }
  }
  if (connectBound) return;
  connectBound = true;
  for (const button of buttons) button.addEventListener("click", onConnectClick);
}

async function lookup(fresh) {
  const address = $("address").value.trim();
  if (!address) return;
  const id = ++state.req;
  showAlert("");
  $("empty").hidden = true;
  $("wallet-out").hidden = false;
  $("worth").textContent = t("loadingValue");
  $("worth-note").textContent = "";
  $("holdings").replaceChildren();
  $("wallet-summary").textContent = "";
  state.value = null;
  $("show").disabled = true;
  const query = encodeURIComponent(address);
  const freshBit = fresh ? "1" : "0";
  const walletReq = api(`/api/wallet?address=${query}&fresh=${freshBit}`).then(
    (data) => ({ ok: true, data }),
    (error) => ({ ok: false, error }),
  );
  const wallet = await walletReq;
  if (id !== state.req) return;
  if (!wallet.ok) {
    const error = wallet.error;
    if (error.code === "secret") {
      $("address").value = "";
      localStorage.removeItem("solglanceAddress");
    }
    $("wallet-out").hidden = true;
    $("empty").hidden = false;
    state.alertError = error;
    showAlert(errorText(error));
    $("show").disabled = false;
    return;
  }
  localStorage.setItem("solglanceAddress", address);
  addWallet(address);
  state.walletTotals[address] = wallet.data.total_usd;
  saveTotals();
  state.walletView = address;
  addOpen = false;
  try {
    localStorage.setItem(WALLET_VIEW_KEY, address);
  } catch {
    /* ignore */
  }
  renderWalletBook();
  state.value = wallet.data;
  renderValue(wallet.data);
  pushWatch();
  const txSection = $("tx-section");
  if (txSection) txSection.hidden = false;
  loadTxs(address, id);
  loadReplay(address, id);
  paintPayHighlight(address);
  $("show").disabled = false;
}

async function showCoin(ref) {
  const card = $("coin-card");
  if (!card) return;
  if (!ref || !ref.coin_id) {
    card.hidden = true;
    card.replaceChildren();
    state.coinInfo = null;
    return;
  }
  card.hidden = false;
  card.replaceChildren();
  const loading = document.createElement("p");
  loading.className = "fine";
  loading.textContent = t("loadingCoin");
  card.append(loading);
  try {
    const data = await api("/api/coin?id=" + encodeURIComponent(ref.coin_id));
    state.coinInfo = data.coin;
    renderCoin();
  } catch (error) {
    card.replaceChildren();
    const p = document.createElement("p");
    p.className = "fine";
    p.textContent = errorText(error);
    card.append(p);
  }
}

function renderCoin() {
  const card = $("coin-card");
  if (!card) return;
  const coin = state.coinInfo;
  if (!coin) return;
  card.hidden = false;
  card.replaceChildren();
  const head = document.createElement("div");
  head.className = "coinhead";
  head.append(logoEl(coin.image, coin.symbol, "logo"));
  const title = document.createElement("div");
  const name = document.createElement("strong");
  name.textContent = coin.name;
  const sym = document.createElement("span");
  sym.className = "muted";
  sym.textContent = " " + coin.symbol;
  title.append(name, sym);
  head.append(title);
  card.append(head);
  const price = document.createElement("p");
  price.className = "coinprice num";
  price.textContent = money(coin.price_usd);
  const pct = formatPct(coin.change_24h);
  if (pct) {
    const span = document.createElement("span");
    span.className = " " + signClass(coin.change_24h);
    span.textContent = " " + pct;
    price.append(span);
  }
  card.append(price);
  const rank = document.createElement("p");
  rank.className = "fine";
  rank.textContent = coin.rank ? fill(t("coinRank"), { rank: formatNum(coin.rank) }) : t("coinNoRank");
  card.append(rank);
  const chain = document.createElement("p");
  chain.className = "fine";
  const eco = (coin.ecosystem || []).join(", ");
  chain.textContent = coin.on_solana
    ? t("coinOnSolana") + (eco ? " · " + eco : "")
    : t("coinNotSolana");
  card.append(chain);
  if (coin.about) {
    const label = document.createElement("p");
    label.className = "k";
    label.textContent = state.lang === "fa" || state.lang === "ar" ? t("aboutEn") : t("about");
    const text = document.createElement("p");
    text.className = "about";
    text.dir = "ltr";
    text.textContent = coin.about;
    card.append(label, text);
  }
  const link = document.createElement("a");
  link.href = "https://www.coingecko.com/en/coins/" + encodeURIComponent(coin.coin_id);
  link.target = "_blank";
  link.rel = "noopener";
  link.textContent = t("openCg");
  card.append(link);
  if (coin.coin_id === "solana") card.append(stakeNote());
}

let inflationPromise = null;

function stakeNote() {
  const d = document.createElement("details");
  d.className = "stakenote";
  const s = document.createElement("summary");
  s.textContent = t("stakeTitle");
  d.append(s);
  for (const k of ["stakeWhat", "stakeRewards", "stakeRisks"]) {
    const p = document.createElement("p");
    p.textContent = t(k);
    d.append(p);
  }
  const num = document.createElement("p");
  num.className = "fine stake-num";
  num.hidden = true;
  d.append(num);
  if (!inflationPromise) inflationPromise = api("/api/staking");
  inflationPromise.then((r) => {
    if (r && r.inflation_pct != null) {
      const [before, after = ""] = t("stakeInflation").split("{pct}");
      const pill = document.createElement("span");
      pill.className = "stake-live";
      pill.title = "Live from Solana RPC (getInflationRate)";
      const dot = document.createElement("i");
      dot.className = "stake-live-dot";
      dot.setAttribute("aria-hidden", "true");
      const value = document.createElement("b");
      value.textContent = r.inflation_pct.toLocaleString(locale());
      pill.append(dot, value);
      num.replaceChildren();
      if (before) num.append(before);
      num.append(pill);
      if (after) num.append(after);
      num.hidden = false;
    }
  }).catch(() => {});
  return d;
}

function renderSummary() {
  const box = $("wallet-summary");
  if (!box) return;
  const bits = [];
  const value = state.value;
  if (value) {
    if (value.total_usd == null) {
      bits.push(t("noTotal"));
    } else {
      const priced = (value.holdings || []).filter((h) => h.priced && h.usd != null);
      const top = priced.slice().sort((x, y) => y.usd - x.usd)[0];
      const pct = top && value.total_usd ? (top.usd / value.total_usd) * 100 : null;
      bits.push(tn("walletSummary", priced.length, {
        amount: money(value.total_usd),
        count: formatNum(priced.length),
        top: top ? top.symbol : t("dash"),
        pct: pct == null ? t("dash") : new Intl.NumberFormat(locale(), { maximumFractionDigits: 0 }).format(pct) + "%",
      }));
    }
  }
  box.textContent = bits.join(" ");
}

function renderValue(data) {
  if (data.total_usd == null) {
    $("worth").textContent = t("dash");
    $("worth").className = "big num";
    $("worth-note").textContent = data.tokens_unavailable ? t("tokensUnavailable") : t("noTotal");
  } else {
    $("worth").textContent = money(data.total_usd);
    $("worth").className = "big num";
    $("worth-note").textContent = worthNote(data);
  }
  renderPshare(data);
  const box = $("holdings");
  box.replaceChildren();
  const rows = data.holdings || [];
  const priced = rows.filter((row) => row.priced);
  const unpriced = rows.filter((row) => !row.priced);
  if (!priced.length && !unpriced.length) {
    const p = document.createElement("p");
    p.className = "fine";
    p.textContent = t("noHoldings");
    box.append(p);
  }
  for (const row of priced) box.append(holdingRow(row, data.total_usd));
  if (unpriced.length) {
    const details = document.createElement("details");
    details.className = "unpriced";
    const summary = document.createElement("summary");
    summary.textContent = fill(t("unpricedGroup"), { count: formatNum(Math.max(Number(data.unpriced_count) || 0, unpriced.length)) });
    details.append(summary);
    for (const row of unpriced) details.append(holdingRow(row, null));
    // The list shows only a few of them; say how many more there are instead of hiding them.
    const unlisted = (Number(data.unpriced_count) || 0) - unpriced.length;
    if (unlisted > 0) {
      const rest = document.createElement("p");
      rest.className = "fine";
      rest.textContent = tn("moreHidden", unlisted, { count: formatNum(unlisted) });
      details.append(rest);
    }
    box.append(details);
  }
  if (data.per_wallets) {
    const head = document.createElement("p");
    head.className = "k";
    head.textContent = t("perWallet");
    box.append(head);
    for (const item of data.per_wallets) {
      const line = document.createElement("div");
      line.className = "holding";
      const left = document.createElement("div");
      left.className = "hmid";
      const label = document.createElement("strong");
      label.textContent = shortAddr(item.address);
      label.title = item.address;
      left.append(label);
      const right = document.createElement("div");
      right.className = "hval num";
      right.textContent = item.total == null ? t("dash") : money(item.total);
      line.append(left, right);
      box.append(line);
    }
  }
  const calc = $("calc-info");
  if (calc) {
    calc.hidden = false;
    $("calc-worth").textContent = t("calcWorth");
  }
  const link = $("explorer");
  if (data.address) {
    link.hidden = false;
    link.href = "https://explorer.solana.com/address/" + encodeURIComponent(data.address);
  } else {
    link.hidden = true;
    link.removeAttribute("href");
  }
  renderSummary();
}

function renderPshare(data) {
  const bar = $("pshare");
  if (!bar) return;
  bar.replaceChildren();
  const total = Number(data.total_usd);
  const priced = (data.holdings || [])
    .filter((holding) => holding.priced && Number(holding.usd) > 0)
    .sort((a, b) => b.usd - a.usd);
  if (!Number.isFinite(total) || total <= 0 || priced.length < 2) {
    bar.hidden = true;
    return;
  }
  const colors = ["var(--brass)", "#4db6ac", "#7e8ce0", "#d98a4a", "#9c6bd6", "#9bb06e"];
  priced.slice(0, 6).forEach((holding, index) => {
    const seg = document.createElement("span");
    seg.style.width = ((holding.usd / total) * 100).toFixed(2) + "%";
    seg.style.background = colors[index % colors.length];
    seg.title = holding.symbol + " · " + Math.round((holding.usd / total) * 100) + "%";
    bar.append(seg);
  });
  const rest = priced.slice(6).reduce((sum, holding) => sum + holding.usd, 0);
  if (rest > 0) {
    const seg = document.createElement("span");
    seg.style.width = ((rest / total) * 100).toFixed(2) + "%";
    seg.style.background = "var(--line)";
    bar.append(seg);
  }
  bar.hidden = false;
}

function holdingRow(row, total) {
  const line = document.createElement("div");
  line.className = "holding";
  if (row.coin_id) line.dataset.coin = row.coin_id;
  const mintLabel = !row.name || row.name === row.symbol || String(row.symbol || "").includes("…");
  const unknown = !row.priced && mintLabel;
  line.append(logoEl(row.image, unknown ? "?" : row.symbol, "logo coinlogo"));
  const mid = document.createElement("div");
  mid.className = "hmid";
  const symbol = document.createElement("strong");
  symbol.textContent = unknown ? t("unknownToken") : row.symbol || t("dash");
  const sub = document.createElement("small");
  const parts = [formatQty(row.amount)];
  if (unknown && row.mint) parts.push(shortAddr(row.mint));
  else if (row.name && row.name !== row.symbol) parts.push(row.name);
  sub.textContent = parts.filter(Boolean).join(" · ");
  mid.append(symbol, sub);
  line.append(mid);
  const right = document.createElement("div");
  right.className = "hval";
  const usd = document.createElement("b");
  usd.className = "num";
  usd.textContent = row.priced ? money(row.usd) : t("dash");
  right.append(usd);
  if (row.priced && total > 0) {
    const pct = document.createElement("small");
    pct.textContent =
      new Intl.NumberFormat(locale(), { maximumFractionDigits: 0 }).format((row.usd / total) * 100) + "%";
    right.append(pct);
  }
  line.append(right);
  if (row.coin_id || row.mint) {
    const more = document.createElement("button");
    more.type = "button";
    more.className = "asset-more";
    more.textContent = "⋯";
    more.setAttribute("aria-label", t("assetActions"));
    const key = row.coin_id || row.mint;
    more.addEventListener("click", (event) => {
      event.stopPropagation();
      if (assetOpenKey === key) {
        closeAssetMenu();
        return;
      }
      openAssetMenu(row, more);
    });
    line.append(more);
  }
  return line;
}

function cryptoNum(value, max = 6) {
  const number = Number(value);
  if (!Number.isFinite(number)) return "—";
  return new Intl.NumberFormat("en-US", { maximumFractionDigits: max }).format(number);
}

function usdNum(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return "—";
  const max = Math.abs(number) > 0 && Math.abs(number) < 1 ? 4 : 2;
  return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: max }).format(number);
}

function activityTime(seconds) {
  if (!seconds) return "";
  try {
    const tag = state.lang === "fa" ? "fa-IR-u-nu-latn" : "en-US";
    return new Intl.DateTimeFormat(tag, { dateStyle: "short", timeStyle: "short" }).format(new Date(seconds * 1000));
  } catch {
    return "";
  }
}

function signedAmount(value, symbol) {
  const number = Number(value);
  if (!Number.isFinite(number) || number === 0) return "";
  return (number < 0 ? "−" : "+") + cryptoNum(Math.abs(number)) + " " + symbol;
}

async function copyText(text) {
  if (!text) return false;
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    /* fall through to the textarea method */
  }
  try {
    const area = document.createElement("textarea");
    area.value = text;
    area.style.position = "fixed";
    area.style.opacity = "0";
    document.body.append(area);
    area.select();
    const ok = document.execCommand("copy");
    area.remove();
    return ok;
  } catch {
    return false;
  }
}

let assetOpenKey = "";

function buildAssetMenu(row) {
  const menu = document.createElement("div");
  menu.className = "asset-menu";
  const coinId = row.coin_id || "";
  if (coinId || row.mint || row.pool) {
    const whatif = document.createElement("button");
    whatif.type = "button";
    whatif.className = "asset-mi primary";
    whatif.textContent = t("assetWhatIf");
    whatif.addEventListener("click", () => {
      closeAssetMenu();
      setTab("what");
      useToken(
        {
          coin_id: coinId,
          symbol: row.symbol,
          name: row.name,
          image: row.image,
          mint: row.mint,
          pool: row.pool,
        },
        true,
      );
    });
    menu.append(whatif);
  }
  if (row.mint || coinId || String(row.symbol || "").toUpperCase() === "SOL") {
    const check = document.createElement("button");
    check.type = "button";
    check.className = "asset-mi";
    check.textContent = t("tokCheck");
    check.addEventListener("click", () => {
      closeAssetMenu();
      openTokenCheck(row);
    });
    menu.append(check);
  }
  if (coinId) {
    const fav = document.createElement("button");
    fav.type = "button";
    fav.className = "asset-mi";
    if (state.favs.includes(coinId)) {
      fav.textContent = t("assetUnfav");
      fav.addEventListener("click", () => {
        state.favs = state.favs.filter((x) => x !== coinId);
        saveFavs();
        loadFavs();
        closeAssetMenu();
      });
    } else {
      fav.textContent = t("assetFav");
      fav.addEventListener("click", () => {
        if (state.favs.length >= 10) {
          fav.textContent = t("assetFavFull");
          fav.disabled = true;
          return;
        }
        state.favs.push(coinId);
        saveFavs();
        loadFavs();
        fav.textContent = t("assetFavOn");
        fav.disabled = true;
      });
    }
    menu.append(fav);
  } else if (row.mint) {
    const fav = document.createElement("button");
    fav.type = "button";
    fav.className = "asset-mi";
    fav.textContent = t("assetFav");
    fav.addEventListener("click", async () => {
      if (state.favs.length >= 10) {
        fav.textContent = t("assetFavFull");
        fav.disabled = true;
        return;
      }
      fav.disabled = true;
      try {
        const data = await api("/api/search?q=" + encodeURIComponent(row.mint));
        const coin = (data.coins || [])[0];
        if (!coin || !coin.coin_id) {
          fav.textContent = t("notAvailable");
          return;
        }
        if (state.favs.includes(coin.coin_id)) {
          fav.textContent = t("assetFavOn");
          return;
        }
        state.favs.push(coin.coin_id);
        saveFavs();
        loadFavs();
        fav.textContent = t("assetFavOn");
      } catch {
        fav.textContent = t("notAvailable");
      }
    });
    menu.append(fav);
  }
  if (row.mint) {
    const copy = document.createElement("button");
    copy.type = "button";
    copy.className = "asset-mi";
    copy.textContent = t("assetCopyMint");
    copy.addEventListener("click", async () => {
      const ok = await copyText(row.mint);
      if (!ok) return;
      copy.textContent = t("assetCopied");
      window.setTimeout(() => {
        copy.textContent = t("assetCopyMint");
      }, 1200);
    });
    menu.append(copy);
  }
  if (coinId) {
    const link = document.createElement("a");
    link.className = "asset-mi";
    link.href = "https://www.coingecko.com/en/coins/" + encodeURIComponent(coinId);
    link.target = "_blank";
    link.rel = "noopener";
    link.textContent = t("assetCg");
    link.addEventListener("click", () => closeAssetMenu());
    menu.append(link);
  } else if (row.pool) {
    const link = document.createElement("a");
    link.className = "asset-mi";
    link.href = "https://www.geckoterminal.com/solana/pools/" + encodeURIComponent(row.pool);
    link.target = "_blank";
    link.rel = "noopener";
    link.textContent = t("assetGt");
    link.addEventListener("click", () => closeAssetMenu());
    menu.append(link);
  }
  return menu;
}

function openFloatingAssetMenu(row, anchor) {
  closeAssetMenu();
  const menu = buildAssetMenu(row);
  menu.classList.add("floating");
  menu.addEventListener("click", (event) => event.stopPropagation());
  document.body.append(menu);
  const rect = anchor.getBoundingClientRect();
  const width = menu.offsetWidth || 210;
  const height = menu.offsetHeight || 150;
  const left = Math.min(Math.max(8, rect.left), window.innerWidth - width - 8);
  let top = rect.bottom + 6;
  if (top + height > window.innerHeight - 8) top = Math.max(8, rect.top - height - 6);
  menu.style.left = left + "px";
  menu.style.top = top + "px";
  assetOpenKey = row.coin_id || row.mint || row.pool || "ticker";
}

function openAssetMenu(row, anchor) {
  // Floating, like the ticker menus: a menu inside the scrolling list is cut off at its edge.
  openFloatingAssetMenu(row, anchor);
}

function closeAssetMenu() {
  document.querySelectorAll(".asset-menu").forEach((menu) => menu.remove());
  assetOpenKey = "";
}

function detailRow(label, value, ltr = true, cls = "") {
  const row = document.createElement("div");
  row.className = "tx-d-row";
  const key = document.createElement("span");
  key.className = "k";
  key.textContent = label;
  const val = document.createElement("b");
  val.textContent = value;
  if (ltr) val.dir = "ltr";
  if (cls) val.className = cls;
  row.append(key, val);
  return row;
}

async function openTokenCheck(row) {
  const pop = $("tx-pop");
  if (!pop) return;
  const title = $("tx-title");
  const box = $("tx-detail");
  title.dir = state.lang === "fa" || state.lang === "ar" ? "rtl" : "ltr";
  title.textContent = t("tokCheck") + (row.symbol ? " · " + String(row.symbol).toUpperCase() : "");
  box.replaceChildren(detailRow(t("tokLoading"), "…", false));
  pop.hidden = false;
  let data = null;
  const isSol = !row.mint && String(row.symbol || "").toUpperCase() === "SOL";
  let qs;
  if (row.mint) {
    qs =
      "/api/tokencheck?mint=" +
      encodeURIComponent(row.mint) +
      (row.pool ? "&pool=" + encodeURIComponent(row.pool) : "");
  } else if (isSol) {
    qs = "/api/tokencheck?native=1";
  } else {
    qs = "/api/tokencheck?coin=" + encodeURIComponent(row.coin_id || "");
  }
  try {
    data = await api(qs);
  } catch {
    data = null;
  }
  box.replaceChildren();
  if (!data || !data.ok) {
    box.append(detailRow(t("tokUnavailable"), "", false));
  } else if (data.native) {
    box.append(detailRow(t("tokSupply"), data.supply != null ? cryptoNum(data.supply, 0) + " SOL" : t("dash")));
  } else if (data.offchain) {
    box.append(
      detailRow(
        t("tokSupply"),
        data.supply != null ? cryptoNum(data.supply, 0) + (data.symbol ? " " + data.symbol : "") : t("dash"),
      ),
    );
  } else {
    const dash = t("dash");
    const age = data.pool_age_days != null ? tn("tokDays", data.pool_age_days, { n: formatNum(data.pool_age_days) }) : dash;
    box.append(detailRow(t("tokAge"), age, false));
    box.append(detailRow(t("tokLiquidity"), data.liquidity != null ? usdNum(data.liquidity) : dash));
    box.append(detailRow(t("tokVol24"), data.volume_24h != null ? usdNum(data.volume_24h) : dash));
    if (data.supply != null) {
      box.append(detailRow(t("tokSupply"), cryptoNum(data.supply, 0) + (data.symbol ? " " + data.symbol : "")));
    }
    const authority = (value) => (!data.mint_checked ? t("tokUnknown") : value ? t("tokActive") : t("tokRenounced"));
    box.append(detailRow(t("tokMint"), authority(data.mint_authority), false));
    box.append(detailRow(t("tokFreeze"), authority(data.freeze_authority), false));
  }
  const note = document.createElement("p");
  note.className = "tx-d-note";
  let noteText = t("tokNote");
  if (data && data.native) noteText = t("tokNativeNote");
  else if (data && data.offchain) {
    noteText = fill(t("tokOtherNote"), { name: data.name || data.symbol || "" });
  }
  note.textContent = noteText;
  box.append(note);
}

function openTxDetail(row, type) {
  const pop = $("tx-pop");
  if (!pop) return;
  const kind = type || row.type || "transfer";
  const title = $("tx-title");
  const box = $("tx-detail");
  box.replaceChildren();
  if (kind === "swap") {
    title.dir = "ltr";
    title.textContent = ((row.from && row.from.symbol) || "?") + " → " + ((row.to && row.to.symbol) || "?");
    box.append(
      detailRow(
        t("txOut"),
        "− " + cryptoNum(row.from && row.from.amount) + " " + ((row.from && row.from.symbol) || "?"),
        true,
        "tx-out-value",
      ),
    );
    box.append(
      detailRow(
        t("txIn"),
        "+ " + cryptoNum(row.to && row.to.amount) + " " + ((row.to && row.to.symbol) || "?"),
        true,
        "tx-in-value",
      ),
    );
    if (row.usd != null) box.append(detailRow(t("txValue"), usdNum(row.usd)));
    if (row.time) box.append(detailRow(t("txDate"), activityTime(row.time)));
    if (row.dex) {
      box.append(detailRow(t("txDex"), row.dex + (row.pool ? " · " + shortAddr(row.pool) : "")));
    }
  } else if (kind === "failed") {
    title.dir = state.lang === "fa" || state.lang === "ar" ? "rtl" : "ltr";
    title.textContent = t("txFailed");
    box.append(detailRow(t("txStatus"), t("txFailed")));
    if (row.time) box.append(detailRow(t("txDate"), activityTime(row.time)));
  } else {
    title.dir = state.lang === "fa" || state.lang === "ar" ? "rtl" : "ltr";
    title.textContent = t("txTransfer");
    for (const change of row.changes || []) {
      const outgoing = Number(change.amount) < 0;
      box.append(
        detailRow(
          outgoing ? t("txOut") : t("txIn"),
          signedAmount(change.amount, change.symbol),
          true,
          outgoing ? "tx-out-value" : "tx-in-value",
        ),
      );
    }
    if (!(row.changes || []).length) box.append(detailRow(t("txStatus"), t("txNoChange")));
    if (row.time) box.append(detailRow(t("txDate"), activityTime(row.time)));
  }
  if (row.signature) {
    const hash = document.createElement("p");
    hash.className = "tx-d-hash";
    hash.dir = "ltr";
    hash.textContent = row.signature;
    box.append(hash);
    const link = document.createElement("a");
    link.className = "tx-d-link";
    link.href = "https://explorer.solana.com/tx/" + encodeURIComponent(row.signature);
    link.target = "_blank";
    link.rel = "noopener";
    link.textContent = t("viewExplorer");
    box.append(link);
  }
  pop.hidden = false;
}

function closeTxDetail() {
  const pop = $("tx-pop");
  if (pop) pop.hidden = true;
}

function activityChanges(changes) {
  const wrap = document.createElement("span");
  wrap.className = "txsummary";
  wrap.dir = "ltr";
  (changes || []).forEach((change, index) => {
    if (index) wrap.append(" · ");
    const leg = document.createElement("span");
    leg.className = "txleg " + (Number(change.amount) < 0 ? "out" : "in");
    leg.textContent = signedAmount(change.amount, change.symbol);
    wrap.append(leg);
  });
  return wrap;
}

function renderTxs(data) {
  const box = $("txs");
  if (!box) return;
  box.replaceChildren();
  const rows = (data && data.rows) || [];
  if (!rows.length) {
    const p = document.createElement("p");
    p.className = "fine";
    p.textContent = data && data.kind === "trades" ? t("txNoSwaps") : t("txNone");
    box.append(p);
    return;
  }
  for (const row of rows) {
    const kind = row.type || (data.kind === "trades" ? "swap" : "transfer");
    const line = document.createElement("div");
    line.className = "txrow";
    line.tabIndex = 0;
    line.setAttribute("role", "button");
    let head;
    if (kind === "swap") {
      head = document.createElement("span");
      head.className = "txpair";
      head.dir = "ltr";
      const out = document.createElement("span");
      out.className = "txleg out";
      out.textContent = "↑ " + cryptoNum(row.from && row.from.amount) + " " + ((row.from && row.from.symbol) || "?");
      const arrow = document.createElement("span");
      arrow.className = "txarrow";
      arrow.textContent = "→";
      const inn = document.createElement("span");
      inn.className = "txleg in";
      inn.textContent = "↓ " + cryptoNum(row.to && row.to.amount) + " " + ((row.to && row.to.symbol) || "?");
      head.append(out, arrow, inn);
    } else if (kind === "failed") {
      head = document.createElement("span");
      head.className = "txsummary";
      head.textContent = t("txFailed");
    } else {
      head = activityChanges(row.changes);
      if (!head.textContent) head.textContent = t("txNoChange");
    }
    line.append(head);
    const meta = document.createElement("span");
    meta.className = "txmeta";
    const value =
      kind === "swap" && row.usd != null ? "≈ " + usdNum(row.usd) : row.memo ? String(row.memo).slice(0, 40) : "";
    meta.textContent = [activityTime(row.time), value].filter(Boolean).join(" · ");
    line.append(meta);
    if (row.signature) {
      const hash = document.createElement("span");
      hash.className = "txhash";
      hash.dir = "ltr";
      hash.textContent = shortAddr(row.signature);
      line.append(hash);
    }
    if (state.pay.highlight && row.signature && row.signature === state.pay.highlight.signature) {
      line.classList.add("paytx");
    }
    line.addEventListener("click", () => openTxDetail(row, kind));
    line.addEventListener("keydown", (event) => {
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        openTxDetail(row, kind);
      }
    });
    box.append(line);
  }
}

async function loadTxs(address, id, quiet = false) {
  const box = $("txs");
  if (!box) return;
  if (!quiet) {
    const loading = document.createElement("p");
    loading.className = "fine";
    loading.textContent = t("txLoading");
    box.replaceChildren(loading);
  }
  try {
    const data = await api(`/api/txs?address=${encodeURIComponent(address)}&limit=6`);
    if (id !== state.req) return;
    renderTxs(data);
  } catch (error) {
    if (quiet || id !== state.req) return;
    const p = document.createElement("p");
    p.className = "fine";
    p.textContent = errorText(error);
    box.replaceChildren(p);
  }
}

function shortDate(seconds) {
  if (!seconds) return "";
  try {
    const when = new Date(Number(seconds) * 1000);
    const options = { month: "short", day: "numeric" };
    if (when.getFullYear() !== new Date().getFullYear()) options.year = "numeric";
    return new Intl.DateTimeFormat(state.lang === "fa" ? "fa-IR-u-nu-latn" : "en-US", options).format(when);
  } catch {
    return "";
  }
}

function replayTile(label, value, pct, at) {
  const tile = document.createElement("div");
  const key = document.createElement("span");
  key.textContent = label;
  const val = document.createElement("b");
  val.className = "num";
  val.textContent = value;
  tile.append(key, val);
  if (pct != null) {
    const small = document.createElement("small");
    small.className = signClass(pct);
    small.textContent = isoAmount(formatPct(pct));
    tile.append(small);
  } else if (at) {
    const small = document.createElement("small");
    small.textContent = shortDate(at);
    tile.append(small);
  }
  return tile;
}

function renderPnl(pnl) {
  const strip = $("pnl-strip");
  if (!strip) return;
  const realized = pnl && pnl.realized_usd != null ? Number(pnl.realized_usd) : null;
  const unrealized = pnl && pnl.unrealized_usd != null ? Number(pnl.unrealized_usd) : null;
  const show = (realized != null && Number.isFinite(realized)) || (unrealized != null && Number.isFinite(unrealized));
  strip.hidden = !show;
  if (!show) return;
  const paint = (id, value) => {
    const el = $(id);
    el.hidden = value == null || !Number.isFinite(value);
    if (el.hidden) {
      el.textContent = "";
      el.className = "num";
      return;
    }
    el.textContent = (value > 0 ? "+" : "") + usdNum(value);
    el.className = "num " + signClass(value);
  };
  paint("pnl-realized", realized);
  paint("pnl-unrealized", unrealized);
}

function renderReplay(data) {
  const section = $("replay-section");
  const box = $("replay-cards");
  if (!section || !box) return;
  renderPnl(data && data.pnl);
  const cards = (data && data.cards) || [];
  const unlisted = (data && data.unlisted) || { count: 0, items: [] };
  box.replaceChildren();
  section.hidden = false;
  const loading = $("replay-loading");
  if (loading) loading.hidden = true;
  if ($("replay-error")) $("replay-error").hidden = true;
  $("replay-empty").hidden = cards.length > 0 || unlisted.count > 0;
  for (const card of cards) {
    const item = document.createElement("article");
    item.className = "rcard";
    const head = document.createElement("div");
    head.className = "rhead";
    if (card.image) {
      const logo = document.createElement("img");
      logo.className = "rlogo";
      logo.src = logoSrc(card.image);
      logo.alt = "";
      logo.loading = "lazy";
      head.append(logo);
    }
    const sym = document.createElement("b");
    sym.textContent = card.symbol || "?";
    const when = document.createElement("span");
    when.className = "rdate";
    when.textContent = shortDate(card.time);
    head.append(sym, when);
    item.append(head);

    const line = document.createElement("p");
    line.className = "rline";
    line.textContent = fill(t("replaySpent"), {
      usd: usdNum(card.usd),
      qty: formatQty(card.qty),
      symbol: card.symbol || "",
    });
    item.append(line);

    if (card.status === "ok") {
      const grid = document.createElement("div");
      grid.className = "rgrid";
      grid.append(replayTile(t("replayNow"), usdNum(card.value_now), card.pct));
      if (card.best) grid.append(replayTile(t("replayBest"), usdNum(card.best.value), null, card.best.at));
      if (card.worst) grid.append(replayTile(t("replayWorst"), usdNum(card.worst.value), null, card.worst.at));
      item.append(grid);
    } else {
      const note = document.createElement("p");
      note.className = "fine";
      note.textContent = card.status === "unknown_token" ? t("replayUnknown") : t("replayNoPrice");
      item.append(note);
    }
    box.append(item);
  }
  if (unlisted.count > 0) {
    const details = document.createElement("details");
    details.className = "runlisted";
    const summary = document.createElement("summary");
    summary.textContent = tn("replayUnlisted", unlisted.count, { count: formatNum(unlisted.count) });
    details.append(summary);
    const list = document.createElement("ul");
    list.className = "runlisted-list";
    for (const item of unlisted.items || []) {
      const li = document.createElement("li");
      const sym = document.createElement("b");
      sym.textContent = item.symbol || (item.mint ? item.mint.slice(0, 4) + "…" : "?");
      const meta = document.createElement("small");
      meta.textContent = shortDate(item.time) + " · " + formatQty(item.qty);
      li.append(sym, meta);
      list.append(li);
    }
    details.append(list);
    box.append(details);
  }
}

// A wallet with thousands of tokens can take a long time to read. Say so after a while, and stop
// waiting at a hard limit with a clear message, so the section never looks stuck on "Working…".
const REPLAY_SLOW_MS = 15000;
const REPLAY_TIMEOUT_MS = 150000;

async function loadReplay(address, id) {
  const section = $("replay-section");
  if (!section) return;
  section.hidden = false;
  renderPnl(null);
  $("replay-empty").hidden = true;
  const failed = $("replay-error");
  if (failed) failed.hidden = true;
  const loading = $("replay-loading");
  if (loading) {
    loading.textContent = t("working");
    loading.hidden = false;
  }
  $("replay-cards").replaceChildren();
  const controller = new AbortController();
  const slowTimer = window.setTimeout(() => {
    if (id === state.req && loading && !loading.hidden) loading.textContent = t("replaySlow");
  }, REPLAY_SLOW_MS);
  const giveUpTimer = window.setTimeout(() => controller.abort(), REPLAY_TIMEOUT_MS);
  try {
    const data = await api(`/api/wallet-replay?address=${encodeURIComponent(address)}`, { signal: controller.signal });
    if (id !== state.req) return;
    renderReplay(data);
  } catch {
    if (id !== state.req) return;
    if (loading) loading.hidden = true;
    if (failed) failed.hidden = false;
    else section.hidden = true;
  } finally {
    window.clearTimeout(slowTimer);
    window.clearTimeout(giveUpTimer);
  }
}

function refreshWalletActivity() {
  if (document.hidden) return;
  if (state.tab !== "wallet") return;
  if (!state.value || !state.walletView || state.walletView === "all") return;
  loadTxs(state.walletView, state.req, true);
}

setInterval(refreshWalletActivity, 60000);

function worthNote(data) {
  if (data.total_usd == null) {
    return data.tokens_unavailable ? t("tokensUnavailable") : t("noTotal");
  }
  const bits = [];
  if (data.per_wallets) bits.push(tn("walletsCount", data.per_wallets.length, { count: formatNum(data.per_wallets.length) }));
  bits.push(fill(t("worthAtLeast"), { amount: money(data.total_usd) }));
  if (data.unpriced_count) bits.push(fill(t("unpricedShort"), { count: formatNum(data.unpriced_count) }));
  if (data.hidden_count) bits.push(tn("moreHidden", data.hidden_count, { count: formatNum(data.hidden_count) }));
  if (data.tokens_unavailable) bits.push(t("tokensUnavailable"));
  return bits.join(" · ");
}

function setWalletStatLabels(cg) {
  const monthLabel = $("month-label");
  const earlyLabel = $("early-label");
  if (monthLabel) monthLabel.textContent = cg ? t("realizedCg") : t("last30");
  if (earlyLabel) earlyLabel.textContent = cg ? t("stillHolding") : t("further");
}

function paintAnswer(text, kind, source) {
  state.answer = { text, kind, source: source === undefined ? null : source };
  $("answer").textContent = text;
  const box = $("answer-box");
  const waiting = kind === "wait";
  if (box) box.classList.toggle("is-loading", waiting);
  // While a new answer is in flight, keep the previous numbers in place and
  // dim them: clearing them first makes the card jump.
  if (waiting) return;
  const dim = $("answer-dim");
  if (dim) dim.hidden = !(kind === "answer" && source && (source.type === "dream" || source.type === "compare"));
  renderNums(source);
  const share = $("share-answer");
  if (share) share.hidden = !(text && kind === "answer" && source);
}

function wrapCanvasText(ctx, text, maxWidth) {
  const words = String(text || "").split(/\s+/).filter(Boolean);
  const lines = [];
  let line = "";
  for (const word of words) {
    const test = line ? line + " " + word : word;
    if (line && ctx.measureText(test).width > maxWidth) {
      lines.push(line);
      line = word;
    } else {
      line = test;
    }
  }
  if (line) lines.push(line);
  return lines;
}

// The image the card can post: the answer, its four windows, and the attribution.
let shareResetTimer = 0;
// Brief feedback on the Share button itself: "Image saved" or an error, then back to normal.
function flashShareButton(key, ms) {
  const button = $("share-answer");
  if (!button) return;
  window.clearTimeout(shareResetTimer);
  button.textContent = t(key);
  shareResetTimer = window.setTimeout(() => {
    button.textContent = t("shareImage");
  }, ms);
}

async function shareAnswer() {
  if (!state.answer || !state.answer.text) return;
  try {
    const blob = await renderShareImage(state.answer);
    if (!blob) throw new Error("no image");
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = "solglance-what-if.png";
    document.body.append(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 5000);
    flashShareButton("shareSaved", 2500);
  } catch {
    flashShareButton("shareFailed", 4000);
  }
}

async function renderShareImage(answer) {
  try {
    await document.fonts.ready;
  } catch {
    /* draw with whatever font is ready */
  }
  const W = 1080;
  const H = 1350;
  const canvas = document.createElement("canvas");
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext("2d");
  const rtl = document.documentElement.dir === "rtl";
  const align = rtl ? "right" : "left";
  const X = rtl ? W - 90 : 90;
  const font = (size, weight) => `${weight} ${size}px Vazirmatn, "Segoe UI", system-ui, sans-serif`;
  ctx.direction = rtl ? "rtl" : "ltr";
  ctx.textAlign = align;
  ctx.textBaseline = "alphabetic";

  const bg = ctx.createLinearGradient(0, 0, 0, H);
  bg.addColorStop(0, "#0d1526");
  bg.addColorStop(1, "#070c16");
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = "#d4af5f";
  ctx.fillRect(rtl ? W - 150 : 90, 112, 60, 5);

  ctx.fillStyle = "#eef3fb";
  ctx.font = font(46, 700);
  ctx.fillText("SolGlance", X, 100);
  ctx.fillStyle = "#d4af5f";
  ctx.font = font(26, 600);
  ctx.fillText(t("modeDream"), X, 190);

  ctx.fillStyle = "#eef3fb";
  ctx.font = font(42, 600);
  let y = 290;
  for (const line of wrapCanvasText(ctx, answer.text, W - 180)) {
    ctx.fillText(line, X, y);
    y += 58;
  }

  const data = (answer.source && answer.source.data) || {};
  const windows = Array.isArray(data.windows)
    ? data.windows
        .filter((row) => row.key !== "custom" && row.status === "ok" && row.value_now != null)
        .slice(0, 4)
    : [];
  if (windows.length) {
    const gap = 26;
    const tileW = (W - 180 - gap) / 2;
    const tileH = 150;
    const top = Math.max(y + 46, 520);
    windows.forEach((row, index) => {
      const col = index % 2;
      const band = Math.floor(index / 2);
      const tx = rtl ? W - 90 - tileW - col * (tileW + gap) : 90 + col * (tileW + gap);
      const ty = top + band * (tileH + gap);
      ctx.beginPath();
      ctx.roundRect(tx, ty, tileW, tileH, 22);
      ctx.fillStyle = "rgba(255,255,255,.05)";
      ctx.fill();
      ctx.strokeStyle = "rgba(255,255,255,.10)";
      ctx.lineWidth = 1.5;
      ctx.stroke();
      const inner = rtl ? tx + tileW - 28 : tx + 28;
      ctx.textAlign = align;
      ctx.fillStyle = "#9aa6b8";
      ctx.font = font(23, 500);
      ctx.fillText(row.key === "custom" ? showDate(row.date) : t("win_" + row.key), inner, ty + 48);
      ctx.fillStyle = "#eef3fb";
      ctx.font = font(38, 700);
      ctx.fillText(isoAmount(money(row.value_now)), inner, ty + 100);
      ctx.fillStyle = signClass(row.pct) === "up" ? "#3ecf8e" : signClass(row.pct) === "down" ? "#e06c75" : "#c9d3e2";
      ctx.font = font(25, 600);
      ctx.fillText(isoAmount(formatPct(row.pct)), inner, ty + 133);
      ctx.textAlign = align;
    });
  } else {
    ctx.fillStyle = "#c9d3e2";
    ctx.font = font(30, 500);
    for (const line of document.querySelectorAll("#answer-nums .numline")) {
      y += 44;
      for (const part of wrapCanvasText(ctx, line.textContent, W - 180)) {
        ctx.fillText(part, X, y);
        y += 42;
      }
    }
  }

  ctx.textAlign = align;
  ctx.fillStyle = "#8b96a8";
  ctx.font = font(24, 500);
  let fy = H - 150;
  for (const line of wrapCanvasText(ctx, t("pastNote"), W - 180)) {
    ctx.fillText(line, X, fy);
    fy += 36;
  }

  return new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
}

function renderNums(source) {
  if (source && source.type === "dream") {
    renderDream(source.data);
    return;
  }
  const box = $("answer-nums");
  if (!box) return;
  box.replaceChildren();
  if (!source || source.type !== "compare") return;
  const data = source.data || {};
  for (const leg of [data.a, data.b]) {
    if (!leg) continue;
    const line = document.createElement("p");
    line.className = "numline";
    if (leg.status === "ok" && leg.value_now != null && leg.price_then != null) {
      const pct = leg.price_now != null ? (leg.price_now / leg.price_then - 1) * 100 : null;
      line.textContent = fill(t("numsLine"), {
        sym: leg.symbol,
        then: isoAmount(money(leg.price_then)),
        date: showDate(data.date),
        now: isoAmount(money(leg.price_now != null ? leg.price_now : leg.price_then)),
        pct: isoAmount(formatPct(pct)),
      });
    } else if (leg.status === "no_price_then" || leg.status === "missing" || leg.status === "not_listed" || leg.status === "pool_missing") {
      line.textContent = fill(t("numsMissing"), { sym: leg.symbol, date: showDate(data.date) });
    } else {
      continue;
    }
    box.append(line);
  }
}

function refreshAnswer() {
  const source = state.answer && state.answer.source;
  if (!state.answer || !source) {
    $("answer").textContent = state.answer ? state.answer.text : t("resultWait");
    return;
  }
  if (source.type === "compare") state.answer.text = compareSentence(source.data);
  else if (source.type === "mcap") state.answer.text = mcapSentence(source.data);
  else if (source.type === "dream") state.answer.text = dreamSentence(source.data, source.pick);
  else if (source.type === "error") state.answer.text = errorText(source.error);
  else if (source.type === "key") state.answer.text = t(source.key);
  $("answer").textContent = state.answer.text;
  renderNums(source);
}

function legPayload(coin) {
  return {
    coin_id: coin.coin_id,
    symbol: coin.symbol,
    name: coin.name,
    pool: coin.pool,
    mint: coin.mint,
  };
}

async function runSwap() {
  const usd = $("swap-usd").value.trim();
  const a = state.swap.a;
  const b = state.swap.b;
  if (!a || !b) {
    paintAnswer(t("needCoins"), "warn", { type: "key", key: "needCoins" });
    return;
  }
  if (sameCoin(a, b)) {
    paintAnswer(t("sameCoin"), "warn", { type: "key", key: "sameCoin" });
    return;
  }
  paintAnswer(t("working"), "wait", { type: "key", key: "working" });
  try {
    const data = await api("/api/compare", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ usd, date: toISO(state.swap.date), a: legPayload(a), b: legPayload(b) }),
    });
    paintAnswer(compareSentence(data), "answer", { type: "compare", data });
  } catch (error) {
    paintAnswer(errorText(error), "warn", { type: "error", error });
  }
}

function compareSentence(data) {
  const a = data.a || {};
  const b = data.b || {};
  const date = showDate(data.date);
  const usd = isoAmount(money(data.usd));
  if (a.status === "future" || b.status === "future") return t("futureDate");
  if (a.status === "out_of_range" && b.status === "out_of_range") {
    return fill(t("compareRangeBoth"), { date, a: a.symbol || a.name, b: b.symbol || b.name });
  }
  if (a.status === "out_of_range" || b.status === "out_of_range") {
    const name = a.status === "out_of_range" ? a.name || a.symbol : b.name || b.symbol;
    return fill(t("compareRange"), { date, name });
  }
  const ready = (leg) => leg.status === "ok" && leg.value_now != null;
  if (ready(a) && ready(b)) {
    if (Math.abs(a.value_now - b.value_now) <= Math.max(0.01, Math.abs(a.value_now) * 0.005)) {
      return fill(t("compareTie"), { usd, date, a: a.symbol, b: b.symbol, av: isoAmount(money(a.value_now)) });
    }
    const ahead = a.value_now >= b.value_now ? a : b;
    return fill(t("compareBoth"), {
      usd,
      date,
      a: a.symbol,
      b: b.symbol,
      av: isoAmount(money(a.value_now)),
      bv: isoAmount(money(b.value_now)),
      ahead: ahead.symbol,
      diff: isoAmount(money(Math.abs(a.value_now - b.value_now))),
    });
  }
  if (ready(a) || ready(b)) {
    const good = ready(a) ? a : b;
    const bad = ready(a) ? b : a;
    const key = bad.status === "pool_missing" ? "comparePoolMissing" : bad.status === "no_price_now" ? "compareNoNow" : "compareOneMissing";
    if (bad.status === "no_price_now" && good.status !== "ok") return fill(t("compareNoNow"), { name: bad.name || bad.symbol });
    if (key === "compareNoNow") return fill(t("compareNoNow"), { name: bad.name || bad.symbol });
    return fill(t(key), {
      missing: bad.symbol || bad.name,
      name: bad.name || bad.symbol,
      date,
      ok: good.symbol,
      val: isoAmount(money(good.value_now)),
      usd,
    });
  }
  if (a.status === "pool_missing" || b.status === "pool_missing") return fill(t("compareBothPool"), { date });
  if (a.status === "no_price_now" || b.status === "no_price_now") {
    return fill(t("compareNoNow"), { name: (a.status === "no_price_now" ? a : b).name || "" });
  }
  return fill(t("compareBothMissing"), { date, usd });
}

async function runSize() {
  const usd = $("size-usd").value.trim();
  const hold = state.size.hold;
  const target = state.size.target;
  if (!hold || !target) {
    paintAnswer(t("needCoins"), "warn", { type: "key", key: "needCoins" });
    return;
  }
  if (sameCoin(hold, target)) {
    paintAnswer(t("sameCoin"), "warn", { type: "key", key: "sameCoin" });
    return;
  }
  paintAnswer(t("working"), "wait", { type: "key", key: "working" });
  try {
    const data = await api("/api/mcap", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ usd, hold: legPayload(hold), target: legPayload(target) }),
    });
    paintAnswer(mcapSentence(data), "answer", { type: "mcap", data });
  } catch (error) {
    paintAnswer(errorText(error), "warn", { type: "error", error });
  }
}

function mcapSentence(data) {
  if (data.status === "missing_mcap") return fill(t("mcapMissing"), { name: data.missing_name });
  const vars = {
    hold: data.hold.symbol,
    target: data.target.symbol,
    mcap: isoAmount(money(data.target.market_cap)),
    usd: isoAmount(money(data.usd)),
    future: isoAmount(money(data.future_usd)),
    mult: isoAmount(formatMultiple(data.multiple)),
  };
  return fill(data.status === "down" ? t("mcapDown") : t("mcapOk"), vars);
}

const ADDRESS_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

function bindSearch(input, menu, assign) {
  const combo = input.closest(".combo");
  let timer = 0;
  let seq = 0;
  let lastQuery = "";
  let lastCoins = null;

  function pick(coin) {
    input.value = coin.symbol;
    const ref = coinRef(coin);
    assign(ref);
    setComboLogo(combo, coin.image, coin.symbol);
    menu.hidden = true;
    showCoin(ref);
  }

  function autoPick() {
    const text = input.value.trim();
    if (!text || !lastCoins || lastQuery !== text) return;
    if (ADDRESS_RE.test(text)) {
      pick(lastCoins[0]);
      return;
    }
    const lower = text.toLowerCase();
    const match = lastCoins.find(
      (c) => c.symbol.toLowerCase() === lower || (c.name || "").toLowerCase() === lower
    );
    if (match) pick(match);
  }

  function render(coins) {
    menu.replaceChildren();
    if (!coins.length) {
      const empty = document.createElement("button");
      empty.type = "button";
      empty.disabled = true;
      empty.textContent = t("noSearch");
      menu.append(empty);
      menu.hidden = false;
      return;
    }
    for (const coin of coins) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "row";
      button.append(logoEl(coin.image, coin.symbol, "logo"));
      const text = document.createElement("span");
      const sym = document.createElement("b");
      sym.textContent = coin.symbol;
      const small = document.createElement("small");
      small.textContent = coin.name;
      text.append(sym, small);
      if (coin.kind === "contract" && coin.mint) {
        const addr = document.createElement("small");
        addr.className = "addr";
        addr.textContent = coin.mint.slice(0, 4) + "…" + coin.mint.slice(-4);
        text.append(addr);
      }
      button.append(text);
      button.addEventListener("click", (event) => {
        event.stopPropagation();
        pick(coin);
      });
      menu.append(button);
    }
    menu.hidden = false;
  }

  async function run(query) {
    const my = ++seq;
    try {
      const data = await api("/api/search?q=" + encodeURIComponent(query));
      if (my !== seq) return;
      lastQuery = query;
      lastCoins = data.coins;
      render(data.coins);
    } catch (error) {
      if (my !== seq) return;
      lastQuery = "";
      lastCoins = null;
      menu.replaceChildren();
      const row = document.createElement("button");
      row.type = "button";
      row.disabled = true;
      row.textContent = error.code === "rate_limit" ? t("searchSlow") : errorText(error);
      menu.append(row);
      menu.hidden = false;
    }
  }

  input.addEventListener("input", () => {
    assign(null);
    setComboLogo(combo, null, "");
    window.clearTimeout(timer);
    const query = input.value.trim();
    if (query.length < 1) {
      menu.hidden = true;
      return;
    }
    if (ADDRESS_RE.test(query)) {
      run(query);
      return;
    }
    if (query.length < 2) return;
    timer = window.setTimeout(() => run(query), 600);
  });

  input.addEventListener("blur", () => {
    window.setTimeout(autoPick, 150);
  });

  input.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      autoPick();
    }
  });
}

function renderLearn() {
  const list = $("learn-list");
  list.textContent = "";
  for (const group of LEARN) {
    const groupLi = document.createElement("li");
    groupLi.className = "lgroup";
    const groupTitle = document.createElement("p");
    groupTitle.className = "lgroup-title";
    groupTitle.textContent = t(group.group);
    const groupList = document.createElement("ul");
    for (const item of group.items) {
      const li = document.createElement("li");
      const a = document.createElement("a");
      a.href = item.url;
      a.target = "_blank";
      a.rel = "noopener";
      a.dir = "ltr";
      a.textContent = item.title;
      const src = document.createElement("small");
      src.textContent = item.source;
      li.append(a, src);
      groupList.append(li);
    }
    groupLi.append(groupTitle, groupList);
    list.append(groupLi);
  }
}

function zoneClock() {
  const tz = state.weather && state.weather.timezone;
  const now = new Date();
  if (!tz) return { now, tz: "", hour: now.getHours(), civil: todayCivil() };
  try {
    const p = {};
    for (const part of new Intl.DateTimeFormat("en-US", {
      timeZone: tz,
      hour12: false,
      hour: "2-digit",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).formatToParts(now)) p[part.type] = part.value;
    return {
      now,
      tz,
      hour: Number(p.hour) % 24,
      civil: new Date(Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day), 12)),
    };
  } catch {
    return { now, tz: "", hour: now.getHours(), civil: todayCivil() };
  }
}

// "Today" for the whole UI: the date in the weather place's timezone when it is known,
// otherwise the machine's own date (todayCivil). The clock and header already use this.
function civilToday() {
  return zoneClock().civil;
}

let civilKey = toISO(todayCivil());

// When the civil today changes (the weather place arrived or moved, or midnight passed),
// move what was following the old today and redraw everything that shows it.
function syncCivilToday() {
  const now = civilToday();
  const next = toISO(now);
  if (next === civilKey) return;
  const prev = fromISO(civilKey);
  civilKey = next;
  if (sameDay(state.cursor, prev)) state.cursor = now;
  if (sameDay(miniAnchor, prev)) miniAnchor = now;
  if (sameDay(state.swap.date, addDays(prev, -1))) state.swap.date = addDays(now, -1);
  const chip = QUICK_DAYS.find((days) => sameDay(state.dream.date, addDays(prev, -days)));
  if (chip) {
    state.dream.date = addDays(now, -chip);
    syncDreamPartsFromDate();
  }
  renderCalendar();
  renderMini();
  renderDateButton();
  renderToday();
}

function renderToday() {
  const zn = zoneClock();
  document.body.classList.toggle("day", zn.hour >= 6 && zn.hour < 17);
  const btn = $("today-date");
  if (btn) btn.textContent = formatWhenShort(zn.civil, state.calendar, locale());
  const date = $("chrome-date");
  if (date && state.collapsed) {
    const time = new Intl.DateTimeFormat(locale(), { hour: "2-digit", minute: "2-digit", timeZone: zn.tz || undefined }).format(zn.now);
    // Compact date (Sat, Dec 12) so the collapsed bar never cuts it off with an ellipsis.
    const day = dtf(locale(), { calendar: state.calendar, timeZone: "UTC", weekday: "short", month: "short", day: "numeric" }).format(zn.civil);
    date.textContent = time + " · " + day;
  }
}

let solPrevPrice = null;

function renderGlobal() {
  const g = state.global || {};
  const fg = g.fear_greed;
  const fngV = $("g-fng-v");
  const fngS = $("g-fng-s");
  const fngCard = $("g-fng");
  if (fngCard) fngCard.classList.remove("up", "down");
  if (fg) {
    fngV.textContent = formatNum(fg.value);
    fngS.textContent = t("fng_" + fg.sentiment);
    if (fg.sentiment === "extreme_fear" || fg.sentiment === "fear") fngCard.classList.add("down");
    else if (fg.sentiment === "greed" || fg.sentiment === "extreme_greed") fngCard.classList.add("up");
  } else {
    fngV.textContent = t("dash");
    fngS.textContent = "";
  }
  const mcapV = $("g-mcap-v");
  const mcapS = $("g-mcap-s");
  if (g.total_mcap_usd != null) {
    mcapV.textContent = new Intl.NumberFormat(locale(), { style: "currency", currency: "USD", notation: "compact", maximumFractionDigits: 2 }).format(g.total_mcap_usd);
  } else {
    mcapV.textContent = t("dash");
  }
  if (g.mcap_change_24h != null) {
    mcapS.textContent = formatPct(g.mcap_change_24h);
    mcapS.className = signClass(g.mcap_change_24h);
  } else {
    mcapS.textContent = t("dash");
    mcapS.className = "";
  }
  const btcV = $("g-btc-v");
  const btcS = $("g-btc-s");
  if (g.btc_dominance != null) {
    btcV.textContent = new Intl.NumberFormat(locale(), { maximumFractionDigits: 1 }).format(g.btc_dominance) + "%";
  } else {
    btcV.textContent = t("dash");
  }
  btcS.textContent = t("btcDomSmall");
  const sol = g.sol;
  const solP = $("sol-price");
  const solC = $("sol-chg");
  const solM = $("sol-mcap");
  if (sol) {
    const mark = $("sol-mark");
    if (mark && sol.image && !mark.querySelector("img")) {
      mark.replaceChildren(logoEl(sol.image, "SOL", "logo"));
      mark.classList.add("has-logo");
    }
    const nowSol = Number(sol.price);
    if (Number.isFinite(nowSol) && Number.isFinite(solPrevPrice) && nowSol !== solPrevPrice) {
      solP.classList.add(nowSol > solPrevPrice ? "flash-up" : "flash-down");
      window.setTimeout(() => solP.classList.remove("flash-up", "flash-down"), 1400);
    }
    if (Number.isFinite(nowSol)) solPrevPrice = nowSol;
    solP.textContent = money(sol.price);
    if (sol.change_24h != null) {
      solC.textContent = formatPct(sol.change_24h);
      solC.className = "chgpill " + signClass(sol.change_24h);
    } else {
      solC.textContent = t("dash");
      solC.className = "chgpill";
    }
    if (sol.market_cap != null) {
      solM.textContent = new Intl.NumberFormat(locale(), { style: "currency", currency: "USD", notation: "compact", maximumFractionDigits: 2 }).format(sol.market_cap) + " " + t("mcapShort");
    } else {
      solM.textContent = t("dash");
    }
  } else {
    solP.textContent = t("dash");
    solC.textContent = t("dash");
    solC.className = "";
    solM.textContent = t("dash");
  }
}

let globalInFlight = false;
let lastGlobalAt = 0;

function isOfflinePayload(data) {
  return !!(data && data.offline);
}

// Offline responses carry partial or empty fields. Keep what was already on
// screen instead of replacing real numbers with dashes.
function mergeGlobal(prev, next) {
  if (!isOfflinePayload(next) || !prev) return next;
  const out = { ...next };
  for (const key of ["fear_greed", "total_mcap_usd", "mcap_change_24h", "btc_dominance", "sol"]) {
    if (out[key] == null && prev[key] != null) out[key] = prev[key];
  }
  if (out.sol && out.sol.price == null && prev.sol) out.sol = prev.sol;
  return out;
}

function loadGlobal(force) {
  if (globalInFlight) return;
  if (document.hidden && !force) return;
  globalInFlight = true;
  api("/api/global").then((data) => {
    state.global = mergeGlobal(state.global, data);
    noteHomeNet("global", data);
    renderGlobal();
  }).catch(() => {
    noteHomeNet("global", { offline: true });
  }).finally(() => {
    globalInFlight = false;
    lastGlobalAt = Date.now();
  });
  if (!state.globalTimer) state.globalTimer = setInterval(() => loadGlobal(false), 60000);
}

const LISTS_KEY = "solglanceLists";
const LIST_ACTIVE_KEY = "solglanceListActive";

function listLabel(list, index) {
  if (list.name) return list.name;
  return index === 0 ? t("favsTitle") : fill(t("listN"), { n: formatNum(index + 1) });
}

function readLists() {
  try {
    const v = JSON.parse(localStorage.getItem(LISTS_KEY) || "null");
    if (Array.isArray(v) && v.length) {
      const lists = v
        .filter((l) => l && typeof l.id === "string" && Array.isArray(l.ids))
        .map((l) => ({ id: l.id, name: String(l.name || ""), ids: l.ids.filter((x) => typeof x === "string").slice(0, 10) }));
      if (lists.length) return lists;
    }
  } catch {
    /* ignore */
  }
  return [{ id: "l1", name: "", ids: state.favs.slice(0, 10) }];
}

function activeList() {
  return state.lists.find((l) => l.id === state.listId) || state.lists[0];
}

function persistLists() {
  localStorage.setItem(LISTS_KEY, JSON.stringify(state.lists));
  localStorage.setItem(LIST_ACTIVE_KEY, state.listId);
}

function saveFavs() {
  const list = activeList();
  if (list) list.ids = state.favs.slice(0, 10);
  persistLists();
}

state.lists = readLists();
state.listId = localStorage.getItem(LIST_ACTIVE_KEY) || state.lists[0].id;
if (!state.lists.some((l) => l.id === state.listId)) state.listId = state.lists[0].id;
state.favs = activeList().ids.slice();

function closeFavListMenu() {
  const menu = $("favlist-menu");
  if (menu) menu.hidden = true;
  const btn = $("favlist-btn");
  if (btn) btn.setAttribute("aria-expanded", "false");
}

function buildFavListMenu() {
  const menu = $("favlist-menu");
  if (!menu) return;
  menu.replaceChildren();
  state.lists.forEach((list, index) => {
    const li = document.createElement("li");
    const b = document.createElement("button");
    b.type = "button";
    b.className = "favmenu-item" + (list.id === state.listId ? " on" : "");
    const name = document.createElement("span");
    name.textContent = listLabel(list, index);
    const cnt = document.createElement("small");
    cnt.textContent = formatNum(list.ids.length);
    b.append(name, cnt);
    b.addEventListener("click", () => {
      closeFavListMenu();
      switchList(list.id);
    });
    li.append(b);
    const ren = document.createElement("button");
    ren.type = "button";
    ren.className = "favmenu-mini";
    ren.textContent = "✎";
    ren.setAttribute("aria-label", t("listRename"));
    ren.addEventListener("click", (event) => {
      event.stopPropagation();
      startListRename(li, list, index);
    });
    const del = document.createElement("button");
    del.type = "button";
    del.className = "favmenu-mini";
    del.textContent = "×";
    del.setAttribute("aria-label", t("listDelete"));
    del.disabled = state.lists.length < 2;
    del.addEventListener("click", (event) => {
      event.stopPropagation();
      deleteList(list.id);
    });
    li.append(ren, del);
    menu.append(li);
  });
  const li = document.createElement("li");
  const add = document.createElement("button");
  add.type = "button";
  add.className = "favmenu-item add";
  add.textContent = "＋ " + t("listNew");
  add.addEventListener("click", () => createList());
  li.append(add);
  menu.append(li);
}

function startListRename(li, list, index) {
  const input = document.createElement("input");
  input.className = "favmenu-rename";
  input.value = list.name || listLabel(list, index);
  input.maxLength = 30;
  li.replaceChildren(input);
  input.focus();
  input.select();
  const commit = (save) => {
    if (save) {
      list.name = input.value.trim().slice(0, 30);
      persistLists();
    }
    buildFavListMenu();
    renderFavListMenu();
    renderFavs();
  };
  input.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      commit(true);
    } else if (event.key === "Escape") {
      commit(false);
    }
  });
  input.addEventListener("blur", () => commit(true));
}

function switchList(id) {
  if (!state.lists.some((l) => l.id === id)) return;
  state.listId = id;
  state.favs = activeList().ids.slice();
  state.favRows = [];
  persistLists();
  renderFavs();
  renderFavListMenu();
  loadFavs(true);
}

function createList() {
  if (state.lists.length >= 8) return;
  const id = "l" + Date.now();
  state.lists.push({ id, name: "", ids: [] });
  state.listId = id;
  state.favs = [];
  state.favRows = [];
  persistLists();
  closeFavListMenu();
  renderFavs();
  renderFavListMenu();
  loadFavs(true);
}

function deleteList(id) {
  if (state.lists.length < 2) return;
  const wasActive = state.listId === id;
  state.lists = state.lists.filter((l) => l.id !== id);
  if (wasActive) {
    state.listId = state.lists[0].id;
    state.favs = activeList().ids.slice();
    state.favRows = [];
  }
  persistLists();
  buildFavListMenu();
  renderFavListMenu();
  renderFavs();
  if (wasActive) loadFavs(true);
}

function renderFavListMenu() {
  const btn = $("favlist-btn");
  if (!btn) return;
  const list = activeList();
  const index = Math.max(0, state.lists.indexOf(list));
  btn.textContent = listLabel(list, index) + " ▾";
}

const ALERTS_KEY = "solglanceAlerts";
const BELL_SVG = '<svg viewBox="0 0 16 16" width="15" height="15" fill="currentColor" aria-hidden="true" focusable="false"><path d="M8 1.8a3.6 3.6 0 0 0-3.6 3.6v3.1L3 10.6h10l-1.4-2.1V5.4A3.6 3.6 0 0 0 8 1.8Zm0 12.4a1.7 1.7 0 0 0 1.6-1.2H6.4A1.7 1.7 0 0 0 8 14.2Z" fill="currentColor"/></svg>';
let alertRow = null;
let alertDir = "above";

function readAlerts() {
  try {
    const raw = localStorage.getItem(ALERTS_KEY);
    const obj = raw ? JSON.parse(raw) : {};
    return obj && typeof obj === "object" ? obj : {};
  } catch {
    return {};
  }
}

function writeAlerts(map) {
  try {
    localStorage.setItem(ALERTS_KEY, JSON.stringify(map));
  } catch {
    /* storage may be unavailable */
  }
}

function showAlertToast(hit) {
  const toast = $("alert-toast");
  if (!toast) return;
  $("alert-toast-text").textContent = fill(t("alertReached"), {
    name: hit.name,
    price: money(hit.target),
  });
  toast.hidden = false;
  toastIsAlert = true;
  clearTimeout(alertToastTimer);
  alertToastTimer = setTimeout(dismissAlertToast, 8000);
  alertChime();
}

let alertsPrimed = false;
let alertToastTimer = 0;
let toastIsAlert = false;

// A fired alert is a one-shot notice: once its toast is gone, drop it so the bell stops staying red.
function clearFiredAlerts() {
  const alerts = readAlerts();
  let changed = false;
  for (const id of Object.keys(alerts)) {
    if (alerts[id] && alerts[id].fired) {
      delete alerts[id];
      changed = true;
    }
  }
  if (changed) {
    writeAlerts(alerts);
    renderFavs();
  }
}

function dismissAlertToast() {
  stopAlertChime();
  clearTimeout(alertToastTimer);
  const toast = $("alert-toast");
  if (toast) toast.hidden = true;
  if (toastIsAlert) {
    toastIsAlert = false;
    clearFiredAlerts();
  }
}

function checkAlerts(rows) {
  if (!alertsPrimed) {
    alertsPrimed = true;
    // Alerts that fired in an earlier visit were already announced; do not keep their bell red.
    const old = readAlerts();
    let dropped = false;
    for (const id of Object.keys(old)) {
      if (old[id] && old[id].fired) {
        delete old[id];
        dropped = true;
      }
    }
    if (dropped) writeAlerts(old);
  }
  const alerts = readAlerts();
  let changed = false;
  let hit = null;
  for (const row of rows) {
    const alert = alerts[row.id];
    if (!alert || alert.fired) continue;
    const price = Number(row.price);
    if (!Number.isFinite(price)) continue;
    const reached = alert.dir === "below" ? price <= alert.price : price >= alert.price;
    if (!reached) continue;
    alert.fired = true;
    alert.at = Date.now();
    alert.hit_price = price;
    changed = true;
    hit = { name: row.name || row.id, target: alert.price };
  }
  if (changed) writeAlerts(alerts);
  if (hit) showAlertToast(hit);
}

function setAlertDir(dir) {
  alertDir = dir;
  const above = $("alert-above");
  const below = $("alert-below");
  above.classList.toggle("on", dir === "above");
  below.classList.toggle("on", dir === "below");
  above.setAttribute("aria-pressed", dir === "above" ? "true" : "false");
  below.setAttribute("aria-pressed", dir === "below" ? "true" : "false");
}

function openAlert(row) {
  if (!row) return;
  alertRow = row;
  const alert = readAlerts()[row.id];
  $("alert-title").textContent = t("alertSet") + " · " + (row.name || row.id);
  $("alert-now").textContent = fill(t("alertNow"), { price: money(row.price) });
  $("alert-price").value = alert ? String(alert.price) : "";
  $("alert-note").textContent = alert && alert.fired ? t("alertFired") : "";
  $("alert-del").hidden = !alert;
  setAlertDir(alert ? alert.dir : "above");
  $("alert-pop").hidden = false;
  $("alert-price").focus();
}

function closeAlertPop() {
  $("alert-pop").hidden = true;
  alertRow = null;
}

function saveAlert() {
  if (!alertRow) return;
  const price = Number($("alert-price").value);
  if (!Number.isFinite(price) || price <= 0) {
    $("alert-note").textContent = t("alertInvalid");
    return;
  }
  const alerts = readAlerts();
  alerts[alertRow.id] = { dir: alertDir, price, fired: false };
  writeAlerts(alerts);
  closeAlertPop();
  renderFavs();
}

function removeAlert() {
  if (!alertRow) return;
  const alerts = readAlerts();
  delete alerts[alertRow.id];
  writeAlerts(alerts);
  closeAlertPop();
  renderFavs();
}

function startFavAdd() {
  if (!state.favEditing) {
    state.favEditing = true;
    $("fav-combo").hidden = false;
    $("fav-edit").textContent = t("favsDone");
    renderFavs();
  }
  const q = $("fav-q");
  if (q) {
    q.value = "";
    q.focus();
  }
}

function syncSolRow() {
  const row = $("solrow");
  if (row) row.hidden = state.favs.includes("solana");
}

function renderFavs() {
  const list = $("fav-list");
  if (!list) return;
  syncSolRow();
  list.replaceChildren();
  const rows = state.favRows || [];
  if (!rows.length) {
    const li = document.createElement("li");
    li.className = "fav-empty";
    const empty = document.createElement("p");
    empty.className = "fav-empty-text";
    empty.textContent = t("favsEmpty");
    const add = document.createElement("button");
    add.type = "button";
    add.className = "fav-add";
    const plus = document.createElement("span");
    plus.className = "fav-add-plus";
    plus.textContent = "＋";
    const lbl = document.createElement("span");
    lbl.textContent = t("favAdd");
    add.append(plus, lbl);
    add.addEventListener("click", (event) => {
      event.stopPropagation();
      startFavAdd();
    });
    li.append(empty, add);
    list.append(li);
    return;
  }
  checkAlerts(rows);
  const alerts = readAlerts();
  for (const row of rows) {
    const li = document.createElement("li");
    li.className = "favrow";
    li.dataset.id = row.id;
    li.append(logoEl(row.image, row.symbol, "logo"));
    const name = document.createElement("span");
    name.className = "favname";
    name.textContent = row.name || row.id;
    li.append(name);
    const price = document.createElement("span");
    price.className = "num";
    price.textContent = money(row.price);
    const prevPrice = favPrevPrices[row.id];
    const nowPrice = Number(row.price);
    if (Number.isFinite(nowPrice) && Number.isFinite(prevPrice) && nowPrice !== prevPrice) {
      price.classList.add(nowPrice > prevPrice ? "flash-up" : "flash-down");
      window.setTimeout(() => price.classList.remove("flash-up", "flash-down"), 1400);
    }
    li.append(price);
    const chg = document.createElement("small");
    if (row.change_24h != null) {
      chg.textContent = formatPct(row.change_24h);
      chg.className = signClass(row.change_24h);
    } else {
      chg.textContent = t("dash");
    }
    li.append(chg);
    if (!state.favEditing) {
      const alert = alerts[row.id];
      const bell = document.createElement("button");
      bell.type = "button";
      bell.className = "favbell" + (alert ? (alert.fired ? " hit" : " on") : "");
      bell.setAttribute("aria-label", t("alertBell"));
      bell.innerHTML = BELL_SVG;
      bell.addEventListener("click", (ev) => {
        ev.stopPropagation();
        openAlert(row);
      });
      li.append(bell);
    }
    if (state.favEditing) {
      const rm = document.createElement("button");
      rm.type = "button";
      rm.className = "texty";
      rm.setAttribute("aria-label", t("favsRemove"));
      rm.textContent = "×";
      rm.addEventListener("click", (ev) => {
        ev.stopPropagation();
        state.favs = state.favs.filter((x) => x !== row.id);
        saveFavs();
        loadFavs();
      });
      li.append(rm);
    }
    li.addEventListener("click", (event) => {
      if (state.favEditing) return;
      event.stopPropagation();
      openFloatingAssetMenu({ coin_id: row.id, symbol: row.symbol, name: row.name, image: row.image }, li);
    });
    list.append(li);
  }
  if (!state.favEditing && state.favs.length < 10) {
    const li = document.createElement("li");
    li.className = "fav-add-row-wrap";
    const add = document.createElement("button");
    add.type = "button";
    add.className = "fav-add-row";
    add.textContent = "＋ " + t("favAdd");
    add.addEventListener("click", (event) => {
      event.stopPropagation();
      startFavAdd();
    });
    li.append(add);
    list.append(li);
  }
  const nextPrices = {};
  for (const row of rows) {
    const p = Number(row.price);
    if (Number.isFinite(p)) nextPrices[row.id] = p;
  }
  favPrevPrices = nextPrices;
}

let favsInFlight = false;
let lastFavsAt = 0;
let favPrevPrices = {};

function loadFavs(force) {
  if (favsInFlight) return;
  if (document.hidden && !force) return;
  favsInFlight = true;
  const liveBtn = $("live-refresh");
  if (liveBtn) liveBtn.classList.add("busy");
  api("/api/favs?ids=" + encodeURIComponent(state.favs.join(","))).then((data) => {
    const nextRows = data.coins || [];
    const keepOld = isOfflinePayload(data) && !nextRows.length;
    if (!keepOld) {
      if (isOfflinePayload(data)) {
        const prev = new Map(state.favRows.map((row) => [row.id, row]));
        for (const row of nextRows) {
          const old = prev.get(row.id);
          if (!old) continue;
          if (row.price == null) row.price = old.price;
          if (row.change_24h == null) row.change_24h = old.change_24h;
        }
      }
      state.favRows = nextRows;
    }
    if (lastLiveAt && Date.now() - lastLiveAt < 30000) {
      for (const row of state.favRows) {
        const live = livePrices[row.id];
        if (!live) continue;
        if (live.price != null) row.price = live.price;
        if (live.change_24h != null) row.change_24h = live.change_24h;
      }
    }
    noteHomeNet("favs", data);
    renderFavs();
  }).catch(() => {
    noteHomeNet("favs", { offline: true });
  }).finally(() => {
    favsInFlight = false;
    lastFavsAt = Date.now();
    updateLiveAge();
    if (liveBtn) liveBtn.classList.remove("busy");
  });
  if (!state.favsTimer) state.favsTimer = setInterval(() => loadFavs(false), 30000);
}

function noteHomeNet(source, data) {
  state.net[source] = isOfflinePayload(data);
  const at = Number(data && data.cached_at) || 0;
  if (at) state.cachedAt = at;
  state.offline = Object.values(state.net).some(Boolean);
  if (!state.offline) state.cachedAt = 0;
  renderOfflineNotice();
}

let offlineRetryTimer = 0;

function marketOffline() {
  return !!(state.net.global || state.net.favs || state.net.ticker);
}

function renderOfflineNotice() {
  const pill = $("live-refresh");
  if (pill) pill.classList.toggle("offline", state.offline);
  // Only market data failing means the internet is really gone; a weather
  // hiccup must not block a payment request.
  const blocked = marketOffline();
  const notice = $("pay-offline");
  if (notice) notice.hidden = !blocked;
  const create = $("pay-create");
  if (create) create.disabled = blocked;
  syncConnBanner();
  if (state.offline && !offlineRetryTimer) {
    // While offline, try again quietly; the first good answer ends the loop.
    offlineRetryTimer = setInterval(() => {
      if (!state.offline) {
        window.clearInterval(offlineRetryTimer);
        offlineRetryTimer = 0;
        return;
      }
      if (navigator.onLine === false) return;
      loadFavs(true);
      loadGlobal(true);
      loadTicker();
      loadWeather();
    }, 15000);
  }
  updateLiveAge();
}

function updateLiveAge() {
  const walletLive = $("wallet-live");
  if (walletLive) walletLive.hidden = !(lastWalletLiveAt && Date.now() - lastWalletLiveAt < 30000);
  const el = $("live-age");
  if (!el) return;
  if (state.offline) {
    if (!state.cachedAt) {
      el.textContent = t("offlineRetrying");
      return;
    }
    const min = Math.max(1, Math.round((Date.now() - state.cachedAt * 1000) / 60000));
    el.textContent = fill(t("offlineCached"), { m: formatNum(min) });
    return;
  }
  if (lastLiveAt && Date.now() - lastLiveAt < 30000) {
    el.textContent = t("liveNow");
    return;
  }
  if (!lastFavsAt) {
    el.textContent = "";
    return;
  }
  const sec = Math.max(0, Math.round((Date.now() - lastFavsAt) / 1000));
  el.textContent = fill(t("liveAge"), { s: formatNum(sec) });
}

function refreshHomeSoon() {
  const now = Date.now();
  if (!lastFavsAt || now - lastFavsAt > 15000) loadFavs(true);
  if (!lastGlobalAt || now - lastGlobalAt > 30000) loadGlobal(true);
}

let streamSource = null;
let livePrices = {};
let lastLiveAt = 0;
let walletLivePrev = {};
let lastWalletLiveAt = 0;

function pushWatch() {
  const ids = new Set();
  for (const holding of (state.value && state.value.holdings) || []) {
    if (holding && holding.coin_id) ids.add(holding.coin_id);
  }
  if (!ids.size) return;
  api("/api/watch?ids=" + encodeURIComponent(Array.from(ids).join(","))).catch(() => {});
}

function applyWalletLive(coin) {
  const value = state.value;
  if (!value || !value.holdings || coin.price == null) return false;
  const row = value.holdings.find((holding) => holding.coin_id === coin.id);
  if (!row) return false;
  const price = Number(coin.price);
  if (!Number.isFinite(price)) return false;
  const wasPriced = row.priced;
  row.priced = true;
  row.usd = (Number(row.amount) || 0) * price;
  if (!wasPriced && typeof value.unpriced_count === "number" && value.unpriced_count > 0) {
    value.unpriced_count -= 1;
  }
  let total = 0;
  let any = false;
  for (const holding of value.holdings) {
    if (holding.priced && holding.usd != null) {
      total += holding.usd;
      any = true;
    }
  }
  if (any) value.total_usd = total;
  if (!wasPriced) {
    renderValue(value);
    lastWalletLiveAt = Date.now();
    return true;
  }
  const line = document.querySelector(`#holdings .holding[data-coin="${coin.id}"]`);
  if (line) {
    const right = line.querySelector(".num");
    if (right) {
      flashPrice(right, row.usd, walletLivePrev[coin.id]);
      right.textContent = money(row.usd);
    }
  }
  walletLivePrev[coin.id] = row.usd;
  if (any && $("worth")) {
    $("worth").textContent = money(total);
    $("worth-note").textContent = worthNote(value);
    renderPshare(value);
  }
  lastWalletLiveAt = Date.now();
  renderSummary();
  return true;
}

function openStream() {
  if (streamSource || !window.EventSource) return;
  streamSource = new EventSource("/api/stream");
  streamSource.onmessage = (event) => {
    let msg = null;
    try {
      msg = JSON.parse(event.data);
    } catch {
      return;
    }
    if (!msg) return;
    if (msg.type === "hello") {
      if (msg.prices) {
        for (const row of Object.values(msg.prices)) applyLivePrice(row, true);
        renderFavs();
        renderGlobal();
      }
      return;
    }
    if (msg.type === "price" && msg.coin) applyLivePrice(msg.coin);
  };
  streamSource.onerror = () => {
    lastLiveAt = 0;
    updateLiveAge();
  };
}

function applyLivePrice(coin, quiet) {
  if (!coin || !coin.id) return;
  livePrices[coin.id] = coin;
  let hit = false;
  if (state.favRows) {
    const row = state.favRows.find((r) => r.id === coin.id);
    if (row) {
      if (coin.price != null) row.price = coin.price;
      if (coin.change_24h != null) row.change_24h = coin.change_24h;
      hit = true;
    }
  }
  if (coin.id === "solana" && state.global && state.global.sol) {
    if (coin.price != null) state.global.sol.price = coin.price;
    if (coin.change_24h != null) state.global.sol.change_24h = coin.change_24h;
    if (coin.market_cap != null) state.global.sol.market_cap = coin.market_cap;
    hit = true;
  }
  let walletHit = false;
  if (!quiet) walletHit = applyWalletLive(coin);
  if (!hit && !walletHit) return;
  lastLiveAt = Date.now();
  if (!quiet) updateLiveDom(coin);
  updateLiveAge();
}

function flashPrice(el, now, prev) {
  if (!el || !Number.isFinite(now) || !Number.isFinite(prev) || now === prev) return;
  el.classList.add(now > prev ? "flash-up" : "flash-down");
  window.setTimeout(() => el.classList.remove("flash-up", "flash-down"), 1400);
}

function updateLiveDom(coin) {
  const id = coin.id;
  if (id === "solana") {
    const price = $("sol-price");
    const chg = $("sol-chg");
    const mcap = $("sol-mcap");
    const tabPrice = $("soltab-price");
    if (price && coin.price != null) {
      const now = Number(coin.price);
      flashPrice(price, now, solPrevPrice);
      price.textContent = money(coin.price);
      if (tabPrice) {
        flashPrice(tabPrice, now, solPrevPrice);
        tabPrice.textContent = money(coin.price);
      }
      if (Number.isFinite(now)) solPrevPrice = now;
    }
    if (chg && coin.change_24h != null) {
      chg.textContent = formatPct(coin.change_24h);
      chg.className = "chgpill " + signClass(coin.change_24h);
    }
    const tabChg = $("soltab-chg");
    if (tabChg && coin.change_24h != null) {
      tabChg.textContent = formatPct(coin.change_24h);
      tabChg.className = "chgpill " + signClass(coin.change_24h);
    }
    if (mcap && coin.market_cap != null) {
      mcap.textContent =
        new Intl.NumberFormat(locale(), { style: "currency", currency: "USD", notation: "compact", maximumFractionDigits: 2 }).format(coin.market_cap) +
        " " + t("mcapShort");
    }
  }
  const li = Array.from(document.querySelectorAll("#fav-list li")).find((el) => el.dataset.id === id);
  if (li) {
    const num = li.querySelector(".num");
    const chg = li.querySelector("small");
    if (num && coin.price != null) {
      const now = Number(coin.price);
      flashPrice(num, now, favPrevPrices[id]);
      num.textContent = money(coin.price);
      if (Number.isFinite(now)) favPrevPrices[id] = now;
    }
    if (chg && coin.change_24h != null) {
      chg.textContent = formatPct(coin.change_24h);
      chg.className = signClass(coin.change_24h);
    }
    const bell = li.querySelector(".favbell");
    const alert = readAlerts()[id];
    if (bell) bell.className = "favbell" + (alert ? (alert.fired ? " hit" : " on") : "");
  }
  checkAlerts(state.favRows || []);
}

setInterval(updateLiveAge, 1000);
openStream();
setTimeout(() => {
  loadMovers(false);
  loadEco(false);
}, 1500);

function loadMovers(force) {
  if (state.moversPromise && !force) return state.moversPromise;
  if (!state.moversData) {
    for (const id of ["sol-top", "movers-week", "movers-month"]) {
      const el = $(id);
      if (el) {
        el.replaceChildren();
        const li = document.createElement("li");
        li.className = "eco-wait";
        li.textContent = t("ecoLoading");
        el.append(li);
      }
    }
  }
  state.moversPromise = api("/api/sol-movers").then((data) => {
    state.moversData = data;
    state.moversAt = Date.now();
    renderMovers(data);
    return data;
  }).catch((err) => {
    for (const id of ["sol-top", "movers-week", "movers-month"]) {
      const el = $(id);
      if (el) {
        el.replaceChildren();
        const li = document.createElement("li");
        li.textContent = errorText(err);
        el.append(li);
      }
    }
    return null;
  });
  return state.moversPromise;
}

function loadEco(force) {
  if (state.ecoPromise && !force) return state.ecoPromise;
  if (!state.ecoData) {
    const net = $("eco-net");
    if (net) {
      net.replaceChildren();
      const p = document.createElement("p");
      p.className = "fine";
      p.textContent = t("ecoLoading");
      net.append(p);
    }
    for (const id of ["eco-sectors", "eco-pools"]) {
      const el = $(id);
      if (el) {
        el.replaceChildren();
        const li = document.createElement("li");
        li.className = "eco-wait";
        li.textContent = t("ecoLoading");
        el.append(li);
      }
    }
  }
  state.ecoPromise = api("/api/sol-eco").then((data) => {
    state.ecoData = data;
    state.ecoAt = Date.now();
    renderEco(data);
    return data;
  }).catch((err) => {
    const net = $("eco-net");
    if (net) {
      net.replaceChildren();
      const p = document.createElement("p");
      p.className = "fine";
      p.textContent = t("ecoNone");
      net.append(p);
    }
    for (const id of ["eco-sectors", "eco-pools"]) {
      const el = $(id);
      if (el) {
        el.replaceChildren();
        const li = document.createElement("li");
        li.textContent = t("ecoNone");
        el.append(li);
      }
    }
    return null;
  });
  return state.ecoPromise;
}

function renderEco(data) {
  const net = $("eco-net");
  if (net) {
    net.replaceChildren();
    if (!data.network) {
      const p = document.createElement("p");
      p.className = "fine";
      p.textContent = t("ecoNone");
      net.append(p);
    } else {
      const n = data.network;
      const stats = document.createElement("div");
      stats.className = "solstats econet-grid";
      const cells = [
        [t("ecoTps"), n.tps == null ? t("dash") : isoAmount(formatNum(n.tps))],
        [t("ecoFee"), n.fee_usd == null ? t("dash") : isoAmount(money(n.fee_usd)) + (n.fee_sol == null ? "" : " · " + isoAmount(new Intl.NumberFormat(locale(), { maximumSignificantDigits: 2 }).format(n.fee_sol)) + " SOL")],
        [t("ecoStaked"), n.staked_pct == null ? t("dash") : isoAmount(new Intl.NumberFormat(locale(), { maximumFractionDigits: 1 }).format(n.staked_pct) + "%")],
      ];
      for (const [label, value] of cells) {
        const cell = document.createElement("div");
        const l = document.createElement("small");
        l.textContent = label;
        const v = document.createElement("span");
        v.textContent = value;
        cell.append(l, v);
        stats.append(cell);
      }
      const epochCell = document.createElement("div");
      const epochLabel = document.createElement("small");
      epochLabel.textContent = n.epoch == null ? t("ecoEpoch") : fill(t("ecoEpoch"), { n: formatNum(n.epoch) });
      const epochValue = document.createElement("span");
      epochValue.textContent = n.epoch_pct == null ? t("dash") : isoAmount(new Intl.NumberFormat(locale(), { maximumFractionDigits: 1 }).format(n.epoch_pct) + "%");
      epochCell.append(epochLabel, epochValue);
      if (n.epoch_pct != null) {
        const bar = document.createElement("i");
        bar.className = "ecobar";
        const fillBar = document.createElement("b");
        fillBar.style.width = Math.max(0, Math.min(100, n.epoch_pct)) + "%";
        bar.append(fillBar);
        epochCell.append(bar);
      }
      if (n.epoch_hours_left != null) {
        const left = document.createElement("small");
        left.textContent = fill(t("ecoEpochLeft"), { h: new Intl.NumberFormat(locale(), { maximumFractionDigits: 1 }).format(n.epoch_hours_left) });
        epochCell.append(left);
      }
      stats.append(epochCell);
      net.append(stats);
      const src = document.createElement("p");
      src.className = "fine";
      src.textContent = t("ecoNetSrc");
      net.append(src);
    }
  }

  const sectors = $("eco-sectors");
  if (sectors) {
    sectors.replaceChildren();
    if (!data.sectors || !data.sectors.length) {
      const li = document.createElement("li");
      li.textContent = t("ecoNone");
      sectors.append(li);
    } else {
      for (const row of data.sectors) {
        const li = document.createElement("li");
        const stack = document.createElement("span");
        stack.className = "ecostack";
        for (const img of (row.top3 || []).slice(0, 3)) {
          stack.append(logoEl(img, row.name, "logo mini"));
        }
        li.append(stack);
        const nameWrap = document.createElement("span");
        const a = document.createElement("a");
        a.href = row.url;
        a.target = "_blank";
        a.rel = "noopener";
        a.textContent = row.name;
        nameWrap.append(a);
        li.append(nameWrap);
        const cap = document.createElement("span");
        cap.className = "num";
        cap.textContent = isoAmount(moneyCompact(row.market_cap));
        li.append(cap);
        const pct = document.createElement("span");
        if (row.change_24h != null) {
          pct.textContent = formatPct(row.change_24h);
          pct.className = signClass(row.change_24h);
        } else {
          pct.textContent = t("dash");
        }
        li.append(pct);
        sectors.append(li);
      }
    }
  }

  const pools = $("eco-pools");
  if (pools) {
    pools.replaceChildren();
    if (!data.pools || !data.pools.length) {
      const li = document.createElement("li");
      li.textContent = t("ecoNone");
      pools.append(li);
    } else {
      for (const [i, row] of data.pools.entries()) {
        const li = document.createElement("li");
        const rank = document.createElement("b");
        rank.className = "mrank";
        rank.textContent = String(i + 1);
        li.append(rank);
        const nameWrap = document.createElement("span");
        const a = document.createElement("a");
        a.href = row.url;
        a.target = "_blank";
        a.rel = "noopener";
        a.dir = "ltr";
        a.textContent = row.name;
        nameWrap.append(a);
        const metaParts = [];
        if (row.dex) metaParts.push(row.dex);
        if (row.volume_24h != null) metaParts.push(fill(t("ecoVol"), { v: isoAmount(moneyCompact(row.volume_24h)) }));
        if (metaParts.length) {
          const meta = document.createElement("small");
          meta.className = "ecometa";
          meta.textContent = metaParts.join(" · ");
          nameWrap.append(meta);
        }
        li.append(nameWrap);
        const price = document.createElement("span");
        price.className = "num";
        price.textContent = row.price == null ? t("dash") : isoAmount(money(row.price));
        li.append(price);
        const pct = document.createElement("span");
        if (row.change_24h != null) {
          pct.textContent = formatPct(row.change_24h);
          pct.className = signClass(row.change_24h);
        } else {
          pct.textContent = t("dash");
        }
        li.append(pct);
        pools.append(li);
      }
    }
  }
}

function renderSolPriceCard(sol) {
  const box = $("sol-card");
  if (!box) return;
  box.replaceChildren();
  if (!sol) {
    box.hidden = true;
    return;
  }
  box.hidden = false;
  const top = document.createElement("div");
  top.className = "sol-top";
  top.append(logoEl(sol.image, "SOL", "logo"));
  const name = document.createElement("div");
  name.className = "sol-name";
  const nm = document.createElement("strong");
  nm.textContent = "Solana";
  const sym = document.createElement("small");
  sym.className = "soltag";
  sym.textContent = "SOL";
  name.append(nm, sym);
  const nums = document.createElement("div");
  nums.className = "sol-nums";
  const price = document.createElement("span");
  price.className = "num";
  price.id = "soltab-price";
  price.textContent = sol.price == null ? t("dash") : money(sol.price);
  const chg = document.createElement("small");
  chg.id = "soltab-chg";
  if (sol.chg_24h != null) {
    chg.textContent = formatPct(sol.chg_24h);
    chg.className = "chgpill " + signClass(sol.chg_24h);
  } else {
    chg.textContent = t("dash");
  }
  nums.append(price, chg);
  top.append(name, nums);
  box.append(top);
  const stats = document.createElement("div");
  stats.className = "solstats";
  const items = [
    [t("solRank"), sol.rank == null ? t("dash") : "#" + formatNum(sol.rank), null],
    [t("solMcap"), moneyCompact(sol.market_cap), null],
    [t("solRange"), sol.low_24h != null && sol.high_24h != null ? money(sol.low_24h) + " – " + money(sol.high_24h) : t("dash"), null],
    [t("solWeekShort"), sol.chg_7d == null ? t("dash") : formatPct(sol.chg_7d), sol.chg_7d],
    [t("solMonthShort"), sol.chg_30d == null ? t("dash") : formatPct(sol.chg_30d), sol.chg_30d],
  ];
  for (const [label, value, raw] of items) {
    const cell = document.createElement("div");
    const l = document.createElement("small");
    l.textContent = label;
    const v = document.createElement("span");
    v.textContent = value;
    if (raw != null) v.className = signClass(raw);
    cell.append(l, v);
    stats.append(cell);
  }
  box.append(stats);
}

function renderMovers(data) {
  const fillList = (el, rows) => {
    if (!el) return;
    el.replaceChildren();
    if (!rows || !rows.length) {
      const li = document.createElement("li");
      li.textContent = t("dash");
      el.append(li);
      return;
    }
    for (const [i, row] of rows.entries()) {
      const li = document.createElement("li");
      const medal = document.createElement("b");
      medal.className = "mrank";
      medal.textContent = String(i + 1);
      li.append(medal);
      li.append(logoEl(row.image, row.symbol, "logo"));
      const name = document.createElement("span");
      name.textContent = row.name || row.id;
      li.append(name);
      const sym = document.createElement("small");
      sym.textContent = row.symbol || "";
      li.append(sym);
      const pct = document.createElement("span");
      if (row.pct != null) {
        pct.textContent = formatPct(row.pct);
        pct.className = signClass(row.pct);
      } else {
        pct.textContent = t("dash");
      }
      li.append(pct);
      if (row.rank != null) {
        const rank = document.createElement("small");
        rank.className = "fine";
        rank.textContent = "#" + row.rank;
        li.append(rank);
      }
      el.append(li);
    }
  };
  const fillTop = (el, rows) => {
    if (!el) return;
    el.replaceChildren();
    if (!rows || !rows.length) {
      const li = document.createElement("li");
      li.textContent = t("dash");
      el.append(li);
      return;
    }
    for (const row of rows) {
      const li = document.createElement("li");
      li.append(logoEl(row.image, row.symbol, "logo"));
      const name = document.createElement("span");
      name.textContent = row.name || row.id;
      li.append(name);
      if (row.symbol) {
        const sym = document.createElement("span");
        sym.className = "tsym";
        sym.textContent = row.symbol;
        li.append(sym);
      }
      const price = document.createElement("span");
      price.className = "num";
      price.textContent = row.price == null ? t("dash") : money(row.price);
      li.append(price);
      const pct = document.createElement("span");
      if (row.pct != null) {
        pct.textContent = formatPct(row.pct);
        pct.className = signClass(row.pct);
      } else {
        pct.textContent = t("dash");
      }
      li.append(pct);
      el.append(li);
    }
  };
  fillTop($("sol-top"), data.top);
  fillList($("movers-week"), data.week);
  fillList($("movers-month"), data.month);
  const paintNone = (id, rows) => {
    const el = $(id);
    if (!el) return;
    el.hidden = !(rows && rows.length && rows.every((row) => row.pct == null || row.pct <= 0));
  };
  paintNone("movers-week-none", data.week);
  paintNone("movers-month-none", data.month);
  renderSolPriceCard(data.sol);
  const src = $("movers-src");
  if (src) {
    src.textContent = t("moversSrc") + " " + fill(t("moversLeft"), { n: formatNum(data.universe), m: formatNum(data.considered) });
    if (data.thin) src.textContent += " " + t("moversThin");
  }
  const stake = $("sol-stake");
  if (stake && !stake.childNodes.length) {
    const note = stakeNote();
    note.open = true;
    stake.replaceChildren(note);
  }
}

const PAY_FIATS = ["USD", "EUR", "GBP"];
const PAY_MAX_WATCH_MS = 10 * 60 * 1000;
const PAY_RING = 2 * Math.PI * 15.5;
const DEFAULT_ACCEPT = ["USDC", "USDT", "SOL"];
const ACCEPT_KEY = "solglanceAcceptTokens";
const PICK_KEY = "solglancePayToken";

function networkTokens() {
  return state.network === "devnet" ? DEVNET_TOKENS.slice() : TOKENS.map((row) => row.symbol);
}

function acceptedTokens() {
  const allowed = networkTokens();
  let stored = null;
  try {
    stored = JSON.parse(localStorage.getItem(ACCEPT_KEY) || "null");
  } catch {
    stored = null;
  }
  const list = (Array.isArray(stored) && stored.length ? stored : DEFAULT_ACCEPT).filter((s) => allowed.includes(s));
  return list.length ? list : allowed.slice(0, 1);
}

function saveAccepted(list) {
  try {
    localStorage.setItem(ACCEPT_KEY, JSON.stringify(list.filter((s) => networkTokens().includes(s))));
  } catch {
    /* storage may be unavailable */
  }
}

function paintTokenLogo(image, symbol) {
  const logo = tokenLogo(symbol);
  if (!logo) {
    image.hidden = true;
    return;
  }
  image.src = logo;
  image.alt = symbol;
  image.hidden = false;
}

function tokenChip(symbol, pressed, onPick) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "tokenchip";
  button.setAttribute("aria-pressed", pressed ? "true" : "false");
  const image = document.createElement("img");
  image.className = "tokenlogo";
  image.alt = "";
  image.src = tokenLogo(symbol);
  image.addEventListener("error", () => image.remove());
  const text = document.createElement("span");
  text.textContent = symbol;
  button.append(image, text);
  button.addEventListener("click", onPick);
  return button;
}

function renderAcceptTokens() {
  const host = $("accept-tokens");
  if (!host) return;
  const accepted = acceptedTokens();
  host.replaceChildren();
  for (const symbol of networkTokens()) {
    const on = accepted.includes(symbol);
    host.append(
      tokenChip(symbol, on, () => {
        const next = on ? accepted.filter((s) => s !== symbol) : accepted.concat([symbol]);
        if (!next.length) {
          payToast(t("keepOneToken"));
          return;
        }
        saveAccepted(next);
        renderAcceptTokens();
        renderPayTokens();
      })
    );
  }
}

function renderPayTokens() {
  const host = $("pay-tokens");
  if (!host) return;
  const order = TOKENS.map((row) => row.symbol);
  const allowed = acceptedTokens().slice().sort((a, b) => order.indexOf(a) - order.indexOf(b));
  if (!allowed.includes(state.pay.pick)) state.pay.pick = allowed[0];
  try {
    const stored = localStorage.getItem(PICK_KEY);
    if (stored && allowed.includes(stored)) state.pay.pick = stored;
  } catch {
    /* storage may be unavailable */
  }
  host.replaceChildren();
  for (const symbol of allowed) {
    host.append(
      tokenChip(symbol, state.pay.pick === symbol, () => {
        state.pay.pick = symbol;
        try {
          localStorage.setItem(PICK_KEY, symbol);
        } catch {
          /* storage may be unavailable */
        }
        renderPayTokens();
      })
    );
  }
}

let payToastTimer = null;
let payAudio = null;

// Browsers and WebView2 keep a new AudioContext suspended until the user interacts with the page,
// which would silently mute chimes. Share one context, resume it when suspended, and unlock it on
// the first pointer or key press.
function getAudioContext() {
  const Ctor = window.AudioContext || window.webkitAudioContext;
  if (!Ctor) return null;
  if (!payAudio) payAudio = new Ctor();
  if (payAudio.state === "suspended") {
    try {
      const resumed = payAudio.resume();
      if (resumed && typeof resumed.catch === "function") resumed.catch(() => {});
    } catch {
      /* resume can be refused before a gesture */
    }
  }
  return payAudio;
}

function unlockAudio() {
  window.removeEventListener("pointerdown", unlockAudio, true);
  window.removeEventListener("keydown", unlockAudio, true);
  try {
    getAudioContext();
  } catch {
    /* no audio output is fine */
  }
}
window.addEventListener("pointerdown", unlockAudio, { capture: true, passive: true });
window.addEventListener("keydown", unlockAudio, { capture: true, passive: true });
const payChannel = "BroadcastChannel" in window ? new BroadcastChannel("solglance-pay") : null;
function shopName() {
  try {
    return (localStorage.getItem("solglanceShopName") || "").trim();
  } catch {
    return "";
  }
}

const PAYMENTS_KEY = "solglancePayments";
const GUIDE_KEY = "solglanceGuideDone";

function readPayments() {
  try {
    const list = JSON.parse(localStorage.getItem(PAYMENTS_KEY) || "[]");
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

function savePayments(list) {
  try {
    localStorage.setItem(PAYMENTS_KEY, JSON.stringify(list.slice(-200)));
  } catch {
    /* storage may be unavailable */
  }
}

function recordPayment(reference, token, payment) {
  const list = readPayments().filter((row) => row && row.reference !== reference);
  const requested = Number(state.pay.amount) || 0;
  const received = Number(payment.amount) || 0;
  const quotedFiat = Number(state.pay.fiatAmount) || 0;
  const actualFiat = requested > 0 ? Math.round(quotedFiat * (received / requested) * 100) / 100 : quotedFiat;
  list.push({
    at: Date.now(),
    reference,
    fiat: state.pay.fiat,
    network: state.pay.network || "mainnet",
    fiat_amount: actualFiat,
    token,
    amount: payment.amount,
    signature: String(payment.signature || ""),
  });
  savePayments(list);
  renderPayToday();
}

function renderPayToday() {
  const el = $("pay-today");
  if (!el) return;
  const start = new Date();
  start.setHours(0, 0, 0, 0);
  const rows = readPayments().filter(
    (row) => row && Number(row.at) >= start.getTime() && String(row.network || "mainnet") === state.network
  );
  const history = $("pay-history");
  if (history) history.replaceChildren();
  if (!rows.length) {
    el.hidden = true;
    el.textContent = "";
    if (history) history.hidden = true;
    return;
  }
  const totals = new Map();
  for (const row of rows) {
    const currency = String(row.fiat || "USD").toUpperCase();
    if (!PAY_FIATS.includes(currency)) continue;
    totals.set(currency, (totals.get(currency) || 0) + (Number(row.fiat_amount) || 0));
  }
  const sums = Array.from(totals.entries()).map(([currency, total]) => payMoneyText(total, currency)).join(" · ");
  el.textContent = tn("payToday", rows.length, { count: formatNum(rows.length), sums });
  el.hidden = false;
  if (!history) return;
  const recent = rows.slice(-5).reverse();
  for (const row of recent) {
    const li = document.createElement("li");
    const time = new Intl.DateTimeFormat(locale(), { hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone: payTimeZone() }).format(new Date(row.at));
    const token = String(row.token || "");
    const amount = tokenInfo(token) ? payFormat(row.amount, token) : String(row.amount || "");
    const dot = document.createElement("span");
    dot.className = "payhistory-dot";
    dot.style.backgroundImage = tokenLogo(token) ? `url("${tokenLogo(token)}")` : "";
    dot.hidden = !tokenLogo(token);
    const what = document.createElement("span");
    what.className = "payhistory-token num";
    what.textContent = "+" + amount + " " + token;
    const fiat = document.createElement("span");
    fiat.className = "payhistory-fiat";
    fiat.textContent = payMoneyText(row.fiat_amount, row.fiat || "USD");
    const when = document.createElement("span");
    when.className = "payhistory-time num";
    when.textContent = time;
    li.append(dot, what, fiat, when);
    history.append(li);
  }
  history.hidden = false;
}

let guideStep = 0;

function guideSteps() {
  return [t("guide1"), t("guide2"), t("guide3")];
}

function renderGuide() {
  const steps = guideSteps();
  $("guide-title").textContent = t("guideTitle");
  $("guide-step").textContent = steps[guideStep];
  $("guide-back").hidden = guideStep === 0;
  $("guide-next").textContent = guideStep === steps.length - 1 ? t("guideDone") : t("guideNext");
  const dots = $("guide-dots");
  dots.replaceChildren();
  steps.forEach((_, index) => {
    const dot = document.createElement("span");
    dot.className = "guide-dot" + (index === guideStep ? " on" : "");
    dots.append(dot);
  });
}

function openGuide() {
  guideStep = 0;
  renderGuide();
  $("guide").hidden = false;
}

function closeGuide(persist) {
  if (persist) {
    try {
      localStorage.setItem(GUIDE_KEY, "1");
    } catch {
      /* storage may be unavailable */
    }
  }
  $("guide").hidden = true;
}

function payPrefill() {
  const saved = readWallets();
  if (!$("pay-address").value) {
    const address = (saved.length && saved[0].address) || localStorage.getItem("solglanceAddress") || "";
    $("pay-address").value = address;
  }
  const select = $("pay-saved");
  select.replaceChildren();
  if (saved.length) {
    const placeholder = document.createElement("option");
    placeholder.value = "";
    placeholder.textContent = t("savedWallets");
    select.append(placeholder);
    for (const item of saved) {
      const option = document.createElement("option");
      option.value = item.address;
      const short = item.address.slice(0, 4) + "…" + item.address.slice(-4);
      option.textContent = item.name ? item.name + " · " + short : short;
      select.append(option);
    }
    select.hidden = false;
  } else {
    select.hidden = true;
  }
  const stored = localStorage.getItem("solglancePayFiat") || "USD";
  $("pay-fiat").value = PAY_FIATS.includes(stored) ? stored : "USD";
  paintPayAddress();
}

function validPayAddress(text) {
  try {
    return b58decodeBytes(String(text || "").trim()).length === 32;
  } catch {
    return false;
  }
}

function paintPayAddress() {
  const input = $("pay-address");
  const address = input.value.trim();
  const locked = validPayAddress(address) && !state.pay.addrEdit;
  input.closest(".payaddr").hidden = locked;
  $("pay-addr-locked").hidden = !locked;
  if (!locked) return;
  const match = readWallets().find((item) => item.address === address);
  const name = $("pay-addr-name");
  name.textContent = (match && match.name) || "";
  name.hidden = !name.textContent;
  const short = $("pay-addr-short");
  short.textContent = shortAddr(address);
  short.title = address;
}

function lockPayAddress() {
  if (!validPayAddress($("pay-address").value)) return;
  state.pay.addrEdit = false;
  paintPayAddress();
}

const B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const B58_INDEX = (() => {
  const map = {};
  for (let i = 0; i < B58.length; i += 1) map[B58[i]] = i;
  return map;
})();
const DEVNET_SYSTEM_PROGRAM = new Uint8Array(32);

function b58encodeBytes(bytes) {
  let zeros = 0;
  while (zeros < bytes.length && bytes[zeros] === 0) zeros += 1;
  let number = 0n;
  for (const byte of bytes) number = number * 256n + BigInt(byte);
  let out = "";
  while (number > 0n) {
    out = B58[Number(number % 58n)] + out;
    number /= 58n;
  }
  return "1".repeat(zeros) + out;
}

function b58decodeBytes(text) {
  let zeros = 0;
  while (zeros < text.length && text[zeros] === "1") zeros += 1;
  let number = 0n;
  for (const character of text) {
    const index = B58_INDEX[character];
    if (index === undefined) throw new Error("b58");
    number = number * 58n + BigInt(index);
  }
  const out = [];
  while (number > 0n) {
    out.unshift(Number(number % 256n));
    number /= 256n;
  }
  return new Uint8Array([...new Array(zeros).fill(0), ...out]);
}

function bytesToBase64(bytes) {
  let text = "";
  for (const byte of bytes) text += String.fromCharCode(byte);
  return btoa(text);
}

async function devnetKeypair() {
  try {
    if (!window.crypto || !crypto.subtle) return null;
    const pair = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
    const raw = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey));
    return {
      publicKey: raw,
      sign: async (message) => new Uint8Array(await crypto.subtle.sign({ name: "Ed25519" }, pair.privateKey, message)),
    };
  } catch {
    return null;
  }
}

let devnetWallet = null;

async function devnetBalance(address) {
  const data = await api("/api/devnet/balance?address=" + encodeURIComponent(address));
  return Number(data.lamports) || 0;
}

async function devnetSendPayment(key) {
  const request = state.pay.remainder
    ? { reference: state.pay.remainder.reference, amount: state.pay.remainder.amount }
    : { reference: state.pay.reference, amount: state.pay.amount };
  const { blockhash } = await api("/api/devnet/blockhash");
  const blockhashBytes = b58decodeBytes(blockhash);
  if (blockhashBytes.length !== 32) throw new Error("blockhash");
  const recipientBytes = b58decodeBytes(state.pay.recipient);
  const referenceBytes = b58decodeBytes(request.reference);
  const lamports = Math.round(Number(request.amount) * 1e9);
  const data = new Uint8Array(12);
  const view = new DataView(data.buffer);
  view.setUint32(0, 2, true);
  view.setBigUint64(4, BigInt(lamports), true);
  const bytes = [];
  const push = (value) => {
    if (value instanceof Uint8Array) bytes.push(...value);
    else if (Array.isArray(value)) bytes.push(...value);
    else bytes.push(value);
  };
  push([1, 0, 2]); // one signer, no readonly signers, two readonly unsigned
  push([4]); // account keys
  push(key.publicKey);
  push(recipientBytes);
  push(DEVNET_SYSTEM_PROGRAM);
  push(referenceBytes);
  push(blockhashBytes);
  push([1]); // one instruction
  push([2]); // program id index (system)
  push([2]); // two accounts
  push([0, 1]);
  push([12]);
  push(data);
  const message = new Uint8Array(bytes);
  const signature = await key.sign(message);
  const transaction = new Uint8Array(1 + signature.length + message.length);
  transaction[0] = 1;
  transaction.set(signature, 1);
  transaction.set(message, 1 + signature.length);
  const sent = await api("/api/devnet/send", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ tx: bytesToBase64(transaction) }),
  });
  return sent;
}

function showDevnetFund(key) {
  const panel = $("devnet-fund");
  $("devnet-fund-text").textContent = t("devnetAirdropFailed") + " " + t("devnetFund");
  $("devnet-fund-addr").textContent = b58encodeBytes(key.publicKey);
  panel.hidden = false;
}

function devnetPayAmount() {
  return Number(state.pay.remainder ? state.pay.remainder.amount : state.pay.amount) || 0;
}

function devnetNeedLamports() {
  return Math.ceil((devnetPayAmount() + 0.001) * 1e9);
}

async function devnetAwaitSignature(signature) {
  for (let attempt = 0; attempt < 60; attempt += 1) {
    const status = await api("/api/devnet/txstatus?signature=" + encodeURIComponent(signature));
    if (status.err) return false;
    if (status.confirmed) return true;
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  return false;
}

async function devnetCancelFund(ticket) {
  if (!ticket) return;
  try {
    await api("/api/devnet/fund/cancel", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ticket }),
    });
  } catch {
    /* a pending ticket expires on its own */
  }
}

async function devnetConfirmFund(ticket) {
  if (!ticket) return;
  try {
    await api("/api/devnet/fund/confirm", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ticket }),
    });
  } catch {
    /* the spend stays pending and expires without counting */
  }
}

function payTestWalletError(error) {
  const code = error && error.code;
  if (code === "amount_too_large") {
    payToast(t("devnetAmountTooLarge"));
    return;
  }
  if (code === "fund_limit") {
    const minutes = Math.max(1, Math.ceil(Number(error.retryAfter || 3600) / 60));
    payToast(fill(t("devnetFundLimit"), { min: formatNum(minutes) }));
    return;
  }
  if (code === "faucet_empty") {
    payToast(t("devnetFaucetEmpty"));
    if (devnetWallet) showDevnetFund(devnetWallet);
    return;
  }
  if (code === "faucet_low") {
    payToast(t("devnetFaucetLow"));
    if (devnetWallet) showDevnetFund(devnetWallet);
    return;
  }
  if (code === "faucet_off") {
    if (devnetWallet) showDevnetFund(devnetWallet);
    return;
  }
  if (devnetWallet) showDevnetFund(devnetWallet);
}

async function payTestWallet() {
  if (!state.pay.url || state.pay.network !== "devnet") return;
  if (state.pay.token !== "SOL") {
    payToast(t("devnetSolOnly"));
    return;
  }
  const key = devnetWallet || (await devnetKeypair());
  if (!key) {
    payToast(t("devnetWalletUnsupported"));
    return;
  }
  devnetWallet = key;
  const button = $("pay-test-wallet");
  button.disabled = true;
  let ticket = "";
  try {
    const payer = b58encodeBytes(key.publicKey);
    const need = devnetNeedLamports();
    let balance = await devnetBalance(payer);
    if (balance < need) {
      const funded = await api("/api/devnet/fund", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ address: payer, network: "devnet", amount: String(devnetPayAmount()) }),
      });
      ticket = String(funded.ticket || "");
      const signature = String(funded.signature || "");
      const landed = signature ? await devnetAwaitSignature(signature) : false;
      balance = landed ? await devnetBalance(payer) : 0;
      if (!landed || balance < need) {
        await devnetCancelFund(ticket);
        ticket = "";
        showDevnetFund(key);
        return;
      }
    }
    $("devnet-fund").hidden = true;
    await devnetSendPayment(key);
    await devnetConfirmFund(ticket);
    ticket = "";
    payToast(t("payWaiting"));
  } catch (error) {
    await devnetCancelFund(ticket);
    payTestWalletError(error);
  } finally {
    button.disabled = false;
  }
}

async function devnetFundCheck() {
  if (!devnetWallet) return;
  const button = $("devnet-fund-check");
  button.disabled = true;
  try {
    const balance = await devnetBalance(b58encodeBytes(devnetWallet.publicKey));
    if (balance < devnetNeedLamports()) {
      payToast(t("devnetFund"));
      return;
    }
    $("devnet-fund").hidden = true;
    await devnetSendPayment(devnetWallet);
    payToast(t("payWaiting"));
  } catch (error) {
    payTestWalletError(error);
  } finally {
    button.disabled = false;
  }
}

function solscanTx(signature, network) {
  const base = "https://solscan.io/tx/" + encodeURIComponent(signature);
  return network === "devnet" ? base + "?cluster=devnet" : base;
}

function paintNetwork() {
  document.querySelectorAll("[data-network-set]").forEach((button) => {
    button.setAttribute("aria-pressed", button.dataset.networkSet === state.network ? "true" : "false");
    const name = button.dataset.networkSet === "devnet" ? t("networkDevnet") : t("networkMain");
    button.setAttribute("aria-label", t("network") + ": " + name);
  });
  const active = state.pay.references.length ? state.pay.network : state.network;
  const badge = $("pay-devnet");
  if (badge) badge.hidden = active !== "devnet";
  const testButton = $("pay-test-wallet");
  if (testButton) testButton.hidden = !(state.shell === "desk" && active === "devnet");
  const demoButton = $("pay-demo");
  if (demoButton) demoButton.hidden = !(state.shell === "desk" && active !== "devnet");
  renderAcceptTokens();
  renderPayTokens();
}

function setNetwork(network, initial = false) {
  state.network = network === "devnet" ? "devnet" : "mainnet";
  try {
    localStorage.setItem("solglanceNetwork", state.network);
  } catch {
    /* storage may be unavailable */
  }
  if (!initial && !$("pay-out").hidden) payReset();
  paintNetwork();
}

function payMoneyText(value, fiat) {
  const number = Number(value);
  if (!Number.isFinite(number)) return "";
  return new Intl.NumberFormat(locale(), { style: "currency", currency: fiat, maximumFractionDigits: 2 }).format(number);
}

// Payment times follow the place the merchant picked on Home; the machine's
// own zone is only the fallback.
function payTimeZone() {
  const tz = state.weather && state.weather.timezone;
  if (!tz) return undefined;
  try {
    new Intl.DateTimeFormat("en", { timeZone: tz });
    return tz;
  } catch {
    return undefined;
  }
}

function payRateText(rate, fiat) {
  const price = Number(rate);
  if (!Number.isFinite(price) || price <= 0) return "";
  if (price >= 1) return payMoneyText(price, fiat);
  return new Intl.NumberFormat(locale(), { style: "currency", currency: fiat, maximumSignificantDigits: 4 }).format(price);
}

function payRateLine(data) {
  const line = $("pay-rate-line");
  line.replaceChildren();
  let text = fill(t("payRate"), { token: data.token, price: payRateText(data.rate, data.fiat) });
  if (Number(data.price_age) > 0) {
    text += " · " + fill(t("payPriceAge"), { s: formatNum(Number(data.price_age)) });
  }
  text += " · ";
  const link = document.createElement("a");
  link.href = "https://www.coingecko.com/";
  link.target = "_blank";
  link.rel = "noopener";
  link.textContent = t("paySource");
  line.append(document.createTextNode(text), link);
}

function payToast(text) {
  stopAlertChime();
  const toast = $("alert-toast");
  if (!toast) return;
  $("alert-toast-text").textContent = text;
  toast.hidden = false;
  toastIsAlert = false;
  clearTimeout(alertToastTimer);
  clearTimeout(payToastTimer);
  payToastTimer = setTimeout(() => {
    toast.hidden = true;
  }, 1600);
}

function payCollapse(collapse) {
  $("pay-form").hidden = collapse;
  $("pay-summary").hidden = !collapse;
  document.querySelector("#panel-pay .pay-lead").hidden = collapse;
}

function payTick() {
  if (!state.pay.quoteUntil) return;
  const left = Math.max(0, Math.ceil((state.pay.quoteUntil - Date.now()) / 1000));
  const timer = $("pay-timer");
  if (left > 0) {
    timer.hidden = false;
    $("pay-expired").hidden = true;
    $("pay-timer-num").textContent = left >= 60 ? Math.floor(left / 60) + ":" + String(left % 60).padStart(2, "0") : formatNum(left);
    const ring = $("pay-ring-fg");
    const span = state.pay.quoteSpan || 60;
    if (ring) ring.style.strokeDashoffset = String(PAY_RING * (1 - Math.min(1, left / span)));
    if (state.pay.quotedAt) {
      const age = Math.max(0, Math.floor((Date.now() - state.pay.quotedAt) / 1000));
      $("pay-fresh").textContent = fill(t("payFreshLine"), { s: formatNum(age) });
    }
  } else {
    timer.hidden = true;
    $("pay-expired").hidden = false;
  }
}

function stopPayWatch() {
  if (state.pay.poll) clearInterval(state.pay.poll);
  if (state.pay.tick) clearInterval(state.pay.tick);
  state.pay.poll = null;
  state.pay.tick = null;
}

function soundEnabled() {
  try {
    return localStorage.getItem("solglanceMuted") !== "1";
  } catch {
    return true;
  }
}

function payChime() {
  if (!soundEnabled()) return;
  try {
    const ctx = getAudioContext();
    if (!ctx) return;
    const now = ctx.currentTime;
    [880, 1318].forEach((freq, index) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      const at = now + index * 0.13;
      osc.frequency.value = freq;
      gain.gain.setValueAtTime(0.0001, at);
      gain.gain.exponentialRampToValueAtTime(0.07, at + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, at + 0.2);
      osc.connect(gain).connect(ctx.destination);
      osc.start(at);
      osc.stop(at + 0.22);
    });
  } catch {
    /* no audio output is fine */
  }
}

// Oscillators of the current alert chime, kept so the repeats can be cut short.
let alertChimeNodes = [];

function stopAlertChime() {
  for (const node of alertChimeNodes) {
    try {
      node.stop();
    } catch {
      /* already stopped */
    }
  }
  alertChimeNodes = [];
}

// Price alert: a 3-note rising bell (E6, A6, C#7), louder and longer than the 2-note payment chime.
// It rings 3 times in a row, 1.3 s apart, so each ring (about 1.2 s) finishes before the next starts.
function alertChime() {
  stopAlertChime();
  if (!soundEnabled()) return;
  try {
    const ctx = getAudioContext();
    if (!ctx) return;
    const base = ctx.currentTime + 0.01;
    for (let ring = 0; ring < 3; ring += 1) {
      const start = base + ring * 1.3;
      [1318.51, 1760.0, 2217.46].forEach((freq, index) => {
        const at = start + index * 0.16;
        const length = index === 2 ? 0.9 : 0.5;
        [
          ["sine", freq, 0.16, length],
          ["triangle", freq * 2, 0.04, length * 0.5],
        ].forEach(([type, hz, peak, dur]) => {
          const osc = ctx.createOscillator();
          const gain = ctx.createGain();
          osc.type = type;
          osc.frequency.value = hz;
          gain.gain.setValueAtTime(0.0001, at);
          gain.gain.exponentialRampToValueAtTime(peak, at + 0.012);
          gain.gain.exponentialRampToValueAtTime(0.0001, at + dur);
          osc.connect(gain).connect(ctx.destination);
          osc.start(at);
          osc.stop(at + dur + 0.02);
          alertChimeNodes.push(osc);
        });
      });
    }
  } catch {
    /* no audio output is fine */
  }
}

function payPaid(payment) {
  const token = payment.token || state.pay.token;
  const demo = !!payment.demo;
  const reference = state.pay.reference;
  const late = state.pay.quoteUntil > 0 && Date.now() > state.pay.quoteUntil;
  state.pay.reference = "";
  state.pay.quoteUntil = 0;
  state.pay.paid = {
    amount: payment.amount,
    token,
    signature: String(payment.signature || ""),
    demo,
  };
  $("pay-head").hidden = true;
  $("pay-qr-wrap").hidden = true;
  $("pay-status").textContent = "";
  $("pay-paid-title").textContent = late ? t("payPaidLate") : t("payPaidTitle");
  $("pay-paid-requested").textContent = fill(t("payRequestedLine"), {
    amount: state.pay.amount,
    token,
    fiat: payMoneyText(state.pay.fiatAmount, state.pay.fiat),
  });
  $("pay-paid-amount").textContent = fill(t("payReceivedLine"), { amount: payment.amount, token });
  const extra = String(payment.extra || "");
  $("pay-paid-extra").hidden = !extra || Number(extra) <= 0;
  $("pay-paid-extra").textContent = extra ? fill(t("payExtra"), { extra }) : "";
  $("pay-paid-demo").hidden = !demo;
  const label = state.pay.label || "";
  $("pay-paid-label").hidden = !label;
  $("pay-paid-label").textContent = label;
  const settled = state.pay.references.filter((row) => Number(state.pay.parts[row.reference]) > 0);
  const lastSig = settled.length ? String(state.pay.signatures[settled[settled.length - 1].reference] || "") : String(payment.signature || "");
  const txCount = settled.length || (lastSig ? 1 : 0);
  const link = $("pay-paid-sig");
  if (lastSig && !demo) {
    link.href = solscanTx(lastSig, state.pay.network);
    link.textContent = t("payViewTx");
    link.hidden = false;
  } else {
    link.hidden = true;
  }
  const countEl = $("pay-paid-txcount");
  if (!demo && txCount > 1) {
    countEl.textContent = "· " + tn("payTxCount", txCount, { count: formatNum(txCount) });
    countEl.hidden = false;
  } else {
    countEl.hidden = true;
  }
  payChime();
  if (!demo && reference) recordPayment(reference, token, payment);
  const blockTime = Number(payment.block_time) > 0 ? Number(payment.block_time) * 1000 : Date.now();
  try {
    $("pay-paid-time").textContent = new Intl.DateTimeFormat(locale(), { hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone: payTimeZone() }).format(new Date(blockTime));
  } catch {
    $("pay-paid-time").textContent = "";
  }
  const block = $("pay-paid");
  block.hidden = false;
  block.classList.remove("paid-in");
  void block.offsetWidth;
  block.classList.add("paid-in");
}

function payCancel() {
  if ($("pay-summary").hidden) return;
  const reference = state.pay.reference;
  stopPayWatch();
  if (payChannel) payChannel.postMessage({ type: "cancel", reference });
  payReset();
  lockPayAddress();
}

function payReset() {
  stopPayWatch();
  state.pay.url = "";
  state.pay.reference = "";
  state.pay.amount = "";
  state.pay.fiatAmount = "";
  state.pay.quoteUntil = 0;
  state.pay.shareUntil = 0;
  state.pay.shared = false;
  state.pay.paid = null;
  state.pay.parts = {};
  state.pay.signatures = {};
  state.pay.references = [];
  state.pay.remainder = null;
  state.pay.creatingRemainder = false;
  state.pay.quotedAt = 0;
  state.pay.watchedAt = 0;
  $("pay-fresh").textContent = "";
  $("pay-refresh").disabled = false;
  $("pay-out").hidden = true;
  $("devnet-fund").hidden = true;
  $("pay-token-logo").hidden = true;
  state.pay.quoteSpan = 0;
  $("pay-paid").hidden = true;
  $("pay-paid").classList.remove("paid-in");
  hidePartial();
  $("pay-paid-extra").hidden = true;
  $("pay-head").hidden = false;
  $("pay-qr-wrap").hidden = false;
  $("pay-timer").hidden = false;
  $("pay-expired").hidden = true;
  $("pay-timer-num").textContent = "";
  $("pay-error").hidden = true;
  $("pay-status").textContent = "";
  $("pay-summary-text").textContent = "";
  // The note describes one order; the shop name and the address are the merchant's.
  $("pay-message").value = "";
  payCollapse(false);
  $("pay-amount").focus();
}

function payWrapText(ctx, text, maxWidth, maxLines) {
  const words = String(text).split(/\s+/).filter(Boolean);
  const lines = [];
  let line = "";
  for (const word of words) {
    const probe = line ? line + " " + word : word;
    if (ctx.measureText(probe).width <= maxWidth) {
      line = probe;
      continue;
    }
    if (line) lines.push(line);
    line = word;
    if (lines.length === maxLines) break;
  }
  if (line && lines.length < maxLines) lines.push(line);
  return lines.slice(0, maxLines);
}

function loadLogoImage(symbol) {
  const src = tokenLogo(symbol);
  if (!src) return Promise.resolve(null);
  return new Promise((resolve) => {
    const image = new Image();
    const done = () => resolve(image.naturalWidth ? image : null);
    image.onload = done;
    image.onerror = () => resolve(null);
    setTimeout(() => resolve(null), 2500);
    image.src = src;
  });
}

async function payInvoiceBlob() {
  if (document.fonts && document.fonts.ready) {
    try {
      await document.fonts.ready;
    } catch {
      /* fall back to the system font */
    }
  }
  const W = 380;
  const H = 440;
  const pad = 24;
  const scale = 2;
  const canvas = document.createElement("canvas");
  canvas.width = W * scale;
  canvas.height = H * scale;
  const ctx = canvas.getContext("2d");
  ctx.scale(scale, scale);
  const rtl = document.documentElement.dir === "rtl";
  ctx.direction = rtl ? "rtl" : "ltr";
  ctx.textBaseline = "top";
  const align = rtl ? "right" : "left";
  const x = rtl ? W - pad : pad;
  const inner = W - pad * 2;
  const font = (weight, size) => `${weight} ${size}px Vazirmatn, system-ui, sans-serif`;

  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, W, H);
  if (ctx.roundRect) {
    ctx.strokeStyle = "#e2e7ee";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.roundRect(0.5, 0.5, W - 1, H - 1, 16);
    ctx.stroke();
  }

  ctx.textAlign = align;
  const shop = shopName();
  const label = $("pay-label").value.trim();
  let top = pad;
  if (state.pay.network === "devnet") {
    ctx.fillStyle = "#b07d1e";
    ctx.font = font(800, 10);
    ctx.fillText(t("devnetBadge"), x, top);
    top += 16;
  }
  ctx.fillStyle = "#1a2230";
  ctx.font = font(700, 20);
  ctx.fillText(shop || label || t("payInvoice"), x, top + 2);

  let y = top + 32;
  if (shop && label) {
    ctx.fillStyle = "#3f6f8f";
    ctx.font = font(600, 13);
    ctx.fillText(label, x, y);
    y += 20;
  }
  const message = $("pay-message").value.trim();
  if (message) {
    ctx.font = font(400, 13);
    ctx.fillStyle = "#6b7482";
    for (const line of payWrapText(ctx, message, inner, 2)) {
      ctx.fillText(line, x, y);
      y += 18;
    }
    y += 6;
  }

  ctx.textAlign = align;
  ctx.fillStyle = "#1a2230";
  ctx.font = font(700, 30);
  ctx.fillText(payMoneyText(state.pay.fiatAmount, state.pay.fiat), x, y);
  y += 40;
  ctx.fillStyle = "#3f6f8f";
  ctx.font = font(600, 14);
  const tokenLine = state.pay.amount + " " + state.pay.token;
  const logo = await loadLogoImage(state.pay.token);
  if (logo) {
    const size = 20;
    if (rtl) {
      ctx.drawImage(logo, W - pad - size, y - 2, size, size);
      ctx.fillText(tokenLine, x - size - 6, y);
    } else {
      ctx.drawImage(logo, pad, y - 2, size, size);
      ctx.fillText(tokenLine, x + size + 6, y);
    }
  } else {
    ctx.fillText(tokenLine, x, y);
  }
  y += 26;

  const qr = window.qrcode(0, "M");
  qr.addData(state.pay.url);
  qr.make();
  const count = qr.getModuleCount();
  const quiet = 4;
  const target = Math.min(216, inner);
  const cell = Math.max(1, Math.floor(target / (count + quiet * 2)));
  const qrSize = cell * (count + quiet * 2);
  const qx = (W - qrSize) / 2;
  const qy = y;
  ctx.fillStyle = "#000000";
  for (let row = 0; row < count; row += 1) {
    for (let col = 0; col < count; col += 1) {
      if (qr.isDark(row, col)) {
        ctx.fillRect(qx + (quiet + col) * cell, qy + (quiet + row) * cell, cell, cell);
      }
    }
  }
  y = qy + qrSize + 10;

  ctx.textAlign = "center";
  ctx.fillStyle = "#6b7482";
  ctx.font = font(400, 12);
  ctx.fillText(t("payScanAny"), W / 2, y);
  y += 18;
  const when = new Intl.DateTimeFormat(locale(), { hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone: payTimeZone() }).format(new Date(state.pay.shareUntil));
  ctx.fillText(fill(t("payValidUntil"), { time: when }), W / 2, y);
  y += 18;
  ctx.fillText(t("paySource"), W / 2, y);

  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("blob"))), "image/png");
  });
}

async function paySaveImage() {
  if (!state.pay.url) return;
  state.pay.shared = true;
  if (!state.pay.poll) startPayWatch();
  try {
    const blob = await payInvoiceBlob();
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.download = "payment-request.png";
    link.href = url;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
    payToast(t("paySaved"));
  } catch {
    payToast(t("payFailed"));
  }
}

function payShowCustomer() {
  if (!state.pay.url) return;
  const query = new URLSearchParams({
    url: state.pay.url,
    recipient: state.pay.recipient,
    amount: state.pay.amount,
    token: state.pay.token,
    fiat: state.pay.fiat,
    fiat_amount: state.pay.fiatAmount,
    reference: state.pay.reference,
    created_at: String(Math.floor((state.pay.quotedAt || Date.now()) / 1000)),
    label: $("pay-label").value.trim(),
    message: $("pay-message").value.trim(),
    until: String(state.pay.shareUntil),
    quote_until: String(state.pay.quoteUntil),
    rate: String(state.pay.rate || ""),
    price_age: String(state.pay.priceAge || 0),
    tokens: acceptedTokens().join(","),
    shop: shopName(),
    network: state.pay.network,
    lang: state.lang,
    tz: payTimeZone() || "",
  });
  const win = window.open("customer.html?" + query.toString(), "solglance-customer", "popup=yes,width=520,height=840");
  // WebView2 returns null here: the desktop host opens the borderless customer
  // window itself and never hands a handle back, so a null is not a failure.
  if (!win && !(window.chrome && window.chrome.webview)) payToast(t("payFailed"));
}

function paySummaryText() {
  const label = String(state.pay.label || "").trim();
  const body = state.pay.amount + " " + state.pay.token + " · " + payMoneyText(state.pay.fiatAmount, state.pay.fiat);
  return label ? label + " · " + body : body;
}

function applyCustomerSwitch(data) {
  const token = String(data.token || "").toUpperCase();
  if (!data.reference || !tokenInfo(token)) return;
  const scroller = document.querySelector(".main");
  if (scroller) scroller.scrollTop = 0;
  state.pay.reference = data.reference;
  state.pay.url = data.url || state.pay.url;
  state.pay.amount = String(data.amount || state.pay.amount);
  state.pay.token = token;
  state.pay.rate = Number(data.rate) || 0;
  state.pay.priceAge = Number(data.price_age) || 0;
  state.pay.parts = {};
  state.pay.signatures = {};
  state.pay.remainder = null;
  state.pay.shared = false;
  state.pay.references = [{ reference: state.pay.reference, amount: state.pay.amount }];
  const valid = Number(data.expires_in) || payValiditySeconds(token);
  const expiresAt = Number(data.expires_at) > 0 ? Number(data.expires_at) : Date.now() + valid * 1000;
  state.pay.quoteSpan = valid;
  state.pay.quotedAt = Number(data.created_at) > 0 ? Number(data.created_at) * 1000 : Date.now();
  state.pay.quoteUntil = expiresAt;
  state.pay.shareUntil = expiresAt;
  $("pay-amount-out").textContent = state.pay.amount + " " + token;
  paintTokenLogo($("pay-token-logo"), token);
  if (data.rate != null && Number(data.rate) > 0) {
    payRateLine({
      token,
      rate: data.rate,
      fiat: state.pay.fiat,
      price_age: Number(data.price_age) || 0,
    });
  } else {
    $("pay-rate-line").replaceChildren();
  }
  $("pay-summary-text").textContent = paySummaryText();
  $("pay-paid").hidden = true;
  $("pay-head").hidden = false;
  $("pay-qr-wrap").hidden = false;
  if (window.qrcode && state.pay.url) drawQr(state.pay.url, "pay-qr");
  startPayWatch();
}

if (payChannel) {
  payChannel.onmessage = (event) => {
    const data = event.data || {};
    if (data.type === "switch" && !data.fromWidget) applyCustomerSwitch(data);
  };
}

function paySimulate() {
  if (!state.pay.url) return;
  stopPayWatch();
  const payment = {
    amount: state.pay.amount,
    token: state.pay.token,
    signature: "",
    block_time: Math.floor(Date.now() / 1000),
    demo: true,
  };
  payPaid(payment);
  if (payChannel) payChannel.postMessage({ type: "demo-paid", amount: payment.amount, token: payment.token });
}

function paintPayHighlight(address) {
  const section = $("tx-section");
  const list = $("txs");
  if (!section || !list) return;
  let banner = document.getElementById("pay-banner");
  const mark = state.pay.highlight;
  if (!mark || mark.address !== address) {
    if (banner) banner.remove();
    return;
  }
  if (!banner) {
    banner = document.createElement("div");
    banner.id = "pay-banner";
    banner.className = "paybanner";
    section.insertBefore(banner, list);
  }
  banner.replaceChildren();
  const line = document.createElement("p");
  line.className = "paybanner-line";
  const title = document.createElement("b");
  title.textContent = mark.title + " · +" + mark.amount + " " + mark.token;
  line.append(title);
  banner.append(line);
  if (mark.demo) {
    const tag = document.createElement("span");
    tag.className = "paybanner-tag";
    tag.textContent = t("demoTag");
    banner.append(tag);
  } else if (mark.signature) {
    const link = document.createElement("a");
    link.href = solscanTx(mark.signature, mark.network);
    link.target = "_blank";
    link.rel = "noopener";
    link.dir = "ltr";
    link.textContent = mark.signature.slice(0, 8) + "…" + mark.signature.slice(-6);
    banner.append(link);
  }
}

function paySeeInWallet() {
  const address = state.pay.recipient;
  if (!address) return;
  const paid = state.pay.paid || {};
  state.pay.highlight = {
    address,
    signature: paid.signature || "",
    network: state.pay.network,
    amount: paid.amount || state.pay.amount,
    token: paid.token || state.pay.token,
    title: $("pay-label").value.trim() || t("payInvoice"),
    demo: !!paid.demo,
  };
  state.walletView = address;
  state.value = null;
  setTab("wallet");
}

function hidePartial() {
  state.pay.underpaid = null;
  $("pay-partial").hidden = true;
  $("pay-partial-text").textContent = "";
}

function showPartial(data) {
  state.pay.underpaid = data;
  $("pay-partial-text").textContent = fill(t("payUnderpaid"), {
    got: data.amount,
    want: data.requested,
    token: data.token,
    short: data.shortfall,
  });
  $("pay-partial").hidden = false;
}

function payTolerance(token) {
  return 10 ** -tokenDecimals(token);
}

function payCeil(value, token) {
  const digits = tokenDecimals(token);
  const factor = 10 ** digits;
  let text = (Math.ceil(Number(value) * factor - 1e-6) / factor).toFixed(digits);
  if (text.includes(".")) text = text.replace(/0+$/, "").replace(/\.$/, "");
  return text;
}

function payFormat(value, token) {
  const digits = Math.min(9, tokenDecimals(token));
  const [whole, frac = ""] = Number(value).toFixed(digits).split(".");
  const trimmed = frac.replace(/0+$/, "");
  if (!trimmed) return whole;
  return whole + "." + (trimmed.length < 2 ? trimmed.padEnd(2, "0") : trimmed);
}

function payTotal() {
  return Object.values(state.pay.parts).reduce((sum, value) => sum + (Number(value) || 0), 0);
}

function payAcceptUnderpaid() {
  const total = payTotal();
  if (!(total > 0)) return;
  stopPayWatch();
  hidePartial();
  const amount = payFormat(total, state.pay.token);
  payPaid({ amount, token: state.pay.token, signature: "", accepted: true });
  if (payChannel) payChannel.postMessage({ type: "accepted", amount, token: state.pay.token });
}

async function ensureRemainder(total) {
  const requested = Number(state.pay.amount) || 0;
  const tolerance = payTolerance(state.pay.token);
  const need = requested - total;
  if (need <= tolerance) return;
  const amountText = payCeil(need, state.pay.token);
  if (state.pay.remainder && Math.abs(Number(state.pay.remainder.amount) - Number(amountText)) < tolerance / 2) return;
  if (state.pay.creatingRemainder) return;
  state.pay.creatingRemainder = true;
  try {
    const data = await api("/api/pay", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        recipient: state.pay.recipient,
        token: state.pay.token,
        token_amount: amountText,
        fiat: state.pay.fiat,
        label: $("pay-label").value.trim(),
        message: $("pay-message").value.trim(),
        reference: "",
        network: state.pay.network,
      }),
    });
    state.pay.remainder = { url: data.url, reference: data.reference, amount: data.amount };
    if (!state.pay.references.some((row) => row.reference === data.reference)) {
      state.pay.references.push({ reference: data.reference, amount: data.amount });
      if (state.pay.references.length > 3) state.pay.references.splice(1, state.pay.references.length - 3);
    }
    await loadVendorScript("vendor/qrcode-generator.js").catch(() => {});
    if (window.qrcode) drawQr(data.url, "pay-qr");
    if (payChannel) {
      payChannel.postMessage({
        type: "remainder",
        url: data.url,
        reference: data.reference,
        amount: data.amount,
        token: state.pay.token,
        requested: state.pay.amount,
        received: payFormat(total, state.pay.token),
        short: amountText,
      });
    }
  } catch {
    $("pay-status").textContent = t("paySlow");
  } finally {
    state.pay.creatingRemainder = false;
  }
}

async function payCheck() {
  if (!state.pay.references.length) return;
  if (state.tab !== "pay") {
    stopPayWatch();
    return;
  }
  // Keep every reference watched for ten minutes after the (on-screen or shared) validity ends.
  const expiry = state.pay.shared ? state.pay.shareUntil : state.pay.quoteUntil;
  const until = (expiry || state.pay.watchedAt) + PAY_MAX_WATCH_MS;
  if (Date.now() > until) {
    stopPayWatch();
    $("pay-status").textContent = t("payStopped");
    return;
  }
  let slow = false;
  let problem = null;
  for (const entry of state.pay.references.slice(0, 3)) {
    const query = new URLSearchParams({
      reference: entry.reference,
      recipient: state.pay.recipient,
      amount: entry.amount,
      token: state.pay.token,
      network: state.pay.network,
      created_at: String(Math.floor((state.pay.quotedAt || state.pay.watchedAt || Date.now()) / 1000)),
    });
    try {
      const data = await api("/api/pay/status?" + query.toString());
      if (data.state === "paid" || data.state === "underpaid") {
        const amount = Number((data.payment && data.payment.amount) || data.amount) || 0;
        state.pay.parts[entry.reference] = amount;
        state.pay.signatures[entry.reference] = (data.payment && data.payment.signature) || data.signature || "";
      } else if (data.state === "mismatch" || data.state === "failed") {
        problem = data;
      }
    } catch {
      slow = true;
    }
  }
  const requested = Number(state.pay.amount) || 0;
  const tolerance = payTolerance(state.pay.token);
  const total = payTotal();
  if (requested > 0 && total >= requested - tolerance) {
    stopPayWatch();
    hidePartial();
    const signatures = Object.values(state.pay.signatures).filter(Boolean);
    payPaid({
      amount: payFormat(total, state.pay.token),
      token: state.pay.token,
      signature: signatures.length === 1 ? signatures[0] : "",
      extra: total - requested > tolerance ? payFormat(total - requested, state.pay.token) : "",
    });
    return;
  }
  if (total > 0) {
    $("pay-refresh").disabled = true;
    showPartial({
      amount: payFormat(total, state.pay.token),
      requested: state.pay.amount,
      shortfall: payFormat(requested - total, state.pay.token),
      token: state.pay.token,
    });
    $("pay-status").textContent = "";
    $("pay-status").className = "fine paystatus";
    await ensureRemainder(total);
    return;
  }
  hidePartial();
  if (problem && problem.state === "failed") {
    $("pay-status").textContent = t("payTxFailed");
    $("pay-status").className = "fine paystatus warn";
    return;
  }
  if (problem && problem.state === "mismatch") {
    const received = problem.received || {};
    const amount = received.amount || "?";
    const symbol = received.symbol || received.token || "?";
    $("pay-status").textContent = problem.reason === "token"
      ? fill(t("payMismatchToken"), { amount, symbol, token: state.pay.token })
      : fill(t("payMismatchRecipient"), { amount, token: state.pay.token });
    $("pay-status").className = "fine paystatus warn";
    return;
  }
  if (slow) {
    // RPC trouble is not a verdict: keep waiting and say the check is slow.
    $("pay-status").textContent = t("paySlow");
    $("pay-status").className = "fine paystatus";
    return;
  }
  $("pay-status").textContent = t("payWaiting");
  $("pay-status").className = "fine paystatus";
}

function startPayWatch() {
  stopPayWatch();
  state.pay.watchedAt = Date.now();
  $("pay-status").textContent = t("payWaiting");
  $("pay-status").className = "fine paystatus";
  payTick();
  state.pay.tick = setInterval(payTick, 1000);
  state.pay.poll = setInterval(payCheck, 3000);
  payCheck();
}

async function payQuote(keepReference) {
  const button = $("pay-create");
  $("pay-error").hidden = true;
  button.disabled = true;
  try {
    const body = {
      recipient: $("pay-address").value.trim(),
      fiat_amount: $("pay-amount").value.trim(),
      fiat: $("pay-fiat").value,
      token: state.pay.pick,
      label: $("pay-label").value.trim(),
      message: $("pay-message").value.trim(),
      reference: keepReference && state.pay.reference ? state.pay.reference : "",
      network: state.network,
    };
    try {
      localStorage.setItem("solglancePayFiat", body.fiat);
    } catch {
      /* storage may be unavailable */
    }
    const data = await api("/api/pay", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    await loadVendorScript("vendor/qrcode-generator.js").catch(() => {});
    state.pay.url = data.url;
    state.pay.reference = data.reference;
    state.pay.recipient = body.recipient;
    state.pay.amount = data.amount;
    state.pay.token = data.token;
    state.pay.fiat = data.fiat;
    state.pay.fiatAmount = body.fiat_amount;
    state.pay.label = body.label;
    state.pay.rate = Number(data.rate) || 0;
    state.pay.priceAge = Number(data.price_age) || 0;
    state.pay.network = data.network === "devnet" ? "devnet" : "mainnet";
    paintNetwork();
    if (!keepReference) state.pay.shared = false;
    state.pay.parts = {};
    state.pay.signatures = {};
    state.pay.remainder = null;
    state.pay.creatingRemainder = false;
    state.pay.references = [{ reference: data.reference, amount: data.amount }];
    state.pay.quotedAt = Date.now();
    $("pay-refresh").disabled = false;
    const valid = Number(data.expires_in) || payValiditySeconds(data.token);
    state.pay.quoteSpan = valid;
    state.pay.shareUntil = Date.now() + (Number(data.share_validity) || valid) * 1000;
    state.pay.quoteUntil = Date.now() + valid * 1000;
    $("pay-out").hidden = false;
    $("pay-paid").hidden = true;
    $("pay-head").hidden = false;
    $("pay-qr-wrap").hidden = false;
    $("pay-amount-out").textContent = data.amount + " " + data.token;
    paintTokenLogo($("pay-token-logo"), data.token);
    payRateLine(data);
    lockPayAddress();
    $("pay-summary-text").textContent = paySummaryText();
    payCollapse(true);
    if (window.qrcode) drawQr(data.url, "pay-qr");
    startPayWatch();
    if (payChannel) {
      payChannel.postMessage({
        type: "switch",
        reference: data.reference,
        amount: data.amount,
        token: data.token,
        url: data.url,
        rate: data.rate,
        price_age: data.price_age,
        fiat_amount: body.fiat_amount,
        label: body.label,
        message: body.message,
        tz: payTimeZone() || "",
        expires_in: valid,
        expires_at: state.pay.shareUntil,
        created_at: Math.floor(state.pay.quotedAt / 1000),
        fromWidget: true,
      });
    }
    // Show the new request from the top: the summary row must never start
    // clipped under the tab bar.
    const scroller = document.querySelector(".main");
    if (scroller) scroller.scrollTop = 0;
  } catch (err) {
    $("pay-error").hidden = false;
    $("pay-error").textContent = errorText(err);
    if (!keepReference) {
      stopPayWatch();
      $("pay-out").hidden = true;
    }
  } finally {
    button.disabled = marketOffline();
  }
}

function setTab(tab) {
  state.tab = tab;
  syncConnBanner();
  $("panel-home").hidden = tab !== "home";
  $("panel-wallet").hidden = tab !== "wallet";
  $("panel-pay").hidden = tab !== "pay";
  $("panel-what").hidden = tab !== "what";
  $("panel-sol").hidden = tab !== "sol";
  $("panel-learn").hidden = tab !== "learn";
  // The widget paints the clock as a host overlay, so it has to be retired on
  // this frame; waiting for the next loop tick trails it over the new tab.
  // Coming back, show() puts it up with the tab instead of a beat later.
  if (homeClock) {
    if (tab === "home") homeClock.show();
    else homeClock.hide();
  }
  if (tab !== "pay") stopPayWatch();
  if (tab === "pay") {
    payPrefill();
    renderPayToday();
  }
  const scroller = document.querySelector(".main");
  if (scroller) scroller.scrollTop = 0;
  if (tab === "wallet" && state.walletView && !state.value && !$("show").disabled) {
    if (state.walletView === "all") loadAllWallets(false);
    else {
      $("address").value = state.walletView;
      lookup(false);
    }
  } else if (tab === "wallet" && state.value && state.walletView && state.walletView !== "all") {
    loadTxs(state.walletView, state.req, true);
  }
  if (tab === "home") refreshHomeSoon();
  $("tab-home").setAttribute("aria-selected", tab === "home" ? "true" : "false");
  $("tab-wallet").setAttribute("aria-selected", tab === "wallet" ? "true" : "false");
  $("tab-pay").setAttribute("aria-selected", tab === "pay" ? "true" : "false");
  $("tab-what").setAttribute("aria-selected", tab === "what" ? "true" : "false");
  $("tab-sol").setAttribute("aria-selected", tab === "sol" ? "true" : "false");
  $("help").setAttribute("aria-pressed", tab === "learn" ? "true" : "false");
  if (tab === "sol") {
    loadMovers(state.moversAt != null && Date.now() - state.moversAt > 300000);
    loadEco(state.ecoAt != null && Date.now() - state.ecoAt > 120000);
  }
}

const WEATHER_KEYS = [
  [[0], "wClear"],
  [[1, 2], "wPartly"],
  [[3], "wCloudy"],
  [[45, 48], "wFog"],
  [[51, 52, 53, 54, 55, 56, 57], "wDrizzle"],
  [[61, 62, 63, 64, 65, 66, 67, 80, 81, 82], "wRain"],
  [[71, 72, 73, 74, 75, 76, 77, 85, 86], "wSnow"],
  [[95, 96, 97, 98, 99], "wStorm"],
];

function weatherKey(code) {
  for (const [codes, key] of WEATHER_KEYS) if (codes.includes(code)) return key;
  return "wCloudy";
}

function weatherGlyph(code, isDay) {
  const sun = '<circle cx="9" cy="9" r="3.2"/><g><line x1="9" y1="1.8" x2="9" y2="3.4"/><line x1="9" y1="14.6" x2="9" y2="16.2"/><line x1="1.8" y1="9" x2="3.4" y2="9"/><line x1="14.6" y1="9" x2="16.2" y2="9"/><line x1="3.9" y1="3.9" x2="5" y2="5"/><line x1="13" y1="13" x2="14.1" y2="14.1"/><line x1="14.1" y1="3.9" x2="13" y2="5"/><line x1="5" y1="13" x2="3.9" y2="14.1"/></g>';
  const moon = '<path d="M12.4 11.2A5.4 5.4 0 0 1 6.8 4.4a5.7 5.7 0 1 0 5.6 6.8z"/>';
  const cloud = '<path d="M5.4 13.4h7.4a2.5 2.5 0 0 0 .3-5 3.9 3.9 0 0 0-7.5 1 2.1 2.1 0 0 0-.2 4z"/>';
  const partly = '<circle cx="6.2" cy="6" r="2.3"/><g><line x1="6.2" y1="1.6" x2="6.2" y2="2.6"/><line x1="1.8" y1="6" x2="2.8" y2="6"/><line x1="3.2" y1="3" x2="3.9" y2="3.7"/></g><path d="M6.6 14.4h6.6a2.3 2.3 0 0 0 .3-4.6 3.5 3.5 0 0 0-6.7.9 2 2 0 0 0-.2 3.7z"/>';
  const fog = '<line x1="2.8" y1="6.4" x2="15.2" y2="6.4"/><line x1="4.6" y1="9.4" x2="13.4" y2="9.4"/><line x1="2.8" y1="12.4" x2="15.2" y2="12.4"/>';
  const rain = cloud + '<line x1="6.6" y1="15" x2="6.6" y2="16.6"/><line x1="9.6" y1="15" x2="9.6" y2="16.6"/>';
  const snow = cloud + '<g><line x1="6" y1="14.8" x2="6" y2="16.4"/><line x1="5.2" y1="15.6" x2="6.8" y2="15.6"/><line x1="11.8" y1="14.8" x2="11.8" y2="16.4"/><line x1="11" y1="15.6" x2="12.6" y2="15.6"/></g>';
  const storm = cloud + '<path d="M10 13.6l-1.7 2.2h1.5l-.6 1.8"/>';
  let body = cloud;
  if (code === 0) body = isDay === 0 ? moon : sun;
  else if (code === 1 || code === 2) body = partly;
  else if (code === 3) body = cloud;
  else if (code === 45 || code === 48) body = fog;
  else if (code >= 51 && code <= 57) body = fog;
  else if ((code >= 61 && code <= 67) || (code >= 80 && code <= 82)) body = rain;
  else if ((code >= 71 && code <= 77) || code === 85 || code === 86) body = snow;
  else if (code >= 95) body = storm;
  return '<svg viewBox="0 0 18 18" width="17" height="17" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round">' + body + '</svg>';
}

function tempText(value) {
  if (value == null || !Number.isFinite(Number(value))) return t("dash");
  return new Intl.NumberFormat(locale(), { maximumFractionDigits: 0 }).format(value) + "°";
}

function renderWeather() {
  const box = $("w-days");
  if (!box) return;
  const more = $("w-more");
  if (more) more.setAttribute("aria-label", t("weather"));
  const w = state.weather;
  if (!w) {
    $("w-place").textContent = "";
    $("w-temp").textContent = "";
    $("w-cond").textContent = "";
    $("w-glyph").textContent = "";
    $("w-meta").textContent = state.weatherError ? t("weatherOff") : "";
    box.replaceChildren();
    return;
  }
  const place = w.place || {};
  const parts = [place.name, place.country].filter(Boolean).map(s => s.trim());
  const unique = parts.filter((s, i) => i === 0 || s.toLowerCase() !== parts[0].toLowerCase());
  $("w-place").textContent = unique.join(", ");
  const cur = w.current || {};
  $("w-glyph").innerHTML = weatherGlyph(cur.code, cur.is_day);
  $("w-temp").textContent = tempText(cur.temp);
  $("w-cond").textContent = t(weatherKey(cur.code));
  const days = w.days || [];
  const today = days[0] || {};
  $("w-meta").textContent = fill(t("wxMeta"), {
    hi: tempText(today.max),
    lo: tempText(today.min),
    wind: cur.wind == null ? t("dash") : new Intl.NumberFormat(locale(), { maximumFractionDigits: 0 }).format(cur.wind),
  });
  box.replaceChildren();
  for (const day of days.slice(0, 3)) {
    const cell = document.createElement("div");
    cell.className = "wday";
    const name = document.createElement("span");
    name.className = "wday-name";
    name.textContent = new Intl.DateTimeFormat(locale(), { weekday: "short" }).format(fromISO(day.date));
    const glyph = document.createElement("span");
    glyph.className = "wday-glyph";
    glyph.innerHTML = weatherGlyph(day.code, 1);
    const range = document.createElement("span");
    range.className = "wday-range num";
    range.textContent = tempText(day.max) + " / " + tempText(day.min);
    cell.append(name, glyph, range);
    box.append(cell);
  }
}

function renderGlance() {
  const ticker = $("ticker");
  const track = $("ticker-track");
  if (!ticker || !track) return;
  track.replaceChildren();
  const source = (state.ticker && state.ticker.length) ? state.ticker : (state.trending || []);
  const tokens = source.slice(0, 8);
  ticker.hidden = tokens.length === 0;
  if (!tokens.length) return;
  ticker.setAttribute("aria-label", t("trending"));
  const makeItem = (token, dup) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "tick";
    if (dup) {
      button.setAttribute("aria-hidden", "true");
      button.tabIndex = -1;
    }
    const sym = document.createElement("b");
    sym.textContent = token.symbol;
    button.append(sym);
    if (token.price_usd != null) {
      const price = document.createElement("span");
      price.className = "num";
      price.textContent = money(token.price_usd);
      button.append(price);
    }
    const pct = formatPct(token.change_24h);
    if (pct) {
      const small = document.createElement("small");
      small.textContent = pct;
      small.className = signClass(token.change_24h);
      button.append(small);
    }
    button.addEventListener("click", (event) => {
      event.stopPropagation();
      openFloatingAssetMenu(token, button);
    });
    return button;
  };
  for (const token of tokens) track.append(makeItem(token, false));
  for (const token of tokens) track.append(makeItem(token, true));
  track.style.setProperty("--tick-dur", `${tokens.length * 6}s`);
  setTimeout(sendNativeTicker, 0);
}

function loadTicker() {
  api("/api/ticker").then((data) => {
    const tokens = data.tokens || [];
    if (tokens.length || !isOfflinePayload(data)) state.ticker = tokens;
    noteHomeNet("ticker", data);
    renderGlance();
  }).catch(() => {
    noteHomeNet("ticker", { offline: true });
    /* the ticker keeps its last values, or falls back to the trending pools */
  });
}

function loadTrending() {
  api("/api/trending").then((data) => {
    state.trending = data.tokens || [];
    state.listKind = data.list_kind || "trending";
    renderChips();
    renderTrendHint();
    renderGlance();
  }).catch((error) => {
    $("trend-hint").textContent = errorText(error);
  });
}

async function loadWeather() {
  try {
    const data = await api("/api/weather?lang=" + (state.lang === "fa" ? "fa" : "en"));
    state.weather = data;
    state.weatherError = null;
    noteHomeNet("weather", data);
  } catch (error) {
    // A failed refresh must not wipe the last forecast off the card.
    state.weatherError = error;
    if (navigator.onLine === false) noteHomeNet("weather", { offline: true });
  }
  renderWeather();
  syncCivilToday();
  renderToday();
}

let placeTimer = 0;
let placeSeq = 0;

async function searchPlaces(query) {
  const my = ++placeSeq;
  const menu = $("w-results");
  try {
    const data = await api("/api/places?q=" + encodeURIComponent(query) + "&lang=" + (state.lang === "fa" ? "fa" : "en"));
    if (my !== placeSeq) return;
    menu.replaceChildren();
    if (!data.places || !data.places.length) {
      const row = document.createElement("button");
      row.type = "button";
      row.disabled = true;
      row.textContent = t("noPlaces");
      menu.append(row);
      menu.hidden = false;
      return;
    }
    for (const place of data.places) {
      const row = document.createElement("button");
      row.type = "button";
      row.className = "row";
      const label = [place.name, place.admin1, place.country].filter(Boolean).join(", ");
      row.textContent = label;
      row.addEventListener("click", async () => {
        try {
          const saved = await api("/api/place", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(place),
          });
          state.weather = null;
          state.weatherError = null;
          $("w-search").hidden = true;
          $("w-q").value = "";
          menu.hidden = true;
          if (saved && saved.place) state.weather = { place: saved.place };
          await loadWeather();
        } catch (error) {
          state.weatherError = error;
          renderWeather();
        }
      });
      menu.append(row);
    }
    menu.hidden = false;
  } catch {
    if (my !== placeSeq) return;
    menu.replaceChildren();
    const row = document.createElement("button");
    row.type = "button";
    row.disabled = true;
    row.textContent = t("weatherOff");
    menu.append(row);
    menu.hidden = false;
  }
}

async function runDream() {
  const usd = $("dream-usd").value.trim();
  const coin = state.dream.coin;
  if (!coin) {
    paintAnswer(t("dreamNeedCoin"), "warn", { type: "key", key: "dreamNeedCoin" });
    return;
  }
  if (!state.dream.date) {
    paintAnswer(t("dreamNeedDate"), "warn", { type: "key", key: "dreamNeedDate" });
    const nums = $("answer-nums");
    if (nums) nums.replaceChildren();
    return;
  }
  paintAnswer(t("working"), "wait", { type: "key", key: "working" });
  const params = new URLSearchParams({ usd, id: coin.coin_id || "" });
  if (coin.symbol) params.append("symbol", coin.symbol);
  if (coin.name) params.append("name", coin.name);
  if (coin.pool) params.append("pool", coin.pool);
  if (coin.mint) params.append("mint", coin.mint);
  // A quick chip is one of the four standard windows: name that window instead of
  // asking for a separate calendar-day price, so sentence, tile and image agree.
  const chip = quickDaysFor(state.dream.date);
  if (state.dream.date && !chip) params.append("date", toISO(state.dream.date));
  const pick = chip ? QUICK_KEY[chip].replace("win_", "") : "";
  try {
    const data = await api("/api/daydream?" + params);
    paintAnswer(dreamSentence(data, pick), "answer", { type: "dream", data, pick });
  } catch (error) {
    paintAnswer(errorText(error), "warn", { type: "error", error });
  }
}

function dreamSentence(data, pick) {
  const rows = data.windows || [];
  const ok = (r) => r.status === "ok" && r.value_now != null;
  const row =
    rows.find((r) => r.key === "custom" && ok(r)) ||
    (pick && rows.find((r) => r.key === pick && ok(r))) ||
    rows.find((r) => r.key === "d30" && ok(r)) ||
    rows.find(ok);
  const cust = rows.find((r) => r.key === "custom") || (pick && rows.find((r) => r.key === pick));
  if (cust && !ok(cust)) {
    if (cust.status === "future") return t("futureDate");
    if (cust.status === "out_of_range") return t("dreamOutRange");
    if (cust.status === "missing" || cust.status === "not_listed") return t("dreamNone");
    return t("dreamNoData");
  }
  if (!row) return t("dreamNone");
  const when = row.key === "custom" ? fill(t("dreamOnDate"), { date: showDate(row.date) }) : t("win_" + row.key);
  return fill(t("dreamSentence"), {
    usd: isoAmount(money(data.usd)),
    coin: data.coin.symbol || data.coin.name || "",
    when,
    value: isoAmount(money(row.value_now)),
    gain: isoAmount(money(Math.abs(row.gain))),
    pct: isoAmount(new Intl.NumberFormat(locale(), { maximumFractionDigits: 1 }).format(Math.abs(row.pct)) + "%"),
    dir: t(row.gain >= 0 ? "dreamUp" : "dreamDown"),
  });
}

function renderDream(data) {
  const box = $("answer-nums");
  box.replaceChildren();
  const wrap = document.createElement("div");
  wrap.className = "dwins";
  for (const row of data.windows || []) {
    const el = document.createElement("div");
    el.className = "dwin";
    const when = document.createElement("span");
    when.className = "dwhen";
    when.textContent = row.key === "custom" ? showDate(row.date) : t("win_" + row.key);
    el.append(when);
    if (row.status === "ok" && row.value_now != null) {
      const then = document.createElement("span");
      then.className = "dthen num";
      then.textContent = t("dreamThen") + " " + isoAmount(money(row.price_then));
      const now = document.createElement("span");
      now.className = "dnow num";
      now.textContent = isoAmount(money(row.value_now));
      const gain = document.createElement("span");
      gain.className = "dgain num " + signClass(row.gain);
      gain.textContent = isoAmount(money(row.gain, true)) + " · " + isoAmount(formatPct(row.pct));
      el.append(then, now, gain);
    } else {
      const none = document.createElement("span");
      none.className = "dnone";
      none.textContent =
        row.status === "future"
          ? t("futureDate")
          : row.status === "out_of_range"
          ? t("dreamOutRange")
          : row.status === "missing" || row.status === "not_listed"
          ? t("dash")
          : t("dreamNoData");
      el.append(none);
    }
    wrap.append(el);
  }
  box.append(wrap);
  const stats = document.createElement("div");
  stats.id = "dream-stats";
  stats.className = "dstats";
  box.append(stats);
  const id = data.coin && data.coin.coin_id;
  if (id) {
    if (state.stats && state.stats.coin_id === id) {
      renderStats(state.stats);
    } else {
      api("/api/coinstats?id=" + encodeURIComponent(id))
        .then((s) => {
          state.stats = s;
          if ($("dream-stats")) renderStats(s);
        })
        .catch((e) => {
          const b = $("dream-stats");
          if (b) b.textContent = errorText(e);
        });
    }
  }
}

function showDateShort(iso) {
  try {
    return new Intl.DateTimeFormat(locale(), { month: "short", day: "numeric" }).format(fromISO(iso));
  } catch {
    return showDate(iso);
  }
}

function renderStats(s) {
  const box = $("dream-stats");
  if (!box) return;
  box.replaceChildren();
  const h = document.createElement("h2");
  h.className = "sub";
  h.textContent = t("statsHL");
  box.append(h);
  const grid = document.createElement("div");
  grid.className = "hlgrid";
  const head = document.createElement("div");
  head.className = "hlrow hlhead";
  for (const label of ["", t("hlLow"), t("hlHigh")]) {
    const sp = document.createElement("span");
    sp.textContent = label;
    head.append(sp);
  }
  grid.append(head);
  const rows = [[t("win_d1"), s.day.low, s.day.high, null, null]];
  for (const k of ["d7", "d30", "y1"]) {
    const p = s.periods[k];
    rows.push([t("win_" + k), p && p.low, p && p.high, p && p.low_date, p && p.high_date]);
  }
  rows.push([t("hlAll"), s.atl.price, s.ath.price, s.atl.date, s.ath.date]);
  for (const [label, low, high, lowDate, highDate] of rows) {
    const row = document.createElement("div");
    row.className = "hlrow";
    const when = document.createElement("span");
    when.className = "hlwhen";
    when.textContent = label;
    row.append(when);
    if (label !== t("win_d1") && low == null && high == null && label !== t("hlAll")) {
      const none = document.createElement("span");
      none.className = "dnone";
      none.textContent = t("dreamNoData");
      row.append(none);
    } else {
      for (const [val, date] of [[low, lowDate], [high, highDate]]) {
        const sp = document.createElement("span");
        sp.className = "num";
        sp.textContent = val == null ? t("dash") : money(val);
        if (date) {
          const sm = document.createElement("small");
          sm.textContent = " " + showDateShort(date);
          sp.append(sm);
        }
        row.append(sp);
      }
    }
    grid.append(row);
  }
  box.append(grid);
  const rh = document.createElement("h2");
  rh.className = "sub";
  rh.textContent = t("relTitle");
  box.append(rh);
  const rn = document.createElement("p");
  rn.className = "fine";
  rn.textContent = t("relNote");
  box.append(rn);
  const rel = s.reliability || {};
  const relGrid = document.createElement("div");
  relGrid.className = "relgrid";
  const relRows = [
    [t("relRank"), rel.rank == null ? t("dash") : "#" + formatNum(rel.rank)],
    [t("relMcap"), moneyCompact(rel.market_cap)],
    [t("relVol"), moneyCompact(rel.volume_24h)],
  ];
  const scoreKeys = [
    ["coingecko_score", t("relCg")],
    ["liquidity_score", t("relLiq")],
    ["community_score", t("relCom")],
    ["developer_score", t("relDev")],
    ["public_interest_score", t("relPub")],
  ];
  let allNull = true;
  for (const [key, label] of scoreKeys) {
    const v = rel[key];
    if (v == null) continue;
    allNull = false;
    relRows.push([label, formatNum(v)]);
  }
  for (const [label, val] of relRows) {
    const row = document.createElement("div");
    row.className = "relrow";
    const l = document.createElement("span");
    l.textContent = label;
    const v = document.createElement("span");
    v.className = "num";
    v.textContent = val;
    row.append(l, v);
    relGrid.append(row);
  }
  box.append(relGrid);
  if (allNull) {
    const ns = document.createElement("p");
    ns.className = "fine";
    ns.textContent = t("relNoScores");
    box.append(ns);
  }
}

$("dp-y").addEventListener("change", () => onDatePickChange("dream", "year", true));
$("dp-m").addEventListener("change", () => onDatePickChange("dream", "month", true));
$("dp-d").addEventListener("change", () => onDatePickChange("dream", "day", true));
$("sp-y").addEventListener("change", () => onDatePickChange("swap", "year", false));
$("sp-m").addEventListener("change", () => onDatePickChange("swap", "month", false));
$("sp-d").addEventListener("change", () => onDatePickChange("swap", "day", false));
$("form-dream").addEventListener("submit", (e) => {
  e.preventDefault();
  runDream();
});
$("mode-dream").addEventListener("click", () => setMode("dream"));
$("dream-usd").addEventListener("change", () => {
  if (state.dream.coin) runDream();
});

function clearAnswer() {
  state.answer = null;
  refreshAnswer();
  $("answer-nums").replaceChildren();
  const dim = $("answer-dim");
  if (dim) dim.hidden = true;
  const share = $("share-answer");
  if (share) share.hidden = true;
}

function setMode(mode) {
  state.mode = mode;
  clearAnswer();
  // The coin card belongs to the answer that was on screen; a new lookup brings it back.
  showCoin(null);
  $("form-dream").hidden = mode !== "dream";
  $("mode-dream").classList.toggle("on", mode === "dream");
  $("panel-what").classList.toggle("dream", mode === "dream");
  $("form-swap").hidden = mode !== "swap";
  $("form-size").hidden = mode !== "size";
  $("mode-swap").classList.toggle("on", mode === "swap");
  $("mode-size").classList.toggle("on", mode === "size");
  const scroller = document.querySelector(".main");
  if (scroller) scroller.scrollTop = 0;
  renderTrendHint();
}

function fillLangSelect() {
  const btn = $("lang");
  const list = $("lang-list");
  const items = [["en", "English"], ["es", "Español"], ["zh", "中文（简体）"], ["hi", "हिन्दी"], ["pt", "Português (Brasil)"], ["tr", "Türkçe"], ["fa", "فارسی"], ["ar", "العربية"]];
  const cur = items.find(([v]) => v === state.lang) || items[0];
  btn.textContent = cur[1];
  list.replaceChildren();
  for (const [value, label] of items) {
    const li = document.createElement("li");
    li.setAttribute("role", "option");
    li.dataset.value = value;
    li.textContent = label;
    li.setAttribute("aria-selected", value === state.lang ? "true" : "false");
    list.append(li);
  }
}

function fillCalendarSelect() {
  const btn = $("cal");
  const list = $("cal-list");
  const cur = calendars.includes(state.calendar) ? state.calendar : "gregory";
  btn.textContent = calendarName(cur, locale());
  list.replaceChildren();
  for (const id of calendars) {
    const li = document.createElement("li");
    li.setAttribute("role", "option");
    li.dataset.value = id;
    li.textContent = calendarName(id, locale());
    li.setAttribute("aria-selected", id === cur ? "true" : "false");
    list.append(li);
  }
}

function closeDrop(btn, list) {
  list.hidden = true;
  btn.setAttribute("aria-expanded", "false");
  clearDropPlacement(list);
  for (const el of list.querySelectorAll(".is-active")) el.classList.remove("is-active");
}

function closeAllDrops() {
  closeDrop($("lang"), $("lang-list"));
  closeDrop($("cal"), $("cal-list"));
}

function openDrop(btn, list) {
  closeAllDrops();
  closeAssetMenu();
  list.hidden = false;
  btn.setAttribute("aria-expanded", "true");
  const sel = list.querySelector('[aria-selected="true"]') || list.firstElementChild;
  if (sel) {
    sel.classList.add("is-active");
    sel.scrollIntoView({ block: "nearest" });
  }
  const pop = $("settings-pop");
  if (pop && !pop.hidden && pop.contains(list)) placeDrop(list);
}

function moveActive(list, dir) {
  const opts = [...list.querySelectorAll('[role="option"]')];
  if (!opts.length) return;
  let i = opts.findIndex((o) => o.classList.contains("is-active"));
  if (i < 0) i = opts.findIndex((o) => o.getAttribute("aria-selected") === "true");
  if (i < 0) i = 0;
  else i = (i + dir + opts.length) % opts.length;
  for (const o of opts) o.classList.remove("is-active");
  opts[i].classList.add("is-active");
  opts[i].scrollIntoView({ block: "nearest" });
}

function currentTheme() { return document.documentElement.getAttribute("data-theme") === "light" ? "light" : "dark"; }
function applyTheme(theme) {
  const next = theme === "light" ? "light" : "dark";
  document.documentElement.setAttribute("data-theme", next);
  try { localStorage.setItem("solglanceTheme", next); } catch (e) {}
  for (const b of document.querySelectorAll("[data-theme-set]")) b.setAttribute("aria-pressed", b.dataset.themeSet === next ? "true" : "false");
}
function bindDrop(btn, list, setValue) {
  btn.addEventListener("click", (event) => {
    event.stopPropagation();
    if (list.hidden) openDrop(btn, list);
    else closeDrop(btn, list);
  });
  btn.addEventListener("keydown", (event) => {
    if (list.hidden) {
      if (["ArrowDown", "ArrowUp", "Enter", " "].includes(event.key)) {
        event.preventDefault();
        openDrop(btn, list);
      }
      return;
    }
    if (event.key === "ArrowDown") { event.preventDefault(); moveActive(list, 1); }
    else if (event.key === "ArrowUp") { event.preventDefault(); moveActive(list, -1); }
    else if (event.key === "Home") {
      event.preventDefault();
      const opts = [...list.querySelectorAll('[role="option"]')];
      for (const o of opts) o.classList.remove("is-active");
      if (opts[0]) { opts[0].classList.add("is-active"); opts[0].scrollIntoView({ block: "nearest" }); }
    } else if (event.key === "End") {
      event.preventDefault();
      const opts = [...list.querySelectorAll('[role="option"]')];
      for (const o of opts) o.classList.remove("is-active");
      const last = opts[opts.length - 1];
      if (last) { last.classList.add("is-active"); last.scrollIntoView({ block: "nearest" }); }
    } else if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      const active = list.querySelector(".is-active");
      if (active) setValue(active.dataset.value);
    } else if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      closeDrop(btn, list);
    } else if (event.key === "Tab") {
      closeDrop(btn, list);
    }
  });
  list.addEventListener("keydown", (event) => {
    if (event.key === "ArrowDown") { event.preventDefault(); moveActive(list, 1); }
    else if (event.key === "ArrowUp") { event.preventDefault(); moveActive(list, -1); }
    else if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      const active = list.querySelector(".is-active");
      if (active) setValue(active.dataset.value);
    } else if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      closeDrop(btn, list);
      btn.focus();
    } else if (event.key === "Tab") {
      closeDrop(btn, list);
    }
  });
  list.addEventListener("click", (event) => {
    const opt = event.target.closest('[role="option"]');
    if (!opt) return;
    event.stopPropagation();
    setValue(opt.dataset.value);
  });
}

bindDrop($("lang"), $("lang-list"), (value) => {
  state.lang = value;
  localStorage.setItem("solglanceLang", state.lang);
  closeDrop($("lang"), $("lang-list"));
  applyText();
  if (state.moversData) renderMovers(state.moversData);
  if (state.ecoData) renderEco(state.ecoData);
  loadWeather();
});
bindDrop($("cal"), $("cal-list"), (value) => {
  const oldCal = state.calendar;
  const oldParts = state.dream.parts;
  state.calendar = value;
  localStorage.setItem("solglanceCal", state.calendar);
  if (state.dream.date) {
    syncDreamPartsFromDate();
  } else if (oldParts) {
    const newParts = { day: "", month: "", year: "" };
    if (oldParts.year) {
      try {
        newParts.year = toISO(yearStart(fromISO(oldParts.year), state.calendar));
      } catch (e) {
        newParts.year = "";
      }
    }
    if (oldParts.month) {
      try {
        newParts.month = toISO(monthStart(fromISO(oldParts.month), state.calendar));
      } catch (e) {
        newParts.month = "";
      }
    }
    if (oldParts.day) {
      try {
        const storedDayNumber = Math.round((fromISO(oldParts.day) - monthStart(fromISO(oldParts.day), oldCal)) / 86400000) + 1;
        const dayOptions = [];
        const anchor = newParts.month ? fromISO(newParts.month) : (newParts.year ? fromISO(newParts.year) : civilToday());
        for (const day of monthGrid(anchor, state.calendar, locale()).days) {
          dayOptions.push({ value: toISO(day), number: Math.round((day - monthStart(day, state.calendar)) / 86400000) + 1 });
        }
        const match = dayOptions.find(d => d.number === storedDayNumber);
        newParts.day = match ? match.value : "";
      } catch (e) {
        newParts.day = "";
      }
    }
    state.dream.parts = newParts;
  }
  closeDrop($("cal"), $("cal-list"));
  applyText();
});
function applyChrome() {
  const card = document.querySelector(".card");
  if (!card) return;
  card.classList.toggle("is-collapsed", state.collapsed);
  const fold = $("fold");
  fold.classList.toggle("up", !state.collapsed);
  const label = state.collapsed ? t("expand") : t("collapse");
  fold.setAttribute("aria-label", label);
  fold.title = label;
  const date = $("chrome-date");
  if (state.collapsed) {
    date.hidden = false;
    renderToday();
  } else {
    date.hidden = true;
  }
  if (window.chrome && chrome.webview && chrome.webview.postMessage) {
    chrome.webview.postMessage({ type: "collapsed", value: state.collapsed, height: state.collapsed ? 40 : 860 });
  }
  if (!state.collapsed) setTimeout(sendNativeTicker, 60);
}

$("fold").addEventListener("click", (event) => {
  event.stopPropagation();
  state.collapsed = !state.collapsed;
  localStorage.setItem("solglanceCollapsed", state.collapsed ? "1" : "0");
  applyChrome();
});
{
  const card = document.querySelector(".card");
  if (card) {
    card.addEventListener("mouseenter", () => card.classList.add("chromeShow"));
    card.addEventListener("mousemove", () => card.classList.add("chromeShow"));
    card.addEventListener("mouseleave", () => card.classList.remove("chromeShow"));
  }
}
$("sound-toggle").checked = soundEnabled();
$("sound-toggle").addEventListener("change", () => {
  try {
    localStorage.setItem("solglanceMuted", $("sound-toggle").checked ? "0" : "1");
  } catch {
    /* storage may be unavailable */
  }
  if (!$("sound-toggle").checked) stopAlertChime();
});
document.querySelectorAll("[data-network-set]").forEach((button) => {
  button.addEventListener("click", () => setNetwork(button.dataset.networkSet));
});
$("settings-save").addEventListener("click", () => {
  try {
    localStorage.setItem("solglanceLang", state.lang);
    localStorage.setItem("solglanceCal", state.calendar);
    localStorage.setItem("solglanceTheme", currentTheme());
    localStorage.setItem("solglanceMuted", $("sound-toggle").checked ? "0" : "1");
    if (!$("sound-toggle").checked) stopAlertChime();
    localStorage.setItem("solglanceShopName", $("shop-name").value.trim());
    localStorage.setItem("solglanceNetwork", state.network === "devnet" ? "devnet" : "mainnet");
    saveAccepted(acceptedTokens());
  } catch {
    /* storage may be unavailable */
  }
  const btn = $("settings-save");
  btn.classList.add("saved");
  btn.textContent = "\u2713";
  window.setTimeout(() => {
    btn.classList.remove("saved");
    btn.textContent = t("noteSave");
    $("settings-pop").hidden = true;
    $("settings").setAttribute("aria-expanded", "false");
  }, 650);
});
$("shop-name").value = shopName();
$("shop-name").addEventListener("input", () => {
  try {
    localStorage.setItem("solglanceShopName", $("shop-name").value.trim());
  } catch {
    /* storage may be unavailable */
  }
});
document.addEventListener("keydown", (event) => {
  const tag = (event.target && event.target.tagName ? event.target.tagName : "").toLowerCase();
  const typing = tag === "input" || tag === "textarea" || tag === "select";
  if (event.key === "Escape" && state.tab === "pay" && !$("pay-out").hidden) {
    payReset();
    return;
  }
  if ((event.key === "n" || event.key === "N") && !typing && state.tab === "pay" && !$("pay-paid").hidden) {
    payReset();
  }
});
// The desktop widget forwards keys itself, so Ctrl+A must select the field here.
document.addEventListener("keydown", (event) => {
  if (!(event.ctrlKey || event.metaKey) || event.altKey) return;
  if (String(event.key || "").toLowerCase() !== "a") return;
  const el = event.target;
  if (!el || (el.tagName !== "INPUT" && el.tagName !== "TEXTAREA")) return;
  event.preventDefault();
  try {
    el.select();
  } catch {
    /* not every input type supports a text selection */
  }
}, true);
$("guide-open").addEventListener("click", openGuide);
$("guide-skip").addEventListener("click", () => closeGuide(true));
$("guide-never").addEventListener("click", () => closeGuide(true));
$("guide-back").addEventListener("click", () => {
  if (guideStep > 0) {
    guideStep -= 1;
    renderGuide();
  }
});
$("guide-next").addEventListener("click", () => {
  if (guideStep < guideSteps().length - 1) {
    guideStep += 1;
    renderGuide();
    return;
  }
  closeGuide(true);
  setTab("pay");
});
window.addEventListener("storage", (event) => {
  if (event.key === PAYMENTS_KEY) renderPayToday();
});
$("settings-pop").addEventListener("scroll", () => {
  const pop = $("settings-pop");
  if (!pop || pop.hidden) return;
  for (const list of pop.querySelectorAll(".dd-list:not([hidden])")) placeDrop(list);
}, { passive: true });
$("settings").addEventListener("click", (event) => {
  event.stopPropagation();
  const pop = $("settings-pop");
  const open = pop.hidden;
  // A floating date menu is drawn above Settings (z-index 70); close it so it cannot
  // appear on top of the Language / Calendar lists.
  if (open) closeAssetMenu();
  if (open && state.pickOpen) {
    state.pickOpen = false;
    renderPopover();
  }
  pop.hidden = !open;
  $("settings").setAttribute("aria-expanded", open ? "true" : "false");
  if (open) {
    fitSettingsPop();
    for (const list of pop.querySelectorAll(".dd-list:not([hidden])")) placeDrop(list);
  } else {
    for (const list of pop.querySelectorAll(".dd-list")) clearDropPlacement(list);
  }
});
window.addEventListener("resize", () => {
  if (!$("settings-pop").hidden) {
    fitSettingsPop();
    for (const list of $("settings-pop").querySelectorAll(".dd-list:not([hidden])")) placeDrop(list);
  }
});
$("tab-home").addEventListener("click", () => setTab("home"));
$("tab-wallet").addEventListener("click", () => setTab("wallet"));
$("tab-pay").addEventListener("click", () => setTab("pay"));
$("pay-fiat").addEventListener("change", () => {
  try {
    localStorage.setItem("solglancePayFiat", $("pay-fiat").value);
  } catch {
    /* storage may be unavailable */
  }
});
$("pay-form").addEventListener("submit", (event) => {
  event.preventDefault();
  payQuote(false);
});
$("pay-refresh").addEventListener("click", () => {
  const seen = Object.values(state.pay.parts).some((value) => Number(value) > 0);
  if (seen) return;
  payQuote(true);
});
$("pay-copy").addEventListener("click", async () => {
  if (!state.pay.url) return;
  const ok = await copyText(state.pay.url);
  if (ok) payToast(t("payCopied"));
});
$("pay-save").addEventListener("click", paySaveImage);
$("pay-show").addEventListener("click", payShowCustomer);
$("pay-demo").addEventListener("click", paySimulate);
$("pay-test-wallet").addEventListener("click", payTestWallet);
$("devnet-fund-check").addEventListener("click", devnetFundCheck);
$("pay-wallet").addEventListener("click", paySeeInWallet);
$("pay-accept").addEventListener("click", payAcceptUnderpaid);
$("pay-saved").addEventListener("change", () => {
  if ($("pay-saved").value) {
    $("pay-address").value = $("pay-saved").value;
    lockPayAddress();
  }
});
$("pay-address").addEventListener("blur", (event) => {
  const next = event.relatedTarget && event.relatedTarget.id;
  if (next === "pay-saved" || next === "pay-addr-save" || next === "pay-addr-clear") return;
  lockPayAddress();
});
$("pay-addr-save").addEventListener("click", () => {
  if (!validPayAddress($("pay-address").value)) {
    $("pay-address").focus();
    return;
  }
  lockPayAddress();
});
$("pay-addr-clear").addEventListener("click", () => {
  $("pay-address").value = "";
  if ($("pay-saved")) $("pay-saved").value = "";
  state.pay.addrEdit = true;
  paintPayAddress();
  $("pay-address").focus();
});
$("pay-addr-change").addEventListener("click", () => {
  state.pay.addrEdit = true;
  paintPayAddress();
  $("pay-address").focus();
});
$("pay-edit").addEventListener("click", () => {
  payCollapse(false);
  $("pay-amount").focus();
});
$("pay-cancel").addEventListener("click", payCancel);
$("pay-new").addEventListener("click", payReset);
$("tab-what").addEventListener("click", () => setTab("what"));
$("help").addEventListener("click", () => {
  if (state.tab === "learn") setTab(state.lastTab || "home");
  else {
    state.lastTab = state.tab;
    setTab("learn");
  }
});
$("learn-close").addEventListener("click", () => setTab(state.lastTab || "home"));
$("tab-sol").addEventListener("click", () => setTab("sol"));
$("favlist-btn").addEventListener("click", (event) => {
  event.stopPropagation();
  const menu = $("favlist-menu");
  const open = menu.hidden;
  if (open) buildFavListMenu();
  menu.hidden = !open;
  $("favlist-btn").setAttribute("aria-expanded", String(open));
});
$("favlist-menu").addEventListener("click", (event) => event.stopPropagation());
document.addEventListener("click", () => closeFavListMenu());

$("fav-edit").addEventListener("click", () => {
  state.favEditing = !state.favEditing;
  $("fav-combo").hidden = !state.favEditing;
  $("fav-edit").textContent = state.favEditing ? t("favsDone") : t("favsEdit");
  renderFavs();
});
let favTimer = null;
$("fav-q").addEventListener("input", () => {
  clearTimeout(favTimer);
  const q = $("fav-q").value.trim();
  const menu = $("fav-menu");
  if (!q) {
    menu.hidden = true;
    menu.replaceChildren();
    return;
  }
  favTimer = setTimeout(() => {
    api("/api/search?q=" + encodeURIComponent(q)).then((data) => {
      menu.replaceChildren();
      const coins = (data.coins || []).filter((c) => c.coin_id);
      if (!coins.length) {
        menu.hidden = true;
        return;
      }
      for (const c of coins.slice(0, 8)) {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "row";
        btn.append(logoEl(c.image, c.symbol, "logo"));
        const nm = document.createElement("span");
        nm.textContent = c.name || c.coin_id;
        btn.append(nm);
        const sy = document.createElement("small");
        sy.textContent = c.symbol || "";
        btn.append(sy);
        btn.addEventListener("click", () => {
          if (state.favs.includes(c.coin_id) || state.favs.length >= 10) return;
          state.favs.push(c.coin_id);
          saveFavs();
          menu.hidden = true;
          $("fav-q").value = "";
          loadFavs();
        });
        menu.append(btn);
      }
      menu.hidden = false;
    }).catch(() => {});
  }, 300);
});

renderLearn();
$("w-change").addEventListener("click", () => {
  const box = $("w-search");
  box.hidden = !box.hidden;
  if (!box.hidden) $("w-q").focus();
});
$("w-more").addEventListener("click", () => {
  const more = $("w-more");
  const detail = $("w-detail");
  const open = detail.hidden;
  detail.hidden = !open;
  more.setAttribute("aria-expanded", open ? "true" : "false");
});
$("mini-prev").addEventListener("click", () => {
  miniAnchor = shiftMonth(miniAnchor, state.calendar, -1);
  renderMini();
});
$("mini-next").addEventListener("click", () => {
  miniAnchor = shiftMonth(miniAnchor, state.calendar, 1);
  renderMini();
});
$("mini-today").addEventListener("click", () => {
  miniAnchor = civilToday();
  renderMini();
});
$("note-save").addEventListener("click", () => saveNote(false));
$("note-del").addEventListener("click", () => saveNote(true));
$("note-text").addEventListener("keydown", (event) => {
  if (event.key === "Escape") closeNote();
  if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) saveNote(false);
});
document.addEventListener("click", (event) => {
  const pop = $("note-pop");
  if (!pop || pop.hidden) return;
  if (!pop.contains(event.target) && !event.target.closest(".mcell")) closeNote();
});
$("alert-above").addEventListener("click", () => setAlertDir("above"));
$("alert-below").addEventListener("click", () => setAlertDir("below"));
$("alert-save").addEventListener("click", saveAlert);
$("alert-del").addEventListener("click", removeAlert);
$("alert-cancel").addEventListener("click", closeAlertPop);
$("alert-pop").addEventListener("click", (event) => {
  if (event.target === $("alert-pop")) closeAlertPop();
});
$("alert-price").addEventListener("keydown", (event) => {
  if (event.key === "Enter") saveAlert();
  if (event.key === "Escape") closeAlertPop();
});
$("alert-toast-x").addEventListener("click", () => {
  dismissAlertToast();
});
$("live-refresh").addEventListener("click", () => {
  loadFavs(true);
  loadGlobal(true);
});
window.addEventListener("focus", refreshHomeSoon);
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) refreshHomeSoon();
});
window.addEventListener("online", () => {
  loadFavs(true);
  loadGlobal(true);
  loadTicker();
  loadWeather();
});
window.addEventListener("offline", () => {
  for (const source of Object.keys(state.net)) state.net[source] = true;
  state.offline = true;
  renderOfflineNotice();
});
$("w-q").addEventListener("input", () => {
  window.clearTimeout(placeTimer);
  const query = $("w-q").value.trim();
  if (query.length < 2) {
    $("w-results").hidden = true;
    return;
  }
  placeTimer = window.setTimeout(() => searchPlaces(query), 400);
});
$("glance-lookup")?.addEventListener("click", () => {
  setTab("what");
  const target = state.mode === "size" ? $("size-hold") : $("swap-a");
  if (target) target.focus();
});
$("mode-swap").addEventListener("click", () => setMode("swap"));
$("mode-size").addEventListener("click", () => setMode("size"));
$("lookup").addEventListener("submit", (event) => {
  event.preventDefault();
  lookup(false);
});
$("refresh").addEventListener("click", () => {
  if (state.walletView === "all") loadAllWallets(true);
  else lookup(true);
});
$("wname-save").addEventListener("click", saveRename);
$("wname-cancel").addEventListener("click", closeRename);
$("wname-input").addEventListener("keydown", (event) => {
  if (event.key === "Enter") saveRename();
  if (event.key === "Escape") closeRename();
});
$("walletpick-btn").addEventListener("click", toggleWalletMenu);
$("wallet-add-btn").addEventListener("click", () => {
  closeWalletMenu();
  addOpen = !addOpen;
  renderWalletBook();
  if (addOpen) {
    $("address").value = "";
    $("address").focus();
  }
});
$("wallet-request").addEventListener("click", () => {
  const address = state.walletView && state.walletView !== "all" ? state.walletView : "";
  if (!address) return;
  $("pay-address").value = address;
  state.pay.addrEdit = false;
  paintPayAddress();
  setTab("pay");
  requestAnimationFrame(() => $("pay-amount").focus());
});
$("wallet-copy").addEventListener("click", async () => {
  const address = state.walletView && state.walletView !== "all" ? state.walletView : "";
  if (!address) return;
  let copied = false;
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(address);
      copied = true;
    }
  } catch {
    copied = false;
  }
  if (!copied) {
    try {
      const area = document.createElement("textarea");
      area.value = address;
      area.style.position = "fixed";
      area.style.opacity = "0";
      document.body.append(area);
      area.select();
      copied = document.execCommand("copy");
      area.remove();
    } catch {
      copied = false;
    }
  }
  if (!copied) return;
  const button = $("wallet-copy");
  button.classList.add("copied");
  button.innerHTML = CHECK_SVG;
  button.setAttribute("aria-label", t("copied"));
  window.setTimeout(() => {
    button.classList.remove("copied");
    button.innerHTML = COPY_SVG;
    button.setAttribute("aria-label", t("copyAddress"));
  }, 1200);
});
$("lookup-cancel").addEventListener("click", () => {
  addOpen = false;
  renderWalletBook();
});
$("try-sample").addEventListener("click", () => {
  $("address").value = SAMPLE_WALLET;
  $("lookup").requestSubmit();
});
document.addEventListener("click", (event) => {
  const book = $("walletbook");
  if (!book || book.hidden) return;
  if (!book.contains(event.target)) closeWalletMenu();
});
document.addEventListener("keydown", (event) => {
  if (event.key !== "Escape") return;
  closeWalletMenu();
  closeTxDetail();
  closeAssetMenu();
  if (addOpen) {
    addOpen = false;
    renderWalletBook();
  }
});
$("tx-close").addEventListener("click", closeTxDetail);
$("share-answer").addEventListener("click", () => { shareAnswer(); });
initDateTyping();
$("tx-pop").addEventListener("click", (event) => {
  if (event.target === $("tx-pop")) closeTxDetail();
});
document.addEventListener("click", (event) => {
  if (!assetOpenKey) return;
  if (Date.now() < (window.__menuGuardUntil || 0)) return;
  if (event.target.closest(".asset-menu") || event.target.closest(".asset-more") || event.target.closest(".dpick")) return;
  closeAssetMenu();
});
$("form-swap").addEventListener("submit", (event) => {
  event.preventDefault();
  state.swap.usd = $("swap-usd").value;
  runSwap();
});
$("form-size").addEventListener("submit", (event) => {
  event.preventDefault();
  state.size.usd = $("size-usd").value;
  runSize();
});
document.addEventListener("keydown", (event) => {
  if (event.key !== "Escape") return;
  const openList = document.querySelector(".dd-list:not([hidden])");
  if (openList) {
    const btn = openList.previousElementSibling;
    if (btn) closeDrop(btn, openList);
    return;
  }
  if (!$("settings-pop").hidden) {
    $("settings-pop").hidden = true;
    $("settings").setAttribute("aria-expanded", "false");
  }
  if (state.pickOpen) {
    state.pickOpen = false;
    renderPopover();
  }
});
$("cal-prev").addEventListener("click", () => {
  state.cursor = shiftMonth(state.cursor, state.calendar, -1);
  renderCalendar();
});
$("cal-next").addEventListener("click", () => {
  state.cursor = shiftMonth(state.cursor, state.calendar, 1);
  renderCalendar();
});
document.addEventListener("click", (event) => {
  if (!event.target.closest(".combo")) {
    for (const menu of document.querySelectorAll(".menu")) menu.hidden = true;
  }
  if (!event.target.closest(".datefield")) {
    state.pickOpen = false;
    renderPopover();
  }
  const openList = document.querySelector(".dd-list:not([hidden])");
  if (openList && !event.target.closest(".dd")) closeAllDrops();
  // A control inside the popover can replace itself while handling the click
  // (token chips do), so the path is checked instead of the live ancestor chain.
  const path = event.composedPath ? event.composedPath() : [];
  const inSettings =
    (event.target && event.target.closest && event.target.closest("#settings-wrap")) ||
    path.some((node) => node && node.id === "settings-wrap");
  if (!inSettings && !$("settings-pop").hidden) {
    $("settings-pop").hidden = true;
    $("settings").setAttribute("aria-expanded", "false");
  }
});
// Keep the settings popover inside the card, on whichever side of the header it opens.
function fitSettingsPop() {
  const pop = $("settings-pop");
  const card = document.querySelector(".card");
  if (!pop || pop.hidden || !card) return;
  pop.style.translate = "";
  pop.style.maxHeight = "";
  const box = card.getBoundingClientRect();
  const r = pop.getBoundingClientRect();
  let dx = 0;
  if (r.right > box.right - 6) dx = box.right - 6 - r.right;
  if (r.left + dx < box.left + 6) dx = box.left + 6 - r.left;
  // Never cover the tab bar: start the menu below it, staying inside the card.
  let dy = 0;
  const tabs = document.querySelector(".tabs");
  if (tabs && !tabs.hidden) {
    const bar = tabs.getBoundingClientRect();
    if (r.top < bar.bottom + 6) dy = bar.bottom + 6 - r.top;
    dy = Math.min(dy, Math.max(0, box.bottom - 8 - r.bottom));
  }
  if (dx || dy) pop.style.translate = dx + "px " + dy + "px";
  // Cap the height so the popover never runs over the ticker or the footer.
  const after = pop.getBoundingClientRect();
  const ticker = card.querySelector(":scope > .ticker");
  const foot = document.querySelector("footer.foot");
  let limit = box.bottom - 8;
  if (ticker && ticker.offsetParent !== null) {
    const tr = ticker.getBoundingClientRect();
    if (tr.top > after.top) limit = Math.min(limit, tr.top - 6);
  }
  if (foot && foot.offsetParent !== null) {
    const fr = foot.getBoundingClientRect();
    if (fr.top > after.top) limit = Math.min(limit, fr.top - 6);
  }
  const avail = Math.max(120, limit - after.top);
  pop.style.maxHeight = avail + "px";
}

// Search menus sit inside the scrolling .main, which cuts them off and adds an inner
// scrollbar. Draw them fixed under their field instead, and flip above near the bottom.
// A fixed element is placed against the viewport, unless an ancestor has a backdrop-filter
// (the dark glass card does); then that ancestor becomes its containing block.
function fixedOrigin(menu) {
  const none = (v) => !v || v === "none";
  let node = menu.parentElement;
  while (node && node !== document.documentElement) {
    const cs = getComputedStyle(node);
    const backdrop = cs.backdropFilter || cs.webkitBackdropFilter || "none";
    const contain = cs.contain || "none";
    if (!none(cs.transform) || !none(cs.translate) || !none(cs.rotate) || !none(cs.scale) ||
        !none(cs.perspective) || !none(cs.filter) || !none(backdrop) ||
        (cs.willChange && /transform|filter|perspective/.test(cs.willChange)) ||
        (contain !== "none" && /paint|layout|strict|content/.test(contain))) {
      const r = node.getBoundingClientRect();
      return { left: r.left + node.clientLeft, top: r.top + node.clientTop };
    }
    node = node.parentElement;
  }
  return { left: 0, top: 0 };
}

// The settings popover scrolls, so its absolutely positioned dropdowns would be
// clipped. Place the open list fixed under its button instead.
function placeDrop(list) {
  if (!list || list.hidden) return;
  const btn = list.previousElementSibling;
  if (!btn) return;
  const origin = fixedOrigin(list);
  const r = btn.getBoundingClientRect();
  list.classList.add("is-fixed");
  list.style.left = (r.left - origin.left) + "px";
  list.style.right = "auto";
  list.style.top = (r.bottom + 4 - origin.top) + "px";
  list.style.width = r.width + "px";
  list.style.maxHeight = Math.min(220, Math.max(80, window.innerHeight - r.bottom - 16)) + "px";
}

function clearDropPlacement(list) {
  if (!list) return;
  list.classList.remove("is-fixed");
  list.style.left = "";
  list.style.right = "";
  list.style.top = "";
  list.style.width = "";
  list.style.maxHeight = "";
}

function placeSearchMenu(menu) {
  const anchor = menu.parentElement;
  if (!anchor || menu.hidden) return;
  const rect = anchor.getBoundingClientRect();
  const card = document.querySelector(".card");
  const box = card ? card.getBoundingClientRect() : { top: 0, bottom: window.innerHeight };
  const limit = Math.min(window.innerHeight, box.bottom) - 8;
  menu.style.position = "fixed";
  menu.style.insetInline = "auto";
  menu.style.width = rect.width + "px";
  menu.style.zIndex = "70";
  const origin = fixedOrigin(menu);
  menu.style.left = rect.left - origin.left + "px";
  let top = rect.bottom + 4;
  menu.style.top = top - origin.top + "px";
  const height = menu.offsetHeight;
  if (rect.bottom + 4 + height > limit) {
    top = Math.max(box.top + 8, rect.top - 4 - height);
    menu.style.top = top - origin.top + "px";
  }
}

const searchMenuWatcher = new MutationObserver((records) => {
  for (const record of records) placeSearchMenu(record.target);
});
for (const menu of document.querySelectorAll(".combo > .menu, .wsearch > .menu")) {
  searchMenuWatcher.observe(menu, { attributes: true, attributeFilter: ["hidden"], childList: true });
}
const mainScroller = document.querySelector(".main");
if (mainScroller) {
  mainScroller.addEventListener("scroll", hideNoteTip);
  mainScroller.addEventListener("scroll", () => {
    for (const menu of document.querySelectorAll(".combo > .menu, .wsearch > .menu")) menu.hidden = true;
    closeAssetMenu();
  });
}

applyChrome();

bindSearch($("dream-coin"), $("combo-dream").querySelector(".menu"), (coin) => {
  state.dream.coin = coin;
  if (coin) runDream();
});
bindSearch($("swap-a"), $("combo-a").querySelector(".menu"), (coin) => { state.swap.a = coin; });
bindSearch($("swap-b"), $("combo-b").querySelector(".menu"), (coin) => { state.swap.b = coin; });
bindSearch($("size-hold"), $("combo-hold").querySelector(".menu"), (coin) => { state.size.hold = coin; });
bindSearch($("size-target"), $("combo-target").querySelector(".menu"), (coin) => { state.size.target = coin; });

$("pin").addEventListener("click", async () => {
  state.onTop = !state.onTop;
  const apiWin = window.pywebview && window.pywebview.api;
  if (apiWin && apiWin.set_on_top) await apiWin.set_on_top(state.onTop);
  applyText();
});
$("min").addEventListener("click", async () => {
  const apiWin = window.pywebview && window.pywebview.api;
  if (apiWin && apiWin.minimize) await apiWin.minimize();
});
$("close").addEventListener("click", async () => {
  const apiWin = window.pywebview && window.pywebview.api;
  if (apiWin && apiWin.close) await apiWin.close();
});

fillLangSelect();
const saved = localStorage.getItem("solglanceAddress");
if (saved && !saved.includes(" ")) $("address").value = saved;
if (saved && !saved.includes(" ")) addWallet(saved);
const savedView = localStorage.getItem(WALLET_VIEW_KEY) || "";
const walletsNow = readWallets();
state.walletView =
  savedView === "all"
    ? "all"
    : walletsNow.some((w) => w.address === savedView)
      ? savedView
      : (walletsNow[0] && walletsNow[0].address) || "";
Object.assign(state.walletTotals, readTotals());
startWalletStandard();
bindPhoneConnect();
for (const b of document.querySelectorAll("[data-theme-set]")) b.addEventListener("click", () => applyTheme(b.dataset.themeSet));
applyTheme(currentTheme());
applyText();
renderWalletBook();
initConnect();
// Extensions inject their provider at their own pace; look again for a few seconds.
[600, 1500, 3000, 6000].forEach((delay) => window.setTimeout(initConnect, delay));
maybeWidgetConnect();

function prefetchWallets() {
  for (const item of readWallets().slice(0, 4)) {
    api(`/api/wallet?address=${encodeURIComponent(item.address)}`).then(
      (data) => {
        state.walletTotals[item.address] = data.total_usd;
        saveTotals();
        renderWalletBook();
      },
      () => {},
    );
  }
}
window.setTimeout(prefetchWallets, 1500);

setTab(state.tab);
setMode("dream");
renderDateButton();
loadWeather();
setInterval(loadWeather, 20 * 60 * 1000);

loadTrending();
setInterval(loadTrending, 5 * 60 * 1000);

api("/api/health").then((data) => {
  state.plan = (data && data.plan) || "";
  state.wcId = (data && data.wc_project_id) || "";
  try {
    if (!localStorage.getItem("solglanceNetwork") && data && data.network === "devnet") {
      setNetwork("devnet", true);
    }
  } catch {
    /* storage may be unavailable */
  }
  paintNetwork();
  renderDateButton();
  initConnect();
  updateQrVisibility();
}).catch(() => {});

if (window.chrome && chrome.webview && chrome.webview.addEventListener) {
  chrome.webview.addEventListener("message", (event) => {
    const msg = (event && event.data) || {};
    if (msg.type === "clipboardText" && typeof msg.text === "string") {
      const el = document.activeElement;
      if (el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA")) {
        const start = el.selectionStart == null ? el.value.length : el.selectionStart;
        const end = el.selectionEnd == null ? el.value.length : el.selectionEnd;
        el.value = el.value.slice(0, start) + msg.text + el.value.slice(end);
        el.dispatchEvent(new Event("input", { bubbles: true }));
        const pos = start + msg.text.length;
        try { el.setSelectionRange(pos, pos); } catch { /* ignore */ }
      }
      return;
    }
    if (msg.type === "tickerClick") {
      const token = (state.trending || [])[msg.index];
      if (token) {
        window.__menuGuardUntil = Date.now() + 400;
        openFloatingAssetMenu(token, $("ticker"));
      }
    }
  });
}

setInterval(() => {
  const ticker = $("ticker");
  if (!ticker || ticker.hidden) return;
  if (window.chrome && chrome.webview && chrome.webview.postMessage) chrome.webview.postMessage({ type: "clock" });
}, 1000);

// The host draws the marquee itself so it can move at monitor rate (60 fps)
// between captured frames. The page only renders one strip of pills and sends it.
function sendNativeTicker() {
  if (!document.body.classList.contains("shell-layer")) return;
  if (!(window.chrome && chrome.webview && chrome.webview.postMessage)) return;
  const tick = $("ticker");
  const track = $("ticker-track");
  if (!tick || !track || tick.hidden) return;
  if (state.collapsed) return;
  track.style.animation = "none";
  const pills = Array.from(track.children).filter((el) => el.getAttribute("aria-hidden") !== "true");
  if (!pills.length) return;
  const rect = tick.getBoundingClientRect();
  if (!rect.width || !rect.height) return;
  const gap = parseFloat(getComputedStyle(track).columnGap) || 6;
  const parts = pills.map((p) => {
    const cs = getComputedStyle(p);
    const r = p.getBoundingClientRect();
    const segs = Array.from(p.children).map((ch) => {
      const s = getComputedStyle(ch);
      return { text: ch.textContent, font: `${s.fontWeight} ${s.fontSize} ${s.fontFamily}`, color: s.color };
    });
    return {
      w: Math.round(r.width), h: Math.round(r.height), bg: cs.backgroundColor,
      border: cs.borderTopColor, radius: r.height / 2, padL: parseFloat(cs.paddingLeft) || 10,
      gapIn: parseFloat(cs.columnGap) || 6, segs,
    };
  });
  const total = Math.ceil(parts.reduce((a, p) => a + p.w + gap, 0));
  const H = Math.ceil(rect.height);
  const canvas = document.createElement("canvas");
  canvas.width = total;
  canvas.height = H;
  const ctx = canvas.getContext("2d");
  ctx.textBaseline = "middle";
  let x = 0;
  for (const p of parts) {
    const y = (H - p.h) / 2;
    ctx.beginPath();
    ctx.roundRect(x + 0.5, y + 0.5, p.w - 1, p.h - 1, p.radius);
    ctx.fillStyle = p.bg;
    ctx.fill();
    ctx.strokeStyle = p.border;
    ctx.lineWidth = 1;
    ctx.stroke();
    let tx = x + p.padL;
    for (const s of p.segs) {
      ctx.font = s.font;
      ctx.fillStyle = s.color;
      ctx.fillText(s.text, tx, y + p.h / 2 + 0.5);
      tx += ctx.measureText(s.text).width + p.gapIn;
    }
    x += p.w + gap;
  }
  const dur = parseFloat(getComputedStyle(track).getPropertyValue("--tick-dur")) || 60;
  chrome.webview.postMessage({
    type: "ticker",
    png: canvas.toDataURL("image/png"),
    x: Math.round(rect.left), y: Math.round(rect.top),
    w: Math.round(rect.width), h: Math.round(rect.height),
    strip: total, dur,
    widths: parts.map((p) => Math.round(p.w + gap)),
  });
}

function prefillDreamExample() {
  if (state.dream.coin || state.answer) return;
  state.dream.coin = { coin_id: "solana", symbol: "SOL", name: "Solana" };
  state.dream.date = addDays(civilToday(), -365);
  syncDreamPartsFromDate();
  $("dream-usd").value = "100";
  $("dream-coin").value = "SOL";
  renderDateButton();
  runDream();
}

loadGlobal();
syncSolRow();
loadFavs();
loadTicker();
renderToday();
prefillDreamExample();
renderPayToday();
paintNetwork();
try {
  if (localStorage.getItem(GUIDE_KEY) !== "1") setTimeout(openGuide, 1400);
} catch {
  /* storage may be unavailable */
}
setInterval(() => {
  syncCivilToday();
  renderToday();
}, 15000);
if ($("clock-canvas")) {
  homeClock = mountClock($("clock-canvas"), {
    zone: () => (state.weather && state.weather.timezone) || null,
    onActive: () => {
      if (window.chrome && chrome.webview && chrome.webview.postMessage) chrome.webview.postMessage({ type: "clock" });
    },
  });
}

// Custom right-click menu. Text fields and selected text keep the native menu so Copy/Paste still works.
function closeCtxMenu() {
  const menu = $("ctx-menu");
  if (menu) menu.hidden = true;
}
function pinButtonVisible() {
  const pin = $("pin");
  if (!pin) return false;
  const box = pin.closest(".winbtns") || pin;
  return getComputedStyle(box).display !== "none" && getComputedStyle(pin).display !== "none";
}
document.addEventListener("contextmenu", (event) => {
  const menu = $("ctx-menu");
  if (!menu) return;
  const target = event.target instanceof Element ? event.target : null;
  if (target && target.closest('input, textarea, select, [contenteditable], [contenteditable="true"]')) return;
  const selection = window.getSelection && window.getSelection();
  if (selection && String(selection).trim()) return;
  event.preventDefault();
  const pinItem = menu.querySelector('[data-ctx="pin"]');
  if (pinItem) {
    pinItem.hidden = !pinButtonVisible();
    pinItem.textContent = state.onTop ? t("pinOff") : t("pinOn");
  }
  menu.hidden = false;
  const card = document.querySelector(".card");
  const bounds = card ? card.getBoundingClientRect() : { left: 0, top: 0, right: window.innerWidth, bottom: window.innerHeight };
  const left = Math.max(bounds.left, 0);
  const top = Math.max(bounds.top, 0);
  const right = Math.min(bounds.right, window.innerWidth);
  const bottom = Math.min(bounds.bottom, window.innerHeight);
  const w = menu.offsetWidth;
  const h = menu.offsetHeight;
  let x = event.clientX;
  let y = event.clientY;
  if (x + w > right - 6) x = right - w - 6;
  if (y + h > bottom - 6) y = bottom - h - 6;
  menu.style.left = Math.max(left + 6, x) + "px";
  menu.style.top = Math.max(top + 6, y) + "px";
});
$("ctx-menu").addEventListener("click", (event) => {
  // Keep this click from reaching the document handler that closes Settings as an outside click.
  event.stopPropagation();
  const item = event.target.closest("[data-ctx]");
  if (!item) return;
  closeCtxMenu();
  const action = item.dataset.ctx;
  if (action === "refresh") {
    loadFavs(true);
    loadGlobal(true);
    loadTicker();
    if (state.tab === "wallet") {
      if (state.walletView === "all") loadAllWallets(true);
      else lookup(true);
    }
  } else if (action === "settings") {
    if ($("settings-pop").hidden) $("settings").click();
  } else if (action === "learn") {
    if (state.tab !== "learn") $("help").click();
  } else if (action === "pin") {
    $("pin").click();
  }
});
document.addEventListener("pointerdown", (event) => {
  const menu = $("ctx-menu");
  if (menu && !menu.hidden && !menu.contains(event.target)) closeCtxMenu();
}, true);
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape") closeCtxMenu();
});
window.addEventListener("blur", closeCtxMenu);
window.addEventListener("resize", closeCtxMenu);

// Hovering a calendar day that has a note for about a second shows the note in a small preview.
let noteTipTimer = 0;
function hideNoteTip() {
  window.clearTimeout(noteTipTimer);
  noteTipTimer = 0;
  const tip = $("note-tip");
  if (tip) tip.hidden = true;
}
function showNoteTip(cell, date, text) {
  const tip = $("note-tip");
  const host = tip && tip.parentElement;
  if (!tip || !host) return;
  if (!$("note-pop").hidden) return;
  $("note-tip-day").textContent = formatWhen(date, state.calendar, locale());
  $("note-tip-text").textContent = text;
  tip.hidden = false;
  const hostRect = host.getBoundingClientRect();
  const cellRect = cell.getBoundingClientRect();
  const card = document.querySelector(".card");
  const cardRect = card ? card.getBoundingClientRect() : { left: 0, right: window.innerWidth };
  const w = tip.offsetWidth;
  const h = tip.offsetHeight;
  let left = cellRect.left + cellRect.width / 2 - w / 2 - hostRect.left;
  const minLeft = Math.max(cardRect.left + 8, 4) - hostRect.left;
  const maxLeft = Math.min(cardRect.right - 8, window.innerWidth - 4) - hostRect.left - w;
  left = Math.min(Math.max(left, minLeft), Math.max(minLeft, maxLeft));
  let top = cellRect.bottom + 6 - hostRect.top;
  if (cellRect.bottom + 6 + h > Math.min(window.innerHeight, cardRect.bottom || window.innerHeight) - 8) {
    top = cellRect.top - 6 - h - hostRect.top;
  }
  tip.style.left = Math.round(left) + "px";
  tip.style.top = Math.round(top) + "px";
}
function wireNoteTip(button, date, iso) {
  button.addEventListener("mouseenter", () => {
    window.clearTimeout(noteTipTimer);
    const text = readNotes()[iso];
    if (!text) return;
    noteTipTimer = window.setTimeout(() => showNoteTip(button, date, text), 950);
  });
  button.addEventListener("mouseleave", hideNoteTip);
  button.addEventListener("mousedown", hideNoteTip);
}
