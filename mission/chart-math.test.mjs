import test from "node:test";
import assert from "node:assert/strict";
import { safeCost, bucketSessions, extent, linearScale } from "./chart-math.mjs";

test("linearScale maps both ends and the midpoint", () => {
  const scale = linearScale([0, 10], [20, 120]);
  assert.equal(scale(0), 20);
  assert.equal(scale(5), 70);
  assert.equal(scale(10), 120);
});

test("linearScale handles an empty domain", () => {
  assert.equal(linearScale([4, 4], [0, 100])(99), 50);
});

test("bucketSessions groups values and preserves empty buckets", () => {
  const result = bucketSessions([{ t: 0, cost: 2 }, { t: 50, cost: 3 }, { t: 100, cost: 4 }], 0, 100, 4);
  assert.deepEqual(result.map((b) => b.value), [2, 0, 3, 4]);
  assert.deepEqual(result.map((b) => b.sessions.length), [1, 0, 1, 1]);
});

test("bucketSessions supports sideways counts and rejects invalid ranges", () => {
  const result = bucketSessions([{ t: 5, sideways: true }, { t: 9, sideways: false }], 0, 10, 2, "sideways");
  assert.deepEqual(result.map((b) => b.value), [0, 1]);
  assert.deepEqual(bucketSessions([], 1, 1, 2), []);
});

test("extent ignores non-finite values and uses a fallback", () => {
  assert.deepEqual(extent([4, NaN, -2, Infinity]), [-2, 4]);
  assert.deepEqual(extent([]), [0, 1]);
});

test("safeCost treats negative, NaN and missing ledger costs as zero", () => {
  assert.equal(safeCost(-5), 0);
  assert.equal(safeCost(NaN), 0);
  assert.equal(safeCost(undefined), 0);
  assert.equal(safeCost("3.5"), 3.5);
  assert.equal(safeCost(12), 12);
});
