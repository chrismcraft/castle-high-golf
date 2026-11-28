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

## Rules built in (from the Castle High rules)
- Blank handicap = guest. Guests pay only the $4 CTP, aren't in the jackpot and show on the leaderboard by gross.
- Jackpot = $2 × members: 1st 50%, 2nd 30% rounded up, 3rd the rest. Ties share the places they occupy, rounded down; odd dollars stay in the pot.
- CTP = $4 × all players, split across par 3s that have a winner, rounded down.
- Net = gross − handicap. Enter "+2" for a plus handicap.
- Amounts and course par 3s can be changed in Settings.

## Data
History is stored on each device separately (iPhone and iPad don't sync automatically). Use **Settings → Export backup** on one device and **Import backup** on the other to copy data across, and export now and then as a backup.
