<script lang="ts">
  import { onMount } from "svelte";
  import { Chess } from "chess.js";
  import { api } from "../lib/api";
  import { playUci, START_FEN } from "../lib/chess";
  import type { Database, TopGame } from "../lib/types";

  interface Props {
    /** FEN the game starts from. */
    startFen: string;
    /** The main line, in order. */
    moves: { moveNumber: number; white: boolean; san: string; uci: string }[];
    /** The game's own database, kept out of the default choice. */
    currentDbId: string;
    /** Jumps to the position after `ply` moves. */
    onSelectPly: (ply: number) => void;
  }

  let { startFen, moves, currentDbId, onSelectPly }: Props = $props();

  interface NoveltyRow {
    /** Number of moves before this one (1 for the first move). */
    ply: number;
    moveNumber: number;
    white: boolean;
    san: string;
    uci: string;
    gamesAtPosition: number;
    moveGames: number;
    novelty: boolean;
    /** Strongest games reaching the position before the move (for a novelty). */
    predecessors: TopGame[];
  }

  let dbs = $state<Database[]>([]);
  let refId = $state("");
  let checking = $state(false);
  let checked = $state(0);
  let total = $state(0);
  let error = $state("");
  let note = $state("");
  let warnings = $state<string[]>([]);
  let results = $state<NoveltyRow[]>([]);
  let run = 0;

  onMount(async () => {
    try {
      const list = await api.myDatabases();
      dbs = list.filter((d) => d.access !== null);
      const preferred = dbs.find((d) => d.id !== currentDbId) ?? dbs[0];
      if (preferred) refId = preferred.id;
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
    }
  });

  /** The positions before each main-line move. */
  function beforePositions(): string[] {
    const chess = new Chess(startFen || START_FEN);
    const fens: string[] = [];
    for (const m of moves) {
      fens.push(chess.fen());
      if (!playUci(chess, m.uci)) break;
    }
    return fens;
  }

  async function check() {
    if (checking || !refId || moves.length === 0) return;
    const mine = ++run;
    checking = true;
    error = "";
    note = "";
    warnings = [];
    results = [];
    checked = 0;
    const fens = beforePositions();
    total = fens.length;
    const foundWarnings = new Set<string>();
    try {
      for (let i = 0; i < fens.length; i++) {
        if (mine !== run) return;
        const m = moves[i];
        const tree = await api.databaseTree(refId, fens[i]);
        if (mine !== run) return;
        if (!tree.indexed) foundWarnings.add("The reference database's position index is still being built; unwritten moves may look new.");
        if (tree.partial) foundWarnings.add("Some of the reference database's new games couldn't be included (an index update is running).");
        if (tree.beyondIndex) foundWarnings.add(`Games may reach positions past the indexed ${tree.maxPly} plies; those moves can't be checked.`);
        const played = tree.moves.find((x) => (x.row.uci ?? "").toLowerCase() === m.uci.toLowerCase());
        const moveGames = played?.row.games ?? 0;
        const novelty = moveGames === 0;
        const row: NoveltyRow = {
          ply: i + 1,
          moveNumber: m.moveNumber,
          white: m.white,
          san: m.san,
          uci: m.uci,
          gamesAtPosition: tree.total.games,
          moveGames,
          novelty,
          predecessors: novelty ? tree.topGames.slice(0, 5) : [],
        };
        results = [...results, row];
        checked = i + 1;
        warnings = [...foundWarnings];
      }
      if (mine === run) {
        const novel = results.filter((r) => r.novelty);
        note =
          novel.length === 0
            ? `Every main-line move appears in the reference database (${results.length} checked).`
            : `${novel.length} move${novel.length === 1 ? "" : "s"} not found in the reference database; the first is ${novel[0].moveNumber}${novel[0].white ? "." : "..."} ${novel[0].san}.`;
      }
    } catch (e) {
      if (mine === run) error = e instanceof Error ? e.message : String(e);
    } finally {
      if (mine === run) checking = false;
    }
  }

  function cancel() {
    run++;
    checking = false;
    note = `Stopped after ${checked} of ${total} moves.`;
  }

  function moveLabel(r: NoveltyRow): string {
    return `${r.moveNumber}${r.white ? "." : "..."} ${r.san}`;
  }
</script>

<div class="panel novelty-panel">
  <div class="novelty-head">
    <h3>Novelty check</h3>
    <span class="muted small">OPEN-10</span>
  </div>
  <p class="muted small">
    Checks each main-line move against a reference database's position index. A move no reference game
    played at that position is marked as a novelty (<strong>N</strong>), with the games that reached the
    position before it.
  </p>
  <div class="novelty-controls">
    <label>
      Reference database
      <select bind:value={refId} disabled={checking}>
        {#each dbs as d (d.id)}
          <option value={d.id}>{d.name}{d.id === currentDbId ? " (this database)" : ""}</option>
        {/each}
      </select>
    </label>
    {#if checking}
      <button onclick={cancel}>Cancel</button>
    {:else}
      <button class="primary" onclick={check} disabled={!refId || moves.length === 0}>
        Check main line
      </button>
    {/if}
  </div>
  {#if dbs.length === 0 && !error}
    <p class="muted small">No database you can read is available as a reference.</p>
  {/if}
  {#if checking}
    <p class="muted small" role="status">Checking move {Math.min(checked + 1, total)} of {total}…</p>
  {/if}
  {#if error}<p class="error small" role="alert">{error}</p>{/if}
  {#if note}<p class="small" role="status">{note}</p>{/if}
  {#each warnings as w (w)}
    <p class="note small">{w}</p>
  {/each}

  {#if results.length > 0}
    <ol class="novelty-list">
      {#each results as r (r.ply)}
        <li class:novel={r.novelty}>
          <div class="novelty-row">
            <button
              class="move-link"
              onclick={() => onSelectPly(r.ply)}
              title="Go to the position after this move">{moveLabel(r)}</button
            >
            {#if r.novelty}
              <span class="novelty-badge" title="Not played in the reference database">N</span>
              <span class="small">
                {#if r.gamesAtPosition === 0}
                  no reference game reached this position
                {:else}
                  new move ({r.gamesAtPosition.toLocaleString()} games reached the position)
                {/if}
              </span>
            {:else}
              <span class="muted small">{r.moveGames.toLocaleString()} reference games</span>
            {/if}
          </div>
          {#if r.novelty && r.predecessors.length > 0}
            <ul class="predecessors">
              {#each r.predecessors as g (g.id)}
                <li class="small">
                  {g.white}{#if g.whiteElo} ({g.whiteElo}){/if} –
                  {g.black}{#if g.blackElo} ({g.blackElo}){/if},
                  {g.result}{#if g.year}, {g.year}{/if}
                  <span class="muted">#{g.id}</span>
                </li>
              {/each}
            </ul>
          {/if}
        </li>
      {/each}
    </ol>
  {/if}
</div>

<style>
  .novelty-head {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: 0.5rem;
  }

  .novelty-controls {
    display: flex;
    flex-wrap: wrap;
    align-items: flex-end;
    gap: 0.6rem;
    margin: 0.5rem 0;
  }

  .novelty-controls label {
    display: flex;
    flex-direction: column;
    gap: 0.2rem;
    font-size: 0.85rem;
    flex: 1 1 12rem;
  }

  .novelty-list {
    list-style: none;
    padding: 0;
    margin: 0.5rem 0 0;
    display: flex;
    flex-direction: column;
    gap: 0.4rem;
  }

  .novelty-list > li {
    border-top: 1px solid var(--line);
    padding-top: 0.35rem;
  }

  .novelty-row {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 0.45rem;
  }

  .move-link {
    font-weight: 600;
    background: none;
    border: none;
    padding: 0;
    color: var(--accent);
    cursor: pointer;
    text-decoration: underline;
  }

  .novelty-badge {
    display: inline-block;
    min-width: 1.3rem;
    text-align: center;
    font-weight: 700;
    border-radius: 4px;
    padding: 0.05rem 0.3rem;
    background: var(--accent);
    color: var(--accent-text);
  }

  .predecessors {
    margin: 0.25rem 0 0 1rem;
    padding: 0;
    list-style: disc;
  }

</style>
