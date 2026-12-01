'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { formatSessionEndTime } = require('./app.js');
const { loadSettings, loadDailyGoal, recordFocusComplete, saveAutoStart } = require('./settings.js');

const scripts = ['timer.js', 'settings.js', 'shortcuts.js', 'app.js'].map(file => fs.readFileSync(__dirname + '/' + file, 'utf8'));
const html = fs.readFileSync(__dirname + '/index.html', 'utf8');
const initialTitle = html.match(/<title>([^<]*)<\/title>/)[1];
const skipBreakMarkup = html.match(/<button\b[^>]*\bid="skip-break"[^>]*>Skip break<\/button>/)?.[0];
const minute = 60000;
const goalReached = 'Goal reached — nice work';

function memoryStorage() {
  const values = new Map();
  return {
    getItem: key => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value)
  };
}

function autoStartStorage() {
  const storage = memoryStorage();
  saveAutoStart(storage, true);
  return storage;
}

function openPage(startTime, getStorage, confirm) {
  let now = startTime;
  let interval;
  let nextId = 0;
  const timeouts = new Map();
  const elements = new Map();
  const notifications = [];
  const statusWrites = [];
  let notesPlayed = 0;
  const document = new EventTarget();
  document.hidden = false;
  let title = initialTitle;
  const writtenTitles = [];
  Object.defineProperty(document, 'title', {
    get: () => title,
    set: value => {
      title = value;
      writtenTitles.push(value);
    }
  });
  document.createElement = tag => ({ tagName: tag.toUpperCase(), textContent: '' });
  document.getElementById = id => {
    if (!elements.has(id)) {
      const element = new EventTarget();
      const attributes = new Map();
      const classes = new Set();
      Object.assign(element, {
        min: '1',
        max: id === 'daily-goal' ? '24' : '90',
        validity: { badInput: false },
        classList: {
          toggle: (name, force) => force ? classes.add(name) : classes.delete(name),
          contains: name => classes.has(name)
        },
        setAttribute: (name, value) => attributes.set(name, value),
        getAttribute: name => attributes.get(name),
        removeAttribute: name => attributes.delete(name),
        focus: () => { document.activeElement = element; }
      });
      Object.defineProperty(element, 'valueAsNumber', {
        get: () => element.value === '' ? NaN : Number(element.value)
      });
      if (['focus-minutes', 'break-minutes', 'long-break-minutes', 'daily-goal'].includes(id)) element.tagName = 'INPUT';
      if (id === 'status') {
        classes.add('visually-hidden');
        let status = '';
        Object.defineProperty(element, 'textContent', {
          get: () => status,
          set: text => { status = text; statusWrites.push(text); }
        });
      }
      if (['toggle', 'reset', 'skip-break', 'reset-today', 'shortcuts-trigger', 'shortcuts-close'].includes(id)) element.tagName = 'BUTTON';
      if (id === 'session-list') {
        element.children = [];
        element.replaceChildren = (...children) => { element.children = children; };
      }
      if (id === 'settings') element.open = false;
      if (id === 'shortcuts-dialog') {
        element.tagName = 'DIALOG';
        element.open = false;
        element.showModal = () => { element.open = true; };
        element.close = () => {
          if (!element.open) return;
          element.open = false;
          element.dispatchEvent(new Event('close'));
        };
      }
      elements.set(id, element);
    }
    return elements.get(id);
  };

  const page = vm.createContext({
    document,
    Date: class extends Date { static now() { return now; } },
    window: {
      get localStorage() { return getStorage(); },
      confirm,
      AudioContext: class {
        currentTime = 0;
        createOscillator() {
          return { frequency: {}, connect() {}, start() { notesPlayed++; }, stop() {} };
        }
        createGain() {
          return { gain: { setValueAtTime() {}, exponentialRampToValueAtTime() {} }, connect() {} };
        }
      }
    },
    Notification: class {
      static permission = 'granted';
      constructor(title, { body }) { notifications.push(body); }
    },
    setInterval: callback => { interval = callback; return 1; },
    clearInterval: () => { interval = undefined; },
    setTimeout(callback, delay) {
      timeouts.set(++nextId, { callback, due: now + delay });
      return nextId;
    },
    clearTimeout: id => timeouts.delete(id)
  });
  for (const script of scripts) vm.runInContext(script, page);

  const get = document.getElementById;
  return {
    get,
    get title() { return document.title; },
    get titleWrites() { return writtenTitles.length; },
    get notesPlayed() { return notesPlayed; },
    get hasTickLoop() { return interval !== undefined; },
    notifications,
    statusWrites,
    writtenTitles,
    activeElement: () => document.activeElement,
    keydown(key) {
      const event = Object.assign(new Event('keydown', { cancelable: true }), { key });
      Object.defineProperty(event, 'target', { value: document.activeElement || document });
      document.dispatchEvent(event);
      if (key === 'Escape' && !event.defaultPrevented) {
        // Simulate the browser's default Escape action for a modal dialog.
        get('shortcuts-dialog').close();
      }
      return event.defaultPrevented;
    },
    submit(focus, rest, goal = get('daily-goal').value, longRest = get('long-break-minutes').value) {
      get('focus-minutes').value = focus;
      get('break-minutes').value = rest;
      get('long-break-minutes').value = longRest;
      get('daily-goal').value = goal;
      assert.equal(get('settings-form').dispatchEvent(new Event('submit', { cancelable: true })), false);
    },
    toggle(at = now) {
      now = at;
      get('toggle').dispatchEvent(new Event('click'));
    },
    skipBreak(at = now) {
      now = at;
      get('skip-break').dispatchEvent(new Event('click'));
    },
    tick(at) {
      now = at;
      interval();
    },
    setHidden(hidden, at = now) {
      now = at;
      document.hidden = hidden;
      document.dispatchEvent(new Event('visibilitychange'));
    },
    runTimeouts(at) {
      now = at;
      for (const [id, { callback, due }] of timeouts) {
        if (due > now) continue;
        timeouts.delete(id);
        callback();
      }
    }
  };
}

function assertTitle(page, expected) {
  assert.equal(page.title, expected);
  for (const title of page.writtenTitles) {
    assert.match(title, /^(?:Focus Timer|(?:0|[1-9]\d*):[0-5]\d · (?:Focus|Break|Long break))$/);
  }
}

test('the countdown ring shrinks with the remaining time and holds while paused', () => {
  assert.match(html, /<svg class="countdown-ring"[^>]*aria-hidden="true"/);
  const start = new Date(2026, 10, 27, 12).getTime();
  const page = openPage(start, memoryStorage, () => true);
  const ring = page.get('ring-progress');
  const offset = () => ring.getAttribute('stroke-dashoffset');
  assert.equal(offset(), '0');
  page.submit('1', '2');
  page.toggle();
  assert.equal(offset(), '0');

  page.tick(start + 15000);
  assert.equal(offset(), '0.25');
  assert.equal(ring.classList.contains('is-ticking'), true);
  page.toggle(start + 30000);
  assert.equal(offset(), '0.5');
  assert.equal(ring.classList.contains('is-ticking'), false);
  page.runTimeouts(start + minute);
  assert.equal(offset(), '0.5');

  page.toggle();
  page.tick(start + minute + 15000);
  assert.equal(offset(), '0.75');
  page.get('reset').dispatchEvent(new Event('click'));
  assert.equal(offset(), '0');
  assert.equal(ring.classList.contains('is-ticking'), false);
});

test('the countdown ring refills at phase changes and uses the active phase duration', () => {
  const start = new Date(2026, 10, 27, 12).getTime();
  const page = openPage(start, autoStartStorage);
  const ring = page.get('ring-progress');
  const offset = () => ring.getAttribute('stroke-dashoffset');
  page.submit('1', '2');
  page.toggle();
  page.tick(start + 30000);
  assert.equal(offset(), '0.5');
  page.tick(start + minute);
  assert.equal(offset(), '0');
  assert.equal(ring.classList.contains('is-ticking'), false);

  page.tick(start + 2 * minute);
  assert.equal(offset(), '0.5');
  page.submit('2', '1');
  assert.equal(offset(), '0.5');
  page.tick(start + 3 * minute);
  assert.equal(offset(), '0');
  assert.equal(ring.classList.contains('is-ticking'), false);
  page.tick(start + 4 * minute);
  assert.equal(offset(), '0.5');
});

test('the tab title is Focus Timer before scripts run, on load and after saving idle durations', () => {
  const page = openPage(new Date(2026, 10, 27, 12).getTime(), memoryStorage);
  assert.equal(initialTitle, 'Focus Timer');
  assertTitle(page, 'Focus Timer');
  assert.equal(page.titleWrites, 0);

  page.submit('7', '3');
  assert.equal(page.get('countdown').textContent, '07:00');
  assertTitle(page, 'Focus Timer');
  assert.equal(page.titleWrites, 0);
});

test('the tab title shows the final focus second and switches to Break at the deadline', () => {
  const start = new Date(2026, 10, 27, 12).getTime();
  const page = openPage(start, autoStartStorage);
  page.toggle();
  assertTitle(page, '25:00 · Focus');
  const writesAfterStart = page.titleWrites;
  page.tick(start + 250);
  assert.equal(page.titleWrites, writesAfterStart);
  page.tick(start + 1000);
  assertTitle(page, '24:59 · Focus');

  const breakStart = start + 25 * minute;
  page.tick(breakStart - 1000);
  assertTitle(page, '0:01 · Focus');
  page.tick(breakStart - 1);
  assertTitle(page, '0:01 · Focus');
  page.tick(breakStart);
  assertTitle(page, '5:00 · Break');
  assert.equal(page.get('countdown').textContent, '05:00');
  page.tick(breakStart + 1000);
  assertTitle(page, '4:59 · Break');
  assert.equal(page.get('countdown').textContent, '04:59');
});

test('the tab title stays on Focus when paused before the first tick', () => {
  const start = new Date(2026, 10, 27, 12).getTime();
  const page = openPage(start, memoryStorage);
  page.toggle();
  assertTitle(page, '25:00 · Focus');
  page.toggle();
  assert.equal(page.get('toggle').textContent, 'Start');
  assertTitle(page, '25:00 · Focus');
});

test('resetting during a running break restores the default tab title', () => {
  const start = new Date(2026, 10, 27, 12).getTime();
  const page = openPage(start, autoStartStorage, () => true);
  page.toggle();
  page.tick(start + 25 * minute + 1000);
  assert.equal(page.get('toggle').textContent, 'Pause');
  assertTitle(page, '4:59 · Break');

  page.get('reset').dispatchEvent(new Event('click'));
  assertTitle(page, 'Focus Timer');
});

test('Skip break is hidden before scripts run and only appears during a break', () => {
  const start = new Date(2026, 10, 27, 12).getTime();
  const page = openPage(start, autoStartStorage);
  const skipBreak = page.get('skip-break');
  assert.match(skipBreakMarkup, /\shidden>/);
  assert.equal(skipBreak.hidden, true);

  page.toggle();
  assert.equal(skipBreak.hidden, true);
  page.tick(start + 25 * minute);
  assert.equal(skipBreak.hidden, false);
  page.toggle();
  assert.equal(page.get('toggle').textContent, 'Start');
  assert.equal(skipBreak.hidden, false);

  page.get('reset').dispatchEvent(new Event('click'));
  assert.equal(skipBreak.hidden, true);
});

for (const paused of [false, true]) {
  test(`skipping a ${paused ? 'paused' : 'running'} break starts a full focus session without alerts`, () => {
    const start = new Date(2026, 10, 27, 12).getTime();
    const page = openPage(start, autoStartStorage);
    const skipBreak = page.get('skip-break');
    const breakStart = start + 7 * minute;
    page.submit('7', '3');
    page.toggle();
    page.tick(breakStart);
    if (paused) page.toggle();
    skipBreak.focus();
    assert.equal(page.keydown(' '), false);
    assert.equal(page.get('daily-count').textContent, 'Today: 1 focus session, 7 min focused');

    const clickTime = breakStart + 10000;
    page.skipBreak(clickTime);
    assert.equal(skipBreak.hidden, true);
    assert.equal(page.get('phase').textContent, 'Focus');
    assert.equal(page.get('countdown').textContent, '07:00');
    assert.equal(page.get('toggle').textContent, 'Pause');
    assertTitle(page, '7:00 · Focus');
    assert.equal(page.get('daily-count').textContent, 'Today: 1 focus session, 7 min focused');
    assert.equal(page.get('status').textContent, 'Break skipped. Time to focus.');
    assert.equal(page.activeElement(), page.get('toggle'));
    assert.equal(page.notesPlayed, 2);
    assert.deepEqual(page.notifications, ['Focus complete. Time for a break.']);

    page.tick(clickTime + 1000);
    assert.equal(page.get('countdown').textContent, '06:59');
  });
}

test('clicking Skip break after the break expires handles the normal transition', () => {
  const start = new Date(2026, 10, 27, 12).getTime();
  const page = openPage(start, autoStartStorage);
  page.submit('1', '1');
  page.toggle();
  page.tick(start + minute);
  assert.equal(page.get('skip-break').hidden, false);

  // The button is still on screen because the interval has not fired again.
  page.skipBreak(start + 2 * minute + 1000);
  assert.equal(page.get('skip-break').hidden, true);
  assertTitle(page, '0:59 · Focus');
  assert.equal(page.get('status').textContent, 'Break over. Time to focus.');
  assert.equal(page.get('daily-count').textContent, 'Today: 1 focus session, 1 min focused');
  assert.equal(page.notesPlayed, 4);
  assert.deepEqual(page.notifications, ['Focus complete. Time for a break.', 'Break over. Time to focus.']);
  assert.equal(page.activeElement(), page.get('toggle'));
});

test('a late Skip break press keeps the running focus session and later presses change nothing', () => {
  const start = new Date(2026, 10, 27, 12).getTime();
  const page = openPage(start, autoStartStorage);
  page.submit('1', '1');
  page.toggle();
  page.tick(start + minute);
  assert.equal(page.get('daily-count').textContent, 'Today: 1 focus session, 1 min focused');

  // The break ended at start + 2 min; the interval has not fired since.
  page.skipBreak(start + 2 * minute + 1000);
  assert.equal(page.get('phase').textContent, 'Focus');
  assert.equal(page.get('countdown').textContent, '00:59');
  assert.equal(page.get('daily-count').textContent, 'Today: 1 focus session, 1 min focused');

  // A second press (for example a double click) must not restart focus.
  page.skipBreak(start + 2 * minute + 2000);
  assert.equal(page.get('skip-break').hidden, true);
  assert.equal(page.get('countdown').textContent, '00:58');
  assert.equal(page.get('status').textContent, 'Break over. Time to focus.');
  assert.equal(page.get('daily-count').textContent, 'Today: 1 focus session, 1 min focused');
  assert.equal(page.notifications.length, 2);

  page.tick(start + 3 * minute);
  assert.equal(page.get('phase').textContent, 'Break');
  assert.equal(page.get('daily-count').textContent, 'Today: 2 focus sessions, 2 min focused');
  page.tick(start + 3 * minute + 250);
  assert.equal(page.get('daily-count').textContent, 'Today: 2 focus sessions, 2 min focused');
  assert.equal(page.notifications.length, 3);
});

test('a press long after the break counts the unattended focus session once', () => {
  const start = new Date(2026, 10, 27, 12).getTime();
  const page = openPage(start, autoStartStorage);
  page.submit('1', '1');
  page.toggle();
  page.tick(start + minute);

  // Break ended at +2 min, the next focus at +3 min; now 30 s into a new break.
  const pressTime = start + 3 * minute + 30000;
  page.skipBreak(pressTime);
  assert.equal(page.get('daily-count').textContent, 'Today: 2 focus sessions, 2 min focused');
  assert.equal(page.get('phase').textContent, 'Focus');
  assert.equal(page.get('countdown').textContent, '01:00');
  assert.equal(page.get('status').textContent, 'Break skipped. Time to focus.');

  page.tick(pressTime + minute - 1);
  assert.equal(page.get('daily-count').textContent, 'Today: 2 focus sessions, 2 min focused');
  page.tick(pressTime + minute);
  assert.equal(page.get('daily-count').textContent, 'Today: 3 focus sessions, 3 min focused');
});

test('Skip break at the exact break deadline is the normal transition, one ms earlier is a skip', () => {
  const start = new Date(2026, 10, 27, 12).getTime();
  const breakEnd = start + 2 * minute;
  for (const [pressTime, status, alerts] of [
    [breakEnd, 'Break over. Time to focus.', 2],
    [breakEnd - 1, 'Break skipped. Time to focus.', 1]
  ]) {
    const page = openPage(start, autoStartStorage);
    page.submit('1', '1');
    page.toggle();
    page.tick(start + minute);

    page.skipBreak(pressTime);
    assert.equal(page.get('phase').textContent, 'Focus');
    assert.equal(page.get('countdown').textContent, '01:00');
    assertTitle(page, '1:00 · Focus');
    assert.equal(page.get('status').textContent, status);
    assert.equal(page.notifications.length, alerts);
    assert.equal(page.get('daily-count').textContent, 'Today: 1 focus session, 1 min focused');

    page.tick(pressTime + minute - 1);
    assert.equal(page.get('phase').textContent, 'Focus');
    assert.equal(page.get('daily-count').textContent, 'Today: 1 focus session, 1 min focused');
    page.tick(pressTime + minute);
    assert.equal(page.get('phase').textContent, 'Break');
    assert.equal(page.get('daily-count').textContent, 'Today: 2 focus sessions, 2 min focused');
  }
});

test('skipping a break that stayed paused past its deadline starts a full focus session', () => {
  const start = new Date(2026, 10, 27, 12).getTime();
  const page = openPage(start, autoStartStorage);
  page.submit('1', '1');
  page.toggle();
  page.tick(start + minute);
  page.toggle(start + minute + 20000);
  assert.equal(page.get('countdown').textContent, '00:40');

  // Far more wall-clock time than the break and a whole cycle have passed.
  const pressTime = start + 15 * minute;
  page.skipBreak(pressTime);
  assert.equal(page.get('phase').textContent, 'Focus');
  assert.equal(page.get('countdown').textContent, '01:00');
  assert.equal(page.get('toggle').textContent, 'Pause');
  assert.equal(page.get('status').textContent, 'Break skipped. Time to focus.');
  assert.equal(page.get('daily-count').textContent, 'Today: 1 focus session, 1 min focused');
  assert.deepEqual(page.notifications, ['Focus complete. Time for a break.']);

  page.tick(pressTime + minute);
  assert.equal(page.get('daily-count').textContent, 'Today: 2 focus sessions, 2 min focused');
  assertTitle(page, '1:00 · Break');
});

for (const paused of [false, true]) {
  test(`Reset after skipping a ${paused ? 'paused' : 'running'} break hides the button and restores the title`, () => {
    const start = new Date(2026, 10, 27, 12).getTime();
    const page = openPage(start, autoStartStorage, () => true);
    const skipBreak = page.get('skip-break');
    page.submit('1', '1');
    page.toggle();
    page.tick(start + minute);
    if (paused) page.toggle(start + minute + 5000);
    page.skipBreak(start + minute + 10000);
    page.tick(start + minute + 20000);
    assertTitle(page, '0:50 · Focus');

    page.get('reset').dispatchEvent(new Event('click'));
    assert.equal(skipBreak.hidden, true);
    assertTitle(page, 'Focus Timer');
    assert.equal(page.get('phase').textContent, 'Focus');
    assert.equal(page.get('countdown').textContent, '01:00');
    assert.equal(page.get('toggle').textContent, 'Start');
    assert.equal(page.get('status').textContent, '');
    assert.equal(page.get('daily-count').textContent, 'Today: 1 focus session, 1 min focused');

    // A stray press after Reset does nothing, and a new session starts cleanly.
    page.skipBreak(start + 5 * minute);
    assert.equal(page.get('toggle').textContent, 'Start');
    assertTitle(page, 'Focus Timer');
    page.toggle(start + 10 * minute);
    page.tick(start + 11 * minute);
    assert.equal(page.get('daily-count').textContent, 'Today: 2 focus sessions, 2 min focused');
    assert.equal(skipBreak.hidden, false);
  });
}

for (const paused of [false, true]) {
  test(`durations saved during a ${paused ? 'paused' : 'running'} break apply to the skipped-into focus session`, () => {
    const start = new Date(2026, 10, 27, 12).getTime();
    const page = openPage(start, autoStartStorage);
    page.submit('1', '1');
    page.toggle();
    page.tick(start + minute);
    if (paused) page.toggle(start + minute + 5000);
    page.submit('3', '2');
    // The current break keeps its remaining time until skipped.
    assert.equal(page.get('phase').textContent, 'Break');
    assert.equal(page.get('countdown').textContent, paused ? '00:55' : '01:00');

    const skipTime = start + minute + 10000;
    page.skipBreak(skipTime);
    assert.equal(page.get('countdown').textContent, '03:00');
    assertTitle(page, '3:00 · Focus');
    assert.equal(page.get('daily-count').textContent, 'Today: 1 focus session, 1 min focused');

    page.tick(skipTime + 3 * minute - 1);
    assertTitle(page, '0:01 · Focus');
    assert.equal(page.get('daily-count').textContent, 'Today: 1 focus session, 1 min focused');
    page.tick(skipTime + 3 * minute);
    assertTitle(page, '2:00 · Break');
    assert.equal(page.get('daily-count').textContent, 'Today: 2 focus sessions, 4 min focused');

    // A late tick across two more 3 + 2 minute cycles counts each focus once.
    page.tick(skipTime + 13 * minute + 10000);
    assertTitle(page, '14:50 · Long break');
    assert.equal(page.get('daily-count').textContent, 'Today: 4 focus sessions, 10 min focused');
  });
}

test('a focus session skipped into before midnight counts on the day it completes', () => {
  const midnight = new Date(2026, 10, 28).getTime();
  const countEntry = storage => JSON.parse(storage.getItem('focus-timer.daily-count'));

  for (const [skipTime, completedBeforeMidnight] of [[midnight - 70000, true], [midnight - 10000, false]]) {
    const storage = memoryStorage();
    // The first focus session ends 10 seconds before the skip.
    const breakStart = skipTime - 10000;
    const page = openPage(breakStart - minute, () => storage);
    page.submit('1', '1');
    page.toggle();
    page.tick(breakStart);
    assert.equal(page.get('phase').textContent, 'Break');
    assert.deepEqual(countEntry(storage), { date: '2026-11-27', count: 1, focusedMinutes: 1 });
    assert.equal(page.get('daily-count').textContent, 'Today: 1 focus session, 1 min focused');

    page.skipBreak(skipTime);
    assert.equal(page.get('daily-count').textContent, 'Today: 1 focus session, 1 min focused');
    assert.deepEqual(countEntry(storage), { date: '2026-11-27', count: 1, focusedMinutes: 1 });

    if (completedBeforeMidnight) {
      page.tick(skipTime + minute);
      assert.equal(page.get('daily-count').textContent, 'Today: 2 focus sessions, 2 min focused');
      assert.deepEqual(countEntry(storage), { date: '2026-11-27', count: 2, focusedMinutes: 2 });
      page.runTimeouts(midnight);
      assert.equal(page.get('daily-count').textContent, 'Today: 0 focus sessions, 0 min focused');
    } else {
      page.runTimeouts(midnight);
      assert.equal(page.get('daily-count').textContent, 'Today: 0 focus sessions, 0 min focused');
      page.tick(skipTime + minute - 1);
      assert.equal(page.get('daily-count').textContent, 'Today: 0 focus sessions, 0 min focused');
      page.tick(skipTime + minute);
      assert.equal(page.get('daily-count').textContent, 'Today: 1 focus session, 1 min focused');
      assert.deepEqual(countEntry(storage), { date: '2026-11-28', count: 1, focusedMinutes: 1 });
    }
  }
});

test('a late tick spanning midnight after a skip counts only the sessions that ended after midnight', () => {
  const midnight = new Date(2026, 10, 28).getTime();
  // Skipped focus ends at 23:59:50 (first case) or 00:00:50 (second case).
  for (const [skipTime, tickTime, title, todayCount] of [
    [midnight - 70000, midnight + 165000, '0:05 · Break', 1],
    [midnight - 10000, midnight + 175000, '0:55 · Break', 2]
  ]) {
    const storage = autoStartStorage();
    // The first focus session ends 10 seconds before the skip.
    const breakStart = skipTime - 10000;
    const page = openPage(breakStart - minute, () => storage);
    page.submit('1', '1');
    page.toggle();
    page.tick(breakStart);
    assert.equal(page.get('phase').textContent, 'Break');
    page.skipBreak(skipTime);
    assertTitle(page, '1:00 · Focus');

    page.tick(tickTime);
    assertTitle(page, title);
    const text = 'Today: ' + todayCount + ' focus session' + (todayCount === 1 ? '' : 's') + ', ' + todayCount + ' min focused';
    assert.equal(page.get('daily-count').textContent, text);
    assert.deepEqual(JSON.parse(storage.getItem('focus-timer.daily-count')), { date: '2026-11-28', count: todayCount, focusedMinutes: todayCount });
  }
});

test('the tab title survives saving durations while paused and returns to default on reset', () => {
  const start = new Date(2026, 10, 27, 12).getTime();
  const page = openPage(start, autoStartStorage);
  page.toggle();
  page.tick(start + 25 * minute + 1000);
  assertTitle(page, '4:59 · Break');

  const writesBeforePause = page.titleWrites;
  page.toggle();
  assert.equal(page.get('toggle').textContent, 'Start');
  assertTitle(page, '4:59 · Break');
  assert.equal(page.titleWrites, writesBeforePause);
  page.submit('8', '3');
  assertTitle(page, '4:59 · Break');
  assert.equal(page.titleWrites, writesBeforePause);

  page.get('reset').dispatchEvent(new Event('click'));
  assertTitle(page, 'Focus Timer');
  assert.equal(page.get('countdown').textContent, '08:00');

  page.submit('90', '1');
  assertTitle(page, 'Focus Timer');
  assert.equal(page.get('countdown').textContent, '90:00');
  page.toggle();
  assertTitle(page, '90:00 · Focus');
});

test('valid and invalid duration edits preserve the title of a paused focus session', () => {
  const start = new Date(2026, 10, 27, 12).getTime();
  const page = openPage(start, memoryStorage);
  page.toggle();
  page.toggle(start + 12 * minute + 26000);
  assertTitle(page, '12:34 · Focus');
  const writesBeforeEdits = page.titleWrites;

  page.submit('0', '3');
  assertTitle(page, '12:34 · Focus');
  page.submit('7', '3');
  assertTitle(page, '12:34 · Focus');
  assert.equal(page.titleWrites, writesBeforeEdits);
});

test('a late refresh shows the phase and remaining time after several phase changes', () => {
  const start = new Date(2026, 10, 27, 12).getTime();
  const page = openPage(start, autoStartStorage);
  page.submit('2', '1');
  page.toggle();
  assertTitle(page, '2:00 · Focus');

  // Three full cycles, then 17 seconds into focus (six phase changes).
  page.tick(start + 9 * minute + 17000);
  assertTitle(page, '1:43 · Focus');
  // The next refresh lands 3 minutes and 11 seconds into the fourth break.
  page.tick(start + 14 * minute + 11000);
  assertTitle(page, '11:49 · Long break');
});

test('the tab title matches the countdown on the next refresh after the page becomes visible', () => {
  const start = new Date(2026, 10, 27, 12).getTime();
  const page = openPage(start, autoStartStorage);
  page.submit('1', '1');
  page.toggle();
  assertTitle(page, '1:00 · Focus');

  page.setHidden(true, start + 1000);
  page.tick(start + 15000);
  assertTitle(page, '0:45 · Focus');
  assert.equal(page.get('countdown').textContent, '00:45');

  // No interval callbacks while the focus session expires in the background.
  page.setHidden(false, start + 65000);
  page.tick(start + 65250);
  assertTitle(page, '0:55 · Break');
  assert.equal(page.get('countdown').textContent, '00:55');
  assert.equal(page.get('phase').textContent, 'Break');
});

test('only valid settings change the timer and survive reload', () => {
  const storage = memoryStorage();
  const now = new Date(2026, 10, 27, 12).getTime();
  const page = openPage(now, () => storage);
  page.submit('90', '1');
  assert.equal(page.get('countdown').textContent, '90:00');
  assert.equal(page.get('status').textContent, 'Settings saved.');
  page.runTimeouts(now + 3000);
  assert.equal(page.get('status').textContent, '');

  for (const invalid of ['', '0', '91', '1.5']) {
    page.submit(invalid, '60');
    assert.equal(page.get('focus-minutes').getAttribute('aria-invalid'), 'true');
    assert.match(page.get('focus-error').textContent, /whole number from 1 to 90/);
    assert.equal(page.activeElement(), page.get('focus-minutes'));
    assert.equal(page.get('countdown').textContent, '90:00');
    assert.deepEqual(loadSettings(storage), { focusMinutes: 90, breakMinutes: 1, longBreakMinutes: 15 });
  }

  page.submit('1', '91');
  assert.equal(page.get('focus-minutes').getAttribute('aria-invalid'), undefined);
  assert.equal(page.get('focus-error').textContent, '');
  assert.equal(page.get('break-minutes').getAttribute('aria-invalid'), 'true');
  assert.equal(page.activeElement(), page.get('break-minutes'));

  const reloaded = openPage(now, () => storage);
  assert.equal(reloaded.get('focus-minutes').value, 90);
  assert.equal(reloaded.get('break-minutes').value, 1);
  assert.equal(reloaded.get('countdown').textContent, '90:00');
});

test('the labeled auto-start checkbox defaults to unchecked and saved changes survive reload', () => {
  const storage = memoryStorage();
  const now = new Date(2026, 10, 27, 12).getTime();
  const open = () => openPage(now, () => storage);
  assert.match(html, /<label for="auto-start">Auto-start next phase<\/label>\s*<input id="auto-start" type="checkbox">\s*<\/div>\s*<div class="settings-errors"/);

  const page = open();
  assert.equal(page.get('auto-start').checked, false);
  page.get('auto-start').checked = true;
  page.submit('0', '5');
  assert.equal(page.activeElement(), page.get('focus-minutes'));
  assert.equal(storage.getItem('focus-timer.auto-start'), null);

  page.submit('25', '5');
  const reloaded = open();
  assert.equal(reloaded.get('auto-start').checked, true);
  reloaded.get('auto-start').checked = false;
  reloaded.submit('25', '5');
  assert.equal(open().get('auto-start').checked, false);
});

test('manual phase changes stop the loop, alert at each deadline, and select the fourth long break', () => {
  const start = new Date(2026, 10, 27, 12).getTime();
  const page = openPage(start, memoryStorage);
  const focusComplete = 'Focus complete. Time for a break.';
  const breakComplete = 'Break over. Time to focus.';
  const longBreak = 'Focus complete. Time for a long break.';
  page.submit('1', '2');

  function assertWaiting(title) {
    assertTitle(page, title);
    assert.equal(page.get('toggle').textContent, 'Start');
    assert.equal(page.hasTickLoop, false);
  }

  for (let session = 0; session < 4; session++) {
    const focusStart = start + 5 * session * minute;
    page.toggle(focusStart);
    page.tick(focusStart + minute + 1000);
    assertWaiting(session < 3 ? '2:00 · Break' : '15:00 · Long break');
    assert.equal(page.get('status').textContent, session < 3 ? focusComplete : longBreak);
    if (session < 3) {
      const breakStart = focusStart + 2 * minute;
      page.toggle(breakStart);
      page.tick(breakStart + 1000);
      assertTitle(page, '1:59 · Break');
      page.tick(breakStart + 2 * minute + 1000);
      assertWaiting('1:00 · Focus');
      assert.equal(page.get('status').textContent, breakComplete);
    }
  }

  assert.equal(page.get('daily-count').textContent, 'Today: 4 focus sessions, 4 min focused');
  assert.deepEqual(page.notifications, [focusComplete, breakComplete, focusComplete, breakComplete,
    focusComplete, breakComplete, longBreak]);
  assert.equal(page.notesPlayed, 2 * page.notifications.length);

  page.skipBreak(start + 17 * minute);
  assertTitle(page, '1:00 · Focus');
  assert.equal(page.get('toggle').textContent, 'Pause');
  assert.equal(page.hasTickLoop, true);
  page.tick(start + 17 * minute + 1000);
  assertTitle(page, '0:59 · Focus');
});

test('saving auto-start mid-phase takes effect at the deadline and reload uses the saved choice', () => {
  const start = new Date(2026, 10, 27, 12).getTime();
  const storage = memoryStorage();
  const page = openPage(start, () => storage);
  page.submit('1', '1');
  page.toggle();
  page.tick(start + 30000);
  page.get('auto-start').checked = true;
  page.submit('1', '1');
  assertTitle(page, '0:30 · Focus');
  page.tick(start + minute + 1000);
  assertTitle(page, '0:59 · Break');
  assert.equal(page.get('toggle').textContent, 'Pause');

  const reloadTime = start + 5 * minute;
  const reloaded = openPage(reloadTime, () => storage);
  reloaded.toggle();
  reloaded.tick(reloadTime + 2 * minute + 1000);
  assertTitle(reloaded, '0:59 · Focus');
  assert.equal(reloaded.get('toggle').textContent, 'Pause');
  assert.deepEqual(reloaded.notifications, ['Focus complete. Time for a break.', 'Break over. Time to focus.']);
  assert.equal(reloaded.notesPlayed, 4);

  page.get('auto-start').checked = false;
  page.submit('1', '1');
  assertTitle(page, '0:59 · Break');
  page.tick(start + 2 * minute + 1000);
  assertTitle(page, '1:00 · Focus');
  assert.equal(page.get('toggle').textContent, 'Start');
  assert.equal(page.hasTickLoop, false);
});

test('long break minutes default to 15 and valid edits survive reload', () => {
  const storage = memoryStorage();
  const now = new Date(2026, 10, 27, 12).getTime();
  const page = openPage(now, () => storage);
  assert.match(html, /<label for="long-break-minutes">Long break \(minutes\)<\/label>/);
  assert.match(html, /<input id="long-break-minutes" type="number" min="1" max="90" step="1"[^>]* required aria-describedby="long-break-error">/);
  assert.match(html, /<div class="settings-errors"[^>]*>[^]*?<p id="long-break-error"><\/p>/);
  assert.equal(page.get('long-break-minutes').value, 15);
  page.submit('12', '3', '', '20');
  assert.deepEqual(loadSettings(storage), { focusMinutes: 12, breakMinutes: 3, longBreakMinutes: 20 });
  assert.equal(openPage(now, () => storage).get('long-break-minutes').value, 20);
});

test('invalid long break minutes leave saved settings untouched and respect field focus order', () => {
  const storage = memoryStorage();
  const page = openPage(new Date(2026, 10, 27, 12).getTime(), () => storage);
  const field = page.get('long-break-minutes');
  const error = page.get('long-break-error');
  page.submit('12', '3', '6', '20');

  for (const invalid of ['0', '91', '2.5']) {
    page.submit('30', '5', '7', invalid);
    assert.equal(field.getAttribute('aria-invalid'), 'true');
    assert.equal(error.textContent, 'Long break minutes must be a whole number from 1 to 90.');
    assert.equal(page.activeElement(), field);
    assert.equal(page.get('countdown').textContent, '12:00');
    assert.deepEqual(loadSettings(storage), { focusMinutes: 12, breakMinutes: 3, longBreakMinutes: 20 });
    assert.equal(loadDailyGoal(storage), 6);
  }

  for (const [focus, rest, longRest, firstInvalid] of [
    ['0', '0', '0', 'focus-minutes'],
    ['1', '0', '0', 'break-minutes'],
    ['1', '1', '0', 'long-break-minutes'],
    ['1', '1', '20', 'daily-goal']
  ]) {
    page.submit(focus, rest, '25', longRest);
    assert.equal(page.activeElement(), page.get(firstInvalid));
  }
  assert.equal(field.getAttribute('aria-invalid'), undefined);
  assert.equal(error.textContent, '');
});

test('three default focus sessions total 75 minutes across reloads', () => {
  const start = new Date(2026, 10, 27, 12).getTime();
  const storage = autoStartStorage();
  const page = openPage(start, () => storage);
  page.toggle();
  page.tick(start + 85 * minute);
  assert.equal(page.get('daily-count').textContent, 'Today: 3 focus sessions, 75 min focused');
  const reloaded = openPage(start + 85 * minute, () => storage);
  assert.equal(reloaded.get('daily-count').textContent, 'Today: 3 focus sessions, 75 min focused');
});

test('the fourth and eighth daily completions start long breaks that can expire or be skipped', () => {
  const start = new Date(2026, 10, 27, 12).getTime();
  const page = openPage(start, autoStartStorage);
  page.submit('1', '2');
  page.toggle();

  for (let session = 1; session <= 3; session++) {
    page.tick(start + (3 * session - 2) * minute);
    assert.equal(page.get('phase').textContent, 'Break');
    assert.equal(page.get('countdown').textContent, '02:00');
  }
  const fourthEnd = start + 10 * minute;
  page.tick(fourthEnd);
  assert.equal(page.get('daily-count').textContent, 'Today: 4 focus sessions, 4 min focused');
  assert.equal(page.get('phase').textContent, 'Long break');
  assert.equal(page.get('phase').getAttribute('data-phase'), 'break');
  const announcement = 'Focus complete. Time for a long break.';
  assert.equal(page.get('status').textContent, announcement);
  assert.equal(page.notifications.at(-1), announcement);
  assert.equal(page.get('countdown').textContent, '15:00');
  assert.equal(page.get('skip-break').hidden, false);

  page.tick(fourthEnd + 15 * minute - 1000);
  assertTitle(page, '0:01 · Long break');
  page.tick(fourthEnd + 15 * minute);
  assertTitle(page, '1:00 · Focus');

  for (let session = 5; session <= 7; session++) {
    page.tick(fourthEnd + (16 + 3 * (session - 5)) * minute);
    assert.equal(page.get('phase').textContent, 'Break');
    assert.equal(page.get('countdown').textContent, '02:00');
  }
  const eighthEnd = fourthEnd + 25 * minute;
  page.tick(eighthEnd);
  assert.equal(page.get('daily-count').textContent, 'Today: 8 focus sessions, 8 min focused');
  assertTitle(page, '15:00 · Long break');
  page.skipBreak(eighthEnd + 1000);
  assertTitle(page, '1:00 · Focus');
  assert.equal(page.get('skip-break').hidden, true);
  assert.equal(page.get('toggle').textContent, 'Pause');
  page.tick(eighthEnd + 2000);
  assertTitle(page, '0:59 · Focus');
});

test('saving a new long break duration preserves the active break and uses the new value next time', () => {
  const start = new Date(2026, 10, 27, 12).getTime();
  const storage = autoStartStorage();
  const before = openPage(start, () => storage);
  before.submit('1', '1', '', '6');
  before.toggle();
  before.tick(start + 5 * minute);
  const reloaded = openPage(start + 5 * minute, () => storage);
  reloaded.toggle();
  const fourthEnd = start + 6 * minute;
  reloaded.tick(fourthEnd + 1000);
  assertTitle(reloaded, '5:59 · Long break');
  const ringOffset = reloaded.get('ring-progress').getAttribute('stroke-dashoffset');
  reloaded.submit('1', '1', '', '9');
  assertTitle(reloaded, '5:59 · Long break');
  assert.equal(reloaded.get('ring-progress').getAttribute('stroke-dashoffset'), ringOffset);
  reloaded.tick(fourthEnd + 6 * minute);
  assertTitle(reloaded, '1:00 · Focus');
  reloaded.tick(fourthEnd + 13 * minute);
  assertTitle(reloaded, '9:00 · Long break');
});

for (const restart of ['Reset today', 'local midnight']) {
  test(`${restart} restarts the daily long break cycle`, () => {
    const midnight = new Date(2026, 10, 28).getTime();
    const start = midnight - (restart === 'Reset today' ? 10 : 1) * minute;
    const storage = autoStartStorage();
    for (let i = 3; i >= 1; i--) recordFocusComplete(storage, start - i * minute, 1);
    const page = openPage(start, () => storage, () => true);
    page.submit('1', '1');
    page.toggle();
    if (restart === 'Reset today') {
      page.get('reset-today').dispatchEvent(new Event('click'));
    }

    const firstEnd = start + minute;
    page.tick(firstEnd);
    assert.equal(page.get('daily-count').textContent, 'Today: 1 focus session, 1 min focused');
    assertTitle(page, '1:00 · Break');
    page.tick(firstEnd + 6 * minute);
    assert.equal(page.get('daily-count').textContent, 'Today: 4 focus sessions, 4 min focused');
    assertTitle(page, '15:00 · Long break');
  });
}

test('a late tick spanning midnight uses a short break for an unrecorded completion', () => {
  const midnight = new Date(2026, 10, 28).getTime();
  const start = midnight - 2 * minute;
  const storage = autoStartStorage();
  for (let i = 3; i >= 1; i--) recordFocusComplete(storage, start - i * minute, 1);
  const page = openPage(start, () => storage);
  page.submit('1', '2');
  page.toggle();

  page.tick(midnight);
  assertTitle(page, '1:00 · Break');
  assert.equal(openPage(start, () => storage).get('daily-count').textContent, 'Today: 3 focus sessions, 3 min focused');
  assert.equal(page.get('daily-count').textContent, 'Today: 0 focus sessions, 0 min focused');
  page.tick(midnight + 2 * minute);
  assertTitle(page, '2:00 · Break');
  assert.equal(page.get('daily-count').textContent, 'Today: 1 focus session, 1 min focused');
});

test('a long break already recorded before midnight keeps running into the next day', () => {
  const midnight = new Date(2026, 10, 28).getTime();
  const start = midnight - 2 * minute;
  const storage = autoStartStorage();
  for (let i = 3; i >= 1; i--) recordFocusComplete(storage, start - i * minute, 1);
  const page = openPage(start, () => storage);
  page.submit('1', '1');
  page.toggle();
  page.tick(midnight - minute);
  assertTitle(page, '15:00 · Long break');
  page.runTimeouts(midnight);

  page.tick(midnight + minute);
  assertTitle(page, '13:00 · Long break');
  assert.equal(page.get('daily-count').textContent, 'Today: 0 focus sessions, 0 min focused');
  page.tick(midnight + 15 * minute);
  assertTitle(page, '1:00 · Break');
  assert.equal(page.get('daily-count').textContent, 'Today: 1 focus session, 1 min focused');
});

test('Reset today clears a completion that was due before the reset', () => {
  const start = new Date(2026, 10, 27, 12).getTime();
  const page = openPage(start, autoStartStorage, () => true);
  page.submit('1', '1');
  page.toggle();
  page.runTimeouts(start + minute + 1000);
  page.get('reset-today').dispatchEvent(new Event('click'));
  assertTitle(page, '0:59 · Break');
  assert.equal(page.get('daily-count').textContent, 'Today: 0 focus sessions, 0 min focused');

  page.tick(start + 7 * minute);
  assertTitle(page, '1:00 · Break');
  assert.equal(page.get('daily-count').textContent, 'Today: 3 focus sessions, 3 min focused');
  page.tick(start + 9 * minute);
  assertTitle(page, '15:00 · Long break');
  assert.equal(page.get('daily-count').textContent, 'Today: 4 focus sessions, 4 min focused');
});

test('the completion notification includes the long break when the daily goal is reached', () => {
  const start = new Date(2026, 10, 27, 12).getTime();
  const page = openPage(start, autoStartStorage);
  page.submit('1', '1', '4');
  page.toggle();
  page.tick(start + 7 * minute);
  assertTitle(page, '15:00 · Long break');
  assert.equal(page.get('status').textContent, goalReached);
  assert.equal(page.notifications.at(-1), 'Focus complete. Time for a long break. ' + goalReached + '.');
});

test('a late tick uses the original focus duration and attributes each completion to its local day', () => {
  const midnight = new Date(2026, 10, 28).getTime();
  for (const [firstEnd, expected] of [
    [midnight - minute, 'Today: 2 focus sessions, 6 min focused'],
    [midnight, 'Today: 3 focus sessions, 31 min focused']
  ]) {
    const start = firstEnd - 25 * minute;
    const page = openPage(start, autoStartStorage);
    page.toggle();
    page.tick(start + minute);
    page.submit('3', '2');
    page.tick(firstEnd + 11 * minute);
    assert.equal(page.get('daily-count').textContent, expected);
  }
});

test('the daily goal updates the count line on save and is prefilled on reload', () => {
  const start = new Date(2026, 10, 27, 12).getTime();
  const storage = autoStartStorage();
  const page = openPage(start, () => storage);
  assert.equal(page.get('daily-goal').value, '');
  assert.equal(page.get('daily-count').textContent, 'Today: 0 focus sessions, 0 min focused');
  page.submit('1', '1', '6');
  assert.equal(page.get('daily-count').textContent, 'Today: 0 of 6, 0 min focused');
  page.toggle();
  page.tick(start + 3 * minute);
  assert.equal(page.get('daily-count').textContent, 'Today: 2 of 6, 2 min focused');

  const reloaded = openPage(start + 3 * minute, () => storage);
  assert.equal(Number(reloaded.get('daily-goal').value), 6);
  assert.equal(reloaded.get('daily-count').textContent, 'Today: 2 of 6, 2 min focused');
  reloaded.submit('1', '1', '');
  assert.equal(reloaded.get('daily-count').textContent, 'Today: 2 focus sessions, 2 min focused');
  assert.equal(openPage(start + 3 * minute, () => storage).get('daily-goal').value, '');
});

test('Reset today follows Save and app shortcuts leave its activation keys alone', () => {
  const settings = html.match(/<details id="settings"[^>]*>[\s\S]*?<\/details>/)?.[0];
  assert.match(settings, /<button type="submit"[^>]*>Save<\/button>\s*<button id="reset-today" type="button" class="btn">Reset today<\/button>/);
  const page = openPage(new Date(2026, 10, 27, 12).getTime(), memoryStorage);
  page.get('reset-today').focus();
  assert.equal(page.keydown(' '), false);
  assert.equal(page.keydown('Enter'), false);
});

test('confirming Reset today clears the count, minutes, progress and history across reloads', () => {
  const now = new Date(2026, 10, 27, 12).getTime();
  const storage = memoryStorage();
  recordFocusComplete(storage, now - 2 * minute, 8);
  recordFocusComplete(storage, now - minute, 8);
  const prompts = [];
  const page = openPage(now, () => storage, prompt => { prompts.push(prompt); return true; });
  page.submit('8', '2', '3');
  assert.equal(page.get('daily-count').textContent, 'Today: 2 of 3, 16 min focused');
  assert.equal(page.get('goal-progress').value, 2);
  assert.equal(page.get('session-list').children.length, 2);
  assert.equal(page.get('session-history').hidden, false);

  const fields = ['focus-minutes', 'break-minutes', 'daily-goal'].map(id => page.get(id));
  const drafts = ['9', '4', '6'];
  fields.forEach((field, index) => { field.value = drafts[index]; });
  page.get('reset-today').dispatchEvent(new Event('click'));
  assert.deepEqual(prompts, ['Clear today’s sessions?']);
  assert.deepEqual(fields.map(field => field.value), drafts);
  assert.deepEqual(loadSettings(storage), { focusMinutes: 8, breakMinutes: 2, longBreakMinutes: 15 });
  assert.equal(loadDailyGoal(storage), 3);
  assert.equal(page.get('countdown').textContent, '08:00');

  for (const view of [page, openPage(now, () => storage)]) {
    assert.equal(view.get('daily-count').textContent, 'Today: 0 of 3, 0 min focused');
    const progress = view.get('goal-progress');
    assert.equal(progress.hidden, false);
    assert.equal(progress.max, 3);
    assert.equal(progress.value, 0);
    assert.equal(view.get('session-history').hidden, true);
    assert.deepEqual(view.get('session-list').children, []);
  }

  const status = page.get('status');
  assert.equal(status.textContent, 'Today’s sessions cleared.');
  assert.equal(status.classList.contains('visually-hidden'), false);
  page.runTimeouts(now + 2999);
  assert.equal(status.textContent, 'Today’s sessions cleared.');
  page.runTimeouts(now + 3000);
  assert.equal(status.textContent, '');
  assert.equal(status.classList.contains('visually-hidden'), true);
});

for (const [scenario, confirm] of [
  ['cancelled', () => false],
  ['unavailable', undefined],
  ['throwing', () => { throw new Error('Dialog blocked'); }]
]) {
  test(`Reset today leaves history and storage alone when confirmation is ${scenario}`, () => {
    const now = new Date(2026, 10, 27, 12).getTime();
    const storage = memoryStorage();
    recordFocusComplete(storage, now - minute);
    const writes = [];
    const setItem = storage.setItem;
    storage.setItem = (key, value) => {
      writes.push([key, value]);
      setItem(key, value);
    };
    const page = openPage(now, () => storage, confirm);
    const children = page.get('session-list').children;
    page.get('reset-today').dispatchEvent(new Event('click'));
    assert.equal(page.get('daily-count').textContent, 'Today: 1 focus session, 0 min focused');
    assert.equal(page.get('session-history').hidden, false);
    assert.equal(page.get('session-list').children, children);
    assert.deepEqual(writes, []);
    assert.deepEqual(page.statusWrites, []);
  });
}

test('Reset today preserves a running focus countdown and the next completion counts as one', () => {
  const start = new Date(2026, 10, 27, 12).getTime();
  const storage = memoryStorage();
  recordFocusComplete(storage, start - minute);
  const page = openPage(start, () => storage, () => true);
  page.submit('1', '1');
  page.toggle();
  page.tick(start + 20000);

  page.get('reset-today').dispatchEvent(new Event('click'));
  assert.equal(page.get('phase').textContent, 'Focus');
  assert.equal(page.get('countdown').textContent, '00:40');
  assert.equal(page.get('toggle').textContent, 'Pause');
  assert.equal(page.get('daily-count').textContent, 'Today: 0 focus sessions, 0 min focused');
  page.tick(start + minute - 1);
  assert.equal(page.get('daily-count').textContent, 'Today: 0 focus sessions, 0 min focused');
  page.tick(start + minute);
  assert.equal(page.get('daily-count').textContent, 'Today: 1 focus session, 1 min focused');
  assert.equal(page.get('session-list').children.length, 1);
  assert.equal(page.get('session-history').hidden, false);
});

test('Reset today preserves a paused break and the first focus completion after resuming counts as one', () => {
  const start = new Date(2026, 10, 27, 12).getTime();
  const page = openPage(start, autoStartStorage, () => true);
  page.submit('1', '1');
  page.toggle();
  page.toggle(start + minute + 20000);
  assert.equal(page.get('daily-count').textContent, 'Today: 1 focus session, 1 min focused');

  page.get('reset-today').dispatchEvent(new Event('click'));
  assert.equal(page.get('phase').textContent, 'Break');
  assert.equal(page.get('countdown').textContent, '00:40');
  assert.equal(page.get('toggle').textContent, 'Start');
  assert.equal(page.get('daily-count').textContent, 'Today: 0 focus sessions, 0 min focused');

  const resume = start + 3 * minute;
  page.runTimeouts(resume);
  assert.equal(page.get('countdown').textContent, '00:40');
  page.toggle();
  assert.equal(page.get('toggle').textContent, 'Pause');
  page.tick(resume + 40000);
  assert.equal(page.get('phase').textContent, 'Focus');
  assert.equal(page.get('daily-count').textContent, 'Today: 0 focus sessions, 0 min focused');
  page.tick(resume + 40000 + minute);
  assert.equal(page.get('daily-count').textContent, 'Today: 1 focus session, 1 min focused');
});

test('the goal progress bar appears on save, restores progress on reload and hides when cleared', () => {
  assert.match(html, /<p id="daily-count"[^>]*>[^<]*<\/p>\s*<progress id="goal-progress" aria-hidden="true" hidden><\/progress>/);
  const start = new Date(2026, 10, 27, 12).getTime();
  const storage = autoStartStorage();
  const page = openPage(start, () => storage);
  const progress = page.get('goal-progress');
  assert.equal(progress.hidden, true);

  page.submit('1', '1', '6');
  assert.equal(progress.hidden, false);
  assert.equal(progress.max, 6);
  assert.equal(progress.value, 0);

  page.toggle();
  page.tick(start + minute);
  assert.equal(progress.value, 1);
  page.tick(start + 3 * minute);
  assert.equal(progress.max, 6);
  assert.equal(progress.value, 2);

  const reloaded = openPage(start + 3 * minute, () => storage);
  const restoredProgress = reloaded.get('goal-progress');
  assert.equal(restoredProgress.hidden, false);
  assert.equal(restoredProgress.max, 6);
  assert.equal(restoredProgress.value, 2);

  reloaded.submit('1', '1', '');
  assert.equal(restoredProgress.hidden, true);
});

test('the goal progress bar stays full past the goal and empties at local midnight', () => {
  const start = new Date(2026, 10, 27, 12).getTime();
  const midnight = new Date(2026, 10, 28).getTime();
  const page = openPage(start, autoStartStorage);
  const progress = page.get('goal-progress');
  page.submit('1', '1', '6');
  page.toggle();

  page.tick(start + 25 * minute);
  assert.equal(page.get('daily-count').textContent, 'Today: 6 of 6, 6 min focused');
  assert.equal(progress.max, 6);
  assert.equal(progress.value, progress.max);
  page.tick(start + 27 * minute);
  assert.equal(page.get('daily-count').textContent, 'Today: 7 of 6, 7 min focused');
  assert.equal(progress.max, 6);
  assert.equal(progress.value, progress.max);

  page.toggle();
  page.runTimeouts(midnight - 1);
  assert.equal(progress.value, 6);
  page.runTimeouts(midnight);
  assert.equal(progress.hidden, false);
  assert.equal(progress.max, 6);
  assert.equal(progress.value, 0);
});

test('an invalid daily goal focuses the field and leaves all saved settings untouched', () => {
  const storage = memoryStorage();
  const page = openPage(new Date(2026, 10, 27, 12).getTime(), () => storage);
  const field = page.get('daily-goal');
  assert.match(html, /<label for="daily-goal">Daily goal<\/label>/);
  assert.match(html, /<input id="daily-goal" type="number" min="1" max="24" step="1"[^>]*aria-describedby="goal-error">/);
  page.submit('8', '2', '6');

  for (const invalid of ['0', '25', '1.5', '']) {
    field.validity.badInput = invalid === '';
    page.submit('30', '5', invalid);
    assert.equal(field.getAttribute('aria-invalid'), 'true');
    assert.equal(page.get('goal-error').textContent, 'Daily goal must be a whole number from 1 to 24.');
    assert.equal(page.activeElement(), field);
    assert.equal(page.get('daily-count').textContent, 'Today: 0 of 6, 0 min focused');
    assert.equal(page.get('countdown').textContent, '08:00');
    assert.deepEqual(loadSettings(storage), { focusMinutes: 8, breakMinutes: 2, longBreakMinutes: 15 });
    assert.equal(loadDailyGoal(storage), 6);
  }

  field.validity.badInput = false;
  page.submit('30', '0', '24');
  assert.equal(field.getAttribute('aria-invalid'), undefined);
  assert.equal(page.get('goal-error').textContent, '');
  assert.equal(page.activeElement(), page.get('break-minutes'));
  assert.equal(loadDailyGoal(storage), 6);
  page.submit('30', '5', '24');
  assert.equal(page.get('daily-count').textContent, 'Today: 0 of 24, 0 min focused');
});

test('reaching the daily goal is visible and announced once per local day', () => {
  const start = new Date(2026, 10, 27, 12).getTime();
  const midnight = new Date(2026, 10, 28).getTime();
  const storage = autoStartStorage();
  const page = openPage(start, () => storage);
  const status = page.get('status');
  const goalWrites = page => page.statusWrites.filter(text => text === goalReached);
  assert.match(html, /<p id="status" class="visually-hidden" role="status" aria-live="polite" aria-atomic="true">/);
  assert.match(html, /<div id="countdown"[^>]*role="timer" aria-live="off"/);

  page.submit('1', '1', '6');
  page.toggle();
  page.tick(start + 23 * minute);
  assert.equal(page.get('daily-count').textContent, 'Today: 5 of 6, 5 min focused');
  assert.deepEqual(goalWrites(page), []);
  page.setHidden(true);
  page.tick(start + 25 * minute);
  assert.equal(page.get('daily-count').textContent, 'Today: 6 of 6, 6 min focused');
  assert.equal(status.textContent, goalReached);
  assert.equal(status.classList.contains('visually-hidden'), false);
  const goalNotification = 'Focus complete. ' + goalReached + '.';
  assert.equal(page.notifications.at(-1), goalNotification);

  page.runTimeouts(start + 25 * minute + 4000);
  page.setHidden(false);
  assert.equal(status.textContent, goalReached);
  assert.equal(status.classList.contains('visually-hidden'), false);
  page.tick(start + 27 * minute);
  assert.equal(page.get('daily-count').textContent, 'Today: 7 of 6, 7 min focused');
  assert.equal(status.textContent, goalReached);
  assert.deepEqual(page.notifications.filter(text => text === goalNotification), [goalNotification]);
  page.submit('1', '1');
  assert.equal(status.textContent, 'Settings saved.');
  assert.deepEqual(goalWrites(page), [goalReached]);

  const reloaded = openPage(start + 27 * minute, () => storage);
  assert.equal(reloaded.get('status').textContent, '');
  reloaded.submit('1', '1', '8');
  assert.equal(reloaded.get('daily-count').textContent, 'Today: 7 of 8, 7 min focused');
  reloaded.toggle();
  reloaded.tick(start + 28 * minute);
  assert.equal(reloaded.get('daily-count').textContent, 'Today: 8 of 8, 8 min focused');
  assert.deepEqual(goalWrites(reloaded), []);

  reloaded.toggle();
  reloaded.runTimeouts(midnight);
  assert.equal(reloaded.get('daily-count').textContent, 'Today: 0 of 8, 0 min focused');
  reloaded.get('reset').dispatchEvent(new Event('click'));
  reloaded.toggle();
  reloaded.tick(midnight + 29 * minute);
  assert.equal(reloaded.get('daily-count').textContent, 'Today: 8 of 8, 8 min focused');
  assert.equal(reloaded.get('status').textContent, goalReached);
  assert.deepEqual(goalWrites(reloaded), [goalReached]);
});

test('timer controls dismiss a goal message that is already visible', () => {
  const start = new Date(2026, 10, 27, 12).getTime();
  const actions = [
    [page => page.toggle(), ''],
    [page => page.get('reset').dispatchEvent(new Event('click')), ''],
    [page => page.skipBreak(), 'Break skipped. Time to focus.']
  ];
  for (const [act, expectedStatus] of actions) {
    const page = openPage(start, memoryStorage, () => true);
    page.submit('1', '1', '1');
    page.toggle();
    page.tick(start + minute);
    assert.equal(page.get('status').textContent, goalReached);
    act(page);
    assert.equal(page.get('status').textContent, expectedStatus);
  }
});

test('a late tick can cross the goal once and an immediate phase change preserves the message', () => {
  const start = new Date(2026, 10, 27, 12).getTime();
  const page = openPage(start, autoStartStorage);
  page.submit('1', '1', '3');
  page.toggle();
  page.tick(start + 22 * minute - 1);
  assert.equal(page.get('daily-count').textContent, 'Today: 4 of 3, 4 min focused');
  assert.equal(page.get('status').textContent, goalReached);
  assert.equal(page.notifications[4], 'Focus complete. ' + goalReached + '.');
  assert.equal(page.notifications[6], 'Focus complete. Time for a long break.');
  page.tick(start + 22 * minute);
  assert.equal(page.get('phase').textContent, 'Focus');
  assert.equal(page.get('status').textContent, goalReached);
  assert.deepEqual(page.statusWrites.filter(text => text === goalReached), [goalReached]);
  assert.equal(page.notifications.length, 8);
  assert.equal(page.notesPlayed, 16);
});

test('a late Skip break press preserves a goal reached during that press', () => {
  const start = new Date(2026, 10, 27, 12).getTime();
  const page = openPage(start, autoStartStorage);
  page.submit('1', '1', '2');
  page.toggle();
  page.tick(start + minute);
  page.skipBreak(start + 3 * minute);
  assert.equal(page.get('phase').textContent, 'Focus');
  assert.equal(page.get('daily-count').textContent, 'Today: 2 of 2, 2 min focused');
  assert.equal(page.get('status').textContent, goalReached);
});

test('saving a goal at the current count does not trigger an announcement', () => {
  const start = new Date(2026, 10, 27, 12).getTime();
  const page = openPage(start, autoStartStorage);
  page.submit('1', '1');
  page.toggle();
  page.tick(start + minute);
  page.submit('1', '1', '1');
  assert.equal(page.get('daily-count').textContent, 'Today: 1 of 1, 1 min focused');
  page.tick(start + 3 * minute);
  assert.equal(page.get('daily-count').textContent, 'Today: 2 of 1, 2 min focused');
  assert.equal(page.statusWrites.includes(goalReached), false);
});

test('session end times use local hours and minutes in the requested locale', () => {
  const endedAt = new Date(2026, 10, 27, 15, 7, 48).getTime();
  assert.equal(formatSessionEndTime(endedAt, 'en-GB'), '15:07');
});

test('today’s session list has an accessible name and updates outside live regions', () => {
  const markup = html.match(/<div id="session-history"[^>]*>[\s\S]*?<\/div>/)?.[0];
  assert.match(markup, /<h2 id="session-history-title">Today’s session end times<\/h2>/);
  assert.match(markup, /<ol\b[^>]*id="session-list"[^>]*aria-labelledby="session-history-title"/);
  assert.doesNotMatch(markup, /aria-live|role="(?:alert|log|status)"/);
});

test('completed focus sessions appear newest first and survive a reload', () => {
  const storage = autoStartStorage();
  const start = new Date(2026, 10, 27, 12, 0, 55).getTime();
  const page = openPage(start, () => storage);
  const history = page.get('session-history');
  const list = page.get('session-list');
  const first = formatSessionEndTime(start + minute);
  const second = formatSessionEndTime(start + 3 * minute);

  assert.equal(history.hidden, true);
  page.submit('1', '1');
  page.toggle();
  page.tick(start + minute + 6000);
  assert.equal(history.hidden, false);
  assert.deepEqual(list.children, [{ tagName: 'LI', textContent: first }]);
  const children = list.children;
  page.tick(start + minute + 7000);
  page.tick(start + 2 * minute);
  assert.equal(list.children, children);

  page.tick(start + 3 * minute);
  assert.deepEqual(list.children.map(item => item.textContent), [second, first]);
  const reloaded = openPage(start + 4 * minute, () => storage);
  assert.equal(reloaded.get('session-history').hidden, false);
  assert.deepEqual(reloaded.get('session-list').children, list.children);
});

test('the session list clears on return to a visible page after midnight', () => {
  const storage = memoryStorage();
  const start = new Date(2026, 10, 27, 23, 58).getTime();
  const midnight = new Date(2026, 10, 28).getTime();
  const page = openPage(start, () => storage);
  page.submit('1', '1');
  page.toggle();
  page.toggle(start + minute);
  assert.equal(page.get('session-history').hidden, false);

  page.setHidden(true, start + minute);
  page.setHidden(false, midnight);
  assert.equal(page.get('session-history').hidden, true);
  assert.deepEqual(page.get('session-list').children, []);
});

test('a completion on pause counts once and the counter and list reset at midnight while idle', () => {
  const storage = memoryStorage();
  const start = new Date(2026, 10, 27, 23, 58).getTime();
  const page = openPage(start, () => storage);
  page.submit('1', '1');
  page.runTimeouts(start + 3000);
  page.toggle(start);
  page.tick(start + 1000);
  assert.equal(page.get('status').textContent, '');
  page.toggle(start + minute);
  assert.equal(page.get('daily-count').textContent, 'Today: 1 focus session, 1 min focused');
  assert.match(page.get('status').textContent, /Focus complete/);
  assert.equal(openPage(start + minute, () => storage).get('daily-count').textContent, 'Today: 1 focus session, 1 min focused');
  assert.equal(page.get('session-history').hidden, false);
  page.runTimeouts(start + 2 * minute);
  assert.equal(page.get('daily-count').textContent, 'Today: 0 focus sessions, 0 min focused');
  assert.equal(page.get('session-history').hidden, true);
  assert.deepEqual(page.get('session-list').children, []);
  const nextDay = openPage(start + 2 * minute, () => storage);
  assert.equal(nextDay.get('session-history').hidden, true);
  assert.deepEqual(nextDay.get('session-list').children, []);
});

test('late ticks count focus completions on their local day', () => {
  const storage = autoStartStorage();
  const midnight = new Date(2026, 10, 28).getTime();
  const start = midnight - 3 * minute;
  const page = openPage(start, () => storage);
  page.submit('1', '1');
  page.toggle();
  // Focus ends at 23:58 and 00:00. At 00:01 the timer is back in focus.
  page.tick(midnight + minute);
  assert.equal(page.get('daily-count').textContent, 'Today: 1 focus session, 1 min focused');
  assert.deepEqual(page.get('session-list').children.map(item => item.textContent), [
    formatSessionEndTime(midnight)
  ]);
  page.tick(midnight + 2 * minute);
  assert.equal(page.get('daily-count').textContent, 'Today: 2 focus sessions, 2 min focused');
  page.tick(midnight + 3 * minute);
  assert.equal(page.get('daily-count').textContent, 'Today: 2 focus sessions, 2 min focused');
});

test('durations and the counter work while storage access or writes are blocked', () => {
  function fail() { throw new Error('Storage unavailable'); }
  const start = new Date(2026, 10, 27, 12).getTime();

  for (const getStorage of [fail, () => ({ getItem: () => null, setItem: fail })]) {
    const page = openPage(start, getStorage);
    page.get('auto-start').checked = true;
    page.submit('1', '2');
    assert.equal(page.get('countdown').textContent, '01:00');
    page.toggle();
    page.tick(start + minute);
    assert.equal(page.get('countdown').textContent, '02:00');
    assert.equal(page.get('daily-count').textContent, 'Today: 1 focus session, 1 min focused');
    page.tick(start + 4 * minute);
    assert.equal(page.get('daily-count').textContent, 'Today: 2 focus sessions, 2 min focused');
  }
});

test('Space starts and pauses the timer and prevents the default action', () => {
  const start = new Date(2026, 10, 27, 12).getTime();
  const page = openPage(start, memoryStorage);

  assert.equal(page.keydown(' '), true);
  assert.equal(page.get('toggle').textContent, 'Pause');
  assertTitle(page, '25:00 · Focus');
  page.tick(start + 1000);
  assertTitle(page, '24:59 · Focus');
  assert.equal(page.keydown(' '), true);
  assert.equal(page.get('toggle').textContent, 'Start');
  assert.equal(page.get('countdown').textContent, '24:59');
  assertTitle(page, '24:59 · Focus');
});

for (const [control, reset] of [
  ['Reset button', page => page.get('reset').dispatchEvent(new Event('click'))],
  ['R key', page => assert.equal(page.keydown('R'), true)]
]) {
  for (const [phase, elapsed] of [['Focus', 0], ['Break', 7 * minute]]) {
    test(`${control} confirms reset during a running ${phase} session`, () => {
      const start = new Date(2026, 10, 27, 12).getTime();
      const prompts = [];
      const page = openPage(start, autoStartStorage, message => {
        prompts.push(message);
        return prompts.length === 2;
      });
      page.submit('7', '3');
      page.toggle();
      page.tick(start + elapsed + 1000);
      const countdown = page.get('countdown');
      assert.equal(countdown.textContent, phase === 'Focus' ? '06:59' : '02:59');

      reset(page);
      assert.deepEqual(prompts, ['Reset this session?']);
      assert.equal(page.get('phase').textContent, phase);
      assert.equal(page.get('toggle').textContent, 'Pause');
      assert.equal(countdown.textContent, phase === 'Focus' ? '06:59' : '02:59');
      page.tick(start + elapsed + 2000);
      assert.equal(countdown.textContent, phase === 'Focus' ? '06:58' : '02:58');

      reset(page);
      assert.deepEqual(prompts, ['Reset this session?', 'Reset this session?']);
      assert.equal(page.get('phase').textContent, 'Focus');
      assert.equal(page.get('toggle').textContent, 'Start');
      assert.equal(countdown.textContent, '07:00');
    });
  }

  test(`${control} resets immediately before starting and while paused`, () => {
    const start = new Date(2026, 10, 27, 12).getTime();
    const prompts = [];
    const page = openPage(start, memoryStorage, message => prompts.push(message));
    page.submit('7', '3');
    reset(page);
    assert.equal(page.get('status').textContent, '');
    assert.equal(page.get('countdown').textContent, '07:00');

    page.toggle();
    page.toggle(start + 1000);
    assert.equal(page.get('countdown').textContent, '06:59');
    reset(page);
    assert.deepEqual(prompts, []);
    assert.equal(page.get('toggle').textContent, 'Start');
    assert.equal(page.get('countdown').textContent, '07:00');
    assertTitle(page, 'Focus Timer');
  });
}

test('R resets the timer and prevents the default action', () => {
  const start = new Date(2026, 10, 27, 12).getTime();
  const page = openPage(start, memoryStorage, () => true);
  page.toggle();
  page.tick(start + 1000);
  assertTitle(page, '24:59 · Focus');

  assert.equal(page.keydown('R'), true);
  assert.equal(page.get('toggle').textContent, 'Start');
  assert.equal(page.get('countdown').textContent, '25:00');
  assertTitle(page, 'Focus Timer');
});

test('comma opens Settings, focuses Focus minutes and prevents the default action', () => {
  const page = openPage(new Date(2026, 10, 27, 12).getTime(), memoryStorage);
  assert.equal(page.get('settings').open, false);

  assert.equal(page.keydown(','), true);
  assert.equal(page.get('settings').open, true);
  assert.equal(page.activeElement(), page.get('focus-minutes'));
});

test('S leaves Settings closed', () => {
  const page = openPage(new Date(2026, 10, 27, 12).getTime(), memoryStorage);

  for (const key of ['s', 'S']) {
    assert.equal(page.keydown(key), false, key);
    assert.equal(page.get('settings').open, false, key);
  }
});

for (const paused of [false, true]) {
  test(`S skips a ${paused ? 'paused' : 'running'} break`, () => {
    const start = new Date(2026, 10, 27, 12).getTime();
    const page = openPage(start, autoStartStorage);
    const skipBreak = page.get('skip-break');
    page.submit('7', '3');
    page.toggle();
    page.tick(start + 7 * minute);
    if (paused) page.toggle();
    page.get('reset').focus();

    assert.equal(page.keydown('s'), true);
    assert.equal(skipBreak.hidden, true);
    assert.equal(page.get('phase').textContent, 'Focus');
    assert.equal(page.get('countdown').textContent, '07:00');
    assert.equal(page.get('toggle').textContent, 'Pause');
    assert.equal(page.get('status').textContent, 'Break skipped. Time to focus.');
    assert.equal(page.activeElement(), page.get('toggle'));

    page.tick(start + 7 * minute + 1000);
    assert.equal(page.get('countdown').textContent, '06:59');
  });
}

test('S leaves a running focus session, its status and keyboard focus alone', () => {
  const start = new Date(2026, 10, 27, 12).getTime();
  const page = openPage(start, autoStartStorage);
  const reset = page.get('reset');
  page.submit('1', '1', '1');
  page.toggle();
  page.tick(start + minute);
  page.tick(start + 2 * minute + 1000);
  reset.focus();
  const statusWriteCount = page.statusWrites.length;

  assert.equal(page.keydown('s'), false);
  assert.equal(page.get('phase').textContent, 'Focus');
  assert.equal(page.get('countdown').textContent, '00:59');
  assert.equal(page.get('toggle').textContent, 'Pause');
  assert.equal(page.get('status').textContent, goalReached);
  assert.equal(page.statusWrites.length, statusWriteCount);
  assert.equal(page.activeElement(), reset);
});

test('M mutes both completion chimes while notifications continue, then restores sound', () => {
  const start = new Date(2026, 10, 27, 12).getTime();
  const page = openPage(start, autoStartStorage);
  page.submit('1', '1');
  page.toggle();
  page.tick(start + minute);
  assert.equal(page.notesPlayed, 2);

  assert.equal(page.keydown('m'), true);
  page.tick(start + 2 * minute);
  page.tick(start + 3 * minute);
  assert.equal(page.notesPlayed, 2);
  assert.deepEqual(page.notifications.slice(1), [
    'Break over. Time to focus.',
    'Focus complete. Time for a break.'
  ]);

  assert.equal(page.keydown('M'), true);
  page.tick(start + 4 * minute);
  assert.equal(page.notesPlayed, 4);
  page.tick(start + 5 * minute);
  assert.equal(page.notesPlayed, 6);
});

test('M shows the new sound state and hides it three seconds after the latest press', () => {
  const start = new Date(2026, 10, 27, 12).getTime();
  const page = openPage(start, memoryStorage);
  const status = page.get('status');

  assert.equal(page.keydown('m'), true);
  assert.equal(status.textContent, 'Sound muted');
  assert.equal(status.classList.contains('visually-hidden'), false);

  page.runTimeouts(start + 1000);
  assert.equal(page.keydown('M'), true);
  page.runTimeouts(start + 3999);
  assert.equal(status.textContent, 'Sound on');
  assert.equal(status.classList.contains('visually-hidden'), false);

  page.runTimeouts(start + 4000);
  assert.equal(status.textContent, '');
  assert.equal(status.classList.contains('visually-hidden'), true);
});

test('M ignores settings input and the chime preference survives reloads', () => {
  const start = new Date(2026, 10, 27, 12).getTime();
  const storage = memoryStorage();
  const page = openPage(start, () => storage);
  assert.equal(page.keydown('m'), true);
  page.runTimeouts(start + 3000);
  page.keydown(',');
  assert.equal(page.activeElement(), page.get('focus-minutes'));
  assert.equal(page.keydown('m'), false);
  assert.equal(page.get('status').textContent, '');
  assert.equal(page.get('status').classList.contains('visually-hidden'), true);
  page.submit('1', '1');

  const reloaded = openPage(start, () => storage);
  reloaded.toggle();
  reloaded.tick(start + minute);
  assert.equal(reloaded.notesPlayed, 0);
  assert.equal(reloaded.keydown('m'), true);

  const audible = openPage(start, () => storage);
  audible.toggle();
  audible.tick(start + minute);
  assert.equal(audible.notesPlayed, 2);
});

test('shortcut keys leave the timer and focus alone while typing in an input', () => {
  const start = new Date(2026, 10, 27, 12).getTime();
  const page = openPage(start, memoryStorage);
  page.toggle();
  page.tick(start + 1000);
  page.keydown(',');
  const input = page.get('break-minutes');
  input.focus();

  for (const key of [' ', 'r', ',', '?']) {
    assert.equal(page.keydown(key), false, key);
    assert.equal(page.get('toggle').textContent, 'Pause');
    assert.equal(page.get('countdown').textContent, '24:59');
    assert.equal(page.activeElement(), input);
  }
});

test('? opens shortcut help, suppresses app shortcuts and lets Escape restore focus', () => {
  const start = new Date(2026, 10, 27, 12).getTime();
  const page = openPage(start, memoryStorage, () => true);
  const dialog = page.get('shortcuts-dialog');
  const reset = page.get('reset');
  reset.focus();
  page.toggle();
  page.tick(start + 1000);

  assert.equal(page.keydown('?'), true);
  assert.equal(dialog.open, true);
  assert.equal(page.activeElement(), page.get('shortcuts-close'));
  assert.equal(page.keydown(' '), false);

  dialog.focus();
  for (const key of [' ', 'R', 'M', ',', '?']) {
    assert.equal(page.keydown(key), false, key);
    assert.equal(page.get('toggle').textContent, 'Pause');
    assert.equal(page.get('countdown').textContent, '24:59');
    assert.equal(page.get('settings').open, false);
    assert.equal(page.activeElement(), dialog);
  }

  assert.equal(page.keydown('Escape'), false);
  assert.equal(dialog.open, false);
  assert.equal(page.activeElement(), reset);
  assert.equal(page.keydown('R'), true);
  assert.equal(page.get('countdown').textContent, '25:00');
});

test('shortcut help shows the comma key and includes a text name for Open settings', () => {
  assert.match(html, /<dt><kbd>,<\/kbd><span class="visually-hidden">\s*comma<\/span><\/dt>\s*<dd>Open settings<\/dd>/);
});

test('shortcut help lists S as Skip break', () => {
  assert.match(html, /<dt><kbd>S<\/kbd><\/dt>\s*<dd>Skip break<\/dd>/);
});

test('shortcut help lists M for muting or unmuting the chime', () => {
  assert.match(html, /<dt><kbd>M<\/kbd><\/dt>\s*<dd>Mute or unmute chime<\/dd>/);
});

test('the Keyboard shortcuts button opens help and Close returns focus to the button', () => {
  const page = openPage(new Date(2026, 10, 27, 12).getTime(), memoryStorage);
  const trigger = page.get('shortcuts-trigger');
  const dialog = page.get('shortcuts-dialog');
  const close = page.get('shortcuts-close');
  trigger.focus();
  trigger.dispatchEvent(new Event('click'));

  assert.equal(dialog.open, true);
  assert.equal(page.activeElement(), close);

  close.dispatchEvent(new Event('click'));
  assert.equal(dialog.open, false);
  assert.equal(page.activeElement(), trigger);
});

test('the Keyboard shortcuts button is hidden for a coarse primary pointer without hover at any width', () => {
  const css = fs.readFileSync(__dirname + '/style.css', 'utf8');
  assert.match(html, /<button\b[^>]*\bid="shortcuts-trigger"[^>]*\bclass="[^"]*\bshortcuts-trigger\b[^"]*"[^>]*>/);
  assert.match(css, /@media\s*\(pointer:\s*coarse\)\s+and\s+\(hover:\s*none\)\s*\{\s*\.shortcuts-trigger\s*\{\s*display:\s*none;\s*\}\s*\}/);
});
