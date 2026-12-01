/* Pomodoro settings, daily focus sessions, count and goal. Callers supply storage and time. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.PomodoroSettings = factory();
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var SETTINGS_KEY = 'focus-timer.settings';
  var CHIME_MUTED_KEY = 'focus-timer.chime-muted';
  var COUNT_KEY = 'focus-timer.daily-count';
  var SESSIONS_KEY = 'focus-timer.daily-sessions';
  var MAX_DAILY_SESSIONS = 100;
  var GOAL_KEY = 'focus-timer.daily-goal';
  var GOAL_SHOWN_KEY = 'focus-timer.goal-shown';

  function normalizeMinutes(minutes) {
    if (!Number.isFinite(minutes)) return null;
    return Math.min(90, Math.max(1, Math.round(minutes)));
  }

  function normalizeSettings(settings) {
    var focusMinutes = normalizeMinutes(settings && settings.focusMinutes);
    var breakMinutes = normalizeMinutes(settings && settings.breakMinutes);
    if (focusMinutes === null || breakMinutes === null) {
      return { focusMinutes: 25, breakMinutes: 5 };
    }
    return { focusMinutes: focusMinutes, breakMinutes: breakMinutes };
  }

  function loadSettings(storage) {
    try {
      return normalizeSettings(JSON.parse(storage.getItem(SETTINGS_KEY)));
    } catch (e) {
      return normalizeSettings(null);
    }
  }

  function saveSettings(storage, settings) {
    try {
      storage.setItem(SETTINGS_KEY, JSON.stringify(normalizeSettings(settings)));
    } catch (e) { /* storage is optional */ }
  }

  function normalizeDailyGoal(goal) {
    return Number.isInteger(goal) && goal >= 1 && goal <= 24 ? goal : null;
  }

  function loadChimeMuted(storage) {
    try {
      return storage.getItem(CHIME_MUTED_KEY) === 'true';
    } catch (e) {
      return false;
    }
  }

  function saveChimeMuted(storage, muted) {
    try {
      storage.setItem(CHIME_MUTED_KEY, String(muted));
    } catch (e) { /* storage is optional */ }
  }

  function loadDailyGoal(storage) {
    try {
      return normalizeDailyGoal(JSON.parse(storage.getItem(GOAL_KEY)));
    } catch (e) {
      return null;
    }
  }

  function saveDailyGoal(storage, goal) {
    try {
      storage.setItem(GOAL_KEY, JSON.stringify(normalizeDailyGoal(goal)));
    } catch (e) { /* storage is optional */ }
  }

  function localDateKey(now) {
    var date = new Date(now);
    if (!Number.isFinite(date.getTime())) return null;
    return [date.getFullYear(), date.getMonth() + 1, date.getDate()].join('-');
  }

  function readCount(storage, date) {
    var entry;
    // Corrupt JSON is equivalent to a missing entry, including on the next write.
    var saved = storage.getItem(COUNT_KEY);
    try {
      entry = JSON.parse(saved);
    } catch (e) {
      return 0;
    }
    if (!entry || entry.date !== date || !Number.isSafeInteger(entry.count) || entry.count < 0) {
      return 0;
    }
    return entry.count;
  }

  function getTodayCount(storage, now) {
    try {
      var date = localDateKey(now);
      return date === null ? 0 : readCount(storage, date);
    } catch (e) {
      return 0;
    }
  }

  function readSessions(storage, date) {
    var saved = storage.getItem(SESSIONS_KEY);
    var entry;
    try {
      entry = JSON.parse(saved);
    } catch (e) {
      return [];
    }
    if (!entry || entry.date !== date || !Array.isArray(entry.sessions)) return [];
    if (!entry.sessions.every(function (endedAt) {
      return Number.isSafeInteger(endedAt) && localDateKey(endedAt) === date;
    })) return [];
    return entry.sessions;
  }

  function recentSessions(sessions) {
    return sessions.sort(function (a, b) { return b - a; }).slice(0, MAX_DAILY_SESSIONS);
  }

  function getTodaySessions(storage, now) {
    try {
      var date = localDateKey(now);
      return date === null ? [] : recentSessions(readSessions(storage, date));
    } catch (e) {
      return [];
    }
  }

  function recordFocusComplete(storage, now) {
    var endedAt, date, count;
    try {
      endedAt = new Date(now).getTime();
      date = localDateKey(endedAt);
      if (date === null) return 0;
      count = Math.min(Number.MAX_SAFE_INTEGER, readCount(storage, date) + 1);
      storage.setItem(COUNT_KEY, JSON.stringify({ date: date, count: count }));
    } catch (e) {
      return 0;
    }
    try {
      var sessions = readSessions(storage, date);
      sessions.push(endedAt);
      storage.setItem(SESSIONS_KEY, JSON.stringify({ date: date, sessions: recentSessions(sessions) }));
    } catch (e) { /* session history is optional */ }
    return count;
  }

  function hasShownGoalToday(storage, now) {
    try {
      var date = localDateKey(now);
      return date !== null && storage.getItem(GOAL_SHOWN_KEY) === date;
    } catch (e) {
      return false;
    }
  }

  function recordGoalShown(storage, now) {
    try {
      var date = localDateKey(now);
      if (date !== null) storage.setItem(GOAL_SHOWN_KEY, date);
    } catch (e) { /* storage is optional */ }
  }

  function clearDailyEntry(storage, key, emptyEntry) {
    try {
      var saved = storage.getItem(key);
      var entry;
      try {
        entry = JSON.parse(saved);
      } catch (e) { /* corrupt JSON is equivalent to a missing entry */ }
      if (entry && typeof entry.date === 'string' && entry.date !== emptyEntry.date) return;
      storage.setItem(key, JSON.stringify(emptyEntry));
    } catch (e) { /* storage is optional */ }
  }

  function clearToday(storage, now) {
    var date;
    try {
      date = localDateKey(now);
    } catch (e) {
      return;
    }
    if (date === null) return;

    clearDailyEntry(storage, COUNT_KEY, { date: date, count: 0 });
    clearDailyEntry(storage, SESSIONS_KEY, { date: date, sessions: [] });
    try {
      if (storage.getItem(GOAL_SHOWN_KEY) === date) storage.setItem(GOAL_SHOWN_KEY, '');
    } catch (e) { /* storage is optional */ }
  }

  return {
    normalizeMinutes: normalizeMinutes,
    loadSettings: loadSettings,
    saveSettings: saveSettings,
    loadChimeMuted: loadChimeMuted,
    saveChimeMuted: saveChimeMuted,
    loadDailyGoal: loadDailyGoal,
    saveDailyGoal: saveDailyGoal,
    getTodayCount: getTodayCount,
    getTodaySessions: getTodaySessions,
    recordFocusComplete: recordFocusComplete,
    hasShownGoalToday: hasShownGoalToday,
    recordGoalShown: recordGoalShown,
    clearToday: clearToday
  };
});
