// PP1 Sketch: 糸を切らずに一筆書きで縫う

import { describe, expect, it } from "vitest";
import { compileSketch, flattenPlan } from "../src/sketch/compile";
import { buildGraph, components, routeComponent, stepPoints } from "../src/sketch/onestroke";
import { newDoc, uid, type StrokeEl, type ThreadRef, type Vec } from "../src/sketch/model";

const BLACK: ThreadRef = { r: 0, g: 0, b: 0, pecIndex: 20 };

function line(pts: [number, number][], closed = false, width = 0.6): StrokeEl {
  return {
    kind: "stroke",
    id: uid(),
    points: pts.map(([x, y]) => ({ x, y })),
    closed,
    width,
    style: "running",
    color: BLACK,
  };
}

function docWith(strokes: StrokeEl[], oneStroke: boolean) {
  const doc = newDoc();
  const layer = doc.layers[1];
  layer.elements.push(...strokes);
  layer.oneStroke = oneStroke;
  return doc;
}

/** 道順が全ての辺を1回以上通り、本番は各辺ちょうど1回、つながっている */
function checkRoute(strokes: StrokeEl[]) {
  const g = buildGraph(strokes);
  const comps = components(g);
  for (const c of comps) {
    const steps = routeComponent(g, c, null);
    expect(new Set(steps.map((s) => s.edge))).toEqual(new Set(c));
    expect(steps.filter((s) => s.real).length).toBe(c.length);
    for (let i = 1; i < steps.length; i++) {
      const a = stepPoints(g, steps[i - 1]);
      const b = stepPoints(g, steps[i]);
      expect(a[a.length - 1]).toEqual(b[0]);
    }
  }
  return { g, comps };
}

describe("一筆書きの道順", () => {
  it("T 字: 線の端が別の線の途中に接すると、そこで分けてつなぐ", () => {
    const { g, comps } = checkRoute([
      line([
        [-10, 0],
        [10, 0],
      ]),
      line([
        [0, 0.2],
        [0, 10],
      ]),
    ]);
    expect(comps.length).toBe(1);
    expect(g.edges.length).toBe(3);
  });

  it("X 字: 交わる線は交点で分ける", () => {
    const { g, comps } = checkRoute([
      line([
        [-10, 0],
        [10, 0],
      ]),
      line([
        [0, -10],
        [0, 10],
      ]),
    ]);
    expect(comps.length).toBe(1);
    expect(g.edges.length).toBe(4);
  });

  it("星形 (行き止まりが多い) でも全部を通る", () => {
    const arms: StrokeEl[] = [];
    for (let k = 0; k < 5; k++) {
      const a = (k * 2 * Math.PI) / 5;
      arms.push(
        line([
          [0, 0],
          [Math.cos(a) * 10, Math.sin(a) * 10],
        ]),
      );
    }
    checkRoute(arms);
  });

  it("輪に線が付いた形", () => {
    const ring: [number, number][] = [];
    for (let k = 0; k < 24; k++) ring.push([Math.cos((k * Math.PI) / 12) * 8, Math.sin((k * Math.PI) / 12) * 8]);
    const { comps } = checkRoute([
      line(ring, true),
      line([
        [8, 0],
        [20, 0],
      ]),
    ]);
    expect(comps.length).toBe(1);
  });
});

describe("一筆書きで縫う", () => {
  // 離れた3つの形 (糸切り距離より離れている)
  const shapes = () => [
    line([
      [-30, -20],
      [-10, -20],
    ]),
    line([
      [-20, -30],
      [-20, -10],
    ]),
    line([
      [20, 20],
      [30, 25],
      [20, 30],
    ]),
    line([
      [-30, 25],
      [-20, 20],
    ]),
  ];

  it("一筆書きのレイヤーでは糸を切らない", () => {
    const off = compileSketch(docWith(shapes(), false));
    const on = compileSketch(docWith(shapes(), true));
    expect(off.stats.trims).toBeGreaterThan(0);
    expect(on.stats.trims).toBe(0);
    // つながった十字は1本の縫い目になる (部品は3つ)
    expect(on.seq.length).toBe(3);
    expect(on.seq.every((q) => q.styleLabel === "一筆書き")).toBe(true);
  });

  it("縫い目は元の線の上にある", () => {
    const strokes = shapes();
    const res = compileSketch(docWith(strokes, true));
    const flat = flattenPlan(res.plan).filter((f) => f.move === 0);
    const near = (p: Vec) =>
      strokes.some((s) =>
        s.points.some((q, i) => {
          if (i === 0) return false;
          const a = s.points[i - 1];
          const dx = q.x - a.x;
          const dy = q.y - a.y;
          const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy)));
          return Math.hypot(a.x + dx * t - p.x, a.y + dy * t - p.y) < 0.5;
        }),
      );
    for (const f of flat) expect(near({ x: f.x / 10, y: f.y / 10 })).toBe(true);
  });
});
