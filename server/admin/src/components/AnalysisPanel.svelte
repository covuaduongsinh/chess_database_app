<script lang="ts">
  import { onDestroy, untrack } from "svelte";
  import { Chess } from "chess.js";
  import { UciEngine } from "../lib/engine";
  import {
    CLASS_LABEL,
    CLASS_NAG,
    evalTag,
    formatEvalWhite,
    scoreToWhite,
    snapshotEval,
    summarizeGame,
    winPercent,
    type AnalyzedMoveInfo,
    type AnnotationUpdate,
    type BlunderReport,
    type MoveClass,
    type PositionEval,
  } from "../lib/analysis";
  import { pvToSan, playUci, START_FEN, type MoveNode } from "../lib/chess";

  interface Props {
    startFen: string;
    /** The main line of the game. */
    moves: MoveNode[];
    /** Ply currently selected on the main line, or -1 when another line is shown. */
    currentPly: number;
    canAnnotate: boolean;
    onSelectPly: (ply: number) => void;
    onAnnotate: (updates: AnnotationUpdate[]) => void;
  }

  let { startFen, moves, currentPly, canAnnotate, onSelectPly, onAnnotate }: Props = $props();

  let depth = $state(10);
  let running = $state(false);
  let statusText = $state("");
  let liveDepth = $state(0);
  let error = $state("");
  let report = $state<BlunderReport | null>(null);
  let reportDepth = $state(0);

  const engine = new UciEngine();
  let cancelFlag = false;
  let runId = 0;
  let shownSig = "";

  const signature = $derived(`${startFen || START_FEN}|${moves.map((m) => m.uci).join(" ")}`);

  $effect(() => {
    const sig = signature;
    untrack(() => {
      if (sig === shownSig) return;
      shownSig = sig;
      if (running) {
        cancelFlag = true;
        void engine.stop();
      }
      report = null;
      reportDepth = 0;
      error = "";
      statusText = "";
      liveDepth = 0;
    });
  });

  onDestroy(() => {
    cancelFlag = true;
    void engine.stop();
    engine.destroy();
  });

  function terminalEval(fen: string): PositionEval | null {
    const c = new Chess(fen);
    if (!c.isGameOver()) return null;
    const sideWhite = c.turn() === "w";
    if (c.isCheckmate()) {
      // The side to move is mated.
      return {
        cpWhite: scoreToWhite({ type: "mate", value: -1 }, sideWhite),
        bestMove: null,
        pvSan: [],
      };
    }
    return { cpWhite: 0, bestMove: null, pvSan: [] };
  }

  function cancel() {
    if (!running) return;
    cancelFlag = true;
    statusText = "Stopping…";
    void engine.stop();
  }

  async function run() {
    if (running || moves.length === 0) return;
    const myRun = ++runId;
    cancelFlag = false;
    running = true;
    error = "";
    report = null;
    reportDepth = 0;
    liveDepth = 0;
    const start = startFen || START_FEN;
    const infos: AnalyzedMoveInfo[] = moves.map((m) => ({
      san: m.san,
      uci: m.uci,
      moveNumber: m.moveNumber,
      white: m.white,
    }));
    const replay = new Chess(start);
    const fens: string[] = [replay.fen()];
    for (const m of moves) {
      playUci(replay, m.uci);
      fens.push(replay.fen());
    }
    const total = fens.length;
    try {
      statusText = "Starting the engine (WebAssembly)…";
      await engine.start();
      if (cancelFlag || myRun !== runId) return;
      const positions: PositionEval[] = [];
      for (let i = 0; i < total; i++) {
        if (cancelFlag || myRun !== runId) return;
        statusText = `Analyzing position ${i + 1} of ${total}…`;
        const terminal = terminalEval(fens[i]);
        if (terminal) {
          positions.push(terminal);
          continue;
        }
        const snap = await engine.analyze(fens[i], { depth, multiPv: 1 }, (s) => {
          if (!cancelFlag && myRun === runId) liveDepth = s.depth;
        });
        if (cancelFlag || myRun !== runId) return;
        const line = snap.lines[0];
        const sideWhite = fens[i].split(" ")[1] !== "b";
        const pv = line?.pv ?? [];
        positions.push(snapshotEval(line, snap.bestMove, sideWhite, pvToSan(fens[i], pv)));
        liveDepth = 0;
      }
      if (cancelFlag || myRun !== runId) return;
      report = summarizeGame(infos, positions);
      reportDepth = depth;
      statusText = "";
    } catch (e) {
      if (myRun === runId) {
        error = e instanceof Error ? e.message : String(e);
        statusText = "";
      }
    } finally {
      if (myRun === runId) {
        running = false;
        liveDepth = 0;
        if (cancelFlag) statusText = "Analysis cancelled.";
      }
    }
  }

  function annotate() {
    const r = report;
    if (!r || !canAnnotate) return;
    const updates: AnnotationUpdate[] = [];
    for (const m of r.moves) {
      const id = moves[m.ply - 1]?.id;
      if (id === undefined) continue;
      const update: AnnotationUpdate = { id, eval: evalTag(m.evalAfter) };
      const nag = CLASS_NAG[m.classification];
      if (nag) {
        update.nag = nag;
        if (m.bestLineSan.length > 0) update.comment = `Better: ${m.bestLineSan.join(" ")}`;
      }
      updates.push(update);
    }
    onAnnotate(updates);
  }

  const GRAPH_W = 600;
  const GRAPH_H = 130;
  const PAD_X = 10;
  const PAD_Y = 14;

  let graphPoints = $derived.by(() => {
    const r = report;
    if (!r) return [];
    const n = r.positions.length;
    return r.positions.map((p, i) => {
      const wp = winPercent(p.cpWhite);
      const x = PAD_X + (n > 1 ? (i * (GRAPH_W - 2 * PAD_X)) / (n - 1) : (GRAPH_W - 2 * PAD_X) / 2);
      const y = PAD_Y + ((100 - wp) / 100) * (GRAPH_H - 2 * PAD_Y);
      return { x: Math.round(x * 10) / 10, y: Math.round(y * 10) / 10 };
    });
  });
  let graphLine = $derived(graphPoints.map((p) => `${p.x},${p.y}`).join(" "));

  function classGlyph(c: MoveClass): string {
    switch (c) {
      case "best":
        return "★";
      case "inaccuracy":
        return "?!";
      case "mistake":
        return "?";
      case "blunder":
        return "??";
      default:
        return "";
    }
  }

  function selectPoint(ply: number) {
    onSelectPly(ply);
  }

  function onPointKey(e: KeyboardEvent, ply: number) {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      selectPoint(ply);
    }
  }
</script>

<div class="panel analysis-panel">
  <h3>Blunder check</h3>
  <p class="muted small">
    Evaluates every move of the main line with Stockfish 19 in your browser, classifies inaccuracies, mistakes and
    blunders, and annotates the game on request.
  </p>

  <div class="analysis-controls">
    <label>
      Depth
      <select bind:value={depth} disabled={running}>
        {#each [6, 8, 10, 12, 14, 16] as d (d)}
          <option value={d}>{d}</option>
        {/each}
      </select>
    </label>
    {#if running}
      <button class="danger" onclick={cancel}>Cancel</button>
    {:else}
      <button class="primary" onclick={() => void run()} disabled={moves.length === 0}>
        Run blunder check
      </button>
    {/if}
    {#if report}
      <button onclick={annotate} disabled={!canAnnotate} title={canAnnotate ? "Write evals, NAGs and better lines into the game" : "Read-only access"}>
        Mark moves in game
      </button>
    {/if}
  </div>

  {#if error}
    <p class="error small" role="alert">{error}</p>
  {:else if running}
    <p class="muted small" role="status">
      {statusText}{#if liveDepth > 0} · depth {liveDepth}{/if}
    </p>
  {:else if statusText}
    <p class="muted small" role="status">{statusText}</p>
  {/if}

  {#if report}
    <p class="muted small">
      Analyzed {report.positions.length} positions at depth {reportDepth}.
      {#if !canAnnotate}Read-only access: annotations can't be saved.{/if}
    </p>

    <div class="table-wrap">
      <table class="summary-table">
        <thead>
          <tr>
            <th>Side</th>
            <th class="num">Accuracy</th>
            <th class="num">ACPL</th>
            <th class="num">Best</th>
            <th class="num">Good</th>
            <th class="num">Inacc.</th>
            <th class="num">Mistake</th>
            <th class="num">Blunder</th>
          </tr>
        </thead>
        <tbody>
          {#each [{ name: "White", p: report.white }, { name: "Black", p: report.black }] as row (row.name)}
            <tr>
              <td><strong>{row.name}</strong></td>
              <td class="num">{row.p.moves ? `${row.p.accuracy.toFixed(1)}%` : "—"}</td>
              <td class="num">{row.p.moves ? Math.round(row.p.acpl) : "—"}</td>
              <td class="num">{row.p.counts.best}</td>
              <td class="num">{row.p.counts.good}</td>
              <td class="num">{row.p.counts.inaccuracy}</td>
              <td class="num">{row.p.counts.mistake}</td>
              <td class="num">{row.p.counts.blunder}</td>
            </tr>
          {/each}
        </tbody>
      </table>
    </div>

    <div class="graph-wrap">
      <div class="graph-legend small muted">
        <span>Evaluation graph (White's view, click a point to jump)</span>
      </div>
      <svg class="eval-graph" viewBox={`0 0 ${GRAPH_W} ${GRAPH_H}`} role="img" aria-label="Evaluation graph">
        <line class="midline" x1={PAD_X} y1={GRAPH_H / 2} x2={GRAPH_W - PAD_X} y2={GRAPH_H / 2} />
        {#if graphPoints.length > 1}
          <polyline class="eval-line" points={graphLine} />
        {/if}
        {#each graphPoints as p, i (i)}
          <circle
            class="eval-point"
            class:active={currentPly === i}
            cx={p.x}
            cy={p.y}
            r={currentPly === i ? 5 : 3}
            role="button"
            tabindex="0"
            aria-label={`Position after ${i} moves`}
            onclick={() => selectPoint(i)}
            onkeydown={(e) => onPointKey(e, i)}
          >
            <title>{`After ${i} moves: ${formatEvalWhite(report.positions[i].cpWhite)}`}</title>
          </circle>
        {/each}
      </svg>
    </div>

    <div class="analysis-scroll">
      <table class="move-table">
        <thead>
          <tr>
            <th>Move</th>
            <th>Eval</th>
            <th class="num">Loss</th>
            <th>Class</th>
            <th>Better line</th>
          </tr>
        </thead>
        <tbody>
          {#each report.moves as m (m.ply)}
            <tr class:active={currentPly === m.ply} class:bad={m.classification === "blunder"} class:mistake={m.classification === "mistake"} class:inaccuracy={m.classification === "inaccuracy"}>
              <td>
                <button class="move-link" onclick={() => selectPoint(m.ply)}>
                  {m.white ? `${m.moveNumber}.` : `${m.moveNumber}...`} {m.san}
                </button>
              </td>
              <td class="num">{formatEvalWhite(m.evalAfter)}</td>
              <td class="num">{m.lossCp > 0 ? `-${(m.lossCp / 100).toFixed(2)}` : "0.00"}</td>
              <td class={`class-cell ${m.classification}`}>
                {classGlyph(m.classification)} {CLASS_LABEL[m.classification]}
              </td>
              <td class="better-line">{m.bestLineSan.slice(0, 6).join(" ") || "—"}</td>
            </tr>
          {/each}
        </tbody>
      </table>
    </div>
  {/if}
</div>

<style>
  .analysis-panel {
    margin-bottom: 1rem;
  }

  .analysis-controls {
    display: flex;
    gap: 0.6rem;
    align-items: flex-end;
    flex-wrap: wrap;
    margin-bottom: 0.5rem;
  }

  .analysis-controls label {
    width: 5.5rem;
  }

  .summary-table {
    margin-bottom: 0.6rem;
  }

  .graph-wrap {
    margin: 0.4rem 0 0.6rem;
  }

  .graph-legend {
    margin-bottom: 0.2rem;
  }

  .eval-graph {
    width: 100%;
    height: 8.5rem;
    display: block;
    background: var(--bg);
    border: 1px solid var(--line);
    border-radius: 6px;
  }

  .midline {
    stroke: var(--line);
    stroke-width: 1;
    stroke-dasharray: 4 4;
  }

  .eval-line {
    fill: none;
    stroke: var(--accent);
    stroke-width: 2;
    vector-effect: non-scaling-stroke;
  }

  .eval-point {
    fill: var(--accent);
    cursor: pointer;
  }

  .eval-point.active {
    fill: var(--danger);
  }

  .analysis-scroll {
    max-height: 18rem;
    overflow: auto;
    border: 1px solid var(--line);
    border-radius: 6px;
  }

  .move-table {
    font-size: 0.86rem;
  }

  .move-table th {
    position: sticky;
    top: 0;
    background: var(--panel);
  }

  .move-table tr.active {
    background: var(--row-hover);
  }

  .move-link {
    border: none;
    background: none;
    padding: 0.05rem 0.2rem;
    color: var(--accent);
    font-weight: 600;
    white-space: nowrap;
  }

  .class-cell {
    white-space: nowrap;
  }

  .class-cell.blunder,
  .class-cell.mistake {
    color: var(--danger);
    font-weight: 600;
  }

  .class-cell.inaccuracy {
    color: var(--ok);
    font-weight: 600;
  }

  .class-cell.best {
    color: var(--accent);
  }

  .better-line {
    white-space: normal;
    font-family: ui-monospace, "SFMono-Regular", Menlo, Consolas, monospace;
    font-size: 0.8rem;
    color: var(--muted);
  }
</style>
