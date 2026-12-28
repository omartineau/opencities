// node --experimental-strip-types site/scripts/art/rouen-roofs.mjs
// Run after rouen-ground.mjs. Only replace typical mansards where the two
// halves of the IGN survey independently agree on a simple gable.
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import sharp from "sharp";
import * as THREE from "three";
import { lambert93 } from "../../../packages/opencities/src/builder/france.mjs";
import { boxOf, inside, project } from "../../../packages/opencities/src/builder/geo.mjs";
import { getBytes } from "../../../packages/opencities/src/builder/net.mjs";
import { paintOf, shapeOf } from "../../../packages/opencities/src/builder/prague.mjs";
import { groundOf } from "../../../packages/opencities/src/engine/hills.ts";
import { partGeometry, ROOF } from "../../../packages/opencities/src/engine/parts.ts";
import { PHOTO_BANDS } from "../../../packages/opencities/src/engine/scenery-format.mjs";

const folder = new URL("../../../places/fr/rouen/", import.meta.url);
const read = (file) => JSON.parse(readFileSync(new URL(file, folder), "utf8"));
const files = (dir) => readdirSync(new URL(dir, folder)).filter((f) => f.endsWith(".json"));
const { floor, round, abs, hypot, min, max } = Math;
function quantile(values, q = 0.5) {
  const sorted = values.slice().sort((a, b) => a - b), i = (sorted.length - 1) * q;
  return q === 0.5 ? (sorted[floor(i)] + sorted[Math.ceil(i)]) / 2 : sorted[floor(i)];
}

// Use the very same one-metre cells as rouen-ground.mjs, in Lambert 93.
async function survey(center) {
  const map = project(center), [east, north] = lambert93(...center);
  const west = floor(east - 2470), south = floor(north - 1260), width = 3660, height = 2000;
  async function layer(model) {
    const query = new URLSearchParams({
      SERVICE: "WMS", VERSION: "1.3.0", REQUEST: "GetMap",
      LAYERS: `IGNF_LIDAR-HD_${model}_ELEVATION.ELEVATIONGRIDCOVERAGE.LAMB93`,
      STYLES: "", CRS: "EPSG:2154", BBOX: [west, south, west + width, south + height].join(","),
      WIDTH: width, HEIGHT: height, FORMAT: "image/x-bil;bits=32",
    });
    const bytes = await getBytes("https://data.geopf.fr/wms-r?" + query, { timeout: 100_000 });
    if (bytes.length !== width * height * 4) throw Error("Incomplete IGN elevation grid");
    return bytes;
  }
  const [bare, surface] = await Promise.all([layer("MNT"), layer("MNS")]);
  function grid(q) {
    const { lat, lon } = map.from(q), [x, y] = lambert93(lat, lon);
    return [x - west, y - south];
  }
  return (outline) => {
    const ring = outline.map(grid), [left, bottom, right, top] = boxOf(ring);
    if (left < 0 || bottom < 0 || right >= width || top >= height) return [];
    // Invert the local grid around this house. The scene uses half metres
    // east and north, which are rotated relative to the survey.
    const [a, b] = outline[0], [x0, y0] = ring[0], [i, j] = grid([a + 1, b]), [u, v] = grid([a, b + 1]);
    const dx = i - x0, dy = j - y0, ex = u - x0, ey = v - y0, det = dx * ey - dy * ex;
    const spots = [];
    for (let y = floor(bottom) + 0.5; y < top; y++) for (let x = floor(left) + 0.5; x < right; x++) {
      if (!inside([x, y], ring) || ring.some((p, k) => nearWall(x, y, p, ring[(k + 1) % ring.length]))) continue;
      const k = ((height - y - 0.5) * width + x - 0.5) * 4;
      const ground = bare.readFloatLE(k), roof = surface.readFloatLE(k);
      if (!(ground >= 0 && roof >= 0 && ground <= 200 && roof <= 200)) continue;
      spots.push({
        x: a + ((x - x0) * ey - (y - y0) * ex) / det,
        y: b + ((y - y0) * dx - (x - x0) * dy) / det,
        ground, roof, half: (x + y) % 2,
      });
    }
    return spots;
  };
}

// Ignore the first metre, where a cell can include a wall or the next house.
function nearWall(x, y, [a, b], [c, d]) {
  const dx = c - a, dy = d - b;
  const t = max(0, min(1, ((x - a) * dx + (y - b) * dy) / (dx * dx + dy * dy || 1)));
  return hypot(x - a - t * dx, y - b - t * dy) < 1;
}

// Rouen's three BD ORTHO photos are centred on the same spot. Read the
// sharpest one available, on the same interior samples as the heights.
async function photos(widths) {
  const bands = await Promise.all(PHOTO_BANDS.map(async (name, i) => {
    const { data, info } = await sharp(readFileSync(new URL(name + ".webp", folder))).removeAlpha().raw().toBuffer({ resolveWithObject: true });
    return { data, size: info.width, half: widths[i] * 2 };
  }));
  return ({ x, y }) => {
    const { data, size, half } = bands.find((b) => max(abs(x), abs(y)) < b.half);
    const k = 3 * (floor((1 - y / half) * size / 2) * size + floor((1 + x / half) * size / 2));
    return [data[k], data[k + 1], data[k + 2]];
  };
}

export function roofColor(pixels, fallback) {
  // Avoid trees, deep shadow and glare. Use the brighter slope's median
  // colour and the shared palette so skylights don't colour whole roofs.
  const light = ([r, g, b]) => (r + g + b) / 3;
  const clear = pixels.filter((pixel) => {
    const [r, g, b] = pixel, value = light(pixel);
    return !(g > r + 4 && g > b + 12) && value > 50 && value < 220;
  });
  if (clear.length < pixels.length / 2 || clear.length < 20) return fallback;
  const lit = clear.sort((a, b) => light(a) - light(b)).slice(clear.length >> 1);
  return paintOf([0, 1, 2].map((k) => quantile(lit.map((p) => p[k]))));
}

// Compare the actual triangles, including the viewer's terrain and rounded
// heights, to the survey at the centres of cells left out of the fit.
const material = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide });
function errors(part, ground, spots) {
  const mesh = new THREE.Mesh(partGeometry([part], () => 0, ground), material);
  const ray = new THREE.Raycaster(new THREE.Vector3(), new THREE.Vector3(0, -1, 0));
  const values = spots.map(({ x, y, roof }) => {
    ray.ray.origin.set(x / 2, 250, -y / 2);
    const hit = ray.intersectObject(mesh)[0];
    return hit ? abs(hit.point.y - roof) : Infinity;
  });
  const triangles = mesh.geometry.index.count / 3;
  mesh.geometry.dispose();
  return { median: quantile(values), triangles, complete: values.every(Number.isFinite) };
}

export function fitGable(part, outline, spots, ground) {
  if (spots.length < 40) return;
  const levels = spots.map((p) => p.ground), base = quantile(levels);
  if (quantile(levels, 0.95) - quantile(levels, 0.05) > 1 || quantile(spots.map((p) => p.roof - base), 0.08) < 3) return;
  const halves = [spots.filter((q) => q.half), spots.filter((q) => !q.half)];
  if (halves.some((q) => q.length < 15)) return;
  const fits = [...halves, spots].map((sample) => shapeOf(outline, sample.map((p) => [p.x, p.y, round((p.roof - base) * 10)])));
  const full = fits[2], top = (q) => q.eaves + q.rise;
  if (fits.some((q) => q.kind !== ROOF.gable || q.raised || q.eaves < 5 || q.rise < 1.5 || q.rise > 8 || q.across !== full.across)) return;
  if (abs(top(fits[0]) - top(fits[1])) > 0.75 || abs(fits[0].rise - fits[1].rise) > 1) return;
  function compare(fit, sample) {
    const changed = [...part];
    changed[0] = round(2 * top(fit));
    changed[2] = ROOF.gable;
    changed[3] = round(2 * fit.rise);
    changed[4] = fit.across;
    const before = errors(part, ground, sample), after = errors(changed, ground, sample);
    if (!before.complete || !after.complete || after.median > 1 || before.median - after.median < 0.5) return;
    return { changed, before, after };
  }
  // Reject the whole change if either half predicts the other poorly.
  if (!compare(fits[0], halves[1]) || !compare(fits[1], halves[0])) return;
  return compare(full, spots);
}

export function candidates(parts, excluded) {
  const groups = Object.groupBy(parts, (p) => p[9]);
  return parts.filter((p) => p[2] === ROOF.mansard && !p[1] && p[5] === 4 && p[7] && p[9] &&
    groups[p[9]].length === 1 && !excluded.has(p[9]));
}

async function rebuild() {
  const { center, photos: widths } = read("place.json"), scene = read("scene.json");
  const excluded = new Set(files("buildings/").map((file) => file.split(".")[0]));
  for (const file of files("models/")) {
    const m = read("models/" + file);
    for (const id of [m.building, ...(m.replaces ?? []), ...(m.houses ?? []).map((q) => q.building)]) excluded.add(id);
  }
  for (const [id, facts] of Object.entries(read("facts.json"))) if (facts.height) excluded.add(id);
  const scan = await survey(center), pixel = await photos(widths), terrain = groundOf(scene.hills);
  const ground = (x, z) => terrain(x, z) + scene.hills.low;
  const kept = [];
  for (const part of candidates(scene.parts, excluded)) {
    const outline = Array.from({ length: (part.length - 10) / 2 }, (_, i) => [part[i * 2 + 10], part[i * 2 + 11]]);
    const spots = scan(outline);
    const result = fitGable(part, outline, spots, ground);
    if (!result) continue;
    result.changed[7] = roofColor(spots.map(pixel), part[7]);
    Object.assign(part, result.changed);
    kept.push(result);
  }
  if (!kept.length) return console.log("No further typical roofs to replace.");
  for (const key of ["before", "after"]) {
    const median = quantile(kept.map((r) => r[key].median)), triangles = kept.reduce((n, r) => n + r[key].triangles, 0);
    console.log(`${key}: median roof error ${median.toFixed(2)} m, ${triangles} triangles`);
  }
  writeFileSync(new URL("scene.json", folder), JSON.stringify(scene));
  console.log(`${kept.length} measured gables in Rouen.`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await rebuild();
