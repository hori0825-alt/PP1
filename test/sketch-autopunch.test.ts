// PP1 Sketch: 線画のオートパンチ (画像の線 → 刺繍の線)

import { describe, expect, it } from "vitest";
import { autoPunch, distanceTransform, otsuThreshold, thin } from "../src/sketch/autopunch";
import { stampCapsule } from "../src/sketch/bucket";
import { polylineLength, signedAreaMm } from "../src/sketch/geom";
import type { ThreadRef } from "../src/sketch/model";

const BLACK: ThreadRef = { r: 0, g: 0, b: 0, pecIndex: 20 };
const CELL = 0.1; // 1画素 = 0.1mm
const N = 600; // 60mm 四方

/** 白い画像に、mm で指定した線 (太さ w mm) を黒で描く */
function canvas(bg = 255) {
  const mask = new Uint8Array(N * N);
  const px = (v: number) => v / CELL + N / 2;
  return {
    line(x0: number, y0: number, x1: number, y1: number, w: number) {
      stampCapsule(mask, N, px(x0), px(y0), px(x1), px(y1), w / 2 / CELL);
    },
    circle(cx: number, cy: number, r: number, w: number) {
      const n = 120;
      for (let i = 0; i < n; i++) {
        const a0 = (i / n) * 2 * Math.PI;
        const a1 = ((i + 1) / n) * 2 * Math.PI;
        this.line(cx + r * Math.cos(a0), cy + r * Math.sin(a0), cx + r * Math.cos(a1), cy + r * Math.sin(a1), w);
      }
    },
    disc(cx: number, cy: number, r: number) {
      this.line(cx, cy, cx, cy, r * 2);
    },
    input() {
      const gray = new Uint8Array(N * N).fill(bg);
      for (let i = 0; i < mask.length; i++) if (mask[i]) gray[i] = 20;
      return { gray, w: N, h: N, cell: CELL, toMm: (x: number, y: number) => ({ x: (x - N / 2) * CELL, y: (y - N / 2) * CELL }) };
    },
  };
}

describe("部品", () => {
  it("大津の方法: 白地と黒い線の間で分ける", () => {
    const g = new Uint8Array(1000).fill(250);
    for (let i = 0; i < 100; i++) g[i] = 30;
    const t = otsuThreshold(g);
    expect(t).toBeGreaterThan(30);
    expect(t).toBeLessThanOrEqual(250);
  });

  it("距離変換: 幅 9 画素の帯の中央は 5", () => {
    const w = 20;
    const h = 20;
    const m = new Uint8Array(w * h);
    for (let y = 5; y < 14; y++) for (let x = 0; x < w; x++) m[y * w + x] = 1;
    const d = distanceTransform(m, w, h);
    expect(d[9 * w + 10]).toBeCloseTo(5, 5);
    expect(d[5 * w + 10]).toBeCloseTo(1, 5);
  });

  it("細線化: 太い帯が1画素幅の線になる", () => {
    const w = 40;
    const h = 20;
    const m = new Uint8Array(w * h);
    for (let y = 6; y < 13; y++) for (let x = 5; x < 35; x++) m[y * w + x] = 1;
    const s = thin(m, w, h);
    for (let x = 10; x < 30; x++) {
      let n = 0;
      for (let y = 0; y < h; y++) n += s[y * w + x];
      expect(n).toBe(1);
    }
  });
});

describe("autoPunch", () => {
  it("まっすぐな線 → 1本の線、太さと長さを測る", () => {
    const c = canvas();
    c.line(-20, 0, 20, 0, 1.0);
    const r = autoPunch(c.input(), { color: BLACK });
    expect(r.strokes.length).toBe(1);
    expect(r.fills.length).toBe(0);
    const s = r.strokes[0];
    expect(s.width).toBeGreaterThanOrEqual(0.8);
    expect(s.width).toBeLessThanOrEqual(1.2);
    expect(polylineLength(s.points)).toBeGreaterThan(38);
    expect(polylineLength(s.points)).toBeLessThan(41);
    for (const p of s.points) expect(Math.abs(p.y)).toBeLessThan(0.15);
  });

  it("円の輪 → 閉じた1本の線", () => {
    const c = canvas();
    c.circle(0, 0, 15, 0.6);
    const r = autoPunch(c.input(), { color: BLACK });
    expect(r.strokes.length).toBe(1);
    const s = r.strokes[0];
    expect(s.closed).toBe(true);
    expect(s.width).toBeGreaterThanOrEqual(0.4);
    expect(s.width).toBeLessThanOrEqual(0.8);
    for (const p of s.points) expect(Math.abs(Math.hypot(p.x, p.y) - 15)).toBeLessThan(0.25);
  });

  it("T字 → まっすぐな横線1本 + 縦線1本 (分かれ目のヒゲは出ない)", () => {
    const c = canvas();
    c.line(-20, -10, 20, -10, 1.0);
    c.line(0, -10, 0, 15, 1.0);
    const r = autoPunch(c.input(), { color: BLACK });
    expect(r.strokes.length).toBe(2);
    const lens = r.strokes.map((s) => polylineLength(s.points)).sort((a, b) => a - b);
    expect(lens[1]).toBeGreaterThan(38); // 横線はつながったまま
    expect(lens[0]).toBeGreaterThan(23);
  });

  it("十字 → 2本の線", () => {
    const c = canvas();
    c.line(-20, 0, 20, 0, 1.0);
    c.line(0, -20, 0, 20, 1.0);
    const r = autoPunch(c.input(), { color: BLACK });
    expect(r.strokes.length).toBe(2);
    for (const s of r.strokes) expect(polylineLength(s.points)).toBeGreaterThan(38);
  });

  it("太い黒い部分 (黒目など) は塗りになり、つながる線は線のまま", () => {
    const c = canvas();
    c.disc(0, 0, 5); // 直径 10mm
    c.line(0, 0, 25, 0, 0.8);
    const r = autoPunch(c.input(), { color: BLACK, fillWidth: 3 });
    expect(r.fills.length).toBe(1);
    const area = Math.abs(signedAreaMm(r.fills[0].outer));
    expect(area).toBeGreaterThan(Math.PI * 4.5 ** 2);
    expect(area).toBeLessThan(Math.PI * 5.5 ** 2);
    expect(r.strokes.length).toBe(1);
    expect(r.strokes[0].width).toBeLessThan(1.2);
    // 塗りにしない設定なら、太い線 (サテン上限 7mm) として残る
    const r2 = autoPunch(c.input(), { color: BLACK, fillWidth: null });
    expect(r2.fills.length).toBe(0);
  });

  it("小さなゴミ・短すぎる線は無視する", () => {
    const c = canvas();
    c.line(-20, 0, 20, 0, 1.0);
    c.disc(10, 10, 0.15); // ゴミ
    c.line(-20, 10, -19.5, 10, 0.5); // 0.5mm の線 (短すぎる)
    const r = autoPunch(c.input(), { color: BLACK, minLength: 1.5 });
    expect(r.strokes.length).toBe(1);
  });

  it("灰色っぽい紙でも線を見分ける (しきい値の自動判定)・太さの固定", () => {
    const c = canvas(200);
    c.circle(0, 0, 10, 1.0);
    const r = autoPunch(c.input(), { color: BLACK, fixedWidth: 0.5 });
    expect(r.strokes.length).toBe(1);
    expect(r.strokes[0].width).toBe(0.5);
    expect(r.threshold).toBeGreaterThan(20);
    expect(r.threshold).toBeLessThanOrEqual(200);
  });
});
