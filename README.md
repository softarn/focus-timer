# Focus Timer

A simple Pomodoro timer with 25-minute focus sessions, 5-minute short breaks and 15-minute long breaks by default.
Plain HTML, CSS and JavaScript — no build step, no dependencies, no network.

## Usage

Open `index.html` directly in a browser (double-click it or use `file://`).
For an HTTP preview, run `python3 -m http.server 8000` and open `http://localhost:8000`. The project preview command uses port 8000 when `PORT` is unset or empty.

- **Start / Pause** toggles the countdown. **Reset** returns to a fresh focus countdown at the configured duration.
- The ring around the countdown empties during each phase and refills when the next phase starts or you reset.
- Press **S** or select **Skip break** during a running or paused break to start the next focus session immediately.
- Press **Space** to start or pause, **R** to reset, or the **comma key (,)** to open settings.
- Press **?** or select **Keyboard shortcuts** to open the shortcut list. Press **Escape** or select **Close** to dismiss it.
- Open **Settings** to set **Focus minutes**, **Break minutes** and **Long break (minutes)** to whole numbers from 1 to 90, then select **Save**. The browser remembers them when local storage is available. A focus or break already in progress keeps its remaining time.
- The 4th, 8th, 12th and subsequent multiples of four recorded in **Today** start a **Long break**. **Reset today** and local midnight restart the cycle.
- Set an optional **Daily goal** from 1 to 24 whole focus sessions in **Settings**. Leave the field blank to clear the goal. The browser remembers the saved goal when local storage is available.
- Enable **Auto-start next phase** in **Settings** to start each break and focus session automatically when the previous phase ends. It is off by default, and the browser remembers your saved choice when local storage is available.
- **Today** counts completed focus sessions and shows progress as **Today: 2 of 6** when you set a goal. The count resets at local midnight and is remembered across reloads when local storage is available. When a completed session first brings the count to the goal that day, the page shows **Goal reached — nice work** until you use a timer control or save settings. If notifications are enabled, the completion notification includes the message.
- Below the daily count, **Today’s session end times** shows the local end times of up to 100 completed focus sessions, newest first. The list survives reloads when local storage is available and hides when it is empty, including at local midnight.
- When a phase ends, a soft chime plays and, if you allowed it, a notification appears.
  Notification permission is requested only when you first press Start; the timer works without it.
- Screen readers hear phase changes, settings confirmations and the daily goal message. The countdown updates silently.
- The browser tab title shows the remaining time and phase once you start, including while paused. It reads **Focus Timer** before you start and after you reset.
- Light and dark themes follow your system setting.

## Files

- `timer.js` – pure timer state machine (also usable from Node)
- `settings.js` – settings, daily count and goal storage helpers
- `app.js` – page, sound and notification wiring
- `index.html`, `style.css` – page and styles

## Tests

Requires Node.js 18+:

    node --test
