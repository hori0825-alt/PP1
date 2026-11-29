// PP1 Sketch: 面の合体 (同じレイヤーの同じ色を一体にする)

import { describe, expect, it } from "vitest";
import { pointInShape, signedAreaMm } from "../src/sketch/geom";
import type { Vec } from "../src/sketch/model";
import { shapeArea, shapesOverlap, unionShapes, type Shape } from "../src/sketch/union";

const sq = (x0: number, y0: number, x1: number, y1: number): Shape => ({
  outer: [
    { x: x0, y: y0 },
    { x: x1, y: y0 },
    { x: x1, y: y1 },
    { x: x0, y: y1 },
  ],
  holes: [],
});
const circle = (cx: number, cy: number, r: number, n = 64): Shape => ({
  outer: Array.from({ length: n }, (_, i) => ({ x: cx + r * Math.cos((i / n) * 2 * Math.PI), y: cy + r * Math.sin((i / n) * 2 * Math.PI) })),
  holes: [],
});
const inside = (shapes: Shape[], p: Vec) => shapes.some((s) => pointInShape(p, s.outer, s.holes));

describe("unionShapes", () => {
  it("重なる2つの四角は1つの面 (L字)", () => {
    const u = unionShapes([sq(0, 0, 10, 10), sq(5, 5, 15, 15)]);
    expect(u.length).toBe(1);
    expect(shapeArea(u[0])).toBeCloseTo(175, 6);
    expect(signedAreaMm(u[0].outer)).toBeGreaterThan(0);
    expect(u[0].outer.length).toBe(8);
  });

  it("離れた面は別々のまま", () => {
    const u = unionShapes([sq(0, 0, 10, 10), sq(20, 0, 30, 10)]);
    expect(u.length).toBe(2);
  });

  it("辺が一直線に重なる四角も、つなぎ目なく1つになる", () => {
    const u = unionShapes([sq(0, 0, 10, 10), sq(5, 0, 15, 10)]);
    expect(u.length).toBe(1);
    expect(shapeArea(u[0])).toBeCloseTo(150, 6);
    expect(u[0].outer.length).toBe(4);
  });

  it("4本の棒で囲むと、真ん中は穴になる", () => {
    const u = unionShapes([sq(0, 0, 30, 5), sq(0, 25, 30, 30), sq(0, 0, 5, 30), sq(25, 0, 30, 30)]);
    expect(u.length).toBe(1);
    expect(u[0].holes.length).toBe(1);
    expect(shapeArea(u[0])).toBeCloseTo(900 - 400, 6);
    expect(inside(u, { x: 15, y: 15 })).toBe(false);
    expect(inside(u, { x: 2, y: 15 })).toBe(true);
  });

  it("円どうしの合体は、元の輪郭の点をそのまま使う (形が崩れない)", () => {
    const a = circle(0, 0, 10);
    const b = circle(12, 0, 10);
    const u = unionShapes([a, b]);
    expect(u.length).toBe(1);
    // 合体後の輪郭の点は、元の円周上 (または交点) にある
    for (const p of u[0].outer) {
      const d = Math.min(Math.abs(Math.hypot(p.x, p.y) - 10), Math.abs(Math.hypot(p.x - 12, p.y) - 10));
      expect(d).toBeLessThan(0.2);
    }
    // 何度合体しても変わらない
    const again = unionShapes([u[0], circle(6, 0, 1)]);
    expect(shapeArea(again[0])).toBeCloseTo(shapeArea(u[0]), 6);
  });

  it("穴のある面に重ねて塗ると、穴の重なった部分が埋まる", () => {
    const ring: Shape = { outer: sq(0, 0, 20, 20).outer, holes: [sq(5, 5, 15, 15).outer.slice().reverse()] };
    const u = unionShapes([ring, sq(10, 8, 25, 12)]);
    expect(u.length).toBe(1);
    expect(inside(u, { x: 12, y: 10 })).toBe(true); // 埋まった
    expect(inside(u, { x: 7, y: 7 })).toBe(false); // 残った穴
    expect(inside(u, { x: 22, y: 10 })).toBe(true);
  });

  it("角だけで接する四角は別々", () => {
    const u = unionShapes([sq(0, 0, 10, 10), sq(10, 10, 20, 20)]);
    expect(u.length).toBe(2);
    expect(u.reduce((t, s) => t + shapeArea(s), 0)).toBeCloseTo(200, 6);
  });

  it("shapesOverlap: 面積のある重なりだけを重なりとみなす", () => {
    expect(shapesOverlap(sq(0, 0, 10, 10), sq(5, 5, 15, 15))).toBe(true);
    expect(shapesOverlap(sq(0, 0, 10, 10), sq(10, 0, 20, 10))).toBe(false);
    expect(shapesOverlap(sq(0, 0, 10, 10), sq(20, 0, 30, 10))).toBe(false);
  });
});
