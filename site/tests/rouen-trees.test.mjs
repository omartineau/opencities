import assert from "node:assert/strict";
import test from "node:test";
import { measuredTrees } from "../scripts/art/rouen-trees.mjs";
import { CONE, OVAL, withShape } from "../../packages/opencities/src/engine/tree-shapes.mjs";

const cell = (x, y) => [x, y];

test("Rouen keeps each tree's position and shape, ignoring an isolated high return", () => {
  const trees = Int16Array.of(3, 3, withShape(90, OVAL), 1, 1, withShape(100, CONE));
  const grid = new Uint16Array(49).fill(143);
  grid[25] = 270;
  const { out, measured, changed } = measuredTrees(trees, grid, 7, cell);
  assert.deepEqual(out, Int16Array.of(3, 3, withShape(143, OVAL), 1, 1, withShape(100, CONE)));
  assert.equal(measured, 1);
  assert.equal(changed, 1);
  assert.equal(measuredTrees(out, grid, 7, cell).changed, 0);
});

test("narrow posts, masked roofs and a tall neighbouring crown keep the original height", () => {
  const tree = Int16Array.of(3, 3, 95), grid = new Uint16Array(49);
  grid.fill(140, 23, 26);
  assert.equal(measuredTrees(tree, grid, 7, cell).measured, 0);
  grid.fill(180);
  for (const center of [0, 60]) {
    grid[24] = center;
    const { out, measured } = measuredTrees(tree, grid, 7, cell);
    assert.deepEqual(out, tree);
    assert.equal(measured, 0);
  }
});
