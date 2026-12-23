import test from "node:test";
import assert from "node:assert/strict";
import {
  classifyMove,
  evalTag,
  formatEvalWhite,
  moveAccuracy,
  scoreToWhite,
  summarizeGame,
  winPercent,
} from "./analysis.ts";

test("scoreToWhite reads both sides' point of view", () => {
  assert.equal(scoreToWhite({ type: "cp", value: 34 }, true), 34);
  assert.equal(scoreToWhite({ type: "cp", value: 34 }, false), -34);
  assert.equal(scoreToWhite({ type: "mate", value: 3 }, true), 10000 - 30);
  assert.equal(scoreToWhite({ type: "mate", value: 3 }, false), -(10000 - 30));
  assert.equal(scoreToWhite(undefined, true), 0);
});

test("formatEvalWhite shows pawns and mates", () => {
  assert.equal(formatEvalWhite(34), "+0.34");
  assert.equal(formatEvalWhite(-120), "-1.20");
  assert.equal(formatEvalWhite(0), "+0.00");
  assert.equal(formatEvalWhite(10000 - 30), "#3");
  assert.equal(formatEvalWhite(-(10000 - 20)), "-#2");
});

test("classifyMove uses the best move and loss thresholds", () => {
  assert.equal(classifyMove("e2e4", "e2e4", 900), "best");
  assert.equal(classifyMove("e2e4", "d2d4", 10), "good");
  assert.equal(classifyMove("e2e4", "d2d4", 60), "inaccuracy");
  assert.equal(classifyMove("e2e4", "d2d4", 150), "mistake");
  assert.equal(classifyMove("e2e4", "d2d4", 400), "blunder");
  assert.equal(classifyMove("e2e4", null, 400), "blunder");
});

test("accuracy is 100 for an equal evaluation and drops with a loss", () => {
  assert.ok(Math.abs(moveAccuracy(50, 50) - 100) < 0.01);
  assert.ok(moveAccuracy(70, 55) < 60);
  assert.ok(winPercent(0) === 50);
});

test("summarizeGame classifies moves and averages per player", () => {
  const moves = [
    { san: "e4", uci: "e2e4", moveNumber: 1, white: true },
    { san: "e5", uci: "e7e5", moveNumber: 1, white: false },
    { san: "Qh5", uci: "d1h5", moveNumber: 2, white: true },
    { san: "Nc6", uci: "b8c6", moveNumber: 2, white: false },
    { san: "Qxf7#", uci: "h5f7", moveNumber: 3, white: true },
  ];
  // White: e4 (best, equal), Qh5 (best, +1.2), Qxf7# (best, mate). Black:
  // e5 (best, equal), Nc6 (allows mate: a blunder; Nf6 was better).
  const positions = [
    { cpWhite: 20, bestMove: "e2e4", pvSan: ["e4"] },
    { cpWhite: -20, bestMove: "e7e5", pvSan: ["e5"] },
    { cpWhite: 120, bestMove: "d1h5", pvSan: ["Qh5"] },
    { cpWhite: 120, bestMove: "g8f6", pvSan: ["Nf6"] },
    { cpWhite: 9990, bestMove: "h5f7", pvSan: ["Qxf7#"] },
    { cpWhite: 9990 },
  ];
  const report = summarizeGame(moves, positions);
  assert.equal(report.moves.length, 5);
  assert.equal(report.moves[0].classification, "best");
  assert.equal(report.moves[1].classification, "best");
  assert.equal(report.moves[2].classification, "best");
  assert.equal(report.moves[3].classification, "blunder");
  assert.equal(report.moves[4].classification, "best");
  assert.equal(report.white.moves, 3);
  assert.equal(report.black.moves, 2);
  assert.equal(report.black.counts.blunder, 1);
  assert.equal(report.black.counts.best, 1);
  assert.ok(report.white.accuracy > 95);
  assert.ok(report.black.accuracy < report.white.accuracy);
  assert.ok(report.black.acpl > 400);
  assert.ok(report.white.acpl < 50);
});

test("summarizeGame caps the loss of one move and ignores a missing engine move", () => {
  const moves = [{ san: "f3", uci: "f2f3", moveNumber: 1, white: true }];
  const report = summarizeGame(moves, [{ cpWhite: 0, bestMove: null }, { cpWhite: -9990 }]);
  assert.equal(report.moves[0].lossCp, 1000);
  assert.equal(report.moves[0].classification, "blunder");
});

test("evalTag writes pawns and mates from White's view", () => {
  assert.equal(evalTag(45), "0.45");
  assert.equal(evalTag(-180), "-1.80");
  assert.equal(evalTag(10000 - 40), "#4");
  assert.equal(evalTag(-(10000 - 10)), "-#1");
});
