const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");

function loadFestivals(fetchImpl) {
  const store = new Map();
  const localStorage = {
    getItem: (key) => (store.has(key) ? store.get(key) : null),
    setItem: (key, value) => store.set(key, String(value)),
    removeItem: (key) => store.delete(key),
    get length() { return store.size; },
    key: (index) => [...store.keys()][index] || null,
  };
  const context = {
    window: { localStorage, dispatchEvent() {} },
    localStorage,
    Date,
    Intl,
    fetch: fetchImpl || (async () => { throw new Error("offline"); }),
    AbortController,
    setTimeout,
    clearTimeout,
    CustomEvent: class CustomEvent {},
  };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync("js/holidays.js", "utf8"), context);
  return context.window.CalFestivals;
}

function on(api, year, month, day) {
  return api.getFestivalsForDate(new Date(year, month - 1, day));
}

function holiday(items) {
  return items.find((item) => item.kind === "cn-holiday") || null;
}

function workday(items) {
  return items.find((item) => item.kind === "cn-workday") || null;
}

function days(year, month, start, end) {
  const out = [];
  for (let day = start; day <= end; day++) out.push([year, month, day]);
  return out;
}

test("2026 statutory holidays follow the State Council day counts", () => {
  const api = loadFestivals();
  const ranges = [
    ["元旦", days(2026, 1, 1, 3)],
    ["春节", days(2026, 2, 15, 23)],
    ["清明", days(2026, 4, 4, 6)],
    ["劳动节", days(2026, 5, 1, 5)],
    ["端午", days(2026, 6, 19, 21)],
    ["中秋", days(2026, 9, 25, 27)],
    ["国庆", days(2026, 10, 1, 7)],
  ];
  for (const [name, dates] of ranges) {
    for (const [year, month, day] of dates) {
      assert.equal(holiday(on(api, year, month, day))?.name, `${name} · 放假`, `${year}-${month}-${day}`);
    }
  }
  assert.equal(ranges.reduce((sum, [, dates]) => sum + dates.length, 0), 3 + 9 + 3 + 5 + 3 + 3 + 7);

  for (const [year, month, day] of [[2026, 2, 14], [2026, 2, 24], [2026, 9, 24], [2026, 10, 8]]) {
    assert.equal(holiday(on(api, year, month, day)), null, `${month}-${day} is not a holiday`);
  }
});

test("2026 makeup weekends are marked as 调休 workdays", () => {
  const api = loadFestivals();
  const expected = [
    [1, 4, "元旦调休，当日上班"],
    [2, 14, "春节调休，当日上班"],
    [2, 28, "春节调休，当日上班"],
    [5, 9, "劳动节调休，当日上班"],
    [9, 20, "国庆调休，当日上班"],
    [10, 10, "国庆调休，当日上班"],
  ];
  for (const [month, day, detail] of expected) {
    const item = workday(on(api, 2026, month, day));
    assert.ok(item, `${month}-${day} should be a workday`);
    assert.equal(item.name, "调休");
    assert.equal(item.detail, detail);
    assert.equal(holiday(on(api, 2026, month, day)), null);
  }
  assert.equal(workday(on(api, 2026, 9, 25)), null);
});

test("2025 statutory holidays and makeup days stay on the announced dates", () => {
  const api = loadFestivals();
  assert.equal(holiday(on(api, 2025, 1, 1))?.name, "元旦 · 放假");
  assert.equal(holiday(on(api, 2025, 1, 2)), null);
  for (const [year, month, day] of [...days(2025, 1, 28, 31), ...days(2025, 2, 1, 4)]) {
    assert.equal(holiday(on(api, year, month, day))?.name, "春节 · 放假");
  }
  for (const [year, month, day] of days(2025, 10, 1, 8)) {
    assert.equal(holiday(on(api, year, month, day))?.name, "国庆 · 放假");
  }
  assert.equal(workday(on(api, 2025, 1, 26))?.detail, "春节调休，当日上班");
  assert.equal(workday(on(api, 2025, 2, 8))?.detail, "春节调休，当日上班");
  assert.equal(workday(on(api, 2025, 4, 27))?.detail, "劳动节调休，当日上班");
  assert.equal(workday(on(api, 2025, 9, 28))?.detail, "国庆调休，当日上班");
  assert.equal(workday(on(api, 2025, 10, 11))?.detail, "国庆调休，当日上班");
});

test("holiday API keeps both rest days and makeup workdays", async () => {
  const api = loadFestivals(async () => ({
    ok: true,
    async json() {
      return {
        code: 0,
        holiday: {
          "2027-02-06": { holiday: true, name: "春节", wage: 3 },
          "2027-02-07": { holiday: true, name: "春节", wage: 2 },
          "2027-02-05": { holiday: false, name: "春节前补班", wage: 1, target: "春节" },
          "02-08": { holiday: false, name: "普通周一", wage: 2 },
        },
      };
    },
  }));

  await api.ensureYear(2027);

  assert.equal(holiday(on(api, 2027, 2, 6))?.name, "春节 · 放假");
  assert.equal(holiday(on(api, 2027, 2, 7))?.name, "春节 · 放假");
  assert.equal(workday(on(api, 2027, 2, 5))?.detail, "春节调休，当日上班");
  assert.equal(workday(on(api, 2027, 2, 8)), null);
  assert.equal(holiday(on(api, 2026, 2, 22))?.name, "春节 · 放假");
});

test("countdown gives the next statutory holiday and every remaining one", () => {
  const api = loadFestivals();
  const viewed = new Date(2026, 8, 22, 15, 30);
  const { ongoing, next, all } = api.upcomingStatutory(viewed);

  assert.equal(ongoing, null);
  assert.equal(next.name, "中秋");
  assert.equal(next.daysUntil, 3);
  assert.equal(next.length, 3);
  assert.equal(next.official, true);
  assert.deepEqual(Array.from(all.slice(0, 2), (item) => [item.name, item.daysUntil, item.length]), [
    ["中秋", 3, 3],
    ["国庆", 9, 7],
  ]);
  assert.ok(all.some((item) => item.start.getFullYear() === 2027 && item.name === "春节" && item.official === false));
  assert.ok(all.every((item) => item.daysUntil >= 0));
  assert.equal(all.filter((item) => item.name === "调休").length, 0);
  assert.equal(all.some((item) => item.name === "春节" && item.start.getFullYear() === 2026), false);
});

test("an ongoing holiday keeps its remaining days and still counts the next one", () => {
  const api = loadFestivals();
  const { ongoing, next, all } = api.upcomingStatutory(new Date(2026, 8, 26, 8));

  assert.equal(ongoing.name, "中秋");
  assert.equal(ongoing.daysUntil, -1);
  assert.equal(ongoing.length + ongoing.daysUntil, 2);
  assert.equal(next.name, "国庆");
  assert.equal(next.daysUntil, 5);
  assert.equal(all[0], ongoing);
});

test("the day after National Day counts down to the next New Year", () => {
  const api = loadFestivals();
  const { next, all } = api.upcomingStatutory(new Date(2026, 9, 8, 12));

  assert.equal(next.name, "元旦");
  assert.equal(next.start.getFullYear(), 2027);
  assert.equal(next.start.getMonth(), 0);
  assert.equal(next.start.getDate(), 1);
  assert.equal(all[0], next);
  assert.equal(all.filter((item) => item.start.getFullYear() === 2026).length, 0);
});

test("Spring Festival countdown starts on the first vacation day, not the makeup workday", () => {
  const api = loadFestivals();
  const { next } = api.upcomingStatutory(new Date(2026, 1, 10, 9));

  assert.equal(next.name, "春节");
  assert.equal(next.start.getDate(), 15);
  assert.equal(next.daysUntil, 5);
  assert.equal(next.length, 9);
});

test("calendar marks 调休 days separately from statutory holidays", () => {
  const ui = fs.readFileSync("js/ui/calendar.ui.js", "utf8");
  const css = fs.readFileSync("styles.css", "utf8");

  assert.match(ui, /has-workday/);
  assert.match(ui, /festBadgeText/);
  assert.match(ui, /compact \? "调休"/);
  assert.match(css, /\.cal-cell-fest\.kind-cn-workday/);
  assert.match(css, /\.cal-cell\.has-workday \.day-num\.sun/);
  assert.match(ui, /renderHolidayCountdown/);
  assert.match(ui, /还有 /);
  assert.match(fs.readFileSync("index.html", "utf8"), /id="cal-holiday-countdown"/);
  assert.match(fs.readFileSync("index.html", "utf8"), /id="home-holiday-countdown"/);
  assert.match(css, /\.cal-holiday-chip/);
});
