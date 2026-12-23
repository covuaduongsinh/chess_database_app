<script lang="ts">
  import { onDestroy, onMount } from "svelte";
  import { api, waitForJob } from "../lib/api";
  import { buildTree, type MoveNode } from "../lib/chess";
  import { UciEngine } from "../lib/engine";
  import { analyzeLine } from "../lib/review";
  import type { AnalyzedMoveInfo } from "../lib/analysis";
  import type { Database, GameDetail, GameRow } from "../lib/types";

  interface BatchResult {
    gameId: number;
    white: string;
    black: string;
    result: string;
    date: string;
    depth: number;
    plies: number;
    whiteAccuracy: number;
    blackAccuracy: number;
    whiteAcpl: number;
    blackAcpl: number;
    whiteBlunders: number;
    blackBlunders: number;
    createdAt: string;
    error?: string;
  }

  interface StoredBatch {
    queue: number[];
    results: BatchResult[];
  }

  interface Progress {
    gameIndex: number;
    gameTotal: number;
    plyDone: number;
    plyTotal: number;
    liveDepth: number;
  }

  let databases = $state<Database[]>([]);
  let dbId = $state("");
  let white = $state("");
  let black = $state("");
  let event = $state("");
  let result = $state<"" | "whiteWins" | "blackWins" | "draw">("");
  let maxGames = $state(20);
  let depth = $state(10);

  let queue = $state<number[]>([]);
  let results = $state<BatchResult[]>([]);
  let running = $state(false);
  let progress = $state<Progress | null>(null);
  let statusText = $state("");
  let error = $state("");

  const engine = new UciEngine();
  let runId = 0;
  let cancelFlag = $state(false);
  let stopMode: "pause" | "cancel" | null = null;

  function storeKey(db: string): string {
    return `chess.train.batch.v1.${db}`;
  }

  function loadDatabases() {
    return api
      .myDatabases()
      .then((list) => {
        databases = list;
        if (!dbId && list.length > 0) {
          dbId = list[0].id;
          loadStored();
        }
      })
      .catch((e) => {
        error = `Could not load databases: ${e instanceof Error ? e.message : String(e)}`;
      });
  }

  function loadStored() {
    queue = [];
    results = [];
    if (!dbId) return;
    try {
      const raw = localStorage.getItem(storeKey(dbId));
      if (!raw) return;
      const parsed = JSON.parse(raw) as Partial<StoredBatch>;
      if (Array.isArray(parsed.queue)) {
        queue = parsed.queue.filter((id): id is number => typeof id === "number" && Number.isFinite(id));
      }
      if (Array.isArray(parsed.results)) {
        results = parsed.results.filter(
          (r): r is BatchResult => !!r && typeof r === "object" && typeof (r as BatchResult).gameId === "number",
        );
      }
      if (queue.length > 0) {
        statusText = `Saved queue: ${queue.length} game(s) left. Press Resume to continue.`;
      }
    } catch {
      queue = [];
      results = [];
    }
  }

  function persist(nextQueue = queue, nextResults = results) {
    if (!dbId) return;
    try {
      const stored: StoredBatch = { queue: nextQueue, results: nextResults.slice(0, 500) };
      localStorage.setItem(storeKey(dbId), JSON.stringify(stored));
    } catch {
      // Private mode or full storage: progress still shows for this visit.
    }
  }

  function onDbChange() {
    if (running) return;
    statusText = "";
    error = "";
    progress = null;
    loadStored();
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

  async function listGames(): Promise<GameRow[]> {
    const query = {
      white: white.trim() || undefined,
      black: black.trim() || undefined,
      event: event.trim() || undefined,
      result: result || undefined,
      limit: maxGames,
      offset: 0,
      deleted: "hide" as const,
    };
    let answer = await api.databaseGames(dbId, query);
    if (answer.kind === "job") {
      await waitForJob(answer.job);
      answer = await api.databaseGames(dbId, query);
    }
    if (answer.kind !== "ready") throw new Error("The game list is not ready yet.");
    return answer.rows.filter((g) => !g.deleted);
  }

  function nowLabel(): string {
    return new Date().toISOString().slice(0, 16).replace("T", " ");
  }

  function saveResult(res: BatchResult, nextQueue: number[]) {
    const nextResults = [res, ...results.filter((r) => r.gameId !== res.gameId)].slice(0, 500);
    results = nextResults;
    queue = nextQueue;
    persist(nextQueue, nextResults);
  }

  async function start(resume: boolean) {
    if (!dbId || running) return;
    const my = ++runId;
    cancelFlag = false;
    stopMode = null;
    error = "";
    statusText = "";
    progress = null;
    let toRun: number[];
    running = true;
    try {
      if (resume) {
        if (queue.length === 0) {
          statusText = "There is no saved queue to resume.";
          return;
        }
        toRun = [...queue];
      } else {
        statusText = "Loading the game list…";
        const rows = await listGames();
        if (my !== runId) return;
        if (rows.length === 0) throw new Error("No games match these filters.");
        const byId = new Map(results.map((r) => [r.gameId, r]));
        toRun = rows
          .filter((g) => {
            const prev = byId.get(g.id);
            return !prev || prev.depth !== depth || !!prev.error;
          })
          .map((g) => g.id);
        queue = toRun;
        persist(toRun, results);
        if (toRun.length === 0) {
          statusText = `All ${rows.length} matching game(s) are already analyzed at depth ${depth}.`;
          return;
        }
      }
      const total = toRun.length;
      const totalLeft = toRun.length;
      progress = { gameIndex: 0, gameTotal: total, plyDone: 0, plyTotal: 0, liveDepth: 0 };
      let index = 0;
      for (const gameId of toRun) {
        if (cancelFlag || my !== runId) break;
        index++;
        progress = { gameIndex: index, gameTotal: total, plyDone: 0, plyTotal: 0, liveDepth: 0 };
        statusText = `Analyzing game ${index} of ${total}…`;
        let detail: GameDetail;
        try {
          detail = await api.gameDetail(dbId, gameId);
        } catch (e) {
          if (my !== runId) return;
          if (cancelFlag) break;
          const message = e instanceof Error ? e.message : String(e);
          saveResult(
            {
              gameId,
              white: "",
              black: "",
              result: "",
              date: "",
              depth,
              plies: 0,
              whiteAccuracy: 0,
              blackAccuracy: 0,
              whiteAcpl: 0,
              blackAcpl: 0,
              whiteBlunders: 0,
              blackBlunders: 0,
              createdAt: nowLabel(),
              error: message,
            },
            queue.filter((id) => id !== gameId),
          );
          continue;
        }
        if (my !== runId) return;
        if (cancelFlag) break;
        const line = mainLine(detail);
        if (line.length === 0) {
          saveResult(
            {
              gameId,
              white: detail.headers.white,
              black: detail.headers.black,
              result: detail.headers.result,
              date: detail.headers.date,
              depth,
              plies: 0,
              whiteAccuracy: 0,
              blackAccuracy: 0,
              whiteAcpl: 0,
              blackAcpl: 0,
              whiteBlunders: 0,
              blackBlunders: 0,
              createdAt: nowLabel(),
              error: "The game has no moves.",
            },
            queue.filter((id) => id !== gameId),
          );
          continue;
        }
        const infos: AnalyzedMoveInfo[] = line.map((m) => ({
          san: m.san,
          uci: m.uci,
          moveNumber: m.moveNumber,
          white: m.white,
        }));
        const report = await analyzeLine(engine, detail.startFen, infos, depth, {
          isCancelled: () => cancelFlag || my !== runId,
          onProgress: (p) => {
            if (my === runId && !cancelFlag && progress) {
              progress = { ...progress, plyDone: p.done, plyTotal: p.total, liveDepth: p.depth };
            }
          },
        });
        if (my !== runId) return;
        if (cancelFlag || !report) break;
        saveResult(
          {
            gameId,
            white: detail.headers.white,
            black: detail.headers.black,
            result: detail.headers.result,
            date: detail.headers.date,
            depth,
            plies: line.length,
            whiteAccuracy: report.white.accuracy,
            blackAccuracy: report.black.accuracy,
            whiteAcpl: report.white.acpl,
            blackAcpl: report.black.acpl,
            whiteBlunders: report.white.counts.blunder,
            blackBlunders: report.black.counts.blunder,
            createdAt: nowLabel(),
          },
          queue.filter((id) => id !== gameId),
        );
      }
      if (my !== runId) return;
      if (stopMode === "pause") {
        const left = queue.length || totalLeft;
        statusText = left > 0 ? `Paused: ${left} game(s) left. Press Resume to continue.` : "Paused.";
      } else if (stopMode === "cancel") {
        queue = [];
        persist([], results);
        statusText = "Batch analysis cancelled. Results so far are kept.";
      } else if (queue.length > 0) {
        statusText = `Stopped with ${queue.length} game(s) left. Press Resume to continue.`;
      } else {
        statusText = `Batch analysis finished: ${total} game(s) at depth ${depth}.`;
      }
    } catch (e) {
      if (my === runId) {
        error = e instanceof Error ? e.message : String(e);
        statusText = "";
      }
    } finally {
      if (my === runId) {
        running = false;
        progress = null;
      }
    }
  }

  function pause() {
    if (!running || cancelFlag) return;
    stopMode = "pause";
    cancelFlag = true;
    persist();
    statusText = "Pausing…";
    void engine.stop();
  }

  function cancel() {
    if (!running) return;
    stopMode = "cancel";
    cancelFlag = true;
    queue = [];
    persist([], results);
    statusText = "Stopping…";
    void engine.stop();
  }

  function clearResults() {
    if (running) return;
    results = [];
    queue = [];
    persist([], []);
    statusText = "";
    error = "";
  }

  function fmtAcc(n: number): string {
    return `${n.toFixed(1)}%`;
  }

  function fmtAcpl(n: number): string {
    return n.toFixed(0);
  }

  onMount(() => {
    void loadDatabases();
  });

  onDestroy(() => {
    runId++;
    cancelFlag = true;
    void engine.stop();
    engine.destroy();
  });
</script>

<div class="batch-analysis">
  <div class="panel">
    <div class="head">
      <h3>Batch analysis</h3>
      <span class="muted small">ANL-03</span>
    </div>
    <p class="muted small">
      Runs the blunder check on many games from a database with Stockfish 19 in your browser. Progress and results are
      saved in this browser per database, so a paused or interrupted batch can be resumed. Results open the game in
      the viewer.
    </p>
    <div class="form-row">
      <label>
        Database
        <select bind:value={dbId} onchange={onDbChange} disabled={running} aria-label="Batch database">
          {#each databases as d (d.id)}
            <option value={d.id}>{d.name}</option>
          {/each}
        </select>
      </label>
      <label>
        White
        <input bind:value={white} disabled={running} placeholder="Player" aria-label="Batch white filter" />
      </label>
      <label>
        Black
        <input bind:value={black} disabled={running} placeholder="Player" aria-label="Batch black filter" />
      </label>
      <label>
        Event
        <input bind:value={event} disabled={running} placeholder="Event" aria-label="Batch event filter" />
      </label>
      <label>
        Result
        <select bind:value={result} disabled={running} aria-label="Batch result filter">
          <option value="">Any</option>
          <option value="whiteWins">1-0</option>
          <option value="blackWins">0-1</option>
          <option value="draw">1/2-1/2</option>
        </select>
      </label>
      <label>
        Max games
        <select bind:value={maxGames} disabled={running} aria-label="Batch max games">
          {#each [10, 20, 50, 100, 200] as n (n)}
            <option value={n}>{n}</option>
          {/each}
        </select>
      </label>
      <label>
        Depth
        <select bind:value={depth} disabled={running} aria-label="Batch engine depth">
          {#each [6, 8, 10, 12, 14, 16] as d (d)}
            <option value={d}>{d}</option>
          {/each}
        </select>
      </label>
      {#if running}
        <button onclick={pause} disabled={cancelFlag}>Pause</button>
        <button class="danger" onclick={cancel}>Cancel batch</button>
      {:else if queue.length > 0}
        <button class="primary" onclick={() => void start(true)}>Resume ({queue.length})</button>
        <button onclick={() => void start(false)}>Start over</button>
      {:else}
        <button class="primary" onclick={() => void start(false)} disabled={!dbId}>Start batch</button>
      {/if}
    </div>
    {#if running && progress}
      <div class="progress-line small" role="status">
        <progress value={progress.plyDone} max={progress.plyTotal || 1}></progress>
        <span>
          Game {progress.gameIndex} of {progress.gameTotal} · position {progress.plyDone}/{progress.plyTotal}
          {#if progress.liveDepth > 0}· depth {progress.liveDepth}{/if}
        </span>
      </div>
    {:else if statusText}
      <p class="muted small" role="status">{statusText}</p>
    {/if}
    {#if error}<p class="error small" role="alert">{error}</p>{/if}
  </div>

  <div class="panel">
    <div class="head">
      <h3>Results {results.length > 0 ? `(${results.length})` : ""}</h3>
      {#if results.length > 0}
        <button class="small" onclick={clearResults} disabled={running}>Clear results</button>
      {/if}
    </div>
    {#if results.length === 0}
      <p class="muted small">No analyzed games yet for this database.</p>
    {:else}
      <div class="table-wrap">
        <table class="batch-table">
          <thead>
            <tr>
              <th>Game</th>
              <th class="num">White acc</th>
              <th class="num">White ACPL</th>
              <th class="num">White ??</th>
              <th class="num">Black acc</th>
              <th class="num">Black ACPL</th>
              <th class="num">Black ??</th>
              <th class="num">Depth</th>
            </tr>
          </thead>
          <tbody>
            {#each results as r (r.gameId)}
              <tr>
                <td class="wrap">
                  {#if r.error}
                    <span class="badge failed">Game {r.gameId}</span>
                    <span class="error small"> {r.error}</span>
                  {:else}
                    <a href={`#/databases/${dbId}/games/${r.gameId}`}>
                      {r.white} – {r.black}
                    </a>
                    <span class="muted small"> {r.result} · {r.date} · {r.plies} plies</span>
                  {/if}
                </td>
                {#if r.error}
                  <td class="num">—</td>
                  <td class="num">—</td>
                  <td class="num">—</td>
                  <td class="num">—</td>
                  <td class="num">—</td>
                  <td class="num">—</td>
                  <td class="num">{r.depth}</td>
                {:else}
                  <td class="num">{fmtAcc(r.whiteAccuracy)}</td>
                  <td class="num">{fmtAcpl(r.whiteAcpl)}</td>
                  <td class="num">{r.whiteBlunders}</td>
                  <td class="num">{fmtAcc(r.blackAccuracy)}</td>
                  <td class="num">{fmtAcpl(r.blackAcpl)}</td>
                  <td class="num">{r.blackBlunders}</td>
                  <td class="num">{r.depth}</td>
                {/if}
              </tr>
            {/each}
          </tbody>
        </table>
      </div>
    {/if}
  </div>
</div>

<style>
  .head {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: 0.5rem;
  }

  .progress-line {
    display: flex;
    align-items: center;
    gap: 0.6rem;
    margin-top: 0.7rem;
    flex-wrap: wrap;
  }

  .batch-table a {
    color: var(--accent);
    font-weight: 600;
  }
</style>
