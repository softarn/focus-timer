'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { createTimer, countFocusCompletions } = require('./timer.js');
const {
  normalizeMinutes, loadSettings, saveSettings, loadAutoStart, saveAutoStart, loadDailyGoal, saveDailyGoal,
  getTodayCount, getTodayTotals, getTodaySessions, recordFocusComplete, hasShownGoalToday, recordGoalShown,
  clearToday
} = require('./settings.js');

const defaults = { focusMinutes: 25, breakMinutes: 5, longBreakMinutes: 15 };
const countKey = 'focus-timer.daily-count';
const sessionsKey = 'focus-timer.daily-sessions';

function memoryStorage() {
  const values = new Map();
  return {
    getItem: key => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value)
  };
}

test('minutes clamp to 1–90, round to whole numbers and reject non-numeric input', () => {
  assert.deepStrictEqual([0, 1, 90, 91, 4.49, 4.5].map(normalizeMinutes), [1, 1, 90, 90, 4, 5]);
  for (const value of ['abc', '15', '', null, undefined, true, NaN, Infinity]) {
    assert.strictEqual(normalizeMinutes(value), null);
  }
});

test('settings start at defaults and save whole minutes within the limits', () => {
  const storage = memoryStorage();
  assert.deepStrictEqual(loadSettings(storage), defaults);

  let stored;
  const capturingStorage = {
    getItem: storage.getItem,
    setItem(key, value) {
      stored = JSON.parse(value);
      storage.setItem(key, value);
    }
  };
  saveSettings(capturingStorage, { focusMinutes: 91, breakMinutes: 4.5, longBreakMinutes: 20.5 });
  assert.deepStrictEqual(stored, { focusMinutes: 90, breakMinutes: 5, longBreakMinutes: 21 });
  assert.deepStrictEqual(loadSettings(storage), stored);

  saveSettings(storage, { focusMinutes: 10, breakMinutes: 'bad' });
  assert.deepStrictEqual(loadSettings(storage), defaults);
});

test('saved numeric minutes are normalized and corrupt settings return defaults', () => {
  const storage = { getItem: () => '{"focusMinutes":0,"breakMinutes":8.7}' };
  assert.deepStrictEqual(loadSettings(storage), { focusMinutes: 1, breakMinutes: 9, longBreakMinutes: 15 });
  for (const saved of ['{', 'null', '[]', '{"focusMinutes":15}', '{"focusMinutes":"15","breakMinutes":2}']) {
    assert.deepStrictEqual(loadSettings({ getItem: () => saved }), defaults);
  }
});

test('old settings and invalid stored long breaks load with the default long break', () => {
  const storage = memoryStorage();
  for (const longBreakMinutes of [undefined, '20', null, false]) {
    storage.setItem('focus-timer.settings', JSON.stringify({
      focusMinutes: 12, breakMinutes: 3, longBreakMinutes
    }));
    assert.deepStrictEqual(loadSettings(storage), { focusMinutes: 12, breakMinutes: 3, longBreakMinutes: 15 });
  }
});

test('auto-start defaults to false and remembers true and false', () => {
  const storage = memoryStorage();
  assert.strictEqual(loadAutoStart(storage), false);

  for (const value of [true, false]) {
    saveAutoStart(storage, value);
    assert.strictEqual(storage.getItem('focus-timer.auto-start'), String(value));
    assert.strictEqual(loadAutoStart(storage), value);
  }
});

test('only the string true enables auto-start', () => {
  const storage = memoryStorage();
  for (const saved of ['{', 'TRUE', ' true ', '1', 'null', '', true]) {
    storage.setItem('focus-timer.auto-start', saved);
    assert.strictEqual(loadAutoStart(storage), false);
  }
});

test('auto-start tolerates unavailable storage and storage errors', () => {
  const storage = {
    getItem() { throw new Error('read blocked'); },
    setItem() { throw new Error('write blocked'); }
  };
  for (const unavailable of [undefined, storage]) {
    assert.strictEqual(loadAutoStart(unavailable), false);
    assert.doesNotThrow(() => saveAutoStart(unavailable, true));
  }
});

test('a daily goal accepts whole numbers from 1 to 24 and clears on invalid input', () => {
  const storage = memoryStorage();
  assert.strictEqual(loadDailyGoal(storage), null);

  for (const goal of [1, 6, 24]) {
    saveDailyGoal(storage, goal);
    assert.strictEqual(loadDailyGoal(storage), goal);
  }
  for (const goal of [0, 25, 1.5, 'text', '6', '', null, undefined, true, NaN, Infinity]) {
    saveDailyGoal(storage, 6);
    saveDailyGoal(storage, goal);
    assert.strictEqual(loadDailyGoal(storage), null);
  }
});

test('corrupt or invalid stored daily goals read as no goal', () => {
  for (const saved of ['{', 'null', '{}', '[6]', '"6"', 'true', '0', '25', '1.5', '']) {
    assert.strictEqual(loadDailyGoal({ getItem: () => saved }), null);
  }
});

test('the goal message is marked as shown only for the recorded local day', () => {
  const storage = memoryStorage();
  const morning = new Date(2026, 11, 31, 0, 1);
  const beforeMidnight = new Date(2026, 11, 31, 23, 59);
  const afterMidnight = new Date(2027, 0, 1, 0, 1);

  assert.strictEqual(hasShownGoalToday(storage, morning), false);
  recordGoalShown(storage, morning);
  assert.strictEqual(hasShownGoalToday(storage, morning), true);
  assert.strictEqual(hasShownGoalToday(storage, beforeMidnight), true);
  assert.strictEqual(hasShownGoalToday(storage, afterMidnight), false);
  recordGoalShown(storage, afterMidnight);
  assert.strictEqual(hasShownGoalToday(storage, afterMidnight), true);
  assert.strictEqual(hasShownGoalToday(storage, beforeMidnight), false);
});

test('a corrupt goal message marker or invalid date reads as unshown', () => {
  const now = new Date(2026, 10, 27);
  for (const saved of ['{', 'true', '2026-11-27-extra', '"2026-11-27"', '2026-11-32']) {
    assert.strictEqual(hasShownGoalToday({ getItem: () => saved }, now), false);
  }

  const storage = memoryStorage();
  recordGoalShown(storage, now);
  recordGoalShown(storage, NaN);
  assert.strictEqual(hasShownGoalToday(storage, NaN), false);
  assert.strictEqual(hasShownGoalToday(storage, now), true);
});

test('clearing today resets the count, sessions and goal marker while preserving preferences', () => {
  const storage = memoryStorage();
  const morning = new Date(2026, 10, 27, 0, 1);
  const evening = new Date(2026, 10, 27, 23, 59);
  const date = '2026-11-27';
  const settings = { focusMinutes: 30, breakMinutes: 10, longBreakMinutes: 20 };
  saveSettings(storage, settings);
  saveDailyGoal(storage, 2);
  recordFocusComplete(storage, morning);
  recordFocusComplete(storage, morning);
  recordGoalShown(storage, morning);

  clearToday(storage, evening);

  assert.deepStrictEqual(JSON.parse(storage.getItem(countKey)), { date, count: 0, focusedMinutes: 0 });
  assert.deepStrictEqual(JSON.parse(storage.getItem(sessionsKey)), { date, sessions: [] });
  assert.strictEqual(getTodayCount(storage, evening), 0);
  assert.deepStrictEqual(getTodaySessions(storage, evening), []);
  assert.strictEqual(hasShownGoalToday(storage, evening), false);
  assert.deepStrictEqual(loadSettings(storage), settings);
  assert.strictEqual(loadDailyGoal(storage), 2);
  assert.strictEqual(recordFocusComplete(storage, evening), 1);
  assert.deepStrictEqual(getTodaySessions(storage, evening), [evening.getTime()]);
});

test('clearing today preserves records and the goal marker dated another day', () => {
  const storage = memoryStorage();
  const yesterday = new Date(2026, 10, 26, 23, 59);
  const today = new Date(2026, 10, 27, 0, 1);
  recordFocusComplete(storage, yesterday);
  recordGoalShown(storage, yesterday);

  clearToday(storage, today);

  assert.strictEqual(getTodayCount(storage, yesterday), 1);
  assert.deepStrictEqual(getTodaySessions(storage, yesterday), [yesterday.getTime()]);
  assert.strictEqual(hasShownGoalToday(storage, yesterday), true);
});

test('clearing today with an invalid date leaves storage untouched', () => {
  const calls = [];
  const storage = {
    getItem: key => calls.push(key),
    setItem: key => calls.push(key)
  };

  clearToday(storage, new Date(NaN));

  assert.deepStrictEqual(calls, []);
});

test('missing storage and read or write exceptions are handled', () => {
  const now = new Date(2026, 10, 27);
  function fail() { throw new Error('Storage unavailable'); }

  for (const storage of [undefined, { getItem: fail, setItem: fail }]) {
    assert.deepStrictEqual(loadSettings(storage), defaults);
    assert.doesNotThrow(() => saveSettings(storage, defaults));
    assert.strictEqual(loadDailyGoal(storage), null);
    assert.doesNotThrow(() => saveDailyGoal(storage, 6));
    assert.strictEqual(hasShownGoalToday(storage, now), false);
    assert.doesNotThrow(() => recordGoalShown(storage, now));
    assert.strictEqual(getTodayCount(storage, now), 0);
    assert.strictEqual(recordFocusComplete(storage, now), 0);
    assert.doesNotThrow(() => clearToday(storage, now));
  }

  const readOnlyStorage = { getItem: () => null, setItem: fail };
  assert.doesNotThrow(() => saveSettings(readOnlyStorage, defaults));
  assert.doesNotThrow(() => saveDailyGoal(readOnlyStorage, 6));
  assert.strictEqual(loadDailyGoal(readOnlyStorage), null);
  assert.doesNotThrow(() => recordGoalShown(readOnlyStorage, now));
  assert.strictEqual(hasShownGoalToday(readOnlyStorage, now), false);
  assert.strictEqual(recordFocusComplete(readOnlyStorage, now), 0);
  assert.doesNotThrow(() => clearToday(readOnlyStorage, now));
});

test('a legacy daily count keeps its sessions and starts at zero focused minutes', () => {
  const storage = memoryStorage();
  const now = new Date(2026, 10, 27, 12).getTime();
  storage.setItem(countKey, JSON.stringify({ date: '2026-11-27', count: 3 }));
  assert.deepStrictEqual(getTodayTotals(storage, now), { count: 3, focusedMinutes: 0 });
  assert.strictEqual(recordFocusComplete(storage, now, 25), 4);
  assert.deepStrictEqual(getTodayTotals(storage, now), { count: 4, focusedMinutes: 25 });
});

test('the daily count rolls over at local midnight', () => {
  const storage = memoryStorage();
  const morning = new Date(2026, 11, 31, 0, 1);
  const beforeMidnight = new Date(2026, 11, 31, 23, 59);
  const afterMidnight = new Date(2027, 0, 1, 0, 1);

  assert.strictEqual(getTodayCount(storage, morning), 0);
  assert.strictEqual(recordFocusComplete(storage, morning), 1);
  assert.strictEqual(getTodayCount(storage, beforeMidnight), 1);
  assert.strictEqual(recordFocusComplete(storage, beforeMidnight), 2);
  assert.strictEqual(getTodayCount(storage, afterMidnight), 0);
  assert.strictEqual(recordFocusComplete(storage, afterMidnight), 1);
  assert.strictEqual(getTodayCount(storage, afterMidnight), 1);
});

test('corrupt daily counts read as zero and a completion replaces them', () => {
  const now = new Date(2026, 10, 27);
  const storage = memoryStorage();

  assert.strictEqual(recordFocusComplete(storage, now), 1);
  const { date } = JSON.parse(storage.getItem(countKey));
  for (const corrupt of ['{', JSON.stringify({ date, count: -1 }), JSON.stringify({ date, count: '2' })]) {
    storage.setItem(countKey, corrupt);
    assert.strictEqual(getTodayCount(storage, now), 0);
    assert.strictEqual(recordFocusComplete(storage, now), 1);
    assert.strictEqual(getTodayCount(storage, now), 1);
  }
});

test('focus session end times are returned newest first and roll over at local midnight', () => {
  const storage = memoryStorage();
  const early = new Date(2026, 11, 31, 0, 1).getTime();
  const late = new Date(2026, 11, 31, 23, 59).getTime();
  const midnight = new Date(2027, 0, 1).getTime();

  assert.deepStrictEqual(getTodaySessions(storage, late), []);
  assert.strictEqual(recordFocusComplete(storage, late), 1);
  assert.strictEqual(recordFocusComplete(storage, new Date(early)), 2);
  assert.deepStrictEqual(getTodaySessions(storage, late), [late, early]);
  storage.setItem(sessionsKey, JSON.stringify({ date: '2026-12-31', sessions: [early, late] }));
  assert.deepStrictEqual(getTodaySessions(storage, late), [late, early]);
  assert.deepStrictEqual(getTodaySessions(storage, midnight), []);

  assert.strictEqual(recordFocusComplete(storage, midnight), 1);
  assert.deepStrictEqual(getTodaySessions(storage, midnight), [midnight]);
  assert.deepStrictEqual(getTodaySessions(storage, late), []);
});

test('session history keeps the 100 newest end times while the daily count keeps growing', () => {
  const storage = memoryStorage();
  const start = new Date(2026, 10, 27, 12).getTime();
  const endTimes = Array.from({ length: 105 }, (_, index) => start + index * 120000);
  for (const endedAt of endTimes.slice().reverse()) recordFocusComplete(storage, endedAt);

  const now = endTimes.at(-1);
  const newest = endTimes.slice(-100).reverse();
  assert.deepStrictEqual(getTodaySessions(storage, now), newest);
  assert.deepStrictEqual(JSON.parse(storage.getItem(sessionsKey)), { date: '2026-11-27', sessions: newest });
  assert.deepStrictEqual(JSON.parse(storage.getItem(countKey)), { date: '2026-11-27', count: 105, focusedMinutes: 0 });
});

test('corrupt session history reads as empty and the next completion replaces it', () => {
  const storage = memoryStorage();
  const now = new Date(2026, 10, 27, 12).getTime();
  const yesterday = new Date(2026, 10, 26, 12).getTime();
  const date = '2026-11-27';
  const corruptEntries = [
    '{', 'null', '[]', JSON.stringify({ date, sessions: {} }),
    ...[[now, String(now)], [null], [now + 0.5], [Number.MAX_SAFE_INTEGER], [yesterday]]
      .map(sessions => JSON.stringify({ date, sessions }))
  ];

  for (const [index, corrupt] of corruptEntries.entries()) {
    storage.setItem(sessionsKey, corrupt);
    assert.deepStrictEqual(getTodaySessions(storage, now), []);
    assert.strictEqual(recordFocusComplete(storage, now), index + 1);
    assert.deepStrictEqual(getTodaySessions(storage, now), [now]);
    assert.strictEqual(getTodayCount(storage, now), index + 1);
  }
});

test('session storage read or write failures leave the daily count working', () => {
  const storage = memoryStorage();
  const now = new Date(2026, 10, 27, 12).getTime();
  function fail() { throw new Error('Session storage unavailable'); }
  const unreadable = {
    ...storage,
    getItem: key => key === sessionsKey ? fail() : storage.getItem(key)
  };
  const unwritable = {
    ...storage,
    setItem: (key, value) => key === sessionsKey ? fail() : storage.setItem(key, value)
  };

  assert.deepStrictEqual(getTodaySessions(undefined, now), []);
  assert.deepStrictEqual(getTodaySessions(unreadable, now), []);
  assert.strictEqual(recordFocusComplete(unreadable, now), 1);
  assert.strictEqual(recordFocusComplete(unwritable, now), 2);
  assert.strictEqual(getTodayCount(storage, now), 2);
  assert.deepStrictEqual(getTodaySessions(storage, now), []);
});

test('the daily count records only focus completions across late ticks', () => {
  const storage = memoryStorage();
  const timer = createTimer({ focusMs: 60000, breakMs: 60000 });
  const start = new Date(2026, 10, 27, 12).getTime();
  timer.start(start);

  function tickAndRecord(now) {
    const phase = timer.getState().phase;
    const completions = countFocusCompletions(phase, timer.tick(now));
    for (let i = 0; i < completions; i++) recordFocusComplete(storage, now);
    return getTodayCount(storage, now);
  }

  assert.strictEqual(tickAndRecord(start + 60000), 1);
  assert.strictEqual(tickAndRecord(start + 120000), 1);
  assert.strictEqual(tickAndRecord(start + 420000), 4);
  assert.strictEqual(tickAndRecord(start + 600000), 5);
});

test('loads as a plain script without module/DOM', () => {
  const vm = require('node:vm');
  const fs = require('node:fs');
  const ctx = {};
  ctx.self = ctx;
  vm.runInNewContext(fs.readFileSync(__dirname + '/settings.js', 'utf8'), ctx);
  assert.strictEqual(ctx.PomodoroSettings.normalizeMinutes(91), 90);
  assert.strictEqual(ctx.PomodoroSettings.loadSettings().focusMinutes, 25);
});

test('a fresh settings script reads saved sessions, goal and marker alongside settings and count', () => {
  const vm = require('node:vm');
  const fs = require('node:fs');
  const storage = memoryStorage();
  const now = new Date(2026, 10, 27);
  const settings = { focusMinutes: 30, breakMinutes: 10, longBreakMinutes: 20 };
  saveSettings(storage, settings);
  recordFocusComplete(storage, now);
  saveDailyGoal(storage, 6);
  recordGoalShown(storage, now);

  const ctx = {};
  ctx.self = ctx;
  vm.runInNewContext(fs.readFileSync(__dirname + '/settings.js', 'utf8'), ctx);
  assert.strictEqual(ctx.PomodoroSettings.loadDailyGoal(storage), 6);
  assert.strictEqual(ctx.PomodoroSettings.hasShownGoalToday(storage, now), true);
  assert.deepStrictEqual(Array.from(ctx.PomodoroSettings.getTodaySessions(storage, now)), [now.getTime()]);
  assert.deepStrictEqual(JSON.parse(storage.getItem('focus-timer.settings')), settings);
  assert.deepStrictEqual(JSON.parse(storage.getItem(countKey)), { date: '2026-11-27', count: 1, focusedMinutes: 0 });
});
