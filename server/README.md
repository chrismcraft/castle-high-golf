# Castle High sync server (for the Mac Mini)

A small Python service in Docker that keeps one shared copy of the scoring app's data. The app keeps working offline and syncs with it whenever the Mini is reachable over Tailscale. Every save also writes a dated backup.

## Install on the Mini (about 10 minutes)

1. **Copy this `server` folder to the Mini**, next to your other Docker apps, for example `~/docker/castle-high-sync`.

2. **Set the sync password.** In that folder, in Terminal:
   ```sh
   cp .env.example .env
   open -e .env        # change GOLF_TOKEN to a long password, then save
   ```

3. **Start it:**
   ```sh
   docker compose up -d --build
   curl http://127.0.0.1:8787/health      # should print {"ok": true}
   ```
   It restarts on its own after reboots, like your other containers (`restart: unless-stopped`).

4. **Publish it on your tailnet with HTTPS.** The app is served over https, so the server must be too.
   - In the Tailscale admin console → **DNS**, make sure **MagicDNS** and **HTTPS Certificates** are on.
   - On the Mini, see what's already being served, then add this app under `/golf` so nothing else is affected:
     ```sh
     tailscale serve status
     tailscale serve --bg --set-path /golf http://127.0.0.1:8787
     ```
     (If `tailscale` isn't found, use `/Applications/Tailscale.app/Contents/MacOS/Tailscale` in its place.)
   - The address is shown by `tailscale serve status`, something like `https://sloth.your-tailnet.ts.net/golf`.

5. **Check from your phone** (with Tailscale on): open `https://sloth.your-tailnet.ts.net/golf/health` in Safari. You should see `{"ok": true}`.

6. **Connect the app.** On the device with the most up-to-date data first (your iPhone): Settings → **Sync with home server**, paste the address (ending in `/golf`) and the password, tap **Connect**. Then do the same on the iPad. The iPad picks up everything from the Mini.

## Players' website (public, optional)

Players who aren't on your Tailscale get a small public website from this server, on its own port (8790), separate from sync. With the club code you set in the app they can see the whole schedule, sign up for (or decline) any upcoming event, see past results with closest-to-the-pin winnings, and see everyone's handicap index with the rounds behind it and how it was worked out. It shows no payments, green fees, phone numbers or scorecard photos, and it can't change anything except sign-ups. Sync stays private on your tailnet.

Members pick their own name from the roster (typed names aren't accepted). Anyone else signs up as a guest with their name and the member who invited them; their request shows as "waiting for approval" until a host approves it. Hosts tap **Approve guests** at the bottom of the Schedule and enter the **Host PIN** you set in the app (Settings → Player sign-up). You can also approve or decline on the round's Field tab. Only approved guests reach your sign-up list.

1. **Update the server.** Copy the new `app.py`, `signup.html`, `handicap.js`, `Dockerfile` and `docker-compose.yml` from this folder into your folder on the Mini (keep your `.env` and `data`), then:
   ```sh
   docker compose up -d --build
   curl http://127.0.0.1:8790/health      # should print {"ok": true}
   ```

2. **Publish just that port to the internet with Tailscale Funnel.** First check what's already served, and make sure nothing else uses port 8790 or Funnel/Serve port 8443 (the doc scanner uses 8788; sync uses 8787):
   ```sh
   TS=/Applications/Tailscale.app/Contents/MacOS/Tailscale
   $TS serve status
   lsof -nP -iTCP:8790 -sTCP:LISTEN       # should show only Docker (com.docker...), the sign-up server
   $TS funnel --bg --https=8443 http://127.0.0.1:8790
   $TS funnel status
   ```
   Double-check that `funnel status` shows **only** `:8443 → http://127.0.0.1:8790` as public (Funnel on). Nothing else should say Funnel.
   The first time, Tailscale may say Funnel isn't enabled and print a link. Open it, approve, and run the command again. `status` shows the public address, something like `https://sloth.your-tailnet.ts.net:8443`. Your sync at `/golf` stays private.

3. **Turn it on in the app.** Settings → **Player sign-up**: choose a club code, how many days before the event sign-up closes (3 = the Wednesday before a Saturday), and paste the address from step 2. The page picks this up the next time the app syncs.

4. **Invite players.** Tap **Copy invite** and paste it in the group chat. The same link opens the players' website. Sign-ups show on the round's **Field** tab, with a button to add them all.

- Sign-ups are saved in `data/signups.json`.
- To change who can sign up, change the club code in the app; old links stop working.
- To take the page off the internet: `/Applications/Tailscale.app/Contents/MacOS/Tailscale funnel --https=8443 http://127.0.0.1:8790 off`.

## Backups and restore
- Live data: `data/state.json`. Backups: `data/backups/` (the last 200 saves). Include the folder in Time Machine if you use it.
- Scorecard photos: `data/scans/<id>/` holds each scan's photos as ordinary JPEG files (`photo-1.jpg`, ...) plus `scan.json` with the scores Claude read. They're saved once each, not copied into every backup. A scan deleted in the app is moved to `data/scans-deleted/`, never erased, so it can be recovered by moving its folder back (and removing its id from `data/scans-deleted.json`).
- To roll back: `docker compose stop`, copy a backup over `data/state.json`, `docker compose start`.

## Settings (`.env`)
| Name | What it does |
|---|---|
| `GOLF_TOKEN` | Sync password the app must send (required) |
| `GOLF_ORIGINS` | Sites allowed to call the server (default `https://chrismcraft.github.io`) |
| `GOLF_BACKUPS` | How many backup copies to keep (default 200) |
| `GOLF_PUBLIC_PORT` | Port for the public sign-up page (default 8790; `0` turns it off) |
| `GOLF_TZ_OFFSET` | Hours from UTC used for "today" when closing sign-up (default -10, Hawaii) |

Both ports are bound to `127.0.0.1` only, so they aren't reachable from your home network. Tailscale Serve exposes sync to your own devices; Tailscale Funnel exposes only the sign-up port to the internet, and only if you turn it on.
