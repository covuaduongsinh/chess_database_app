<script lang="ts">
  import { untrack } from "svelte";
  import { api, waitForJob, type GamesQuery } from "../lib/api";
  import { count } from "../lib/format";
  import type { GameRow } from "../lib/types";

  interface Props {
    dbId: string;
    onOpenGame: (id: number) => void;
    /** Position filter pushed in by the viewer ("search this position"). */
    initialFen?: string;
    /** Bump to reload the list (after saves, imports or deletes). */
    refresh?: number;
  }

  let { dbId, onOpenGame, initialFen, refresh = 0 }: Props = $props();

  // Filters
  let text = $state("");
  let white = $state("");
  let black = $state("");
  let ignoreColors = $state(false);
  let event = $state("");
  let site = $state("");
  let annotator = $state("");
  let yearFrom = $state("");
  let yearTo = $state("");
  let ecoFrom = $state("");
  let ecoTo = $state("");
  let result = $state<GamesQuery["result"]>("");
  let eloMin = $state("");
  let eloMax = $state("");
  let eloMode = $state<NonNullable<GamesQuery["eloMode"]>>("both");
  let movesMin = $state("");
  let movesMax = $state("");
  let annotatedOnly = $state(false);
  let deleted = $state<NonNullable<GamesQuery["deleted"]>>("");
  let fen = $state("");

  // Ordering and paging
  let sort = $state("");
  let desc = $state(false);
  let offset = $state(0);
  let limit = $state(50);

  // Results
  let rows = $state<GameRow[]>([]);
  let total = $state(0);
  let loading = $state(false);
  let error = $state("");
  let note = $state("");
  let seq = 0;

  function optNum(s: string): number | undefined {
    const t = s.trim();
    if (!t) return undefined;
    const n = Number(t);
    return Number.isFinite(n) ? n : undefined;
  }

  function query(): GamesQuery {
    const q: GamesQuery = {
      offset,
      limit,
      sort: sort || undefined,
      desc: desc || undefined,
      text: text.trim() || undefined,
      white: white.trim() || undefined,
      black: black.trim() || undefined,
      ignoreColors: ignoreColors || undefined,
      event: event.trim() || undefined,
      site: site.trim() || undefined,
      annotator: annotator.trim() || undefined,
      yearFrom: optNum(yearFrom),
      yearTo: optNum(yearTo),
      ecoFrom: ecoFrom.trim().toUpperCase() || undefined,
      ecoTo: ecoTo.trim().toUpperCase() || undefined,
      result: result || undefined,
      eloMin: optNum(eloMin),
      eloMax: optNum(eloMax),
      eloMode,
      movesMin: optNum(movesMin),
      movesMax: optNum(movesMax),
      annotatedOnly: annotatedOnly || undefined,
      deleted: deleted || undefined,
      fen: fen.trim() || undefined,
    };
    return q;
  }

  async function fetchPage() {
    const mine = ++seq;
    loading = true;
    error = "";
    note = "";
    try {
      let res = await api.databaseGames(dbId, query());
      if (mine !== seq) return;
      if (res.kind === "job") {
        note = "Updating the position index for this search…";
        const job = res.job;
        await waitForJob(job, (done, tot) => {
          if (mine === seq) note = `Updating the position index… ${count(done)} / ${count(tot)}`;
        });
        if (mine !== seq) return;
        note = "";
        res = await api.databaseGames(dbId, query());
      }
      if (mine !== seq) return;
      if (res.kind === "ready") {
        rows = res.rows;
        total = res.total;
      }
    } catch (e) {
      if (mine === seq) error = e instanceof Error ? e.message : String(e);
    } finally {
      if (mine === seq) loading = false;
    }
  }

  function search() {
    offset = 0;
    void fetchPage();
  }

  function reset() {
    text = "";
    white = "";
    black = "";
    ignoreColors = false;
    event = "";
    site = "";
    annotator = "";
    yearFrom = "";
    yearTo = "";
    ecoFrom = "";
    ecoTo = "";
    result = "";
    eloMin = "";
    eloMax = "";
    eloMode = "both";
    movesMin = "";
    movesMax = "";
    annotatedOnly = false;
    deleted = "";
    fen = "";
    sort = "";
    desc = false;
    offset = 0;
    void fetchPage();
  }

  function sortBy(key: string) {
    if (sort === key) {
      desc = !desc;
    } else {
      sort = key;
      desc = key === "date" || key === "plies";
    }
    offset = 0;
    void fetchPage();
  }

  function arrow(key: string): string {
    if (sort !== key) return "";
    return desc ? " ▾" : " ▴";
  }

  function go(delta: number) {
    const next = offset + delta;
    if (next < 0) return;
    offset = next;
    void fetchPage();
  }

  function clearFen() {
    fen = "";
    offset = 0;
    void fetchPage();
  }

  $effect(() => {
    // Load on mount and when the database, position or refresh counter changes.
    const id = dbId;
    const init = initialFen ?? "";
    const rev = refresh;
    void rev;
    fen = init;
    offset = 0;
    untrack(() => {
      if (id) void fetchPage();
    });
  });
</script>

<div class="panel filters-panel">
  <div class="quick-row">
    <input
      type="search"
      placeholder="Any player, event, site or annotator…"
      bind:value={text}
      onkeydown={(e) => e.key === "Enter" && search()}
      aria-label="Quick text filter"
    />
    <button class="primary" onclick={search}>Search</button>
    <button onclick={reset}>Reset</button>
  </div>

  <details class="advanced" open={!!fen}>
    <summary>Filters (header criteria, Elo, moves, position)</summary>
    <div class="form-row">
      <label>White <input bind:value={white} onkeydown={(e) => e.key === "Enter" && search()} /></label>
      <label>Black <input bind:value={black} onkeydown={(e) => e.key === "Enter" && search()} /></label>
      <label class="inline check"><input type="checkbox" bind:checked={ignoreColors} /> Ignore colours</label>
      <label>Event <input bind:value={event} /></label>
      <label>Site <input bind:value={site} /></label>
      <label>Annotator <input bind:value={annotator} /></label>
      <label>Year from <input class="tiny" inputmode="numeric" bind:value={yearFrom} /></label>
      <label>Year to <input class="tiny" inputmode="numeric" bind:value={yearTo} /></label>
      <label>ECO from <input class="tiny" bind:value={ecoFrom} placeholder="A00" /></label>
      <label>ECO to <input class="tiny" bind:value={ecoTo} placeholder="E99" /></label>
      <label>
        Result
        <select bind:value={result}>
          <option value="">Any</option>
          <option value="whiteWins">White wins (1-0)</option>
          <option value="blackWins">Black wins (0-1)</option>
          <option value="draw">Draw</option>
          <option value="decisive">Any decisive</option>
        </select>
      </label>
      <label>Elo min <input class="tiny" inputmode="numeric" bind:value={eloMin} /></label>
      <label>Elo max <input class="tiny" inputmode="numeric" bind:value={eloMax} /></label>
      <label>
        Elo applies to
        <select bind:value={eloMode}>
          <option value="both">Both players</option>
          <option value="either">Either player</option>
          <option value="average">Average</option>
        </select>
      </label>
      <label>Moves min <input class="tiny" inputmode="numeric" bind:value={movesMin} /></label>
      <label>Moves max <input class="tiny" inputmode="numeric" bind:value={movesMax} /></label>
      <label>
        Deleted games
        <select bind:value={deleted}>
          <option value="">Hide</option>
          <option value="show">Show with the rest</option>
          <option value="only">Only deleted</option>
        </select>
      </label>
      <label class="inline check"><input type="checkbox" bind:checked={annotatedOnly} /> Annotated only</label>
      <label class="wide">
        Position (FEN)
        <input bind:value={fen} placeholder="rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1" />
      </label>
      <div class="filter-actions">
        <button class="primary" onclick={search}>Apply</button>
        {#if fen}<button onclick={clearFen}>Clear position</button>{/if}
      </div>
    </div>
  </details>

  {#if fen}
    <p class="note small position-note">
      Showing games reaching this position: <code>{fen}</code>
      <button class="link" onclick={clearFen}>clear</button>
    </p>
  {/if}

  {#if error}<p class="error" role="alert">{error}</p>{/if}
  {#if note}<p class="muted small" role="status">{note}</p>{/if}

  <div class="table-wrap list-wrap" class:dim={loading}>
    <table>
      <thead>
        <tr>
          <th class="num"><button class="sort" onclick={() => sortBy("id")}># {arrow("id")}</button></th>
          <th><button class="sort" onclick={() => sortBy("white")}>White {arrow("white")}</button></th>
          <th><button class="sort" onclick={() => sortBy("black")}>Black {arrow("black")}</button></th>
          <th><button class="sort" onclick={() => sortBy("result")}>Result {arrow("result")}</button></th>
          <th><button class="sort" onclick={() => sortBy("eco")}>ECO {arrow("eco")}</button></th>
          <th class="num"><button class="sort" onclick={() => sortBy("plies")}>Moves {arrow("plies")}</button></th>
          <th><button class="sort" onclick={() => sortBy("event")}>Event {arrow("event")}</button></th>
          <th><button class="sort" onclick={() => sortBy("date")}>Date {arrow("date")}</button></th>
        </tr>
      </thead>
      <tbody>
        {#each rows as g (g.id)}
          <tr class="clickable" onclick={() => onOpenGame(g.id)}>
            <td class="num muted small">{g.id}</td>
            <td>
              <span class="player">{g.white || "?"}</span>
              {#if g.whiteElo}<span class="elo">{g.whiteElo}</span>{/if}
            </td>
            <td>
              <span class="player">{g.black || "?"}</span>
              {#if g.blackElo}<span class="elo">{g.blackElo}</span>{/if}
            </td>
            <td><span class="badge result">{g.result || "*"}</span></td>
            <td>
              {#if g.deleted}<span class="badge failed deleted-badge">deleted</span>{/if}
              <code>{g.eco || "—"}</code>
              {#if g.opening}<span class="muted small opening" title={g.opening}>{g.opening}</span>{/if}
            </td>
            <td class="num">{Math.ceil(g.plies / 2)}</td>
            <td class="event-cell">
              <span>{g.event || "—"}</span>
              {#if g.site}<span class="muted small"> · {g.site}</span>{/if}
            </td>
            <td class="muted small">{g.date || "—"}</td>
          </tr>
        {:else}
          <tr>
            <td colspan="8" class="muted">
              {#if loading}Searching…{:else}No games match these criteria.{/if}
            </td>
          </tr>
        {/each}
      </tbody>
    </table>
  </div>

  <div class="pagination">
    <div class="page-controls">
      <button disabled={offset === 0 || loading} onclick={() => go(-limit)}>← Previous</button>
      <button disabled={offset + limit >= total || loading} onclick={() => go(limit)}>Next →</button>
      <label class="inline page-size">
        Per page
        <select
          bind:value={limit}
          onchange={() => {
            offset = 0;
            void fetchPage();
          }}
        >
          {#each [25, 50, 100, 200, 500] as n (n)}
            <option value={n}>{n}</option>
          {/each}
        </select>
      </label>
    </div>
    <span class="muted small">
      {#if total > 0}
        Showing {count(offset + 1)}–{count(Math.min(offset + rows.length, total))} of {count(total)}
      {:else}
        0 games
      {/if}
      {#if loading}· loading…{/if}
    </span>
  </div>
</div>

<style>
  .quick-row {
    display: flex;
    gap: 0.5rem;
    align-items: center;
  }

  .quick-row input {
    flex: 1;
  }

  .advanced {
    margin-top: 0.7rem;
  }

  .advanced summary {
    cursor: pointer;
    color: var(--accent);
    font-size: 0.9rem;
    margin-bottom: 0.5rem;
  }

  .advanced .form-row {
    gap: 0.6rem 0.8rem;
  }

  .advanced label {
    min-width: 7.5rem;
  }

  .advanced input.tiny {
    width: 5.5rem;
  }

  .advanced label.wide {
    flex: 1 1 22rem;
  }

  .advanced label.wide input {
    width: 100%;
  }

  .advanced label.check {
    align-self: flex-end;
    padding-bottom: 0.45rem;
  }

  .filter-actions {
    display: flex;
    gap: 0.4rem;
    align-items: flex-end;
  }

  .position-note {
    margin: 0.6rem 0 0.2rem;
    overflow-wrap: anywhere;
  }

  .list-wrap {
    margin-top: 0.7rem;
    transition: opacity 120ms;
  }

  .list-wrap.dim {
    opacity: 0.55;
  }

  .sort {
    border: none;
    background: none;
    padding: 0;
    font: inherit;
    color: inherit;
    text-transform: inherit;
    letter-spacing: inherit;
    cursor: pointer;
  }

  .sort:hover {
    color: var(--text);
  }

  tr.clickable {
    cursor: pointer;
  }

  .player {
    font-weight: 600;
  }

  .elo {
    color: var(--muted);
    font-size: 0.82em;
    margin-left: 0.25rem;
  }

  .badge.result {
    font-weight: 600;
  }

  .opening {
    margin-left: 0.35rem;
  }

  .event-cell {
    max-width: 18rem;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .pagination {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 0.75rem;
    flex-wrap: wrap;
    margin-top: 0.8rem;
  }

  .page-controls {
    display: flex;
    align-items: center;
    gap: 0.4rem;
    flex-wrap: wrap;
  }

  .page-size {
    margin-left: 0.4rem;
  }
</style>
