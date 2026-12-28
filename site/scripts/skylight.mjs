// Street-level sky visibility after Open3DWorld/methode, level 5. Use the
// viewer's buildings, not tree crowns, which already cast their own shadows.

import { validSkyHalf } from "../../packages/opencities/src/look.mjs";

const RADIUS = 120, DIRECTIONS = 32;

// Project the roofs and landmark triangles onto a one-metre grid, north up.
// Keep the highest intersection. Vertical walls cover no area from above.
export function projectRoofs(surface, size, geometry) {
  const pos = geometry.getAttribute("position"), ids = geometry.index.array, middle = (size - 1) / 2;
  for (let i = 0; i < ids.length; i += 3) {
    const a = ids[i], b = ids[i + 1], c = ids[i + 2];
    const x = pos.getX(a) + middle, z = pos.getZ(a) + middle, h = pos.getY(a);
    const u = pos.getX(b) + middle - x, v = pos.getZ(b) + middle - z;
    const s = pos.getX(c) + middle - x, t = pos.getZ(c) + middle - z;
    const det = u * t - s * v;
    if (Math.abs(det) < 1e-6) continue;
    const left = Math.max(0, Math.ceil(x + Math.min(0, u, s))), right = Math.min(size - 1, x + Math.max(0, u, s));
    const top = Math.max(0, Math.ceil(z + Math.min(0, v, t))), bottom = Math.min(size - 1, z + Math.max(0, v, t));
    for (let r = top; r <= bottom; r++) for (let col = left; col <= right; col++) {
      const p = ((col - x) * t - (r - z) * s) / det, q = ((r - z) * u - (col - x) * v) / det;
      if (p < 0 || q < 0 || p + q > 1) continue;
      const k = r * size + col;
      surface[k] = Math.max(surface[k], h + p * (pos.getY(b) - h) + q * (pos.getY(c) - h));
    }
  }
}

// The border supplies the horizon even at the edge of the output. Sample
// every metre nearby, with wider intervals past the first row of houses.
export function skyView(surface, ground, width) {
  const size = width + 2 * RADIUS, pixels = Buffer.alloc(width * width);
  const rays = Array.from({ length: DIRECTIONS }, (_, i) => {
    const angle = 2 * Math.PI * i / DIRECTIONS, offsets = [], weights = [];
    for (let d = 1; d <= RADIUS; d += Math.max(1, Math.floor(d / 6))) {
      const x = Math.round(d * Math.cos(angle)), z = Math.round(d * Math.sin(angle));
      offsets.push(x + z * size);
      weights.push(1 / Math.hypot(x, z));
    }
    return { offsets, weights };
  });
  for (let row = 0; row < width; row++) for (let col = 0; col < width; col++) {
    const k = (row + RADIUS) * size + col + RADIUS;
    const height = ground[k] + 1;
    let sky = 0;
    for (const { offsets, weights } of rays) {
      let slope = 0;
      for (let j = 0; j < offsets.length; j++) slope = Math.max(slope, (surface[k + offsets[j]] - height) * weights[j]);
      // cos² of the elevation of the horizon.
      sky += 1 / (1 + slope * slope);
    }
    pixels[row * width + col] = Math.round(255 * sky / DIRECTIONS);
  }
  return pixels;
}

export async function bakeSkylight(data, rows, half, { sharp, groundOf, buildingGeometry, partGeometry, modelGeometry }) {
  if (!validSkyHalf(half)) throw new RangeError("Invalid skyHalf for the street daylight map");
  const width = 2 * half, size = width + 2 * RADIUS, middle = (size - 1) / 2, at = groundOf(data.hills);
  const ground = new Float32Array(size * size);
  for (let r = 0; r < size; r++) for (let c = 0; c < size; c++) ground[r * size + c] = at(c - middle, r - middle);
  const surface = ground.slice();
  const project = (geometry) => { projectRoofs(surface, size, geometry); geometry.dispose(); };
  const nearby = (row, start) => {
    for (let i = start; i < row.length; i += 2) if (Math.max(Math.abs(row[i]), Math.abs(row[i + 1])) <= size + 200) return true;
    return false;
  };
  // The cut squares already have the viewer's pitched roofs and the original
  // building numbers, which determine where rooftop equipment stands.
  const buildings = [], numbers = [], parts = (data.parts ?? []).filter((p) => nearby(p, 10));
  for (const { b, t } of rows.values()) {
    for (const row of b) if (nearby(row, 3)) {
      numbers.push(row[0]);
      buildings.push(row.slice(1));
    }
    for (const part of t) if (nearby(part, 10)) parts.push(part);
  }
  project(buildingGeometry({ buildings, stadiums: [], joinedFrom: data.joinedFrom }, at, () => 0, undefined, numbers));
  project(partGeometry(parts, () => 0, at));
  project(modelGeometry(data.models ?? [], () => 0));
  return sharp(skyView(surface, ground, width), { raw: { width, height: width, channels: 1 } }).blur(0.8).webp({ quality: 80 }).toBuffer();
}
