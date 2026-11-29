// 同じレイヤーの同じ色の塗りを一体にする。
//
//  - 描き足したとき (mergeFillIntoLayer): 新しい塗りが、同じレイヤーの同じ色の塗りとつながっていれば
//    (重なる・辺で接する) 1つの塗りに合体する。合体後の塗りは、元からあった塗りの位置 (重なり順)・
//    縫い角度・id を引き継ぐ。
//  - 縫うとき (mergeSameColorFills): 既存の作品や、移動してつながった塗りも、
//    同じレイヤーの同じ色でつながっているものは合体して1つの面として縫う (描いたデータは変えない)。

import { colorKey, type Element, type FillEl, type Layer } from "./model";
import { unionShapes, type Shape } from "./union";

const shapeOf = (f: FillEl): Shape => ({ outer: f.outer, holes: f.holes });

function boxOf(f: FillEl) {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of f.outer) {
    minX = Math.min(minX, p.x);
    minY = Math.min(minY, p.y);
    maxX = Math.max(maxX, p.x);
    maxY = Math.max(maxY, p.y);
  }
  return { minX, minY, maxX, maxY };
}

/** 2つの塗りがつながっているか (合体すると1つの面になる) */
export function fillsConnect(a: FillEl, b: FillEl): boolean {
  const A = boxOf(a);
  const B = boxOf(b);
  const e = 1e-6;
  if (A.maxX < B.minX - e || B.maxX < A.minX - e || A.maxY < B.minY - e || B.maxY < A.minY - e) return false;
  return unionShapes([shapeOf(a), shapeOf(b)]).length === 1;
}

/** 塗りの集まりを1つの塗りに合体する (1つの面にならなければ null)。性質は base を引き継ぐ */
function mergeAll(base: FillEl, group: FillEl[]): FillEl | null {
  const u = unionShapes(group.map(shapeOf));
  if (u.length !== 1) return null;
  return { ...base, outer: u[0].outer, holes: u[0].holes };
}

/**
 * レイヤーに塗りを足す。同じ色の塗りとつながれば合体する。
 * 返り値の elements は新しい配列。merged は合体した (または追加した) 塗り。
 */
export function mergeFillIntoLayer(elements: Element[], el: FillEl): { elements: Element[]; merged: FillEl; joined: number } {
  const ck = colorKey(el.color);
  const same = elements.filter((e): e is FillEl => e.kind === "fill" && colorKey(e.color) === ck);
  // 新しい塗りから、つながっている塗りをたどって集める
  const group: FillEl[] = [el];
  let grew = true;
  while (grew) {
    grew = false;
    for (const f of same) {
      if (group.includes(f)) continue;
      if (group.some((g) => fillsConnect(g, f))) {
        group.push(f);
        grew = true;
      }
    }
  }
  if (group.length === 1) return { elements: [...elements, el], merged: el, joined: 0 };
  // 元からあった塗りのうち、いちばん下 (先に描いた) ものの位置と性質を引き継ぐ
  const members = group.filter((g) => g !== el);
  const firstIndex = Math.min(...members.map((m) => elements.indexOf(m)));
  const base = elements[firstIndex] as FillEl;
  const merged = mergeAll(base, group);
  if (!merged) return { elements: [...elements, el], merged: el, joined: 0 };
  const out: Element[] = [];
  elements.forEach((e, i) => {
    if (i === firstIndex) out.push(merged);
    else if (!members.includes(e as FillEl)) out.push(e);
  });
  return { elements: out, merged, joined: members.length };
}

/**
 * 縫うとき用: 各レイヤーで、同じ色でつながっている塗りを合体したレイヤー列を返す
 * (描いたデータは変えない。合体した塗りは、いちばん下の塗りの位置・性質・id を引き継ぐ)。
 */
export function mergeSameColorFills(layers: Layer[]): Layer[] {
  let changed = false;
  const out = layers.map((layer) => {
    if (!layer.visible) return layer;
    const fills = layer.elements.filter((e): e is FillEl => e.kind === "fill" && e.outer.length >= 3);
    if (fills.length < 2) return layer;
    // つながっている塗りのまとまり (union-find)
    const parent = fills.map((_, i) => i);
    const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i])));
    for (let i = 0; i < fills.length; i++) {
      for (let j = i + 1; j < fills.length; j++) {
        if (colorKey(fills[i].color) !== colorKey(fills[j].color)) continue;
        if (find(i) === find(j)) continue;
        if (fillsConnect(fills[i], fills[j])) parent[find(j)] = find(i);
      }
    }
    const groups = new Map<number, FillEl[]>();
    fills.forEach((f, i) => {
      const r = find(i);
      if (!groups.has(r)) groups.set(r, []);
      groups.get(r)!.push(f);
    });
    const replace = new Map<FillEl, FillEl | null>();
    for (const g of groups.values()) {
      if (g.length < 2) continue;
      const merged = mergeAll(g[0], g); // g[0] がいちばん先に描いた塗り
      if (!merged) continue;
      replace.set(g[0], merged);
      for (const m of g.slice(1)) replace.set(m, null);
    }
    if (replace.size === 0) return layer;
    changed = true;
    const elements: Element[] = [];
    for (const e of layer.elements) {
      if (e.kind === "fill" && replace.has(e)) {
        const r = replace.get(e);
        if (r) elements.push(r);
      } else elements.push(e);
    }
    return { ...layer, elements };
  });
  return changed ? out : layers;
}
