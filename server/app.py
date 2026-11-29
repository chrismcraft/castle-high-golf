#!/usr/bin/env python3
"""Castle High Golf - tiny sync server for the scoring app (Python standard library only).

Settings (environment variables):
  GOLF_TOKEN    sync password the app must send (required)
  GOLF_PORT     port to listen on inside the container, default 8787
  GOLF_DATA     folder for data + backups, default /data
  GOLF_ORIGINS  comma-separated sites allowed to call it, default https://chrismcraft.github.io
  GOLF_BACKUPS  how many backup copies to keep, default 200
"""
import hmac
import json
import os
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

if not TOKEN:
    sys.exit("Set GOLF_TOKEN (the sync password) before starting.")

STATE_FILE = DATA_DIR / "state.json"
BACKUP_DIR = DATA_DIR / "backups"
BACKUP_DIR.mkdir(parents=True, exist_ok=True)
LOCK = threading.Lock()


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
        return None

    def do_OPTIONS(self):
        self.send_response(204)
        self._cors()
        self.end_headers()

    def do_GET(self):
        r = self._route()
        if r == "health":
            return self._send(200, {"ok": True})
        if r != "state":
            return self._send(404, {"error": "not found"})
        if not self._authorized():
            return self._send(401, {"error": "wrong sync password"})
        with LOCK:
            st = read_state()
        self._send(200, st)

    def do_PUT(self):
        if self._route() != "state":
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
