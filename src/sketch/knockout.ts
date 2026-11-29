// 重なった塗りの「下」になる部分を縫わない (刺繍が厚くならないように)。
//
// 上下は見た目の重なり順で決める: 上のレイヤーほど上、同じレイヤーでは後から描いた方が上。
// 下の塗りから「上の塗りが覆う範囲」を取り除く。ただし境目に隙間ができないよう、
// 下の塗りは上の塗りの下へ UNDERLAP mm だけ潜り込ませる。
// 作品データ (描いた形) は変えず、縫うときだけ形を変える。

import { traceLoops } from "./bucket";
import { pointInRing, signedAreaMm, simplify } from "./geom";
import type { FillEl, Layer, Vec } from "./model";
import { erode } from "./reconstruct";

/** 下の塗りを上の塗りの下へ潜り込ませる幅 (mm) */
export const UNDERLAP = 0.4;
/** これより小さく残った部分は縫わない (mm²) */
const MIN_PIECE = 1.5;

interface Box {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

function boxOf(pts: Vec[]): Box {
  const b = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
  for (const p of pts) {
    if (p.x < b.minX) b.minX = p.x;
    if (p.y < b.minY) b.minY = p.y;
    if (p.x > b.maxX) b.maxX = p.x;
    if (p.y > b.maxY) b.maxY = p.y;
  }
  return b;
}

const overlaps = (a: Box, b: Box) => a.minX < b.maxX && a.maxX > b.minX && a.minY < b.maxY && a.maxY > b.minY;

/** 面 (外周 + 穴) を格子に塗る (偶奇規則のスキャンライン) */
function rasterize(rings: Vec[][], grid: Uint8Array, N: number, ox: number, oy: number, cell: number): void {
  const xs: number[] = [];
  for (let r = 0; r < N; r++) {
    const y = oy + (r + 0.5) * cell;
    xs.length = 0;
    for (const ring of rings) {
      for (let i = 0; i < ring.length; i++) {
        const a = ring[i];
        const b = ring[(i + 1) % ring.length];
        if ((a.y <= y && b.y > y) || (b.y <= y && a.y > y)) xs.push(a.x + ((y - a.y) * (b.x - a.x)) / (b.y - a.y));
      }
    }
    if (xs.length < 2) continue;
    xs.sort((p, q) => p - q);
    for (let k = 0; k + 1 < xs.length; k += 2) {
      const c0 = Math.max(0, Math.ceil((xs[k] - ox) / cell - 0.5));
      const c1 = Math.min(N - 1, Math.floor((xs[k + 1] - ox) / cell - 0.5));
      for (let c = c0; c <= c1; c++) grid[r * N + c] = 1;
    }
  }
}

/**
 * 格子の階段を消す (前後2点ずつの平均)。角は格子2つぶん (0.2mm 程度) しか丸めない。
 * (点を間引いてから大きく丸める方法だと、まっすぐな辺の角が数 mm も丸まってしまう)
 */
function smoothStairs(ring: Vec[]): Vec[] {
  const n = ring.length;
  if (n < 5) return ring;
  return ring.map((_, i) => {
    let sx = 0;
    let sy = 0;
    for (let k = -2; k <= 2; k++) {
      const q = ring[(i + k + n) % n];
      sx += q.x;
      sy += q.y;
    }
    return { x: sx / 5, y: sy / 5 };
  });
}

/**
 * fill から、上に重なる面 (covers) の覆う部分を取り除いた形 (複数に分かれることもある)。
 * 重なりがなければ null (元の形のまま縫う)。全部覆われていれば空の配列。
 */
export function knockOut(fill: FillEl, covers: FillEl[]): FillEl[] | null {
  const fb = boxOf(fill.outer);
  const relevant = covers.filter((c) => overlaps(fb, boxOf(c.outer)));
  if (relevant.length === 0) return null;

  const margin = 1;
  const size = Math.max(fb.maxX - fb.minX, fb.maxY - fb.minY) + margin * 2;
  const cell = Math.max(0.1, size / 900);
  const N = Math.ceil(size / cell);
  const ox = fb.minX - margin;
  const oy = fb.minY - margin;

  const mine = new Uint8Array(N * N);
  rasterize([fill.outer, ...fill.holes], mine, N, ox, oy, cell);
  const top = new Uint8Array(N * N);
  for (const c of relevant) {
    const one = new Uint8Array(N * N);
    rasterize([c.outer, ...c.holes], one, N, ox, oy, cell);
    for (let i = 0; i < one.length; i++) if (one[i]) top[i] = 1;
  }
  // 上の面を潜り込み幅だけ縮めた範囲を取り除く
  const core = erode(top, N, Math.max(1, Math.round(UNDERLAP / cell)));
  let before = 0;
  let removed = 0;
  const rest = new Uint8Array(N * N);
  for (let i = 0; i < mine.length; i++) {
    if (!mine[i]) continue;
    before++;
    if (core[i]) removed++;
    else rest[i] = 1;
  }
  // 重なりがごくわずか (0.5mm² 未満) なら元の形のまま
  if (removed * cell * cell < 0.5) return null;
  if ((before - removed) * cell * cell < MIN_PIECE) return [];

  const rings = traceLoops(rest, N)
    .map((loop) => {
      const mm = loop.map(([x, y]) => ({ x: ox + x * cell, y: oy + y * cell }));
      const sm = smoothStairs(mm);
      const ring = simplify([...sm, sm[0]], 0.04).slice(0, -1);
      return { ring: ring.length >= 3 ? ring : sm, area: signedAreaMm(mm) };
    })
    .filter((r) => r.ring.length >= 3);
  const outers = rings.filter((r) => r.area >= MIN_PIECE);
  const holes = rings.filter((r) => r.area < -0.3);
  return outers.map((o) => ({
    ...fill,
    outer: o.ring,
    holes: holes.filter((h) => pointInRing(h.ring[0], o.ring)).map((h) => h.ring),
  }));
}

/**
 * 全レイヤーの塗りについて、上に重なる塗りの下になる部分を取り除いたレイヤー列を返す。
 * 部品の id はそのまま (分かれた場合は同じ id の部品が複数になる)。非表示レイヤーは関係しない。
 */
export function knockOutLayers(layers: Layer[]): Layer[] {
  // 見た目の重なり順 (下から) に並べた塗り
  const stack: { layer: number; el: FillEl }[] = [];
  layers.forEach((l, li) => {
    if (!l.visible) return;
    for (const el of l.elements) if (el.kind === "fill" && el.outer.length >= 3) stack.push({ layer: li, el });
  });
  if (stack.length < 2) return layers;
  const replaced = new Map<FillEl, FillEl[]>();
  stack.forEach((s, i) => {
    const above = stack.slice(i + 1).map((t) => t.el);
    const r = knockOut(s.el, above);
    if (r) replaced.set(s.el, r);
  });
  if (replaced.size === 0) return layers;
  return layers.map((l) => ({
    ...l,
    elements: l.elements.flatMap((el) => (el.kind === "fill" && replaced.has(el) ? replaced.get(el)! : [el])),
  }));
}
