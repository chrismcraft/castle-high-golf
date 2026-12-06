#!/usr/bin/env python3
"""Castle High Golf - tiny sync server for the scoring app (Python standard library only).

Settings (environment variables):
  GOLF_TOKEN    sync password the app must send (required)
  GOLF_PORT     port to listen on inside the container, default 8787
  GOLF_DATA     folder for data + backups, default /data
  GOLF_ORIGINS  comma-separated sites allowed to call it, default https://chrismcraft.github.io
  GOLF_BACKUPS  how many backup copies to keep, default 200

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
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

TOKEN = os.environ.get("GOLF_TOKEN", "")
PORT = int(os.environ.get("GOLF_PORT", "8787"))
HOST = os.environ.get("GOLF_HOST", "0.0.0.0")
DATA_DIR = Path(os.environ.get("GOLF_DATA", "/data"))
ORIGINS = [o.strip() for o in os.environ.get("GOLF_ORIGINS", "https://chrismcraft.github.io").split(",") if o.strip()]
KEEP = int(os.environ.get("GOLF_BACKUPS", "200"))
MAX_BODY = 5 * 1024 * 1024
MAX_SCAN_BODY = 80 * 1024 * 1024   # a scan with several full-size photos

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
    ThreadingHTTPServer((HOST, PORT), Handler).serve_forever()
