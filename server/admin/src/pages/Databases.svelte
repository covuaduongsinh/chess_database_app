<script lang="ts">
  import { onMount } from "svelte";
  import { api, exportUrl } from "../lib/api";
  import { bytes, count, parseBytes, visibilityLabel, when } from "../lib/format";
  import type { AdminDatabase, Database, Share, ShareAccess, Transfers, Visibility } from "../lib/types";

  interface Props {
    /** Admins see every database's metadata and the quota/delete actions. */
    admin?: boolean;
  }

  let { admin = false }: Props = $props();

  let dbs = $state<Array<AdminDatabase | Database>>([]);
  let transfers = $state<Transfers>({ incoming: [], outgoing: [] });
  let error = $state("");
  let notice = $state("");
  let actionBusy = $state(false);

  let dialog: HTMLDialogElement | undefined = $state();
  let target = $state<AdminDatabase | Database | null>(null);
  let mode = $state<"quota" | "delete" | "create" | "edit" | "shares" | "transfer" | "deleteOwn">("quota");
  let field = $state("");
  let fieldName = $state("");
  let fieldVisibility = $state<Visibility>("private");
  let shareUser = $state("");
  let shareAccess = $state<ShareAccess>("read");
  let sharesList = $state<Share[]>([]);
  let transferTo = $state("");
  let dialogError = $state("");
  let busy = $state(false);

  let total = $derived(dbs.reduce((s, d) => s + d.sizeBytes, 0));
  let colCount = $derived(admin ? 8 : 6);

  async function refresh() {
    try {
      const [list, tr] = await Promise.all([
        admin ? api.allDatabases() : api.myDatabases(),
        api.transfers(),
      ]);
      dbs = list;
      transfers = tr;
      error = "";
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
    }
  }

  function open(d: AdminDatabase | Database, m: "quota" | "delete" | "edit" | "shares" | "transfer" | "deleteOwn") {
    target = d;
    mode = m;
    field = "";
    dialogError = "";
    fieldName = d.name;
    fieldVisibility = d.visibility;
    shareUser = "";
    shareAccess = "read";
    sharesList = [];
    transferTo = "";
    if (m === "quota" && d.quotaBytes !== null) field = bytes(d.quotaBytes);
    dialog?.showModal();
    if (m === "shares") void loadShares(d.id);
  }

  async function loadShares(id: string) {
    try {
      sharesList = await api.shares(id);
    } catch (e) {
      dialogError = e instanceof Error ? e.message : String(e);
    }
  }

  function openCreate() {
    target = null;
    mode = "create";
    fieldName = "";
    fieldVisibility = "private";
    field = "";
    dialogError = "";
    dialog?.showModal();
  }

  async function addShare() {
    const d = target;
    if (!d) return;
    const username = shareUser.trim();
    if (!username) {
      dialogError = "Enter the username to share with.";
      return;
    }
    busy = true;
    dialogError = "";
    try {
      await api.setShare(d.id, username, shareAccess);
      shareUser = "";
      await loadShares(d.id);
      notice = `Shared ${d.name} with ${username} (${shareAccess}).`;
    } catch (e) {
      dialogError = e instanceof Error ? e.message : String(e);
    } finally {
      busy = false;
    }
  }

  async function removeShareEntry(username: string) {
    const d = target;
    if (!d) return;
    busy = true;
    dialogError = "";
    try {
      await api.removeShare(d.id, username);
      await loadShares(d.id);
      notice = `Removed ${username}'s access to ${d.name}.`;
    } catch (e) {
      dialogError = e instanceof Error ? e.message : String(e);
    } finally {
      busy = false;
    }
  }

  async function save(e: SubmitEvent) {
    e.preventDefault();
    if (mode === "shares") return;
    dialogError = "";
    busy = true;
    try {
      if (mode === "create") {
        const name = fieldName.trim();
        if (!name) {
          dialogError = "Give the database a name.";
          return;
        }
        const created = await api.createDatabase(name, fieldVisibility);
        notice = `Created ${created.name}.`;
      } else {
        const d = target;
        if (!d) return;
        if (mode === "quota") {
          const quota = parseBytes(field);
          if (quota === undefined) {
            dialogError = "Write a size such as 500 MB or 2 GB, or leave it empty for none.";
            return;
          }
          await api.setDatabaseQuota(d.id, quota);
          notice = `Set the quota of ${d.name}.`;
        } else if (mode === "edit") {
          const name = fieldName.trim();
          if (!name) {
            dialogError = "Give the database a name.";
            return;
          }
          const updated = await api.updateDatabase(d.id, { name, visibility: fieldVisibility });
          notice = `Updated ${updated.name}.`;
        } else if (mode === "transfer") {
          const to = transferTo.trim();
          if (!to) {
            dialogError = "Enter the username to offer the database to.";
            return;
          }
          await api.offerTransfer(d.id, to);
          notice = `Offered ${d.name} to ${to}.`;
        } else if (mode === "deleteOwn") {
          await api.deleteOwnDatabase(d.id, field);
          notice = `Deleted ${d.name}.`;
        } else {
          await api.deleteDatabase(d.id, field);
          notice = `Deleted ${d.name} (${d.owner}).`;
        }
      }
      dialog?.close();
      await refresh();
    } catch (err) {
      dialogError = err instanceof Error ? err.message : String(err);
    } finally {
      busy = false;
    }
  }

  async function transferAction(action: "accept" | "decline" | "withdraw", id: string) {
    actionBusy = true;
    error = "";
    try {
      if (action === "accept") {
        await api.acceptTransfer(id);
        notice = "Accepted the database transfer.";
      } else if (action === "decline") {
        await api.declineTransfer(id);
        notice = "Declined the database transfer.";
      } else {
        await api.withdrawTransfer(id);
        notice = "Withdrew the transfer offer.";
      }
      await refresh();
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
    } finally {
      actionBusy = false;
    }
  }

  onMount(refresh);
</script>

{#if transfers.incoming.length > 0 || transfers.outgoing.length > 0}
  <section class="panel transfers-panel">
    <h2>Transfers</h2>
    {#if transfers.incoming.length > 0}
      <h3>Offered to you</h3>
      <ul class="transfer-list">
        {#each transfers.incoming as t (t.database)}
          <li>
            <span>
              <strong>{t.name}</strong> from {t.from} · {count(t.games)} games · {bytes(t.sizeBytes)}
            </span>
            <span class="transfer-actions">
              <button class="primary" disabled={actionBusy} onclick={() => void transferAction("accept", t.database)}>Accept</button>
              <button disabled={actionBusy} onclick={() => void transferAction("decline", t.database)}>Decline</button>
            </span>
          </li>
        {/each}
      </ul>
    {/if}
    {#if transfers.outgoing.length > 0}
      <h3>Offers you made</h3>
      <ul class="transfer-list">
        {#each transfers.outgoing as t (t.database)}
          <li>
            <span>
              <strong>{t.name}</strong> to {t.to} · {count(t.games)} games · {bytes(t.sizeBytes)} · waiting
            </span>
            <span class="transfer-actions">
              <button disabled={actionBusy} onclick={() => void transferAction("withdraw", t.database)}>Withdraw</button>
            </span>
          </li>
        {/each}
      </ul>
    {/if}
  </section>
{/if}

<section class="panel">
  <div class="head-row">
    <h2>Databases</h2>
    <button class="primary" onclick={openCreate}>New database</button>
  </div>
  <p class="note">
    Metadata only. Nobody but its owner can read a private database's games, positions or searches, the admin
    included; and only the owner changes who can read it. The files on the server's disk aren't encrypted:
    whoever can read the data folder can read them.
  </p>
  {#if error}<p class="error" role="alert">{error}</p>{/if}
  {#if notice}<p class="success" role="status">{notice}</p>{/if}
  <div class="table-wrap">
    <table>
      <thead>
        <tr>
          <th>Name</th>
          {#if admin}<th>Owner</th>{/if}
          <th>Visibility</th>
          <th class="num">Games</th>
          <th class="num">Size</th>
          {#if admin}<th class="num">Quota</th>{/if}
          <th>Made</th>
          <th></th>
        </tr>
      </thead>
      <tbody>
        {#each dbs as d (d.id)}
          <tr>
            <td class="wrap">
              <a class="db-link" href={`#/databases/${d.id}`}>
                {d.name}
              </a>
              <br /><code class="muted small">{d.id}</code>
            </td>
            {#if admin}<td>{d.owner}</td>{/if}
            <td><span class="badge" class:server={d.visibility === "server"}>{visibilityLabel(d.visibility)}</span></td>
            <td class="num">{count(d.games)}</td>
            <td class="num">{bytes(d.sizeBytes)}</td>
            {#if admin}<td class="num">{d.quotaBytes === null ? "none" : bytes(d.quotaBytes)}</td>{/if}
            <td class="muted small">{when(d.createdAt)}</td>
            <td><div class="actions">
              <a class="button primary" href={`#/databases/${d.id}`} title="View games and board analysis">View Games</a>
              {#if d.access}
                <a class="button" href={exportUrl(d.id)} download title="Download its games as PGN">Export PGN</a>
              {/if}
              {#if d.access === "owner"}
                <button onclick={() => open(d, "edit")}>Edit</button>
                <button onclick={() => open(d, "shares")}>Shares</button>
                <button onclick={() => open(d, "transfer")}>Transfer…</button>
                <button class="danger" onclick={() => open(d, "deleteOwn")}>Delete…</button>
              {/if}
              {#if admin}
                <button onclick={() => open(d, "quota")}>Quota</button>
                <button class="danger" onclick={() => open(d, "delete")}>Admin delete…</button>
              {/if}
            </div></td>
          </tr>
        {:else}
          <tr>
            <td colspan={colCount} class="muted">
              No databases yet. {admin ? "Import one from the server folder, under Import." : "Create one above."}
            </td>
          </tr>
        {/each}
      </tbody>
      {#if dbs.length > 1}
        <tfoot>
          <tr>
            <td colspan={admin ? 4 : 3} class="muted">{dbs.length} databases</td>
            <td class="num">{bytes(total)}</td>
            <td colspan={admin ? 3 : 2}></td>
          </tr>
        </tfoot>
      {/if}
    </table>
  </div>
</section>

<dialog bind:this={dialog}>
  <form onsubmit={save}>
    {#if mode === "create"}
      <h3>New database</h3>
      <label>Name <input bind:value={fieldName} maxlength="80" required /></label>
      <label>
        Who can read it
        <select bind:value={fieldVisibility}>
          <option value="private">Private — only you</option>
          <option value="shared">Shared — signed-in users</option>
          <option value="server">Server-wide — anyone signed in</option>
        </select>
      </label>
    {:else if target && mode === "edit"}
      <h3>Edit {target.name}</h3>
      <label>Name <input bind:value={fieldName} maxlength="80" required /></label>
      <label>
        Visibility
        <select bind:value={fieldVisibility}>
          <option value="private">Private — only you</option>
          <option value="shared">Shared — signed-in users</option>
          <option value="server">Server-wide — anyone signed in</option>
        </select>
      </label>
      <p class="muted small">Sharing with named users works when visibility is Shared or Server-wide.</p>
    {:else if target && mode === "shares"}
      <h3>Shares of {target.name}</h3>
      {#if sharesList.length === 0}
        <p class="muted small">Not shared with anyone yet.</p>
      {:else}
        <ul class="share-list">
          {#each sharesList as s (s.username)}
            <li>
              <span><strong>{s.username}</strong> · {s.access}</span>
              <button type="button" class="small danger" disabled={busy} onclick={() => void removeShareEntry(s.username)}>Remove</button>
            </li>
          {/each}
        </ul>
      {/if}
      <div class="share-add">
        <label>Username <input bind:value={shareUser} placeholder="bob" autocomplete="off" /></label>
        <label>
          Access
          <select bind:value={shareAccess}>
            <option value="read">Read</option>
            <option value="write">Write</option>
          </select>
        </label>
        <button type="button" class="primary" disabled={busy} onclick={() => void addShare()}>Add share</button>
      </div>
    {:else if target && mode === "transfer"}
      <h3>Transfer {target.name}?</h3>
      <p>
        The recipient gets the database and you lose all access. The recipient must accept; it's checked against
        their quota first.
      </p>
      <label>Offer to username <input bind:value={transferTo} placeholder="bob" autocomplete="off" required /></label>
    {:else if target && mode === "quota"}
      <h3>Quota for {target.name}</h3>
      <label>Most this database may take (e.g. 2 GB; empty for none) <input bind:value={field} /></label>
      <p class="muted small">An import stops when it's reached; the games imported so far stay.</p>
    {:else if target && mode === "deleteOwn"}
      <h3>Delete {target.name}?</h3>
      <p>This deletes your database and its {count(target.games)} games for good. It can't be undone.</p>
      <label>Type its name to confirm <input bind:value={field} autocomplete="off" required /></label>
    {:else if target}
      <h3>Delete {target.name}?</h3>
      <p>
        This deletes {target.owner}'s database and its {count(target.games)} games for good. It can't be undone.
      </p>
      <label>Type its name to confirm <input bind:value={field} autocomplete="off" required /></label>
    {/if}
    {#if dialogError}<p class="error small" role="alert">{dialogError}</p>{/if}
    <div class="dialog-buttons">
      {#if mode === "shares"}
        <button type="button" onclick={() => dialog?.close()}>Done</button>
      {:else}
        <button type="button" onclick={() => dialog?.close()}>Cancel</button>
        {#if mode === "create"}
          <button class="primary" type="submit" disabled={busy}>Create</button>
        {:else if mode === "quota"}
          <button class="primary" type="submit" disabled={busy}>Save</button>
        {:else if mode === "edit"}
          <button class="primary" type="submit" disabled={busy}>Save changes</button>
        {:else if mode === "transfer"}
          <button class="primary" type="submit" disabled={busy }>Offer transfer</button>
        {:else if target}
          <button class="danger solid" type="submit" disabled={busy || field.trim() !== target.name}>Delete</button>
        {/if}
      {/if}
    </div>
  </form>
</dialog>

<style>
  .head-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 0.75rem;
    margin-bottom: 0.5rem;
  }

  .head-row h2 {
    margin: 0;
  }

  .db-link {
    font-weight: 600;
    text-decoration: none;
  }

  .transfers-panel {
    margin-bottom: 1rem;
  }

  .transfers-panel h3 {
    margin-top: 0.5rem;
  }

  .transfer-list,
  .share-list {
    list-style: none;
    padding: 0;
    margin: 0 0 0.6rem;
    display: flex;
    flex-direction: column;
    gap: 0.4rem;
  }

  .transfer-list li,
  .share-list li {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 0.6rem;
    flex-wrap: wrap;
    border: 1px solid var(--line);
    border-radius: 6px;
    padding: 0.4rem 0.6rem;
  }

  .transfer-actions {
    display: flex;
    gap: 0.35rem;
  }

  .share-add {
    display: flex;
    gap: 0.5rem;
    align-items: flex-end;
    flex-wrap: wrap;
    margin-top: 0.5rem;
  }
</style>
