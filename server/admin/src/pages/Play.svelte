<script lang="ts">
  import { Chess } from "chess.js";
  import { onDestroy, onMount } from "svelte";
  import Board from "../lib/Board.svelte";
  import { api, waitForJob } from "../lib/api";
  import { UciEngine } from "../lib/engine";
  import {
    isPromotion,
    legalDests,
    lineTree,
    playUci,
    serializePgn,
    START_FEN,
    type PlayedMove,
  } from "../lib/chess";
  import type { Database, Headers } from "../lib/types";

  interface Props {
    username: string;
  }

  let { username }: Props = $props();

  const engine = new UciEngine();
  let engineChain: Promise<unknown> = Promise.resolve();
  let gameGen = 0;

  // New-game configuration.
  let colorChoice = $state<"white" | "black">("white");
  let startMode = $state<"standard" | "fen">("standard");
  let fenInput = $state("");
  let depth = $state(8);
  let eloEnabled = $state(true);
  let elo = $state(1600);
  let saveTarget = $state("");
  let databases = $state<Database[]>([]);
  let dbNote = $state("");

  // Active game.
  let chess = new Chess();
  let playerColor = $state<"white" | "black">("white");
  let startFen = $state<string | null>(null);
  let fen = $state(START_FEN);
  let turn = $state<"w" | "b">("w");
  let check = $state(false);
  let gameOver = $state(false);
  let lastMove = $state<[string, string] | null>(null);
  let moves = $state<PlayedMove[]>([]);
  let result = $state("*");
  let statusText = $state("Your move.");
  let engineThinking = $state(false);
  let promo = $state<{ orig: string; dest: string } | null>(null);
  let sync = $state(0);

  let error = $state("");
  let saving = $state(false);
  let saveStatus = $state("");
  let savedId = $state<number | null>(null);
  let savedDbId = $state<string | null>(null);

  const engineLabel = $derived(eloEnabled ? `Stockfish (Elo ${Math.round(elo)})` : "Stockfish");
  const myTurn = $derived((turn === "w") === (playerColor === "white"));
  const engineTurn = $derived(!myTurn);
  const writableDbs = $derived(databases.filter((d) => d.access === "write" || d.access === "owner"));

  const movableColor = $derived.by(() => {
    if (gameOver || engineThinking || promo || !myTurn) return undefined;
    return playerColor;
  });

  const dests = $derived.by(() => {
    void fen;
    void movableColor;
    if (!movableColor) return new Map<string, string[]>();
    return legalDests(chess);
  });

  async function loadDatabases() {
    try {
      databases = await api.myDatabases();
      dbNote = "";
    } catch (e) {
      dbNote = `Could not load your databases: ${e instanceof Error ? e.message : String(e)}`;
    }
  }

  function requestEngineMove(
    gen: number,
    position: string,
    opts: { depth: number; elo?: number },
  ): Promise<string | null> {
    const run = async (): Promise<string | null> => {
      if (gen !== gameGen) return null;
      await engine.start();
      if (gen !== gameGen) return null;
      return await engine.bestMove(position, opts);
    };
    const p = engineChain.then(run, run);
    engineChain = p.then(
      () => undefined,
      () => undefined,
    );
    return p;
  }

  function resetGame(fenToUse: string | null, color: "white" | "black") {
    gameGen++;
    void engine.stop();
    promo = null;
    error = "";
    saveStatus = "";
    saving = false;
    savedId = null;
    savedDbId = null;
    let c = new Chess();
    let appliedFen: string | null = null;
    if (fenToUse) {
      try {
        c = new Chess(fenToUse);
        appliedFen = c.fen();
      } catch {
        c = new Chess();
        appliedFen = null;
      }
    }
    chess = c;
    startFen = appliedFen;
    playerColor = color;
    moves = [];
    fen = chess.fen();
    turn = chess.turn();
    check = chess.inCheck();
    gameOver = chess.isGameOver();
    lastMove = null;
    result = "*";
    engineThinking = false;
    sync++;
    if (gameOver) {
      if (chess.isCheckmate()) {
        const whiteWon = turn === "b";
        result = whiteWon ? "1-0" : "0-1";
        statusText = `Checkmate — ${whiteWon ? "White" : "Black"} wins.`;
      } else {
        result = "1/2-1/2";
        statusText = chess.isStalemate() ? "Draw by stalemate." : "Draw.";
      }
      return;
    }
    if (myTurn) {
      statusText = "Your move.";
    } else {
      statusText = `${engineLabel} is thinking…`;
      void engineMove();
    }
  }

  function startNewGame() {
    error = "";
    let fenToUse: string | null = null;
    if (startMode === "fen") {
      const raw = fenInput.trim();
      if (!raw) {
        error = "Enter a FEN to start from, or choose the standard start.";
        return;
      }
      try {
        fenToUse = new Chess(raw).fen();
      } catch {
        error = "That is not a valid FEN.";
        return;
      }
    }
    resetGame(fenToUse, colorChoice);
  }

  function engineMove() {
    const gen = gameGen;
    if (gameOver) return;
    engineThinking = true;
    statusText = `${engineLabel} is thinking…`;
    const opts: { depth: number; elo?: number } = {
      depth: Math.max(1, Math.min(20, Math.round(depth))),
    };
    if (eloEnabled) opts.elo = Math.max(1320, Math.min(3190, Math.round(elo)));
    const position = fen;
    void (async () => {
      try {
        const best = await requestEngineMove(gen, position, opts);
        if (gen !== gameGen) return;
        engineThinking = false;
        if (!best) {
          if (!chess.isGameOver()) statusText = "The engine has no move.";
          return;
        }
        makeMove(best, false);
      } catch (e) {
        if (gen === gameGen) {
          engineThinking = false;
          error = `Engine error: ${e instanceof Error ? e.message : String(e)}`;
        }
      }
    })();
  }

  function makeMove(uci: string, byPlayer: boolean) {
    if (gameOver) return;
    error = "";
    savedId = null;
    savedDbId = null;
    saveStatus = "";
    const parts = chess.fen().split(" ");
    const moveNumber = Number(parts[5]) || 1;
    const white = parts[1] !== "b";
    const done = playUci(chess, uci);
    if (!done) return;
    const norm = done.from + done.to + (done.promotion ?? "");
    moves = [...moves, { san: done.san, uci: norm, moveNumber, white }];
    fen = chess.fen();
    turn = chess.turn();
    check = chess.inCheck();
    gameOver = chess.isGameOver();
    lastMove = [done.from, done.to];
    result = "*";
    sync++;
    if (gameOver) {
      if (chess.isCheckmate()) {
        const whiteWon = turn === "b";
        result = whiteWon ? "1-0" : "0-1";
        statusText = `Checkmate — ${whiteWon ? "White" : "Black"} wins.`;
      } else {
        result = "1/2-1/2";
        statusText = chess.isStalemate() ? "Draw by stalemate." : "Draw.";
      }
      autoSaveIfEnabled();
    } else if (byPlayer) {
      engineMove();
    } else {
      statusText = "Your move.";
    }
  }

  function onBoardMove(orig: string, dest: string) {
    if (gameOver || engineThinking || !myTurn) return;
    if (isPromotion(chess, orig, dest)) {
      promo = { orig, dest };
      sync++;
      return;
    }
    makeMove(orig + dest, true);
  }

  function choosePromotion(piece: string) {
    const p = promo;
    if (!p) return;
    promo = null;
    makeMove(p.orig + p.dest + piece, true);
  }

  function cancelPromotion() {
    promo = null;
    sync++;
  }

  function resign() {
    if (gameOver || moves.length === 0) return;
    gameGen++;
    void engine.stop();
    engineThinking = false;
    gameOver = true;
    const whiteWon = playerColor === "black";
    result = whiteWon ? "1-0" : "0-1";
    statusText = `You resigned — ${whiteWon ? "White" : "Black"} wins.`;
    sync++;
    autoSaveIfEnabled();
  }

  function today(): string {
    const d = new Date();
    const p = (n: number) => String(n).padStart(2, "0");
    return `${d.getFullYear()}.${p(d.getMonth() + 1)}.${p(d.getDate())}`;
  }

  function buildHeaders(): Headers {
    const white = playerColor === "white" ? username : engineLabel;
    const black = playerColor === "black" ? username : engineLabel;
    const eloTag = eloEnabled ? Math.round(elo) : null;
    return {
      event: "Play vs engine",
      site: location.host || "chessdb",
      date: today(),
      round: "",
      white,
      black,
      result,
      whiteElo: playerColor === "white" ? null : eloTag,
      blackElo: playerColor === "black" ? null : eloTag,
      eco: "",
      annotator: "",
      extra: [["Engine", "Stockfish 19 Lite (WebAssembly)"]],
    };
  }

  async function resolveSaveDb(): Promise<Database> {
    const dbs = await api.myDatabases();
    databases = dbs;
    if (saveTarget && saveTarget !== "__none__") {
      const found = dbs.find((d) => d.id === saveTarget);
      if (!found) throw new Error("The selected database is no longer available.");
      if (found.access !== "write" && found.access !== "owner") {
        throw new Error("You only have read access to that database.");
      }
      return found;
    }
    const mine = dbs.find((d) => d.name === "My games" && (d.access === "write" || d.access === "owner"));
    if (mine) return mine;
    const created = await api.createDatabase("My games", "private");
    databases = [...dbs, created];
    return created;
  }

  function autoSaveIfEnabled() {
    if (saveTarget === "__none__" || moves.length === 0) return;
    void saveGame();
  }

  async function saveGame() {
    if (!moves.length || saving) return;
    if (saveTarget === "__none__") {
      saveStatus = "Not saved (saving is off for this game).";
      return;
    }
    const gen = gameGen;
    saving = true;
    error = "";
    saveStatus = "Saving game…";
    try {
      const db = await resolveSaveDb();
      if (gen !== gameGen) return;
      const pgn = serializePgn(buildHeaders(), startFen, "", lineTree(moves));
      const started = await api.addGames(db.id, pgn, db.idEpoch);
      await waitForJob(started.job);
      if (gen !== gameGen) return;
      savedId = started.game;
      savedDbId = db.id;
      saveStatus = `Saved as game #${started.game} in “${db.name}”.`;
    } catch (e) {
      if (gen === gameGen) {
        saveStatus = "";
        error = `Could not save the game: ${e instanceof Error ? e.message : String(e)}`;
      }
    } finally {
      if (gen === gameGen) saving = false;
    }
  }

  onMount(() => {
    void loadDatabases();
    let savedFen: string | null = null;
    let savedSide: string | null = null;
    try {
      savedFen = sessionStorage.getItem("chessdb.playFen");
      savedSide = sessionStorage.getItem("chessdb.playSide");
      if (savedFen !== null) sessionStorage.removeItem("chessdb.playFen");
      if (savedSide !== null) sessionStorage.removeItem("chessdb.playSide");
    } catch {
      savedFen = null;
      savedSide = null;
    }
    if (savedFen || savedSide) {
      let fenToUse: string | null = null;
      if (savedFen) {
        try {
          fenToUse = new Chess(savedFen).fen();
        } catch {
          fenToUse = null;
        }
      }
      const side =
        savedSide === "black" ? "black" : savedSide === "white" ? "white" : fenToUse && new Chess(fenToUse).turn() === "b" ? "black" : "white";
      if (fenToUse) {
        startMode = "fen";
        fenInput = savedFen ?? fenToUse;
      }
      colorChoice = side;
      resetGame(fenToUse, side);
    }
  });

  onDestroy(() => {
    gameGen++;
    void engine.stop();
    engine.destroy();
  });
</script>

<div class="play-page">
  <div class="panel play-config">
    <h3>New game</h3>
    <div class="config-grid">
      <label>
        Play as
        <select bind:value={colorChoice}>
          <option value="white">White</option>
          <option value="black">Black</option>
        </select>
      </label>
      <label>
        Start position
        <select bind:value={startMode}>
          <option value="standard">Standard start</option>
          <option value="fen">From FEN</option>
        </select>
      </label>
      {#if startMode === "fen"}
        <label class="fen-field">
          FEN
          <input bind:value={fenInput} placeholder="Paste a FEN position" aria-label="Start position FEN" />
        </label>
      {/if}
      <label>
        Engine depth: {depth}
        <input type="range" min="4" max="16" step="1" bind:value={depth} />
      </label>
      <label class="inline elo-toggle">
        <input type="checkbox" bind:checked={eloEnabled} />
        Limit engine strength (UCI_Elo)
      </label>
      <label>
        Engine Elo
        <input
          type="number"
          min="1320"
          max="3190"
          step="10"
          bind:value={elo}
          disabled={!eloEnabled}
          aria-label="Engine Elo"
        />
      </label>
      <label class="save-field">
        Save finished game to
        <select bind:value={saveTarget}>
          <option value="">“My games” (create if needed)</option>
          <option value="__none__">Do not save</option>
          {#each writableDbs as d (d.id)}
            <option value={d.id}>{d.name}</option>
          {/each}
        </select>
      </label>
      <button class="primary start-btn" onclick={startNewGame}>Start new game</button>
    </div>
    {#if dbNote}<p class="muted small">{dbNote}</p>{/if}
  </div>

  {#if error}
    <p class="error small" role="alert">{error}</p>
  {/if}

  <div class="game-layout">
    <div class="board-column">
      <div class="player-row" class:to-move={engineTurn && !gameOver}>
        <span class="turn-dot" class:on={engineTurn && !gameOver}></span>
        <strong>{engineLabel}</strong>
        {#if engineTurn && engineThinking && !gameOver}<span class="muted small">thinking…</span>{/if}
      </div>

      <div class="board-stack">
        <Board
          {fen}
          orientation={playerColor}
          {lastMove}
          {check}
          movableColor={movableColor}
          {dests}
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

      <div class="player-row" class:to-move={myTurn && !gameOver}>
        <span class="turn-dot" class:on={myTurn && !gameOver}></span>
        <strong>{username} ({playerColor})</strong>
      </div>

      <p class="status small" role="status">{statusText}</p>

      <div class="controls">
        <button class="danger" onclick={resign} disabled={gameOver || moves.length === 0 || engineThinking}>Resign</button>
        <button onclick={startNewGame}>New game</button>
      </div>
    </div>

    <div class="details-column">
      <div class="panel game-card">
        <h3>Game</h3>
        <p class="muted small">
          {#if startFen}Set-up start: <code>{startFen}</code>{:else}Standard start.{/if}
        </p>
        <p class="small">
          <strong>Result:</strong> {result}
          {#if moves.length > 0} · {moves.length} moves{/if}
        </p>
        {#if saveStatus}
          <p class="success small" role="status">{saveStatus}</p>
        {/if}
        {#if savedId !== null && savedDbId}
          <a class="button" href={`#/databases/${savedDbId}/games/${savedId}`}>Open saved game</a>
        {/if}
        {#if gameOver && savedId === null && !saving && saveTarget !== "__none__" && moves.length > 0}
          <button onclick={() => void saveGame()}>Retry save</button>
        {/if}
        {#if saving}<p class="muted small" role="status">Saving game…</p>{/if}
        {#if saveTarget === "__none__"}<p class="muted small">Saving is off for this game.</p>{/if}
      </div>

      <div class="panel moves-card">
        <h3>Moves</h3>
        {#if moves.length === 0}
          <p class="muted small">No moves yet. Make a move on the board.</p>
        {:else}
          <div class="moves-line">
            {#each moves as m, i (i)}
              <span class="move-token">
                {#if m.white}{m.moveNumber}.{/if}{m.san}
              </span>
            {/each}
          </div>
        {/if}
      </div>

      <div class="panel">
        <h3>About the engine</h3>
        <p class="muted small">
          Stockfish 19 Lite runs in your browser (WebAssembly, one thread). Your moves and the engine's search stay on
          this device; only a finished game is sent to the server when saving is on.
        </p>
      </div>
    </div>
  </div>
</div>

<style>
  .play-page {
    display: flex;
    flex-direction: column;
    gap: 0.75rem;
  }

  .play-config h3 {
    margin-bottom: 0.5rem;
  }

  .config-grid {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(12rem, 1fr));
    gap: 0.6rem 0.9rem;
    align-items: end;
  }

  .config-grid input[type="range"] {
    width: 100%;
    min-height: 0;
    padding: 0;
  }

  .elo-toggle {
    align-self: center;
  }

  .fen-field,
  .save-field {
    grid-column: span 2;
  }

  @media (max-width: 640px) {
    .fen-field,
    .save-field {
      grid-column: span 1;
    }
  }

  .start-btn {
    justify-self: start;
  }

  .game-layout {
    display: grid;
    grid-template-columns: minmax(300px, 540px) minmax(0, 1fr);
    gap: 1.25rem;
    align-items: start;
  }

  @media (max-width: 900px) {
    .game-layout {
      grid-template-columns: minmax(0, 1fr);
    }
  }

  .board-column {
    display: flex;
    flex-direction: column;
    gap: 0.4rem;
    min-width: 0;
  }

  .board-stack {
    position: relative;
  }

  .player-row {
    display: flex;
    align-items: center;
    gap: 0.4rem;
    padding: 0.25rem 0.55rem;
    border-radius: 6px;
    background: var(--panel);
    border: 1px solid var(--line);
    font-size: 0.95rem;
  }

  .player-row.to-move {
    border-color: var(--accent);
  }

  .turn-dot {
    width: 0.55rem;
    height: 0.55rem;
    border-radius: 50%;
    background: var(--line);
    flex: none;
  }

  .turn-dot.on {
    background: var(--accent);
  }

  .status {
    margin: 0.1rem 0 0;
  }

  .controls {
    display: flex;
    gap: 0.4rem;
    flex-wrap: wrap;
    justify-content: center;
  }

  .promo {
    position: absolute;
    top: 50%;
    left: 50%;
    transform: translate(-50%, -50%);
    display: flex;
    gap: 0.35rem;
    align-items: center;
    background: var(--panel);
    border: 1px solid var(--line);
    border-radius: 8px;
    padding: 0.5rem 0.65rem;
    box-shadow: 0 4px 16px rgb(0 0 0 / 0.25);
    flex-wrap: wrap;
    z-index: 5;
  }

  .promo-btn {
    font-weight: 700;
    min-width: 2.2rem;
  }

  .details-column {
    display: flex;
    flex-direction: column;
    gap: 0.75rem;
    min-width: 0;
  }

  .details-column > .panel {
    margin-bottom: 0;
  }

  .moves-line {
    display: flex;
    flex-wrap: wrap;
    gap: 0.15rem 0.4rem;
    line-height: 1.8;
    font-size: 0.92rem;
  }

  .move-token {
    white-space: nowrap;
  }
</style>
