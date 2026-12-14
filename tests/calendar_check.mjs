import assert from "node:assert/strict";
import { messages } from "../web/i18n.js";
import {
  addDays,
  calendarWorks,
  clampDate,
  fromISO,
  monthGrid,
  monthLength,
  monthsOfYear,
  sameDay,
  sameDayInMonth,
  sameDayInYear,
  shiftMonth,
  supportedCalendars,
  todayCivil,
  toISO,
  yearsBetween,
} from "../web/calendar.js";

const enKeys = Object.keys(messages.en).sort();
const faKeys = Object.keys(messages.fa).sort();
assert.deepEqual(faKeys, enKeys, "Persian and English must have the same UI keys");
for (const key of enKeys) {
  assert.ok(messages.en[key].length > 0, key);
  assert.ok(messages.fa[key].length > 0, key);
}

const today = fromISO("2026-12-04");
assert.equal(toISO(today), "2026-12-04");
assert.equal(toISO(addDays(today, -1)), "2026-12-03");

const required = ["gregory", "persian", "islamic-umalqura"];
for (const id of required) {
  assert.equal(calendarWorks(id), true, id);
}

const ids = supportedCalendars();
assert.ok(ids.includes("hebrew"));
assert.ok(ids.includes("indian"));

for (const id of ids) {
  const grid = monthGrid(today, id, "en-US");
  assert.equal(grid.weekdays.length, 7, id);
  assert.ok(grid.days.length >= 28 && grid.days.length <= 31, `${id} length ${grid.days.length}`);
  const isos = grid.days.map(toISO);
  assert.equal(new Set(isos).size, isos.length, id);
  assert.ok(grid.days.some((day) => sameDay(day, today)), id);
  const next = shiftMonth(today, id, 1);
  const prev = shiftMonth(today, id, -1);
  assert.notEqual(toISO(monthStartSafe(next, id)), toISO(monthStartSafe(today, id)));
  assert.notEqual(toISO(monthStartSafe(prev, id)), toISO(monthStartSafe(today, id)));
}

function monthStartSafe(date, id) {
  return monthGrid(date, id, "en-US").days[0];
}

const greg = monthGrid(today, "gregory", "en-US");
assert.equal(greg.days.length, 31);
assert.equal(greg.weekdays[0].startsWith("S"), true);

const persian = monthGrid(today, "persian", "fa-IR");
assert.equal(persian.days.length, 30);
assert.match(persian.title, /\u0622\u0630\u0631/);

const hijri = monthGrid(today, "islamic-umalqura", "en-US");
assert.ok(hijri.days.length === 29 || hijri.days.length === 30);

const faWeek = monthGrid(today, "persian", "fa-IR");
const saturday = new Intl.DateTimeFormat("fa-IR", { timeZone: "UTC", weekday: "narrow" }).format(
  new Date(Date.UTC(2023, 0, 7, 12)),
);
assert.equal(faWeek.weekdays[0], saturday);

assert.equal(toISO(todayCivil()).length, 10);

const pickToday = fromISO("2026-12-04");
for (const id of ids) {
  const months = monthsOfYear(pickToday, id, "en-US");
  assert.ok(months.length === 12 || months.length === 13, `${id} months`);
  assert.ok(months[0].start <= pickToday, `${id} first start`);
  const last = months[months.length - 1].start;
  assert.ok(addDays(last, 31) > pickToday, `${id} last start`);
  const years = yearsBetween(addDays(pickToday, -365), pickToday, id, "en-US");
  assert.ok(years.length === 2 || years.length === 3, `${id} years`);
}
assert.equal(monthsOfYear(pickToday, "gregory", "en-US").length, 12);
assert.equal(toISO(monthsOfYear(pickToday, "persian", "en-US")[0].start), "2026-03-21");
// Changing the month or year of the date picker keeps the picked day; a shorter month gives
// its last day. Holds for every calendar's own month lengths.
const dayOf = (date, id) => Math.round((date - monthGrid(date, id, "en-US").days[0]) / 86400000);
assert.equal(toISO(sameDayInMonth(fromISO("2026-01-31"), fromISO("2026-04-01"), "gregory")), "2026-04-30");
assert.equal(toISO(sameDayInMonth(fromISO("2026-03-31"), fromISO("2026-02-01"), "gregory")), "2026-02-28");
assert.equal(toISO(sameDayInMonth(fromISO("2024-03-31"), fromISO("2024-02-01"), "gregory")), "2024-02-29");
assert.equal(toISO(sameDayInMonth(fromISO("2026-03-15"), fromISO("2026-07-01"), "gregory")), "2026-07-15");
assert.equal(toISO(sameDayInYear(fromISO("2024-02-29"), fromISO("2025-01-01"), "gregory")), "2025-02-28");
assert.equal(toISO(sameDayInYear(fromISO("2025-07-15"), fromISO("2024-01-01"), "gregory")), "2024-07-15");
const solar = monthsOfYear(fromISO("2026-08-22"), "persian", "en-US");
const lastShahrivar = addDays(solar[5].start, 30);
assert.equal(monthLength(solar[5].start, "persian"), 31);
assert.equal(monthLength(solar[6].start, "persian"), 30);
assert.equal(toISO(sameDayInMonth(lastShahrivar, solar[6].start, "persian")), toISO(addDays(solar[6].start, 29)));
assert.equal(toISO(sameDayInMonth(lastShahrivar, solar[4].start, "persian")), toISO(addDays(solar[4].start, 30)));
for (const id of ids) {
  const year = monthsOfYear(pickToday, id, "en-US");
  for (const from of year) {
    const fromLen = monthLength(from.start, id);
    for (const index of new Set([0, 14, fromLen - 1])) {
      if (index >= fromLen) continue;
      const date = addDays(from.start, index);
      for (const to of year) {
        const got = sameDayInMonth(date, to.start, id);
        const want = addDays(to.start, Math.min(index, monthLength(to.start, id) - 1));
        assert.equal(toISO(got), toISO(want), `${id} ${toISO(date)} -> ${toISO(to.start)}`);
        assert.equal(toISO(monthGrid(got, id, "en-US").days[0]), toISO(to.start), `${id} month of ${toISO(got)}`);
        assert.equal(dayOf(got, id), Math.min(index, monthLength(to.start, id) - 1), `${id} day`);
      }
      for (const step of [-1, 1]) {
        const other = monthsOfYear(addDays(year[0].start, step * 370), id, "en-US");
        const moved = sameDayInYear(date, other[0].start, id);
        assert.ok(
          other.some((m) => toISO(m.start) === toISO(monthGrid(moved, id, "en-US").days[0])),
          `${id} year move ${toISO(date)} lands in the target year`,
        );
      }
    }
  }
}
const lowest = fromISO("2025-12-08");
const highest = fromISO("2026-12-08");
assert.equal(toISO(clampDate(fromISO("2026-12-31"), lowest, highest)), "2026-12-08");
assert.equal(toISO(clampDate(fromISO("2025-01-01"), lowest, highest)), "2025-12-08");
assert.equal(toISO(clampDate(fromISO("2026-05-05"), lowest, highest)), "2026-05-05");
console.log("calendar and i18n checks passed", ids.join(", "));
