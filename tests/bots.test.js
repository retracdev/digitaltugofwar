// Runs js/bots.js against fake rope, team and presence modules, on a fake clock.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const core = require('../js/core.js');
const source = fs.readFileSync(path.join(__dirname, '../js/bots.js'), 'utf8');

function setup({ players = [{ name: 'retrac', status: 'online' }] } = {}) {
  let now = 1_000_000;
  let timers = [];
  let nextId = 1;
  const schedule = (fn, ms, every) => {
    const id = nextId++;
    timers.push({ id, at: now + Math.max(0, ms || 0), fn, every });
    return id;
  };
  const clear = (id) => { timers = timers.filter((t) => t.id !== id); };
  const FakeDate = class extends Date {
    constructor(...args) { super(...(args.length ? args : [now])); }
    static now() { return now; }
  };

  const listeners = { presence: new Set(), team: new Set(), round: new Set(), doc: {} };
  const people = { status: 'online', team: 'red', self: 'retrac', red: players, blue: [] };
  const presence = { get: () => people, subscribe: (fn) => listeners.presence.add(fn) };
  const teamState = { key: 'k', team: 'red' };
  const teams = { get: () => teamState, subscribe: (fn) => listeners.team.add(fn) };
  const pulls = [];
  const rope = {
    snapshot: () => ({ status: 'live', key: 'k', red: 0, blue: 0, confirmed: { red: 0, blue: 0 } }),
    pullFor: (team, mega) => { pulls.push({ team, mega }); return true; },
    on: (type, fn) => listeners.round.add(fn),
  };
  const online = new Map(); // visitorId -> name
  const idle = new Set(); // visitorIds of people who are idle
  let animals = 0;
  const document = {
    visibilityState: 'visible',
    addEventListener: (type, fn) => { listeners.doc[type] = fn; },
  };
  const storage = new Map();
  const window = { TugCore: core, TugRope: rope, TugTeam: teams, TugPresence: presence, addEventListener() {} };
  const context = {
    window, document, Date: FakeDate, Math, JSON, Number, String, Array, Set, Map, Boolean, Error, Promise,
    Uint8Array, console, AbortController,
    crypto: { randomUUID: () => 'id-' + nextId++ },
    localStorage: {
      getItem: (k) => (storage.has(k) ? storage.get(k) : null),
      setItem: (k, v) => storage.set(k, String(v)),
      removeItem: (k) => storage.delete(k),
    },
    setTimeout: (fn, ms) => schedule(fn, ms, 0),
    clearTimeout: clear,
    setInterval: (fn, ms) => schedule(fn, ms, ms),
    fetch: async (url, options) => {
      const body = options.body ? JSON.parse(options.body) : {};
      if (url.includes('/heartbeat/')) {
        if (!online.has(body.visitorId)) online.set(body.visitorId, 'Anonymous Bot' + ++animals);
        return { ok: true, json: async () => ({ displayName: online.get(body.visitorId) }) };
      }
      if (url.includes('/leave/')) {
        online.delete(body.visitorId);
        return { ok: true, json: async () => ({}) };
      }
      return { ok: true, json: async () => ({ count: online.size, users: listed().map((p) => ({ displayName: p.name, status: p.status })) }) };
    },
  };
  const listed = () => [...online].map(([id, name]) => ({ name, status: idle.has(id) ? 'idle' : 'online', anonymous: true }));
  vm.runInNewContext(source, context);
  const flush = () => new Promise((r) => setImmediate(r)).then(() => new Promise((r) => setImmediate(r)));
  // Moves the clock forward, running timers as they come due, and keeps "blue" in step with
  // the stand-ins the fake presence API knows about.
  async function advance(ms) {
    const end = now + ms;
    for (;;) {
      timers.sort((a, b) => a.at - b.at);
      const due = timers[0];
      if (!due || due.at > end) break;
      now = due.at;
      if (due.every) due.at += due.every; else timers.shift();
      due.fn();
      await flush();
      people.blue = listed();
    }
    now = end;
  }
  window.TugBots.start();
  return { advance, online, idle, pulls, people, document, listeners };
}

test('a stand-in joins the empty side 2.2 to 3 seconds in, and starts pulling', async () => {
  const t = setup();
  await t.advance(2100);
  assert.equal(t.online.size, 0);
  await t.advance(1200 + 1000); // Up to 3s, plus the next check and the fresh look.
  assert.equal(t.online.size, 1);
  await t.advance(5000);
  assert.ok(t.pulls.some((p) => p.team === 'blue' && !p.mega));
});

test('three players on one side get two stand-ins', async () => {
  const t = setup({ players: [
    { name: 'retrac', status: 'online' }, { name: 'zed', status: 'online' }, { name: 'yan', status: 'online' },
  ] });
  await t.advance(15000);
  assert.equal(t.online.size, 2);
});

test('idle teammates do not count toward how many stand-ins there are', async () => {
  const t = setup({ players: [
    { name: 'retrac', status: 'online' }, { name: 'jack', status: 'idle' }, { name: 'yan', status: 'idle' },
  ] });
  await t.advance(15000);
  assert.equal(t.online.size, 1);
});

test('a side with only idle people counts as empty', async () => {
  const t = setup({ players: [{ name: 'retrac', status: 'online' }, { name: 'jack', status: 'idle' }] });
  t.online.set('tortoise', 'Anonymous Tortoise');
  t.idle.add('tortoise');
  await t.advance(5000);
  assert.equal(t.online.size, 2); // The tortoise and a stand-in.
  // The tortoise comes back and starts pulling: the stand-in lets go.
  t.idle.delete('tortoise');
  await t.advance(8000);
  assert.deepEqual([...t.online.values()], ['Anonymous Tortoise']);
});

test('only the first online player by name hosts', async () => {
  const t = setup({ players: [{ name: 'aaron', status: 'online' }, { name: 'retrac', status: 'online' }] });
  await t.advance(10000);
  assert.equal(t.online.size, 0);
});

test('stand-ins let go when the host goes idle, and come back after the wait', async () => {
  const t = setup();
  await t.advance(5000);
  assert.equal(t.online.size, 1);
  t.document.visibilityState = 'hidden';
  await t.advance(1500);
  assert.equal(t.online.size, 0);
  t.document.visibilityState = 'visible';
  t.listeners.doc.visibilitychange();
  await t.advance(2000);
  assert.equal(t.online.size, 0);
  await t.advance(3000);
  assert.equal(t.online.size, 1);
});

test('no input and no pulls for a minute counts as idle', async () => {
  const t = setup();
  await t.advance(5000);
  assert.equal(t.online.size, 1);
  await t.advance(60000);
  assert.equal(t.online.size, 0);
  t.listeners.doc.pointerdown();
  await t.advance(4500);
  assert.equal(t.online.size, 1);
});

test('a real player on the stand-ins\' side sends them away', async () => {
  const t = setup();
  await t.advance(5000);
  assert.equal(t.online.size, 1);
  t.online.set('human', 'jack');
  await t.advance(8000);
  assert.deepEqual([...t.online.values()], ['jack']);
});
