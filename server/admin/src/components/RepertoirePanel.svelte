<script lang="ts">
  import { onMount } from "svelte";
  import { api } from "../lib/api";
  import { START_FEN } from "../lib/chess";
  import type { RepertoireColor, RepertoireLine } from "../lib/types";

  interface Props {
    /** The FEN the game starts from. */
    startFen: string;
    /** The main line (at least one move to save). */
    moves: { uci: string }[];
    /** Tells the viewer which moves are in the repertoire (for highlighting). */
    onChange: (lines: RepertoireLine[]) => void;
    /** Replays a line from the start of the board. */
    onPlayLine: (moves: string[]) => void;
  }

  let { startFen, moves, onChange, onPlayLine }: Props = $props();

  let lines = $state<RepertoireLine[]>([]);
  let name = $state("");
  let color = $state<RepertoireColor>("white");
  let loading = $state(true);
  let saving = $state(false);
  let error = $state("");
  let note = $state("");

  onMount(async () => {
    color = (startFen || START_FEN).split(" ")[1] === "b" ? "black" : "white";
    try {
      lines = await api.repertoireLines();
      onChange(lines);
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
    } finally {
      loading = false;
    }
  });

  async function saveLine() {
    error = "";
    note = "";
    if (moves.length === 0) {
      error = "This game has no moves to save.";
      return;
    }
    saving = true;
    try {
      const created = await api.saveRepertoireLine({
        name,
        color,
        startFen: startFen && startFen !== START_FEN ? startFen : null,
        moves: moves.map((m) => m.uci.toLowerCase()),
      });
      lines = [...lines, created];
      onChange(lines);
      name = "";
      note = `Saved "${created.name}" to your repertoire.`;
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
    } finally {
      saving = false;
    }
  }

  async function removeLine(line: RepertoireLine) {
    error = "";
    note = "";
    try {
      await api.deleteRepertoireLine(line.id);
      lines = lines.filter((l) => l.id !== line.id);
      onChange(lines);
      note = `Deleted "${line.name}".`;
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
    }
  }

  function playable(line: RepertoireLine): boolean {
    return (line.startFen ?? START_FEN) === (startFen || START_FEN);
  }
</script>

<div class="panel repertoire-panel">
  <div class="rep-head">
    <h3>My repertoire</h3>
    <span class="muted small">OPEN-05</span>
  </div>
  <p class="muted small">
    Save this game's main line as yours for one colour. Saved lines highlight their moves in the
    notation and in the opening tree (with a star), and can be replayed on the board.
  </p>
  <div class="rep-form">
    <label>
      Line name
      <input
        type="text"
        placeholder="e.g. Italian Game"
        aria-label="Repertoire line name"
        bind:value={name}
        onkeydown={(e) => e.key === "Enter" && saveLine()}
      />
    </label>
    <label>
      For
      <select bind:value={color} aria-label="Repertoire colour">
        <option value="white">White</option>
        <option value="black">Black</option>
      </select>
    </label>
    <button class="primary" onclick={saveLine} disabled={saving || moves.length === 0}>
      Save main line
    </button>
  </div>
  {#if error}<p class="error small" role="alert">{error}</p>{/if}
  {#if note}<p class="muted small" role="status">{note}</p>{/if}

  {#if loading}
    <p class="muted small">Loading your repertoire…</p>
  {:else if lines.length === 0}
    <p class="muted small">Your repertoire is empty. Save a line above to start building it.</p>
  {:else}
    <ul class="rep-list">
      {#each lines as line (line.id)}
        <li class="rep-item">
          <span class="rep-color {line.color}">{line.color === "white" ? "W" : "B"}</span>
          <span class="rep-name">{line.name}</span>
          <span class="muted small">
            {line.moves.length} move{line.moves.length === 1 ? "" : "s"}{#if line.startFen}
              · custom FEN{/if}
          </span>
          <span class="rep-actions">
            <button
              onclick={() => onPlayLine(line.moves)}
              disabled={!playable(line)}
              title={playable(line) ? "Replay this line on the board" : "This line starts from another position"}
            >Play</button>
            <button
              onclick={() => removeLine(line)}
              aria-label={`Delete repertoire line ${line.name}`}>Delete</button>
          </span>
        </li>
      {/each}
    </ul>
  {/if}
</div>

<style>
  .rep-head {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
  }

  .rep-form {
    display: flex;
    flex-wrap: wrap;
    align-items: flex-end;
    gap: 0.5rem;
    margin: 0.5rem 0;
  }

  .rep-form label {
    display: flex;
    flex-direction: column;
    gap: 0.2rem;
    font-size: 0.85rem;
  }

  .rep-list {
    list-style: none;
    padding: 0;
    margin: 0.45rem 0 0;
    display: flex;
    flex-direction: column;
    gap: 0.3rem;
  }

  .rep-item {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.4rem 0.55rem;
    border-top: 1px solid var(--line);
    padding-top: 0.3rem;
  }

  .rep-name {
    font-weight: 600;
  }

  .rep-color {
    display: inline-block;
    width: 1.25rem;
    height: 1.25rem;
    line-height: 1.25rem;
    text-align: center;
    border-radius: 3px;
    font-size: 0.75rem;
    font-weight: 700;
  }

  .rep-color.white {
    background: #f4f4f2;
    color: #111;
    border: 1px solid #999;
  }

  .rep-color.black {
    background: #24272a;
    color: #fff;
    border: 1px solid #111;
  }

  .rep-actions {
    display: inline-flex;
    gap: 0.35rem;
    margin-left: auto;
  }
</style>
