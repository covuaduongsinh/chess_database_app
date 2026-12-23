<script lang="ts">
  import { untrack } from "svelte";
  import { api, exportUrl, waitForJob } from "../lib/api";
  import { bytes, count, visibilityLabel } from "../lib/format";
  import type { Database } from "../lib/types";
  import GameList from "../components/GameList.svelte";
  import GameViewer from "../components/GameViewer.svelte";

  interface Props {
    dbId: string;
    /** From the hash: open this game, or start a new one. */
    initialGameId?: number | null;
    initialNew?: boolean;
    onBack: () => void;
  }

  let { dbId, initialGameId = null, initialNew = false, onBack }: Props = $props();

  let info = $state<Database | null>(null);
  let infoError = $state("");
  let selectedGameId = $state<number | null>(null);
  let creatingNew = $state(false);
  let fenFilter = $state("");
  let listVersion = $state(0);
  let loadSeq = 0;

  let uploadNotice = $state("");
  let uploadError = $state("");
  let uploading = $state(false);
  let fileInput: HTMLInputElement | undefined = $state();

  const canWrite = $derived(info?.access === "write" || info?.access === "owner");

  async function loadInfo(id: string) {
    const mine = ++loadSeq;
    infoError = "";
    try {
      const d = await api.databaseInfo(id);
      if (mine === loadSeq) info = d;
    } catch (e) {
      if (mine === loadSeq) infoError = e instanceof Error ? e.message : String(e);
    }
  }

  $effect(() => {
    const id = dbId;
    selectedGameId = null;
    creatingNew = false;
    fenFilter = "";
    uploadNotice = "";
    uploadError = "";
    untrack(() => void loadInfo(id));
  });

  // Follow the hash when it selects a game or the new-game editor.
  $effect(() => {
    const id = initialGameId;
    const isNew = initialNew;
    untrack(() => {
      if (isNew) {
        selectedGameId = null;
        creatingNew = true;
      } else if (id !== null) {
        selectedGameId = id;
        creatingNew = false;
      }
    });
  });

  function openGame(id: number) {
    selectedGameId = id;
    creatingNew = false;
    location.hash = `#/databases/${dbId}/games/${id}`;
  }

  function startNew() {
    selectedGameId = null;
    creatingNew = true;
    location.hash = `#/databases/${dbId}/new`;
  }

  function backToList() {
    selectedGameId = null;
    creatingNew = false;
    if (/\/games\/|\/new$/.test(location.hash)) location.hash = `#/databases/${dbId}`;
    listVersion++;
    void loadInfo(dbId);
  }

  function onSaved(id: number) {
    selectedGameId = id;
    creatingNew = false;
    location.hash = `#/databases/${dbId}/games/${id}`;
    listVersion++;
    void loadInfo(dbId);
  }

  function onChanged() {
    listVersion++;
    void loadInfo(dbId);
  }

  function onSearchFen(fen: string) {
    fenFilter = fen;
    selectedGameId = null;
    creatingNew = false;
    if (location.hash !== `#/databases/${dbId}`) location.hash = `#/databases/${dbId}`;
  }

  async function onFilePicked(e: Event) {
    const input = e.currentTarget as HTMLInputElement;
    const file = input.files?.[0];
    input.value = "";
    if (!file) return;
    uploading = true;
    uploadError = "";
    uploadNotice = `Uploading ${file.name}…`;
    try {
      const started = await api.uploadPgn(dbId, file, file.name);
      await waitForJob(started.job, (done, total) => {
        uploadNotice =
          total > 0 ? `Importing ${file.name}… ${count(done)} / ${count(total)}` : `Importing ${file.name}…`;
      });
      uploadNotice = `Imported ${file.name}.`;
      listVersion++;
      await loadInfo(dbId);
    } catch (err) {
      uploadNotice = "";
      uploadError = err instanceof Error ? err.message : String(err);
    } finally {
      uploading = false;
    }
  }
</script>

<div class="db-view">
  <div class="db-bar">
    <button onclick={onBack}>← All databases</button>
    <div class="db-title">
      <strong>{info?.name ?? dbId}</strong>
      {#if info}
        <span class="badge" class:server={info.visibility === "server"}>{visibilityLabel(info.visibility)}</span>
        <span class="muted small">
          {count(info.games)} games · {bytes(info.sizeBytes)} · owned by {info.owner}
        </span>
      {/if}
    </div>
    <div class="db-actions">
      {#if info && canWrite && !selectedGameId && !creatingNew}
        <button class="primary" onclick={startNew}>New game</button>
        <button onclick={() => fileInput?.click()} disabled={uploading} title="Import a PGN file into this database">
          {uploading ? "Importing…" : "Import PGN"}
        </button>
        <input
          type="file"
          accept=".pgn,application/x-chess-pgn,text/plain"
          class="hidden-file"
          bind:this={fileInput}
          onchange={onFilePicked}
          aria-label="Choose a PGN file to import"
        />
      {/if}
      {#if info}<a class="button" href={exportUrl(info.id)} download title="Download all games as PGN">Export PGN</a>{/if}
    </div>
  </div>

  {#if infoError}
    <p class="error" role="alert">{infoError}</p>
  {/if}
  {#if uploadNotice}<p class="success small" role="status">{uploadNotice}</p>{/if}
  {#if uploadError}<p class="error small" role="alert">{uploadError}</p>{/if}

  {#if selectedGameId !== null || creatingNew}
    <GameViewer
      dbId={dbId}
      gameId={creatingNew ? null : selectedGameId}
      access={info?.access ?? "read"}
      idEpoch={info?.idEpoch}
      onBack={backToList}
      onOpenGame={openGame}
      onSearchFen={onSearchFen}
      onSaved={onSaved}
      onChanged={onChanged}
    />
  {:else}
    {#if info?.index && !info.index.upToDate}
      <p class="note small">
        The position index is {info.index.built ? "catching up" : "still being built"} ({count(info.index.covered)} of
        {count(info.games)} games). Position searches (opening tree, searches by FEN) may wait for it.
      </p>
    {/if}
    <GameList {dbId} initialFen={fenFilter} refresh={listVersion} onOpenGame={openGame} />
  {/if}
</div>

<style>
  .db-view {
    display: flex;
    flex-direction: column;
    gap: 0.6rem;
  }

  .db-bar {
    display: flex;
    align-items: center;
    gap: 0.8rem;
    flex-wrap: wrap;
  }

  .db-title {
    display: flex;
    align-items: center;
    gap: 0.45rem;
    flex-wrap: wrap;
    flex: 1;
    min-width: 12rem;
  }

  .db-title strong {
    font-size: 1.05rem;
  }

  .db-actions {
    display: flex;
    gap: 0.4rem;
    flex-wrap: wrap;
    align-items: center;
  }

  .hidden-file {
    display: none;
  }
</style>
