// 面 (外周 + 穴) どうしの合体 (和)。
//
// 元の輪郭の辺だけを使って正確に求める (格子に置き換えないので、何度合体しても形が崩れない):
//   1. すべての辺を、他の面の辺と交わる点・接する点で区切る
//   2. 区切った小さな辺のうち、片側だけが「どれかの面の内側」になっているものが合体後の輪郭
//      (外周の面積が正になる向き = +y が下の座標で内側を右に見る向き にそろえる)
//   3. 輪郭の辺を端点でつないで輪にし、外周 (面積が正) と穴 (負) に分ける

import { pointInRing, pointInShape, signedAreaMm } from "./geom";
import type { Vec } from "./model";

export interface Shape {
  outer: Vec[];
  holes: Vec[][];
}

interface Edge {
  a: Vec;
  b: Vec;
  shape: number;
  /** この辺を区切る点 (a からの割合 t と点) */
  cuts: { t: number; p: Vec }[];
}

const EPS = 1e-9;

function ringsOf(s: Shape): Vec[][] {
  return [s.outer, ...s.holes].filter((r) => r.length >= 3);
}

function bboxOf(e: Edge) {
  return {
    minX: Math.min(e.a.x, e.b.x),
    maxX: Math.max(e.a.x, e.b.x),
    minY: Math.min(e.a.y, e.b.y),
    maxY: Math.max(e.a.y, e.b.y),
  };
}

/** 点 p が線分 e 上 (端を除く) にあれば、その割合 t */
function onSegment(p: Vec, e: Edge): number | null {
  const dx = e.b.x - e.a.x;
  const dy = e.b.y - e.a.y;
  const L2 = dx * dx + dy * dy;
  if (L2 < EPS) return null;
  const t = ((p.x - e.a.x) * dx + (p.y - e.a.y) * dy) / L2;
  if (t <= 1e-7 || t >= 1 - 1e-7) return null;
  const qx = e.a.x + dx * t;
  const qy = e.a.y + dy * t;
  return Math.hypot(p.x - qx, p.y - qy) < 1e-6 ? t : null;
}

/** 2つの線分が (端以外で) 交わる点 */
function crossing(e: Edge, f: Edge): { t: number; u: number; p: Vec } | null {
  const rx = e.b.x - e.a.x;
  const ry = e.b.y - e.a.y;
  const sx = f.b.x - f.a.x;
  const sy = f.b.y - f.a.y;
  const den = rx * sy - ry * sx;
  if (Math.abs(den) < 1e-12) return null; // 平行 (重なる場合は onSegment で区切る)
  const qx = f.a.x - e.a.x;
  const qy = f.a.y - e.a.y;
  const t = (qx * sy - qy * sx) / den;
  const u = (qx * ry - qy * rx) / den;
  if (t <= 1e-9 || t >= 1 - 1e-9 || u <= 1e-9 || u >= 1 - 1e-9) return null;
  return { t, u, p: { x: e.a.x + rx * t, y: e.a.y + ry * t } };
}

const key = (p: Vec) => `${Math.round(p.x * 1e5)},${Math.round(p.y * 1e5)}`;

/**
 * 面の集まりを合体する。重なっている (つながっている) ものは1つの面に、
 * 離れているものは別々の面のまま返す。
 */
export function unionShapes(shapes: Shape[]): Shape[] {
  const src = shapes.filter((s) => s.outer.length >= 3 && Math.abs(signedAreaMm(s.outer)) > 1e-6);
  if (src.length <= 1) return src.map((s) => ({ outer: s.outer.slice(), holes: s.holes.map((h) => h.slice()) }));

  // 1. 辺の一覧
  const edges: Edge[] = [];
  src.forEach((s, si) => {
    for (const ring of ringsOf(s)) {
      for (let i = 0; i < ring.length; i++) {
        const a = ring[i];
        const b = ring[(i + 1) % ring.length];
        if (Math.hypot(b.x - a.x, b.y - a.y) > 1e-7) edges.push({ a, b, shape: si, cuts: [] });
      }
    }
  });
  // 2. 交点・接点で区切る (違う面どうしだけ)
  const boxes = edges.map(bboxOf);
  for (let i = 0; i < edges.length; i++) {
    for (let j = i + 1; j < edges.length; j++) {
      const e = edges[i];
      const f = edges[j];
      if (e.shape === f.shape) continue;
      const A = boxes[i];
      const B = boxes[j];
      if (A.maxX < B.minX - 1e-6 || B.maxX < A.minX - 1e-6 || A.maxY < B.minY - 1e-6 || B.maxY < A.minY - 1e-6) continue;
      const c = crossing(e, f);
      if (c) {
        e.cuts.push({ t: c.t, p: c.p });
        f.cuts.push({ t: c.u, p: c.p });
        continue;
      }
      // 一直線に重なる・T字に接する: 相手の端点で区切る
      for (const p of [f.a, f.b]) {
        const t = onSegment(p, e);
        if (t !== null) e.cuts.push({ t, p });
      }
      for (const p of [e.a, e.b]) {
        const t = onSegment(p, f);
        if (t !== null) f.cuts.push({ t, p });
      }
    }
  }

  const insideAny = (p: Vec) => src.some((s) => pointInShape(p, s.outer, s.holes));

  // 3. 輪郭になる小さな辺を、内側を右に見る向きで集める
  const segs = new Map<string, { a: Vec; b: Vec }>();
  for (const e of edges) {
    const pts = [e.a, ...e.cuts.sort((x, y) => x.t - y.t).map((c) => c.p), e.b];
    for (let k = 0; k < pts.length - 1; k++) {
      const p = pts[k];
      const q = pts[k + 1];
      const dx = q.x - p.x;
      const dy = q.y - p.y;
      const L = Math.hypot(dx, dy);
      if (L < 1e-7) continue;
      const m = { x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 };
      // n = (dy, -dx)/L の側を A、反対側を B とする
      const nx = dy / L;
      const ny = -dx / L;
      const eps = Math.min(1e-4, L / 4);
      const inA = insideAny({ x: m.x + nx * eps, y: m.y + ny * eps });
      const inB = insideAny({ x: m.x - nx * eps, y: m.y - ny * eps });
      if (inA === inB) continue;
      // p→q で内側が B 側 (= 面積が正になる向き) になるように
      const [a, b] = inB ? [p, q] : [q, p];
      segs.set(`${key(a)}>${key(b)}`, { a, b }); // 同じ辺の重複を除く
    }
  }

  // 4. 端点でつないで輪にする
  const byStart = new Map<string, { a: Vec; b: Vec; used: boolean }[]>();
  for (const s of segs.values()) {
    const k = key(s.a);
    if (!byStart.has(k)) byStart.set(k, []);
    byStart.get(k)!.push({ ...s, used: false });
  }
  const rings: Vec[][] = [];
  for (const list of byStart.values()) {
    for (const start of list) {
      if (start.used) continue;
      start.used = true;
      const ring: Vec[] = [start.a];
      let cur = start;
      for (let guard = 0; guard < segs.size + 2; guard++) {
        const endKey = key(cur.b);
        if (endKey === key(start.a)) break;
        ring.push(cur.b);
        const cands = (byStart.get(endKey) ?? []).filter((s) => !s.used);
        if (cands.length === 0) break;
        // 分かれ道 (面が点で接する所) では、いちばん右へ曲がる辺を選ぶ
        let next = cands[0];
        if (cands.length > 1) {
          const inA = Math.atan2(cur.b.y - cur.a.y, cur.b.x - cur.a.x);
          let best = Infinity;
          for (const c of cands) {
            let turn = Math.atan2(c.b.y - c.a.y, c.b.x - c.a.x) - inA;
            while (turn <= -Math.PI) turn += 2 * Math.PI;
            while (turn > Math.PI) turn -= 2 * Math.PI;
            // 画面座標 (+y 下) では、右回りが正の角度
            const score = -turn;
            if (score < best) {
              best = score;
              next = c;
            }
          }
        }
        next.used = true;
        cur = next;
      }
      if (ring.length >= 3) rings.push(simplifyCollinear(ring));
    }
  }

  // 5. 外周と穴に分ける
  const withArea = rings.filter((r) => r.length >= 3).map((r) => ({ r, area: signedAreaMm(r) }));
  const outers = withArea.filter((x) => x.area > 1e-6).sort((a, b) => a.area - b.area);
  const holes = withArea.filter((x) => x.area < -1e-6);
  const result: Shape[] = outers.map((o) => ({ outer: o.r, holes: [] as Vec[][] }));
  for (const h of holes) {
    // 穴を含むいちばん小さい外周へ
    const idx = outers.findIndex((o) => pointInRing(h.r[0], o.r) || pointInRing(midOf(h.r), o.r));
    if (idx >= 0) result[idx].holes.push(h.r);
  }
  return result;
}

function midOf(r: Vec[]): Vec {
  return { x: (r[0].x + r[1].x) / 2, y: (r[0].y + r[1].y) / 2 };
}

/** 一直線上の余分な点 (区切りで増えた点) を除く */
function simplifyCollinear(r: Vec[]): Vec[] {
  const out: Vec[] = [];
  const n = r.length;
  for (let i = 0; i < n; i++) {
    const a = r[(i - 1 + n) % n];
    const b = r[i];
    const c = r[(i + 1) % n];
    const cross = (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x);
    const L = Math.hypot(c.x - a.x, c.y - a.y);
    if (L < 1e-9 || Math.abs(cross) / L > 1e-7) out.push(b);
  }
  return out.length >= 3 ? out : r;
}

/** 面積 (穴を除く) */
export function shapeArea(s: Shape): number {
  return Math.abs(signedAreaMm(s.outer)) - s.holes.reduce((t, h) => t + Math.abs(signedAreaMm(h)), 0);
}

/** 2つの面が (面積のある) 重なりを持つか */
export function shapesOverlap(a: Shape, b: Shape): boolean {
  const u = unionShapes([a, b]);
  if (u.length !== 1) return false;
  return shapeArea(u[0]) < shapeArea(a) + shapeArea(b) - 0.01;
}
