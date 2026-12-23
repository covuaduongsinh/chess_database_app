import { test } from "node:test";
import assert from "node:assert/strict";
import {
  buildTree,
  deleteMoveAt,
  findMoveById,
  isPromotion,
  lineTree,
  legalDests,
  mainLinePath,
  nagGlyph,
  parseAnnotations,
  parseShapes,
  pathTo,
  playUci,
  positionOf,
  promoteMoveAt,
  pvToSan,
  resolve,
  serializePgn,
  shapesCommand,
  uciFields,
} from "./chess.ts";
import type { Headers, Notation } from "./types.ts";

function move(id: number, san: string, uci: string, moveNumber: number, white: boolean, extra = {}) {
  return {
    id,
    san,
    uci,
    moveNumber,
    white,
    nags: [],
    commentBefore: "",
    commentAfter: "",
    clock: null,
    eval: null,
    variations: [],
    ...extra,
  };
}

const notation: Notation = {
  rootComment: "A game",
  moves: [
    move(1, "e4", "e2e4", 1, true, {
      variations: [[move(10, "d4", "d2d4", 1, true)]],
    }),
    move(2, "e5", "e7e5", 1, false, {
      variations: [[move(20, "c5", "c7c5", 1, false)]],
    }),
    move(3, "Nf3", "g1f3", 2, true),
  ],
};

test("buildTree: main line and siblings for variations", () => {
  const tree = buildTree(notation);
  assert.equal(tree.children.length, 2);
  assert.equal(tree.children[0].san, "e4");
  assert.equal(tree.children[1].san, "d4");
  const e4 = tree.children[0];
  assert.equal(e4.next.children.length, 2);
  assert.equal(e4.next.children[0].san, "e5");
  assert.equal(e4.next.children[1].san, "c5");
  assert.equal(e4.next.children[0].next.children[0].san, "Nf3");
});

test("resolve, pathTo, mainLinePath", () => {
  const tree = buildTree(notation);
  const r = resolve(tree, [1, 2, 3]);
  assert.deepEqual(
    r.moves.map((m) => m.san),
    ["e4", "e5", "Nf3"],
  );
  assert.equal(r.pos.children.length, 0);
  // A path into a variation.
  const v = resolve(tree, [10]);
  assert.equal(v.moves[0].san, "d4");
  assert.deepEqual(resolve(tree, [1, 999, 3]).path, [1]);
  assert.deepEqual(pathTo(tree, 20), [1, 20]);
  assert.equal(pathTo(tree, 999), null);
  assert.deepEqual(mainLinePath(tree), [1, 2, 3]);
  assert.deepEqual(mainLinePath(buildTree({ rootComment: "", moves: [] })), []);
});

test("positionOf and playUci", () => {
  const tree = buildTree(notation);
  const p = positionOf(resolve(tree, [1, 2, 3]).moves);
  assert.equal(p.position.turn, "b");
  assert.equal(p.position.fen, "rnbqkbnr/pppp1ppp/8/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R b KQkq - 1 2");
  assert.deepEqual(p.position.lastMove, ["g1", "f3"]);
  assert.equal(playUci(p.chess, "zzzz"), null);
});

test("legalDests, isPromotion, pvToSan", () => {
  const start = positionOf([]).chess;
  const dests = legalDests(start);
  assert.equal(dests.get("g1")?.sort().join(","), "f3,h3");
  assert.equal(dests.size, 10);
  assert.equal(isPromotion(start, "e2", "e4"), false);

  const promoFen = "8/P7/8/8/8/8/7p/K6k w - - 0 1";
  const promo = positionOf([], promoFen).chess;
  assert.equal(isPromotion(promo, "a7", "a8"), true);
  const r = playUci(promo, "a7a8q");
  assert.equal(r?.promotion, "q");

  // A PV is converted to SAN until an illegal move.
  const pv = pvToSan(
    "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
    ["e2e4", "e7e5", "g1f3", "e1e8"],
  );
  assert.deepEqual(pv, ["e4", "e5", "Nf3"]);
});

test("uciFields and nagGlyph", () => {
  assert.deepEqual(uciFields("e7e8q"), { from: "e7", to: "e8", promotion: "q" });
  assert.deepEqual(uciFields("e2e4"), { from: "e2", to: "e4", promotion: undefined });
  assert.equal(nagGlyph(3), "!!");
  assert.equal(nagGlyph(4), "??");
  assert.equal(nagGlyph(999), "");
});

test("parseAnnotations reads cal arrows and csl circles", () => {
  const a = parseAnnotations("Good move [%cal Gg1f3,Rd1d8] [%csl Ge4,Bd5] more");
  assert.deepEqual(a.arrows, [
    { brush: "green", orig: "g1", dest: "f3" },
    { brush: "red", orig: "d1", dest: "d8" },
  ]);
  assert.deepEqual(a.circles, [
    { brush: "green", orig: "e4" },
    { brush: "blue", orig: "d5" },
  ]);
  assert.deepEqual(parseAnnotations("plain comment").arrows, []);
});

test("serializePgn: headers, shapes, comments, NAGs, commands and variations", () => {
  const headers: Headers = {
    event: "Club",
    site: "",
    date: "2024.01.02",
    round: "3",
    white: "Alice",
    black: "Bob",
    result: "1-0",
    whiteElo: 1800,
    blackElo: null,
    eco: "C20",
    annotator: "",
    extra: [["TimeControl", "300+3"]],
  };
  const game: Notation = {
    rootComment: "Intro {x}",
    moves: [
      move(1, "e4", "e2e4", 1, true, {
        nags: [1],
        commentBefore: "",
        commentAfter: "good",
        clock: "0:03:00",
        eval: "0.3",
        shapes: [
          { orig: "e4", brush: "green" },
          { orig: "g1", dest: "f3", brush: "red" },
        ],
        variations: [[move(10, "d4", "d2d4", 1, true, { commentAfter: "alt" })]],
      }),
      move(2, "e5", "e7e5", 1, false, {
        commentBefore: "Sicilian style",
        commentAfter: "ok",
        variations: [],
      }),
    ],
  };
  const pgn = serializePgn(headers, null, game.rootComment, buildTree(game));
  assert.match(pgn, /\[Event "Club"\]/);
  assert.match(pgn, /\[Site "\?"\]/);
  assert.match(pgn, /\[Date "2024\.01\.02"\]/);
  assert.match(pgn, /\[Result "1-0"\]/);
  assert.match(pgn, /\[WhiteElo "1800"\]/);
  assert.doesNotMatch(pgn, /BlackElo/);
  assert.match(pgn, /\[ECO "C20"\]/);
  assert.match(pgn, /\[TimeControl "300\+3"\]/);
  assert.doesNotMatch(pgn, /SetUp/);
  assert.match(pgn, /\{Intro \{x\)\}/);
  assert.match(pgn, /\{\[%csl Ge4\] \[%cal Rg1f3\] \[%clk 0:03:00\] \[%eval 0\.3\] good\}/);
  assert.match(pgn, /\$1/);
  assert.match(pgn, /\(1\. d4 \{alt\}\)/);
  assert.match(pgn, /\{Sicilian style\} 1\.\.\. e5 \{ok\}/);
  assert.match(pgn, /1-0\n\n$/);

  const plain = buildTree({
    rootComment: "",
    moves: [move(1, "e4", "e2e4", 1, true, { shapes: [{ orig: "e4", brush: "blue" }] })],
  });
  const p2 = serializePgn({ ...headers, whiteElo: null, extra: [] }, "8/8/8/8/8/8/8/K6k w - - 0 1", "", plain);
  assert.match(p2, /\[SetUp "1"\]/);
  assert.match(p2, /\[FEN "8\/8\/8\/8\/8\/8\/8\/K6k w - - 0 1"\]/);
  assert.match(p2, /1\. e4 \{\[%csl Be4\]\}/);
});

test("shapesCommand and parseShapes", () => {
  const shapes = [
    { orig: "e4", brush: "green" },
    { orig: "g1", dest: "f3", brush: "red" },
    { orig: "d5", brush: "blue" },
  ];
  assert.equal(shapesCommand(shapes), "[%csl Ge4,Bd5] [%cal Rg1f3]");
  assert.deepEqual(parseShapes(shapesCommand(shapes)), [
    { orig: "e4", brush: "green" },
    { orig: "d5", brush: "blue" },
    { orig: "g1", dest: "f3", brush: "red" },
  ]);
});

test("lineTree and findMoveById", () => {
  const tree = lineTree([
    { san: "e4", uci: "e2e4", moveNumber: 1, white: true },
    { san: "e5", uci: "e7e5", moveNumber: 1, white: false },
    { san: "Nf3", uci: "g1f3", moveNumber: 2, white: true },
  ]);
  const line = resolve(tree, mainLinePath(tree));
  assert.deepEqual(line.moves.map((m) => m.san), ["e4", "e5", "Nf3"]);
  assert.deepEqual(line.moves.map((m) => m.id), [1, 2, 3]);
  assert.equal(findMoveById(tree, 2)?.san, "e5");
  assert.equal(findMoveById(tree, 99), null);
  // The line serializes as a normal PGN.
  const pgn = serializePgn(
    {
      event: "",
      site: "",
      date: "2026.01.01",
      round: "",
      white: "A",
      black: "B",
      result: "*",
      whiteElo: null,
      blackElo: null,
      eco: "",
      annotator: "",
      extra: [],
    },
    null,
    "",
    tree,
  );
  assert.match(pgn, /1\. e4 e5 2\. Nf3 \*/);
});

test("deleteMoveAt and promoteMoveAt edit the tree", () => {
  const tree = buildTree(notation);
  assert.equal(deleteMoveAt(tree, [999]), false);
  assert.equal(deleteMoveAt(tree, []), false);
  assert.equal(deleteMoveAt(tree, [1, 2, 3]), true);
  assert.equal(resolve(tree, [1, 2]).pos.children.length, 0);
  assert.equal(promoteMoveAt(tree, [10]), true);
  assert.equal(promoteMoveAt(tree, [20]), false);
  assert.equal(promoteMoveAt(tree, [1, 20]), true);
  const r = resolve(tree, [1]);
  assert.deepEqual(r.pos.children.map((c) => c.san), ["c5", "e5"]);
  assert.equal(deleteMoveAt(tree, [10]), true);
  assert.deepEqual(tree.children.map((c) => c.san), ["e4"]);
});

