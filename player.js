/* Castle High: the players' view of the app.
   Runs instead of the full app on a player's phone (see PLAYER_MODE in index.html). It reads what the club's
   home server shares publicly (schedule, sign-ups, results, handicap inputs) and posts sign-ups. Everything
   lives inside this function so nothing clashes with the full app's names. */
(function () {
  "use strict";
  if (!window.PLAYER_MODE) return;

  const $ = s => document.querySelector(s);
  const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const store = {
    get: (k, d) => { try { const v = JSON.parse(localStorage.getItem(k)); return v == null ? d : v; } catch (e) { return d; } },
    set: (k, v) => localStorage.setItem(k, JSON.stringify(v))
  };
  const cfg = () => store.get("chPlayer", {});
  const api = path => cfg().url + "/" + path;

  let D = store.get("chPortal", null);           // last data from the server, so the app opens offline
  let me = localStorage.getItem("chSignupName") || "";
  let guestInfo = store.get("chGuest", null);    // { name, referredBy } when this phone belongs to a guest
  let hostPin = localStorage.getItem("chHostPin") || "";
  let loadError = "";
  const flash = {}, expanded = new Set();
  let whoOpen = false;

  /* ---------- formatting ---------- */
  const dateObj = iso => { const [y, m, d] = iso.split("-").map(Number); return new Date(y, m - 1, d); };
  const fmtLong = iso => dateObj(iso).toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric", year: "numeric" });
  const fmtShort = iso => dateObj(iso).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "2-digit" });
  const fmtDay = iso => dateObj(iso).toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });
  const monthDay = iso => dateObj(iso).toLocaleDateString(undefined, { month: "short", day: "numeric" }).toUpperCase();
  const idx = i => i == null ? "—" : (i < 0 ? "+" + (-i).toFixed(1) : i.toFixed(1));
  const chLabel = h => h == null ? "—" : (h < 0 ? "+" + (-h) : String(h));
  const n1 = v => (Math.round(v * 10) / 10).toFixed(1);
  const plural = (n, w) => n + " " + w + (n === 1 ? "" : "s");
  const money = v => "$" + (Math.round(v * 100) / 100).toLocaleString(undefined, { maximumFractionDigits: 2 });
  const AV = ["#2f7d4f", "#2a6fb0", "#c2561d", "#7a4fb5", "#b23b6e", "#1f8a8a", "#a07a12", "#4b6b2a"];
  function avatar(name, size) {
    const n = String(name || "?").trim(), parts = n.split(/\s+/);
    const ini = ((parts[0] || "?")[0] + (parts.length > 1 ? parts[parts.length - 1][0] : "")).toUpperCase();
    let h = 0; for (const ch of n) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
    const z = size || 28;
    return `<span class="av" style="background:${AV[h % AV.length]};width:${z}px;height:${z}px;font-size:${Math.round(z * .38)}px">${esc(ini)}</span>`;
  }
  const withAv = (name, extra) => `<span class="who">${avatar(name)}<span>${esc(name)}${extra || ""}</span></span>`;
  function toast(msg) { const t = $("#toast"); t.textContent = msg; t.classList.add("show"); clearTimeout(toast._t); toast._t = setTimeout(() => t.classList.remove("show"), 2000); }
  const note = (text, good) => text ? `<div class="pm-msg ${good ? "ok" : "bad"}">${esc(text)}</div>` : "";

  /* ---------- club rules (same as the full app) ---------- */
  function parseHcp(v) {
    v = String(v ?? "").trim();
    if (v === "" || v === "-" || v === "—") return null;
    const plus = v.startsWith("+"), n = parseFloat(v.replace("+", ""));
    return isNaN(n) ? null : (plus ? -n : n);
  }
  const parseIndex = v => { const n = parseHcp(v); return n == null ? null : Math.round(n * 10) / 10; };
  const parseGross = v => { const n = parseInt(String(v ?? "").trim(), 10); return isNaN(n) ? null : n; };
  const isGuestEntry = e => e.guest != null ? !!e.guest : parseHcp(e.hcp) == null;
  const isMember = p => p && p.type !== "Guest";
  const genderOf = p => p && p.gender === "F" ? "F" : "M";
  const defTee = () => (D.settings && D.settings.defaultTee) || "White";
  const courseByName = n => D.courses.find(c => c.name === n);
  const ratedTee = (course, tee, gender) => WHS.teeCourse(courseByName(course), tee || defTee(), gender);
  const playerByName = n => { const k = String(n || "").trim().toLowerCase(); return k ? D.players.find(p => p.name.toLowerCase() === k) : null; };
  const playerById = id => D.players.find(p => p.id === id);
  const meP = () => playerByName(me);
  const memberList = () => D.players.filter(p => isMember(p) && !p.archived).sort((a, b) => a.name.localeCompare(b.name));
  const meIsGuest = () => !!(me && guestInfo && guestInfo.name === me);

  function playerRounds(p) {
    const out = [];
    D.rounds.forEach(r => {
      const e = r.entries.find(x => x.playerId === p.id);
      if (!e || isGuestEntry(e)) return;
      const g = parseGross(e.gross);
      if (g == null) return;
      out.push({ date: r.date, course: r.course, tee: e.tee || defTee(), gender: genderOf(p), gross: g, holes: Array.isArray(e.holes) ? e.holes : null });
    });
    (p.pastRounds || []).forEach(x => {
      if (out.some(o => o.date === x.date)) return;
      out.push({ date: x.date, course: x.course, tee: x.tee || "White", gender: genderOf(p), gross: x.gross, holes: Array.isArray(x.holes) ? x.holes : null, source: "Squabbit" });
    });
    return out;
  }
  const _hc = new Map();
  function hcpOf(p) {
    if (!_hc.has(p.id)) _hc.set(p.id, WHS.history(playerRounds(p), rd => ratedTee(rd.course, rd.tee, rd.gender), parseIndex(p.startIndex)));
    return _hc.get(p.id);
  }
  const upcoming = () => D.events.filter(e => !e.played && e.date >= D.today);
  const nextEvent = () => upcoming()[0] || null;
  const roundOn = date => D.rounds.find(r => r.date === date);

  function leaderboard(r) {
    const members = [], guests = [];
    r.entries.forEach(e => {
      const g = parseGross(e.gross), h = parseHcp(e.hcp);
      const gross = g != null ? g : (e.grossOnly ?? null);
      if (isGuestEntry(e)) { if (gross != null) guests.push({ name: e.name, gross, tee: e.tee }); return; }
      const net = g != null && h != null ? g - h : (e.netOnly ?? null);
      if (net == null && gross == null) return;
      members.push({ name: e.name, gross, hcp: h, net, tee: e.tee });
    });
    members.sort((a, b) => (a.net ?? 999) - (b.net ?? 999) || (a.gross ?? 999) - (b.gross ?? 999));
    let pos = 0;
    members.forEach((m, i) => { if (i === 0 || m.net !== members[i - 1].net) pos = i + 1; m.place = pos; m.pos = m.net == null ? "" : (members.filter(x => x.net === m.net).length > 1 ? "T" : "") + pos; });
    guests.sort((a, b) => a.gross - b.gross);
    return { members, guests };
  }
  /* Winnings at one event, as the full app pays them: jackpot 50/30/20 of $X per member (ties share),
     and CTP money per par 3 with a winner */
  function winnings(r) {
    const won = {};
    const add = (n, k, v) => { if (!v) return; won[n] = won[n] || { jackpot: 0, ctp: 0 }; won[n][k] += v; };
    const members = r.entries.filter(e => !isGuestEntry(e));
    const pot = members.length * (Number(r.jackpotPerMember) || 0);
    const p1 = Math.floor(pot * .5), p2 = Math.ceil(pot * .3), places = [p1, p2, Math.max(0, pot - p1 - p2)];
    const scored = members.map(e => { const g = parseGross(e.gross), h = parseHcp(e.hcp); return { name: e.name, gross: g != null ? g : (e.grossOnly ?? 0), net: g != null && h != null ? g - h : (e.netOnly ?? null) }; })
      .filter(x => x.net != null).sort((a, b) => a.net - b.net || a.gross - b.gross || a.name.localeCompare(b.name));
    for (let i = 0; i < scored.length;) {
      let j = i; while (j < scored.length && scored[j].net === scored[i].net) j++;
      let pool = 0; for (let p = i; p < j && p < 3; p++) pool += places[p];
      const share = Math.floor(pool / (j - i));
      for (let x = i; x < j; x++) add(scored[x].name, "jackpot", share);
      i = j;
    }
    const c = r.ctp || {};
    (c.holes || []).forEach(h => { if (h.name) add(h.name, "ctp", c.perHole || 0); });
    return won;
  }
  /* Season table: rounds, wins, top 3s, best net, par 3s won and winnings per player, like the full app's */
  const years = () => [...new Set([...D.rounds.map(r => r.date.slice(0, 4)), ...D.events.map(e => e.date.slice(0, 4))])].sort();
  function defaultYear() {
    const nx = nextEvent(), ny = nx ? nx.date.slice(0, 4) : (D.today || "").slice(0, 4);
    if (D.rounds.some(r => r.date.startsWith(ny))) return ny;
    const ys = D.rounds.map(r => r.date.slice(0, 4)).sort();
    return ys.length ? ys[ys.length - 1] : ny;
  }
  let lbYear = null;
  const curYear = () => years().includes(lbYear) ? lbYear : defaultYear();
  function season(year) {
    const rounds = D.rounds.filter(r => r.date.startsWith(year)).sort((a, b) => a.date.localeCompare(b.date));
    const st = {};
    const row = n => st[n] = st[n] || { name: n, rounds: 0, wins: 0, top3: 0, bestNet: null, ctps: 0, won: 0 };
    rounds.forEach(r => {
      r.entries.forEach(e => { row(e.name).rounds++; });
      leaderboard(r).members.forEach(m => {
        const s = row(m.name);
        if (m.net == null) return;
        if (m.place === 1) s.wins++;
        if (m.place <= 3) s.top3++;
        if (s.bestNet == null || m.net < s.bestNet) s.bestNet = m.net;
      });
      ((r.ctp || {}).holes || []).forEach(h => { if (h.name) row(h.name).ctps++; });
      Object.entries(winnings(r)).forEach(([n, w]) => { row(n).won += w.jackpot + w.ctp; });
    });
    return { rounds, list: Object.values(st).sort((a, b) => b.won - a.won || b.wins - a.wins || a.name.localeCompare(b.name)) };
  }

  /* ---------- loading ---------- */
  async function load(quiet) {
    const c = cfg();
    if (!c.url || !c.code) { D = null; return route(); }
    try {
      const res = await fetch(api("api/portal?c=" + encodeURIComponent(c.code)), { cache: "no-store" });
      const data = await res.json();
      if (res.status === 401) { localStorage.setItem("chPlayer", JSON.stringify({ url: c.url })); D = null; loadError = "That club code no longer works. Open the latest invite link from the group chat."; return route(); }
      if (!res.ok) throw new Error(data.error || "server error");
      loadError = "";
      setData(data);
    } catch (e) {
      loadError = D ? "Offline: showing what was saved last time." : "Couldn't reach the club's server. Check your connection and try again.";
    }
    if (!quiet || !document.activeElement.matches("input,select,textarea")) route();
  }
  function setData(data) {
    D = data; _hc.clear(); store.set("chPortal", data);
    if (me && !meIsGuest() && !memberList().some(p => p.name === me)) { me = ""; localStorage.removeItem("chSignupName"); }
  }

  /* ---------- header and routing ---------- */
  function header() {
    const tabs = $("#tabs");
    tabs.innerHTML = D ? [["events", "Events"], ["leaderboard", "Leaderboard"], ["handicaps", "Handicaps"]].map(([k, l]) => `<button data-ptab="${k}">${l}</button>`).join("") : "";
    tabs.classList.toggle("hidden", !D);
    const row = $(".hdrrow");
    if (!$("#pmMe")) { const b = document.createElement("button"); b.id = "pmMe"; b.className = "glass pm-me"; row.insertBefore(b, $("#themeBtn")); b.onclick = () => { whoOpen = true; route(); window.scrollTo(0, 0); }; }
    $("#pmMe").classList.toggle("hidden", !D);
    $("#pmMe").innerHTML = me ? avatar(me, 30) : `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="8" r="4"/><path d="M4 21c1.5-4 4.5-6 8-6s6.5 2 8 6"/></svg>`;
    $("#pmMe").title = me ? me : "Who are you?";
    const sync = $("#syncDot"); sync.classList.toggle("hidden", !loadError || !D); sync.textContent = loadError && D ? "offline" : "";
  }
  function route() {
    header();
    const [tab, arg] = (location.hash.slice(1) || "events").split("/").map(decodeURIComponent);
    document.querySelectorAll("#tabs button").forEach(b => b.classList.toggle("on", b.dataset.ptab === tab));
    if (!D) { $("#hdrSub").textContent = "Players"; $("#app").innerHTML = renderWelcome(); bindWelcome(); return measure(); }
    $("#hdrSub").textContent = me ? "Hi, " + me.split(" ")[0] : "Season " + (D.today || "").slice(0, 4);
    let html = loadError ? `<div class="pm-msg bad" style="margin-bottom:12px">${esc(loadError)}</div>` : "";
    if (whoOpen || (!me && !sessionStorage.getItem("chWhoSkipped") && tab === "events")) html += renderWho();
    if (tab === "leaderboard") html += renderLeaderboard(arg);
    else if (tab === "handicaps") html += renderHandicaps(arg);
    else html += renderEvents();
    $("#app").innerHTML = html;
    bind();
    measure();
  }
  function measure() { const h = $("#hdr"); if (h) document.documentElement.style.setProperty("--hdr-h", h.offsetHeight + "px"); }

  /* ---------- welcome (no invite yet) ---------- */
  function renderWelcome() {
    return `<div class="pm-narrow">
      <div class="card hero"><div class="kicker">Welcome</div><h2>Castle High Golf Club</h2>
        <p class="small" style="margin:0">See the schedule, sign up for tournaments, check results and see how your handicap is worked out.</p></div>
      <div class="card"><h2>Open your invite</h2>
        <p class="small muted" style="margin:0 0 10px">Tap the invite link from the club group chat, or paste it here.</p>
        <input id="pmInvite" placeholder="Paste the invite link" autocapitalize="off" autocorrect="off" spellcheck="false">
        <div class="row" style="margin-top:10px"><button class="btn primary block" id="pmInviteGo">Continue</button></div>
        <div id="pmInviteMsg">${loadError ? note(loadError) : ""}</div>
      </div>
      <p class="small muted" style="text-align:center">Running the club? <a href="?admin=1">Set up the full app on this device</a></p>
    </div>`;
  }
  function bindWelcome() {
    const go = $("#pmInviteGo"); if (!go) return;
    go.onclick = () => {
      const txt = $("#pmInvite").value.trim();
      let url, code;
      try {
        const u = new URL(txt.match(/https?:\/\/\S+/) ? txt.match(/https?:\/\/\S+/)[0] : txt);
        code = u.searchParams.get("c");
        url = u.searchParams.get("s") || (u.origin !== location.origin ? u.origin : cfg().url);
      } catch (e) {}
      const m = txt.match(/club code:\s*(\S+)\)?/i); if (!code && m) code = m[1].replace(/\)$/, "");
      if (!url || !code) { $("#pmInviteMsg").innerHTML = note("That doesn't look like the club's invite link. Copy the whole message from the group chat."); return; }
      store.set("chPlayer", { url: url.replace(/\/+$/, ""), code });
      load();
    };
  }

  /* ---------- who are you ---------- */
  function renderWho() {
    const opts = memberList().map(p => `<option${p.name === me ? " selected" : ""}>${esc(p.name)}</option>`).join("");
    const g = meIsGuest();
    return `<div class="pm-narrow card" id="pmWho"><h2>Who are you?</h2>
      <p class="small muted" style="margin:0">Pick your name so the app can sign you up and show your handicap. It's only remembered on this phone.</p>
      <select id="pmWhoSel" style="margin-top:10px"><option value="">Choose your name…</option>${opts}<option value="__guest"${g ? " selected" : ""}>I'm a guest (not a member)</option></select>
      <div id="pmGuest" class="${g ? "" : "hidden"}">
        <label class="f" style="margin-top:10px">Your name</label><input id="pmGName" autocomplete="name" placeholder="First and last name" value="${esc(guestInfo ? guestInfo.name : "")}">
        <label class="f" style="margin-top:10px">Member who invited you</label>
        <select id="pmGRef"><option value="">Choose…</option>${memberList().map(p => `<option${guestInfo && guestInfo.referredBy === p.name ? " selected" : ""}>${esc(p.name)}</option>`).join("")}</select>
        <p class="small muted" style="margin:6px 0 0">Guests can play once the host approves.</p>
      </div>
      <div id="pmWhoMsg"></div>
      <div class="row" style="margin-top:12px"><button class="btn primary grow" id="pmWhoGo">Save</button><button class="btn grow" id="pmWhoSkip">${me ? "Cancel" : "Not now"}</button></div>
    </div>`;
  }
  function bindWho() {
    const sel = $("#pmWhoSel"); if (!sel) return;
    sel.onchange = () => $("#pmGuest").classList.toggle("hidden", sel.value !== "__guest");
    $("#pmWhoSkip").onclick = () => { sessionStorage.setItem("chWhoSkipped", "1"); whoOpen = false; route(); };
    $("#pmWhoGo").onclick = () => {
      const v = sel.value; if (!v) return;
      if (v === "__guest") {
        const n = $("#pmGName").value.replace(/\s+/g, " ").trim(), ref = $("#pmGRef").value, p = playerByName(n);
        if (p && isMember(p) && !p.archived) return $("#pmWhoMsg").innerHTML = note(`${p.name} is a member. Pick the name from the list above.`);
        if (n.length < 2 || !/[A-Za-z]/.test(n)) return $("#pmWhoMsg").innerHTML = note("Please enter your first and last name.");
        if (!ref) return $("#pmWhoMsg").innerHTML = note("Please choose the member who invited you.");
        guestInfo = { name: p ? p.name : n, referredBy: ref }; store.set("chGuest", guestInfo); me = guestInfo.name;
      } else me = v;
      localStorage.setItem("chSignupName", me);
      whoOpen = false; route();
    };
  }

  /* ---------- Events ---------- */
  function myStatus(ev) {
    if (!me) return null;
    const k = me.toLowerCase();
    const s = (ev.signedUp || []).find(x => x.name.toLowerCase() === k); if (s) return { status: "in", tee: s.tee };
    const pd = (ev.pending || []).find(x => x.name.toLowerCase() === k); if (pd) return { status: "pending", tee: pd.tee };
    if ((ev.notApproved || []).some(n => n.toLowerCase() === k)) return { status: "declined" };
    if ((ev.declined || []).some(n => n.toLowerCase() === k)) return { status: "out" };
    return null;
  }
  function teeChoices(ev) {
    const c = courseByName(ev.course), forMe = c ? WHS.teesFor(c, genderOf(meP())) : [];
    const all = ev.tees && ev.tees.length ? ev.tees : [defTee()];
    const list = all.filter(t => !forMe.length || forMe.includes(t));
    return list.length ? list : all;
  }
  function pickTee(ev) {
    const names = teeChoices(ev), st = myStatus(ev), p = meP();
    return [st && st.tee, p ? p.tee : localStorage.getItem("chSignupTee"), defTee()].find(v => v && names.includes(v)) || names[0];
  }
  function expectedCH(ev, tee) {
    const p = meP(); if (!isMember(p)) return null;
    const c = ratedTee(ev.course, tee, genderOf(p)), h = hcpOf(p);
    return c && h.index != null ? WHS.courseHandicap(h.index, c) : null;
  }
  const chLine = ch => ch != null ? `Your course handicap from these tees: <b>${chLabel(ch)}</b>` : "";
  function statusPill(ev, st, first) {
    if (!ev.open) return `<span class="pill">Sign-up closed</span>`;
    if (st) return ({ in: `<span class="pill ok">You're in</span>`, pending: `<span class="pill warn">Waiting for approval</span>`, declined: `<span class="pill bad">Not approved</span>`, out: `<span class="pill bad">Not playing</span>` })[st.status];
    return first ? `<span class="pill warn">Next up</span>` : "";
  }
  function renderEvents() {
    const up = upcoming(), past = D.events.filter(e => e.played || e.date < D.today).reverse();
    let html = `<div class="pm-narrow">`;
    if (!up.length) html += `<div class="card"><h2>No upcoming tournaments</h2><p class="muted" style="margin:0">Nothing is on the schedule yet. Check back later.</p></div>`;
    up.forEach((ev, i) => {
      const st = myStatus(ev), ins = ev.signedUp || [], outs = ev.declined || [], pend = ev.pending || [];
      const head = `<div class="pm-evhead"><div class="pm-date"><b>${dateObj(ev.date).getDate()}</b><span>${dateObj(ev.date).toLocaleDateString(undefined, { month: "short" }).toUpperCase()}</span></div>
        <div class="grow"><h2 style="margin:0">${esc(ev.course)}</h2><div class="small muted">${esc(fmtLong(ev.date))}${ev.teeTime ? " · " + esc(ev.teeTime) : ""}</div></div><div>${statusPill(ev, st, i === 0)}</div></div>`;
      if (i > 0 && !expanded.has(ev.date)) {
        html += `<div class="card pm-ev" data-date="${esc(ev.date)}">${head}
          <div class="small muted" style="margin-top:8px">${ins.length ? plural(ins.length, "player") + " signed up" : "Nobody signed up yet"}${pend.length ? ` · <b>${plural(pend.length, "guest")} waiting for approval</b>` : ""}</div>
          <button class="btn block" style="margin-top:10px" data-act="open">${ev.open ? (st ? "Change or see who's playing" : "Sign up or decline") : "See who's playing"}</button></div>`;
        return;
      }
      const tees = teeChoices(ev), tee = pickTee(ev);
      html += `<div class="card pm-ev" data-date="${esc(ev.date)}">${head}
        ${ev.feeEst ? `<div class="small" style="margin-top:8px">💵 Green fee about ${money(ev.feeEst)} <span class="muted">(estimated)</span></div>` : ""}
        <div class="small muted" style="margin-top:8px">${ev.open ? "Sign up by " + esc(fmtLong(ev.deadline)) + "." : "Sign-up closed " + esc(fmtLong(ev.deadline)) + ". Contact Chris to make changes."}</div>
        ${ev.open ? (!me ? `<button class="btn primary block" style="margin-top:12px" data-act="who">Choose your name to sign up</button>` : `
          <div class="small" style="margin-top:12px">${meIsGuest() ? `Asking to play as a guest of <b>${esc(guestInfo.referredBy)}</b>: <b>${esc(me)}</b>` : `Signing up as <b>${esc(me)}</b>`} · <button class="linkbtn" data-act="who">change</button></div>
          <label class="f" style="margin-top:10px">Tees</label>
          <select class="pm-tee">${tees.map(t => `<option${t === tee ? " selected" : ""}>${esc(t)}</option>`).join("")}</select>
          <div class="small muted pm-ch" style="margin-top:6px">${chLine(expectedCH(ev, tee))}</div>
          <div class="row" style="margin-top:12px"><button class="btn primary grow" data-act="in">${st && st.status !== "out" && st.status !== "declined" ? "Update" : meIsGuest() ? "Ask to play" : "I'm in"}</button><button class="btn grow pm-out" data-act="out">Can't make it</button></div>`) : ""}
        <div class="pm-fl">${flash[ev.date] ? note(flash[ev.date][0], flash[ev.date][1]) : ""}</div>
        <h3>${ins.length ? `Playing (${ins.length})` : "Nobody has signed up yet"}</h3>
        ${ins.length ? `<div class="pm-people">${ins.map(x => withAv(x.name, (x.guest ? ` <span class="small muted">guest</span>` : "") + (x.tee && x.tee !== defTee() ? ` <span class="small muted">${esc(x.tee)}</span>` : ""))).join("")}</div>` : ""}
        ${pend.length ? `<h3>Guests waiting for approval (${pend.length})</h3>${hostPin
          ? pend.map(x => `<div class="pm-hostrow">${withAv(x.name, `<br><span class="small muted">invited by ${esc(x.referredBy || "?")}</span>`)}<span class="grow"></span><button class="btn sm primary" data-host="1" data-key="${esc(x.key)}">Approve</button><button class="btn sm" data-host="0" data-key="${esc(x.key)}">Decline</button></div>`).join("")
          : `<div class="pm-people">${pend.map(x => withAv(x.name, ` <span class="small muted">guest of ${esc(x.referredBy || "?")}</span>`)).join("")}</div>`}` : ""}
        ${outs.length ? `<details class="pm-details"><summary>Can't make it (${outs.length})</summary><div class="pm-people">${outs.map(n => withAv(n)).join("")}</div></details>` : ""}
      </div>`;
    });
    html += `<p class="small muted" style="text-align:center;margin:4px 0 16px">${hostPin ? `Host mode is on: you can approve guests. <button class="linkbtn" data-act="hostoff">Turn off</button>` : `Hosting an event? <button class="linkbtn" data-act="hoston">Approve guests</button>`}</p>`;
    if (past.length) html += `<div class="card"><h2>Completed</h2>${past.map(ev => `<a class="pm-item" href="#leaderboard/${esc(ev.date)}"><div class="pm-date sm"><b>${dateObj(ev.date).getDate()}</b><span>${dateObj(ev.date).toLocaleDateString(undefined, { month: "short" }).toUpperCase()}</span></div><div class="grow"><div>${esc(ev.course)}</div><div class="small muted">${esc(fmtDay(ev.date))}${roundOn(ev.date) ? ` · ${plural(roundOn(ev.date).entries.length, "player")}` : " · no results"}</div></div><span class="chev">›</span></a>`).join("")}</div>`;
    return html + `</div>`;
  }
  function bindEvents() {
    document.querySelectorAll(".pm-ev").forEach(card => {
      const ev = D.events.find(e => e.date === card.dataset.date);
      const sel = card.querySelector(".pm-tee");
      if (sel) sel.onchange = () => { card.querySelector(".pm-ch").innerHTML = chLine(expectedCH(ev, sel.value)); };
      card.querySelectorAll("button[data-act]").forEach(b => b.onclick = () => {
        const a = b.dataset.act;
        if (a === "who") { whoOpen = true; route(); window.scrollTo(0, 0); }
        else if (a === "open") { expanded.add(ev.date); route(); }
        else send(ev, card, a);
      });
      card.querySelectorAll("button[data-host]").forEach(b => b.onclick = () => hostDecide(ev, card, b.dataset.key, b.dataset.host === "1"));
    });
    const on = document.querySelector("[data-act=hoston]"), off = document.querySelector("[data-act=hostoff]");
    if (on) on.onclick = hostOn;
    if (off) off.onclick = () => { hostPin = ""; localStorage.removeItem("chHostPin"); route(); };
  }
  async function post(path, body) {
    const res = await fetch(api(path), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(Object.assign({ code: cfg().code }, body)) });
    return { res, data: await res.json() };
  }
  async function send(ev, card, status) {
    if (!me) { whoOpen = true; return route(); }
    const tee = card.querySelector(".pm-tee").value, g = meIsGuest();
    card.querySelectorAll("button[data-act]").forEach(b => b.disabled = true);
    try {
      const { res, data } = await post("api/signup", { date: ev.date, name: me, status, tee, portal: true, guest: g, referredBy: g ? guestInfo.referredBy : undefined });
      if (!res.ok) { card.querySelector(".pm-fl").innerHTML = note(data.error || "Something went wrong. Please try again."); card.querySelectorAll("button[data-act]").forEach(b => b.disabled = false); return; }
      localStorage.setItem("chSignupTee", tee);
      expanded.add(ev.date);
      const now = data.events.find(e => e.date === ev.date) || {};
      const waiting = (now.pending || []).some(x => x.name.toLowerCase() === me.toLowerCase());
      flash[ev.date] = [status === "in" && waiting ? `Thanks, ${me.split(" ")[0]}. Your request is with the host. Check back here to see when it's approved.`
        : status === "in" ? `You're signed up from the ${tee} tees, ${me.split(" ")[0]}. See you on ${fmtDay(ev.date)}!` : "Got it, you're marked as not playing.", true];
      setData(data); route();
    } catch (e) {
      card.querySelector(".pm-fl").innerHTML = note("Couldn't reach the club's server. Please try again in a bit.");
      card.querySelectorAll("button[data-act]").forEach(b => b.disabled = false);
    }
  }
  async function hostOn() {
    const pin = (prompt("Host PIN (from Chris):") || "").trim(); if (!pin) return;
    try {
      const { res, data } = await post("api/host", { pin });
      if (!res.ok) { alert(data.error || "That didn't work."); return; }
      hostPin = pin; localStorage.setItem("chHostPin", pin); setData(data); route(); toast("Host mode on");
    } catch (e) { alert("Couldn't reach the club's server."); }
  }
  async function hostDecide(ev, card, key, approve) {
    card.querySelectorAll("button[data-host]").forEach(b => b.disabled = true);
    try {
      const { res, data } = await post("api/host", { pin: hostPin, date: ev.date, key, approve });
      if (res.status === 403) { hostPin = ""; localStorage.removeItem("chHostPin"); }
      if (!res.ok) { flash[ev.date] = [data.error || "Something went wrong.", false]; return load(); }
      const g = (ev.pending || []).find(x => x.key === key);
      flash[ev.date] = [`${g ? g.name : "Guest"} ${approve ? "approved and added to the playing list" : "declined"}.`, true];
      expanded.add(ev.date); setData(data); route();
    } catch (e) { card.querySelector(".pm-fl").innerHTML = note("Couldn't reach the club's server."); card.querySelectorAll("button[data-host]").forEach(b => b.disabled = false); }
  }

  /* ---------- Leaderboard: season table + each event's results ---------- */
  function renderLeaderboard(date) {
    const r = date && roundOn(date);
    const played = D.events.filter(e => roundOn(e.date) && e.date.startsWith(curYear())).reverse();
    if (r) return `<div class="pm-narrow">${renderResult(r)}</div>`;
    const year = curYear(), sz = season(year), mine = (me || "").toLowerCase(), ys = years();
    let html = ys.length > 1 ? `<div class="seg" style="margin-bottom:12px">${ys.map(y => `<button class="${y === year ? "on" : ""}" data-year="${y}">${y}</button>`).join("")}</div>` : "";
    html += `<div class="card"><h2>${esc(year)} season</h2>`;
    if (!sz.list.length) html += `<p class="muted" style="margin:0">No results in ${esc(year)} yet.</p>`;
    else html += `<div class="pm-scroll"><table class="pm-season seasontbl"><thead><tr><th class="pm-stick">Player</th><th class="num">Rds</th><th class="num">W</th><th class="num">T3</th><th class="num">Best</th><th class="num">P3</th><th class="num">Won</th></tr></thead><tbody>
      ${sz.list.map(x => `<tr class="${x.name.toLowerCase() === mine ? "pm-me-row" : ""}"><td class="pm-stick">${withAv(x.name)}</td><td class="num">${x.rounds}</td><td class="num">${x.wins || ""}</td><td class="num">${x.top3 || ""}</td><td class="num">${x.bestNet ?? "—"}</td><td class="num">${x.ctps || ""}</td><td class="num">${x.won ? money(x.won) : ""}</td></tr>`).join("")}
      </tbody></table></div>
      <p class="small muted" style="margin:8px 0 0">Rds = rounds · W = wins · T3 = top 3 finishes · Best = best net · P3 = par 3s won (closest to the pin) · Won = jackpot and CTP winnings.</p>`;
    html += `</div>`;
    html += `<div class="card"><h2>${esc(curYear())} events</h2>${played.length ? played.map(e => `<a class="pm-item" href="#leaderboard/${esc(e.date)}"><div class="pm-date sm"><b>${dateObj(e.date).getDate()}</b><span>${dateObj(e.date).toLocaleDateString(undefined, { month: "short" }).toUpperCase()}</span></div><div class="grow"><div>${esc(e.course)}</div><div class="small muted">${esc(fmtDay(e.date))} · ${plural(roundOn(e.date).entries.length, "player")}</div></div><span class="chev">›</span></a>`).join("") : `<p class="muted" style="margin:0">No tournaments have been played yet.</p>`}</div>`;
    return html;
  }
  function renderResult(r) {
    const lb = leaderboard(r), mine = (me || "").toLowerCase(), medals = ["🥇", "🥈", "🥉"], won = winnings(r);
    const ctp = r.ctp || {}, holes = ctp.holes || [];
    return `<div class="card">
      <a class="linkbtn" href="#leaderboard">‹ Leaderboard</a>
      <h2 style="margin-top:8px">${esc(r.course)}</h2><div class="muted small">${esc(fmtLong(r.date))}</div>
      ${lb.members.length ? `<h3>Net results</h3><div class="pm-scroll"><table><thead><tr><th>Pos</th><th>Player</th><th class="num">Gross</th><th class="num">HCP</th><th class="num">Net</th><th class="num">Won</th></tr></thead><tbody>
        ${lb.members.map(m => `<tr class="${m.name.toLowerCase() === mine ? "pm-me-row" : ""}"><td style="white-space:nowrap">${m.place <= 3 ? `<span class="medal">${medals[m.place - 1]}</span> ` : ""}${esc(m.pos)}</td><td>${withAv(m.name, m.tee && m.tee !== defTee() ? ` <span class="small muted">${esc(m.tee)}</span>` : "")}</td><td class="num">${m.gross ?? "—"}</td><td class="num">${chLabel(m.hcp)}</td><td class="num"><b>${m.net ?? "—"}</b></td><td class="num">${won[m.name] && won[m.name].jackpot ? money(won[m.name].jackpot) : ""}</td></tr>`).join("")}</tbody></table></div>` : ""}
      ${lb.guests.length ? `<h3>Guests</h3><table><tbody>${lb.guests.map(g => `<tr><td>${withAv(g.name)}</td><td class="num">${g.gross}</td></tr>`).join("")}</tbody></table>` : ""}
      ${holes.length ? `<h3>Closest to the pin</h3>
        <p class="small muted" style="margin:0 0 6px">Pot ${money(ctp.pot)}: ${money(ctp.perPlayer)} × ${ctp.field} players${ctp.carryIn ? ` + ${money(ctp.carryIn)} carried in` : ""}, split across the holes with a winner${ctp.perHole ? `, <b>${money(ctp.perHole)} per hole</b>` : ""}.</p>
        <table><thead><tr><th>Hole</th><th>Winner</th><th class="num">Won</th></tr></thead><tbody>${holes.map(x => `<tr class="${x.name && x.name.toLowerCase() === mine ? "pm-me-row" : ""}"><td>${esc(x.hole)}</td><td>${x.name ? withAv(x.name) : `<span class="muted">No winner</span>`}</td><td class="num">${x.name ? money(ctp.perHole) : "—"}</td></tr>`).join("")}</tbody></table>
        ${ctp.left ? `<p class="small muted" style="margin:8px 0 0">${money(ctp.left)} left over goes to the ${esc(ctp.leftTo)}.</p>` : ""}` : ""}
    </div>`;
  }

  /* ---------- Handicaps ---------- */
  function renderHandicaps(id) {
    const members = memberList(), mp = meP();
    if (!id && window.innerWidth >= 760) id = (isMember(mp) ? mp : members[0] || {}).id;
    const p = id && playerById(id);
    const list = `<div class="card"><h2>Handicaps</h2>
      <p class="small muted" style="margin:0 0 6px">Worked out the World Handicap System way from club tournament rounds. Tap a name to see how.</p>
      ${isMember(mp) && mp.id !== id ? `<a class="linkbtn small" href="#handicaps/${esc(mp.id)}">See mine</a>` : ""}
      <table><thead><tr><th>Player</th><th class="num">Index</th><th class="num">Rounds</th></tr></thead><tbody>
      ${members.map(x => { const h = hcpOf(x); return `<tr class="pm-click${x.id === id ? " pm-sel" : ""}${mp && x.id === mp.id ? " pm-me-row" : ""}" data-id="${esc(x.id)}"><td>${withAv(x.name)}</td><td class="num"><b>${idx(h.index)}</b>${h.provisional && h.index != null ? ` <span class="small muted">start</span>` : ""}</td><td class="num">${h.rounds}</td></tr>`; }).join("")}
      </tbody></table></div>`;
    return `<div class="pm-split${p ? " has-detail" : ""}"><div class="pm-list">${list}</div><div class="pm-side">${p ? playerDetail(p) : ""}</div></div>`;
  }
  function playerDetail(p) {
    const h = hcpOf(p), g = genderOf(p), ev = nextEvent();
    const scored = h.rows.filter(r => r.diff != null), skipped = h.rows.filter(r => r.skipped);
    const win = scored.slice(-20), counted = win.filter(r => r.counted), n = win.length;
    const TABLE = { 3: [1, -2], 4: [1, -1], 5: [1, 0], 6: [2, -1], 7: [2, 0], 8: [2, 0], 9: [3, 0], 10: [3, 0], 11: [3, 0], 12: [4, 0], 13: [4, 0], 14: [4, 0], 15: [5, 0], 16: [5, 0], 17: [6, 0], 18: [6, 0], 19: [7, 0], 20: [8, 0] };
    let html = `<div class="card"><a class="linkbtn pm-back" href="#handicaps">‹ All players</a>
      <div class="row" style="margin-top:6px">${avatar(p.name, 52)}<div class="grow"><h2 style="margin:0">${esc(p.name)}</h2>
      <div class="muted small">${h.index == null ? "No handicap index yet" : h.provisional ? "Starting index, carried over from Squabbit" : `Index from ${plural(h.rounds, "club round")}`}</div></div><div class="pm-big">${idx(h.index)}</div></div>`;
    if (ev && h.index != null) {
      const s = (ev.signedUp || []).find(x => x.name.toLowerCase() === p.name.toLowerCase());
      const c = ratedTee(ev.course, (s && s.tee) || p.tee || defTee(), g);
      if (c) {
        const par = WHS.coursePar(c), ch = WHS.courseHandicap(h.index, c);
        html += `<h3>Next tournament: ${esc(ev.course)}, ${esc(fmtDay(ev.date))}</h3>
          <div>Course handicap from the ${esc(c.tee)} tees${g === "F" ? " (women's)" : ""}: <b>${chLabel(ch)}</b></div>
          <div class="pm-formula">Index × Slope ÷ 113 + (Rating − Par)<br>${idx(h.index)} × ${c.slope} ÷ 113 + (${c.rating.toFixed(1)} − ${par}) = ${n1(h.index * c.slope / 113 + c.rating - par)} → <b>${chLabel(ch)}</b></div>`;
      }
    }
    html += `<h3>How the index is worked out</h3>`;
    if (!scored.length) {
      html += `<p class="small" style="margin:0">${h.index != null ? `There are no rated club rounds for ${esc(p.name.split(" ")[0])} yet, so the starting index of ${idx(h.index)} is used.` : "There are no rated club rounds yet."} After 3 rounds the club's own index takes over.</p>`;
    } else {
      const last = scored[scored.length - 1], lc = ratedTee(last.course, last.tee, last.gender);
      html += `<ol class="pm-steps small">
        <li><b>Adjusted gross.</b> Each round's score is capped at net double bogey on every hole (par + 2 + any strokes received), so one blow-up hole can't spoil the index. Rounds without hole-by-hole scores use the gross as it is.</li>
        <li><b>Score differential</b> for each round: how the score compares to what a scratch golfer is expected to shoot on that course.
          <div class="pm-formula">113 ÷ Slope × (Adjusted gross − Rating)<br>Latest round, ${esc(last.course)} ${esc(fmtShort(last.date))}:<br>113 ÷ ${lc.slope} × (${last.ags} − ${lc.rating.toFixed(1)}) = <b>${last.diff.toFixed(1)}</b></div></li>
        <li><b>Best of the most recent.</b> Only the last 20 rounds count. ${n >= 20 ? "The best 8 differentials of those 20 are averaged." : n >= 3 ? `With ${n} rounds, the best ${TABLE[n][0]} ${TABLE[n][0] === 1 ? "is" : "are"} used${TABLE[n][1] ? `, then ${-TABLE[n][1]} is taken off` : ""}. (With 20 rounds it's the best 8.)` : `It takes 3 rounds to get an index${h.index != null ? `; until then the starting index of ${idx(h.index)} is used` : ""}.`}
          ${counted.length ? `<div class="pm-formula">(${counted.map(r => r.diff.toFixed(1)).join(" + ")}) ÷ ${counted.length} = ${n1(counted.reduce((a, r) => a + r.diff, 0) / counted.length)}${n >= 3 && TABLE[n][1] ? ` − ${-TABLE[n][1]}` : ""} → <b>${idx(h.index)}</b></div>` : ""}</li>
      </ol>`;
    }
    if (h.rows.length) {
      html += `<h3>Round history</h3><p class="small muted" style="margin:0 0 6px"><span class="pm-badge">✓</span> counts toward the index now · Adj = adjusted gross${scored.some(r => r.capped) ? " (* capped at net double bogey)" : ""} · grey rounds are older than the last 20 · small numbers under the course are its rating / slope</p>
      <div class="pm-scroll"><table><thead><tr><th>Date</th><th>Course</th><th class="num">Gross</th><th class="num">Adj</th><th class="num">Diff</th><th></th></tr></thead><tbody>
      ${[...h.rows].reverse().map(r => {
        const c = r.skipped ? null : ratedTee(r.course, r.tee, r.gender);
        return `<tr class="${r.counted ? "pm-count" : ""}${r.diff != null && !r.inWindow ? " pm-dim" : ""}">
          <td style="white-space:nowrap">${esc(fmtShort(r.date))}${r.source ? `<div class="small muted">${esc(r.source)}</div>` : ""}</td>
          <td>${esc(r.course.replace(/ (GC|CC)$/, ""))}${r.tee && r.tee !== defTee() ? ` <span class="small muted">${esc(r.tee)}</span>` : ""}${c ? `<div class="small muted">${c.rating.toFixed(1)} / ${c.slope}</div>` : ""}</td>
          <td class="num">${r.gross ?? "—"}</td><td class="num">${r.ags != null ? r.ags + (r.capped ? "*" : "") : "—"}</td>
          <td class="num pm-diff">${r.diff != null ? r.diff.toFixed(1) : `<span class="small muted">${esc(r.skipped)}</span>`}</td>
          <td>${r.counted ? `<span class="pm-badge">✓</span>` : ""}</td></tr>`;
      }).join("")}</tbody></table></div>`;
      if (skipped.length) html += `<p class="small muted">${plural(skipped.length, "round")} can't be used because the course or tee has no rating yet.</p>`;
    }
    return html + `</div>`;
  }

  function bind() {
    bindWho(); bindEvents();
    document.querySelectorAll("button[data-year]").forEach(b => b.onclick = () => { lbYear = b.dataset.year; route(); });
    document.querySelectorAll("tr.pm-click").forEach(tr => tr.onclick = () => { location.hash = "#handicaps/" + tr.dataset.id; });
  }

  /* ---------- start ---------- */
  document.body.classList.add("pmode");
  document.title = "Castle High Golf Club";
  $("#tabs").addEventListener("click", e => { const b = e.target.closest("button[data-ptab]"); if (b) { location.hash = "#" + b.dataset.ptab; } });
  window.addEventListener("hashchange", () => { route(); window.scrollTo(0, 0); });
  window.addEventListener("resize", measure);
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible" && D) load(true); });
  document.addEventListener("DOMContentLoaded", () => {
    CH_THEME.apply();
    const tb = $("#themeBtn"); if (tb) tb.onclick = () => CH_THEME.cycle(toast);
    if (sessionStorage.getItem("chPreviewPlayers") === "1") {
      const b = document.createElement("div");
      b.className = "pm-preview"; b.innerHTML = `Players' view preview · <button class="linkbtn" id="pmExit">Back to the full app</button>`;
      document.body.appendChild(b);
      $("#pmExit").onclick = () => { sessionStorage.removeItem("chPreviewPlayers"); location.reload(); };
    }
    route();
    load();
    if ("serviceWorker" in navigator && location.protocol.startsWith("http")) navigator.serviceWorker.register("sw.js").catch(() => {});
  });
})();
