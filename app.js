/* UI wiring for the Pomodoro timer. Sound and notification failures are
 * swallowed so they can never break the countdown. */
(function () {
  'use strict';

  function formatSessionEndTime(endedAt, locale) {
    return new Date(endedAt).toLocaleTimeString(locale, { hour: 'numeric', minute: '2-digit' });
  }

  if (typeof module === 'object' && module.exports) {
    module.exports = { formatSessionEndTime: formatSessionEndTime };
    return;
  }

  function getStorage() {
    var browserStorage;
    try {
      browserStorage = window.localStorage;
    } catch (e) { /* storage may be blocked even on access */ }
    var memory = new Map();
    return {
      getItem: function (key) {
        if (memory.has(key)) return memory.get(key);
        try {
          if (browserStorage) return browserStorage.getItem(key);
        } catch (e) { /* the page can still use in-memory values */ }
        return null;
      },
      setItem: function (key, value) {
        try {
          if (browserStorage) {
            browserStorage.setItem(key, value);
            memory.delete(key);
            return;
          }
        } catch (e) { /* keep this value for the current page */ }
        memory.set(key, value);
      }
    };
  }

  function toDurations(settings) {
    return {
      focusMs: settings.focusMinutes * 60000,
      breakMs: settings.breakMinutes * 60000,
      longBreakMs: settings.longBreakMinutes * 60000
    };
  }

  var storage = getStorage();
  var savedSettings = PomodoroSettings.loadSettings(storage);
  var chimeMuted = PomodoroSettings.loadChimeMuted(storage);
  var dailyGoal = PomodoroSettings.loadDailyGoal(storage);
  var autoStart = PomodoroSettings.loadAutoStart(storage);
  var timer = PomodoroTimer.createTimer(Object.assign(toDurations(savedSettings), { autoStart: autoStart }));
  var els = {
    phase: document.getElementById('phase'),
    countdown: document.getElementById('countdown'),
    ringProgress: document.getElementById('ring-progress'),
    toggle: document.getElementById('toggle'),
    reset: document.getElementById('reset'),
    skipBreak: document.getElementById('skip-break'),
    status: document.getElementById('status'),
    dailyCount: document.getElementById('daily-count'),
    goalProgress: document.getElementById('goal-progress'),
    sessionHistory: document.getElementById('session-history'),
    sessionList: document.getElementById('session-list'),
    settings: document.getElementById('settings'),
    settingsForm: document.getElementById('settings-form'),
    resetToday: document.getElementById('reset-today'),
    focusMinutes: document.getElementById('focus-minutes'),
    breakMinutes: document.getElementById('break-minutes'),
    longBreakMinutes: document.getElementById('long-break-minutes'),
    dailyGoal: document.getElementById('daily-goal'),
    autoStart: document.getElementById('auto-start'),
    focusError: document.getElementById('focus-error'),
    breakError: document.getElementById('break-error'),
    longBreakError: document.getElementById('long-break-error'),
    goalError: document.getElementById('goal-error'),
    shortcutsTrigger: document.getElementById('shortcuts-trigger'),
    shortcutsDialog: document.getElementById('shortcuts-dialog'),
    shortcutsClose: document.getElementById('shortcuts-close')
  };
  var GOAL_REACHED = 'Goal reached — nice work';
  var intervalId = null;
  var audioCtx = null;
  var midnightTimeoutId = null;
  var statusTimeoutId = null;
  var shortcutsPreviousFocus = null;

  function render(animateRing) {
    var s = timer.getState();
    els.phase.textContent = PomodoroTimer.formatPhase(s);
    els.phase.setAttribute('data-phase', s.phase);
    els.countdown.textContent = s.display;
    els.ringProgress.classList.toggle('is-ticking', animateRing === true);
    els.ringProgress.setAttribute('stroke-dashoffset', String(1 - s.remainingFraction));
    els.toggle.textContent = s.running ? 'Pause' : 'Start';
    els.skipBreak.hidden = s.phase !== 'break';
    var title = PomodoroTimer.formatTitle(s);
    if (document.title !== title) document.title = title;
  }

  function renderToday(now) {
    var totals = PomodoroSettings.getTodayTotals(storage, now);
    var count = totals.count;
    var text = 'Today: ' + count;
    text += dailyGoal === null ? ' focus session' + (count === 1 ? '' : 's') : ' of ' + dailyGoal;
    text += ', ' + totals.focusedMinutes + ' min focused';
    if (els.dailyCount.textContent !== text) els.dailyCount.textContent = text;
    els.goalProgress.hidden = dailyGoal === null;
    if (dailyGoal !== null) {
      els.goalProgress.max = dailyGoal;
      els.goalProgress.value = Math.min(count, dailyGoal);
    }
    var sessions = PomodoroSettings.getTodaySessions(storage, now);
    var items = sessions.map(function (endedAt) {
      var item = document.createElement('li');
      item.textContent = formatSessionEndTime(endedAt);
      return item;
    });
    els.sessionList.replaceChildren(...items);
    els.sessionHistory.hidden = items.length === 0;
  }

  function refreshToday() {
    var now = Date.now();
    renderToday(now);
    var nextMidnight = new Date(now);
    nextMidnight.setHours(24, 0, 0, 0);
    clearTimeout(midnightTimeoutId);
    midnightTimeoutId = setTimeout(refreshToday, nextMidnight.getTime() - now);
  }

  function setStatus(text, show, hideAfterMs) {
    clearTimeout(statusTimeoutId);
    els.status.classList.toggle('visually-hidden', !show);
    els.status.textContent = text;
    if (hideAfterMs) {
      statusTimeoutId = setTimeout(function () { setStatus('', false); }, hideAfterMs);
    }
  }

  function setPhaseStatus(text) {
    // Keep the goal message visible across automatic transitions.
    if (els.status.textContent !== GOAL_REACHED) setStatus(text, false);
  }

  function dismissGoalStatus() {
    if (els.status.textContent === GOAL_REACHED) setStatus('', false);
  }

  function validateNumber(input, error, label, optional) {
    var value = input.valueAsNumber;
    var empty = optional && input.value === '' && !input.validity.badInput;
    var invalid = !empty && (!Number.isInteger(value) || value < Number(input.min) || value > Number(input.max));
    if (invalid) {
      input.setAttribute('aria-invalid', 'true');
      error.textContent = label + ' must be a whole number from ' + input.min + ' to ' + input.max + '.';
    } else {
      input.removeAttribute('aria-invalid');
      error.textContent = '';
    }
    return !invalid;
  }

  els.focusMinutes.value = savedSettings.focusMinutes;
  els.breakMinutes.value = savedSettings.breakMinutes;
  els.longBreakMinutes.value = savedSettings.longBreakMinutes;
  els.dailyGoal.value = dailyGoal === null ? '' : dailyGoal;
  els.autoStart.checked = autoStart;
  els.settingsForm.addEventListener('submit', function (event) {
    event.preventDefault();
    var focusValid = validateNumber(els.focusMinutes, els.focusError, 'Focus minutes');
    var breakValid = validateNumber(els.breakMinutes, els.breakError, 'Break minutes');
    var longBreakValid = validateNumber(els.longBreakMinutes, els.longBreakError, 'Long break minutes');
    var goalValid = validateNumber(els.dailyGoal, els.goalError, 'Daily goal', true);
    var firstInvalid = (!focusValid && els.focusMinutes) || (!breakValid && els.breakMinutes) ||
      (!longBreakValid && els.longBreakMinutes) || (!goalValid && els.dailyGoal);
    if (firstInvalid) {
      firstInvalid.focus();
      return;
    }
    var settings = {
      focusMinutes: els.focusMinutes.valueAsNumber,
      breakMinutes: els.breakMinutes.valueAsNumber,
      longBreakMinutes: els.longBreakMinutes.valueAsNumber
    };
    var goal = els.dailyGoal.value === '' ? null : els.dailyGoal.valueAsNumber;
    PomodoroSettings.saveSettings(storage, settings);
    PomodoroSettings.saveDailyGoal(storage, goal);
    PomodoroSettings.saveAutoStart(storage, els.autoStart.checked);
    dailyGoal = goal;
    timer.setDurations(toDurations(settings));
    timer.setAutoStart(els.autoStart.checked);
    render();
    refreshToday();
    setStatus('Settings saved.', true, 3000);
  });
  els.resetToday.addEventListener('click', function () {
    try {
      if (!window.confirm('Clear today’s sessions?')) return;
    } catch (e) {
      return;
    }
    var now = Date.now();
    // Settle any completion due before the reset so it cannot count toward the new cycle.
    advance(now);
    PomodoroSettings.clearToday(storage, now);
    render();
    renderToday(now);
    setStatus('Today’s sessions cleared.', true, 3000);
  });

  function chime() {
    if (chimeMuted) return;
    try {
      var AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      if (!audioCtx) audioCtx = new AC();
      if (audioCtx.state === 'suspended') audioCtx.resume();
      var t0 = audioCtx.currentTime;
      [659.25, 880].forEach(function (freq, i) {
        var osc = audioCtx.createOscillator();
        var gain = audioCtx.createGain();
        var t = t0 + i * 0.25;
        osc.type = 'sine';
        osc.frequency.value = freq;
        gain.gain.setValueAtTime(0.0001, t);
        gain.gain.exponentialRampToValueAtTime(0.15, t + 0.03);
        gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.9);
        osc.connect(gain);
        gain.connect(audioCtx.destination);
        osc.start(t);
        osc.stop(t + 1);
      });
    } catch (e) { /* sound is optional */ }
  }

  function notify(text) {
    try {
      if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
        new Notification('Focus Timer', { body: text });
      }
    } catch (e) { /* notification is optional */ }
  }

  function requestNotifyPermission() {
    try {
      if (typeof Notification !== 'undefined' && Notification.permission === 'default') {
        var p = Notification.requestPermission();
        if (p && p.catch) p.catch(function () {});
      }
    } catch (e) { /* ignore */ }
  }

  function onPhaseEnd(phase, isLongBreak, goalReached) {
    var text = 'Break over. Time to focus.';
    if (phase === 'break') {
      text = isLongBreak ? 'Focus complete. Time for a long break.' : 'Focus complete. Time for a break.';
    }
    if (goalReached) setStatus(GOAL_REACHED, true);
    else setPhaseStatus(text);
    chime();
    var goalNotification = (isLongBreak ? text : 'Focus complete.') + ' ' + GOAL_REACHED + '.';
    notify(goalReached ? goalNotification : text);
  }

  function advance(now) {
    var midnight;
    var count;
    var goalReached = false;
    var switches = timer.tick(now, function (endedAt, durationMs) {
      if (midnight === undefined) midnight = new Date(now).setHours(0, 0, 0, 0);
      if (endedAt < midnight) return false;
      if (count === undefined) count = PomodoroSettings.getTodayCount(storage, now);
      var previousCount = count;
      count = PomodoroSettings.recordFocusComplete(storage, endedAt, durationMs / 60000);
      if (dailyGoal !== null && previousCount < dailyGoal && count >= dailyGoal &&
          !PomodoroSettings.hasShownGoalToday(storage, now)) {
        PomodoroSettings.recordGoalShown(storage, now);
        goalReached = true;
      }
      return count > 0 && count % 4 === 0;
    }, function (phase, isLongBreak) {
      onPhaseEnd(phase, isLongBreak, goalReached);
      goalReached = false;
    });
    if (switches !== 0 && !timer.getState().running) stopLoop();
    if (midnight !== undefined) renderToday(now);
    return switches;
  }

  function loop() {
    var switches = advance(Date.now());
    render(switches === 0);
  }

  function startLoop() {
    if (intervalId === null) intervalId = setInterval(loop, 250);
  }
  function stopLoop() {
    if (intervalId !== null) { clearInterval(intervalId); intervalId = null; }
  }

  function toggleTimer() {
    dismissGoalStatus();
    if (timer.getState().running) {
      var now = Date.now();
      advance(now);
      timer.pause(now);
      stopLoop();
    } else {
      // Permission and audio unlock both need a user gesture.
      requestNotifyPermission();
      try {
        var AC = window.AudioContext || window.webkitAudioContext;
        if (AC && !audioCtx) audioCtx = new AC();
        if (audioCtx && audioCtx.state === 'suspended') audioCtx.resume();
      } catch (e) { /* ignore */ }
      timer.start(Date.now());
      startLoop();
    }
    render();
  }

  function resetTimer() {
    if (timer.getState().running) {
      try {
        if (!window.confirm('Reset this session?')) return;
      } catch (e) {
        return;
      }
    }
    timer.reset();
    stopLoop();
    setStatus('', false);
    render();
  }

  function skipBreak() {
    // Dismiss an earlier message before advance can reach a new goal.
    dismissGoalStatus();
    var now = Date.now();
    advance(now);
    if (timer.getState().phase === 'break') {
      timer.skipBreak(now);
      startLoop();
      setPhaseStatus('Break skipped. Time to focus.');
    }
    render();
    els.toggle.focus();
  }

  function openShortcuts() {
    if (els.shortcutsDialog.open) return;
    shortcutsPreviousFocus = document.activeElement;
    els.shortcutsDialog.showModal();
    els.shortcutsClose.focus();
  }

  els.toggle.addEventListener('click', toggleTimer);
  els.reset.addEventListener('click', resetTimer);
  els.skipBreak.addEventListener('click', skipBreak);
  els.shortcutsTrigger.addEventListener('click', openShortcuts);
  els.shortcutsClose.addEventListener('click', function () {
    els.shortcutsDialog.close();
  });
  els.shortcutsDialog.addEventListener('close', function () {
    if (els.shortcutsDialog.open || !shortcutsPreviousFocus) return;
    var previousFocus = shortcutsPreviousFocus;
    shortcutsPreviousFocus = null;
    previousFocus.focus();
  });

  document.addEventListener('keydown', function (event) {
    if (els.shortcutsDialog.open) return;
    var action = PomodoroShortcuts.actionFor(event);
    if (action === null || (action === 'skip-break' && els.skipBreak.hidden)) return;
    event.preventDefault();

    if (action === 'toggle') toggleTimer();
    else if (action === 'reset') resetTimer();
    else if (action === 'skip-break') skipBreak();
    else if (action === 'help') openShortcuts();
    else if (action === 'toggle-chime') {
      chimeMuted = !chimeMuted;
      PomodoroSettings.saveChimeMuted(storage, chimeMuted);
      setStatus(chimeMuted ? 'Sound muted' : 'Sound on', true, 3000);
    } else if (action === 'settings') {
      els.settings.open = true;
      els.focusMinutes.focus();
    }
  });

  document.addEventListener('visibilitychange', function () {
    if (!document.hidden) refreshToday();
  });
  refreshToday();
  render();
})();
