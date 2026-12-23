import { test } from "node:test";
import assert from "node:assert/strict";
import { formatScore, parseInfoLine, winChance, type EngineLine } from "./engine.ts";

test("parseInfoLine reads depth, multipv, score, wdl and pv", () => {
  const line = parseInfoLine(
    "info depth 18 seldepth 24 multipv 2 score cp -35 wdl 310 520 170 nodes 123456 nps 250000 time 500 pv d2d4 d7d5 c2c4",
  );
  assert.deepEqual(line, {
    multipv: 2,
    depth: 18,
    seldepth: 24,
    score: { type: "cp", value: -35 },
    wdl: [310, 520, 170],
    nodes: 123456,
    nps: 250000,
    timeMs: 500,
    pv: ["d2d4", "d7d5", "c2c4"],
  });
});

test("parseInfoLine reads mate and ignores non-search lines", () => {
  assert.deepEqual(parseInfoLine("info depth 12 score mate -3 pv h5f7"), {
    multipv: 1,
    depth: 12,
    seldepth: 0,
    score: { type: "mate", value: -3 },
    pv: ["h5f7"],
  });
  assert.equal(parseInfoLine("info string NNUE evaluation using net.nnue"), null);
  assert.equal(parseInfoLine("bestmove e2e4"), null);
});

test("formatScore from the side to move's and White's view", () => {
  assert.equal(formatScore({ type: "cp", value: 34 }, true), "+0.34");
  assert.equal(formatScore({ type: "cp", value: 34 }, false), "-0.34");
  assert.equal(formatScore({ type: "cp", value: -200 }, true), "-2.00");
  assert.equal(formatScore({ type: "mate", value: 3 }, true), "#3");
  assert.equal(formatScore({ type: "mate", value: 3 }, false), "-#3");
  assert.equal(formatScore({ type: "mate", value: -2 }, false), "#2");
});

test("winChance is white-perspective and bounded", () => {
  const line = (extra: Partial<EngineLine>): EngineLine => ({ multipv: 1, depth: 10, seldepth: 10, pv: [], ...extra });
  assert.equal(winChance(undefined, true), 0.5);
  // WDL is for the side to move: 900 wins, 100 draws, 0 losses => 0.95.
  const near = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-9, `${a} != ${b}`);
  near(winChance(line({ wdl: [900, 100, 0] }), true), 0.95);
  near(winChance(line({ wdl: [900, 100, 0] }), false), 0.05);
  // Centipawns: positive for white > 0.5, negative < 0.5.
  const w = winChance(line({ score: { type: "cp", value: 100 } }), true);
  assert.ok(w > 0.5 && w < 1);
  assert.ok(Math.abs(winChance(line({ score: { type: "cp", value: 100 } }), true) - (1 - winChance(line({ score: { type: "cp", value: 100 } }), false))) < 1e-12);
  assert.equal(winChance(line({ score: { type: "mate", value: 2 } }), true), 1);
  assert.equal(winChance(line({ score: { type: "mate", value: -2 } }), true), 0);
  assert.equal(winChance(line({ score: { type: "mate", value: 2 } }), false), 0);
});
