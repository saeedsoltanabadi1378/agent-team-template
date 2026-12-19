import test from "node:test";
import assert from "node:assert/strict";
import { layout } from "./timeline.mjs";
test("nested tasks overlap but count one agent, touching boundaries do not overlap", () => {
  const r = layout(
    [
      { from: 0, to: 8, agent: "a" },
      { from: 2, to: 6, agent: "a" },
      { from: 8, to: 10, agent: "b" },
    ],
    0,
    10,
  );
  assert.equal(r.peak, 2);
  assert.equal(r.agents, 1);
  assert.equal(r.lanes.length, 3);
  assert.deepEqual(r.bands, [{ left: 2, right: 6, count: 2, agents: 1 }]);
});
test("clip active and completed work to the range and exclude requests outside it", () => {
  const r = layout(
    [
      { from: 0, to: null, agent: "a" },
      { from: 3, to: 11, agent: "b" },
      { from: 18, to: 20, agent: "c" },
    ],
    7,
    15,
  );
  assert.equal(r.agents, 2);
  assert.equal(r.lanes.length, 2);
  assert.deepEqual(r.bands, [{ left: 7, right: 11, count: 2, agents: 2 }]);
});
