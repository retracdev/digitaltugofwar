/*
 * No auto clickers.
 *
 * js/app.js watches every press (see core.looksAutomated). When presses look like an auto
 * clicker's, it calls trip(): this tab is marked in sessionStorage and the app restarts in
 * place, the same way the one-device check does (js/device-lock.js): the loading screen, then
 * the app comes back showing the "You can't use an auto clicker" screen instead of the game.
 * Its Continue button waits a few seconds, so an auto clicker left running over it can't just
 * click it away, then clears the mark and restarts again into the game.
 *
 * If a restart can't happen, the screen covers the running game in place instead.
 */
(function () {
  'use strict';

  const STATE_KEY = 'tugofwar:auto-click';
  const QUIET_KEY = 'tugofwar:quiet-refresh'; // Shared with js/device-lock.js, which mutes the toast.
  const WAIT_S = 3;

  const updater = window.TugLiveUpdate;
  const screen = document.getElementById('autoClick');
  const button = document.getElementById('autoClickContinue');
  const root = document.documentElement;

  // ---------- Saved state ----------

  function marked() {
    try {
      return sessionStorage.getItem(STATE_KEY) === '1';
    } catch (error) {
      return false;
    }
  }

  // Returns false if the mark couldn't be saved (no storage), so it wouldn't survive a restart.
  function mark(on) {
    try {
      if (on) sessionStorage.setItem(STATE_KEY, '1');
      else sessionStorage.removeItem(STATE_KEY);
      return marked() === on;
    } catch (error) {
      return false;
    }
  }

  // ---------- Restarting in place ----------

  // A Check for Updates style restart, without its toast. Resolves true if the app restarted.
  async function restart() {
    try {
      sessionStorage.setItem(QUIET_KEY, String(Date.now()));
    } catch (error) { /* Then the toast shows. Not a problem. */ }
    if (!updater || typeof updater.refresh !== 'function') return false;
    try {
      const result = await updater.refresh();
      // 'failed' still restarted: it put the version it had back, which reads the same state.
      return result === 'updated' || result === 'refreshed' || result === 'failed';
    } catch (error) {
      console.warn('Digital Tug of War: couldn’t restart for the auto clicker check.', error);
      return false;
    }
  }

  // ---------- The screen ----------

  let open = false;
  let switching = false;
  let timer = null;

  // When the game is still running underneath (the restart couldn't happen), keys mustn't
  // reach it. Default actions, like pressing the button, still work.
  function blockKeys(event) {
    if (!screen.contains(event.target)) event.stopPropagation();
  }

  function show() {
    if (!screen || open) return;
    open = true;
    root.dataset.autoClick = 'open';
    screen.hidden = false;
    screen.focus({ preventScroll: true });
    window.addEventListener('keydown', blockKeys, true);
    window.addEventListener('keyup', blockKeys, true);
    if (!button) return;
    let left = WAIT_S;
    button.disabled = true;
    button.removeAttribute('aria-busy');
    button.textContent = 'Continue (' + left + ')';
    clearInterval(timer);
    timer = setInterval(() => {
      left -= 1;
      if (left > 0) {
        button.textContent = 'Continue (' + left + ')';
        return;
      }
      clearInterval(timer);
      button.disabled = false;
      button.textContent = 'Continue';
      button.focus({ preventScroll: true });
    }, 1000);
  }

  function hide() {
    clearInterval(timer);
    open = false;
    delete root.dataset.autoClick;
    if (screen) screen.hidden = true;
    window.removeEventListener('keydown', blockKeys, true);
    window.removeEventListener('keyup', blockKeys, true);
  }

  // ---------- Tripping and carrying on ----------

  // Presses looked automated: restart into the auto clicker screen.
  async function trip() {
    if (open || switching) return;
    switching = true;
    if (mark(true) && await restart()) return; // The restarted app shows the screen.
    // The restart couldn't happen. Cover the running game in place instead.
    switching = false;
    show();
  }

  // Continue: back into the game.
  async function resume() {
    if (switching || !button || button.disabled) return;
    switching = true;
    button.disabled = true;
    button.setAttribute('aria-busy', 'true');
    mark(false);
    if (await restart()) return; // The restarted app starts the game.
    if (!lockedAtStart) {
      // The game is still running underneath. Uncover it.
      switching = false;
      hide();
      return;
    }
    location.reload(); // The game never started in this page, and only a reload can start it.
  }

  // ---------- Start ----------

  const lockedAtStart = marked();
  if (lockedAtStart) show();
  if (button) button.addEventListener('click', resume);

  window.TugAutoClick = {
    get locked() { return lockedAtStart; }, // Showing the screen from the start: no game.
    get blocked() { return open || switching; }, // No pulls now.
    trip,
  };
})();
