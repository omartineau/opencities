import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BufferGeometry, Float32BufferAttribute } from "three";
import sharp from "sharp";
import { makePlace } from "../scripts/place.mjs";
import { bakeSkylight, projectRoofs, skyView } from "../scripts/skylight.mjs";

test("only a place requesting daylight gets a WebP, in its own version of the squares", async (t) => {
  const folder = mkdtempSync(join(tmpdir(), "sky-")), id = "test/town";
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const write = (name, data) => writeFileSync(join(folder, name), JSON.stringify(data));
  write("scene.json", {
    reach: 150, buildings: [["w1", 20, -8, -8, 8, -8, 8, 8, -8, 8]], stadiums: [], roads: [], green: [], water: [],
    hills: { half: 150, across: 2, steps: [0, 0, 0, 0] },
  });
  const versions = new Set();
  for (const skyHalf of [undefined, 8, 12]) {
    write("place.json", { id, style: "city", center: [49, 1], skyHalf });
    const { files } = await makePlace({ id, folder, near: [], spans: [], sharp });
    const { squares } = JSON.parse(files.get("place.json"));
    versions.add(squares.made);
    assert.equal(squares.skyHalf, skyHalf);
    const path = `squares/${squares.made}/sky.webp`;
    assert.deepEqual([...files.keys()].filter((name) => name.endsWith("sky.webp")), skyHalf ? [path] : []);
    if (skyHalf) assert.equal((await sharp(files.get(path)).metadata()).width, skyHalf * 2);
  }
  assert.equal(versions.size, 3);
});

test("the daylight grid rejects invalid half-widths before allocating its pixels", async () => {
  for (const half of [0, -1, 0.5, 641, "640", null]) {
    await assert.rejects(bakeSkylight({}, new Map(), half, {}), /skyHalf/);
  }
});

test("roof projection is north up and keeps the higher surface at each metre", () => {
  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new Float32BufferAttribute([
    -2, 8, -2, 2, 16, -2, -2, 12, 2,
    -2, 6, -2, 2, 6, -2, -2, 6, 2,
    -2, 50, -2, -2, 50, 2,
  ], 3));
  geometry.setIndex([0, 1, 2, 5, 4, 3, 0, 6, 7]);
  const surface = new Float32Array(25);
  projectRoofs(surface, 5, geometry);
  assert.equal(surface[0], 8);
  assert.equal(surface[1], 10);
  assert.equal(surface[5], 9);
  assert.equal(surface[12], 14);
  assert.equal(surface[24], 0);
});

test("an open square sees the sky, a courtyard sees less and the border casts shade", () => {
  const size = 243, ground = new Float32Array(size * size).fill(100);
  const surface = ground.slice();
  assert.deepEqual([...skyView(surface, ground, 3)], Array(9).fill(255));
  for (let r = 0; r < size; r++) surface[r * size + 123] = 110;
  const wall = skyView(surface, ground, 3);
  assert.ok(wall[4] > 127 && wall[4] < 210);
  assert.ok(wall[3] > wall[5]);
  for (let r = 0; r < size; r++) for (let c = 0; c < size; c++) {
    if (Math.max(Math.abs(r - 121), Math.abs(c - 121)) >= 2) surface[r * size + c] = 110;
  }
  const court = skyView(surface, ground, 3);
  assert.ok(court[4] > 0 && court[4] < 30);
});

test("the bake keeps the square's building numbers and includes its pitched roofs", async () => {
  const empty = () => {
    const geometry = new BufferGeometry();
    geometry.setIndex([]);
    return geometry;
  };
  const gable = [30, 0, 3, 5, 0, 4, 0, 1, 0, "w7", 5, 6, 8, 6, 5, 9];
  const rows = new Map([["tile", {
    b: [[7, "w8", 10, 5000, 0, 5100, 0, 5100, 50], [19, "w9", 16, -3, 1, 3, 1, 3, 3]],
    t: [gable],
  }]]);
  const image = await bakeSkylight({ joinedFrom: 25 }, rows, 8, {
    sharp,
    groundOf: () => () => 0,
    buildingGeometry(data, ground, known, look, numbers) {
      assert.deepEqual(numbers, [19]);
      assert.deepEqual(data.buildings, [["w9", 16, -3, 1, 3, 1, 3, 3]]);
      assert.equal(data.joinedFrom, 25);
      return empty();
    },
    partGeometry(parts) { assert.deepEqual(parts, [gable]); return empty(); },
    modelGeometry: empty,
  });
  const { format, width, height } = await sharp(image).metadata();
  assert.deepEqual([format, width, height], ["webp", 16, 16]);
});
