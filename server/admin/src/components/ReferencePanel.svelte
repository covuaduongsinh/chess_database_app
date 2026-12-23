<script lang="ts">
  import { api, waitForJob } from "../lib/api";
  import type { Lines, ReferenceLine, ReferenceMove, ReferenceTree } from "../lib/types";

  interface Props {
    dbId: string;
    /** The position shown on the board. */
    fen: string;
    /** Plays one move from the current position. */
    onPlayUci: (uci: string) => void;
    /** Plays a sequence of moves from the current position. */
    onPlayLine: (ucis: string[]) => void;
    onOpenGame: (id: number) => void;
    /** Repertoire moves keyed `<fen without counters>|<uci>`. */
    repertoire?: Record<string, string[]>;
  }

  let { dbId, fen, onPlayUci, onPlayLine, onOpenGame, repertoire = {} }: Props = $props();

  function fenKey(f: string): string {
    return f.split(" ").slice(0, 4).join(" ");
  }

  function repertoireNames(uci: string | null | undefined): string[] {
    if (!uci) return [];
    return repertoire[`${fenKey(fen)}|${uci.toLowerCase()}`] ?? [];
  }

  let loading = $state(false);
  let error = $state("");
  let tree = $state<ReferenceTree | null>(null);
  let tab = $state<"moves" | "games" | "lines">("moves");

  let lines = $state<Lines | null>(null);
  let linesLoading = $state(false);
  let linesError = $state("");
  let linesNote = $state("");

  let seq = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;

  async function loadTree(position: string) {
    const mine = ++seq;
    loading = true;
    error = "";
    try {
      const t = await api.databaseTree(dbId, position);
      if (mine === seq) tree = t;
    } catch (e) {
      if (mine === seq) {
        error = e instanceof Error ? e.message : String(e);
        tree = null;
      }
    } finally {
      if (mine === seq) loading = false;
    }
  }

  $effect(() => {
    // Re-query when the board position or the database changes (debounced).
    const position = fen;
    const db = dbId;
    void db;
    clearTimeout(timer);
    timer = setTimeout(() => void loadTree(position), 200);
    lines = null;
    linesError = "";
    linesNote = "";
    return () => clearTimeout(timer);
  });

  async function loadLines() {
    if (linesLoading) return;
    const position = fen;
    linesLoading = true;
    linesError = "";
    linesNote = "";
    try {
      let answer = await api.databaseLines(dbId, position);
      if (answer.kind === "job") {
        const job = answer.job;
        linesNote = `Counting the lines of ${answer.games.toLocaleString()} games…`;
        await waitForJob(job, (done, total) => {
          linesNote = `Counting the lines… ${done}/${total}`;
        });
        linesNote = "";
        answer = await api.databaseLines(dbId, position);
      }
      if (answer.kind === "ready" && position === fen) {
        lines = answer.lines;
      }
    } catch (e) {
      linesError = e instanceof Error ? e.message : String(e);
    } finally {
      linesLoading = false;
    }
  }

  function moveRowText(m: ReferenceMove): string {
    return m.row.san ?? "—";
  }

  function lineMoves(line: ReferenceLine) {
    // positions[0] is the position asked for; the rest are its moves.
    return line.positions.slice(1);
  }

  function playLinePrefix(line: ReferenceLine, upto: number) {
    const ucis = lineMoves(line)
      .slice(0, upto + 1)
      .map((p) => p.uci)
      .filter((u): u is string => !!u);
    if (ucis.length > 0) onPlayLine(ucis);
  }
</script>

<div class="panel ref-panel">
  <div class="ref-head">
    <h3>Opening tree</h3>
    <div class="tabs" role="tablist">
      <button class:active={tab === "moves"} onclick={() => (tab = "moves")}>Moves</button>
      <button class:active={tab === "games"} onclick={() => (tab = "games")}>
        Top games {tree ? `(${tree.topGames.length})` : ""}
      </button>
      <button class:active={tab === "lines"} onclick={() => { tab = "lines"; if (!lines && !linesLoading) void loadLines(); }}>
        Lines
      </button>
    </div>
  </div>

  {#if error}<p class="error small" role="alert">{error}</p>{/if}

  {#if tab === "moves"}
    {#if loading && !tree}
      <p class="muted small">Querying the position index…</p>
    {:else if tree}
      {#if tree.opening}
        <p class="small opening"><strong>{tree.opening.eco}</strong> {tree.opening.name}</p>
      {/if}
      <p class="muted small summary">
        {tree.total.games.toLocaleString()} games reached this position
        {#if tree.total.games > 0}
          · score for the side to move {Math.round(tree.total.score * 100)}%
        {/if}
        {#if !tree.indexed}
          · <span class="warn">the position index is still being built</span>
        {/if}
        {#if tree.partial}
          · <span class="warn">partially indexed</span>
        {/if}
      </p>
      {#if tree.beyondIndex}
        <p class="note small">Games may reach this position after move {tree.maxPly}; only positions up to there are searched.</p>
      {/if}
      {#if tree.moves.length === 0}
        <p class="muted small">No games in this database continue from this position.</p>
      {:else}
        <div class="table-wrap">
          <table class="ref-table">
            <thead>
              <tr>
                <th>Move</th>
                <th class="num">Games</th>
                <th class="num">W / D / B</th>
                <th class="num">Score</th>
                <th class="num">Avg Elo</th>
                <th class="num">Last</th>
                <th>Hot / best players</th>
              </tr>
            </thead>
            <tbody>
              {#each tree.moves as m (m.row.uci ?? m.row.san)}
                <tr>
                  <td>
                    <button class="move-link" onclick={() => m.row.uci && onPlayUci(m.row.uci)} disabled={!m.row.uci}>
                      {moveRowText(m)}
                    </button>
                    {#if repertoireNames(m.row.uci).length > 0}
                      <span class="my-move" title={`In your repertoire: ${repertoireNames(m.row.uci).join(", ")}`}>★ mine</span>
                    {/if}
                  </td>
                  <td class="num">{m.row.games.toLocaleString()}</td>
                  <td class="num small muted">
                    {m.row.whiteWins}/{m.row.draws}/{m.row.blackWins}
                  </td>
                  <td class="num">
                    <span class="score-cell">
                      <span class="bar" aria-hidden="true">
                        <span class="bar-white" style:width={`${(m.row.score * 100).toFixed(0)}%`}></span>
                      </span>
                      {Math.round(m.row.score * 100)}%
                    </span>
                  </td>
                  <td class="num">{m.row.avgElo ?? "—"}</td>
                  <td class="num">{m.row.lastYear ?? "—"}</td>
                  <td class="small">
                    {#if m.hot}
                      <span
                        class="badge hot"
                        class:up={m.hot.trend === "up"}
                        class:down={m.hot.trend === "down"}
                        title={`${m.hot.recent} games in recent years`}
                      >
                        {m.hot.trend === "up" ? "↑" : m.hot.trend === "down" ? "↓" : "•"} hot {m.hot.recent}
                      </span>
                    {/if}
                    {#if m.best.length > 0}
                      <span class="muted" title={m.best.map((b) => `${b.name} (${b.elo})`).join(", ")}>
                        {m.best
                          .slice(0, 2)
                          .map((b) => `${b.name} ${b.elo}`)
                          .join(", ")}
                      </span>
                    {/if}
                  </td>
                </tr>
              {/each}
            </tbody>
          </table>
        </div>
      {/if}
    {:else}
      <p class="muted small">No tree data.</p>
    {/if}
  {:else if tab === "games"}
    {#if !tree || tree.topGames.length === 0}
      <p class="muted small">No games reached this position in the database.</p>
    {:else}
      <div class="table-wrap">
        <table class="ref-table">
          <thead>
            <tr>
              <th>White</th>
              <th>Black</th>
              <th>Result</th>
              <th class="num">Year</th>
              <th>Event</th>
            </tr>
          </thead>
          <tbody>
            {#each tree.topGames as g (g.id)}
              <tr>
                <td>
                  <button class="move-link" onclick={() => onOpenGame(g.id)} title="Open this game">
                    {g.white} {#if g.whiteElo}<span class="muted">({g.whiteElo})</span>{/if}
                  </button>
                </td>
                <td>
                  {g.black} {#if g.blackElo}<span class="muted">({g.blackElo})</span>{/if}
                </td>
                <td>{g.result}</td>
                <td class="num">{g.year ?? "—"}</td>
                <td class="small muted">{g.event}</td>
              </tr>
            {/each}
          </tbody>
        </table>
      </div>
    {/if}
  {:else if tab === "lines"}
    {#if linesLoading || linesNote}
      <p class="muted small">{linesNote || "Counting lines…"}</p>
    {:else if linesError}
      <p class="error small" role="alert">{linesError}</p>
      <button onclick={loadLines}>Try again</button>
    {:else if lines}
      <p class="muted small">{lines.games.toLocaleString()} games counted from this position.</p>
      {#if lines.mainLine}
        <div class="line-row main">
          <div class="line-moves">
            <strong>Main line:</strong>
            {#each lineMoves(lines.mainLine) as p, i}
              <button class="ply" onclick={() => playLinePrefix(lines!.mainLine!, i)} title={`Play up to here (${p.fen})`}>
                {#if p.white}{p.moveNumber}.{/if}{p.san}
              </button>
            {/each}
          </div>
          <div class="muted small">
            {lines.mainLine.games.toLocaleString()} games · score {Math.round(lines.mainLine.score * 100)}%
          </div>
        </div>
      {/if}
      {#each lines.lines as line, li (li)}
        <div class="line-row">
          <div class="line-moves">
            {#each lineMoves(line) as p, i}
              <button class="ply" onclick={() => playLinePrefix(line, i)} title={`Play up to here (${p.fen})`}>
                {#if p.white}{p.moveNumber}.{/if}{p.san}
              </button>
            {/each}
          </div>
          <div class="muted small">
            {line.games.toLocaleString()} games · score {Math.round(line.score * 100)}% · W/D/B
            {line.whiteWins}/{line.draws}/{line.blackWins}
          </div>
        </div>
      {/each}
      {#if !lines.mainLine && lines.lines.length === 0}
        <p class="muted small">No line had enough games.</p>
      {/if}
      <button class="small refresh" onclick={loadLines} disabled={linesLoading}>Count again</button>
    {:else}
      <p class="muted small">Not loaded.</p>
    {/if}
  {/if}
</div>

<style>
  .ref-panel {
    margin-bottom: 0;
  }

  .ref-head {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 0.5rem;
    flex-wrap: wrap;
    margin-bottom: 0.4rem;
  }

  .ref-head h3 {
    margin: 0;
  }

  .tabs {
    display: flex;
    gap: 0.25rem;
  }

  .tabs button {
    padding: 0.2rem 0.55rem;
    font-size: 0.82rem;
  }

  .tabs button.active {
    background: var(--accent);
    border-color: var(--accent);
    color: var(--accent-text);
  }

  .opening {
    margin: 0.25rem 0;
  }

  .summary {
    margin: 0.2rem 0 0.5rem;
  }

  .warn {
    color: var(--danger);
  }

  .ref-table {
    font-size: 0.88rem;
  }

  .ref-table th,
  .ref-table td {
    padding: 0.3rem 0.45rem;
  }

  .move-link {
    border: none;
    background: none;
    padding: 0.1rem 0.3rem;
    font-weight: 600;
    color: var(--accent);
    cursor: pointer;
  }

  .move-link:hover:not(:disabled) {
    background: var(--row-hover);
  }

  .score-cell {
    display: inline-flex;
    align-items: center;
    gap: 0.35rem;
  }

  .bar {
    display: inline-block;
    width: 3rem;
    height: 0.5rem;
    background: #222;
    border-radius: 2px;
    overflow: hidden;
    vertical-align: middle;
  }

  .bar-white {
    display: block;
    height: 100%;
    background: #f2f2f2;
  }

  .badge.hot {
    border-color: var(--accent);
    color: var(--accent);
    margin-right: 0.3rem;
  }

  .badge.hot.down {
    border-color: var(--danger);
    color: var(--danger);
  }

  .line-row {
    border-top: 1px solid var(--line);
    padding: 0.35rem 0;
  }

  .line-row.main {
    border-top: none;
  }

  .line-moves {
    display: flex;
    flex-wrap: wrap;
    gap: 0.1rem 0.2rem;
    align-items: baseline;
  }

  .ply {
    border: none;
    background: none;
    padding: 0.05rem 0.25rem;
    font-family: ui-monospace, "SFMono-Regular", Menlo, Consolas, monospace;
    font-size: 0.9rem;
    cursor: pointer;
    border-radius: 3px;
  }

  .ply:hover {
    background: var(--row-hover);
    color: var(--accent);
  }

  .refresh {
    margin-top: 0.5rem;
    font-size: 0.82rem;
  }

  .my-move {
    color: #b8860b;
    font-weight: 700;
    font-size: 0.78rem;
    margin-left: 0.3rem;
    white-space: nowrap;
  }
</style>
