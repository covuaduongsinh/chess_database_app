// Reusable blunder-check pass over a game's main line (ANL-01), used by the
// batch analyser (ANL-03). Runs on the browser's Stockfish worker.

import { Chess } from "chess.js";
import {
  scoreToWhite,
  snapshotEval,
  summarizeGame,
  type AnalyzedMoveInfo,
  type BlunderReport,
  type PositionEval,
} from "./analysis";
import { pvToSan, reviewFens } from "./chess";
import type { UciEngine } from "./engine";

export interface ReviewProgress {
  done: number;
  total: number;
  depth: number;
}

function terminalEval(fen: string): PositionEval | null {
  const c = new Chess(fen);
  if (!c.isGameOver()) return null;
  const sideWhite = c.turn() === "w";
  if (c.isCheckmate()) {
    // The side to move is mated.
    return { cpWhite: scoreToWhite({ type: "mate", value: -1 }, sideWhite), bestMove: null, pvSan: [] };
  }
  return { cpWhite: 0, bestMove: null, pvSan: [] };
}

/**
 * Evaluates every position of `moves` to `depth` and returns the summary, or
 * null when `isCancelled` turned true (the caller stops the engine).
 */
export async function analyzeLine(
  engine: UciEngine,
  startFen: string | null,
  moves: AnalyzedMoveInfo[],
  depth: number,
  opts: {
    isCancelled?: () => boolean;
    onProgress?: (p: ReviewProgress) => void;
  } = {},
): Promise<BlunderReport | null> {
  const cancelled = opts.isCancelled ?? (() => false);
  const fens = reviewFens(startFen, moves);
  const infosLength = Math.min(moves.length, fens.length - 1);
  const infos = moves.slice(0, infosLength);
  await engine.start();
  if (cancelled()) return null;
  const positions: PositionEval[] = [];
  for (let i = 0; i < fens.length; i++) {
    if (cancelled()) return null;
    opts.onProgress?.({ done: i, total: fens.length, depth: 0 });
    const terminal = terminalEval(fens[i]);
    if (terminal) {
      positions.push(terminal);
      continue;
    }
    if (i >= infosLength) {
      opts.onProgress?.({ done: i, total: fens.length, depth: 0 });
      continue;
    }
    const snap = await engine.analyze(fens[i], { depth, multiPv: 1 }, (s) => {
      if (!cancelled()) opts.onProgress?.({ done: i, total: fens.length, depth: s.depth });
    });
    if (cancelled()) return null;
    const line = snap.lines[0];
    const sideWhite = fens[i].split(" ")[1] !== "b";
    const pv = line?.pv ?? [];
    positions.push(snapshotEval(line, snap.bestMove, sideWhite, pvToSan(fens[i], pv)));
  }
  if (cancelled()) return null;
  opts.onProgress?.({ done: fens.length, total: fens.length, depth: 0 });
  return summarizeGame(infos, positions);
}
