/*
 * Stand-ins: when one side has active players and the other side has nobody active (nobody
 * at all, or only idle people), the other side gets pulled by stand-ins. Nothing on the page
 * says so. Each one is an ordinary anonymous visitor on that side's presence site (so it gets
 * an animal name like everyone else) and pulls the real counters, so every player sees the
 * same rope. Idle people don't count on either side: they're still shown, but they aren't
 * pulling. The rules for how hard stand-ins pull are in core.js (BOT, botCrewSize, botPace).
 *
 *   - Who hosts: one tab runs the whole crew. It's the visible, active tab of the player who
 *     comes first by name among the side's online players. Other tabs just see the stand-ins
 *     as people on the other side, so they never start a crew of their own.
 *   - When: 2.2 to 3 seconds after the other side is found empty. More stand-ins join a few
 *     seconds apart as more players arrive (about one for every two players, up to three).
 *   - Leaving: they let go as soon as a real player is active on their side, when the round
 *     ends, or when the host goes idle (tab hidden, or no input and no pulls from their side
 *     for a minute). If another player on that side is still active, their tab takes over,
 *     with the same 2.2 to 3 second wait.
 */
(function () {
  'use strict';

  const core = window.TugCore;
  const rope = window.TugRope;
  const teams = window.TugTeam;
  const presence = window.TugPresence;

  const API = 'https://space-api.retrac-space.workers.dev/v1/presence';
  const SITE_PREFIX = 'tugofwar-';
  const HOST_KEY = 'tugofwar:bot-host';
  const CHECK_MS = 1000;
  const SPAWN_DELAY_MS = [2200, 3000];
  const NEXT_BOT_DELAY_MS = [1500, 4000];
  const FIRST_PULL_DELAY_MS = [300, 900];
  const HEARTBEAT_MS = 25000;
  const IDLE_AFTER_MS = 60000;
  const STRANGER_GRACE_MS = 6000; // Someone else has to stay this long before the crew lets go.
  const BACKOFF_MS = [5000, 15000]; // After letting go for a stranger, before trying again.
  const RATE_WINDOW_MS = 6000;
  const HOST_STALE_MS = 5000;
  const REQUEST_TIMEOUT_MS = 8000;

  const between = ([min, max]) => min + Math.random() * (max - min);

  function uuid() {
    if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
    const bytes = crypto.getRandomValues(new Uint8Array(16));
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
    return hex.slice(0, 8) + '-' + hex.slice(8, 12) + '-' + hex.slice(12, 16) + '-'
      + hex.slice(16, 20) + '-' + hex.slice(20);
  }
  const tabId = uuid();

  // { team, key, bots: [{ visitorId, name, megaAt }], departed, nextJoinAt, pullTimer, heartbeatTimer }
  let crew = null;
  let spawnTimer = null;
  let spawning = false;
  let strangerSince = 0;
  let backoffUntil = 0;
  let lastInput = Date.now();
  let samples = []; // { at, key, count }: the players' side's ordinary pulls, for their pace.

  async function send(url, options) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    try {
      const response = await fetch(url, { cache: 'no-store', credentials: 'omit', signal: controller.signal, ...options });
      if (!response.ok) throw new Error('Presence request failed: ' + response.status);
      return await response.json();
    } finally {
      clearTimeout(timeout);
    }
  }

  // ---------- One tab per browser ----------

  function hostElsewhere() {
    try {
      const stamp = JSON.parse(localStorage.getItem(HOST_KEY));
      return Boolean(stamp && stamp.tab !== tabId && Date.now() - stamp.at < HOST_STALE_MS);
    } catch (error) {
      return false;
    }
  }

  function stampHost() {
    try {
      localStorage.setItem(HOST_KEY, JSON.stringify({ tab: tabId, at: Date.now() }));
    } catch (error) { /* Each tab decides for itself, then. */ }
  }

  function releaseHost() {
    try {
      const stamp = JSON.parse(localStorage.getItem(HOST_KEY));
      if (stamp && stamp.tab === tabId) localStorage.removeItem(HOST_KEY);
    } catch (error) { /* Goes stale on its own. */ }
  }

  // ---------- Presence for each stand-in ----------

  function heartbeat(team, bot) {
    return send(API + '/heartbeat/' + SITE_PREFIX + team, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ visitorId: bot.visitorId, status: 'online' }),
    }).then((response) => {
      if (response && typeof response.displayName === 'string') bot.name = response.displayName.trim();
    }).catch(() => { /* The next heartbeat tries again. */ });
  }

  function leave(team, bot) {
    fetch(API + '/leave/' + SITE_PREFIX + team, {
      method: 'POST',
      keepalive: true,
      cache: 'no-store',
      credentials: 'omit',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ visitorId: bot.visitorId }),
    }).catch(() => { /* Presence forgets it after 90 seconds anyway. */ });
  }

  function heartbeatAll() {
    if (!crew) return;
    clearTimeout(crew.heartbeatTimer);
    crew.heartbeatTimer = setTimeout(heartbeatAll, HEARTBEAT_MS);
    crew.bots.forEach((bot) => heartbeat(crew.team, bot));
  }

  // ---------- The crew ----------

  function addBot() {
    const bot = { visitorId: uuid(), name: null, megaAt: Date.now() + between(core.BOT.MEGA_EVERY_MS) };
    crew.bots.push(bot);
    crew.nextJoinAt = Date.now() + between(NEXT_BOT_DELAY_MS);
    heartbeat(crew.team, bot);
  }

  function dropBot() {
    const bot = crew.bots.pop();
    if (bot) {
      leave(crew.team, bot);
      // It can still be listed for a moment. That's not a stranger.
      if (bot.name) crew.departed.set(bot.name.toLowerCase(), Date.now());
    }
    crew.nextJoinAt = Date.now() + between(NEXT_BOT_DELAY_MS);
  }

  function dismiss(backoff) {
    cancelSpawn();
    if (backoff) backoffUntil = Date.now() + between(BACKOFF_MS);
    strangerSince = 0;
    if (!crew) return;
    const { team, bots } = crew;
    clearTimeout(crew.pullTimer);
    clearTimeout(crew.heartbeatTimer);
    crew = null;
    bots.forEach((bot) => leave(team, bot));
    releaseHost();
  }

  function cancelSpawn() {
    clearTimeout(spawnTimer);
    spawnTimer = null;
  }

  // The players' ordinary pulls a second, over the last few seconds.
  function playerRate(key) {
    const recent = samples.filter((sample) => sample.key === key);
    if (recent.length < 2) return 0;
    const first = recent[0];
    const last = recent[recent.length - 1];
    const seconds = (last.at - first.at) / 1000;
    return seconds > 0 ? Math.max(0, last.count - first.count) / seconds : 0;
  }

  function pullStep() {
    if (!crew) return;
    const snap = rope.snapshot();
    const team = crew.team;
    const players = core.otherTeam(team);
    const lead = (snap[team] - snap[players]) / core.UNITS_PER_PERCENT;
    const now = Date.now();
    crew.bots.forEach((bot) => {
      if (!bot.name || now < bot.megaAt) return;
      if (rope.pullFor(team, true)) bot.megaAt = now + between(core.BOT.MEGA_EVERY_MS) / core.botBoost(lead);
    });
    if (crew.bots.some((bot) => bot.name)) rope.pullFor(team, false);
    const rate = core.botPace(crew.bots.length, playerRate(crew.key), lead);
    let wait = (1000 / rate) * between([0.5, 1.5]);
    if (Math.random() < 0.08) wait += between([600, 1800]); // A breather now and then.
    crew.pullTimer = setTimeout(pullStep, wait);
  }

  async function spawn(key, team) {
    spawnTimer = null;
    const ready = situation();
    if (!ready || ready.key !== key || ready.botTeam !== team || !ready.leader || crew || spawning) return;
    spawning = true;
    try {
      // A fresh look, in case someone just joined that side.
      const list = await send(API + '/online/' + SITE_PREFIX + team, { method: 'GET' });
      if (!list || !Array.isArray(list.users) || list.users.some(isActive)) {
        backoffUntil = Date.now() + between(BACKOFF_MS);
        return;
      }
    } catch (error) {
      return;
    } finally {
      spawning = false;
    }
    const again = situation();
    if (!again || again.key !== key || again.botTeam !== team || crew) return;
    stampHost();
    crew = { team, key, bots: [], departed: new Map(), nextJoinAt: 0, pullTimer: null, heartbeatTimer: null };
    addBot();
    clearTimeout(crew.heartbeatTimer);
    crew.heartbeatTimer = setTimeout(heartbeatAll, HEARTBEAT_MS);
    crew.pullTimer = setTimeout(pullStep, between(FIRST_PULL_DELAY_MS));
  }

  // ---------- Deciding ----------

  // Someone on screen and focused. Idle people (tab hidden or in the background) aren't pulling,
  // so a side of only idle people counts as empty. Presence lists use "status", and a missing
  // status means online.
  function isActive(person) {
    return Boolean(person) && (person.status === undefined || person.status === 'online');
  }

  // Whether this tab may run a crew right now, and against whom. Null when it may not.
  function situation() {
    const mine = teams.get();
    const snap = rope.snapshot();
    const people = presence.get();
    const team = mine.team;
    if (!team || !mine.key || snap.status !== 'live' || snap.key !== mine.key) return null;
    // One missed read of who's online doesn't break up a crew that's already pulling.
    const listed = people.status === 'online' || (crew && people.status === 'unavailable');
    if (!listed || people.team !== team) return null;
    if (document.visibilityState !== 'visible') return null;
    if (Date.now() - lastInput > IDLE_AFTER_MS) return null;
    const self = (people.self || '').toLowerCase();
    const online = people[team].filter((person) => person.status === 'online').map((person) => person.name.toLowerCase());
    const leader = Boolean(self) && online.includes(self) && online.slice().sort()[0] === self;
    return { key: mine.key, team, botTeam: core.otherTeam(team), players: Math.max(1, online.length), leader };
  }

  function check() {
    const now = Date.now();
    const snap = rope.snapshot();
    const mine = teams.get();

    // Pulls from your side count as being active, and set the crew's pace.
    if (mine.team && snap.key) {
      const count = snap.confirmed[mine.team];
      const previous = samples[samples.length - 1];
      if (previous && previous.key === snap.key && count > previous.count) lastInput = now;
      samples.push({ at: now, key: snap.key, count });
      samples = samples.filter((sample) => now - sample.at <= RATE_WINDOW_MS);
    } else {
      samples = [];
    }

    const ready = situation();
    const people = presence.get();

    if (crew) {
      if (!ready || ready.botTeam !== crew.team || ready.key !== crew.key) {
        dismiss(false);
        return;
      }
      stampHost();
      // A real player on the crew's side: they take it from here.
      const ours = new Set(crew.bots.map((bot) => (bot.name || '').toLowerCase()));
      crew.departed.forEach((at, name) => {
        if (now - at < 15000) ours.add(name);
        else crew.departed.delete(name);
      });
      const named = crew.bots.every((bot) => bot.name);
      const strangers = people[crew.team].filter((person) => isActive(person) && !ours.has(person.name.toLowerCase()));
      if (named && strangers.length) {
        if (!strangerSince) strangerSince = now;
        else if (now - strangerSince >= STRANGER_GRACE_MS) {
          dismiss(true);
          return;
        }
      } else {
        strangerSince = 0;
      }
      const size = core.botCrewSize(ready.players);
      if (now >= crew.nextJoinAt) {
        if (crew.bots.length < size) addBot();
        else if (crew.bots.length > size) dropBot();
      }
      return;
    }

    const empty = ready && !people[ready.botTeam].some(isActive);
    if (!ready || !ready.leader || !empty || now < backoffUntil || hostElsewhere()) {
      cancelSpawn();
      return;
    }
    if (!spawnTimer && !spawning) {
      const { key, botTeam } = ready;
      spawnTimer = setTimeout(() => spawn(key, botTeam), between(SPAWN_DELAY_MS));
    }
  }

  let started = false;
  function start() {
    if (started) return;
    started = true;
    const active = () => { lastInput = Date.now(); };
    ['pointerdown', 'keydown'].forEach((type) => document.addEventListener(type, active, { capture: true, passive: true }));
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') active();
      check();
    });
    window.addEventListener('pagehide', () => dismiss(false));
    rope.on('round', () => dismiss(false));
    presence.subscribe(check);
    teams.subscribe(check);
    if (window.TugLiveUpdate) window.TugLiveUpdate.onDispose(() => dismiss(false));
    setInterval(check, CHECK_MS);
    check();
  }

  window.TugBots = { start };
})();
