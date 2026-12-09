#!/usr/bin/env python3
"""Castle High Golf - tiny sync server for the scoring app (Python standard library only).

Settings (environment variables):
  GOLF_TOKEN    sync password the app must send (required)
  GOLF_PORT     port to listen on inside the container, default 8787
  GOLF_DATA     folder for data + backups, default /data
  GOLF_ORIGINS  comma-separated sites allowed to call it, default https://chrismcraft.github.io
  GOLF_BACKUPS  how many backup copies to keep, default 200

  GOLF_PUBLIC_PORT  port for the public sign-up page, default 8790 (0 turns it off). Only this port goes
                    through Tailscale Funnel; it serves the sign-up page and its two endpoints, nothing else.
  GOLF_TZ_OFFSET    hours from UTC for "today" when deciding if sign-up is closed, default -10 (Hawaii)

Player sign-ups are kept in GOLF_DATA/signups.json. The club code, deadline and schedule come from the app's
synced data (Settings → Player sign-up), so there is nothing extra to configure here.

Scorecard photos are kept in GOLF_DATA/scans/<id>/ (photo-1.jpg, ... plus scan.json with what Claude read).
A scan deleted in the app is moved to GOLF_DATA/scans-deleted/, never erased.
"""
import base64
import hmac
import json
import os
import re
import shutil
import sys
import threading
import time
import uuid
from datetime import datetime, timedelta, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

TOKEN = os.environ.get("GOLF_TOKEN", "")
PORT = int(os.environ.get("GOLF_PORT", "8787"))
HOST = os.environ.get("GOLF_HOST", "0.0.0.0")
DATA_DIR = Path(os.environ.get("GOLF_DATA", "/data"))
ORIGINS = [o.strip() for o in os.environ.get("GOLF_ORIGINS", "https://chrismcraft.github.io").split(",") if o.strip()]
KEEP = int(os.environ.get("GOLF_BACKUPS", "200"))
MAX_BODY = 5 * 1024 * 1024
MAX_SCAN_BODY = 80 * 1024 * 1024   # a scan with several full-size photos
PUBLIC_PORT = int(os.environ.get("GOLF_PUBLIC_PORT", "8790"))
TZ = timezone(timedelta(hours=float(os.environ.get("GOLF_TZ_OFFSET", "-10"))))
SIGNUP_PAGE = Path(__file__).with_name("signup.html")

if not TOKEN:
    sys.exit("Set GOLF_TOKEN (the sync password) before starting.")

STATE_FILE = DATA_DIR / "state.json"
BACKUP_DIR = DATA_DIR / "backups"
BACKUP_DIR.mkdir(parents=True, exist_ok=True)
SCAN_DIR = DATA_DIR / "scans"
SCAN_TRASH = DATA_DIR / "scans-deleted"
GONE_FILE = DATA_DIR / "scans-deleted.json"   # id -> time deleted, so other devices remove it too
SCAN_DIR.mkdir(parents=True, exist_ok=True)
SCAN_TRASH.mkdir(parents=True, exist_ok=True)
SIGNUPS_FILE = DATA_DIR / "signups.json"
SIGNUP_LOCK = threading.Lock()
SAFE_ID = re.compile(r"^[A-Za-z0-9_-]{4,64}$")
LOCK = threading.Lock()
SCAN_LOCK = threading.Lock()


def read_state():
    try:
        return json.loads(STATE_FILE.read_text("utf-8"))
    except (FileNotFoundError, json.JSONDecodeError):
        return {"rev": 0, "savedAt": None, "data": None}


def write_state(st):
    raw = json.dumps(st)
    tmp = STATE_FILE.with_suffix(".tmp")
    tmp.write_text(raw, "utf-8")
    os.replace(tmp, STATE_FILE)  # atomic replace
    stamp = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H-%M-%S")
    (BACKUP_DIR / f"state-{stamp}-rev{st['rev']}.json").write_text(raw, "utf-8")
    old = sorted(BACKUP_DIR.glob("state-*.json"))
    for f in old[: max(0, len(old) - KEEP)]:
        f.unlink()


def read_json(path, default):
    try:
        return json.loads(path.read_text("utf-8"))
    except (FileNotFoundError, json.JSONDecodeError):
        return default


def scan_meta(sid):
    return read_json(SCAN_DIR / sid / "scan.json", None)


def scan_list():
    out = []
    for d in sorted(SCAN_DIR.iterdir()):
        m = read_json(d / "scan.json", None) if d.is_dir() else None
        if m:
            out.append(m)
    return {"scans": out, "deleted": read_json(GONE_FILE, {})}


def scan_full(sid):
    m = scan_meta(sid)
    if not m:
        return None
    photos = []
    for i in range(1, int(m.get("photos", 0)) + 1):
        photos.append(base64.b64encode((SCAN_DIR / sid / f"photo-{i}.jpg").read_bytes()).decode())
    return dict(m, photos=photos)


def stamp():
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H-%M-%S")


def save_scan(sid, rec):
    """Write a scan as real JPEG files plus scan.json. Returns an error message, or None when saved."""
    photos = rec.get("photos")
    if not isinstance(photos, list) or len(photos) > 40:
        return "photos missing"
    raw = []
    for b in photos:
        try:
            data = base64.b64decode(b, validate=True)
        except (ValueError, TypeError):
            return "a photo isn't valid"
        if not data.startswith(b"\xff\xd8"):
            return "a photo isn't a JPEG"
        raw.append(data)
    meta = {k: v for k, v in rec.items() if k not in ("photos", "up")}
    meta["id"], meta["photos"] = sid, len(raw)
    tmp = SCAN_DIR / f".{sid}.tmp"
    shutil.rmtree(tmp, ignore_errors=True)
    tmp.mkdir()
    for i, data in enumerate(raw, 1):
        (tmp / f"photo-{i}.jpg").write_bytes(data)
    (tmp / "scan.json").write_text(json.dumps(meta, indent=1), "utf-8")
    final = SCAN_DIR / sid
    if final.exists():
        old = SCAN_DIR / f".{sid}.old"
        shutil.rmtree(old, ignore_errors=True)
        os.replace(final, old)
        os.replace(tmp, final)
        shutil.rmtree(old, ignore_errors=True)
    else:
        os.replace(tmp, final)
    return None


def delete_scan(sid, when):
    final = SCAN_DIR / sid
    if final.exists():
        shutil.move(str(final), str(SCAN_TRASH / f"{sid}-{stamp()}"))
    gone = read_json(GONE_FILE, {})
    gone[sid] = max(int(gone.get(sid, 0)), int(when or 0))
    tmp = GONE_FILE.with_suffix(".tmp")
    tmp.write_text(json.dumps(gone), "utf-8")
    os.replace(tmp, GONE_FILE)


# ---------------- Player sign-up ----------------
def today():
    return datetime.now(TZ).strftime("%Y-%m-%d")


def club_data():
    with LOCK:
        return read_state().get("data") or {}


def signup_config(data):
    st = data.get("settings") or {}
    code = str(st.get("signupCode") or "").strip()
    try:
        close_days = int(st.get("signupCloseDays", 3))
    except (TypeError, ValueError):
        close_days = 3
    return code, close_days


def next_event(data):
    """The next scheduled event that hasn't been played, with its sign-up deadline."""
    played = {r.get("date") for r in data.get("rounds") or [] if r.get("finishedAt")}
    t = today()
    events = sorted((x for x in data.get("schedule") or [] if isinstance(x, dict) and x.get("date")), key=lambda x: x["date"])
    for x in events:
        if x["date"] >= t and x["date"] not in played:
            _, close_days = signup_config(data)
            d = datetime.strptime(x["date"], "%Y-%m-%d") - timedelta(days=close_days)
            deadline = d.strftime("%Y-%m-%d")
            return {"date": x["date"], "course": x.get("course", ""), "teeTime": x.get("teeTime", ""),
                    "deadline": deadline, "open": t <= deadline and not x.get("signupClosed")}
    return None


def tee_names(data, course):
    st = data.get("settings") or {}
    default = str(st.get("defaultTee") or "White")
    c = next((x for x in data.get("courses") or [] if isinstance(x, dict) and x.get("name") == course), None)
    names = [str(t.get("name")) for t in (c or {}).get("teeSets") or [] if isinstance(t, dict) and t.get("name")]
    if not names:
        names = [default]
    return names, default


def read_signups():
    return read_json(SIGNUPS_FILE, {})


def write_signups(all_):
    tmp = SIGNUPS_FILE.with_suffix(".tmp")
    tmp.write_text(json.dumps(all_, indent=1), "utf-8")
    os.replace(tmp, SIGNUPS_FILE)


def current_list(entries):
    """Latest status per person, in the order they first signed up."""
    by, order = {}, []
    for e in entries:
        k = e.get("key")
        if k not in by:
            order.append(k)
        by[k] = e
    return [by[k] for k in order if by[k].get("status") == "in"]


def clean_name(n):
    n = re.sub(r"\s+", " ", str(n or "")).strip()
    return n if 2 <= len(n) <= 40 and re.search(r"[A-Za-z]", n) else None


RATE = {}   # ip -> recent post times
def rate_ok(ip, limit=20, window=3600):
    now = time.time()
    hits = [t for t in RATE.get(ip, []) if now - t < window]
    if len(hits) >= limit:
        RATE[ip] = hits
        return False
    hits.append(now)
    RATE[ip] = hits
    if len(RATE) > 5000:
        RATE.clear()
    return True


class PublicHandler(BaseHTTPRequestHandler):
    """The only thing reachable from the internet (through Tailscale Funnel): the sign-up page and its API."""
    server_version = "CastleHighSignup/1"

    def _send(self, code, obj, ctype="application/json"):
        body = obj if isinstance(obj, bytes) else json.dumps(obj).encode()
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _ip(self):
        return (self.headers.get("X-Forwarded-For") or self.client_address[0]).split(",")[0].strip()

    def _event_view(self, data):
        ev = next_event(data)
        if not ev:
            return {"event": None}
        lst = current_list(read_signups().get(ev["date"], []))
        players = [p for p in data.get("players") or [] if isinstance(p, dict) and not p.get("archived") and p.get("name")]
        roster = sorted(p["name"] for p in players)
        tees, default = tee_names(data, ev["course"])
        usual = {p["name"]: p.get("tee") or default for p in players}
        return {"event": ev, "roster": roster, "tees": tees, "defaultTee": default, "usualTee": usual,
                "signedUp": [e["name"] + (f" ({e['tee']})" if e.get("tee") and e.get("tee") != default else "") for e in lst]}

    def do_GET(self):
        path = self.path.split("?")[0].rstrip("/")
        if path in ("", "/signup", "/index.html", "/signup.html"):
            try:
                return self._send(200, SIGNUP_PAGE.read_bytes(), "text/html; charset=utf-8")
            except FileNotFoundError:
                return self._send(404, {"error": "sign-up page missing"})
        if path.endswith("/health"):
            return self._send(200, {"ok": True})
        if path.endswith("/api/event"):
            given = (parse_qs(urlsplit(self.path).query).get("c") or [""])[0]
            data = club_data()
            code, _ = signup_config(data)
            if not code or not hmac.compare_digest(given.strip().lower().encode(), code.lower().encode()):
                return self._send(401, {"error": "wrong club code"})
            return self._send(200, self._event_view(data))
        self._send(404, {"error": "not found"})

    def do_POST(self):
        if not self.path.split("?")[0].rstrip("/").endswith("/api/signup"):
            return self._send(404, {"error": "not found"})
        if not rate_ok(self._ip()):
            return self._send(429, {"error": "too many tries, try again later"})
        length = int(self.headers.get("Content-Length", "0"))
        if length <= 0 or length > 2048:
            return self._send(413, {"error": "too large"})
        try:
            body = json.loads(self.rfile.read(length))
        except json.JSONDecodeError:
            return self._send(400, {"error": "bad JSON"})
        if not isinstance(body, dict):
            return self._send(400, {"error": "bad request"})
        data = club_data()
        code, _ = signup_config(data)
        if not code or not hmac.compare_digest(str(body.get("code", "")).strip().lower().encode(), code.lower().encode()):
            return self._send(401, {"error": "wrong club code"})
        ev = next_event(data)
        if not ev or body.get("date") != ev["date"]:
            return self._send(409, {"error": "that event isn't open for sign-up"})
        if not ev["open"]:
            return self._send(409, {"error": "sign-up for this event has closed; please contact Chris"})
        name = clean_name(body.get("name"))
        if not name:
            return self._send(400, {"error": "please enter your name"})
        status = "out" if body.get("status") == "out" else "in"
        key = name.lower()
        player = next((p for p in data.get("players") or [] if isinstance(p, dict)
                       and str(p.get("name", "")).strip().lower() == key), None)
        tees, default = tee_names(data, ev["course"])
        tee = body.get("tee") if body.get("tee") in tees else ((player or {}).get("tee") or default)
        with SIGNUP_LOCK:
            all_ = read_signups()
            entries = all_.setdefault(ev["date"], [])
            if len(entries) >= 300:
                return self._send(409, {"error": "sign-up list is full"})
            entries.append({"id": uuid.uuid4().hex[:10], "key": key, "name": player["name"] if player else name,
                            "playerId": player.get("id") if player else None, "status": status, "tee": tee,
                            "at": datetime.now(timezone.utc).isoformat()})
            write_signups(all_)
        print(f"{datetime.now(timezone.utc).isoformat()} sign-up {status}: {name} for {ev['date']}", flush=True)
        self._send(200, self._event_view(data))

    def log_message(self, fmt, *args):
        pass


class Handler(BaseHTTPRequestHandler):
    server_version = "CastleHighSync/1"

    def _cors(self):
        origin = self.headers.get("Origin")
        if origin and origin in ORIGINS:
            self.send_header("Access-Control-Allow-Origin", origin)
            self.send_header("Vary", "Origin")
            self.send_header("Access-Control-Allow-Methods", "GET, PUT, OPTIONS")
            self.send_header("Access-Control-Allow-Headers", "Authorization, Content-Type")
            self.send_header("Access-Control-Allow-Private-Network", "true")
            self.send_header("Access-Control-Max-Age", "600")

    def _send(self, code, obj):
        body = json.dumps(obj).encode()
        self.send_response(code)
        self._cors()
        self.send_header("Content-Type", "application/json")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _authorized(self):
        h = self.headers.get("Authorization", "")
        given = h[7:] if h.startswith("Bearer ") else ""
        return hmac.compare_digest(given.encode(), TOKEN.encode())

    def _route(self):
        p = self.path.split("?")[0].rstrip("/")
        if p.endswith("/health"):
            return "health"
        if p.endswith("/api/state"):
            return "state"
        if p.endswith("/api/scans"):
            return "scans"
        if p.endswith("/api/signups"):
            return "signups"
        m = re.search(r"/api/scans/([^/]+)$", p)
        if m:
            self.scan_id = m.group(1)
            return "scan" if SAFE_ID.match(self.scan_id) else None
        return None

    def _scan_get(self, r):
        with SCAN_LOCK:
            if r == "scans":
                return self._send(200, scan_list())
            full = scan_full(self.scan_id)
        if not full:
            return self._send(404, {"error": "no such scan"})
        self._send(200, full)

    def _scan_put(self):
        length = int(self.headers.get("Content-Length", "0"))
        if length <= 0 or length > MAX_SCAN_BODY:
            return self._send(413, {"error": "too large"})
        try:
            rec = json.loads(self.rfile.read(length))
        except json.JSONDecodeError:
            return self._send(400, {"error": "bad JSON"})
        if not isinstance(rec, dict) or not isinstance(rec.get("u"), (int, float)):
            return self._send(400, {"error": "not a scan"})
        sid, u = self.scan_id, int(rec["u"])
        with SCAN_LOCK:
            gone = read_json(GONE_FILE, {}).get(sid)
            if gone is not None and int(gone) >= u:
                return self._send(410, {"error": "deleted", "deleted": gone})
            if rec.get("deleted"):
                delete_scan(sid, u)
                print(f"{datetime.now(timezone.utc).isoformat()} deleted scan {sid}", flush=True)
                return self._send(200, {"u": u})
            cur = scan_meta(sid)
            if cur and int(cur.get("u", 0)) > u:
                return self._send(409, {"error": "newer copy on server", "u": cur["u"]})
            err = save_scan(sid, rec)
        if err:
            return self._send(400, {"error": err})
        print(f"{datetime.now(timezone.utc).isoformat()} saved scan {sid} ({len(rec['photos'])} photos)", flush=True)
        self._send(200, {"u": u})

    def do_OPTIONS(self):
        self.send_response(204)
        self._cors()
        self.end_headers()

    def do_GET(self):
        r = self._route()
        if r == "health":
            return self._send(200, {"ok": True})
        if r in ("scans", "scan"):
            if not self._authorized():
                return self._send(401, {"error": "wrong sync password"})
            return self._scan_get(r)
        if r == "signups":
            if not self._authorized():
                return self._send(401, {"error": "wrong sync password"})
            with SIGNUP_LOCK:
                all_ = read_signups()
            return self._send(200, {"signups": {d: current_list(v) for d, v in all_.items()},
                                    "withdrawn": {d: [e["name"] for e in v if e.get("status") == "out"] for d, v in all_.items()}})
        if r != "state":
            return self._send(404, {"error": "not found"})
        if not self._authorized():
            return self._send(401, {"error": "wrong sync password"})
        with LOCK:
            st = read_state()
        self._send(200, st)

    def do_PUT(self):
        r = self._route()
        if r == "scan":
            if not self._authorized():
                return self._send(401, {"error": "wrong sync password"})
            return self._scan_put()
        if r != "state":
            return self._send(404, {"error": "not found"})
        if not self._authorized():
            return self._send(401, {"error": "wrong sync password"})
        length = int(self.headers.get("Content-Length", "0"))
        if length <= 0 or length > MAX_BODY:
            return self._send(413, {"error": "too large"})
        try:
            body = json.loads(self.rfile.read(length))
        except json.JSONDecodeError:
            return self._send(400, {"error": "bad JSON"})
        data = body.get("data") if isinstance(body, dict) else None
        if not isinstance(data, dict) or not isinstance(data.get("rounds"), list) or not isinstance(data.get("players"), list):
            return self._send(400, {"error": "not Castle High data"})
        with LOCK:
            cur = read_state()
            if int(body.get("baseRev") or 0) != cur["rev"]:
                return self._send(409, {"error": "changed on another device", "rev": cur["rev"]})
            nxt = {"rev": cur["rev"] + 1, "savedAt": datetime.now(timezone.utc).isoformat(), "data": data}
            write_state(nxt)
        print(f"{nxt['savedAt']} saved rev {nxt['rev']} ({len(data['rounds'])} rounds)", flush=True)
        self._send(200, {"rev": nxt["rev"]})

    def log_message(self, fmt, *args):
        pass  # keep the logs to saves only


if __name__ == "__main__":
    print(f"Castle High sync on {HOST}:{PORT}, data in {DATA_DIR}", flush=True)
    if PUBLIC_PORT:
        pub = ThreadingHTTPServer((HOST, PUBLIC_PORT), PublicHandler)
        threading.Thread(target=pub.serve_forever, daemon=True).start()
        print(f"Public sign-up page on {HOST}:{PUBLIC_PORT}", flush=True)
    ThreadingHTTPServer((HOST, PORT), Handler).serve_forever()
