// 線画のオートパンチ: 下絵に入れた線画の画像から、刺繍の線 (と太い黒い部分の塗り) を自動で作る。
//
//  1. 濃い部分 (線) を取り出す。境目の濃さは大津の方法で自動に決める (手動でも指定できる)
//  2. 小さなゴミ (点) を消す
//  3. 距離変換で各点の「線の半分の太さ」を測る
//  4. 太い部分 (ベタ塗り) は塗りにして、残りを線として扱う
//  5. 線を細めて中心線 (芯) にし、端点・分かれ目でつながりをたどって線に分ける
//  6. 分かれ目の短いヒゲを消し、まっすぐ続く線どうしはつなげる
//  7. mm の座標に直して点を間引き、測った太さの線にする

import { dilate, traceLoops } from "./bucket";
import { dist, pointInRing, signedAreaMm, simplify } from "./geom";
import { uid, type FillEl, type StrokeEl, type ThreadRef, type Vec } from "./model";

export interface AutoPunchInput {
  /** 明るさ 0 (黒) 〜 255 (白)。透明は白として渡す */
  gray: Uint8Array;
  w: number;
  h: number;
  /** 1画素の大きさ (mm) */
  cell: number;
  /** 画素の座標 (中心が +0.5) → キャンバスの mm 座標 */
  toMm: (x: number, y: number) => Vec;
}

export interface AutoPunchOptions {
  color: ThreadRef;
  /** これより暗い画素を線とみなす (0〜255)。null なら自動 */
  threshold?: number | null;
  /** 線の太さを固定する (mm)。null なら画像の太さに合わせる */
  fixedWidth?: number | null;
  /** これより短い線は無視する (mm) */
  minLength?: number;
  /** この太さ (mm) 以上の部分は塗りにする。null なら塗りにしない */
  fillWidth?: number | null;
}

export interface AutoPunchResult {
  strokes: StrokeEl[];
  fills: FillEl[];
  threshold: number;
}

/** 大津の方法で、明るさのヒストグラムを2つに分ける境目を求める */
export function otsuThreshold(gray: Uint8Array): number {
  const hist = new Array(256).fill(0);
  for (let i = 0; i < gray.length; i++) hist[gray[i]]++;
  const total = gray.length;
  let sum = 0;
  for (let i = 0; i < 256; i++) sum += i * hist[i];
  let sumB = 0;
  let wB = 0;
  let best = 0;
  let t = 128;
  for (let i = 0; i < 256; i++) {
    wB += hist[i];
    if (wB === 0) continue;
    const wF = total - wB;
    if (wF === 0) break;
    sumB += i * hist[i];
    const mB = sumB / wB;
    const mF = (sum - sumB) / wF;
    const between = wB * wF * (mB - mF) * (mB - mF);
    if (between > best) {
      best = between;
      t = i;
    }
  }
  return t + 1;
}

/** 正確なユークリッド距離変換 (Felzenszwalb)。前景の各画素から最も近い背景までの距離 (画素) */
export function distanceTransform(mask: Uint8Array, w: number, h: number): Float32Array {
  const INF = 1e12;
  const f = new Float64Array(Math.max(w, h));
  const d = new Float64Array(Math.max(w, h));
  const v = new Int32Array(Math.max(w, h));
  const z = new Float64Array(Math.max(w, h) + 1);
  const tmp = new Float64Array(w * h);
  const edt1d = (n: number) => {
    let k = 0;
    v[0] = 0;
    z[0] = -INF;
    z[1] = INF;
    for (let q = 1; q < n; q++) {
      let s = (f[q] + q * q - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
      while (s <= z[k]) {
        k--;
        s = (f[q] + q * q - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
      }
      k++;
      v[k] = q;
      z[k] = s;
      z[k + 1] = INF;
    }
    k = 0;
    for (let q = 0; q < n; q++) {
      while (z[k + 1] < q) k++;
      d[q] = (q - v[k]) * (q - v[k]) + f[v[k]];
    }
  };
  for (let x = 0; x < w; x++) {
    for (let y = 0; y < h; y++) f[y] = mask[y * w + x] ? INF : 0;
    edt1d(h);
    for (let y = 0; y < h; y++) tmp[y * w + x] = d[y];
  }
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) f[x] = tmp[y * w + x];
    edt1d(w);
    for (let x = 0; x < w; x++) out[y * w + x] = Math.sqrt(d[x]);
  }
  return out;
}

/** 8近傍でつながった小さなかたまり (area 未満) を消す */
function removeSpecks(mask: Uint8Array, w: number, h: number, minArea: number): void {
  const seen = new Uint8Array(w * h);
  const stack: number[] = [];
  const comp: number[] = [];
  for (let i = 0; i < mask.length; i++) {
    if (!mask[i] || seen[i]) continue;
    comp.length = 0;
    stack.push(i);
    seen[i] = 1;
    while (stack.length) {
      const p = stack.pop()!;
      comp.push(p);
      const x = p % w;
      const y = (p / w) | 0;
      for (let dy = -1; dy <= 1; dy++)
        for (let dx = -1; dx <= 1; dx++) {
          const nx = x + dx;
          const ny = y + dy;
          if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
          const q = ny * w + nx;
          if (mask[q] && !seen[q]) {
            seen[q] = 1;
            stack.push(q);
          }
        }
    }
    if (comp.length < minArea) for (const p of comp) mask[p] = 0;
  }
}

/** Zhang-Suen 細線化。1画素幅の中心線にする */
export function thin(mask: Uint8Array, w: number, h: number): Uint8Array {
  const m = mask.slice();
  // 端の画素は背景とみなす
  for (let x = 0; x < w; x++) m[x] = m[(h - 1) * w + x] = 0;
  for (let y = 0; y < h; y++) m[y * w] = m[y * w + w - 1] = 0;
  const del: number[] = [];
  let changed = true;
  while (changed) {
    changed = false;
    for (let pass = 0; pass < 2; pass++) {
      del.length = 0;
      for (let y = 1; y < h - 1; y++) {
        for (let x = 1; x < w - 1; x++) {
          const i = y * w + x;
          if (!m[i]) continue;
          const p2 = m[i - w];
          const p3 = m[i - w + 1];
          const p4 = m[i + 1];
          const p5 = m[i + w + 1];
          const p6 = m[i + w];
          const p7 = m[i + w - 1];
          const p8 = m[i - 1];
          const p9 = m[i - w - 1];
          const B = p2 + p3 + p4 + p5 + p6 + p7 + p8 + p9;
          if (B < 2 || B > 6) continue;
          const A =
            (+(!p2 && p3) as number) +
            (+(!p3 && p4) as number) +
            (+(!p4 && p5) as number) +
            (+(!p5 && p6) as number) +
            (+(!p6 && p7) as number) +
            (+(!p7 && p8) as number) +
            (+(!p8 && p9) as number) +
            (+(!p9 && p2) as number);
          if (A !== 1) continue;
          if (pass === 0 ? p2 * p4 * p6 === 0 && p4 * p6 * p8 === 0 : p2 * p4 * p8 === 0 && p2 * p6 * p8 === 0) del.push(i);
        }
      }
      if (del.length) {
        changed = true;
        for (const i of del) m[i] = 0;
      }
    }
  }
  return m;
}

const N8: [number, number][] = [
  [0, -1],
  [1, -1],
  [1, 0],
  [1, 1],
  [0, 1],
  [-1, 1],
  [-1, 0],
  [-1, -1],
];

interface Path {
  pts: [number, number][];
  /** 両端のノード番号 (-1 = 輪) */
  a: number;
  b: number;
  closed: boolean;
}

/** 中心線をたどって線 (パス) に分ける。ノード = 端点 / 分かれ目のかたまり */
function tracePaths(sk: Uint8Array, w: number, h: number): { paths: Path[]; nodePos: [number, number][]; nodeDeg: number[] } {
  const at = (x: number, y: number) => x >= 0 && y >= 0 && x < w && y < h && sk[y * w + x] === 1;
  // 周りの 0→1 の変わり目の数 (1 = 端点, 2 = 線の途中, 3以上 = 分かれ目)
  const crossing = (x: number, y: number) => {
    let c = 0;
    for (let k = 0; k < 8; k++) {
      const a = N8[k];
      const b = N8[(k + 1) % 8];
      if (!at(x + a[0], y + a[1]) && at(x + b[0], y + b[1])) c++;
    }
    return c;
  };
  const nodeId = new Int32Array(w * h).fill(-1);
  const nodePos: [number, number][] = [];
  // 分かれ目の画素は、隣り合うものを1つのノードにまとめる
  const isJ = new Uint8Array(w * h);
  const isE = new Uint8Array(w * h);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      if (!sk[y * w + x]) continue;
      const c = crossing(x, y);
      if (c >= 3) isJ[y * w + x] = 1;
      else if (c <= 1) isE[y * w + x] = 1;
    }
  for (let i = 0; i < w * h; i++) {
    if (!(isJ[i] || isE[i]) || nodeId[i] >= 0) continue;
    const id = nodePos.length;
    const stack = [i];
    nodeId[i] = id;
    let sx = 0;
    let sy = 0;
    let n = 0;
    while (stack.length) {
      const p = stack.pop()!;
      const x = p % w;
      const y = (p / w) | 0;
      sx += x;
      sy += y;
      n++;
      if (!isJ[p]) continue; // 端点は1画素で1ノード
      for (const [dx, dy] of N8) {
        const q = (y + dy) * w + (x + dx);
        if (at(x + dx, y + dy) && isJ[q] && nodeId[q] < 0) {
          nodeId[q] = id;
          stack.push(q);
        }
      }
    }
    nodePos.push([sx / n, sy / n]);
  }
  const nodeDeg = new Array(nodePos.length).fill(0);
  const visited = new Uint8Array(w * h);
  const paths: Path[] = [];
  const walk = (sx: number, sy: number, startNode: number, fx: number, fy: number) => {
    const pts: [number, number][] = [[sx, sy], [fx, fy]];
    let px = sx;
    let py = sy;
    let cx = fx;
    let cy = fy;
    for (let guard = 0; guard < w * h; guard++) {
      const ci = cy * w + cx;
      if (nodeId[ci] >= 0) {
        return { pts, end: nodeId[ci] };
      }
      visited[ci] = 1;
      // 次の画素: 先にノード、次に未訪問の4近傍、最後に斜め
      let next: [number, number] | null = null;
      for (const pass of [0, 1, 2]) {
        for (const [dx, dy] of N8) {
          const nx = cx + dx;
          const ny = cy + dy;
          if (!at(nx, ny) || (nx === px && ny === py)) continue;
          const ni = ny * w + nx;
          if (pass === 0 && nodeId[ni] >= 0 && !(nodeId[ni] === startNode && pts.length <= 2)) next = [nx, ny];
          else if (pass === 1 && !visited[ni] && nodeId[ni] < 0 && (dx === 0 || dy === 0)) next = [nx, ny];
          else if (pass === 2 && !visited[ni] && nodeId[ni] < 0) next = [nx, ny];
          if (next) break;
        }
        if (next) break;
      }
      if (!next) return { pts, end: -1 };
      px = cx;
      py = cy;
      [cx, cy] = next;
      pts.push([cx, cy]);
    }
    return { pts, end: -1 };
  };
  // ノードから出る線
  for (let i = 0; i < w * h; i++) {
    if (nodeId[i] < 0) continue;
    const x = i % w;
    const y = (i / w) | 0;
    for (const [dx, dy] of N8) {
      const nx = x + dx;
      const ny = y + dy;
      if (!at(nx, ny)) continue;
      const ni = ny * w + nx;
      if (nodeId[ni] >= 0 || visited[ni]) continue;
      const r = walk(x, y, nodeId[i], nx, ny);
      const a = nodeId[i];
      const b = r.end;
      // 端を各ノードの代表点にそろえる
      const pts = r.pts.slice();
      pts[0] = nodePos[a];
      if (b >= 0) pts[pts.length - 1] = nodePos[b];
      paths.push({ pts, a, b, closed: false });
      nodeDeg[a]++;
      if (b >= 0) nodeDeg[b]++;
    }
  }
  // まだたどっていない部分: 途中の画素から両方向にたどる。
  // 一周して戻ってきたときだけ輪 (円など)。そうでなければ端点・分かれ目で終わる線
  const adjacent = (p: [number, number], q: [number, number]) => Math.abs(p[0] - q[0]) <= 1 && Math.abs(p[1] - q[1]) <= 1;
  for (let i = 0; i < w * h; i++) {
    if (!sk[i] || visited[i] || nodeId[i] >= 0) continue;
    const x = i % w;
    const y = (i / w) | 0;
    visited[i] = 1;
    const free = () => {
      for (const [dx, dy] of N8) {
        const nx = x + dx;
        const ny = y + dy;
        if (at(nx, ny) && !visited[ny * w + nx] && nodeId[ny * w + nx] < 0) return [nx, ny] as [number, number];
      }
      for (const [dx, dy] of N8) {
        const nx = x + dx;
        const ny = y + dy;
        if (at(nx, ny) && nodeId[ny * w + nx] >= 0) return [nx, ny] as [number, number];
      }
      return null;
    };
    const f1 = free();
    if (!f1) continue;
    const r1 = walk(x, y, -2, f1[0], f1[1]);
    const last = r1.pts[r1.pts.length - 1];
    if (r1.end < 0 && r1.pts.length > 4 && adjacent(last, [x, y])) {
      paths.push({ pts: r1.pts, a: -1, b: -1, closed: true });
      continue;
    }
    // 反対向き
    const f2 = free();
    let back: [number, number][] = [[x, y]];
    let a = -1;
    if (f2 && !(f2[0] === f1[0] && f2[1] === f1[1])) {
      const r2 = walk(x, y, -2, f2[0], f2[1]);
      back = r2.pts;
      a = r2.end;
    }
    const pts = [...back.slice().reverse(), ...r1.pts.slice(1)];
    const b = r1.end;
    if (a >= 0) pts[0] = nodePos[a];
    if (b >= 0) pts[pts.length - 1] = nodePos[b];
    paths.push({ pts, a, b, closed: false });
    if (a >= 0) nodeDeg[a]++;
    if (b >= 0) nodeDeg[b]++;
  }
  return { paths, nodePos, nodeDeg };
}

const plen = (p: [number, number][]) => {
  let L = 0;
  for (let i = 1; i < p.length; i++) L += Math.hypot(p[i][0] - p[i - 1][0], p[i][1] - p[i - 1][1]);
  return L;
};

/** パス p の、ノード n 側の端から出ていく向き (look 画素ぶん先を見る) */
function outDir(p: Path, n: number, look: number): [number, number] {
  const pts = p.a === n ? p.pts : [...p.pts].reverse();
  const o = pts[0];
  let q = pts[pts.length - 1];
  let acc = 0;
  for (let i = 1; i < pts.length; i++) {
    acc += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
    if (acc >= look) {
      q = pts[i];
      break;
    }
  }
  const L = Math.hypot(q[0] - o[0], q[1] - o[1]) || 1;
  return [(q[0] - o[0]) / L, (q[1] - o[1]) / L];
}

/** 分かれ目の短いヒゲを消し、まっすぐ続く線どうしをつなぐ */
function tidy(paths: Path[], nodeDeg: number[], spur: number, look: number): Path[] {
  let ps = paths.slice();
  // 1. ヒゲ: 片方が端点で、もう片方が分かれ目の短い線
  for (let it = 0; it < 2; it++) {
    const deg = new Array(nodeDeg.length).fill(0);
    for (const p of ps) {
      if (p.a >= 0) deg[p.a]++;
      if (p.b >= 0) deg[p.b]++;
    }
    ps = ps.filter((p) => {
      if (p.closed || p.a < 0 || p.b < 0) return true;
      const tip = deg[p.a] === 1 ? p.a : deg[p.b] === 1 ? p.b : -1;
      const other = tip === p.a ? p.b : p.a;
      if (tip < 0 || deg[other] < 3) return true;
      return plen(p.pts) >= spur;
    });
  }
  // 2. つなぐ: 分かれ目で、向きがほぼ一直線 (140° 以上) の2本を1本に
  for (let guard = 0; guard < 10000; guard++) {
    const ends = new Map<number, Path[]>();
    for (const p of ps) {
      if (p.closed) continue;
      for (const n of [p.a, p.b]) {
        if (n < 0) continue;
        if (!ends.has(n)) ends.set(n, []);
        if (!ends.get(n)!.includes(p)) ends.get(n)!.push(p);
      }
    }
    let joined = false;
    for (const [n, list] of ends) {
      const cand = list.filter((p) => p.a !== p.b);
      if (cand.length < 2) continue;
      // 2本だけなら必ずつなぐ。3本以上なら、いちばん一直線に近い2本 (140° 以上) だけをつなぐ
      let best: [Path, Path] | null = null;
      let bestStraight = cand.length === 2 ? -Infinity : Math.cos((40 * Math.PI) / 180);
      for (let i = 0; i < cand.length; i++)
        for (let j = i + 1; j < cand.length; j++) {
          const d1 = outDir(cand[i], n, look);
          const d2 = outDir(cand[j], n, look);
          const straight = -(d1[0] * d2[0] + d1[1] * d2[1]); // 1 = 真反対 (一直線)
          if (straight > bestStraight) {
            bestStraight = straight;
            best = [cand[i], cand[j]];
          }
        }
      if (!best) continue;
      const [p, q] = best;
      const pp = p.b === n ? p.pts : [...p.pts].reverse();
      const qq = q.a === n ? q.pts : [...q.pts].reverse();
      const na = p.b === n ? p.a : p.b;
      const nb = q.a === n ? q.b : q.a;
      const merged: Path = { pts: [...pp, ...qq.slice(1)], a: na, b: nb, closed: false };
      // 同じノードに戻ってきて、そこに他の線がなければ輪
      if (na === nb && na >= 0 && (ends.get(na)?.length ?? 0) === 2) {
        merged.closed = true;
        merged.a = merged.b = -1;
        merged.pts = merged.pts.slice(0, -1);
      }
      ps = ps.filter((x) => x !== p && x !== q);
      ps.push(merged);
      joined = true;
      break;
    }
    if (!joined) break;
  }
  return ps;
}

/** 前後の画素の平均で、画素の階段をならす */
function smoothPx(p: [number, number][], closed: boolean, k = 2): [number, number][] {
  const n = p.length;
  if (n < 5) return p;
  return p.map((_, i) => {
    if (!closed && (i < k || i >= n - k)) {
      // 端は位置を保つ (つながりがずれないように)
      if (i === 0 || i === n - 1) return p[i];
    }
    let sx = 0;
    let sy = 0;
    let c = 0;
    for (let j = -k; j <= k; j++) {
      let m = i + j;
      if (closed) m = (m + n) % n;
      else if (m < 0 || m >= n) continue;
      sx += p[m][0];
      sy += p[m][1];
      c++;
    }
    return [sx / c, sy / c] as [number, number];
  });
}

export function autoPunch(input: AutoPunchInput, opts: AutoPunchOptions): AutoPunchResult {
  const { gray, w, h, cell, toMm } = input;
  const threshold = opts.threshold ?? Math.min(200, otsuThreshold(gray));

  // 1. 線の画素
  const fg = new Uint8Array(w * h);
  for (let i = 0; i < gray.length; i++) fg[i] = gray[i] < threshold ? 1 : 0;

  // 2-3. 太さ。ゴミ・ヒゲ・短い線・塗りにする太さの基準は、mm の固定値ではなく
  //      「この絵の線の太さ」に合わせて決める (小さく置いた絵でも細部を捨てないように)
  const dt = distanceTransform(fg, w, h);
  // 線の中心 (距離が周りより大きい「尾根」) の値の中央値 × 2。尾根の数は面積でなく長さに比例するので、
  // 大きなベタ塗りがあっても普通の線の太さが基準になる
  const lineW = (() => {
    const v: number[] = [];
    for (let y = 1; y < h - 1; y++)
      for (let x = 1; x < w - 1; x++) {
        const i = y * w + x;
        const d = dt[i];
        if (d < 1) continue;
        if (d >= dt[i - 1] && d >= dt[i + 1] && d >= dt[i - w] && d >= dt[i + w]) v.push(d);
      }
    if (v.length === 0) return 2;
    v.sort((a, b) => a - b);
    return Math.max(2, 2 * v[v.length >> 1]);
  })();
  const speck = Math.max(4, Math.round((0.8 * lineW) ** 2 / 2));
  removeSpecks(fg, w, h, speck);

  // 4. 太い部分は塗りに
  const fills: FillEl[] = [];
  let lineMask = fg;
  if (opts.fillWidth) {
    // 普通の線の約 2.5 倍以上 (かつ fillWidth mm 以上) の太さの部分を塗りにする
    const R = Math.max(2, Math.round(Math.max(2.5 * lineW, opts.fillWidth / cell) / 2));
    const core = new Uint8Array(w * h);
    let any = false;
    for (let i = 0; i < dt.length; i++)
      if (dt[i] >= R) {
        core[i] = 1;
        any = true;
      }
    if (any) {
      const N = Math.max(w, h);
      // traceLoops / dilate は正方形の格子なので、正方形に広げて計算する
      const sq = (src: Uint8Array) => {
        const o = new Uint8Array(N * N);
        for (let y = 0; y < h; y++) o.set(src.subarray(y * w, y * w + w), y * N);
        return o;
      };
      const thickSq = dilate(sq(core), N, R, null);
      const fgSq = sq(fg);
      for (let i = 0; i < thickSq.length; i++) thickSq[i] = thickSq[i] && fgSq[i] ? 1 : 0;
      fills.push(...blobFills(thickSq, N, cell, toMm, opts.color));
      // 線からは、塗りにした部分とその縁 (2画素) を除く。線は塗りの縁で止まり、塗りのふちが細い輪として残らない
      const cut = dilate(thickSq, N, 2, null);
      lineMask = new Uint8Array(w * h);
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) lineMask[y * w + x] = fg[y * w + x] && !cut[y * N + x] ? 1 : 0;
      removeSpecks(lineMask, w, h, speck);
    }
  }

  // 5. 中心線をたどる
  const sk = thin(lineMask, w, h);
  const { paths, nodeDeg } = tracePaths(sk, w, h);

  // 太さ (画素): 中心線上の距離の中央値
  const medianWidthPx = (() => {
    const v: number[] = [];
    for (let i = 0; i < sk.length; i++) if (sk[i]) v.push(dt[i]);
    v.sort((a, b) => a - b);
    return v.length ? 2 * v[v.length >> 1] : 2;
  })();
  // 6. ヒゲ取り・つなぎ
  const tidied = tidy(paths, nodeDeg, Math.max(3, medianWidthPx * 1.5), Math.max(3, medianWidthPx * 1.5));
  // 線の太さくらいより短いものは点のゴミ (指定があればそれより短い線も無視)
  const minLength = Math.max(opts.minLength ?? 0, medianWidthPx * cell);

  // 7. 線にする
  // 細線化すると線の先が太さの半分ほど短くなるので、行き止まりの端は元の線の先まで伸ばす
  const endCount = new Map<number, number>();
  for (const p of tidied) {
    if (p.closed) continue;
    for (const n of [p.a, p.b]) if (n >= 0) endCount.set(n, (endCount.get(n) ?? 0) + 1);
  }
  const extend = (pts: [number, number][], atEnd: boolean): [number, number][] => {
    const q = atEnd ? pts : [...pts].reverse();
    const tip = q[q.length - 1];
    const back = q[Math.max(0, q.length - 4)];
    const dx = tip[0] - back[0];
    const dy = tip[1] - back[1];
    const L = Math.hypot(dx, dy);
    const r = (dt[Math.round(tip[1]) * w + Math.round(tip[0])] ?? 0) - 0.5;
    if (L < 1e-6 || r <= 0) return pts;
    // 伸ばした先も線の上にある所まで
    let k = r;
    while (k > 0) {
      const ex = Math.round(tip[0] + (dx / L) * k);
      const ey = Math.round(tip[1] + (dy / L) * k);
      if (ex >= 0 && ey >= 0 && ex < w && ey < h && fg[ey * w + ex]) break;
      k -= 0.5;
    }
    if (k <= 0) return pts;
    const ext: [number, number] = [tip[0] + (dx / L) * k, tip[1] + (dy / L) * k];
    return atEnd ? [...pts, ext] : [ext, ...pts];
  };
  const strokes: StrokeEl[] = [];
  for (const p0 of tidied) {
    let p = p0;
    if (!p.closed && p.pts.length >= 2) {
      let pts = p.pts;
      if (p.b < 0 || endCount.get(p.b) === 1) pts = extend(pts, true);
      if (p.a < 0 || endCount.get(p.a) === 1) pts = extend(pts, false);
      p = { ...p, pts };
    }
    if (p.pts.length < 2) continue;
    const lenMm = plen(p.pts) * cell;
    if (lenMm < minLength) continue;
    let width: number;
    if (opts.fixedWidth) width = opts.fixedWidth;
    else {
      const ds = p.pts
        .map(([x, y]) => dt[Math.round(y) * w + Math.round(x)] ?? 0)
        .filter((d) => d > 0)
        .sort((a, b) => a - b);
      const d = ds.length ? ds[ds.length >> 1] : 1;
      // 中心から縁 (線の外の画素の中心) までの距離 d → 線の太さ ≒ (2d - 0.5) 画素
      // (境目のぼかしを線の外とみなすぶん、少し細く測れるのを補う)
      width = Math.round(Math.min(7, Math.max(0.3, (2 * d - 0.5) * cell)) * 10) / 10;
    }
    let pts = smoothPx(p.pts, p.closed).map(([x, y]) => toMm(x + 0.5, y + 0.5));
    if (p.closed && pts.length > 2 && dist(pts[0], pts[pts.length - 1]) < cell * 2) pts = pts.slice(0, -1);
    const simp = p.closed ? simplify([...pts, pts[0]], 0.05).slice(0, -1) : simplify(pts, 0.05);
    if (simp.length < 2 || (p.closed && simp.length < 3)) continue;
    strokes.push({
      kind: "stroke",
      id: uid(),
      points: simp,
      closed: p.closed,
      width,
      style: "auto",
      color: { ...opts.color },
    });
  }
  return { strokes, fills, threshold };
}

/** 塗りにする部分の輪郭から、塗り (外周 + 穴) を作る */
function blobFills(mask: Uint8Array, N: number, cell: number, toMm: (x: number, y: number) => Vec, color: ThreadRef): FillEl[] {
  const rings = traceLoops(mask, N)
    .map((loop) => {
      // 画素の角の座標 → mm。階段は前後の平均でならす
      const raw = loop.map(([x, y]) => [x, y] as [number, number]);
      const sm = smoothPx(raw, true).map(([x, y]) => toMm(x, y));
      const ring = simplify([...sm, sm[0]], 0.05).slice(0, -1);
      return { ring, area: signedAreaMm(sm) };
    })
    .filter((r) => r.ring.length >= 3);
  const minArea = 1.0;
  // 画素座標と mm 座標で向きが変わることがあるので、面積の大きさで外周/穴を判定する
  const sign = Math.sign(rings.reduce((s, r) => (Math.abs(r.area) > Math.abs(s) ? r.area : s), 0)) || 1;
  const outers = rings.filter((r) => r.area * sign > minArea);
  const holes = rings.filter((r) => r.area * sign < -0.3);
  void cell;
  return outers.map((o) => ({
    kind: "fill" as const,
    id: uid(),
    outer: sign > 0 ? o.ring : [...o.ring].reverse(),
    holes: holes.filter((hh) => pointInRing(hh.ring[0], o.ring)).map((hh) => (sign > 0 ? hh.ring : [...hh.ring].reverse())),
    angleDeg: null,
    color: { ...color },
  }));
}
