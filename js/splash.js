/*
 * The loading screen. The Digital Tug of War icon pops up with a red bar under it. The bar
 * fills to 30% as the page's files load (fonts, images, stylesheets and scripts), then runs
 * on to 100% over a random 0.4 to 1 second. At 100% the screen fades away, the game rises
 * in, and anything waiting on whenDone() (the welcome pill, the signed-in popup) gets its turn.
 *
 * Live updates (js/live-update.js) put this screen up again over the old version and run
 * this file afresh with the new one, so an update looks just like a first visit.
 */
(function () {
  'use strict';

  const ASSETS_SHARE = 30; // Percent of the bar that stands for loading the files.
  const MIN_FINISH_MS = 400;
  const MAX_FINISH_MS = 1000;
  const HOLD_AT_FULL_MS = 180; // A beat at 100% before it leaves, so the full bar registers.
  const LEAVE_MS = 650; // Matches the longest .splash.is-leaving transition in style.css.
  const REVEAL_MS = 900; // Matches the site-in animation in style.css.
  const GIVE_UP_MS = 20000; // A slow connection still gets in eventually.

  const root = document.documentElement;
  const splash = document.getElementById('splash');
  const fill = splash && splash.querySelector('.splash__fill');
  const waiting = [];
  let done = false;
  let finishing = false;
  let shown = 0;

  function flush() {
    done = true;
    waiting.splice(0).forEach((fn) => {
      try { fn(); } catch (error) { console.error(error); }
    });
  }

  window.TugSplash = {
    isDone: () => done,

    // Runs fn once the screen is gone, or right away if it already is.
    whenDone(fn) {
      if (done) fn();
      else waiting.push(fn);
    },
  };

  if (!splash || !fill) {
    root.classList.remove('is-splashing');
    flush();
    return;
  }

  const reducedMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  // Nothing behind the screen can be focused or read out until it's gone.
  const hidden = [...document.body.children].filter((el) => el !== splash && !el.inert);
  hidden.forEach((el) => { el.inert = true; });
  function blockKeys(event) { event.stopPropagation(); }
  window.addEventListener('keydown', blockKeys, true);

  function show(percent) {
    shown = Math.max(shown, Math.min(100, percent));
    fill.style.transform = `scaleX(${shown / 100})`;
    splash.setAttribute('aria-valuenow', String(Math.round(shown)));
  }

  function leave() {
    splash.classList.add('is-leaving');
    root.classList.add('is-revealing');
    root.classList.remove('is-splashing');
    hidden.forEach((el) => { el.inert = false; });
    window.removeEventListener('keydown', blockKeys, true);
    setTimeout(() => {
      splash.remove();
      flush();
    }, reducedMotion ? 200 : LEAVE_MS);
    setTimeout(() => root.classList.remove('is-revealing'), REVEAL_MS + 100);
  }

  // Slow at the very start and end, quick through the middle.
  function ease(t) {
    return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
  }

  function finish() {
    if (finishing || done) return;
    finishing = true;
    clearTimeout(giveUp);
    const from = Math.max(shown, ASSETS_SHARE);
    const duration = MIN_FINISH_MS + Math.random() * (MAX_FINISH_MS - MIN_FINISH_MS);
    fill.classList.add('is-running'); // Frames drive it from here, not the CSS transition.
    const start = performance.now();
    function frame(now) {
      const t = Math.min(1, (now - start) / duration);
      show(from + (100 - from) * ease(t));
      if (t < 1) requestAnimationFrame(frame);
      else setTimeout(leave, HOLD_AT_FULL_MS);
    }
    requestAnimationFrame(frame);
  }

  const giveUp = setTimeout(finish, GIVE_UP_MS);

  // ---------- What the page needs before it's shown ----------

  // Each settles when its file has loaded or failed. Failing still counts: the screen only
  // waits for every file to have had its try.
  function imageReady(img) {
    if (img.complete) return Promise.resolve();
    return new Promise((resolve) => {
      img.addEventListener('load', resolve, { once: true });
      img.addEventListener('error', resolve, { once: true });
    });
  }

  const tasks = [...document.images].filter((img) => img.loading !== 'lazy').map(imageReady);
  // Everything the first page load fetches: stylesheets, the font preload, the icon. Live
  // updates fetch their files before this runs, so the document is already complete then.
  if (document.readyState !== 'complete') {
    tasks.push(new Promise((resolve) => window.addEventListener('load', resolve, { once: true })));
  }
  if (document.fonts && document.fonts.ready) {
    // The game's font, even if nothing has drawn with it yet.
    const font = typeof document.fonts.load === 'function'
      ? document.fonts.load('700 1em "Space Grotesk"').catch(() => {})
      : Promise.resolve();
    tasks.push(font.then(() => document.fonts.ready).catch(() => {}));
  }

  let settled = 0;
  tasks.forEach((task) => task.then(() => {
    settled++;
    if (!finishing) show(ASSETS_SHARE * (settled / tasks.length));
  }));
  Promise.all(tasks).then(() => {
    show(ASSETS_SHARE);
    finish();
  });
})();
