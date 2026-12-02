/*
 * Digital Tug of War: wires the rope, your team, who's online and the stage together.
 */
(function () {
  'use strict';

  // This account is playing on another device, so this page shows the lock screen instead of
  // the game and nothing starts (see js/device-lock.js).
  const deviceLock = window.TugDeviceLock;
  if (deviceLock && deviceLock.locked) return;

  const core = window.TugCore;
  const account = window.RetracAccount;
  const rope = window.TugRope;
  const teams = window.TugTeam;
  const presence = window.TugPresence;
  const stage = window.TugStage;
  const signIn = window.TugSignIn;
  const overrides = window.TugOverrides;
  const bots = window.TugBots;

  const $ = (id) => document.getElementById(id);
  const el = {
    connection: $('connection'),
    connectionLabel: $('connectionLabel'),
    accountButton: $('accountButton'),
    accountKicker: $('accountKicker'),
    accountLabel: $('accountLabel'),
    pct: { red: $('redPct'), blue: $('bluePct') },
    bar: $('bar'),
    barRed: $('barRed'),
    scoreStatus: $('scoreStatus'),
    round: $('roundLabel'),
    tally: $('tally'),
    reset: $('resetLabel'),
    arena: $('arena'),
    halves: { red: $('halfRed'), blue: $('halfBlue') },
    dockJoin: $('dockJoin'),
    dockPlay: $('dockPlay'),
    dockTeam: $('dockTeam'),
    dockCount: $('dockCount'),
    dockMega: $('dockMega'),
    saveNote: $('saveNote'),
    celebrate: $('celebrate'),
    toasts: $('toasts'),
    autoClick: $('autoClick'),
    autoClickContinue: $('autoClickContinue'),
  };

  const TEAM_NAMES = { red: 'Team Red', blue: 'Team Blue' };
  const MINE_PREFIX = 'tugofwar:mine:';
  let myTeam = null;
  let roundKey = null;
  let currentWeek = null;
  let last = null; // The previous rope snapshot, to spot pulls from everyone else.
  let mineNow = { pulls: 0, units: 0 }; // This page's pulls this round.
  let mineBefore = { pulls: 0, units: 0 }; // Earlier visits' pulls this round, from this browser.
  let lastOwnMega = 0;

  // ---------- Formatting ----------

  function percent(value) {
    return value.toFixed(1) + '%';
  }

  function plural(count, one, many) {
    return count.toLocaleString() + ' ' + (count === 1 ? one : many);
  }

  function untilReset(endsAt) {
    const minutes = Math.max(0, Math.ceil((endsAt - Date.now()) / 60000));
    const days = Math.floor(minutes / 1440);
    const hours = Math.floor((minutes % 1440) / 60);
    if (days) return days + 'd ' + hours + 'h';
    if (hours) return hours + 'h ' + (minutes % 60) + 'm';
    return Math.max(1, minutes) + 'm';
  }

  // ---------- Toasts ----------

  // kind colors the dot: 'red' or 'blue' for a team, 'success' or 'warning' for live updates.
  // A key replaces the toast already showing with that key instead of stacking another.
  function toast(text, kind, options) {
    const { duration = 4000, key = '' } = options || {};
    if (document.visibilityState !== 'visible') return;
    if (key) el.toasts.querySelectorAll('[data-key="' + key + '"]').forEach((node) => node.remove());
    while (el.toasts.children.length >= 3) el.toasts.firstElementChild.remove();
    const item = document.createElement('div');
    item.className = 'toast' + (kind ? ' toast--' + kind : '');
    if (key) item.dataset.key = key;
    item.textContent = text;
    el.toasts.append(item);
    setTimeout(() => item.classList.add('toast--leaving'), duration - 400);
    setTimeout(() => item.remove(), duration);
  }

  // For live updates (js/live-update.js) and the Check for Updates button (js/updates.js).
  window.TugToasts = {
    show({ text, icon, duration, key } = {}) {
      // A restart for the one-device check is meant to go unnoticed. Failures still show.
      if (key === 'live-update' && icon === 'success' && deviceLock && deviceLock.takeQuiet()) return;
      toast(String(text || ''), icon === 'success' || icon === 'warning' ? icon : '', {
        duration: Math.max(1000, Number(duration) || 4000),
        key: /^[\w-]+$/.test(key || '') ? key : '',
      });
    },
  };

  // ---------- Your pulls this round ----------

  function loadMine(key) {
    try {
      const value = JSON.parse(localStorage.getItem(MINE_PREFIX + key));
      if (value && Number.isSafeInteger(value.pulls) && Number.isSafeInteger(value.units)) {
        return { pulls: Math.max(0, value.pulls), units: Math.max(0, value.units) };
      }
    } catch (error) { /* Start from nothing. */ }
    return { pulls: 0, units: 0 };
  }

  function saveMine() {
    if (!roundKey) return;
    try {
      for (let i = localStorage.length - 1; i >= 0; i--) {
        const key = localStorage.key(i);
        if (key && key.startsWith(MINE_PREFIX) && key !== MINE_PREFIX + roundKey) localStorage.removeItem(key);
      }
      localStorage.setItem(MINE_PREFIX + roundKey, JSON.stringify({
        pulls: mineBefore.pulls + mineNow.pulls,
        units: mineBefore.units + mineNow.units,
      }));
    } catch (error) { /* Only a nicety. */ }
  }

  // ---------- The scoreboard ----------

  // The percentages are <number-flow> elements (js/vendor/number-flow.js), which roll each
  // digit to its new value. If that file didn't load they're plain text instead.
  const flows = core.TEAMS.every((team) => typeof el.pct[team].update === 'function');
  if (flows) {
    core.TEAMS.forEach((team) => {
      const flow = el.pct[team];
      flow.format = { minimumFractionDigits: 1, maximumFractionDigits: 1 };
      flow.numberSuffix = '%';
      flow.update(50);
    });
  }

  function showPercent(team, value) {
    const node = el.pct[team];
    node.setAttribute('aria-label', (team === 'red' ? 'Red ' : 'Blue ') + percent(value));
    if (!flows) node.textContent = percent(value);
    else if (node.value !== value) node.update(value);
  }

  function showTally(won) {
    if (!won.red && !won.blue) {
      el.tally.textContent = 'No wins yet';
      el.tally.title = 'No wins yet this week';
      return;
    }
    const count = (team) => {
      const node = document.createElement('span');
      node.className = 'scoreboard__wins scoreboard__wins--' + team;
      node.textContent = won[team];
      return node;
    };
    el.tally.replaceChildren('Wins ', count('red'), '–', count('blue'));
    el.tally.title = 'Wins this week: Red ' + won.red + ', Blue ' + won.blue;
  }

  function renderRope(snap) {
    const red = snap.redPercent;
    // Rounded once, so the two sides always add up to exactly 100%.
    const shown = Math.round(red * 10) / 10;
    showPercent('red', shown);
    showPercent('blue', Math.round((100 - shown) * 10) / 10);
    el.barRed.style.width = red + '%';
    el.bar.setAttribute('aria-valuenow', red.toFixed(1));
    el.bar.setAttribute('aria-valuetext', 'Red ' + percent(shown) + ', Blue ' + percent(100 - shown));
    stage.setPosition(red);

    if (snap.status === 'loading' || snap.round === null) {
      el.scoreStatus.textContent = 'Finding the rope…';
    } else if (snap.status === 'offline') {
      el.scoreStatus.textContent = 'Can’t reach the rope right now. Trying again…';
    } else if (!snap.toWin) {
      el.scoreStatus.textContent = 'Dead even. Every pull counts.';
    } else {
      el.scoreStatus.textContent = TEAM_NAMES[snap.toWin.team] + ' is ahead · '
        + core.formatUnits(snap.toWin.units) + ' to go';
    }
    el.scoreStatus.dataset.team = snap.toWin ? snap.toWin.team : '';

    el.round.textContent = snap.round === null ? 'Round …' : 'Round ' + (snap.round + 1);
    const won = { red: 0, blue: 0 };
    snap.wins.forEach((team) => {
      if (team) won[team]++;
    });
    showTally(won);
    el.reset.textContent = 'Resets in ' + untilReset(snap.endsAt);

    el.connection.dataset.state = snap.status;
    el.connectionLabel.textContent = snap.status === 'live' ? 'Live'
      : snap.status === 'offline' ? 'Reconnecting…' : 'Connecting…';

    // Pulls from everyone else make their side heave too, and mega pulls get a shout.
    if (last && last.key === snap.key) {
      const theirs = (kind) => (snap.confirmed[kind] - last.confirmed[kind]) - (snap.counted[kind] - last.counted[kind]);
      core.TEAMS.forEach((team) => {
        const megas = theirs(team + 'mega');
        // A poll can see your own mega pull just before its answer arrives. Don't announce that.
        const maybeMine = team === myTeam && performance.now() - lastOwnMega < 4000;
        if (megas > 0 && !maybeMine) {
          stage.tug(team, true);
          toast((megas > 1 ? megas + ' mega pulls' : 'Mega pull') + ' for ' + TEAM_NAMES[team] + '!', team);
        } else if (theirs(team) > 0 || megas > 0) stage.tug(team);
      });
    }
    if (myTeam && snap.key === roundKey) {
      const units = snap.mineUnits[myTeam];
      const changed = mineNow.units !== units;
      mineNow = { pulls: snap.mine[myTeam], units };
      const pulls = mineBefore.pulls + mineNow.pulls;
      el.dockCount.textContent = pulls
        ? 'You’ve pulled ' + plural(pulls, 'time', 'times') + ' and moved the rope '
          + core.formatUnits(mineBefore.units + mineNow.units) + ' this round.'
        : '';
      if (changed) saveMine();
    }
    last = snap;
  }

  // ---------- Teams and people ----------

  function renderTeam(state) {
    const joined = Boolean(state.team);
    document.body.dataset.team = state.team || '';
    el.arena.classList.toggle('is-joined', joined);
    core.TEAMS.forEach((team) => {
      const half = el.halves[team];
      const mine = state.team === team;
      half.classList.toggle('half--mine', mine);
      half.classList.toggle('half--theirs', joined && !mine);
      half.setAttribute('aria-label', mine ? 'Pull for ' + TEAM_NAMES[team] : TEAM_NAMES[team]);
      half.tabIndex = mine ? 0 : -1;
      half.setAttribute('aria-disabled', mine ? 'false' : 'true');
    });
    el.dockJoin.hidden = joined || !state.key;
    el.dockPlay.hidden = !joined;
    if (joined) {
      el.dockTeam.textContent = 'You’re on ' + TEAM_NAMES[state.team];
      el.dockTeam.dataset.team = state.team;
    }

    const note = el.saveNote;
    note.replaceChildren();
    if (!state.key) return;
    if (state.cloud === 'off') {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'link-button';
      button.textContent = 'Sign in';
      button.addEventListener('click', () => openSignIn(button));
      note.append(joined ? 'Your team is saved in this browser. ' : 'Your team will be saved in this browser. ',
        button, ' to keep it on every device and put your name on the rope.');
    } else if (state.cloud === 'syncing') {
      note.append('Syncing your team with your retrac.space account…');
    } else if (state.cloud === 'saved') {
      note.append(joined ? 'Your team is saved to your retrac.space account.'
        : 'Your team will be saved to your retrac.space account.');
    } else {
      note.append('Saved in this browser. Couldn’t reach your retrac.space cloud save, trying again soon.');
    }
  }

  function byName(a, b) {
    if (a.anonymous !== b.anonymous) return a.anonymous ? 1 : -1;
    return a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });
  }

  function selfName() {
    const known = presence.get().self;
    if (known) return known;
    const state = account.getState();
    return state.status === 'authenticated' ? state.username : null;
  }

  function renderPeople() {
    const state = presence.get();
    const name = selfName();
    const lists = { red: state.red.slice(), blue: state.blue.slice() };
    core.TEAMS.forEach((team) => {
      let list = lists[team];
      let me = null;
      if (team === myTeam) {
        const index = name ? list.findIndex((person) => person.name.toLowerCase() === name.toLowerCase()) : -1;
        if (index >= 0) me = list.splice(index, 1)[0];
        me = {
          name: name || 'You',
          anonymous: me ? me.anonymous : account.getState().status !== 'authenticated',
          status: document.visibilityState === 'visible' ? 'online' : (me ? me.status : 'online'),
          self: true,
        };
      }
      list = list.sort(byName);
      if (me) list.unshift(me);
      lists[team] = list;
    });
    stage.setPeople(lists);
    core.TEAMS.forEach((team) => {
      el.pct[team].title = TEAM_NAMES[team] + ': ' + plural(lists[team].length, 'on the rope', 'on the rope');
    });
  }

  // Tells you when someone grabs the rope or lets go. The first list is just a starting point.
  let known = null;
  function announce(state) {
    if (state.status !== 'online') return;
    const me = (selfName() || '').toLowerCase();
    const next = new Map();
    core.TEAMS.forEach((team) => state[team].forEach((person) => {
      const key = team + ':' + person.name.toLowerCase();
      if (person.name.toLowerCase() !== me && !next.has(key)) next.set(key, { team, name: person.name });
    }));
    if (known) {
      let shown = 0;
      next.forEach((person, key) => {
        if (!known.has(key) && shown++ < 3) toast(person.name + ' joined ' + TEAM_NAMES[person.team] + '!', person.team);
      });
      known.forEach((person, key) => {
        if (!next.has(key) && shown++ < 3) toast(person.name + ' let go of the rope.', person.team);
      });
    }
    known = next;
  }

  // ---------- Pulling ----------

  // Where a pull happened, so its strength can pop up there. Keys use the middle of your side.
  function pointFor(clientX, clientY) {
    if (clientX !== undefined) return { x: clientX, y: clientY };
    const box = el.halves[myTeam].getBoundingClientRect();
    return { x: box.left + box.width / 2, y: box.top + box.height * 0.3 };
  }

  function strain() {
    const half = el.halves[myTeam];
    half.classList.remove('is-straining');
    void half.offsetWidth;
    half.classList.add('is-straining');
  }

  function pull(point) {
    if (!myTeam) return;
    if (!rope.pull(myTeam, point)) {
      strain();
      return;
    }
    stage.tug(myTeam);
  }

  // ---------- Mega pulls ----------

  // Every press is an ordinary pull. Keep holding and a ring fills up; when it's full, that's
  // a mega pull. Then it needs a while to recharge (see core.MEGA_COOLDOWN_MS).
  const CHARGE_SHOW_MS = 220; // Quick clicks never flash the ring.
  let charge = null; // { source, start, point, team, frame }

  function stopCharge() {
    if (!charge) return;
    cancelAnimationFrame(charge.frame);
    charge = null;
    stage.charge(null);
  }

  function stepCharge() {
    if (!charge) return;
    if (charge.team !== myTeam) {
      stopCharge();
      return;
    }
    const now = performance.now();
    // Holding through the cooldown is fine: charging starts once it's over.
    if (!rope.megaReady()) charge.start = now;
    const held = now - charge.start;
    if (held >= core.MEGA_HOLD_MS) {
      const { team, point } = charge;
      stopCharge();
      if (rope.megaPull(team, point)) {
        lastOwnMega = performance.now();
        stage.tug(team, true);
        renderMega();
      }
      return;
    }
    stage.charge(held >= CHARGE_SHOW_MS ? charge.point : null,
      (held - CHARGE_SHOW_MS) / (core.MEGA_HOLD_MS - CHARGE_SHOW_MS), charge.team);
    charge.frame = requestAnimationFrame(stepCharge);
  }

  // ---------- Auto clickers ----------

  // Presses that come too fast, or too evenly, to be by hand (see core.looksAutomated), or
  // that a script made up, put up a popup that stops pulling. Its Continue button waits a few
  // seconds, so an auto clicker left running over it can't just click it away.
  const AUTO_CLICK_WAIT_S = 3;
  let pressTimes = [];
  let autoClickOpen = false;
  let autoClickTimer = null;

  // Notes a press. Returns false if it's an auto clicker's, and then shows the popup.
  function checkPress(trusted) {
    if (autoClickOpen) return false;
    pressTimes.push(performance.now());
    if (pressTimes.length > core.AUTO_CLICK.KEEP) pressTimes = pressTimes.slice(-core.AUTO_CLICK.KEEP);
    if (trusted && !core.looksAutomated(pressTimes)) return true;
    showAutoClick();
    return false;
  }

  function showAutoClick() {
    if (!el.autoClick || autoClickOpen) return;
    autoClickOpen = true;
    stopCharge();
    pressTimes = [];
    document.documentElement.dataset.autoClick = 'open';
    el.autoClick.hidden = false;
    el.autoClick.focus({ preventScroll: true });
    const button = el.autoClickContinue;
    let left = AUTO_CLICK_WAIT_S;
    button.disabled = true;
    button.textContent = 'Continue (' + left + ')';
    clearInterval(autoClickTimer);
    autoClickTimer = setInterval(() => {
      left -= 1;
      if (left > 0) {
        button.textContent = 'Continue (' + left + ')';
        return;
      }
      clearInterval(autoClickTimer);
      button.disabled = false;
      button.textContent = 'Continue';
      button.focus({ preventScroll: true });
    }, 1000);
  }

  function hideAutoClick() {
    clearInterval(autoClickTimer);
    autoClickOpen = false;
    pressTimes = [];
    delete document.documentElement.dataset.autoClick;
    el.autoClick.hidden = true;
  }

  if (el.autoClickContinue) {
    el.autoClickContinue.addEventListener('click', () => {
      if (!el.autoClickContinue.disabled) hideAutoClick();
    });
  }

  function press(source, clientX, clientY, trusted) {
    if (!myTeam || !checkPress(trusted)) return;
    stopCharge();
    const point = pointFor(clientX, clientY);
    pull(point);
    charge = { source, start: performance.now(), point, team: myTeam, frame: 0 };
    charge.frame = requestAnimationFrame(stepCharge);
  }

  function release(source) {
    if (charge && charge.source === source) stopCharge();
  }

  function renderMega() {
    if (!myTeam) return;
    const wait = Math.ceil((rope.snapshot().megaReadyAt - Date.now()) / 1000);
    el.dockMega.dataset.ready = wait > 0 ? 'false' : 'true';
    el.dockMega.textContent = wait > 0
      ? 'Mega pull recharging · ' + wait + 's'
      : 'Hold for a mega pull (0.50–1.00%)';
  }
  setInterval(renderMega, 500);

  // Your own pulls pop up with how strong they turned out to be.
  rope.on('pulled', (event) => {
    if (!event.meta) return;
    stage.floater(event.team, event.meta.x, event.meta.y, '+' + core.formatUnits(event.units), event.mega);
  });

  // ---------- Being given a team ----------

  // Nobody chooses a side: once we know you don't already have one this round, you take the
  // next ticket and it decides (see core.teamForTicket). If the ticket can't be had, a coin
  // flip does instead, so nobody is left standing on the sidelines.
  let assigning = null;
  async function maybeAssign() {
    const state = teams.get();
    const snap = rope.snapshot();
    if (state.team || !state.settled || snap.key !== state.key || assigning === state.key) return;
    const key = state.key;
    assigning = key;
    let team;
    try {
      const ticket = await rope.ticket();
      if (ticket.key !== key) return;
      team = ticket.team;
    } catch (error) {
      team = Math.random() < 0.5 ? 'red' : 'blue';
    } finally {
      if (assigning === key) assigning = null;
    }
    if (teams.assign(key, team)) toast('You’re on ' + TEAM_NAMES[team] + '! Tap your side to pull.', team);
  }

  core.TEAMS.forEach((team) => {
    const half = el.halves[team];
    half.addEventListener('pointerdown', (event) => {
      if (!event.isPrimary || event.button !== 0 || myTeam !== team) return;
      event.preventDefault(); // No text selection or focus flash while clicking fast.
      // Keep hearing about this pointer even if it slides off the half while charging.
      try {
        half.setPointerCapture(event.pointerId);
      } catch (error) { /* Not essential. */ }
      press('pointer', event.clientX, event.clientY, event.isTrusted);
    });
    half.addEventListener('contextmenu', (event) => {
      // A long press on a phone shouldn't open a menu in the middle of a charge.
      if (myTeam === team) event.preventDefault();
    });
  });
  document.addEventListener('pointerup', () => release('pointer'));
  document.addEventListener('pointercancel', () => release('pointer'));

  // Space or Enter pulls from anywhere, as long as it isn't pressing a button. Holding it
  // charges a mega pull.
  document.addEventListener('keydown', (event) => {
    if (event.key !== ' ' && event.key !== 'Enter') return;
    if (!myTeam || event.altKey || event.ctrlKey || event.metaKey) return;
    if (autoClickOpen || signIn.isOpen() || event.target.closest('button, a, input, textarea, select, dialog')) return;
    event.preventDefault();
    if (!event.repeat) press('key:' + event.key, undefined, undefined, event.isTrusted);
  });
  document.addEventListener('keyup', (event) => release('key:' + event.key));
  window.addEventListener('blur', stopCharge);

  // ---------- Wins ----------

  let celebrateTimer = null;
  function celebrate(win) {
    clearTimeout(celebrateTimer);
    const box = el.celebrate;
    box.dataset.team = win.team;
    box.querySelector('.celebrate__kicker').textContent = 'Round ' + (win.round + 1);
    box.querySelector('.celebrate__title').textContent = TEAM_NAMES[win.team] + ' wins!';
    const mine = myTeam === win.team ? 'Your team did it. ' : myTeam ? 'So close. ' : '';
    box.querySelector('.celebrate__text').textContent = mine
      + 'The rope resets now, with new teams for round ' + (win.round + 2) + '.';
    const confetti = box.querySelector('.celebrate__confetti');
    confetti.replaceChildren();
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    for (let i = 0; i < (reduced ? 0 : 48); i++) {
      const bit = document.createElement('i');
      bit.style.left = (Math.random() * 100) + '%';
      bit.style.setProperty('--delay', (Math.random() * 0.6).toFixed(2) + 's');
      bit.style.setProperty('--spin', (Math.random() * 720 - 360).toFixed(0) + 'deg');
      bit.style.setProperty('--fall', (2.2 + Math.random() * 1.6).toFixed(2) + 's');
      bit.className = Math.random() < 0.7 ? 'bit--team' : 'bit--gold';
      confetti.append(bit);
    }
    box.hidden = false;
    celebrateTimer = setTimeout(() => {
      box.hidden = true;
    }, 6500);
  }
  el.celebrate.addEventListener('click', () => {
    el.celebrate.hidden = true;
  });

  // ---------- Account ----------

  function openSignIn(trigger) {
    const state = account.getState();
    signIn.open({ trigger, stage: state.status === 'incomplete' || state.status === 'action' ? state.status : 'confirm' });
  }

  // The scoreboard's right side: your username, or a nudge to sign in and choose one.
  function renderAccount(state) {
    const button = el.accountButton;
    const [kicker, label, title] = state.status === 'authenticated'
      ? ['Playing as', state.username, 'Signed in with retrac.space. Opens your account.']
      : state.status === 'action' ? ['Your account', 'Needs attention', '']
        : state.status === 'incomplete' ? ['Almost there', 'Finish your account', '']
          : state.status === 'unknown' ? ['Account', 'Checking…', '']
            : ['Choose a username', 'Sign in', 'Sign in to put your username on your stick figure'];
    el.accountKicker.textContent = kicker;
    el.accountLabel.textContent = label;
    button.title = title;
    button.dataset.state = state.status === 'authenticated' ? 'signed-in'
      : state.status === 'unknown' ? 'unknown' : 'guest';
    button.disabled = state.status === 'unknown';
  }

  el.accountButton.addEventListener('click', () => {
    if (account.getState().status === 'authenticated') window.open('https://accounts.retrac.space', '_blank', 'noopener');
    else openSignIn(el.accountButton);
  });

  // ---------- Wiring ----------

  rope.on('round', (snap) => {
    if (currentWeek && snap.week !== currentWeek) toast('A new week, a fresh rope, new teams!');
    currentWeek = snap.week;
    roundKey = snap.key;
    mineNow = { pulls: 0, units: 0 };
    mineBefore = loadMine(snap.key);
    stopCharge();
    last = null;
    known = null; // Everyone lets go between rounds. That's not news.
    teams.setRound(snap.key);
  });
  rope.on('change', (snap) => {
    renderRope(snap);
    maybeAssign();
  });
  rope.on('win', celebrate);

  let shownTeam = { key: null, team: null };
  teams.subscribe((state) => {
    // A team override (overrides.yml) can move you mid-round. That happens quietly: the page
    // never says a team was overridden.
    if (state.key && state.key === shownTeam.key && shownTeam.team && state.team !== shownTeam.team) stopCharge();
    shownTeam = { key: state.key, team: state.team };
    myTeam = state.team;
    presence.setTeam(state.team);
    renderTeam(state);
    renderPeople();
    if (last && myTeam) renderRope(rope.snapshot());
    renderMega();
    maybeAssign();
  });

  presence.subscribe((state) => {
    announce(state);
    renderPeople();
  });

  account.subscribe((state) => {
    renderAccount(state);
    renderPeople();
  });

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') renderPeople();
    else stopCharge();
  });
  setInterval(() => {
    el.reset.textContent = 'Resets in ' + untilReset(core.weekEnd(Date.now()));
  }, 30000);

  renderAccount(account.getState());
  renderTeam(teams.get());
  renderRope(rope.snapshot());
  renderPeople();
  account.check();
  overrides.start();
  rope.start();
  presence.start();
  bots.start();
})();
