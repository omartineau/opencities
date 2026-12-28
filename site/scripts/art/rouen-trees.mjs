// After rebuilding Rouen: node site/scripts/art/rouen-trees.mjs
// Keep the trees where the map and the aerial photo put them. Only their heights change.
import { readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import sharp from "sharp";
import { leaves } from "../../../packages/opencities/src/builder/canopy.mjs";
import { lambert93 } from "../../../packages/opencities/src/builder/france.mjs";
import { boxOf, project } from "../../../packages/opencities/src/builder/geo.mjs";
import { cells } from "../../../packages/opencities/src/builder/measure.mjs";
import { getBytes } from "../../../packages/opencities/src/builder/net.mjs";
import { shapeIn, withShape } from "../../../packages/opencities/src/engine/tree-shapes.mjs";

// Some IGN class tiles are blank here. Check for foliage in the infrared photo
// on the same one-metre grid as the laser surface and the bare ground.
const SIZE = 2000;
async function tile(x, y) {
  const layer = (name, format) => getBytes(`https://data.geopf.fr/wms-r?${new URLSearchParams({
    SERVICE: "WMS", VERSION: "1.3.0", REQUEST: "GetMap", LAYERS: name, STYLES: "", CRS: "EPSG:2154",
    BBOX: [x, y, x + SIZE, y + SIZE].join(","), WIDTH: SIZE, HEIGHT: SIZE, FORMAT: format,
  })}`, { timeout: 90_000 });
  const scan = (kind) => layer(`IGNF_LIDAR-HD_${kind}_ELEVATION.ELEVATIONGRIDCOVERAGE.LAMB93`, "image/x-bil;bits=32");
  const [surface, ground, photo] = await Promise.all([scan("MNS"), scan("MNT"), layer("ORTHOIMAGERY.ORTHOPHOTOS.IRC", "image/jpeg")]);
  const { data, info } = await sharp(photo).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  if (surface.length !== SIZE * SIZE * 4 || ground.length !== surface.length || info.width !== SIZE || info.height !== SIZE || info.channels !== 3) throw Error("Incomplete IGN tile");
  const green = leaves(data, SIZE), heights = new Uint16Array(green.length);
  for (let k = 0; k < green.length; k++) if (green[k]) {
    const h = surface.readFloatLE(k * 4) - ground.readFloatLE(k * 4);
    if (h >= 3.5 && h <= 32) heights[k] = Math.round(h * 10);
  }
  return heights;
}

// Measure the 21 cells around the trunk, up to 2.25 m away. A single high
// return can be a wire. Require a broad crown and leaves over the trunk.
export function measuredTrees(rows, heights, width, cell) {
  const out = rows.slice();
  let measured = 0, changed = 0;
  for (let i = 0; i < rows.length; i += 3) {
    const [x, y] = cell(rows[i], rows[i + 1]);
    if (x < 2 || y < 2 || x >= width - 2 || y >= heights.length / width - 2) continue;
    const k = y * width + x;
    if (!heights[k]) continue;
    const crown = [];
    for (let r = -2; r <= 2; r++) for (let c = -2; c <= 2; c++) if (c * c + r * r <= 5) crown.push(heights[k + r * width + c]);
    crown.sort((a, b) => b - a);
    const tall = crown[1];
    if (crown[10] < tall / 2 || heights[k] < tall * 0.7 || !tall) continue;
    out[i + 2] = withShape(tall, shapeIn(rows[i + 2]));
    measured++;
    if (out[i + 2] !== rows[i + 2]) changed++;
  }
  return { out, measured, changed };
}

async function run() {
  const folder = new URL("../../../places/fr/rouen/", import.meta.url), read = (file) => readFileSync(new URL(file, folder));
  const place = JSON.parse(read("place.json")), scene = JSON.parse(read("scene.json")), p = project(place.center);
  const bytes = read("trees.bin");
  if (bytes.length !== place.counts.trees * 6) throw Error("Check the tree count before measuring");
  const rows = new Int16Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length));
  const grid = (x, y) => { const { lat, lon } = p.from([x, y]); return lambert93(lat, lon); };
  const extent = 2 * (scene.hills.half + 10);
  const [west, south, east, north] = boxOf([-extent, extent].flatMap((x) => [-extent, extent].map((y) => grid(x, y)))).map(Math.floor);
  const width = Math.max(east - west, north - south), heights = new Uint16Array(width * width);
  for (let x = 0; x < width; x += SIZE) for (let y = 0; y < width; y += SIZE) {
    const h = await tile(west + x, south + y);
    const count = Math.min(SIZE, width - x);
    for (let j = 0; j < SIZE && y + j < width; j++) {
      const first = (SIZE - j - 1) * SIZE;
      heights.set(h.subarray(first, first + count), (width - 1 - y - j) * width + x);
    }
  }

  // Trees can lean over roofs. Never use a roof, or the river, as a treetop.
  const mask = (line, start, visit) => {
    const ring = [];
    for (let i = start; i < line.length; i += 2) {
      const [x, y] = grid(line[i], line[i + 1]);
      ring.push([2 * (x - west) - width, 2 * (y - south) - width]);
    }
    cells(ring, width / 2, width, visit);
  };
  const clear = (k) => { heights[k] = 0; };
  for (const b of scene.buildings) mask(b, 2, clear);
  for (const b of scene.parts) mask(b, 10, clear);
  // The river polygon covers Île Lacroix as well as both channels.
  const islands = new Set();
  for (const island of scene.islands) mask(island, 0, (k) => islands.add(k));
  for (const water of scene.water) mask(water, 0, (k) => { if (!islands.has(k)) clear(k); });
  const { out, measured, changed } = measuredTrees(rows, heights, width, (x, y) => {
    const [a, b] = grid(x, y);
    return [Math.floor(a) - west, width - 1 - (Math.floor(b) - south)];
  });
  if (!measured) throw Error("No treetops found. Check the infrared and elevation layers");
  writeFileSync(new URL("trees.bin", folder), Buffer.from(out.buffer));
  console.log(`Rouen trees: ${measured} of ${rows.length / 3} measured, ${changed} heights changed.`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await run();
