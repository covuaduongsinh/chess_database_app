<script lang="ts">
  import BatchAnalysis from "../components/BatchAnalysis.svelte";
  import GuessTrainer from "../components/GuessTrainer.svelte";
  import TacticsTrainer from "../components/TacticsTrainer.svelte";

  type Tab = "guess" | "tactics" | "batch";

  let tab = $state<Tab>("guess");
</script>

<div class="train-page">
  <div class="train-tabs" role="tablist" aria-label="Training">
    <button
      role="tab"
      aria-selected={tab === "guess"}
      class:active={tab === "guess"}
      onclick={() => (tab = "guess")}
    >
      Guess the move
    </button>
    <button
      role="tab"
      aria-selected={tab === "tactics"}
      class:active={tab === "tactics"}
      onclick={() => (tab = "tactics")}
    >
      Tactics trainer
    </button>
    <button
      role="tab"
      aria-selected={tab === "batch"}
      class:active={tab === "batch"}
      onclick={() => (tab = "batch")}
    >
      Batch analysis
    </button>
  </div>

  {#if tab === "guess"}
    <GuessTrainer />
  {:else if tab === "tactics"}
    <TacticsTrainer />
  {:else}
    <BatchAnalysis />
  {/if}
</div>

<style>
  .train-tabs {
    display: flex;
    gap: 0.35rem;
    flex-wrap: wrap;
    margin-bottom: 1rem;
  }

  .train-tabs button.active {
    background: var(--accent);
    border-color: var(--accent);
    color: var(--accent-text);
    font-weight: 600;
  }
</style>
