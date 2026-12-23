// Blunder check (ANL-01/04/06) on top of the browser Stockfish worker: turns
// per-position evaluations into move classifications, centipawn loss and
// accuracy for both players. Pure functions, tested in analysis.test.ts.

import type { EngineLine, EngineScore } from "./engine";

export type MoveClass = "best" | "good" | "inaccuracy" | "mistake" | "blunder";

export const MOVE_CLASSES: MoveClass[] = ["best", "good", "inaccuracy", "mistake", "blunder"];

/** NAG written into the game when a move is marked (GAME-06). */
export const CLASS_NAG: Partial<Record<MoveClass, number>> = {
  inaccuracy: 6, // ?!
  mistake: 2, // ?
  blunder: 4, // ??
};

export const CLASS_LABEL: Record<MoveClass, string> = {
  best: "Best",
  good: "Good",
  inaccuracy: "Inaccuracy",
  mistake: "Mistake",
  blunder: "Blunder",
};

/** Centipawn loss thresholds (mover's perspective). */
export const INACCURACY_CP = 50;
export const MISTAKE_CP = 100;
export const BLUNDER_CP = 300;
/** A single move's loss is capped here for averages and classification. */
export const MAX_LOSS_CP = 1000;
const MATE_CP = 10000;

/**
 * An engine score from the side to move's view as centipawns from White's
 * view. Mates are encoded as ±(10000 - 10·moves) so a shorter mate is better
 * than a longer one and a mate always dominates a material score.
 */
export function scoreToWhite(score: EngineScore | undefined, sideToMoveWhite: boolean): number {
  if (!score) return 0;
  if (score.type === "mate") {
    const whiteMates = sideToMoveWhite ? score.value : -score.value;
    const dist = Math.min(Math.max(Math.abs(whiteMates), 1), 100);
    return (whiteMates > 0 ? 1 : -1) * (MATE_CP - dist * 10);
  }
  return sideToMoveWhite ? score.value : -score.value;
}

/** White-perspective centipawns (or encoded mate) as displayed text. */
export function formatEvalWhite(cpWhite: number): string {
  if (cpWhite >= MATE_CP - 1000) {
    const n = Math.max(1, Math.round((MATE_CP - cpWhite) / 10));
    return `#${n}`;
  }
  if (cpWhite <= -(MATE_CP - 1000)) {
    const n = Math.max(1, Math.round((MATE_CP + cpWhite) / 10));
    return `-#${n}`;
  }
  const pawns = cpWhite / 100;
  return `${pawns >= 0 ? "+" : ""}${pawns.toFixed(2)}`;
}

/** Win chance in percent from one side's perspective (centipawns). */
export function winPercent(cp: number): number {
  const clamped = Math.max(-4000, Math.min(4000, cp));
  return 100 / (1 + Math.exp(-clamped / 300));
}

export function classifyMove(uci: string, bestMove: string | null | undefined, lossCp: number): MoveClass {
  const played = uci.toLowerCase();
  if (bestMove && played === bestMove.toLowerCase()) return "best";
  if (lossCp >= BLUNDER_CP) return "blunder";
  if (lossCp >= MISTAKE_CP) return "mistake";
  if (lossCp >= INACCURACY_CP) return "inaccuracy";
  return "good";
}

/** Accuracy in percent of one move (Lichess-style win-chance difference). */
export function moveAccuracy(winBefore: number, winAfter: number): number {
  const diff = winBefore - winAfter;
  const value = 103.1668 * Math.exp(-0.04354 * diff) - 3.1669;
  return Math.max(0, Math.min(100, value));
}

export interface PlayerReport {
  moves: number;
  accuracy: number;
  acpl: number;
  counts: Record<MoveClass, number>;
}

export interface AnalyzedMoveInfo {
  san: string;
  uci: string;
  moveNumber: number;
  white: boolean;
}

export interface PositionEval {
  cpWhite: number;
  bestMove?: string | null;
  pvSan?: string[];
}

export interface MoveReport extends AnalyzedMoveInfo {
  /** 1-based ply in the main line. */
  ply: number;
  evalBefore: number;
  evalAfter: number;
  /** Mover's centipawn loss, capped at MAX_LOSS_CP. */
  lossCp: number;
  classification: MoveClass;
  bestMove: string | null;
  bestLineSan: string[];
}

export interface BlunderReport {
  moves: MoveReport[];
  white: PlayerReport;
  black: PlayerReport;
  positions: PositionEval[];
}

/** What the blunder check writes into a move of the main line. */
export interface AnnotationUpdate {
  id: number;
  eval?: string;
  nag?: number;
  comment?: string;
}

function emptyPlayer(): PlayerReport {
  return {
    moves: 0,
    accuracy: 0,
    acpl: 0,
    counts: { best: 0, good: 0, inaccuracy: 0, mistake: 0, blunder: 0 },
  };
}

/**
 * Builds the blunder check from the main line's moves and the evaluation of
 * every position along it (`positions.length === moves.length + 1`): the
 * evaluation before each move, the one after it, and the engine's best move
 * and line at each position before a move.
 */
export function summarizeGame(moves: AnalyzedMoveInfo[], positions: PositionEval[]): BlunderReport {
  const out: MoveReport[] = [];
  const white = emptyPlayer();
  const black = emptyPlayer();
  let whiteAcc = 0;
  let blackAcc = 0;
  let whiteLoss = 0;
  let blackLoss = 0;

  for (let i = 0; i < moves.length; i++) {
    const info = moves[i];
    const before = positions[i]?.cpWhite ?? 0;
    const after = positions[i + 1]?.cpWhite ?? before;
    const sign = info.white ? 1 : -1;
    const lossCp = Math.max(
      0,
      Math.min(MAX_LOSS_CP, (before * sign) - (after * sign)),
    );
    const bestMove = positions[i]?.bestMove ?? null;
    const classification = classifyMove(info.uci, bestMove, lossCp);
    const acc = moveAccuracy(winPercent(before * sign), winPercent(after * sign));
    const player = info.white ? white : black;
    player.moves++;
    player.counts[classification]++;
    if (info.white) {
      whiteAcc += acc;
      whiteLoss += lossCp;
    } else {
      blackAcc += acc;
      blackLoss += lossCp;
    }
    out.push({
      ...info,
      ply: i + 1,
      evalBefore: before,
      evalAfter: after,
      lossCp,
      classification,
      bestMove,
      bestLineSan: positions[i]?.pvSan ?? [],
    });
  }

  white.accuracy = white.moves ? whiteAcc / white.moves : 0;
  black.accuracy = black.moves ? blackAcc / black.moves : 0;
  white.acpl = white.moves ? whiteLoss / white.moves : 0;
  black.acpl = black.moves ? blackLoss / black.moves : 0;
  return { moves: out, white, black, positions };
}

/** The evaluation to store in a move's `[%eval ...]`: white's view, pawns or mate. */
export function evalTag(cpWhite: number): string {
  if (cpWhite >= MATE_CP - 1000) {
    const n = Math.max(1, Math.round((MATE_CP - cpWhite) / 10));
    return `#${n}`;
  }
  if (cpWhite <= -(MATE_CP - 1000)) {
    const n = Math.max(1, Math.round((MATE_CP + cpWhite) / 10));
    return `-#${n}`;
  }
  return (cpWhite / 100).toFixed(2);
}

/** The top line of a snapshot as a position evaluation. */
export function snapshotEval(
  line: EngineLine | undefined,
  bestMove: string | null | undefined,
  sideToMoveWhite: boolean,
  pvSan: string[],
): PositionEval {
  return {
    cpWhite: scoreToWhite(line?.score, sideToMoveWhite),
    bestMove: bestMove || line?.pv[0] || null,
    pvSan,
  };
}
