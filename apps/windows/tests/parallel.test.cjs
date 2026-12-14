// Run with node --test apps/windows/tests/parallel.test.cjs
const test = require("node:test");
const assert = require("node:assert/strict");
const { liveTeam, parallelStats } = require("../ui/parallel.js");

test("three overlapping intervals count wall time once and clip at both limits", () => {
  const stats = parallelStats([
    { spans: [[-5, 10]] },
    { spans: [[3, 7]] },
    { spans: [[6, 20]] },
  ], 0, 12);
  assert.equal(stats.active, 12);
  assert.equal(stats.overlap, 7);
  assert.equal(stats.peak, 3);
  assert.equal(stats.avg, 20 / 12);
  assert.equal(stats.rate, 7 / 12);
});

test("adjacent sessions, empty windows and gaps do not inflate concurrency", () => {
  const sessions = [{ spans: [[0, 3], [9, 15]] }, { spans: [[3, 5]] }];
  const stats = parallelStats(sessions, 0, 10);
  assert.equal(stats.peak, 1);
  assert.equal(stats.active, 6);
  assert.equal(stats.overlap, 0);
  assert.equal(stats.avg, 1);
  assert.equal(parallelStats(sessions, 6, 8).rate, 0);
  assert.equal(parallelStats(sessions, 15, 15).avg, 0);
});

test("three programmers share a pet but occupy three desks; waiting and expired jobs are excluded", () => {
  const sessions = ["swe", "swe", "fin", "swe", "qa", "ops"].map((job, key) =>
    ({ job, key, until: key === 4 ? 10 : 20, waiting: key === 5 }));
  const team = liveTeam({ parallel: { sessions } }, 10);
  assert.equal(team.running.length, 4);
  assert.equal(team.waiting.length, 1);
  assert.deepEqual(team.groups.map((g) => [g.job, g.lanes.length]), [["swe", 3], ["fin", 1]]);
  assert.equal(liveTeam({ parallel: { sessions } }, 20).groups.length, 0);
  assert.equal(liveTeam({}, 10).groups.length, 0);
});

test("cross-midnight activity belongs only to the selected day", () => {
  const d = new Date(2026, 11, 12).getTime();
  const stats = parallelStats([{ spans: [[d - 2000, d + 8000]] }, { spans: [[d - 4000, d + 2000]] }], d, d + 10000);
  assert.equal(stats.active, 8000);
  assert.equal(stats.overlap, 2000);
  assert.equal(stats.rate, 0.25);
});
