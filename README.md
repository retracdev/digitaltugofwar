# Digital Tug of War

Tug of war, online! 🚩 A digital social experience, part of the [retrac.space](https://retrac.space) collection.

Visit it at [tugofwar.retrac.space](https://tugofwar.retrac.space).

You're put on a team, Red or Blue, as soon as you arrive. Tap your side (or press <kbd>Space</kbd>) to pull. Everyone online shows up as a stick figure on their team's side of the rope, with their retrac.space username on their name tag, or an anonymous animal if they're not signed in. The scoreboard pill at the top shows who has the rope in the middle, the round, this week's wins and when the rope resets on the left, and your username (or a button to sign in and choose one) on the right.

## How it works

- **Every pull is a different strength.** The rope starts at 50%. Each pull moves it a random 0.01% to 0.10% toward the puller's team (0.055% on average). Pulls from the other team cancel yours out. Your pulls pop up with how strong they were.
- **Hold for a mega pull.** Keep holding the click (or <kbd>Space</kbd>) for 1.5 seconds and a ring fills up. When it's full, that's a mega pull: a random 0.50% to 1.00%. Then it takes 8 seconds to recharge.
- **First to 95% wins the round.** That takes a 45% lead. Then the rope resets and everyone gets a new team.
- **The rope also resets every week**, on Monday at 00:00 UTC.
- **Version 1.2 started season 2**, a fresh competition: every round, win and team from before it was wiped.
- **Teams are picked for you.** New players alternate between Red and Blue, so a crowd arriving at once splits evenly. Which team gets the first player swaps every round.
- **You stay on your team until the rope resets.** Your team is saved in a browser cookie. If you're signed in to a retrac.space account, it's also saved to your account, so you're on the same side on every device.
- **You can pull even if nobody's on the other side.** Your team just has a big advantage.
- Pulls faster than 8 a second aren't counted.
- **No auto clickers.** Pressing more than 20 times in a second, or fast and at almost exactly the same rhythm for 25 presses in a row, restarts the game into a "You can't use an auto clicker" screen (with the loading screen, like the one-device check). Its **Continue** button unlocks after 3 seconds and restarts back into the game.
- **One device at a time when you're signed in.** If your account is in use on two devices at once (both on screen and focused), the one you picked up last plays and the other switches to a "You're using Digital Tug of War on more than one device" screen. Its **Kick the other device** button lets you play there instead. Guests aren't limited.

## Under the hood

The site is plain HTML, CSS and JavaScript with no build step. It's hosted on GitHub Pages and uses the shared retrac.space services:

| What | Service |
| --- | --- |
| The rope | Public counters: `tugofwar2-<week>-r<round>-red` and `-blue` for pulls, `-redmega` and `-bluemega` for mega pulls. A pull is one increment. Fresh rounds and weeks use fresh counter names, since counters can't be reset. The first visitor to see a win also increments `-wonred` or `-wonblue`, which settles that round for good. |
| Pull strength | Counters only count, so a pull can't carry an amount. Instead, each increment gets back its own number, and the strength of pull number *n* comes from a hash of the counter name and *n*. It looks random, but everyone works out the same strength for the same pull, so everyone agrees where the rope is. |
| Seasons | The `2` in `tugofwar2-` is the season (`SEASON` in `js/core.js`). Counters can't be reset, so raising it starts the whole competition over with fresh names. Round keys (in team cookies and cloud saves) carry it as `s2-<week>-r<round>`, so old teams don't carry over. Season 1 used plain `tugofwar-`. |
| Picking teams | Public counter `tugofwar2-<week>-r<round>-joins`. Each new player increments it once. The counter hands every caller a different number, and odd and even numbers go to different teams. |
| Stick figures | Public presence, with one site per side: `tugofwar-red` and `tugofwar-blue`. |
| One device at a time | Public presence again, with one site per account: `tugofwar-device-<hash of the username>`. Each signed-in tab's display name there is its claim, `<tab>.<claim>` (plus `.k` for a kick), and `online` or `idle` says whether it's focused. The newest claim plays. |
| Signing in | retrac.space accounts (`get-session` and `/api/auth/token`), the same flow as Simple Soundboard. **Sign in or create account** goes to `accounts.retrac.space/guided-setup` in the same tab, with `assets/social/guided-setup.jpg` as its art. It sends you back with `?signed-in`, and a "You're signed in" popup greets you. |
| Saving your team | The account cloud save for game `tugofwar`, slot 0: `{ version: 1, round, team, joinedAt }`. |

| File | What it does |
| --- | --- |
| `js/core.js` | The rules: what a pull is worth, when a round is won, week and counter names. No page code, so it's tested in Node. |
| `js/rope.js` | Finds the current round, watches the counters and sends pulls. |
| `js/team.js` | Your team this round, in a cookie and your cloud save. |
| `js/presence.js` | Heartbeats and who's online on each side. |
| `js/device-lock.js` | One device at a time for signed-in players, and the lock screen. |
| `js/auto-click.js` | The auto clicker screen, and the restarts into and out of it. The detection rules are `core.looksAutomated`. |
| `js/stage.js` | Draws the rope and the stick figures. |
| `js/app.js` | Wires it all together: scoreboard, pulling, wins, toasts. |
| `js/vendor/number-flow.js` | [NumberFlow](https://number-flow.barvian.me) 0.6.2, bundled into one file. It's the `<number-flow>` element that rolls the scoreboard's percentages to each new value. |
| `js/account.js`, `js/sign-in.js`, `js/account-welcome.js` | The retrac.space account, sign-in dialog and welcome pill, from Simple Soundboard. |
| `js/splash.js` | The loading screen: the icon and a red bar that fills as the page's files load, then finishes over 0.4 to 1 second. |
| `js/live-update.js`, `js/updates.js` | Live updates and the footer's **Check for Updates** button, from Simple Soundboard. |

### Live updates

Open tabs move to a new version on their own, without reloading. `version.yml` holds the published version. Every 30 seconds (while the tab is visible) `js/live-update.js` reads it, and when it's newer it downloads the new page and its files, shows the loading screen, shuts the old app down and starts the new one in the same tab, then shows an "updated" toast. It waits while you're pulling, signing in or watching a win. **Check for Updates** in the footer does the same restart on demand.

To publish an update, raise the version in `version.yml` and push to `main`. The "Sync version" workflow copies it into `<meta name="tugofwar-version">` in `index.html` (or run `bun run set-version 1.0.1` to set both yourself).

For this to work, every file in `js/` must be wrapped in a function and share things through `window` properties, never top-level `let`, `const` or `class`.

### Setup on the other retrac.space services

Counters and presence already allow every `*.retrac.space` site. Signing in and cloud saving need:

1. **space-accounts:** add `https://tugofwar.retrac.space` to `websiteOrigins` in `src/server/worker.ts` (for `get-session`), and to the `GAME_AUTH_ORIGINS` environment variable (for `/api/auth/token`).
2. **space-api:** add `https://tugofwar.retrac.space` to `ALLOWED_ORIGINS` in `wrangler.jsonc`, and register the game. Saves to an unknown game return `404 game_not_found`:

   ```sql
   INSERT INTO games (id, name, save_slots) VALUES ('tugofwar', 'Digital Tug of War', 1);
   ```

Until then, everything works except account features: teams are saved in the browser only.

## Development

Open `index.html` through any static server. The shared APIs only answer `retrac.space` sites, so locally the rope shows "Reconnecting…". `bun run test` runs the tests in Node (no dependencies needed).

The guided sign-in art is drawn in `scripts/templates/guided-setup.html`. After changing it (or the icon), run `bun install` once, then `bun run build:art` to redo `assets/social/guided-setup.jpg`. It uses your installed Chrome or Edge.
