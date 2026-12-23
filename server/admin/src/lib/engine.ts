// Stockfish 19 in a Web Worker (NET-09, ENG-01/02/03): analysis runs on the
// user's machine. The binary is /engine/stockfish-19-lite-single.{js,wasm}
// (see public/engine/README.md); the CSP allows it with
// 'wasm-unsafe-eval' and worker-src 'self' (server/src/lib.rs).

export interface EngineScore {
  type: "cp" | "mate";
  /** Centipawns, or moves to mate (positive: the side to move mates). */
  value: number;
}

export interface EngineLine {
  multipv: number;
  depth: number;
  seldepth: number;
  score?: EngineScore;
  /** Win/draw/loss chance in per mille, for the side to move. */
  wdl?: [number, number, number];
  nodes?: number;
  nps?: number;
  timeMs?: number;
  pv: string[];
}

export interface EngineSnapshot {
  lines: EngineLine[];
  bestMove: string | null;
  depth: number;
  nodes: number;
  nps: number;
}

export interface AnalyzeOptions {
  depth: number;
  multiPv: number;
}

function tokenValue(tokens: string[], i: number): string | undefined {
  return tokens[i + 1];
}

/** Parses one `info ...` line of UCI output; null when it carries no search data. */
export function parseInfoLine(line: string): EngineLine | null {
  const tokens = line.trim().split(/\s+/);
  if (tokens[0] !== "info") return null;
  const out: EngineLine = { multipv: 1, depth: 0, seldepth: 0, pv: [] };
  let hasData = false;
  for (let i = 1; i < tokens.length; i++) {
    const t = tokens[i];
    if (t === "depth") {
      out.depth = Number(tokenValue(tokens, i)) || 0;
      hasData = true;
    } else if (t === "seldepth") {
      out.seldepth = Number(tokenValue(tokens, i)) || 0;
    } else if (t === "multipv") {
      out.multipv = Number(tokenValue(tokens, i)) || 1;
    } else if (t === "nodes") {
      out.nodes = Number(tokenValue(tokens, i)) || 0;
    } else if (t === "nps") {
      out.nps = Number(tokenValue(tokens, i)) || 0;
    } else if (t === "time") {
      out.timeMs = Number(tokenValue(tokens, i)) || 0;
    } else if (t === "score" && i + 2 < tokens.length) {
      const kind = tokens[i + 1];
      const raw = Number(tokens[i + 2]);
      if ((kind === "cp" || kind === "mate") && Number.isFinite(raw)) {
        out.score = { type: kind, value: raw };
        hasData = true;
        i += 2;
      }
    } else if (t === "wdl" && i + 3 < tokens.length) {
      const a = Number(tokens[i + 1]);
      const b = Number(tokens[i + 2]);
      const c = Number(tokens[i + 3]);
      if ([a, b, c].every(Number.isFinite)) {
        out.wdl = [a, b, c];
        i += 3;
      }
    } else if (t === "pv") {
      out.pv = tokens.slice(i + 1);
      break;
    }
  }
  // A score line without a PV still updates depth/score: keep it.
  return hasData ? out : null;
}

/** "+0.34", "-1.20", "#3" or "-#2": `sideToMoveWhite` turns it to White's view. */
export function formatScore(score: EngineScore, sideToMoveWhite: boolean): string {
  const sign = sideToMoveWhite ? 1 : -1;
  if (score.type === "mate") {
    const n = score.value * sign;
    return n > 0 ? `#${n}` : `-#${Math.abs(n)}`;
  }
  const pawns = (score.value * sign) / 100;
  return `${pawns >= 0 ? "+" : ""}${pawns.toFixed(2)}`;
}

/** A rough white-perspective win chance (0..1) for the evaluation bar. */
export function winChance(line: EngineLine | undefined, sideToMoveWhite: boolean): number {
  if (!line) return 0.5;
  if (line.wdl) {
    const [w, d, l] = line.wdl;
    const total = w + d + l || 1;
    const side = (w + d / 2) / total;
    return sideToMoveWhite ? side : 1 - side;
  }
  if (!line.score) return 0.5;
  const s = line.score;
  const white = sideToMoveWhite ? 1 : -1;
  if (s.type === "mate") return s.value * white > 0 ? 1 : 0;
  const cp = s.value * white;
  return 1 / (1 + Math.exp(-cp / 300));
}

type Listener = (snapshot: EngineSnapshot) => void;

/** One Stockfish worker; analyzes one position at a time. */
export class UciEngine {
  private worker: Worker | null = null;
  private ready: Promise<void> | null = null;
  private name = "Stockfish";
  private listener: Listener | null = null;
  private collecting = false;
  private lines = new Map<number, EngineLine>();
  private waiters = new Map<string, () => void>();
  private current: EngineSnapshot = { lines: [], bestMove: null, depth: 0, nodes: 0, nps: 0 };

  /** Loads the worker and completes the UCI handshake once. */
  start(): Promise<void> {
    if (this.ready) return this.ready;
    this.ready = new Promise<void>((resolve, reject) => {
      let settled = false;
      const fail = (message: string) => {
        if (settled) return;
        settled = true;
        reject(new Error(message));
      };
      try {
        this.worker = new Worker("/engine/stockfish-19-lite-single.js");
      } catch (e) {
        fail(`Could not start the engine worker: ${e instanceof Error ? e.message : String(e)}`);
        return;
      }
      const timeout = setTimeout(() => fail("The engine did not start in time"), 20000);
      this.worker.onerror = (ev) => {
        fail(`The engine worker failed: ${ev.message || "load error"}`);
      };
      this.worker.onmessage = (ev) => {
        const data = ev.data;
        const text = typeof data === "string" ? data : typeof data?.cmd === "string" ? data.cmd : "";
        if (!text) return;
        for (const raw of text.split("\n")) {
          const line = raw.trim();
          if (!line) continue;
          if (line.startsWith("id name ")) this.name = line.slice(8).trim();
          if (this.waiters.has(line)) {
            const done = this.waiters.get(line)!;
            this.waiters.delete(line);
            done();
          }
          if (line === "uciok") {
            // More options: single thread and WDL in the info lines.
            this.post("setoption name Threads value 1");
            this.post("setoption name UCI_ShowWDL value true");
            this.post("setoption name Hash value 32");
            this.post("isready");
            this.awaitLine("readyok").then(() => {
              if (settled) return;
              settled = true;
              clearTimeout(timeout);
              resolve();
            });
            continue;
          }
          if (line === "readyok" || line === "uciok") continue;
          this.onLine(line);
        }
      };
      this.post("uci");
    });
    return this.ready;
  }

  engineName(): string {
    return this.name;
  }

  private post(cmd: string): void {
    this.worker?.postMessage(cmd);
  }

  private awaitLine(expected: string): Promise<void> {
    return new Promise((resolve) => {
      this.waiters.set(expected, resolve);
    });
  }

  private onLine(line: string): void {
    if (line.startsWith("info ")) {
      if (!this.collecting) return;
      const parsed = parseInfoLine(line);
      if (!parsed) return;
      const prev = this.lines.get(parsed.multipv);
      // A PV-less info line updates numbers only; keep the last PV.
      if (parsed.pv.length === 0 && prev) {
        this.lines.set(parsed.multipv, { ...prev, ...parsed, pv: prev.pv });
      } else {
        this.lines.set(parsed.multipv, parsed);
      }
      this.emit();
      return;
    }
    if (line.startsWith("bestmove ")) {
      const best = line.split(/\s+/)[1];
      this.collecting = false;
      this.current = {
        ...this.current,
        bestMove: best && best !== "(none)" ? best : null,
      };
      this.emit();
      if (this.waiters.has("bestmove")) {
        const done = this.waiters.get("bestmove")!;
        this.waiters.delete("bestmove");
        done();
      }
    }
  }

  private emit(): void {
    const lines = [...this.lines.values()].sort((a, b) => a.multipv - b.multipv);
    const top = lines[0];
    this.current = {
      lines,
      bestMove: this.current.bestMove,
      depth: top?.depth ?? 0,
      nodes: top?.nodes ?? 0,
      nps: top?.nps ?? 0,
    };
    this.listener?.(this.current);
  }

  /** Stops a running search and resolves when the engine answered. */
  async stop(): Promise<void> {
    if (!this.worker) return;
    if (!this.collecting) return;
    const wait = this.awaitLine("bestmove");
    this.post("stop");
    await wait;
  }

  /**
   * Analyzes `fen` to `depth` with `multiPv` lines; `onUpdate` gets every
   * improvement. Resolves with the final snapshot.
   */
  async analyze(fen: string, opts: AnalyzeOptions, onUpdate: Listener): Promise<EngineSnapshot> {
    await this.start();
    await this.stop();
    this.listener = onUpdate;
    this.lines = new Map();
    this.current = { lines: [], bestMove: null, depth: 0, nodes: 0, nps: 0 };
    this.post(`setoption name MultiPV value ${Math.max(1, Math.min(10, Math.round(opts.multiPv)))}`);
    this.post("isready");
    await this.awaitLine("readyok");
    this.collecting = true;
    this.post(`position fen ${fen}`);
    this.post(`go depth ${Math.max(1, Math.round(opts.depth))}`);
    await this.awaitLine("bestmove");
    return this.current;
  }

  /** Asks the engine for its move at `fen` (play vs engine). */
  async bestMove(fen: string, opts: { depth: number; elo?: number }): Promise<string | null> {
    await this.start();
    await this.stop();
    this.listener = null;
    this.lines = new Map();
    this.current = { lines: [], bestMove: null, depth: 0, nodes: 0, nps: 0 };
    if (opts.elo !== undefined) {
      this.post("setoption name UCI_LimitStrength value true");
      this.post(`setoption name UCI_Elo value ${Math.max(1320, Math.min(3190, Math.round(opts.elo)))}`);
    } else {
      this.post("setoption name UCI_LimitStrength value false");
    }
    this.collecting = true;
    this.post(`position fen ${fen}`);
    this.post(`go depth ${Math.max(1, Math.round(opts.depth))}`);
    const wait = this.awaitLine("bestmove");
    await wait;
    return this.current.bestMove;
  }

  destroy(): void {
    this.worker?.terminate();
    this.worker = null;
    this.ready = null;
    this.listener = null;
  }
}
