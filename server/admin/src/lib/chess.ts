// Helpers for the web player (NET-09): the game's move tree (variations
// nested as chess-db / wire.rs `Notation`), positions along a path, legal
// moves for the board, and the annotations written in comments.

import { Chess } from "chess.js";
import type { Headers, Notation, NotationMove, Shape } from "./types";

/** A move of the tree, with the main line and its alternatives after it. */
export interface MoveNode {
  id: number;
  san: string;
  uci: string;
  moveNumber: number;
  white: boolean;
  nags: number[];
  commentBefore: string;
  commentAfter: string;
  clock: string | null;
  eval: string | null;
  shapes: Shape[];
  next: PosNode;
  /** Played on the analysis board, not in the stored game. */
  synthetic?: boolean;
}

/** The moves at one position: `children[0]` is the main one. */
export interface PosNode {
  children: MoveNode[];
}

export const START_FEN = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";

/**
 * The tree of a game's notation. A move's `variations` are the alternatives
 * to that move at the position before it (`wire.rs` `notation_of`), so they
 * are siblings of the move.
 */
export function buildTree(notation: Notation | null | undefined): PosNode {
  const buildPos = (line: NotationMove[]): PosNode => {
    if (line.length === 0) return { children: [] };
    const [main, ...rest] = line;
    const children: MoveNode[] = [makeMove(main, rest)];
    for (const alt of main.variations ?? []) {
      if (alt && alt.length > 0) children.push(makeMove(alt[0], alt.slice(1)));
    }
    return { children };
  };
  const makeMove = (m: NotationMove, rest: NotationMove[]): MoveNode => ({
    id: m.id,
    san: m.san,
    uci: m.uci,
    moveNumber: m.moveNumber,
    white: m.white,
    nags: m.nags ?? [],
    commentBefore: m.commentBefore ?? "",
    commentAfter: m.commentAfter ?? "",
    clock: m.clock ?? null,
    eval: m.eval ?? null,
    shapes: (m.shapes ?? []).map((s) => ({ ...s })),
    next: buildPos(rest),
  });
  return buildPos(notation?.moves ?? []);
}

/** The moves at `path` in the tree, stopping at the first missing step. */
export function resolve(tree: PosNode, path: number[]): { moves: MoveNode[]; pos: PosNode; path: number[] } {
  const moves: MoveNode[] = [];
  const kept: number[] = [];
  let pos = tree;
  for (const id of path) {
    const found = pos.children.find((c) => c.id === id);
    if (!found) break;
    moves.push(found);
    kept.push(id);
    pos = found.next;
  }
  return { moves, pos, path: kept };
}

/** The path of move ids leading to `target` (depth-first), or null. */
export function pathTo(tree: PosNode, target: number): number[] | null {
  const walk = (pos: PosNode, prefix: number[]): number[] | null => {
    for (const child of pos.children) {
      const p = [...prefix, child.id];
      if (child.id === target) return p;
      const deeper = walk(child.next, p);
      if (deeper) return deeper;
    }
    return null;
  };
  return walk(tree, []);
}

/** The path to the end of the main line (or of `path`'s main continuation). */
export function mainLinePath(tree: PosNode): number[] {
  const path: number[] = [];
  let pos = tree;
  while (pos.children.length > 0) {
    path.push(pos.children[0].id);
    pos = pos.children[0].next;
  }
  return path;
}

/** The UCI of a move as chess.js takes it (`from`, `to`, `promotion`). */
export function uciFields(uci: string): { from: string; to: string; promotion?: string } {
  return {
    from: uci.slice(0, 2),
    to: uci.slice(2, 4),
    promotion: uci.length > 4 ? uci.slice(4, 5).toLowerCase() : undefined,
  };
}

export interface Position {
  fen: string;
  turn: "w" | "b";
  check: boolean;
  gameOver: boolean;
  lastMove: [string, string] | null;
}

/** Replays `moves` from `startFen` with chess.js. */
export function positionOf(moves: MoveNode[], startFen?: string | null): { chess: Chess; position: Position } {
  const chess = new Chess(startFen || START_FEN);
  let lastMove: [string, string] | null = null;
  for (const m of moves) {
    try {
      const f = uciFields(m.uci);
      const done = chess.move({ from: f.from, to: f.to, promotion: f.promotion as "q" | "r" | "b" | "n" | undefined });
      if (!done) break;
      lastMove = [done.from, done.to];
    } catch {
      break;
    }
  }
  return {
    chess,
    position: {
      fen: chess.fen(),
      turn: chess.turn(),
      check: chess.inCheck(),
      gameOver: chess.isGameOver(),
      lastMove,
    },
  };
}

/** Legal destination squares from each origin square, for chessground. */
export function legalDests(chess: Chess): Map<string, string[]> {
  const dests = new Map<string, string[]>();
  for (const m of chess.moves({ verbose: true })) {
    const list = dests.get(m.from);
    if (list) list.push(m.to);
    else dests.set(m.from, [m.to]);
  }
  return dests;
}

/** Whether a pawn move from `from` to `to` promotes. */
export function isPromotion(chess: Chess, from: string, to: string): boolean {
  const piece = chess.get(from as Parameters<Chess["get"]>[0]);
  if (!piece || piece.type !== "p") return false;
  const rank = to[1];
  return (piece.color === "w" && rank === "8") || (piece.color === "b" && rank === "1");
}

/** Applies a UCI move to `chess`; null when it isn't legal. */
export function playUci(chess: Chess, uci: string) {
  const f = uciFields(uci);
  try {
    return chess.move({ from: f.from, to: f.to, promotion: f.promotion as "q" | "r" | "b" | "n" | undefined });
  } catch {
    return null;
  }
}

/** Every position along a main line, from the start to after the last legal move. */
export function reviewFens(startFen: string | null, moves: { uci: string }[]): string[] {
  const replay = new Chess(startFen || START_FEN);
  const fens: string[] = [replay.fen()];
  for (const m of moves) {
    if (!playUci(replay, m.uci)) break;
    fens.push(replay.fen());
  }
  return fens;
}

/** PV moves (UCI) from `fen` as SAN; stops at the first illegal one. */
export function pvToSan(fen: string, pv: string[]): string[] {
  const c = new Chess(fen);
  const out: string[] = [];
  for (const uci of pv) {
    const m = playUci(c, uci);
    if (!m) break;
    out.push(m.san);
  }
  return out;
}

/** The common NAG glyphs (GAME-06) shown next to a move. */
export function nagGlyph(nag: number): string {
  switch (nag) {
    case 1:
      return "!";
    case 2:
      return "?";
    case 3:
      return "!!";
    case 4:
      return "??";
    case 5:
      return "!?";
    case 6:
      return "?!";
    case 7:
      return "□";
    case 10:
      return "=";
    case 13:
      return "∞";
    case 14:
      return "⩲";
    case 15:
      return "⩱";
    case 16:
      return "±";
    case 17:
      return "∓";
    case 18:
      return "+−";
    case 19:
      return "−+";
    case 20:
      return "⨀";
    default:
      return "";
  }
}

export interface ArrowShape {
  orig: string;
  dest: string;
  brush: string;
}

export interface CircleShape {
  orig: string;
  brush: string;
}

const BRUSH: Record<string, string> = { G: "green", R: "red", B: "blue", Y: "yellow" };

/**
 * Arrows and coloured squares written as PGN commands in a comment
 * (`[%cal Gg1i1,Rd1d8]`, `[%csl Gd4]`), as GAME-07 stores them.
 */
export function parseAnnotations(comment: string): { arrows: ArrowShape[]; circles: CircleShape[] } {
  const arrows: ArrowShape[] = [];
  const circles: CircleShape[] = [];
  for (const match of comment.matchAll(/\[%cal\s+([^\]]+)\]/g)) {
    for (const item of match[1].split(",")) {
      const s = item.trim();
      if (/^[GRBY][a-h][1-8][a-h][1-8]$/i.test(s)) {
        arrows.push({ brush: BRUSH[s[0].toUpperCase()] ?? "green", orig: s.slice(1, 3), dest: s.slice(3, 5) });
      }
    }
  }
  for (const match of comment.matchAll(/\[%csl\s+([^\]]+)\]/g)) {
    for (const item of match[1].split(",")) {
      const s = item.trim();
      if (/^[GRBY][a-h][1-8]$/i.test(s)) {
        circles.push({ brush: BRUSH[s[0].toUpperCase()] ?? "green", orig: s.slice(1, 3) });
      }
    }
  }
  return { arrows, circles };
}

/** A game's headers as PGN-like lines, the seven tag roster first. */
export function headerPairs(headers: { extra: [string, string][] }): [string, string][] {
  return headers.extra ?? [];
}

const BRUSH_LETTER: Record<string, string> = { green: "G", red: "R", blue: "B", yellow: "Y" };

/** The `[%csl ...] [%cal ...]` commands for a move's shapes. */
export function shapesCommand(shapes: Shape[]): string {
  const circles: string[] = [];
  const arrows: string[] = [];
  for (const s of shapes ?? []) {
    const letter = BRUSH_LETTER[s.brush] ?? "G";
    if (s.dest && s.dest.length === 2) arrows.push(`${letter}${s.orig}${s.dest}`);
    else circles.push(`${letter}${s.orig}`);
  }
  const parts: string[] = [];
  if (circles.length) parts.push(`[%csl ${circles.join(",")}]`);
  if (arrows.length) parts.push(`[%cal ${arrows.join(",")}]`);
  return parts.join(" ");
}

/** Reads `[%csl ...] [%cal ...]` from a notation move's `shapes`. */
export function parseShapes(text: string): Shape[] {
  const parsed = parseAnnotations(text);
  return [
    ...parsed.circles.map((c) => ({ orig: c.orig, brush: c.brush })),
    ...parsed.arrows.map((a) => ({ orig: a.orig, dest: a.dest, brush: a.brush })),
  ];
}

function escapeHeader(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}

function commentText(text: string): string {
  return text.replace(/}/g, ")").replace(/\r?\n/g, " ").trim();
}

/**
 * A game as PGN, as the server's `chess_core::pgn::writer` reads it back:
 * the roster tags, optional Elo/ECO/Annotator and extra tags, `SetUp`/`FEN`
 * for a set-up start, the root comment, numbered moves with NAGs, comments,
 * shapes and clock/eval commands, variations in parentheses, and the result.
 */
export function serializePgn(
  headers: Headers,
  startFen: string | null,
  rootComment: string,
  tree: PosNode,
): string {
  const tag = (name: string, value: string) => `[${name} "${escapeHeader(value)}"]`;
  const orQ = (s: string) => (s ? s : "?");
  const tags: string[] = [
    tag("Event", orQ(headers.event)),
    tag("Site", orQ(headers.site)),
    tag("Date", headers.date || "????.??.??"),
    tag("Round", orQ(headers.round)),
    tag("White", orQ(headers.white)),
    tag("Black", orQ(headers.black)),
  ];
  const result = headers.result || "*";
  tags.push(tag("Result", result));
  if (headers.whiteElo !== null && headers.whiteElo !== undefined) tags.push(tag("WhiteElo", String(headers.whiteElo)));
  if (headers.blackElo !== null && headers.blackElo !== undefined) tags.push(tag("BlackElo", String(headers.blackElo)));
  if (headers.eco) tags.push(tag("ECO", headers.eco));
  if (headers.annotator) tags.push(tag("Annotator", headers.annotator));
  for (const [name, value] of headers.extra ?? []) tags.push(tag(name, value));
  if (startFen && startFen !== START_FEN) {
    tags.push(tag("SetUp", "1"));
    tags.push(tag("FEN", startFen));
  }

  function afterComment(m: MoveNode): string | null {
    const parts: string[] = [];
    const cmd = shapesCommand(m.shapes);
    if (cmd) parts.push(cmd);
    if (m.clock) parts.push(`[%clk ${m.clock}]`);
    if (m.eval) parts.push(`[%eval ${m.eval}]`);
    const text = commentText(m.commentAfter);
    if (text) parts.push(text);
    return parts.length ? `{${parts.join(" ")}}` : null;
  }
  function moveTokens(m: MoveNode, needNumber: boolean): { tokens: string[]; commented: boolean } {
    const tokens: string[] = [];
    let num = needNumber;
    const before = commentText(m.commentBefore);
    if (before) {
      tokens.push(`{${before}}`);
      num = true;
    }
    if (m.white) tokens.push(`${m.moveNumber}.`);
    else if (num) tokens.push(`${m.moveNumber}...`);
    tokens.push(m.san);
    for (const nag of m.nags) tokens.push(`$${nag}`);
    const after = afterComment(m);
    if (after) tokens.push(after);
    return { tokens, commented: after !== null };
  }
  function branchTokens(alt: MoveNode): string[] {
    const r = moveTokens(alt, true);
    return [...r.tokens, ...lineTokens(alt.next, r.commented)];
  }
  function lineTokens(pos: PosNode, needNumber: boolean): string[] {
    if (!pos.children.length) return [];
    const out: string[] = [];
    const main = pos.children[0];
    const r = moveTokens(main, needNumber);
    out.push(...r.tokens);
    let num = r.commented;
    for (const alt of pos.children.slice(1)) {
      out.push(`(${branchTokens(alt).join(" ")})`);
      num = true;
    }
    out.push(...lineTokens(main.next, num));
    return out;
  }

  const tokens: string[] = [];
  const root = commentText(rootComment);
  if (root) tokens.push(`{${root}}`);
  tokens.push(...lineTokens(tree, false));
  const movetext = tokens.join(" ");
  return `${tags.join("\n")}\n\n${movetext ? movetext + " " : ""}${result}\n\n`;
}

/** Removes the move at `path` (and its continuation) from the tree. */
export function deleteMoveAt(tree: PosNode, path: number[]): boolean {
  if (!path.length) return false;
  const parent = resolve(tree, path.slice(0, -1)).pos;
  const id = path[path.length - 1];
  const idx = parent.children.findIndex((c) => c.id === id);
  if (idx < 0) return false;
  parent.children.splice(idx, 1);
  return true;
}

/** Makes the move at `path` the main line at its position (swaps with its predecessor). */
export function promoteMoveAt(tree: PosNode, path: number[]): boolean {
  if (!path.length) return false;
  const parent = resolve(tree, path.slice(0, -1)).pos;
  const id = path[path.length - 1];
  const idx = parent.children.findIndex((c) => c.id === id);
  if (idx <= 0) return false;
  const [node] = parent.children.splice(idx, 1);
  parent.children.splice(idx - 1, 0, node);
  return true;
}

/** A move played in a game, in the minimal shape needed to build a tree. */
export interface PlayedMove {
  san: string;
  uci: string;
  moveNumber: number;
  white: boolean;
}

/** A linear game tree (one main line, ids 1..n) from moves played in order. */
export function lineTree(moves: PlayedMove[]): PosNode {
  const root: PosNode = { children: [] };
  let pos = root;
  for (let i = 0; i < moves.length; i++) {
    const m = moves[i];
    const node: MoveNode = {
      id: i + 1,
      san: m.san,
      uci: m.uci,
      moveNumber: m.moveNumber,
      white: m.white,
      nags: [],
      commentBefore: "",
      commentAfter: "",
      clock: null,
      eval: null,
      shapes: [],
      next: { children: [] },
    };
    pos.children.push(node);
    pos = node.next;
  }
  return root;
}

/** The move node with `id` anywhere in the tree, or null. */
export function findMoveById(tree: PosNode, id: number): MoveNode | null {
  const walk = (pos: PosNode): MoveNode | null => {
    for (const child of pos.children) {
      if (child.id === id) return child;
      const found = walk(child.next);
      if (found) return found;
    }
    return null;
  };
  return walk(tree);
}
