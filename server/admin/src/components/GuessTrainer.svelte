<script lang="ts">
  import { Chess } from "chess.js";
  import { onDestroy, onMount } from "svelte";
  import Board from "../lib/Board.svelte";
  import { api, waitForJob } from "../lib/api";
  import {
    buildTree,
    isPromotion,
    legalDests,
    playUci,
    START_FEN,
    type MoveNode,
  } from "../lib/chess";
  import type { Database, GameDetail, GameRow } from "../lib/types";

  interface Session {
    at: string;
    database: string;
    game: string;
    side: string;
    points: number;
    total: number;
  }

  const STORE_KEY = "chess.train.guess.v1";

  let databases = $state<Database[]>([]);
  let dbId = $state("");
  let games = $state<GameRow[]>([]);
  let gamesNote = $state("");
  let loadingGames = $state(false);
  let selectedGame = $state<number | null>(null);
  let guessSide = $state<"white" | "black" | "both">("both");
  let detail = $state<GameDetail | null>(null);
  let moves = $state<MoveNode[]>([]);

  let active = $state(false);
  let finished = $state(false);
  let ply = $state(0);
  let fen = $state(START_FEN);
  let turn = $state<"w" | "b">("w");
  let check = $state(false);
  let lastMove = $state<[string, string] | null>(null);
  let history = $state<string[]>([]);
  let feedback = $state("");
  let feedbackKind = $state<"ok" | "bad" | "info">("info");
  let arrow = $state<Array<{ orig: string; dest?: string; brush?: string }>>([]);
  let awaitingContinue = $state(false);
  let promo = $state<{ orig: string; dest: string } | null>(null);
  let sync = $state(0);
  let error = $state("");
  let correct = $state(0);
  let attempted = $state(0);
  let points = $state(0);
  let sessions = $state<Session[]>([]);

  let chess = new Chess();

  const orientation = $derived(guessSide === "black" ? "black" : "white");
  const movableColor = $derived.by(() => {
    if (!active || finished || awaitingContinue || promo) return undefined;
    return turn === "w" ? "white" : "black";
  });
  const dests = $derived.by(() => {
    void fen;
    if (!movableColor) return new Map<string, string[]>();
    return legalDests(new Chess(fen));
  });
  const accuracy = $derived(attempted > 0 ? Math.round((points / (attempted * 2)) * 100) : 0);

  function loadSessions() {
    try {
      const raw = localStorage.getItem(STORE_KEY);
      const parsed = raw ? JSON.parse(raw) : [];
      sessions = Array.isArray(parsed) ? parsed.slice(0, 8) : [];
    } catch {
      sessions = [];
    }
  }

  function saveSession() {
    const s: Session = {
      at: new Date().toISOString().slice(0, 16).replace("T", " "),
      database: databases.find((d) => d.id === dbId)?.name ?? "",
      game: detail ? `${detail.headers.white} – ${detail.headers.black}` : "",
      side: guessSide,
      points,
      total: attempted,
    };
    sessions = [s, ...sessions].slice(0, 8);
    try {
      localStorage.setItem(STORE_KEY, JSON.stringify(sessions));
    } catch {
      // Private mode or full storage: the session still shows on screen.
    }
  }

  async function loadDatabases() {
    try {
      databases = await api.myDatabases();
      if (!dbId && databases.length > 0) {
        dbId = databases[0].id;
        await loadGames();
      }
    } catch (e) {
      error = `Could not load databases: ${e instanceof Error ? e.message : String(e)}`;
    }
  }

  async function loadGames() {
    if (!dbId) {
      games = [];
      return;
    }
    loadingGames = true;
    gamesNote = "";
    error = "";
    try {
      let answer = await api.databaseGames(dbId, { limit: 50, offset: 0 });
      if (answer.kind === "job") {
        await waitForJob(answer.job);
        answer = await api.databaseGames(dbId, { limit: 50, offset: 0 });
      }
      if (answer.kind !== "ready") throw new Error("The game list is not ready");
      games = answer.rows.filter((g) => !g.deleted);
      if (answer.total > games.length) {
        gamesNote = `Showing the first ${games.length} of ${answer.total} games.`;
      }
      if (games.length === 0) gamesNote = "This database has no games to train on.";
      if (!games.some((g) => g.id === selectedGame)) selectedGame = games[0]?.id ?? null;
    } catch (e) {
      games = [];
      error = e instanceof Error ? e.message : String(e);
    } finally {
      loadingGames = false;
    }
  }

  function onDbChange() {
    selectedGame = null;
    stopTraining();
    void loadGames();
  }

  function randomGame() {
    if (games.length === 0) return;
    const pick = games[Math.floor(Math.random() * games.length)];
    selectedGame = pick.id;
  }

  function stopTraining() {
    active = false;
    finished = false;
    awaitingContinue = false;
    promo = null;
    feedback = "";
    arrow = [];
    history = [];
    moves = [];
    detail = null;
    error = "";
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

  function guessedMove(m: MoveNode): boolean {
    return guessSide === "both" || (guessSide === "white") === m.white;
  }

  function syncBoard() {
    fen = chess.fen();
    turn = chess.turn();
    check = chess.inCheck();
    sync++;
  }

  function stepActual(): boolean {
    const m = moves[ply];
    if (!m) return false;
    const done = playUci(chess, m.uci);
    if (!done) {
      error = `The game's move ${m.san} could not be played.`;
      return false;
    }
    ply++;
    lastMove = [done.from, done.to];
    history = [...history, `${m.moveNumber}${m.white ? "." : "..."} ${m.san}`];
    syncBoard();
    return true;
  }

  function finish() {
    finished = true;
    awaitingContinue = false;
    feedback = `Finished: ${correct} of ${attempted} moves matched, ${points} points, ${accuracy}% accuracy.`;
    feedbackKind = "info";
    arrow = [];
    saveSession();
  }

  function advanceAfterStep() {
    while (ply < moves.length && !guessedMove(moves[ply])) {
      if (!stepActual()) return;
    }
    if (ply >= moves.length) finish();
  }

  function startTraining() {
    error = "";
    if (!detail || moves.length === 0) {
      error = "Choose a game with moves first.";
      return;
    }
    chess = new Chess(detail.startFen || START_FEN);
    active = true;
    finished = false;
    awaitingContinue = false;
    promo = null;
    ply = 0;
    correct = 0;
    attempted = 0;
    points = 0;
    history = [];
    lastMove = null;
    arrow = [];
    feedback = "";
    feedbackKind = "info";
    syncBoard();
    advanceAfterStep();
  }

  async function selectAndPrepare() {
    error = "";
    if (!dbId || selectedGame === null) {
      error = "Choose a database and a game.";
      return;
    }
    stopTraining();
    try {
      detail = await api.gameDetail(dbId, selectedGame);
      moves = mainLine(detail);
      if (moves.length === 0) {
        error = "This game has no moves to guess.";
        detail = null;
        return;
      }
      // Default to the winner's side when the result says who won.
      if (detail.headers.result === "1-0") guessSide = "white";
      else if (detail.headers.result === "0-1") guessSide = "black";
      else guessSide = "both";
      startTraining();
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
    }
  }

  function submitGuess(uci: string) {
    if (!active || finished || awaitingContinue) return;
    const actual = moves[ply];
    if (!actual) return;
    attempted++;
    const my = uci.toLowerCase();
    const theirs = actual.uci.toLowerCase();
    if (my === theirs) {
      correct++;
      points += 2;
      feedback = `Correct: ${actual.san} (+2 points).`;
      feedbackKind = "ok";
    } else {
      feedback = `Not the game move — it was ${actual.san} (+0 points).`;
      feedbackKind = "bad";
    }
    arrow = [{ orig: theirs.slice(0, 2), dest: theirs.slice(2, 4), brush: "green" }];
    awaitingContinue = true;
  }

  function revealMove() {
    if (!active || finished || awaitingContinue) return;
    const actual = moves[ply];
    if (!actual) return;
    attempted++;
    feedback = `Game move: ${actual.san} (+0 points).`;
    feedbackKind = "info";
    arrow = [{ orig: actual.uci.slice(0, 2), dest: actual.uci.slice(2, 4), brush: "green" }];
    awaitingContinue = true;
  }

  function continueGame() {
    if (!awaitingContinue) return;
    awaitingContinue = false;
    feedback = "";
    arrow = [];
    if (stepActual()) advanceAfterStep();
  }

  function onBoardMove(orig: string, dest: string) {
    if (!active || finished || awaitingContinue) return;
    const current = new Chess(fen);
    if (isPromotion(current, orig, dest)) {
      promo = { orig, dest };
      sync++;
      return;
    }
    submitGuess(orig + dest);
  }

  function choosePromotion(piece: string) {
    const p = promo;
    if (!p) return;
    promo = null;
    sync++;
    submitGuess(p.orig + p.dest + piece);
  }

  function cancelPromotion() {
    promo = null;
    sync++;
  }

  onMount(() => {
    loadSessions();
    void loadDatabases();
  });

  onDestroy(() => {
    stopTraining();
  });
</script>

<div class="guess-trainer">
  <div class="panel">
    <div class="head">
      <h3>Guess the move</h3>
      <span class="muted small">TRN-03</span>
    </div>
    <p class="muted small">
      Replay a game from one of your databases and guess its moves. A move matching the game scores 2
      points; revealing it scores 0. Your score and recent sessions stay in this browser.
    </p>
    <div class="form-row">
      <label>
        Database
        <select bind:value={dbId} onchange={onDbChange} aria-label="Training database">
          {#each databases as d (d.id)}
            <option value={d.id}>{d.name}</option>
          {/each}
        </select>
      </label>
      <label>
        Game
        <select bind:value={selectedGame} onchange={stopTraining} disabled={loadingGames || games.length === 0} aria-label="Training game">
          {#each games as g (g.id)}
            <option value={g.id}>
              {g.white} – {g.black} ({g.result}, {g.date})
            </option>
          {/each}
        </select>
      </label>
      <label>
        Guess
        <select bind:value={guessSide} disabled={active && !finished} aria-label="Side to guess">
          <option value="white">White's moves</option>
          <option value="black">Black's moves</option>
          <option value="both">Both sides</option>
        </select>
      </label>
      <button onclick={randomGame} disabled={games.length === 0}>Random game</button>
      <button class="primary" onclick={selectAndPrepare} disabled={!dbId || selectedGame === null || loadingGames}>
        {detail ? "Restart game" : "Start training"}
      </button>
    </div>
    {#if loadingGames}<p class="muted small" role="status">Loading games…</p>{/if}
    {#if gamesNote}<p class="muted small">{gamesNote}</p>{/if}
    {#if error}<p class="error small" role="alert">{error}</p>{/if}
  </div>

  {#if detail}
    <div class="train-layout">
      <div class="board-column">
        <p class="small game-line">
          <strong>{detail.headers.white}</strong>
          {#if detail.headers.whiteElo}<span class="muted">({detail.headers.whiteElo})</span>{/if}
          vs
          <strong>{detail.headers.black}</strong>
          {#if detail.headers.blackElo}<span class="muted">({detail.headers.blackElo})</span>{/if}
          · {detail.headers.result} · {detail.headers.event} {detail.headers.date}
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
          {#if finished}
            {feedback}
          {:else if awaitingContinue}
            {feedback}
          {:else if active}
            Your move as {turn === "w" ? "White" : "Black"} · move {moves[ply]?.moveNumber}
            {moves[ply]?.white ? "." : "..."}
          {:else}
            Choose a side and start.
          {/if}
        </p>
        <div class="controls">
          {#if awaitingContinue}
            <button class="primary" onclick={continueGame}>Continue</button>
          {:else}
            <button onclick={revealMove} disabled={!active || finished}>Reveal move</button>
          {/if}
          <button onclick={startTraining} disabled={!detail}>Restart</button>
        </div>
      </div>

      <div class="details-column">
        <div class="panel">
          <h3>Score</h3>
          <div class="score-grid">
            <div class="stat">
              <div class="value">{points}</div>
              <div class="label">Points</div>
            </div>
            <div class="stat">
              <div class="value">{correct}/{attempted}</div>
              <div class="label">Matched moves</div>
            </div>
            <div class="stat">
              <div class="value">{accuracy}%</div>
              <div class="label">Accuracy</div>
            </div>
          </div>
          <p class="muted small">Move {Math.min(ply + 1, moves.length)} of {moves.length}</p>
        </div>

        <div class="panel">
          <h3>Moves so far</h3>
          {#if history.length === 0}
            <p class="muted small">No moves played yet.</p>
          {:else}
            <p class="moves-line small">{history.join(" ")}</p>
          {/if}
        </div>

        {#if sessions.length > 0}
          <div class="panel">
            <h3>Recent sessions</h3>
            <ul class="session-list small">
              {#each sessions as s, i (i)}
                <li>
                  {s.points} pts ({s.total} guessed) · {s.side} · {s.game} · <span class="muted">{s.at}</span>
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

  .status.ok {
    color: var(--ok);
  }

  .status.bad {
    color: var(--danger);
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

  .moves-line {
    margin: 0;
    font-family: ui-monospace, "SFMono-Regular", Menlo, Consolas, monospace;
    line-height: 1.7;
  }

  .session-list {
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
