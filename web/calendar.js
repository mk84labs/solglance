/** One month at a time, using the runtime's ICU calendars (Intl). */

// Constructing an Intl.DateTimeFormat costs milliseconds; the grids build dozens per
// render, so keep one per locale+options instead of one per cell.
const FORMAT_CACHE = new Map();

// Persian is written with Persian digits everywhere (day, month, year); naming the numbering
// system keeps a webview whose default differs from mixing Latin and Persian digits.
function withNumbering(locale) {
  if (/^fa(-|$)/.test(locale) && !/-u-/.test(locale)) return locale + "-u-nu-arabext";
  return locale;
}

export function dtf(locale, options) {
  const tag = withNumbering(locale);
  const key = tag + "|" + JSON.stringify(options);
  let formatter = FORMAT_CACHE.get(key);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat(tag, options);
    FORMAT_CACHE.set(key, formatter);
  }
  return formatter;
}

export const CALENDAR_IDS = [
  "gregory",
  "persian",
  "islamic-umalqura",
  "hebrew",
  "indian",
  "buddhist",
  "coptic",
  "ethiopic",
  "roc",
  "japanese",
];

const FALLBACK = {
  en: {
    gregory: "Gregorian",
    persian: "Jalali",
    "islamic-umalqura": "Hijri",
    hebrew: "Hebrew",
    indian: "Indian national",
    buddhist: "Buddhist",
    coptic: "Coptic",
    ethiopic: "Ethiopian",
    roc: "Minguo",
    japanese: "Japanese",
  },
  fa: {
    gregory: "میلادی",
    persian: "هجری خورشیدی",
    "islamic-umalqura": "هجری قمری",
    hebrew: "عبری",
    indian: "ملی هند",
    buddhist: "بودایی",
    coptic: "قبطی",
    ethiopic: "حبشی",
    roc: "مینگوئو",
    japanese: "ژاپنی",
  },
};

export function calendarWorks(id) {
  try {
    const fmt = dtf(`en-US-u-ca-${id}`, {
      calendar: id,
      timeZone: "UTC",
      year: "numeric",
    });
    return fmt.resolvedOptions().calendar === id;
  } catch {
    return false;
  }
}

export function supportedCalendars() {
  return CALENDAR_IDS.filter(calendarWorks);
}

export function calendarName(id, locale) {
  try {
    const name = new Intl.DisplayNames([locale], { type: "calendar" }).of(id);
    if (name && name !== id) return name;
  } catch {
    /* fall through */
  }
  const lang = locale.startsWith("fa") ? "fa" : "en";
  return (FALLBACK[lang] && FALLBACK[lang][id]) || id;
}

export function todayCivil() {
  const now = new Date();
  return new Date(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate(), 12));
}

export function addDays(date, days) {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() + days, 12));
}

export function toISO(date) {
  const month = String(date.getUTCMonth() + 1).padStart(2, "0");
  const day = String(date.getUTCDate()).padStart(2, "0");
  return `${date.getUTCFullYear()}-${month}-${day}`;
}

export function fromISO(iso) {
  const [year, month, day] = String(iso).split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, day, 12));
}

export function sameDay(a, b) {
  return a && b && toISO(a) === toISO(b);
}

function monthKey(date, calendar) {
  return dtf(`en-US-u-ca-${calendar}`, {
    calendar,
    timeZone: "UTC",
    year: "numeric",
    month: "long",
    era: "short",
  }).format(date);
}

export function monthStart(anchor, calendar) {
  const key = monthKey(anchor, calendar);
  let cursor = anchor;
  for (let i = 0; i < 40; i += 1) {
    const prev = addDays(cursor, -1);
    if (monthKey(prev, calendar) !== key) return cursor;
    cursor = prev;
  }
  return anchor;
}

export function shiftMonth(anchor, calendar, delta) {
  if (delta === 0) return monthStart(anchor, calendar);
  const start = monthStart(anchor, calendar);
  if (delta > 0) {
    let cursor = start;
    const key = monthKey(start, calendar);
    for (let i = 0; i < 40 && monthKey(cursor, calendar) === key; i += 1) {
      cursor = addDays(cursor, 1);
    }
    return delta === 1 ? cursor : shiftMonth(cursor, calendar, delta - 1);
  }
  return shiftMonth(addDays(start, -1), calendar, delta + 1);
}

function yearKey(date, calendar) {
  return dtf(`en-US-u-ca-${calendar}`, {
    calendar,
    timeZone: "UTC",
    year: "numeric",
    era: "short",
  }).format(date);
}

export function yearStart(anchor, calendar) {
  const key = yearKey(anchor, calendar);
  let cursor = monthStart(anchor, calendar);
  for (let i = 0; i < 14; i += 1) {
    const prev = shiftMonth(cursor, calendar, -1);
    if (yearKey(prev, calendar) !== key) return cursor;
    cursor = prev;
  }
  return cursor;
}

export function yearLabel(date, calendar, locale) {
  // The Gregorian year needs no era ("2026", not "2026 AD"); other calendars keep theirs.
  const options = { calendar, timeZone: "UTC", year: "numeric" };
  if (calendar !== "gregory") options.era = "short";
  return dtf(locale, options).format(date);
}

export function monthsOfYear(anchor, calendar, locale) {
  const start = yearStart(anchor, calendar);
  const key = yearKey(start, calendar);
  const out = [];
  let cursor = start;
  for (let i = 0; i < 14 && yearKey(cursor, calendar) === key; i += 1) {
    out.push({
      start: cursor,
      label: dtf(locale, {
        calendar,
        timeZone: "UTC",
        month: "long",
      }).format(cursor),
    });
    cursor = shiftMonth(cursor, calendar, 1);
  }
  return out;
}

export function shiftYear(anchor, calendar, delta) {
  let cursor = yearStart(anchor, calendar);
  if (delta === 0) return cursor;
  const key = yearKey(cursor, calendar);
  const step = delta > 0 ? 1 : -1;
  let left = Math.abs(delta);
  while (left > 0) {
    cursor = shiftMonth(cursor, calendar, step);
    if (yearKey(cursor, calendar) !== key) left -= 1;
  }
  return yearStart(cursor, calendar);
}

// Number of days in the month that contains `anchor`, in the given calendar.
export function monthLength(anchor, calendar) {
  const start = monthStart(anchor, calendar);
  const key = monthKey(start, calendar);
  let count = 0;
  let cursor = start;
  while (count < 40 && monthKey(cursor, calendar) === key) {
    count += 1;
    cursor = addDays(cursor, 1);
  }
  return count;
}

// Position of a date inside its month, counted from 0 (the 1st is 0).
function dayIndex(date, calendar) {
  return Math.round((date.getTime() - monthStart(date, calendar).getTime()) / 86400000);
}

// The date in the month that contains `target` with the same day of the month as `date`.
// A shorter month gives its last day instead (31 -> 30, 30 -> 28 or 29 in February).
// Counting days from the month start keeps this right for every calendar's month lengths.
export function sameDayInMonth(date, target, calendar) {
  const first = monthStart(target, calendar);
  return addDays(first, Math.min(dayIndex(date, calendar), monthLength(first, calendar) - 1));
}

// The date in the year that contains `target` with the same month position and day as `date`,
// clamped when that month is shorter (29 February -> 28 February) or the year has fewer months.
export function sameDayInYear(date, target, calendar) {
  const here = monthStart(date, calendar).getTime();
  const from = monthsOfYear(date, calendar, "en-US");
  const to = monthsOfYear(target, calendar, "en-US");
  const found = from.findIndex((month) => month.start.getTime() === here);
  const month = to[Math.min(found < 0 ? 0 : found, to.length - 1)];
  return sameDayInMonth(date, month.start, calendar);
}

// Nearest date inside [min, max].
export function clampDate(date, min, max) {
  if (date < min) return min;
  if (date > max) return max;
  return date;
}
export function yearsBetween(minDate, maxDate, calendar, locale) {
  const first = yearStart(minDate, calendar);
  const last = yearStart(maxDate, calendar);
  const out = [];
  let cursor = first;
  for (let i = 0; i < 400; i += 1) {
    out.push({ date: cursor, label: yearLabel(cursor, calendar, locale) });
    if (yearKey(cursor, calendar) === yearKey(last, calendar)) break;
    cursor = shiftYear(cursor, calendar, 1);
  }
  return out;
}

function weekStart(locale) {
  try {
    const info = new Intl.Locale(locale).weekInfo;
    if (info && info.firstDay) return info.firstDay % 7;
  } catch {
    /* ignore */
  }
  return locale.startsWith("fa") ? 6 : 0;
}

export function formatWhen(date, calendar, locale) {
  return dtf(locale, {
    calendar,
    timeZone: "UTC",
    weekday: "long",
    day: "numeric",
    month: "long",
    year: "numeric",
  }).format(date);
}

export function formatWhenShort(date, calendar, locale) {
  return dtf(locale, {
    calendar,
    timeZone: "UTC",
    weekday: "short",
    day: "numeric",
    month: "short",
    year: "numeric",
  }).format(date);
}

export function formatMonthTitle(date, calendar, locale) {
  const parts = dtf(locale, {
    calendar,
    timeZone: "UTC",
    month: "long",
    year: "numeric",
  }).formatToParts(date);

  const keepEra = calendar === "japanese" || calendar === "roc";
  const filtered = keepEra
    ? parts
    : parts.filter((part) => part.type !== "era");

  return filtered
    .map((part) => part.value)
    .join("")
    .replace(/\s+/g, " ")
    .trim();
}

export function monthGrid(anchor, calendar, locale) {
  const start = monthStart(anchor, calendar);
  const key = monthKey(start, calendar);
  const days = [];
  let cursor = start;
  for (let i = 0; i < 40 && monthKey(cursor, calendar) === key; i += 1) {
    days.push(cursor);
    cursor = addDays(cursor, 1);
  }
  const startIndex = weekStart(locale);
  const lead = (days[0].getUTCDay() - startIndex + 7) % 7;
  const cells = [];
  for (let i = 0; i < lead; i += 1) cells.push(null);
  for (const day of days) {
    cells.push({
      date: day,
      label: dtf(locale, {
        calendar,
        timeZone: "UTC",
        day: "numeric",
      }).format(day),
    });
  }
  while (cells.length % 7 !== 0) cells.push(null);
  const weekdays = [];
  const sunday = new Date(Date.UTC(2023, 0, 1, 12));
  for (let i = 0; i < 7; i += 1) {
    const day = addDays(sunday, startIndex + i);
    weekdays.push(
      // Full Persian weekday names do not fit a seven-column mini grid.
      dtf(locale, { timeZone: "UTC", weekday: locale.startsWith("fa") ? "narrow" : "short" }).format(day),
    );
  }
  return {
    title: formatMonthTitle(start, calendar, locale),
    weekdays,
    cells,
    days,
  };
}
