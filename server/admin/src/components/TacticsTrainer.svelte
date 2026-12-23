<script lang="ts">
  import { Chess } from "chess.js";
  import { onDestroy, onMount } from "svelte";
  import Board from "../lib/Board.svelte";
  import { api, waitForJob } from "../lib/api";
  import { formatEvalWhite, scoreToWhite } from "../lib/analysis";
  import {
    buildTree,
    isPromotion,
    legalDests,
    playUci,
    pvToSan,
    START_FEN,
    type MoveNode,
  } from "../lib/chess";
  import { UciEngine } from "../lib/engine";
  import type { Database, GameDetail } from "../lib/types";

  interface HistoryEntry {
    at: string;
    database: string;
    game: string;
    side: string;
    solved: boolean;
    bestSan: string;
  }

  interface StoredStats {
    attempted: number;
    solved: number;
    streak: number;
    bestStreak: number;
    history: HistoryEntry[];
  }

  interface Puzzle {
    database: string;
    gameId: number;
    gameLabel: string;
    fen: string;
    side: "w" | "b";
    bestMove: string;
    bestSan: string;
    pvSan: string[];
    evalText: string;
    depth: number;
  }

  interface Candidate {
    fen: string;
    ply: number;
    side: "w" | "b";
  }

  const STORE_KEY = "chess.train.tactics.v1";

  let databases = $state<Database[]>([]);
  let dbId = $state("");
  let depth = $state(12);
  let loading = $state(false);
  let liveDepth = $state(0);
  let error = $state("");

  let puzzle = $state<Puzzle | null>(null);
  let fen = $state(START_FEN);
  let check = $state(false);
  let lastMove = $state<[string, string] | null>(null);
  let arrow = $state<Array<{ orig: string; dest?: string; brush?: string }>>([]);
  let promo = $state<{ orig: string; dest: string } | null>(null);
  let sync = $state(0);
  let solved = $state<boolean | null>(null);
  let feedback = $state("");
  let feedbackKind = $state<"ok" | "bad" | "info">("info");

  let stats = $state<StoredStats>({
    attempted: 0,
    solved: 0,
    streak: 0,
    bestStreak: 0,
    history: [],
  });

  const engine = new UciEngine();
  let gen = 0;

  const orientation = $derived(puzzle?.side === "b" ? "black" : "white");
  const movableColor = $derived.by(() => {
    if (!puzzle || loading || solved !== null || promo) return undefined;
    return puzzle.side === "w" ? "white" : "black";
  });
  const dests = $derived.by(() => {
    void fen;
    if (!movableColor) return new Map<string, string[]>();
    try {
      return legalDests(new Chess(fen));
    } catch {
      return new Map<string, string[]>();
    }
  });
  const accuracy = $derived(stats.attempted > 0 ? Math.round((stats.solved / stats.attempted) * 100) : 0);

  function loadStats() {
    try {
      const raw = localStorage.getItem(STORE_KEY);
      const parsed = raw ? (JSON.parse(raw) as Partial<StoredStats>) : null;
      if (parsed && typeof parsed === "object") {
        stats = {
          attempted: Number(parsed.attempted) || 0,
          solved: Number(parsed.solved) || 0,
          streak: Number(parsed.streak) || 0,
          bestStreak: Number(parsed.bestStreak) || 0,
          history: Array.isArray(parsed.history) ? parsed.history.slice(0, 8) : [],
        };
      }
    } catch {
      // Ignore a corrupt or unavailable localStorage.
    }
  }

  function persist(next: StoredStats) {
    try {
      localStorage.setItem(STORE_KEY, JSON.stringify(next));
    } catch {
      // Private mode or full storage: stats still show for this visit.
    }
  }

  function mainLine(d: GameDetail): MoveNode[] {
    const out: MoveNode[] = [];
    let pos = buildTree(d.notation);
    while (pos.children.length > 0) {
      const m = pos.children[0];
      out.push(m);
      pos = m.next;
    }
    return out;
  }

  function candidatePositions(startFen: string | null, moves: MoveNode[]): Candidate[] {
    const chess = new Chess(startFen || START_FEN);
    const out: Candidate[] = [];
    if (!chess.isGameOver()) out.push({ fen: chess.fen(), ply: 0, side: chess.turn() });
    for (let i = 0; i < moves.length; i++) {
      if (!playUci(chess, moves[i].uci)) break;
      if (!chess.isGameOver()) out.push({ fen: chess.fen(), ply: i + 1, side: chess.turn() });
    }
    return out;
  }

  async function loadDatabases() {
    try {
      databases = await api.myDatabases();
      if (!dbId && databases.length > 0) dbId = databases[0].id;
    } catch (e) {
      error = `Could not load databases: ${e instanceof Error ? e.message : String(e)}`;
    }
  }

  function resetPuzzle() {
    gen++;
    puzzle = null;
    promo = null;
    arrow = [];
    lastMove = null;
    solved = null;
    feedback = "";
    feedbackKind = "info";
    liveDepth = 0;
    error = "";
  }

  function onDbChange() {
    resetPuzzle();
  }

  function record(success: boolean, p: Puzzle) {
    const entry: HistoryEntry = {
      at: new Date().toISOString().slice(0, 16).replace("T", " "),
      database: p.database,
      game: p.gameLabel,
      side: p.side === "w" ? "White" : "Black",
      solved: success,
      bestSan: p.bestSan,
    };
    const next: StoredStats = {
      attempted: stats.attempted + 1,
      solved: stats.solved + (success ? 1 : 0),
      streak: success ? stats.streak + 1 : 0,
      bestStreak: success ? Math.max(stats.bestStreak, stats.streak + 1) : stats.bestStreak,
      history: [entry, ...stats.history].slice(0, 8),
    };
    stats = next;
    persist(next);
  }

  async function newTactic() {
    if (!dbId || loading) return;
    const my = ++gen;
    loading = true;
    liveDepth = 0;
    error = "";
    feedback = "";
    feedbackKind = "info";
    arrow = [];
    promo = null;
    solved = null;
    lastMove = null;
    try {
      let answer = await api.databaseGames(dbId, { limit: 100, offset: 0 });
      if (answer.kind === "job") {
        await waitForJob(answer.job);
        answer = await api.databaseGames(dbId, { limit: 100, offset: 0 });
      }
      if (my !== gen) return;
      if (answer.kind !== "ready") throw new Error("The game list is not ready yet.");
      const rows = answer.rows.filter((g) => !g.deleted && g.plies > 0);
      if (rows.length === 0) throw new Error("This database has no games to train on.");
      const picks = [...rows].sort(() => Math.random() - 0.5).slice(0, 4);
      for (const row of picks) {
        const detail = await api.gameDetail(dbId, row.id);
        if (my !== gen) return;
        const line = mainLine(detail);
        const candidates = candidatePositions(detail.startFen, line);
        if (candidates.length === 0) continue;
        const mid = candidates.filter((c) => c.ply >= 6 && c.ply <= line.length - 2);
        const pool = mid.length > 0 ? mid : candidates;
        const pos = pool[Math.floor(Math.random() * pool.length)];
        const snap = await engine.analyze(pos.fen, { depth, multiPv: 1 }, (s) => {
          if (my === gen) liveDepth = s.depth;
        });
        if (my !== gen) return;
        const top = snap.lines[0];
        const bestMove = snap.bestMove || top?.pv[0] || null;
        if (!bestMove) continue;
        const pv = top?.pv && top.pv.length > 0 ? top.pv : [bestMove];
        const p: Puzzle = {
          database: databases.find((d) => d.id === dbId)?.name ?? "",
          gameId: row.id,
          gameLabel: `${detail.headers.white} – ${detail.headers.black} (${detail.headers.result}, ${detail.headers.date})`,
          fen: pos.fen,
          side: pos.side,
          bestMove: bestMove.toLowerCase(),
          bestSan: pvToSan(pos.fen, [bestMove])[0] ?? bestMove,
          pvSan: pvToSan(pos.fen, pv),
          evalText: formatEvalWhite(scoreToWhite(top?.score, pos.side === "w")),
          depth,
        };
        puzzle = p;
        fen = pos.fen;
        check = new Chess(pos.fen).inCheck();
        lastMove = null;
        arrow = [];
        promo = null;
        solved = null;
        feedback = `Find the best move for ${pos.side === "w" ? "White" : "Black"}.`;
        feedbackKind = "info";
        sync++;
        return;
      }
      throw new Error("No tactical position was found in the sampled games. Try again.");
    } catch (e) {
      if (my === gen) {
        puzzle = null;
        feedback = "";
        error = e instanceof Error ? e.message : String(e);
      }
    } finally {
      if (my === gen) {
        loading = false;
        liveDepth = 0;
      }
    }
  }

  function applyAnswer(p: Puzzle) {
    const start = p.bestMove.slice(0, 2);
    const end = p.bestMove.slice(2, 4);
    arrow = [{ orig: start, dest: end, brush: "green" }];
    const c = new Chess(p.fen);
    const done = playUci(c, p.bestMove);
    if (done) {
      fen = c.fen();
      check = c.inCheck();
      lastMove = [done.from, done.to];
    }
    sync++;
  }

  function checkMove(uci: string) {
    const p = puzzle;
    if (!p || solved !== null || loading) return;
    const mine = uci.toLowerCase();
    solved = mine === p.bestMove;
    applyAnswer(p);
    if (solved) {
      feedback = `Correct: ${p.bestSan} is the engine's best move (${p.evalText}).`;
      feedbackKind = "ok";
    } else {
      feedback = `Not the best move. The engine chose ${p.bestSan} (${p.evalText}).`;
      feedbackKind = "bad";
    }
    record(solved, p);
  }

  function reveal() {
    const p = puzzle;
    if (!p || solved !== null || loading) return;
    solved = false;
    applyAnswer(p);
    feedback = `Answer: ${p.bestSan} (${p.evalText}).`;
    feedbackKind = "info";
    record(false, p);
  }

  function onBoardMove(orig: string, dest: string) {
    if (!puzzle || solved !== null || loading || promo) return;
    const current = new Chess(fen);
    if (isPromotion(current, orig, dest)) {
      promo = { orig, dest };
      sync++;
      return;
    }
    checkMove(orig + dest);
  }

  function choosePromotion(piece: string) {
    const p = promo;
    if (!p) return;
    promo = null;
    sync++;
    checkMove(p.orig + p.dest + piece);
  }

  function cancelPromotion() {
    promo = null;
    sync++;
  }

  onMount(() => {
    loadStats();
    void loadDatabases();
  });

  onDestroy(() => {
    gen++;
    void engine.stop();
    engine.destroy();
  });
</script>

<div class="tactics-trainer">
  <div class="panel">
    <div class="head">
      <h3>Tactics trainer</h3>
      <span class="muted small">TRN-01</span>
    </div>
    <p class="muted small">
      Pick a position from a game in your databases and find the best move. Stockfish 19 runs in your browser to set
      and grade each puzzle. Puzzles are generated from your own games: there is no Lichess puzzle library, themes or
      rating yet. Your score and streak stay in this browser.
    </p>
    <div class="form-row">
      <label>
        Database
        <select bind:value={dbId} onchange={onDbChange} disabled={loading} aria-label="Tactics database">
          {#each databases as d (d.id)}
            <option value={d.id}>{d.name}</option>
          {/each}
        </select>
      </label>
      <label>
        Engine depth
        <select bind:value={depth} disabled={loading} aria-label="Tactics engine depth">
          {#each [8, 10, 12, 14, 16] as d (d)}
            <option value={d}>{d}</option>
          {/each}
        </select>
      </label>
      <button class="primary" onclick={() => void newTactic()} disabled={!dbId || loading}>
        {loading ? "Analyzing…" : "New tactic"}
      </button>
    </div>
    {#if loading}
      <p class="muted small" role="status">
        Evaluating a position{liveDepth > 0 ? ` (depth ${liveDepth})` : ""}… This can take a few seconds.
      </p>
    {/if}
    {#if error}<p class="error small" role="alert">{error}</p>{/if}
  </div>

  {#if puzzle}
    <div class="train-layout">
      <div class="board-column">
        <p class="small game-line">
          <strong>{puzzle.gameLabel}</strong> · <span class="muted">{puzzle.database}</span>
        </p>
        <div class="board-stack">
          <Board
            {fen}
            {orientation}
            {lastMove}
            {check}
            {movableColor}
            {dests}
            shapes={arrow}
            onMove={onBoardMove}
            {sync}
          />
          {#if promo}
            <div class="promo" role="dialog" aria-label="Choose promotion piece">
              <span class="small muted">Promote to</span>
              {#each ["q", "r", "b", "n"] as piece (piece)}
                <button class="promo-btn" onclick={() => choosePromotion(piece)}>{piece.toUpperCase()}</button>
              {/each}
              <button class="small" onclick={cancelPromotion}>Cancel</button>
            </div>
          {/if}
        </div>
        <p class="small status" role="status" class:ok={feedbackKind === "ok"} class:bad={feedbackKind === "bad"}>
          {feedback}
        </p>
        {#if solved !== null}
          <p class="small best-line">
            Best line: <span class="moves-line">{puzzle.pvSan.join(" ")}</span>
          </p>
        {/if}
        <div class="controls">
          <button onclick={reveal} disabled={loading || solved !== null}>Show answer</button>
          <button class="primary" onclick={() => void newTactic()} disabled={!dbId || loading}>Next tactic</button>
        </div>
      </div>

      <div class="details-column">
        <div class="panel">
          <h3>Score</h3>
          <div class="score-grid">
            <div class="stat">
              <div class="value">{stats.solved}/{stats.attempted}</div>
              <div class="label">Solved</div>
            </div>
            <div class="stat">
              <div class="value">{accuracy}%</div>
              <div class="label">Accuracy</div>
            </div>
            <div class="stat">
              <div class="value">{stats.streak}</div>
              <div class="label">Current streak</div>
            </div>
            <div class="stat">
              <div class="value">{stats.bestStreak}</div>
              <div class="label">Best streak</div>
            </div>
          </div>
          {#if puzzle}
            <p class="muted small">Engine depth {puzzle.depth} · eval (White) {puzzle.evalText}</p>
          {/if}
        </div>

        {#if stats.history.length > 0}
          <div class="panel">
            <h3>Recent puzzles</h3>
            <ul class="history-list small">
              {#each stats.history as h, i (i)}
                <li>
                  <span class:ok={h.solved} class:bad={!h.solved}>{h.solved ? "Solved" : "Missed"}</span>
                  · best {h.bestSan} · {h.side} · {h.game} <span class="muted">{h.at}</span>
                </li>
              {/each}
            </ul>
          </div>
        {/if}
      </div>
    </div>
  {/if}
</div>

<style>
  .head {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: 0.5rem;
  }

  .train-layout {
    display: grid;
    grid-template-columns: minmax(300px, 540px) minmax(0, 1fr);
    gap: 1.25rem;
    align-items: start;
  }

  @media (max-width: 900px) {
    .train-layout {
      grid-template-columns: minmax(0, 1fr);
    }
  }

  .board-column {
    display: flex;
    flex-direction: column;
    gap: 0.45rem;
    min-width: 0;
  }

  .board-stack {
    position: relative;
  }

  .game-line {
    margin: 0;
  }

  .status {
    min-height: 1.5rem;
    margin: 0;
  }

  .status.ok,
  .ok {
    color: var(--ok);
  }

  .status.bad,
  .bad {
    color: var(--danger);
  }

  .best-line {
    margin: 0;
  }

  .moves-line {
    font-family: ui-monospace, "SFMono-Regular", Menlo, Consolas, monospace;
  }

  .controls {
    display: flex;
    gap: 0.5rem;
    flex-wrap: wrap;
  }

  .score-grid {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(6.5rem, 1fr));
    gap: 0.5rem;
    margin-bottom: 0.5rem;
  }

  .score-grid .stat {
    padding: 0.55rem 0.7rem;
  }

  .history-list {
    margin: 0;
    padding-left: 1.1rem;
  }

  .promo {
    position: absolute;
    inset: 0;
    margin: auto;
    width: max-content;
    height: max-content;
    display: flex;
    align-items: center;
    gap: 0.4rem;
    background: var(--panel);
    border: 1px solid var(--line);
    border-radius: 8px;
    padding: 0.6rem 0.8rem;
  }

  .promo-btn {
    font-weight: 700;
  }
</style>
