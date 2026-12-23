<script lang="ts">
  import { onDestroy } from "svelte";
  import { UciEngine, formatScore, type EngineLine, type EngineSnapshot } from "../lib/engine";
  import { pvToSan } from "../lib/chess";

  interface Props {
    /** The board position to analyze. */
    fen: string;
    /** Play the first move of a line on the board. */
    onPlayUci: (uci: string) => void;
    /** Play a whole line (PV) as a variation on the board (ENG-05). */
    onPlayLine: (ucis: string[]) => void;
    /** The engine's output (null when off or not ready), for the eval bar and arrows. */
    onUpdate: (snapshot: EngineSnapshot | null, sideToMoveWhite: boolean) => void;
  }

  let { fen, onPlayUci, onPlayLine, onUpdate }: Props = $props();

  let enabled = $state(false);
  let depth = $state(16);
  let multiPv = $state(1);
  let loading = $state(false);
  let error = $state("");
  let snapshot = $state<EngineSnapshot | null>(null);
  let analyzedFen = $state("");
  let engineName = $state("Stockfish");
  let searching = $state(false);

  const engine = new UciEngine();
  let running = false;
  let again = false;

  $effect(() => {
    // Re-run when any input changes.
    void fen;
    void depth;
    void multiPv;
    void enabled;
    kick();
  });

  onDestroy(() => {
    void engine.stop();
    engine.destroy();
    onUpdate(null, fen.split(" ")[1] !== "b");
  });

  function kick() {
    if (running) {
      again = true;
      void engine.stop();
    } else {
      void pump();
    }
  }

  function sideOf(position: string): boolean {
    return position.split(" ")[1] !== "b";
  }

  async function pump() {
    running = true;
    try {
      for (;;) {
        again = false;
        if (!enabled) {
          await engine.stop();
          snapshot = null;
          searching = false;
          loading = false;
          analyzedFen = "";
          onUpdate(null, sideOf(fen));
          break;
        }
        const position = fen;
        const sideWhite = sideOf(position);
        error = "";
        if (analyzedFen !== position) {
          analyzedFen = position;
          snapshot = null;
          onUpdate(null, sideWhite);
        }
        if (!snapshot) loading = true;
        searching = true;
        try {
          await engine.start();
          engineName = engine.engineName();
          loading = false;
          const result = await engine.analyze(position, { depth, multiPv }, (s) => {
            if (!again && position === analyzedFen) {
              snapshot = { ...s };
              onUpdate(snapshot, sideWhite);
            }
          });
          if (!again && position === analyzedFen) {
            snapshot = { ...result };
            onUpdate(snapshot, sideWhite);
          }
        } catch (e) {
          error = e instanceof Error ? e.message : String(e);
          snapshot = null;
          onUpdate(null, sideWhite);
        } finally {
          loading = false;
          searching = false;
        }
        if (!again) break;
      }
    } finally {
      running = false;
    }
  }

  function lineText(line: EngineLine): string[] {
    return pvToSan(analyzedFen || fen, line.pv);
  }

  function numbers(): string {
    if (!snapshot) return "";
    const parts: string[] = [];
    if (snapshot.depth > 0) parts.push(`depth ${snapshot.depth}`);
    if (snapshot.nodes > 0) parts.push(`${(snapshot.nodes / 1e6).toFixed(2)}M nodes`);
    if (snapshot.nps > 0) parts.push(`${Math.round(snapshot.nps / 1000)}k nps`);
    return parts.join(" · ");
  }
</script>

<div class="panel engine-panel">
  <div class="engine-head">
    <h3>Engine</h3>
    <label class="inline toggle">
      <input type="checkbox" bind:checked={enabled} />
      Enable {engineName}
    </label>
  </div>

  {#if enabled}
    <div class="engine-settings">
      <label>
        Depth: {depth}
        <input type="range" min="6" max="30" step="1" bind:value={depth} />
      </label>
      <label>
        Lines (MultiPV)
        <select bind:value={multiPv}>
          {#each [1, 2, 3, 4, 5] as n (n)}
            <option value={n}>{n}</option>
          {/each}
        </select>
      </label>
    </div>

    {#if error}
      <p class="error small" role="alert">{error}</p>
    {:else if loading}
      <p class="muted small">Starting the engine (WebAssembly)…</p>
    {:else if searching && !snapshot}
      <p class="muted small">Thinking…</p>
    {:else if snapshot && snapshot.lines.length > 0}
      <p class="muted small engine-stats">
        {numbers()}
        {#if searching}· <span class="thinking">thinking…</span>{/if}
      </p>
      <div class="pv-list">
        {#each snapshot.lines as line (line.multipv)}
          {@const moves = lineText(line)}
          <div class="pv-row">
            <button class="eval-badge" onclick={() => line.pv[0] && onPlayUci(line.pv[0])} title="Play this move">
              {line.score ? formatScore(line.score, (analyzedFen || fen).split(" ")[1] !== "b") : "…"}
            </button>
            <div class="pv-moves">
              {#each moves as san, i (i)}
                <span class:first={i === 0}>{san}</span>
              {/each}
            </div>
            <button
              class="play-line"
              onclick={() => onPlayLine(line.pv)}
              disabled={line.pv.length === 0}
              title="Play this engine line on the board as a variation"
            >
              ▶ line
            </button>
          </div>
        {/each}
      </div>
    {:else}
      <p class="muted small">Waiting for the engine…</p>
    {/if}
  {:else}
    <p class="muted small">
      Stockfish 19 runs in your browser (WebAssembly, one thread). Nothing is computed on the server.
    </p>
  {/if}
</div>

<style>
  .engine-panel {
    margin-bottom: 0;
  }

  .engine-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 0.5rem;
    margin-bottom: 0.4rem;
  }

  .engine-head h3 {
    margin: 0;
  }

  .toggle {
    font-size: 0.88rem;
  }

  .engine-settings {
    display: flex;
    gap: 1rem;
    align-items: flex-end;
    flex-wrap: wrap;
    margin-bottom: 0.5rem;
  }

  .engine-settings input[type="range"] {
    width: 9rem;
    min-height: 0;
    padding: 0;
  }

  .engine-stats {
    margin: 0.2rem 0 0.4rem;
  }

  .thinking {
    color: var(--accent);
  }

  .pv-list {
    display: flex;
    flex-direction: column;
    gap: 0.25rem;
  }

  .pv-row {
    display: flex;
    gap: 0.45rem;
    align-items: baseline;
  }

  .eval-badge {
    min-width: 3.6rem;
    text-align: center;
    font-variant-numeric: tabular-nums;
    font-weight: 600;
    padding: 0.1rem 0.35rem;
    font-size: 0.85rem;
  }

  .pv-moves {
    display: flex;
    flex-wrap: wrap;
    gap: 0.1rem 0.3rem;
    font-family: ui-monospace, "SFMono-Regular", Menlo, Consolas, monospace;
    font-size: 0.85rem;
    line-height: 1.35;
  }

  .pv-moves .first {
    font-weight: 700;
  }

  .play-line {
    flex: none;
    font-size: 0.78rem;
    padding: 0.1rem 0.4rem;
  }
</style>
