/*
 * Team overrides: overrides.yml lists usernames that always play for Red or Blue (see the file
 * itself). It's read when the page starts and again every 30 seconds while the tab is visible,
 * so editing the file on main is enough to move someone. team.js does the moving.
 *
 * "Ready" means the first read has answered, or failed. A failed read keeps the last list.
 */
(function () {
  'use strict';

  const core = window.TugCore;
  const CHECK_MS = 30000;
  const REQUEST_TIMEOUT_MS = 8000;

  let teams = new Map(); // Lowercased username -> 'red' or 'blue'.
  let ready = false;
  let timer = null;
  const listeners = new Set();

  function signature(map) {
    return Array.from(map, ([name, team]) => name + '=' + team).sort().join(',');
  }

  async function check() {
    clearTimeout(timer);
    // Hidden tabs wait, and check again as soon as they're visible.
    if (ready && document.visibilityState !== 'visible') return;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    let next = null;
    try {
      // The query skips GitHub Pages' cache, so an edit shows up as soon as it's deployed.
      const url = new URL('overrides.yml', location.href);
      url.search = '?t=' + Date.now();
      const response = await fetch(url.href, { cache: 'no-store', credentials: 'omit', signal: controller.signal });
      if (response.ok) next = core.parseOverrides(await response.text());
      else if (response.status === 404) next = new Map(); // No file: nobody is overridden.
    } catch (error) {
      // Offline or slow: keep the list we have and try again next time.
    } finally {
      clearTimeout(timeout);
    }
    const changed = next !== null && signature(next) !== signature(teams);
    if (next !== null) teams = next;
    const firstAnswer = !ready;
    ready = true;
    if (changed || firstAnswer) listeners.forEach((listener) => listener());
    timer = setTimeout(check, CHECK_MS);
  }

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && ready) check();
  });

  window.TugOverrides = {
    // The team `username` must be on, or null if they're not listed.
    teamFor(username) {
      return username ? teams.get(String(username).toLowerCase()) || null : null;
    },
    isReady: () => ready,
    start: check,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
})();
