#!/usr/bin/env node
// Castle High Golf — tiny sync server for the scoring app.
// No dependencies: needs only Node 18+.
//
//   GOLF_TOKEN=yourpassword node golf-sync.js
//
// Settings (environment variables):
//   GOLF_TOKEN    sync password the app must send (required)
//   GOLF_PORT     port to listen on, default 8787 (localhost only; expose it with `tailscale serve`)
//   GOLF_DATA     folder for data + backups, default ./data next to this file
//   GOLF_ORIGINS  comma-separated sites allowed to call it, default https://chrismcraft.github.io
//   GOLF_BACKUPS  how many backup copies to keep, default 200

const http = require("http");
const fs = require("fs");
const path = require("path");

const TOKEN = process.env.GOLF_TOKEN || "";
const PORT = Number(process.env.GOLF_PORT || 8787);
const DATA_DIR = path.resolve(process.env.GOLF_DATA || path.join(__dirname, "data"));
const ORIGINS = (process.env.GOLF_ORIGINS || "https://chrismcraft.github.io").split(",").map(s => s.trim()).filter(Boolean);
const KEEP = Number(process.env.GOLF_BACKUPS || 200);
const MAX_BODY = 5 * 1024 * 1024;

if (!TOKEN) { console.error("Set GOLF_TOKEN (the sync password) before starting."); process.exit(1); }

const STATE_FILE = path.join(DATA_DIR, "state.json");
const BACKUP_DIR = path.join(DATA_DIR, "backups");
fs.mkdirSync(BACKUP_DIR, { recursive: true });

function readState() {
  try { return JSON.parse(fs.readFileSync(STATE_FILE, "utf8")); }
  catch (e) { return { rev: 0, savedAt: null, data: null }; }
}
function writeState(st) {
  const tmp = STATE_FILE + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(st));
  fs.renameSync(tmp, STATE_FILE);                       // atomic replace
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  fs.writeFileSync(path.join(BACKUP_DIR, `state-${stamp}-rev${st.rev}.json`), JSON.stringify(st));
  const old = fs.readdirSync(BACKUP_DIR).filter(f => f.endsWith(".json")).sort();
  old.slice(0, Math.max(0, old.length - KEEP)).forEach(f => fs.unlinkSync(path.join(BACKUP_DIR, f)));
}

function cors(req, res) {
  const origin = req.headers.origin;
  if (origin && ORIGINS.includes(origin)) {
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Vary", "Origin");
    res.setHeader("Access-Control-Allow-Methods", "GET, PUT, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Authorization, Content-Type");
    res.setHeader("Access-Control-Allow-Private-Network", "true");
    res.setHeader("Access-Control-Max-Age", "600");
  }
}
function send(res, code, obj) {
  res.writeHead(code, { "Content-Type": "application/json", "Cache-Control": "no-store" });
  res.end(JSON.stringify(obj));
}
function authorized(req) {
  const h = req.headers.authorization || "";
  const given = Buffer.from(h.startsWith("Bearer ") ? h.slice(7) : "");
  const want = Buffer.from(TOKEN);
  return given.length === want.length && require("crypto").timingSafeEqual(given, want);
}

const server = http.createServer((req, res) => {
  cors(req, res);
  const url = new URL(req.url, "http://x");
  if (req.method === "OPTIONS") { res.writeHead(204); return res.end(); }
  if (url.pathname.endsWith("/health")) return send(res, 200, { ok: true });
  if (!url.pathname.endsWith("/api/state")) return send(res, 404, { error: "not found" });
  if (!authorized(req)) return send(res, 401, { error: "wrong sync password" });

  if (req.method === "GET") return send(res, 200, readState());

  if (req.method === "PUT") {
    let size = 0; const chunks = [];
    req.on("data", c => { size += c.length; if (size > MAX_BODY) { req.destroy(); } else chunks.push(c); });
    req.on("end", () => {
      let body;
      try { body = JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch (e) { return send(res, 400, { error: "bad JSON" }); }
      if (!body || typeof body.data !== "object" || !Array.isArray(body.data.rounds) || !Array.isArray(body.data.players))
        return send(res, 400, { error: "not Castle High data" });
      const cur = readState();
      if ((body.baseRev || 0) !== cur.rev) return send(res, 409, { error: "changed on another device", rev: cur.rev });
      const next = { rev: cur.rev + 1, savedAt: new Date().toISOString(), data: body.data };
      writeState(next);
      console.log(`${next.savedAt} saved rev ${next.rev} (${body.data.rounds.length} rounds)`);
      send(res, 200, { rev: next.rev });
    });
    return;
  }
  send(res, 405, { error: "method not allowed" });
});

server.listen(PORT, "127.0.0.1", () => console.log(`Castle High sync listening on http://127.0.0.1:${PORT} (data in ${DATA_DIR})`));
