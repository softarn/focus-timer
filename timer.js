/* Pomodoro timer state machine. Pure and dependency-free: no DOM, no real
 * timers. Callers pass the current time (ms) into start/pause/skipBreak/tick. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.PomodoroTimer = factory();
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var FOCUS_MS = 25 * 60 * 1000;
  var BREAK_MS = 5 * 60 * 1000;
  var LONG_BREAK_MS = 15 * 60 * 1000;

  function formatTime(ms) {
    var totalSeconds = Math.ceil(Math.max(0, ms) / 1000);
    var m = Math.floor(totalSeconds / 60);
    var s = totalSeconds % 60;
    return (m < 10 ? '0' : '') + m + ':' + (s < 10 ? '0' : '') + s;
  }

  function formatPhase(state) {
    if (state.phase === 'focus') return 'Focus';
    return state.isLongBreak ? 'Long break' : 'Break';
  }

  function formatTitle(state) {
    if (!state.hasStarted) return 'Focus Timer';
    var time = formatTime(state.remainingMs).replace(/^0/, '');
    return time + ' · ' + formatPhase(state);
  }

  function countFocusCompletions(phaseBeforeTick, switches) {
    return phaseBeforeTick === 'focus' ? Math.ceil(switches / 2) : Math.floor(switches / 2);
  }

  function createTimer(options) {
    options = options || {};
    var durations = {
      focus: options.focusMs || FOCUS_MS,
      break: options.breakMs || BREAK_MS,
      longBreak: Number.isFinite(options.longBreakMs) && options.longBreakMs > 0
        ? options.longBreakMs : LONG_BREAK_MS
    };
    var phase = 'focus';
    var isLongBreak = false;
    var autoStart = options.autoStart === undefined ? true : !!options.autoStart;
    // Keep the current phase's starting duration even if settings change.
    var phaseDuration = durations.focus;
    var remaining = phaseDuration;
    var running = false;
    var hasStarted = false;
    var lastTs = 0;

    // Advance by the time elapsed since the last timestamp. With auto-start,
    // overshoot carries into subsequent phases. Otherwise, stop at the start
    // of the next phase. The optional callback receives each focus end time
    // and duration and can return true to select a long break. onPhaseEnd
    // receives the next phase and whether it is a long break.
    // Returns the number of phase switches.
    function tick(now, onFocusComplete, onPhaseEnd) {
      if (!running) return 0;
      var elapsed = Math.max(0, now - lastTs);
      lastTs = now;
      remaining -= elapsed;
      var switches = 0;
      while (remaining <= 0) {
        isLongBreak = phase === 'focus' && !!onFocusComplete &&
          onFocusComplete(now + remaining, phaseDuration) === true;
        phase = phase === 'focus' ? 'break' : 'focus';
        phaseDuration = isLongBreak ? durations.longBreak : durations[phase];
        switches++;
        if (!autoStart) {
          remaining = phaseDuration;
          running = false;
        } else {
          remaining += phaseDuration;
        }
        if (onPhaseEnd) onPhaseEnd(phase, isLongBreak);
        if (!running) break;
      }
      return switches;
    }

    return {
      start: function (now) {
        if (running) return;
        running = true;
        hasStarted = true;
        lastTs = now;
      },
      pause: function (now) {
        if (!running) return;
        tick(now);
        running = false;
      },
      skipBreak: function (now) {
        if (phase !== 'break') return;
        phase = 'focus';
        isLongBreak = false;
        phaseDuration = durations.focus;
        remaining = phaseDuration;
        running = true;
        lastTs = now;
      },
      reset: function () {
        phase = 'focus';
        isLongBreak = false;
        phaseDuration = durations.focus;
        remaining = phaseDuration;
        running = false;
        hasStarted = false;
      },
      setDurations: function (options) {
        var focusMs = options.focusMs;
        var breakMs = options.breakMs;
        var longBreakMs = options.longBreakMs === undefined ? durations.longBreak : options.longBreakMs;
        if (!Number.isFinite(focusMs) || focusMs <= 0 ||
            !Number.isFinite(breakMs) || breakMs <= 0 ||
            !Number.isFinite(longBreakMs) || longBreakMs <= 0) return;
        durations.focus = focusMs;
        durations.break = breakMs;
        durations.longBreak = longBreakMs;
        if (!hasStarted) {
          phaseDuration = focusMs;
          remaining = phaseDuration;
        }
      },
      setAutoStart: function (enabled) {
        autoStart = !!enabled;
      },
      tick: tick,
      getState: function () {
        return {
          phase: phase,
          isLongBreak: isLongBreak,
          running: running,
          hasStarted: hasStarted,
          remainingMs: remaining,
          remainingFraction: Math.min(1, Math.max(0, remaining / phaseDuration)),
          display: formatTime(remaining)
        };
      }
    };
  }

  return {
    FOCUS_MS: FOCUS_MS,
    BREAK_MS: BREAK_MS,
    createTimer: createTimer,
    formatTime: formatTime,
    formatPhase: formatPhase,
    formatTitle: formatTitle,
    countFocusCompletions: countFocusCompletions
  };
});
