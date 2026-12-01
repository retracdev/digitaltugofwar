/*
 * One device at a time for signed-in players.
 *
 * Every signed-in tab that's in use (visible and focused) holds a "claim" on a presence site of
 * its own account: "tugofwar-device-<hash of the username>". A claim is a number that only goes
 * up, and the tab's presence display name carries it: "<tab>.<claim>", plus ".k" for a kick.
 * The newest claim wins. When a tab in use sees a newer claim from another tab that's also in
 * use (presence status "online"), it lets go: it restarts the app in place the same way Check
 * for Updates does, just without the toast, and comes back showing the lock screen instead of
 * the game. Its "Kick" button makes a new kick claim and restarts again into the game. A kick
 * locks out every older tab, even one that isn't in use right now, so it can't take over again
 * just by being focused.
 *
 * A tab becoming active (opened, selected or focused) claims afresh, so the latest tab you
 * picked up is the one that plays. Restarts from live updates keep the claim they had, so an
 * update never shuffles who's playing. A locked tab lets itself back in when the other tab is
 * gone entirely (closed, hidden or signed out).
 *
 * Claims are numbers from the clock, but always above every claim already seen, so a device
 * with a slow clock still wins when it should. Guests are never limited.
 */
(function () {
  'use strict';

  const API = 'https://space-api.retrac-space.workers.dev/v1/presence';
  const SITE_PREFIX = 'tugofwar-device-';
  const STATE_KEY = 'tugofwar:device';
  const QUIET_KEY = 'tugofwar:quiet-refresh';
  const QUIET_MS = 45000; // How long a quiet restart's toast stays muted.
  const CHECK_MS = 4000;
  const HEARTBEAT_MS = 20000; // Presence forgets a tab after 90 seconds without one.
  const RELEASE_CHECKS = 2; // Empty lists in a row before a locked tab lets itself back in.
  const REQUEST_TIMEOUT_MS = 8000;
  const NAME = /^([0-9a-f]{12})\.(\d{1,16})(\.k)?$/;

  const account = window.RetracAccount;
  const updater = window.TugLiveUpdate;

  // ---------- Saved state ----------

  // Kept in sessionStorage, so it survives the in-place restarts (which throw away everything
  // in this file) and belongs to this tab alone:
  //   { user, visitorId, claim, kick, locked, pending }
  function read() {
    try {
      const value = JSON.parse(sessionStorage.getItem(STATE_KEY));
      return value && typeof value === 'object' ? value : {};
    } catch (error) {
      return {};
    }
  }

  function write(value) {
    try {
      if (value) sessionStorage.setItem(STATE_KEY, JSON.stringify(value));
      else sessionStorage.removeItem(STATE_KEY);
    } catch (error) { /* Without storage a lock only lasts until the next restart. */ }
  }

  function uuid() {
    if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
    const bytes = crypto.getRandomValues(new Uint8Array(16));
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
    return hex.slice(0, 8) + '-' + hex.slice(8, 12) + '-' + hex.slice(12, 16) + '-'
      + hex.slice(16, 20) + '-' + hex.slice(20);
  }

  // A presence site name for an account. Usernames already show on the rope, so this only
  // needs to be short and stable, not secret.
  function siteFor(username) {
    const text = username.trim().toLowerCase();
    const hash = (seed) => {
      let a = 0xdeadbeef ^ seed;
      let b = 0x41c6ce57 ^ seed;
      for (let i = 0; i < text.length; i++) {
        const code = text.charCodeAt(i);
        a = Math.imul(a ^ code, 2654435761);
        b = Math.imul(b ^ code, 1597334677);
      }
      a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
      b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
      return (b >>> 0).toString(16).padStart(8, '0') + (a >>> 0).toString(16).padStart(8, '0');
    };
    return SITE_PREFIX + hash(1) + hash(2);
  }

  // A fresh page load (or reload) is a new tab as far as claims go. An in-place restart is
  // the same tab carrying on: live updates run this after the document has finished loading.
  const restarted = document.readyState === 'complete';
  const saved = read();
  const record = {
    user: typeof saved.user === 'string' ? saved.user : null,
    visitorId: restarted && typeof saved.visitorId === 'string' ? saved.visitorId : uuid(),
    claim: restarted && Number.isSafeInteger(saved.claim) ? saved.claim : 0,
    kick: restarted && saved.kick === true,
    locked: saved.locked === true,
    pending: saved.pending === 'kick' ? 'kick' : null,
  };
  const tab = record.visitorId.replace(/-/g, '').slice(0, 12);
  const save = () => write(record);
  save();

  // ---------- Presence ----------

  async function send(url, options) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    try {
      const response = await fetch(url, { cache: 'no-store', credentials: 'omit', signal: controller.signal, ...options });
      if (!response.ok) throw new Error('Device check failed: ' + response.status);
      return await response.json();
    } finally {
      clearTimeout(timeout);
    }
  }

  // Every tab on this account right now, as { tab, claim, kick, status }.
  async function list(site) {
    const body = await send(API + '/online/' + site, { method: 'GET' });
    if (!body || !Array.isArray(body.users)) throw new Error('Unexpected device list');
    const tabs = [];
    body.users.forEach((user) => {
      const match = user && typeof user.displayName === 'string' && NAME.exec(user.displayName);
      if (!match) return;
      const claim = Number(match[2]);
      if (!Number.isSafeInteger(claim)) return;
      tabs.push({ tab: match[1], claim, kick: Boolean(match[3]), status: user.status === 'idle' ? 'idle' : 'online' });
    });
    return tabs;
  }

  function beat(site, status) {
    return send(API + '/heartbeat/' + site, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        visitorId: record.visitorId,
        username: tab + '.' + record.claim + (record.kick ? '.k' : ''),
        status,
      }),
    });
  }

  function leave(site) {
    if (!site) return;
    fetch(API + '/leave/' + site, {
      method: 'POST',
      keepalive: true,
      cache: 'no-store',
      credentials: 'omit',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ visitorId: record.visitorId }),
    }).catch(() => { /* Presence forgets this tab after 90 seconds anyway. */ });
  }

  // Is other's claim newer than this tab's? Equal claims are settled by tab, so exactly one wins.
  const newer = (other) => other.claim > record.claim || (other.claim === record.claim && other.tab > tab);
  const others = (tabs) => tabs.filter((entry) => entry.tab !== tab);
  const inUse = () => document.visibilityState === 'visible' && document.hasFocus();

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
      console.warn('Digital Tug of War: couldn’t restart for the device check.', error);
      return false;
    }
  }

  // Mutes the toast after a restart this file asked for. Used by window.TugToasts.
  function takeQuiet() {
    try {
      const at = Number(sessionStorage.getItem(QUIET_KEY));
      sessionStorage.removeItem(QUIET_KEY);
      return Date.now() - at < QUIET_MS;
    } catch (error) {
      return false;
    }
  }

  // ---------- The lock screen ----------

  const screen = document.getElementById('deviceLock');
  const kickButton = document.getElementById('deviceLockKick');
  const root = document.documentElement;
  let blocking = false;

  // When the app is still running underneath (the restart couldn't happen), keys mustn't
  // reach it. Default actions, like pressing the button, still work.
  function blockKeys(event) {
    if (!screen.contains(event.target)) event.stopPropagation();
  }

  function showScreen() {
    root.dataset.deviceLock = 'locked';
    if (screen) screen.hidden = false;
    if (!blocking) {
      blocking = true;
      window.addEventListener('keydown', blockKeys, true);
      window.addEventListener('keyup', blockKeys, true);
    }
  }

  function hideScreen() {
    delete root.dataset.deviceLock;
    if (screen) screen.hidden = true;
    if (blocking) {
      blocking = false;
      window.removeEventListener('keydown', blockKeys, true);
      window.removeEventListener('keyup', blockKeys, true);
    }
  }

  // ---------- Claims ----------

  let site = null;
  let sentAt = 0;
  let sentStatus = null;
  let joined = false;
  let checking = false;
  let timer = null;
  let emptyChecks = 0;
  // A restart carries on with the claim it had, so it counts as already in use.
  let wasInUse = restarted && record.claim > 0;
  let switching = false;
  let lockedHere = record.locked; // Locked from the start: the game never started.

  async function claim(kick) {
    const tabs = await list(site);
    // A kick from another tab since this one last played means this one is out, active or not.
    if (!kick && record.claim && others(tabs).some((entry) => entry.kick && newer(entry))) {
      lockOut();
      return;
    }
    const highest = tabs.reduce((max, entry) => Math.max(max, entry.claim), 0);
    record.claim = Math.max(Date.now(), highest + 1);
    record.kick = Boolean(kick);
    save();
    await heartbeat('online');
  }

  async function heartbeat(status) {
    sentAt = Date.now();
    sentStatus = status;
    joined = true;
    await beat(site, status);
  }

  function part() {
    if (joined) leave(site);
    joined = false;
    sentStatus = null;
  }

  async function tick() {
    clearTimeout(timer);
    timer = setTimeout(tick, CHECK_MS);
    if (!site || checking || switching) return;
    checking = true;
    try {
      if (lockedHere) await lockedTick();
      else await playingTick();
    } catch (error) {
      // Presence is unreachable. Nobody is locked out over that: try again next time.
    } finally {
      checking = false;
    }
  }

  async function playingTick() {
    const active = inUse();
    const becameActive = active && !wasInUse;
    wasInUse = active;

    if (document.visibilityState !== 'visible') {
      // Hidden tabs step out entirely, and claim afresh when they're back.
      part();
      return;
    }
    if (record.pending === 'kick') {
      record.pending = null;
      save();
      await claim(true);
      return;
    }
    if (!active) {
      // On screen but not focused: idle, but still listening for kicks.
      if (record.claim && (sentStatus !== 'idle' || Date.now() - sentAt > HEARTBEAT_MS)) await heartbeat('idle');
      if (record.claim && others(await list(site)).some((entry) => entry.kick && newer(entry))) lockOut();
      return;
    }
    // Becoming active (opened, selected or focused) claims afresh: the latest tab plays.
    if (!record.claim || becameActive) {
      await claim(false);
      return;
    }
    const tabs = others(await list(site));
    if (tabs.some((entry) => newer(entry) && (entry.kick || entry.status === 'online'))) {
      lockOut();
      return;
    }
    if (sentStatus !== 'online' || Date.now() - sentAt > HEARTBEAT_MS) await heartbeat('online');
  }

  async function lockedTick() {
    if (!inUse()) {
      emptyChecks = 0;
      return;
    }
    const tabs = others(await list(site));
    emptyChecks = tabs.length ? 0 : emptyChecks + 1;
    if (emptyChecks >= RELEASE_CHECKS) letIn(false);
  }

  // This tab lost: restart into the lock screen.
  async function lockOut() {
    if (switching || lockedHere) return;
    switching = true;
    clearTimeout(timer);
    part();
    record.locked = true;
    record.pending = null;
    save();
    if (await restart()) return; // The restarted app shows the lock screen.
    // The restart couldn't happen. Lock the running game in place instead.
    lockedHere = true;
    switching = false;
    showScreen();
    tick();
  }

  // Back into the game, by a kick or because the other tab has gone.
  async function letIn(kick) {
    if (switching) return;
    switching = true;
    clearTimeout(timer);
    record.locked = false;
    record.pending = kick ? 'kick' : null;
    record.claim = 0;
    record.kick = false;
    save();
    if (kickButton) {
      kickButton.disabled = true;
      kickButton.setAttribute('aria-busy', 'true');
    }
    if (await restart()) return; // The restarted app makes the claim.
    if (!lockedAtStart) {
      // The game is still running underneath. Uncover it and claim from here.
      lockedHere = false;
      switching = false;
      hideScreen();
      if (kickButton) {
        kickButton.disabled = false;
        kickButton.removeAttribute('aria-busy');
      }
      tick();
      return;
    }
    location.reload(); // The game never started in this page, and only a reload can start it.
  }

  // Nobody else gets in the way of the account: release any lock and start over.
  function reset(user) {
    const wasLocked = lockedHere;
    part();
    site = user ? siteFor(user) : null;
    record.user = user;
    record.claim = 0;
    record.kick = false;
    record.pending = null;
    record.locked = false;
    save();
    if (wasLocked) letIn(false);
  }

  function follow(state) {
    if (state.status === 'unknown' || state.status === 'error') return; // Can't tell. Leave it be.
    const user = state.status === 'authenticated' ? state.username : null;
    if (user && record.user && user.toLowerCase() === record.user.toLowerCase()) {
      if (!site) {
        site = siteFor(user);
        tick();
      }
      return;
    }
    // Signed out, or someone else signed in: nothing from before applies.
    reset(user);
    if (site && !switching) tick();
  }

  // ---------- Start ----------

  const lockedAtStart = record.locked;
  if (lockedAtStart) showScreen();
  // Locked tabs and kicks already know whose account this is, so they needn't wait to check.
  if ((record.locked || record.pending === 'kick') && record.user) site = siteFor(record.user);

  if (kickButton) {
    kickButton.addEventListener('click', () => {
      if (!kickButton.disabled) letIn(true);
    });
  }

  ['focus', 'blur'].forEach((type) => window.addEventListener(type, () => tick()));
  document.addEventListener('visibilitychange', () => tick());
  window.addEventListener('pagehide', () => part());
  window.addEventListener('pageshow', (event) => {
    if (!event.persisted) return;
    wasInUse = false; // Back from the back/forward cache: claim afresh, like a new visit.
    tick();
  });
  window.TugDeviceLock = {
    get locked() { return lockedAtStart; },
    takeQuiet,
  };

  if (account) {
    account.subscribe(follow);
    follow(account.getState());
    if (lockedAtStart) account.check(); // The game, which normally asks, isn't starting.
  }
  tick();
})();
