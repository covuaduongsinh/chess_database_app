import test from "node:test";
import assert from "node:assert/strict";
import { reviewFens, START_FEN } from "./chess.ts";

test("reviewFens lists the start and every position after a legal move", () => {
  const moves = [
    { uci: "e2e4" },
    { uci: "e7e5" },
    { uci: "g1f3" },
  ];
  const fens = reviewFens(null, moves);
  assert.equal(fens.length, 4);
  assert.equal(fens[0], START_FEN);
  assert.ok(fens[1].startsWith("rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq"));
  assert.ok(fens[2].includes(" w "));
  assert.ok(fens[3].startsWith("rnbqkbnr/pppp1ppp/8/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R b KQkq"));
});

test("reviewFens respects a setup FEN and stops before an illegal move", () => {
  const start = "4k3/8/8/8/8/8/4P3/4K3 w - - 0 1";
  const fens = reviewFens(start, [{ uci: "e2e4" }, { uci: "e8e7" }, { uci: "e1e2" }, { uci: "a1a8" }]);
  assert.equal(fens.length, 4);
  assert.equal(fens[0], "4k3/8/8/8/8/8/4P3/4K3 w - - 0 1");
  assert.ok(fens[1].includes("4P3/8/8/4K3 b"));
  assert.ok(fens[2].includes("4k3/8/8/4P3"));
  assert.ok(fens[3].includes("4K3/8 b"));
});
