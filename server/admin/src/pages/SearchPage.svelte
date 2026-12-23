<script lang="ts">
  import { onMount } from "svelte";
  import { api, waitForJob, type GamesQuery } from "../lib/api";
  import { count } from "../lib/format";
  import type { Database, SavedSearch, SearchAnswer, SearchPage } from "../lib/types";

  let dbs = $state<Database[]>([]);
  let chosen = $state<string[]>([]);
  let all = $state(false);

  // Filters (the games route's query).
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
  let fen = $state("");
  let deleted = $state<NonNullable<GamesQuery["deleted"]>>("");
  let sort = $state("");
  let desc = $state(false);
  let limit = $state(50);
  let offset = $state(0);

  let loading = $state(false);
  let note = $state("");
  let error = $state("");
  let page = $state<SearchPage | null>(null);

  // Saved searches (SRCH-12).
  let saved = $state<SavedSearch[]>([]);
  let saveName = $state("");
  let saving = $state(false);
  let savedError = $state("");
  let savedNote = $state("");

  let seq = 0;

  function optNum(s: string): number | undefined {
    const t = s.trim();
    if (!t) return undefined;
    const n = Number(t);
    return Number.isFinite(n) ? n : undefined;
  }

  /** The criteria and order, without the database scope or paging. */
  function criteria(): GamesQuery {
    return {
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
  }

  function query(): GamesQuery & { db?: string[]; all?: boolean } {
    const q: GamesQuery & { db?: string[]; all?: boolean } = { ...criteria(), offset, limit };
    if (all) q.all = true;
    else q.db = chosen;
    return q;
  }

  function canSearch(): boolean {
    return all || chosen.length > 0;
  }

  async function fetchPage() {
    if (!canSearch()) {
      page = null;
      error = "";
      note = "";
      return;
    }
    const mine = ++seq;
    loading = true;
    error = "";
    note = "";
    try {
      let res: SearchAnswer = await api.search(query());
      if (mine !== seq) return;
      if (res.kind === "job") {
        note = "Updating a database's position index for this search…";
        await waitForJob(res.job, (done, tot) => {
          if (mine === seq) {
            note =
              tot > 0
                ? `Updating the position index… ${count(done)} / ${count(tot)}`
                : "Updating the position index…";
          }
        });
        if (mine !== seq) return;
        note = "";
        res = await api.search(query());
      }
      if (mine !== seq) return;
      if (res.kind === "ready") page = res;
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
    fen = "";
    deleted = "";
    sort = "";
    desc = false;
    offset = 0;
    void fetchPage();
  }

  function sortBy(key: string) {
    if (sort === key) desc = !desc;
    else {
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

  function toggleDb(id: string) {
    chosen = chosen.includes(id) ? chosen.filter((x) => x !== id) : [...chosen, id];
  }

  function openRow(db: string, id: number) {
    location.hash = `#/databases/${db}/games/${id}`;
  }

  function toggleAll() {
    all = !all;
    if (all) chosen = [];
  }

  function numText(n: number | null | undefined): string {
    return n === null || n === undefined ? "" : String(n);
  }

  async function loadSaved() {
    try {
      saved = await api.savedSearches();
    } catch (e) {
      savedError = e instanceof Error ? e.message : String(e);
    }
  }

  async function saveCurrent() {
    savedError = "";
    savedNote = "";
    const name = saveName.trim();
    if (!name) {
      savedError = "Give this search a name.";
      return;
    }
    if (!canSearch()) {
      savedError = "Choose at least one database (or all) before saving.";
      return;
    }
    saving = true;
    try {
      const created = await api.saveSearch(name, {
        query: criteria(),
        databases: all ? [] : [...chosen],
        all,
      });
      saveName = "";
      saved = [...saved, created].sort(
        (a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }) || a.id - b.id,
      );
      savedNote = `Saved "${created.name}".`;
    } catch (e) {
      savedError = e instanceof Error ? e.message : String(e);
    } finally {
      saving = false;
    }
  }

  function applySaved(s: SavedSearch) {
    savedError = "";
    savedNote = "";
    const q = s.query.query;
    text = q.text ?? "";
    white = q.white ?? "";
    black = q.black ?? "";
    ignoreColors = q.ignoreColors ?? false;
    event = q.event ?? "";
    site = q.site ?? "";
    annotator = q.annotator ?? "";
    yearFrom = numText(q.yearFrom);
    yearTo = numText(q.yearTo);
    ecoFrom = q.ecoFrom ?? "";
    ecoTo = q.ecoTo ?? "";
    result = q.result ?? "";
    eloMin = numText(q.eloMin);
    eloMax = numText(q.eloMax);
    eloMode = q.eloMode === "either" || q.eloMode === "average" ? q.eloMode : "both";
    movesMin = numText(q.movesMin);
    movesMax = numText(q.movesMax);
    annotatedOnly = q.annotatedOnly ?? false;
    fen = q.fen ?? "";
    deleted = q.deleted === "show" || q.deleted === "only" ? q.deleted : "";
    sort = q.sort ?? "";
    desc = q.desc ?? false;
    offset = 0;
    if (s.query.all) {
      all = true;
      chosen = [];
    } else {
      all = false;
      const readable = new Set(dbs.map((d) => d.id));
      chosen = s.query.databases.filter((id) => readable.has(id));
      if (chosen.length !== s.query.databases.length) {
        savedNote =
          chosen.length > 0
            ? "Some databases in this saved search are no longer available to you; searching the rest."
            : "None of this saved search's databases are available to you any more.";
      }
    }
    void fetchPage();
  }

  async function removeSaved(s: SavedSearch) {
    savedError = "";
    savedNote = "";
    try {
      await api.deleteSavedSearch(s.id);
      saved = saved.filter((x) => x.id !== s.id);
      savedNote = `Deleted "${s.name}".`;
    } catch (e) {
      savedError = e instanceof Error ? e.message : String(e);
    }
  }

  function scopeLabel(s: SavedSearch): string {
    if (s.query.all) return "all readable databases";
    return `${s.query.databases.length} database${s.query.databases.length === 1 ? "" : "s"}`;
  }

  onMount(async () => {
    void loadSaved();
    try {
      const list = await api.myDatabases();
      dbs = list.filter((d) => d.access !== null);
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
    }
  });

  let rows = $derived(page?.rows ?? []);
  let total = $derived(page?.total ?? 0);
  let pageDbs = $derived(page?.databases ?? []);
</script>

<div class="panel filters-panel">
  <h2>Search across databases</h2>
  <p class="muted small">
    Search the games of one or more databases together: the criteria are the game list's, and the result is one
    merged list in the chosen order.
  </p>

  <div class="db-picker">
    <label class="inline check"><input type="checkbox" checked={all} onchange={toggleAll} /> All my readable databases</label>
    {#if !all}
      <div class="db-checks">
        {#each dbs as d (d.id)}
          <label class="inline check">
            <input type="checkbox" checked={chosen.includes(d.id)} onchange={() => toggleDb(d.id)} />
            {d.name} <span class="muted small">({count(d.games)} games{d.access === "owner" ? "" : ` · ${d.access}`})</span>
          </label>
        {:else}
          <span class="muted small">No databases you can read yet.</span>
        {/each}
      </div>
    {/if}
  </div>

  <div class="quick-row">
    <input
      type="search"
      placeholder="Any player, event, site or annotator…"
      bind:value={text}
      onkeydown={(e) => e.key === "Enter" && search()}
      aria-label="Quick text filter"
    />
    <button class="primary" onclick={search} disabled={!canSearch() || loading}>Search</button>
    <button onclick={reset} disabled={loading}>Reset</button>
  </div>
  {#if !canSearch()}
    <p class="muted small">Choose at least one database above (or tick "All my readable databases").</p>
  {/if}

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
        <button class="primary" onclick={search} disabled={!canSearch() || loading}>Apply</button>
      </div>
    </div>
  </details>

  <div class="saved-panel">
    <h3>Saved searches</h3>
    <div class="quick-row">
      <input
        type="text"
        placeholder="Name this search"
        aria-label="Name for this search"
        bind:value={saveName}
        onkeydown={(e) => e.key === "Enter" && saveCurrent()}
      />
      <button onclick={saveCurrent} disabled={saving || !canSearch()}>Save search</button>
    </div>
    {#if savedError}<p class="error" role="alert">{savedError}</p>{/if}
    {#if savedNote}<p class="muted small" role="status">{savedNote}</p>{/if}
    {#if saved.length > 0}
      <ul class="saved-list">
        {#each saved as s (s.id)}
          <li class="saved-item">
            <span class="saved-name">{s.name}</span>
            <span class="muted small">({scopeLabel(s)})</span>
            <span class="saved-actions">
              <button
                onclick={() => applySaved(s)}
                disabled={loading}
                aria-label={`Apply saved search ${s.name}`}>Apply</button
              >
              <button
                onclick={() => removeSaved(s)}
                aria-label={`Delete saved search ${s.name}`}>Delete</button
              >
            </span>
          </li>
        {/each}
      </ul>
    {:else}
      <p class="muted small">No saved searches yet. Set the databases and criteria above, then save them under a name.</p>
    {/if}
  </div>

  {#if error}<p class="error" role="alert">{error}</p>{/if}
  {#if note}<p class="muted small" role="status">{note}</p>{/if}

  {#if page && pageDbs.length > 0}
    <p class="muted small db-totals">
      {#each pageDbs as d (d.id)}
        <span class="db-total">{d.name}: {count(d.total)}</span>
      {/each}
    </p>
  {/if}

  <div class="table-wrap list-wrap" class:dim={loading}>
    <table>
      <thead>
        <tr>
          <th>Database</th>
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
        {#each rows as hit (hit.database + ":" + hit.row.id)}
          {@const g = hit.row}
          <tr class="clickable" onclick={() => openRow(hit.database, g.id)} title={`Open game #${g.id} in ${hit.databaseName}`}>
            <td class="db-cell">
              <span class="db-name">{hit.databaseName}</span>
              <code class="muted small">{hit.database}</code>
            </td>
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
            <td colspan="9" class="muted">
              {#if loading}Searching…{:else if !canSearch()}Choose the databases to search.{:else}No games match these criteria.{/if}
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
        Showing {count(offset + 1)}–{count(Math.min(offset + rows.length, total))} of {count(total)} across all
        selected databases
      {:else}
        0 games
      {/if}
      {#if loading}· loading…{/if}
    </span>
  </div>
</div>

<style>
  h2 {
    margin: 0 0 0.3rem;
  }

  .db-picker {
    margin: 0.7rem 0;
    padding: 0.55rem 0.7rem;
    border: 1px solid var(--line);
    border-radius: 8px;
  }

  .db-checks {
    display: flex;
    flex-wrap: wrap;
    gap: 0.35rem 1rem;
    margin-top: 0.45rem;
  }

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

  .saved-panel {
    margin-top: 0.8rem;
    padding: 0.6rem 0.7rem;
    border: 1px solid var(--line);
    border-radius: 8px;
  }

  .saved-panel h3 {
    margin: 0 0 0.4rem;
    font-size: 0.95rem;
  }

  .saved-list {
    list-style: none;
    padding: 0;
    margin: 0.5rem 0 0;
    display: flex;
    flex-direction: column;
    gap: 0.35rem;
  }

  .saved-item {
    display: flex;
    flex-wrap: wrap;
    gap: 0.4rem 0.6rem;
    align-items: center;
  }

  .saved-name {
    font-weight: 600;
  }

  .saved-actions {
    display: inline-flex;
    gap: 0.35rem;
    margin-left: auto;
  }

  .db-totals {
    display: flex;
    flex-wrap: wrap;
    gap: 0.35rem 0.9rem;
    margin: 0.6rem 0 0.2rem;
  }

  .db-total {
    white-space: nowrap;
  }

  .db-cell {
    max-width: 13rem;
  }

  .db-name {
    font-weight: 600;
    display: inline-block;
    margin-right: 0.3rem;
  }

  .event-cell {
    max-width: 16rem;
  }

  .clickable {
    cursor: pointer;
  }
</style>
