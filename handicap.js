/* Castle High handicaps: World Handicap System (WHS) maths, using only club tournament rounds.
   Plain functions with no app state, so they can be tested on their own (see tests/handicap.test.js).

   A course record looks like: { name, rating: 70.1, slope: 121, par: [4,5,...18 values], si: [7,3,...18 values] }
   A round record looks like:   { date: "2026-10-03", course: "Royal Kunia CC", holes: [5,4,...] or null, gross: 88 }
*/
(function (root) {
  "use strict";

  const round1 = n => Math.round(n * 10) / 10;

  /* A course can be used for handicaps once it has a rating and slope. Par and stroke index per hole
     are needed for the net double bogey cap; without them the gross is used as it is. */
  function courseReady(c) {
    return !!c && Number(c.rating) > 0 && Number(c.slope) >= 55 && Number(c.slope) <= 155;
  }
  function hasHoleData(c) {
    return !!c && Array.isArray(c.par) && c.par.length === 18 && c.par.every(p => p >= 3 && p <= 6)
      && Array.isArray(c.si) && c.si.length === 18 && [...c.si].sort((a, b) => a - b).every((v, i) => v === i + 1);
  }
  const coursePar = c => hasHoleData(c) ? c.par.reduce((a, b) => a + b, 0) : (Number(c.parTotal) || 72);

  /* Course handicap = Index × Slope / 113 + (Course rating − Par), rounded to a whole number.
     A plus index (better than scratch) is stored as a negative number. */
  function courseHandicap(index, c) {
    if (index == null || !courseReady(c)) return null;
    const v = index * Number(c.slope) / 113 + (Number(c.rating) - coursePar(c));
    return Math.round(v + 1e-9);
  }

  /* Strokes a player gets on each hole for a given course handicap (negative = gives strokes back). */
  function strokesByHole(ch, c) {
    const out = new Array(18).fill(0);
    if (ch == null || !hasHoleData(c)) return out;
    for (let h = 0; h < 18; h++) {
      const si = c.si[h];
      if (ch >= 0) out[h] = Math.floor(ch / 18) + (si <= ch % 18 ? 1 : 0);
      else out[h] = si > 18 + ch ? -1 : 0;      // plus handicap: give back on the easiest holes (SI 18, 17, ...)
    }
    return out;
  }

  /* Adjusted gross score: each hole capped at net double bogey (par + 2 + strokes received).
     With no index yet, the cap is par + 5. Without hole scores (or hole data), the gross is used as it is. */
  function adjustedGross(rnd, c, indexBefore) {
    const holes = Array.isArray(rnd.holes) && rnd.holes.length === 18 && rnd.holes.every(v => v > 0) ? rnd.holes : null;
    if (!holes || !hasHoleData(c)) {
      const g = Number(rnd.gross);
      return g > 0 ? { ags: g, capped: false, holesUsed: false } : null;
    }
    const ch = indexBefore == null ? null : courseHandicap(indexBefore, c);
    const strokes = strokesByHole(ch, c);
    let ags = 0, capped = false;
    holes.forEach((s, h) => {
      const max = ch == null ? c.par[h] + 5 : c.par[h] + 2 + strokes[h];
      if (s > max) capped = true;
      ags += Math.min(s, max);
    });
    return { ags, capped, holesUsed: true };
  }

  /* Score differential = 113 / Slope × (Adjusted gross − Course rating), to one decimal. */
  function differential(ags, c) {
    return round1(113 / Number(c.slope) * (ags - Number(c.rating)));
  }

  /* How many of the lowest differentials count, and the adjustment, by number of rounds (WHS Rule 5.2). */
  const TABLE = [null, null, null, [1, -2], [1, -1], [1, 0], [2, -1], [2, 0], [2, 0], [3, 0], [3, 0], [3, 0],
    [4, 0], [4, 0], [4, 0], [5, 0], [5, 0], [6, 0], [6, 0], [7, 0], [8, 0]];

  /* Index from a list of differentials ordered oldest → newest. Returns null with fewer than 3. */
  function indexFrom(diffs) {
    const recent = diffs.slice(-20);
    const row = TABLE[recent.length];
    if (!row) return null;
    const [n, adj] = row;
    const used = recent.map((d, i) => ({ d, i })).sort((a, b) => a.d - b.d || b.i - a.i).slice(0, n);
    const avg = used.reduce((a, x) => a + x.d, 0) / n;
    return { index: Math.min(54, round1(avg + adj)), counted: used.map(x => x.i + (diffs.length - recent.length)) };
  }

  /* Walk a player's rounds in date order, computing each round's differential with the index they had going in.
     startIndex (optional) is used until they have 3 club rounds, e.g. their current Squabbit or GHIN index. */
  /* The rating, slope, par and stroke index for one tee and gender at a course.
     course.teeSets = [{ name: "White", m: { rating, slope }, w: { rating, slope } }, ...]; course.siW = women's stroke index.
     Older course records with a single rating/slope are treated as one men's tee. Returns null if that tee/gender isn't rated. */
  function teeSetsOf(c) {
    if (!c) return [];
    if (Array.isArray(c.teeSets) && c.teeSets.length) return c.teeSets;
    return Number(c.rating) > 0 ? [{ name: c.tees || "White", m: { rating: c.rating, slope: c.slope } }] : [];
  }
  function teeCourse(c, tee, gender) {
    const sets = teeSetsOf(c);
    const t = sets.find(x => x.name === tee) || null;
    const r = t && (gender === "F" ? t.w : t.m);
    if (!r || !(Number(r.rating) > 0)) return null;
    const si = gender === "F" && Array.isArray(c.siW) && c.siW.length === 18 ? c.siW : c.si;
    return { name: c.name, tee: t.name, rating: Number(r.rating), slope: Number(r.slope), par: c.par, si, parTotal: c.parTotal };
  }
  /* Tees a player of this gender can play (those with a rating for that gender) */
  const teesFor = (c, gender) => teeSetsOf(c).filter(t => { const r = gender === "F" ? t.w : t.m; return r && Number(r.rating) > 0; }).map(t => t.name);

  /* rounds: [{ date, course, gross, holes }]; resolve(round) → the rated course for that round (see teeCourse),
     or pass an array of plain course records as before. */
  function history(rounds, resolve, startIndex) {
    const byName = Array.isArray(resolve) ? (r => resolve.find(c => c.name === r.course)) : resolve;
    const sorted = [...rounds].sort((a, b) => a.date.localeCompare(b.date));
    const rows = [];
    let current = startIndex == null ? null : startIndex;
    for (const r of sorted) {
      const c = byName(r);
      if (!courseReady(c)) { rows.push({ ...r, skipped: "no rating for that course or tee yet" }); continue; }
      const adj = adjustedGross(r, c, current);
      if (!adj) { rows.push({ ...r, skipped: "no gross score" }); continue; }
      const diff = differential(adj.ags, c);
      rows.push({ ...r, indexBefore: current, ags: adj.ags, capped: adj.capped, holesUsed: adj.holesUsed, diff });
      const res = indexFrom(rows.filter(x => x.diff != null).map(x => x.diff));
      if (res) current = res.index;
    }
    const scored = rows.filter(x => x.diff != null);
    const res = indexFrom(scored.map(x => x.diff));
    if (res) res.counted.forEach(i => { scored[i].counted = true; });
    // Only the last 20 can count; mark which are in the window
    scored.slice(-20).forEach(x => { x.inWindow = true; });
    return {
      index: res ? res.index : (startIndex == null ? null : startIndex),
      provisional: !res,
      rounds: scored.length,
      rows
    };
  }

  const api = { teeSetsOf, teeCourse, teesFor, courseReady, hasHoleData, coursePar, courseHandicap, strokesByHole, adjustedGross, differential, indexFrom, history };
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.WHS = api;
})(typeof self !== "undefined" ? self : this);
