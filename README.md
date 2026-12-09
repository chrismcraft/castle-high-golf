# Castle High Golf Club scoring app

A small web app for the monthly tournament: pick the field, track buy-ins and green fees, enter gross scores, handicaps and CTP winners, and get the leaderboard, payouts and a paste-ready summary. Rounds are saved in History.

## Files
- `index.html` — the whole app
- `manifest.webmanifest`, `sw.js`, `icon-*.png` — let it install to the Home Screen and work offline

## Getting it on your iPhone and iPad
The app needs to be at a web address (https) so Safari can open it and save it to the Home Screen. Once it's hosted:
1. Open the address in Safari.
2. Tap the Share button, then **Add to Home Screen**.
3. Open it from the new Castle High icon. It works offline on the course after the first load.

## Built in from the 2026 scoring sheet
- Roster (members, guests, active/hidden), the 2026 schedule with tee times, and course par 3s.
- The Oct 3 results (net scores only) and the Nov 21 check-in (field, buy-ins, Les as host).

## Rules
- Members and guests come from the roster. Guests pay only the $4 CTP, aren't in the jackpot and show on the leaderboard by gross.
- Jackpot = $2 × members: 1st 50%, 2nd 30% rounded up, 3rd the rest. Ties share the places they occupy, rounded down; odd dollars stay in the pot.
- CTP = $4 × all players plus last event's carryover, split across par 3s that have a winner, rounded down. What's left carries over to the next event.
- Net = gross − course handicap. Enter "+2" for a plus handicap.
- Amounts and course par 3s can be changed in Settings.

## Handicaps
The app works out each member's handicap itself, World Handicap System style, from club rounds only. See them on the **Players** tab; tap a name to see the rounds behind the number.
- **Course data** for the five club courses is built in (all tees, from the scorecards). For a new course, add its tees with **rating** and **slope**, plus **par** and **stroke index** for holes 1–18 so a blow-up hole is capped at net double bogey.
- **Starting index:** on the Players tab, tap **Edit** on a member and enter their current index (for example from Squabbit). It's used until they have 3 club rounds with a gross score.
- **Index** = the average of the best 8 of the last 20 score differentials (fewer while someone has under 20 rounds). Each differential = 113 ÷ slope × (adjusted gross − rating). It updates as soon as a round is marked complete.
- **Course handicap** = index × slope ÷ 113 + (rating − par), rounded. New rounds fill it in for each member automatically; you can still type over it.
- **Tees:** every course lists all its tees with men's and women's rating and slope (Settings → Courses). Each player has men's or women's tees and a usual tee (Players → Edit; White unless changed). Players pick a tee when they sign up, and the Scores tab has a tee picker under each name. The course handicap uses that tee, which keeps mixed-tee fields fair.
- Rounds imported from the 2026 sheet only have net scores, so they don't count.
- `handicap.js` holds the maths; `node --test tests/handicap.test.js` checks it.

## Players' website
Players use this same app. The invite link (Settings → Player sign-up → **Copy invite**) opens it in the players' view: **Events** (sign up or decline any upcoming tournament, choose tees, see who's playing), **Leaderboard** (the season table and each event's results with CTP winnings) and **Handicaps** (every member's index, the rounds behind it and how it's worked out). They can add it to their home screen. The players' view gets its data from the public port of your Mac Mini's server (Tailscale Funnel), which shares no payments, fees, contacts or scans and only accepts sign-ups.

Your phone and iPad open the full app as before, because they hold the club's data. To set up the full app on a new device, open the app address with `?admin=1` on the end, then connect sync in Settings. **Preview players' view** in Settings shows what players see.

Members pick their name from the roster; guests ask to play, naming the member who invited them, and a host approves them in the players' view with the host PIN (or you do, on the Field tab). Light and dark mode follow the phone; the round button at the top right switches it. The code for the players' view is `player.js`. Setup steps for the server are in `server/README.md`.

## Data
History is stored on each device separately (iPhone and iPad don't sync automatically). Use **Settings → Export backup** on one device and **Import backup** on the other to copy data across, and export now and then as a backup.

## Scanning scorecards
On the Scores tab, tap **📷 Scan** and take or choose photos of the cards. Claude reads each player's hole scores, then you check them (unsure holes are highlighted) and tap **Use these scores**. Gross is always the sum of the holes. Course handicaps you already entered from Squabbit are kept; the card's HCP only fills in blanks.

Setup (once per device): create an API key at console.anthropic.com (add a few dollars of credit under Billing first), then paste it in **Settings → Scorecard scanning**. The key is stored only on that device, never in backups or this repository. Each scan costs roughly 5–10 cents. You can set a monthly spend limit in the Anthropic console.

`vendor/anthropic-sdk-1.8.0.js` is the official Anthropic JavaScript SDK bundled for the browser.

### Marking CTP winners on the card
Mark each CTP winner by writing the hole number next to their name in the first column, like **Ford 8** (or **8 Ford** if the name is too long). Circles and stars on scores are ignored. The handicap goes in the HCP column at the end of the row, as usual. The scan fills in the CTP tab; check it before finishing.

## Round status
Each round shows **In progress**, **Needs attention** (host hasn't paid the course, unpaid buy-ins or green fees, missing scores) or **✓ Completed**. Tap **✓ Host paid the course** once the host settles up, and **Mark round complete** to close a round.

## Home server sync (optional)
`server/` holds a small Python/Docker service for your Mac Mini that keeps one shared copy of the data for all your devices, with automatic backups. See `server/README.md` for setup.
