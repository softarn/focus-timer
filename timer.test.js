'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { createTimer, formatTime, formatTitle, countFocusCompletions, FOCUS_MS, BREAK_MS } = require('./timer.js');

test('initial state is idle focus with 25:00', () => {
  const s = createTimer().getState();
  assert.strictEqual(s.phase, 'focus');
  assert.strictEqual(s.running, false);
  assert.strictEqual(s.remainingMs, FOCUS_MS);
  assert.strictEqual(s.remainingFraction, 1);
  assert.strictEqual(s.display, '25:00');
});

test('tick does nothing until started', () => {
  const t = createTimer();
  t.tick(5000);
  assert.strictEqual(t.getState().remainingMs, FOCUS_MS);
});

test('start counts down', () => {
  const t = createTimer();
  t.start(1000);
  assert.strictEqual(t.getState().remainingFraction, 1);
  t.tick(11000);
  const s = t.getState();
  assert.strictEqual(s.running, true);
  assert.strictEqual(s.remainingMs, FOCUS_MS - 10000);
  assert.strictEqual(s.remainingFraction, (FOCUS_MS - 10000) / FOCUS_MS);
  assert.strictEqual(s.display, '24:50');
});

test('pause stops countdown and no drift across pauses', () => {
  const t = createTimer();
  t.start(0);
  t.pause(10000);
  t.tick(500000); // ignored while paused
  assert.strictEqual(t.getState().remainingMs, FOCUS_MS - 10000);
  t.start(600000);
  t.pause(605000);
  assert.strictEqual(t.getState().remainingMs, FOCUS_MS - 15000);
  assert.strictEqual(t.getState().running, false);
});

test('reset returns to idle focus', () => {
  const t = createTimer();
  t.start(0);
  t.tick(FOCUS_MS + 1000); // now in break
  t.reset();
  const s = t.getState();
  assert.strictEqual(s.phase, 'focus');
  assert.strictEqual(s.running, false);
  assert.strictEqual(s.remainingMs, FOCUS_MS);
  assert.strictEqual(s.remainingFraction, 1);
});

test('with auto-start on, focus switches to break at zero, carrying overshoot, and back', () => {
  const t = createTimer({ autoStart: true });
  t.start(0);
  assert.strictEqual(t.tick(FOCUS_MS - 1), 0);
  assert.strictEqual(t.getState().phase, 'focus');
  assert.strictEqual(t.getState().remainingFraction, 1 / FOCUS_MS);
  assert.strictEqual(t.tick(FOCUS_MS + 2000), 1);
  let s = t.getState();
  assert.strictEqual(s.phase, 'break');
  assert.strictEqual(s.running, true);
  assert.strictEqual(s.remainingMs, BREAK_MS - 2000);
  assert.strictEqual(s.remainingFraction, (BREAK_MS - 2000) / BREAK_MS);
  assert.strictEqual(t.tick(FOCUS_MS + BREAK_MS), 1);
  s = t.getState();
  assert.strictEqual(s.phase, 'focus');
  assert.strictEqual(s.running, true);
  assert.strictEqual(s.remainingMs, FOCUS_MS);
  assert.strictEqual(s.remainingFraction, 1);
});

test('with auto-start off, both phase changes stop at the full next duration', () => {
  const t = createTimer({ focusMs: 1000, breakMs: 500, autoStart: false });
  t.start(100);
  assert.strictEqual(t.tick(1300), 1);
  let state = t.getState();
  assert.strictEqual(state.phase, 'break');
  assert.strictEqual(state.running, false);
  assert.strictEqual(state.hasStarted, true);
  assert.strictEqual(state.remainingMs, 500);
  assert.strictEqual(state.remainingFraction, 1);
  assert.strictEqual(t.tick(5000), 0);
  assert.deepStrictEqual(t.getState(), state);

  t.start(5000);
  assert.strictEqual(t.tick(5499), 0);
  assert.strictEqual(t.getState().remainingMs, 1);
  assert.strictEqual(t.tick(5600), 1);
  state = t.getState();
  assert.strictEqual(state.phase, 'focus');
  assert.strictEqual(state.running, false);
  assert.strictEqual(state.hasStarted, true);
  assert.strictEqual(state.remainingMs, 1000);
  assert.strictEqual(state.remainingFraction, 1);
});

test('a late tick with auto-start off reports one completion and stops at a full long break', () => {
  const t = createTimer({ focusMs: 1000, breakMs: 500, longBreakMs: 2500, autoStart: false });
  const completed = [];
  t.start(100);
  t.tick(600);
  t.setDurations({ focusMs: 2000, breakMs: 750, longBreakMs: 3000 });
  assert.strictEqual(t.tick(20000, (endedAt, duration) => {
    completed.push([endedAt, duration]);
    return true;
  }), 1);
  assert.deepStrictEqual(completed, [[1100, 1000]]);
  const state = t.getState();
  assert.strictEqual(state.phase, 'break');
  assert.strictEqual(state.isLongBreak, true);
  assert.strictEqual(state.running, false);
  assert.strictEqual(state.remainingMs, 3000);
});

test('changing auto-start mid-phase applies at the next phase end', () => {
  const t = createTimer({ focusMs: 1000, breakMs: 500, autoStart: false });
  t.start(0);
  t.tick(400);
  const focus = t.getState();
  t.setAutoStart(true);
  assert.deepStrictEqual(t.getState(), focus);
  assert.strictEqual(t.tick(1100), 1);
  const rest = t.getState();
  assert.strictEqual(rest.running, true);
  assert.strictEqual(rest.remainingMs, 400);

  t.setAutoStart(false);
  assert.deepStrictEqual(t.getState(), rest);
  assert.strictEqual(t.tick(1600), 1);
  assert.strictEqual(t.getState().phase, 'focus');
  assert.strictEqual(t.getState().running, false);
  assert.strictEqual(t.getState().remainingMs, 1000);
});

test('skipping a running break starts a full focus countdown from the skip time', () => {
  const t = createTimer({ focusMs: 1000, breakMs: 500 });
  t.start(0);
  assert.strictEqual(t.tick(1100), 1);
  assert.strictEqual(t.getState().phase, 'break');

  const skipTime = 1300;
  assert.strictEqual(t.skipBreak(skipTime), undefined);
  assert.strictEqual(t.getState().phase, 'focus');
  assert.strictEqual(t.getState().running, true);
  assert.strictEqual(t.getState().remainingMs, 1000);
  assert.strictEqual(t.getState().remainingFraction, 1);

  assert.strictEqual(t.tick(skipTime + 999), 0);
  assert.strictEqual(t.getState().phase, 'focus');
  assert.strictEqual(t.getState().remainingMs, 1);
  assert.strictEqual(t.tick(skipTime + 1000), 1);
  assert.strictEqual(t.getState().phase, 'break');
  assert.strictEqual(t.getState().remainingMs, 500);
  assert.strictEqual(t.getState().remainingFraction, 1);
});

test('skipping a paused break starts focus at the updated duration', () => {
  const t = createTimer({ focusMs: 1000, breakMs: 500 });
  t.start(0);
  t.pause(1100);
  assert.strictEqual(t.getState().phase, 'break');
  assert.strictEqual(t.getState().running, false);
  t.setDurations({ focusMs: 2000, breakMs: 750 });

  assert.strictEqual(t.skipBreak(5000), undefined);
  assert.strictEqual(t.getState().phase, 'focus');
  assert.strictEqual(t.getState().running, true);
  assert.strictEqual(t.getState().hasStarted, true);
  assert.strictEqual(t.getState().remainingMs, 2000);
  assert.strictEqual(t.getState().remainingFraction, 1);

  assert.strictEqual(t.tick(5250), 0);
  assert.strictEqual(t.getState().remainingMs, 1750);
  assert.strictEqual(t.getState().remainingFraction, 0.875);
});

test('skipping outside a break leaves idle, running, and paused focus unchanged', () => {
  const t = createTimer();
  const idle = t.getState();
  assert.strictEqual(t.skipBreak(100), undefined);
  assert.deepStrictEqual(t.getState(), idle);

  t.start(200);
  t.tick(500);
  const running = t.getState();
  assert.strictEqual(t.skipBreak(700), undefined);
  assert.deepStrictEqual(t.getState(), running);
  assert.strictEqual(t.tick(1000), 0);
  assert.strictEqual(t.getState().remainingMs, FOCUS_MS - 800);

  t.pause(1000);
  const paused = t.getState();
  assert.strictEqual(t.skipBreak(1500), undefined);
  assert.deepStrictEqual(t.getState(), paused);
});

test('a very late tick crosses several phases', () => {
  const t = createTimer({ focusMs: 1000, breakMs: 500 });
  t.start(0);
  // focus(1000) break(500) focus(1000) break(500) = 3000, then 200 into focus
  assert.strictEqual(t.tick(3200), 4);
  const s = t.getState();
  assert.strictEqual(s.phase, 'focus');
  assert.strictEqual(s.remainingMs, 800);
  assert.strictEqual(s.remainingFraction, 0.8);
});

test('a late tick uses the break selected after each focus completion', () => {
  const t = createTimer({ focusMs: 1000, breakMs: 500, longBreakMs: 2500 });
  const completed = [];
  t.start(0);
  assert.strictEqual(t.tick(4200, (endedAt, duration) => {
    completed.push([endedAt, duration]);
    return completed.length === 2;
  }), 3);
  assert.deepStrictEqual(completed, [[1000, 1000], [2500, 1000]]);
  assert.strictEqual(t.getState().phase, 'break');
  assert.strictEqual(t.getState().isLongBreak, true);
  assert.strictEqual(t.getState().remainingMs, 800);

  assert.strictEqual(t.tick(5000), 1);
  assert.strictEqual(t.getState().phase, 'focus');
  assert.strictEqual(t.getState().isLongBreak, false);
  assert.strictEqual(t.tick(6000, () => 1), 1);
  assert.strictEqual(t.getState().phase, 'break');
  assert.strictEqual(t.getState().isLongBreak, false);
  assert.strictEqual(t.getState().remainingMs, 500);

  assert.strictEqual(t.tick(11200, endedAt => endedAt === 7500), 4);
  assert.strictEqual(t.getState().phase, 'break');
  assert.strictEqual(t.getState().isLongBreak, false);
  assert.strictEqual(t.getState().remainingMs, 300);
});

test('a requested long break defaults to 15 minutes and clears on skip or reset', () => {
  const t = createTimer();
  t.start(0);
  assert.strictEqual(t.tick(FOCUS_MS, () => true), 1);
  assert.strictEqual(t.getState().isLongBreak, true);
  assert.strictEqual(t.getState().remainingMs, 15 * 60000);
  assert.strictEqual(formatTitle(t.getState()), '15:00 · Long break');

  t.skipBreak(FOCUS_MS);
  assert.strictEqual(t.getState().isLongBreak, false);
  assert.strictEqual(t.getState().phase, 'focus');
  assert.strictEqual(t.getState().running, true);
  assert.strictEqual(t.tick(2 * FOCUS_MS, () => true), 1);
  assert.strictEqual(t.getState().isLongBreak, true);

  t.reset();
  assert.strictEqual(t.getState().isLongBreak, false);
  assert.strictEqual(t.getState().phase, 'focus');
  assert.strictEqual(t.getState().running, false);
  assert.strictEqual(formatTitle(t.getState()), 'Focus Timer');
});

test('formatTime formats mm:ss', () => {
  assert.strictEqual(formatTime(FOCUS_MS), '25:00');
  assert.strictEqual(formatTime(BREAK_MS), '05:00');
  assert.strictEqual(formatTime(61000), '01:01');
  assert.strictEqual(formatTime(0), '00:00');
  assert.strictEqual(formatTime(-50), '00:00');
  assert.strictEqual(formatTime(59001), '01:00'); // rounds up partial seconds
  assert.strictEqual(formatTime(999), '00:01');
});

test('loads as a plain script without module/DOM', () => {
  const vm = require('node:vm');
  const fs = require('node:fs');
  const ctx = {};
  ctx.self = ctx;
  vm.runInNewContext(fs.readFileSync(__dirname + '/timer.js', 'utf8'), ctx);
  assert.strictEqual(typeof ctx.PomodoroTimer.createTimer, 'function');
});

test('changing durations updates an untouched focus phase on creation and after reset', () => {
  const t = createTimer();
  t.setDurations({ focusMs: 60000, breakMs: 120000 });
  assert.strictEqual(t.getState().display, '01:00');
  assert.strictEqual(t.getState().remainingFraction, 1);

  t.start(0);
  assert.strictEqual(t.getState().remainingFraction, 1);
  assert.strictEqual(t.tick(15000), 0);
  assert.strictEqual(t.getState().remainingFraction, 0.75);
  assert.strictEqual(t.tick(60000), 1);
  assert.strictEqual(t.getState().display, '02:00');
  assert.strictEqual(t.getState().remainingFraction, 1);
  t.reset();
  assert.strictEqual(t.getState().display, '01:00');
  assert.strictEqual(t.getState().remainingFraction, 1);

  t.setDurations({ focusMs: 5400000, breakMs: 60000 });
  assert.strictEqual(t.getState().display, '90:00');
  assert.strictEqual(t.getState().remainingFraction, 1);
});

test('changing durations preserves running focus and paused break time', () => {
  const t = createTimer({ focusMs: 120000, breakMs: 120000 });
  t.start(0);
  t.tick(30000);
  assert.strictEqual(t.getState().remainingFraction, 0.75);
  t.setDurations({ focusMs: 60000, breakMs: 60000 });
  assert.strictEqual(t.getState().remainingMs, 90000);
  assert.strictEqual(t.getState().remainingFraction, 0.75);

  assert.strictEqual(t.tick(120000), 1);
  assert.strictEqual(t.getState().remainingFraction, 1);
  t.pause(135000);
  assert.strictEqual(t.getState().phase, 'break');
  assert.strictEqual(t.getState().remainingMs, 45000);
  assert.strictEqual(t.getState().remainingFraction, 0.75);

  t.setDurations({ focusMs: 180000, breakMs: 240000 });
  assert.strictEqual(t.getState().remainingMs, 45000);
  assert.strictEqual(t.getState().remainingFraction, 0.75);
  t.start(200000);
  assert.strictEqual(t.tick(215000), 0);
  assert.strictEqual(t.getState().remainingFraction, 0.5);
  assert.strictEqual(t.tick(245000), 1);
  assert.strictEqual(t.getState().remainingMs, 180000);
  assert.strictEqual(t.getState().remainingFraction, 1);
  assert.strictEqual(t.tick(425000), 1);
  assert.strictEqual(t.getState().remainingMs, 240000);
  assert.strictEqual(t.getState().remainingFraction, 1);
  t.reset();
  assert.strictEqual(t.getState().remainingMs, 180000);
});

test('changing durations keeps the current long break time and progress', () => {
  const t = createTimer({ focusMs: 1000, breakMs: 500, longBreakMs: 2000 });
  t.start(0);
  t.tick(1500, () => true);
  const before = t.getState();
  assert.strictEqual(before.isLongBreak, true);
  assert.strictEqual(before.remainingMs, 1500);
  assert.strictEqual(before.remainingFraction, 0.75);
  t.setDurations({ focusMs: 2000, breakMs: 1000, longBreakMs: 4000 });
  assert.deepStrictEqual(t.getState(), before);

  assert.strictEqual(t.tick(3000), 1);
  assert.strictEqual(t.getState().remainingMs, 2000);
  assert.strictEqual(t.tick(5000, () => true), 1);
  assert.strictEqual(t.getState().remainingMs, 4000);
});

test('nonpositive and non-finite long break durations are rejected', () => {
  for (const invalid of [0, -1, NaN, Infinity]) {
    const defaultTimer = createTimer({ longBreakMs: invalid });
    defaultTimer.start(0);
    defaultTimer.tick(FOCUS_MS, () => true);
    assert.strictEqual(defaultTimer.getState().remainingMs, 15 * 60000);

    const t = createTimer({ focusMs: 1000, breakMs: 500, longBreakMs: 2000 });
    t.setDurations({ focusMs: 1500, breakMs: 1000, longBreakMs: invalid });
    assert.strictEqual(t.getState().remainingMs, 1000);
    t.start(0);
    assert.strictEqual(t.tick(1000, () => true), 1);
    assert.strictEqual(t.getState().remainingMs, 2000);
  }
});

test('starting then immediately pausing still preserves the current duration', () => {
  const t = createTimer();
  t.start(0);
  t.pause(0);
  t.setDurations({ focusMs: 60000, breakMs: 60000 });
  assert.strictEqual(t.getState().remainingMs, FOCUS_MS);
});

test('hasStarted stays set through pause and duration changes until reset', () => {
  const t = createTimer();
  assert.strictEqual(t.getState().hasStarted, false);
  t.setDurations({ focusMs: 60000, breakMs: 120000 });
  assert.strictEqual(t.getState().hasStarted, false);
  t.pause(0);
  assert.strictEqual(t.getState().hasStarted, false);

  t.start(0);
  assert.strictEqual(t.getState().hasStarted, true);
  t.setDurations({ focusMs: 120000, breakMs: 60000 });
  assert.strictEqual(t.getState().hasStarted, true);
  t.pause(0);
  assert.strictEqual(t.getState().hasStarted, true);
  t.setDurations({ focusMs: 180000, breakMs: 120000 });
  assert.strictEqual(t.getState().hasStarted, true);

  t.reset();
  assert.strictEqual(t.getState().hasStarted, false);
  t.setDurations({ focusMs: 240000, breakMs: 180000 });
  assert.strictEqual(t.getState().hasStarted, false);
  t.start(1000);
  assert.strictEqual(t.getState().hasStarted, true);
});

test('formatTitle shows the rounded countdown and phase once started', () => {
  assert.strictEqual(formatTitle({ hasStarted: false, remainingMs: FOCUS_MS, phase: 'focus' }), 'Focus Timer');

  const state = { hasStarted: true, running: false };
  for (const [phase, remainingMs, title] of [
    ['focus', FOCUS_MS, '25:00 · Focus'],
    ['focus', 753001, '12:34 · Focus'],
    ['break', BREAK_MS - 1000, '4:59 · Break'],
    ['break', 59001, '1:00 · Break'],
    ['break', 1, '0:01 · Break'],
    ['break', 0, '0:00 · Break'],
    ['break', -50, '0:00 · Break']
  ]) {
    assert.strictEqual(formatTitle({ ...state, phase, remainingMs }), title);
  }
});

test('setting a nonpositive duration leaves the duration pair intact', () => {
  const t = createTimer();
  t.setDurations({ focusMs: 60000, breakMs: 0 });
  assert.strictEqual(t.getState().remainingMs, FOCUS_MS);
  t.start(0);
  assert.strictEqual(t.tick(FOCUS_MS), 1);
  assert.strictEqual(t.getState().remainingMs, BREAK_MS);
});

test('counts focus completions for no switches and odd or even switches from either phase', () => {
  assert.deepStrictEqual([0, 1, 2, 3, 4].map(n => countFocusCompletions('focus', n)), [0, 1, 1, 2, 2]);
  assert.deepStrictEqual([0, 1, 2, 3, 4].map(n => countFocusCompletions('break', n)), [0, 0, 1, 1, 2]);
});
