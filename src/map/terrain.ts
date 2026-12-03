// Terrain drawing helpers: contour lines and a soft hillshade from the 100 m elevation grid.
// The "survey sheet" contour look is adapted from Ali's design library — the calcite
// bathtub rings in daily-originals/2026-10-31_2039_scroll-drawdown-rings-headline
// (every Nth ring bolder) — here done with marching squares on real elevations.

import type { Grid } from "../data/city";

export interface ContourSet { level: number; major: boolean; segs: Float32Array }

/** Marching squares over cell centres. Returns line segments in local metres. */
export function contours(grid: Grid, step = 2, majorEvery = 10): ContourSet[] {
  const { cols, rows, cellSize: s, elevation: z } = grid;
  const min = Math.min(...z), max = Math.max(...z);
  const out: ContourSet[] = [];
  for (let level = Math.ceil(min / step) * step; level <= max; level += step) {
    const segs: number[] = [];
    for (let r = 0; r < rows - 1; r++) {
      for (let c = 0; c < cols - 1; c++) {
        const a = z[r * cols + c], b = z[r * cols + c + 1];
        const d = z[(r + 1) * cols + c], e = z[(r + 1) * cols + c + 1];
        const x0 = (c + 0.5) * s, y0 = (r + 0.5) * s;
        const idx = (a > level ? 1 : 0) | (b > level ? 2 : 0) | (e > level ? 4 : 0) | (d > level ? 8 : 0);
        if (idx === 0 || idx === 15) continue;
        const lerp = (v1: number, v2: number) => (level - v1) / (v2 - v1 || 1e-9);
        const bottom = [x0 + lerp(a, b) * s, y0];
        const right = [x0 + s, y0 + lerp(b, e) * s];
        const top = [x0 + lerp(d, e) * s, y0 + s];
        const left = [x0, y0 + lerp(a, d) * s];
        const add = (p: number[], q: number[]) => segs.push(p[0], p[1], q[0], q[1]);
        switch (idx) {
          case 1: case 14: add(left, bottom); break;
          case 2: case 13: add(bottom, right); break;
          case 3: case 12: add(left, right); break;
          case 4: case 11: add(top, right); break;
          case 5: add(left, top); add(bottom, right); break;
          case 6: case 9: add(bottom, top); break;
          case 7: case 8: add(left, top); break;
          case 10: add(left, bottom); add(top, right); break;
        }
      }
    }
    out.push({ level, major: level % majorEvery === 0, segs: Float32Array.from(segs) });
  }
  return out;
}

/** 60×60 hillshade image (light from the north-west). Drawn smoothed: it is a base-map aid, not data. */
export function hillshade(grid: Grid): HTMLCanvasElement {
  const { cols, rows, elevation: z } = grid;
  const cv = document.createElement("canvas");
  cv.width = cols; cv.height = rows;
  const ctx = cv.getContext("2d")!;
  const img = ctx.createImageData(cols, rows);
  const at = (c: number, r: number) => z[Math.min(rows - 1, Math.max(0, r)) * cols + Math.min(cols - 1, Math.max(0, c))];
  const L = [-0.6, 0.6, 0.55]; // from north-west, above
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const dzdx = (at(c + 1, r) - at(c - 1, r)) / 200 * 12;
      const dzdy = (at(c, r + 1) - at(c, r - 1)) / 200 * 12;
      const n = [-dzdx, -dzdy, 1];
      const len = Math.hypot(n[0], n[1], n[2]);
      const shade = (n[0] * L[0] + n[1] * L[1] + n[2] * L[2]) / len;
      const k = ((rows - 1 - r) * cols + c) * 4; // image rows go north -> south
      const dark = Math.max(0, 0.72 - shade);
      img.data[k] = 24; img.data[k + 1] = 38; img.data[k + 2] = 46;
      img.data[k + 3] = Math.round(dark * 210);
    }
  }
  ctx.putImageData(img, 0, 0);
  return cv;
}
