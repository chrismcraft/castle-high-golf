// Run: node --test tests/handicap.test.js
const test = require("node:test");
const assert = require("node:assert/strict");
const W = require("../handicap.js");

const PAR = [4,4,3,5,4,4,3,4,5, 4,4,3,5,4,4,3,4,5];           // par 72
const SI  = [1,11,17,5,9,3,15,13,7, 2,12,18,6,10,4,16,14,8];
const C = { name: "Test CC", rating: 71.2, slope: 130, par: PAR, si: SI };

test("course handicap = index × slope/113 + (rating − par), rounded", () => {
  assert.equal(W.courseHandicap(12.4, C), 13);        // 14.265 − 0.8 = 13.47
  assert.equal(W.courseHandicap(0, C), -1);           // −0.8 → −1 (a plus 1)
  assert.equal(W.courseHandicap(null, C), null);
  assert.equal(W.courseHandicap(10, { name: "x" }), null);
});

test("strokes by hole follow stroke index, including plus handicaps", () => {
  const s20 = W.strokesByHole(20, C);
  assert.equal(s20[0], 2);   // SI 1
  assert.equal(s20[9], 2);   // SI 2
  assert.equal(s20[5], 1);   // SI 3
  assert.equal(s20.reduce((a, b) => a + b, 0), 20);
  const sPlus = W.strokesByHole(-2, C);
  assert.equal(sPlus[11], -1); // SI 18
  assert.equal(sPlus[2], -1);  // SI 17
  assert.equal(sPlus.reduce((a, b) => a + b, 0), -2);
});

test("net double bogey caps each hole; par + 5 with no index", () => {
  const holes = [...PAR]; holes[0] = 10;           // a 10 on the hardest par 4
  const gross = holes.reduce((a, b) => a + b, 0);  // 78
  const a = W.adjustedGross({ holes, gross }, C, 17.4); // CH = 17.4×130/113 − 0.8 = 19.2 → 19: SI 1 gets 2
  assert.equal(a.ags, gross - 10 + 8);
  assert.equal(a.capped, true);
  const b = W.adjustedGross({ holes, gross }, C, null);  // cap par + 5 = 9
  assert.equal(b.ags, gross - 10 + 9);
  const c = W.adjustedGross({ holes: null, gross: 88 }, C, 10);
  assert.deepEqual(c, { ags: 88, capped: false, holesUsed: false });
});

test("differential = 113/slope × (AGS − rating), one decimal", () => {
  assert.equal(W.differential(90, C), 16.3);  // 113/130 × 18.8 = 16.34
  assert.equal(W.differential(70, C), -1.0);
});

test("index uses the WHS table for fewer than 20 rounds", () => {
  assert.equal(W.indexFrom([10, 12]), null);
  assert.equal(W.indexFrom([10, 12, 15]).index, 8.0);            // lowest 1 − 2
  assert.equal(W.indexFrom([10, 12, 15, 9]).index, 8.0);         // lowest 1 − 1
  assert.equal(W.indexFrom([10, 12, 15, 9, 20]).index, 9.0);     // lowest 1
  assert.equal(W.indexFrom([10, 12, 15, 9, 20, 11]).index, 8.5); // (9+10)/2 − 1
  assert.equal(W.indexFrom([10, 12, 15, 9, 20, 11, 30]).index, 9.5);
});

test("index = average of best 8 of the last 20, capped at 54", () => {
  const diffs = Array.from({ length: 25 }, (_, i) => i + 1);  // 1..25; last 20 are 6..25
  const r = W.indexFrom(diffs);
  assert.equal(r.index, 9.5);                                // (6+…+13)/8
  assert.deepEqual(r.counted.sort((a, b) => a - b), [5, 6, 7, 8, 9, 10, 11, 12]);
  assert.equal(W.indexFrom([60, 61, 62, 63, 64]).index, 54);
});

test("history walks rounds in date order and uses a starting index until 3 rounds", () => {
  const rounds = [
    { date: "2027-02-06", course: "Test CC", gross: 92 },
    { date: "2027-01-02", course: "Test CC", gross: 90 },
    { date: "2027-03-06", course: "Nowhere", gross: 80 },
    { date: "2027-04-03", course: "Test CC", gross: 88 }
  ];
  const h = W.history(rounds, [C], 15.0);
  assert.equal(h.rounds, 3);
  assert.equal(h.rows[0].indexBefore, 15.0);
  assert.equal(h.rows[2].skipped, "no rating for that course or tee yet");
  // diffs: 90→16.3, 92→18.0, 88→14.6 → lowest 14.6 − 2 = 12.6
  assert.equal(h.index, 12.6);
  assert.equal(h.provisional, false);
  const h2 = W.history(rounds.slice(0, 2), [C], 15.0);
  assert.equal(h2.index, 15.0);
  assert.equal(h2.provisional, true);
});

test("tee sets give each tee and gender its own rating, slope and stroke index", () => {
  const RK = { name: "RK", par: PAR, si: SI, siW: [...SI].reverse(),
    teeSets: [{ name: "Blue", m: { rating: 71.4, slope: 132 } },
              { name: "White", m: { rating: 69.5, slope: 128 }, w: { rating: 75.2, slope: 127 } }] };
  assert.deepEqual(W.teesFor(RK, "M"), ["Blue", "White"]);
  assert.deepEqual(W.teesFor(RK, "F"), ["White"]);
  assert.equal(W.teeCourse(RK, "Blue", "F"), null);
  const wf = W.teeCourse(RK, "White", "F");
  assert.equal(wf.rating, 75.2); assert.equal(wf.slope, 127); assert.equal(wf.si[0], SI[17]);
  // 20.0 × 127/113 + (75.2 − 72) = 25.68 → 26 ; men from White: 20 × 128/113 − 2.5 = 20.15 → 20
  assert.equal(W.courseHandicap(20.0, wf), 26);
  assert.equal(W.courseHandicap(20.0, W.teeCourse(RK, "White", "M")), 20);
  // an old single-rating course still works as one men's tee
  assert.equal(W.teeCourse(C, "White", "M").rating, 71.2);
  // history with a resolver
  const h = W.history([{ date: "2027-01-01", course: "RK", gross: 95, tee: "White", gender: "F" }],
    r => W.teeCourse(RK, r.tee, r.gender), null);
  assert.equal(h.rows[0].diff, 17.6);   // 113/127 × (95 − 75.2) = 17.62
});

test("the server's copy of handicap.js matches the app's", () => {
  const fs = require("fs"), path = require("path");
  const a = fs.readFileSync(path.join(__dirname, "..", "handicap.js"), "utf8");
  const b = fs.readFileSync(path.join(__dirname, "..", "server", "handicap.js"), "utf8");
  assert.strictEqual(b, a, "copy handicap.js to server/handicap.js after changing it");
});
