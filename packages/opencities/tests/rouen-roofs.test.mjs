import assert from "node:assert/strict";
import { test } from "node:test";
import { candidates, fitGable, roofColor } from "../../../site/scripts/art/rouen-roofs.mjs";
import { ROOF } from "../src/engine/parts.ts";

const ring = [[0, 0], [40, 0], [40, 24], [0, 24]];
const house = (id) => [37, 0, ROOF.mansard, 7, 0, 4, "#b59a72", "#59616a", 1, id, ...ring.flat()];
const ground = () => 11;
const spots = [];
for (let i = 1; i < 19; i++) for (let j = 1; j < 11; j++) {
  spots.push({ x: i * 2 + 1, y: j * 2 + 1, ground: 11, roof: 26 - Math.abs(j + 0.5 - 6) * 0.8, half: (i + j) % 2 });
}

test("Rouen measures a gable relative to the ground and leaves the footprint and walls alone", () => {
  const part = house("w1");
  const { changed, before, after } = fitGable(part, ring, spots, ground);
  assert.equal(changed[2], ROOF.gable);
  assert.equal(changed[4], 0);
  assert.ok(Math.abs(changed[0] / 2 - 15) <= 0.5);
  assert.ok(after.median < 0.5 && after.median < before.median);
  assert.deepEqual(changed.slice(5), part.slice(5));
  assert.deepEqual(part, house("w1"));
  assert.deepEqual(candidates([changed], new Set()), []);
  assert.deepEqual(candidates([part, house("w2"), house("w3"), house("w3")], new Set(["w2"])), [part]);
});

test("a sparse scan, steep ground or conflicting slopes keep the existing roof", () => {
  const fit = (samples) => fitGable(house("w1"), ring, samples, ground);
  assert.equal(fit(spots.slice(0, 30)), undefined);
  assert.equal(fit(spots.map((q) => ({ ...q, ground: 11 + q.x / 5 }))), undefined);
  assert.equal(fit(spots.map((q) => q.half ? { ...q, roof: 26 - Math.abs(q.x - 20) / 4 } : q)), undefined);
  assert.equal(fit(spots.map((q) => ({ ...q, roof: 23 }))), undefined);
});

test("the brighter roof slope gives its colour, with a fallback under trees or in shadow", () => {
  const tile = Array(30).fill([138, 82, 64]), leaves = Array(12).fill([35, 115, 48]);
  const shade = Array(14).fill([16, 20, 32]), fallback = "#59616a";
  assert.equal(roofColor([...shade, ...leaves], fallback), fallback);
  assert.equal(roofColor([...tile, ...shade, ...leaves], fallback), roofColor(tile, fallback));
  assert.notEqual(roofColor(tile, fallback), fallback);
});
