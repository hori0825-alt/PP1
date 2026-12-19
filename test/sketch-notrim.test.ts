// PP1 Sketch: 「糸切りなし」のレイヤーは糸を切らず、渡り糸で次の線へ移る

import { describe, expect, it } from "vitest";
import { compileSketch, flattenPlan } from "../src/sketch/compile";
import { newDoc, parseDoc, uid, type StrokeEl, type ThreadRef } from "../src/sketch/model";

const BLACK: ThreadRef = { r: 0, g: 0, b: 0, pecIndex: 20 };

function line(pts: [number, number][]): StrokeEl {
  return { kind: "stroke", id: uid(), points: pts.map(([x, y]) => ({ x, y })), closed: false, width: 0.6, style: "running", color: BLACK };
}

const shapes = () => [
  line([[-30, -20], [-10, -20]]),
  line([[-20, -30], [-20, -10]]),
  line([[20, 20], [30, 25], [20, 30]]),
  line([[-30, 25], [-20, 20]]),
];

function docWith(noTrim: boolean) {
  const doc = newDoc();
  doc.layers[1].elements.push(...shapes());
  doc.layers[1].noTrim = noTrim;
  return doc;
}

describe("糸切りなし", () => {
  it("レイヤーの中では糸を切らず渡り糸で移る。同じ所を2度縫わない", () => {
    const off = compileSketch(docWith(false));
    const on = compileSketch(docWith(true));
    expect(off.stats.trims).toBeGreaterThan(0);
    expect(on.stats.trims).toBe(0);
    expect(on.stats.jumps).toBeGreaterThan(0);
    // 線は1本ずつ (部品の数は線の数と同じ)、針数もほぼ同じ (往復しない)
    expect(on.seq.length).toBe(4);
    expect(Math.abs(on.stats.stitches - off.stats.stitches)).toBeLessThan(10);
    const flat = flattenPlan(on.plan);
    expect(flat.slice(1).filter((f) => f.move === 2).length).toBe(0);
  });

  it("別のレイヤーへ移るときは今まで通り (糸切りあり)", () => {
    const doc = docWith(true);
    doc.layers[0].elements.push(line([[40, -40], [45, -40]]));
    expect(compileSketch(doc).stats.trims).toBe(1);
  });

  it("v1.8.0 の一筆書きの印は糸切りなしとして読む", () => {
    const doc = newDoc();
    (doc.layers[1] as unknown as { oneStroke: boolean }).oneStroke = true;
    const back = parseDoc(JSON.stringify(doc));
    expect(back.layers[1].noTrim).toBe(true);
    expect("oneStroke" in back.layers[1]).toBe(false);
  });
});

describe("細いサテン", () => {
  it("0.8mm より細いサテンは 0.8mm で縫い、知らせる", () => {
    const doc = newDoc();
    const s = line([[-10, 0], [10, 0]]);
    s.style = "satin";
    s.width = 0.4;
    doc.layers[1].elements.push(s);
    const res = compileSketch(doc);
    expect(res.warnings.some((w) => w.includes("0.8mm"))).toBe(true);
    const ys = flattenPlan(res.plan).map((f) => f.y / 10);
    const spread = Math.max(...ys) - Math.min(...ys);
    expect(spread).toBeGreaterThan(0.85);
    expect(spread).toBeLessThan(1.05);
  });

  it("1mm のサテンはその太さで縫う", () => {
    const doc = newDoc();
    const s = line([[-10, 0], [10, 0]]);
    s.style = "satin";
    s.width = 1;
    doc.layers[1].elements.push(s);
    const res = compileSketch(doc);
    expect(res.warnings.length).toBe(0);
    const ys = flattenPlan(res.plan).map((f) => f.y / 10);
    expect(Math.max(...ys) - Math.min(...ys)).toBeGreaterThan(1.05);
  });
});
