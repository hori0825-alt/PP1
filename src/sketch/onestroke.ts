// 一筆書き: 線の集まりを、糸を切らずに縫える1本の道順にする。
//
//  1. 線どうしが接する所・交わる所を「点」、点と点の間の線を「辺」としたつながりの図を作る
//     (線の端が別の線の途中に接する T 字、線どうしが交わる X 字も点にする)
//  2. つながっている部分ごとに、全部の辺を通る道順を作る。
//     一筆で回れない (行き止まりが多い) ところは、同じ辺をもう一度通る (郵便配達の経路の考え方:
//     奇数の点どうしを最短の道でつなぐ辺を足してから、オイラー路をたどる)
//  3. 同じ辺を2回以上通るときは、最後の1回を本番の縫い目、それより前は細い移動の縫い目にする
//     (移動の縫い目が本番の線の下に隠れる)

import { dist } from "./geom";
import type { StrokeEl, Vec } from "./model";

export interface OsEdge {
  /** 元の線 (太さ・縫い方・色を引き継ぐ) */
  stroke: StrokeEl;
  /** a → b の点列 (mm) */
  pts: Vec[];
  a: number;
  b: number;
  length: number;
}

export interface OsStep {
  edge: number;
  /** b → a の向きに通る */
  reversed: boolean;
  /** 本番の縫い目 (false なら移動の縫い目) */
  real: boolean;
}

export interface OsGraph {
  nodes: Vec[];
  edges: OsEdge[];
}

const plen = (p: Vec[]) => {
  let L = 0;
  for (let i = 1; i < p.length; i++) L += dist(p[i - 1], p[i]);
  return L;
};

/** 点 p から線分 ab への最短点の割合 t と距離 */
function projSeg(p: Vec, a: Vec, b: Vec): { t: number; d: number; q: Vec } {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const L2 = dx * dx + dy * dy;
  const t = L2 < 1e-12 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / L2));
  const q = { x: a.x + dx * t, y: a.y + dy * t };
  return { t, d: dist(p, q), q };
}

function crossSeg(a: Vec, b: Vec, c: Vec, d: Vec): { t: number; u: number; p: Vec } | null {
  const rx = b.x - a.x;
  const ry = b.y - a.y;
  const sx = d.x - c.x;
  const sy = d.y - c.y;
  const den = rx * sy - ry * sx;
  if (Math.abs(den) < 1e-12) return null;
  const qx = c.x - a.x;
  const qy = c.y - a.y;
  const t = (qx * sy - qy * sx) / den;
  const u = (qx * ry - qy * rx) / den;
  if (t <= 1e-6 || t >= 1 - 1e-6 || u <= 1e-6 || u >= 1 - 1e-6) return null;
  return { t, u, p: { x: a.x + rx * t, y: a.y + ry * t } };
}

/**
 * 線の集まりから、つながりの図を作る。tol (mm) 以内に近づく端は接しているとみなす
 * (線の太さに応じて広げる)。
 */
export function buildGraph(strokes: StrokeEl[], tol = 0.5): OsGraph {
  // 各線の点列 (閉じた線は始点に戻す) と、区切る位置 (線分番号 + 割合)
  const lines = strokes
    .filter((s) => s.points.length >= 2 || (s.closed && s.points.length >= 3))
    .map((s) => ({ s, pts: s.closed ? [...s.points, s.points[0]] : s.points.slice(), cuts: [] as { seg: number; t: number; p: Vec }[] }));
  const tolOf = (s: StrokeEl) => Math.max(tol, s.width * 0.6);

  // 1a. 線の端が、別の線の途中に接する (T 字)
  for (const A of lines) {
    if (A.s.closed) continue;
    for (const end of [A.pts[0], A.pts[A.pts.length - 1]]) {
      for (const B of lines) {
        if (B === A) continue;
        const tl = Math.max(tolOf(A.s), tolOf(B.s));
        let best: { seg: number; t: number; d: number; q: Vec } | null = null;
        for (let i = 0; i < B.pts.length - 1; i++) {
          const r = projSeg(end, B.pts[i], B.pts[i + 1]);
          if (r.d <= tl && (!best || r.d < best.d)) best = { seg: i, t: r.t, d: r.d, q: r.q };
        }
        if (!best) continue;
        // B の端に接しているなら区切らない (端どうしは後でまとめる)
        if (!B.s.closed && (dist(best.q, B.pts[0]) <= tl || dist(best.q, B.pts[B.pts.length - 1]) <= tl)) continue;
        B.cuts.push({ seg: best.seg, t: best.t, p: best.q });
      }
    }
  }
  // 1b. 線どうしが交わる (X 字)
  for (let i = 0; i < lines.length; i++)
    for (let j = i + 1; j < lines.length; j++) {
      const A = lines[i];
      const B = lines[j];
      for (let p = 0; p < A.pts.length - 1; p++) {
        const a0 = A.pts[p];
        const a1 = A.pts[p + 1];
        for (let q = 0; q < B.pts.length - 1; q++) {
          const b0 = B.pts[q];
          const b1 = B.pts[q + 1];
          if (Math.max(a0.x, a1.x) < Math.min(b0.x, b1.x) || Math.max(b0.x, b1.x) < Math.min(a0.x, a1.x)) continue;
          if (Math.max(a0.y, a1.y) < Math.min(b0.y, b1.y) || Math.max(b0.y, b1.y) < Math.min(a0.y, a1.y)) continue;
          const c = crossSeg(a0, a1, b0, b1);
          if (!c) continue;
          A.cuts.push({ seg: p, t: c.t, p: c.p });
          B.cuts.push({ seg: q, t: c.u, p: c.p });
        }
      }
    }

  // 2. 点 (近いものはまとめる)
  const nodes: Vec[] = [];
  const nodeOf = (p: Vec, tl: number): number => {
    let best = -1;
    let bd = tl;
    nodes.forEach((n, i) => {
      const d = dist(n, p);
      if (d <= bd) {
        bd = d;
        best = i;
      }
    });
    if (best >= 0) return best;
    nodes.push({ x: p.x, y: p.y });
    return nodes.length - 1;
  };

  // 3. 辺: 区切りの位置で線を分ける
  const edges: OsEdge[] = [];
  for (const L of lines) {
    const tl = tolOf(L.s);
    const cuts = L.cuts.sort((x, y) => x.seg - y.seg || x.t - y.t);
    // 区切りを含む点列を作り、区切りの位置を覚える
    const pts: Vec[] = [L.pts[0]];
    const cutIdx: number[] = [];
    let ci = 0;
    for (let i = 0; i < L.pts.length - 1; i++) {
      while (ci < cuts.length && cuts[ci].seg === i) {
        const c = cuts[ci++];
        if (dist(c.p, pts[pts.length - 1]) > 1e-6) pts.push(c.p);
        cutIdx.push(pts.length - 1);
      }
      pts.push(L.pts[i + 1]);
    }
    const marks = L.s.closed ? [...new Set(cutIdx)] : [0, ...new Set(cutIdx), pts.length - 1];
    if (L.s.closed && marks.length === 0) {
      // どこにも接していない閉じた線: 始点を点にした輪
      const n = nodeOf(pts[0], tl);
      edges.push({ stroke: L.s, pts, a: n, b: n, length: plen(pts) });
      continue;
    }
    const sorted = [...marks].sort((a, b) => a - b);
    if (L.s.closed) {
      // 輪は区切りから区切りへ (最後は始点をまたいで最初の区切りへ)
      for (let k = 0; k < sorted.length; k++) {
        const s0 = sorted[k];
        const s1 = sorted[(k + 1) % sorted.length];
        const seg = s1 > s0 ? pts.slice(s0, s1 + 1) : [...pts.slice(s0), ...pts.slice(1, s1 + 1)];
        if (seg.length < 2) continue;
        edges.push({ stroke: L.s, pts: seg, a: nodeOf(seg[0], tl), b: nodeOf(seg[seg.length - 1], tl), length: plen(seg) });
      }
    } else {
      for (let k = 0; k < sorted.length - 1; k++) {
        const seg = pts.slice(sorted[k], sorted[k + 1] + 1);
        if (seg.length < 2 || plen(seg) < 1e-6) continue;
        edges.push({ stroke: L.s, pts: seg, a: nodeOf(seg[0], tl), b: nodeOf(seg[seg.length - 1], tl), length: plen(seg) });
      }
    }
  }
  // 辺の端を、まとめた点の位置にそろえる (つながりがずれないように)
  for (const e of edges) {
    e.pts = [nodes[e.a], ...e.pts.slice(1, -1), nodes[e.b]];
  }
  return { nodes, edges };
}

/** つながっている部分ごとの辺の番号 */
export function components(g: OsGraph): number[][] {
  const parent = g.nodes.map((_, i) => i);
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  for (const e of g.edges) parent[find(e.a)] = find(e.b);
  const groups = new Map<number, number[]>();
  g.edges.forEach((e, i) => {
    const r = find(e.a);
    if (!groups.has(r)) groups.set(r, []);
    groups.get(r)!.push(i);
  });
  return [...groups.values()];
}

/** 点 s からの最短距離と、たどる辺 (Dijkstra) */
function shortest(g: OsGraph, edgeIds: number[], s: number): { d: Map<number, number>; via: Map<number, number> } {
  const adj = new Map<number, number[]>();
  for (const id of edgeIds) {
    const e = g.edges[id];
    for (const n of [e.a, e.b]) {
      if (!adj.has(n)) adj.set(n, []);
      adj.get(n)!.push(id);
    }
  }
  const d = new Map<number, number>([[s, 0]]);
  const via = new Map<number, number>();
  const done = new Set<number>();
  for (;;) {
    let u = -1;
    let best = Infinity;
    for (const [n, v] of d) if (!done.has(n) && v < best) {
      best = v;
      u = n;
    }
    if (u < 0) break;
    done.add(u);
    for (const id of adj.get(u) ?? []) {
      const e = g.edges[id];
      const v = e.a === u ? e.b : e.a;
      const nd = best + e.length;
      if (nd < (d.get(v) ?? Infinity)) {
        d.set(v, nd);
        via.set(v, id);
      }
    }
  }
  return { d, via };
}

/**
 * つながった1つの部分を、1本の道順にする。start に近い所から始める。
 * 返り値は辺を通る順番 (同じ辺を何度か通ることがある)。
 */
export function routeComponent(g: OsGraph, edgeIds: number[], start: Vec | null): OsStep[] {
  // 次数
  const deg = new Map<number, number>();
  for (const id of edgeIds) {
    const e = g.edges[id];
    deg.set(e.a, (deg.get(e.a) ?? 0) + 1);
    deg.set(e.b, (deg.get(e.b) ?? 0) + 1);
  }
  const odd = [...deg.entries()].filter(([, v]) => v % 2 === 1).map(([n]) => n);
  // 奇数の点を2つずつ最短の道でつなぐ (最後の2つは道の始まりと終わりにする)
  const extra: number[] = []; // 足す辺 (もう一度通る辺)
  const sp = new Map<number, ReturnType<typeof shortest>>();
  const spOf = (n: number) => {
    if (!sp.has(n)) sp.set(n, shortest(g, edgeIds, n));
    return sp.get(n)!;
  };
  const rest = new Set(odd);
  while (rest.size > 2) {
    // いちばん近い2つを組にする
    let bp: [number, number] | null = null;
    let bd = Infinity;
    const arr = [...rest];
    for (let i = 0; i < arr.length; i++) {
      const r = spOf(arr[i]);
      for (let j = i + 1; j < arr.length; j++) {
        const dd = r.d.get(arr[j]) ?? Infinity;
        if (dd < bd) {
          bd = dd;
          bp = [arr[i], arr[j]];
        }
      }
    }
    if (!bp) break;
    const [s, t] = bp;
    const r = spOf(s);
    let cur = t;
    while (cur !== s) {
      const id = r.via.get(cur);
      if (id === undefined) break;
      extra.push(id);
      const e = g.edges[id];
      cur = e.a === cur ? e.b : e.a;
    }
    rest.delete(s);
    rest.delete(t);
  }
  // 始まりの点: 残った奇数の点のうち start に近い方 (なければ start に近い点)
  const ends = [...rest];
  const near = (ns: number[]) =>
    ns.reduce((best, n) => (start && dist(g.nodes[n], start) < dist(g.nodes[best], start) ? n : best), ns[0]);
  const begin = ends.length ? near(ends) : near([...deg.keys()]);

  // オイラー路 (Hierholzer)
  const all = [...edgeIds, ...extra].map((id, k) => ({ id, k }));
  const adj = new Map<number, { id: number; k: number }[]>();
  for (const item of all) {
    const e = g.edges[item.id];
    for (const n of e.a === e.b ? [e.a] : [e.a, e.b]) {
      if (!adj.has(n)) adj.set(n, []);
      adj.get(n)!.push(item);
    }
  }
  const used = new Set<number>();
  const stack: { node: number; via: { id: number; k: number; from: number } | null }[] = [{ node: begin, via: null }];
  const out: { id: number; from: number }[] = [];
  while (stack.length) {
    const top = stack[stack.length - 1];
    const list = adj.get(top.node) ?? [];
    while (list.length && used.has(list[list.length - 1].k)) list.pop();
    if (list.length) {
      const item = list.pop()!;
      used.add(item.k);
      const e = g.edges[item.id];
      const next = e.a === top.node ? e.b : e.a;
      stack.push({ node: next, via: { id: item.id, k: item.k, from: top.node } });
    } else {
      stack.pop();
      if (top.via) out.push({ id: top.via.id, from: top.via.from });
    }
  }
  out.reverse();
  // 同じ辺を何度か通るときは、最後の1回を本番に
  const lastIdx = new Map<number, number>();
  out.forEach((s, i) => lastIdx.set(s.id, i));
  return out.map((s, i) => ({ edge: s.id, reversed: g.edges[s.id].a !== s.from, real: lastIdx.get(s.id) === i }));
}

/** 道順の点列 (mm) */
export function stepPoints(g: OsGraph, step: OsStep): Vec[] {
  const p = g.edges[step.edge].pts;
  return step.reversed ? [...p].reverse() : p;
}
