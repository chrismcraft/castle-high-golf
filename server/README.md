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

The port is bound to `127.0.0.1` only, so it isn't reachable from your home network or the internet; only Tailscale Serve exposes it, to your own devices.
