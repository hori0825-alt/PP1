// PP1 Sketch: 同じレイヤーの同じ色の塗りを一体にする

import { describe, expect, it } from "vitest";
import { compileSketch } from "../src/sketch/compile";
import { signedAreaMm } from "../src/sketch/geom";
import { fillsConnect, mergeFillIntoLayer, mergeSameColorFills } from "../src/sketch/merge";
import { newDoc, uid, type FillEl, type StrokeEl, type ThreadRef } from "../src/sketch/model";

const YELLOW: ThreadRef = { r: 255, g: 255, b: 0, pecIndex: 13 };
const RED: ThreadRef = { r: 237, g: 23, b: 31, pecIndex: 5 };

function rect(x0: number, y0: number, x1: number, y1: number, color: ThreadRef, angleDeg: number | null = null): FillEl {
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
    angleDeg,
    color,
  };
}

describe("mergeFillIntoLayer (描き足したとき)", () => {
  it("同じ色の塗りに重ねて塗ると1つになり、元の塗りの位置・id・縫い角度を引き継ぐ", () => {
    const a = rect(0, 0, 10, 10, YELLOW, 30);
    const red = rect(20, 0, 30, 10, RED);
    const r = mergeFillIntoLayer([a, red], rect(5, 5, 15, 15, YELLOW));
    expect(r.joined).toBe(1);
    expect(r.elements.length).toBe(2);
    expect(r.elements[0]).toBe(r.merged);
    expect(r.merged.id).toBe(a.id);
    expect(r.merged.angleDeg).toBe(30);
    expect(Math.abs(signedAreaMm(r.merged.outer))).toBeCloseTo(175, 6);
    expect(r.elements[1]).toBe(red);
  });

  it("離れた2つの塗りの間を塗ってつなぐと、3つが1つになる", () => {
    const a = rect(0, 0, 10, 10, YELLOW);
    const b = rect(20, 0, 30, 10, YELLOW);
    const r = mergeFillIntoLayer([a, b], rect(8, 3, 22, 7, YELLOW));
    expect(r.joined).toBe(2);
    expect(r.elements.length).toBe(1);
    expect(r.merged.id).toBe(a.id);
  });

  it("色が違う・離れている塗りとは合体しない", () => {
    const a = rect(0, 0, 10, 10, RED);
    const r1 = mergeFillIntoLayer([a], rect(5, 5, 15, 15, YELLOW));
    expect(r1.joined).toBe(0);
    expect(r1.elements.length).toBe(2);
    const r2 = mergeFillIntoLayer([rect(0, 0, 10, 10, YELLOW)], rect(20, 20, 30, 30, YELLOW));
    expect(r2.joined).toBe(0);
    expect(r2.elements.length).toBe(2);
  });

  it("線は合体しない", () => {
    const line: StrokeEl = { kind: "stroke", id: uid(), points: [{ x: 0, y: 5 }, { x: 20, y: 5 }], closed: false, width: 1, style: "auto", color: YELLOW };
    const r = mergeFillIntoLayer([line], rect(0, 0, 10, 10, YELLOW));
    expect(r.joined).toBe(0);
    expect(r.elements.length).toBe(2);
  });

  it("辺で接する塗りはつながる、角だけ接する塗りはつながらない", () => {
    expect(fillsConnect(rect(0, 0, 10, 10, YELLOW), rect(10, 0, 20, 10, YELLOW))).toBe(true);
    expect(fillsConnect(rect(0, 0, 10, 10, YELLOW), rect(10, 10, 20, 20, YELLOW))).toBe(false);
  });
});

describe("mergeSameColorFills (縫うとき)", () => {
  it("既存の作品の、同じレイヤーの同じ色でつながる塗りは1つの面として縫う", () => {
    const doc = newDoc();
    const a = rect(0, 0, 10, 10, YELLOW);
    const b = rect(5, 5, 15, 15, YELLOW);
    doc.layers[0].elements = [a, b];
    const merged = mergeSameColorFills(doc.layers);
    expect(merged[0].elements.length).toBe(1);
    expect(merged[0].elements[0].id).toBe(a.id);
    // 描いたデータは変えない
    expect(doc.layers[0].elements).toEqual([a, b]);
    const res = compileSketch(doc);
    expect(res.seq.length).toBe(1);
    expect(res.stats.trims).toBe(0);
  });

  it("違うレイヤーの同じ色は合体しない (重なり部分は下を削る)", () => {
    const doc = newDoc();
    doc.layers[0].elements = [rect(0, 0, 10, 10, YELLOW)];
    doc.layers[1].elements = [rect(5, 5, 15, 15, YELLOW)];
    expect(mergeSameColorFills(doc.layers)).toBe(doc.layers);
    expect(compileSketch(doc).seq.length).toBe(2);
  });
});
