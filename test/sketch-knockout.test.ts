// PP1 Sketch: 重なった塗りの下になる部分は縫わない

import { describe, expect, it } from "vitest";
import { compileSketch, flattenPlan } from "../src/sketch/compile";
import { knockOut, knockOutLayers, UNDERLAP } from "../src/sketch/knockout";
import { signedAreaMm } from "../src/sketch/geom";
import { newDoc, uid, type FillEl, type ThreadRef } from "../src/sketch/model";

const YELLOW: ThreadRef = { r: 255, g: 255, b: 0, pecIndex: 13 };
const RED: ThreadRef = { r: 237, g: 23, b: 31, pecIndex: 5 };

function rect(x0: number, y0: number, x1: number, y1: number, color: ThreadRef): FillEl {
  return {
    kind: "fill",
    id: uid(),
    outer: [
      { x: x0, y: y0 },
      { x: x1, y: y0 },
      { x: x1, y: y1 },
      { x: x0, y: y1 },
    ],
    holes: [],
    angleDeg: null,
    color,
  };
}

/** 色ごとの針の位置 (mm) */
function needles(doc: ReturnType<typeof newDoc>) {
  const plan = compileSketch(doc).plan;
  const out = new Map<number, { x: number; y: number }[]>();
  for (const p of flattenPlan(plan)) {
    if (p.move !== 0) continue;
    const r = plan.blocks[p.block].thread.r;
    if (!out.has(r)) out.set(r, []);
    out.get(r)!.push({ x: p.x / 10, y: p.y / 10 });
  }
  return out;
}

describe("knockOut", () => {
  it("重ならなければ元の形のまま (null)", () => {
    expect(knockOut(rect(0, 0, 10, 10, YELLOW), [rect(20, 0, 30, 10, RED)])).toBeNull();
  });

  it("上の面が覆う部分を取り除く。境目は潜り込み幅だけ残す", () => {
    const r = knockOut(rect(-10, -10, 10, 10, YELLOW), [rect(0, -20, 20, 20, RED)])!;
    expect(r.length).toBe(1);
    const xs = r[0].outer.map((p) => p.x);
    expect(Math.min(...xs)).toBeCloseTo(-10, 0);
    // 右端は 0 + 潜り込み幅 付近
    expect(Math.max(...xs)).toBeGreaterThan(UNDERLAP - 0.2);
    expect(Math.max(...xs)).toBeLessThan(UNDERLAP + 0.3);
  });

  it("全部覆われていたら縫わない (空)", () => {
    expect(knockOut(rect(-5, -5, 5, 5, YELLOW), [rect(-10, -10, 10, 10, RED)])).toEqual([]);
  });

  it("真ん中を覆われると穴になり、2つに分けられると2つの面になる", () => {
    const hole = knockOut(rect(-10, -10, 10, 10, YELLOW), [rect(-3, -3, 3, 3, RED)])!;
    expect(hole.length).toBe(1);
    expect(hole[0].holes.length).toBe(1);
    const split = knockOut(rect(-10, -5, 10, 5, YELLOW), [rect(-2, -10, 2, 10, RED)])!;
    expect(split.length).toBe(2);
  });
});

describe("compileSketch: 重なった塗り", () => {
  it("下の色は、上の面の下 (潜り込み幅より内側) を縫わない", () => {
    const doc = newDoc();
    doc.layers[0].elements = [rect(-10, -10, 10, 10, YELLOW)];
    doc.layers[1].elements = [rect(0, 0, 20, 20, RED)];
    const n = needles(doc);
    const yellow = n.get(255)!;
    expect(yellow.length).toBeGreaterThan(50);
    expect(yellow.filter((p) => p.x > UNDERLAP + 0.4 && p.y > UNDERLAP + 0.4).length).toBe(0);
    // 覆われていない部分は縫う
    expect(yellow.some((p) => p.x < -5 && p.y < -5)).toBe(true);
  });

  it("同じレイヤーでは後から描いた面が上。同じ色でも重ねて縫わない", () => {
    const doc = newDoc();
    const a = rect(-10, -10, 10, 10, YELLOW);
    const b = rect(0, 0, 20, 20, YELLOW);
    doc.layers[0].elements = [a, b];
    const [pa, pb] = knockOutLayers(doc.layers)[0].elements as FillEl[];
    // 下 (先に描いた a) は重なり 10×10 を除いた L 字 (潜り込み幅ぶん少し広い)
    const area = Math.abs(signedAreaMm(pa.outer));
    expect(area).toBeGreaterThan(300);
    expect(area).toBeLessThan(300 + 20 * UNDERLAP * 1.5);
    // 上 (後から描いた b) はそのまま
    expect(pb).toBe(b);
  });

  it("全部隠れる下の面は縫わない", () => {
    const doc = newDoc();
    doc.layers[0].elements = [rect(-5, -5, 5, 5, YELLOW)];
    doc.layers[1].elements = [rect(-10, -10, 10, 10, RED)];
    const res = compileSketch(doc);
    expect(res.stats.colors).toBe(1);
    expect(needles(doc).has(255)).toBe(false);
  });

  it("非表示のレイヤーの面では削らない・描いたデータは変えない", () => {
    const doc = newDoc();
    const low = rect(-10, -10, 10, 10, YELLOW);
    doc.layers[0].elements = [low];
    doc.layers[1].elements = [rect(0, 0, 20, 20, RED)];
    doc.layers[1].visible = false;
    expect(knockOutLayers(doc.layers)).toBe(doc.layers);
    doc.layers[1].visible = true;
    knockOutLayers(doc.layers);
    expect(doc.layers[0].elements[0]).toBe(low);
    expect(low.outer.length).toBe(4);
  });
});
