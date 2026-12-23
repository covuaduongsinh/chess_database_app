<script lang="ts">
  import { onMount, tick, untrack } from "svelte";
  import { Chess } from "chess.js";
  import { api, ApiError, waitForJob } from "../lib/api";
  import Board from "../lib/Board.svelte";
  import AnalysisPanel from "../components/AnalysisPanel.svelte";
  import EnginePanel from "../components/EnginePanel.svelte";
  import NoveltyPanel from "../components/NoveltyPanel.svelte";
  import ReferencePanel from "../components/ReferencePanel.svelte";
  import RepertoirePanel from "../components/RepertoirePanel.svelte";
  import type { Access, GameDetail, Headers, RepertoireLine } from "../lib/types";
  import type { AnnotationUpdate } from "../lib/analysis";
  import {
    buildTree,
    deleteMoveAt,
    findMoveById,
    isPromotion,
    legalDests,
    mainLinePath,
    nagGlyph,
    parseAnnotations,
    playUci,
    positionOf,
    promoteMoveAt,
    resolve,
    serializePgn,
    START_FEN,
    type MoveNode,
    type PosNode,
  } from "../lib/chess";
  import { formatScore, winChance, type EngineSnapshot } from "../lib/engine";

  interface Props {
    dbId: string;
    /** The game to show; null starts a new game. */
    gameId: number | null;
    access?: Access;
    idEpoch?: number;
    onBack: () => void;
    onOpenGame: (id: number) => void;
    onSearchFen: (fen: string) => void;
    /** A save (or save as new) wrote this game id. */
    onSaved?: (id: number) => void;
    /** The game list or database info should be refreshed. */
    onChanged?: () => void;
  }

  let { dbId, gameId, access = "read", idEpoch, onBack, onOpenGame, onSearchFen, onSaved, onChanged }: Props =
    $props();

  let detail = $state<GameDetail | null>(null);
  let headers = $state<Headers>(blankHeaders());
  let startFen = $state<string | null>(null);
  let fenInput = $state("");
  let rootComment = $state("");
  let tree = $state<PosNode>({ children: [] });
  let path = $state<number[]>([]);
  let loading = $state(true);
  let error = $state("");
  let notice = $state("");
  let orientation = $state<"white" | "black">("white");
  let promo = $state<{ orig: string; dest: string } | null>(null);
  let sync = $state(0);
  let busy = $state(false);
  let progressNote = $state("");
  let dirty = $state(false);
  let engineSnap = $state<EngineSnapshot | null>(null);
  let nextSyntheticId = -1;
  let loadSeq = 0;
  let repertoireLines = $state<RepertoireLine[]>([]);

  // Move editor controls
  let arrowFrom = $state("");
  let arrowTo = $state("");
  let arrowBrush = $state("green");
  let circleSquare = $state("");
  let circleBrush = $state("green");

  const NAGS: { value: number; label: string }[] = [
    { value: 1, label: "!" },
    { value: 2, label: "?" },
    { value: 3, label: "!!" },
    { value: 4, label: "??" },
    { value: 5, label: "!?" },
    { value: 6, label: "?!" },
    { value: 7, label: "□" },
    { value: 10, label: "=" },
    { value: 13, label: "∞" },
    { value: 14, label: "⩲" },
    { value: 15, label: "⩱" },
    { value: 16, label: "±" },
    { value: 17, label: "∓" },
    { value: 18, label: "+−" },
    { value: 19, label: "−+" },
    { value: 20, label: "⨀" },
  ];
  const BRUSHES = ["green", "red", "blue", "yellow"];

  function blankHeaders(): Headers {
    return {
      event: "",
      site: "",
      date: "",
      round: "",
      white: "",
      black: "",
      result: "*",
      whiteElo: null,
      blackElo: null,
      eco: "",
      annotator: "",
      extra: [],
    };
  }

  function copyHeaders(h: Headers): Headers {
    return {
      ...h,
      extra: (h.extra ?? []).map(([k, v]) => [k, v] as [string, string]),
    };
  }

  function blankDetail(): GameDetail {
    return {
      id: 0,
      row: {
        id: 0,
        white: "",
        whiteElo: null,
        black: "",
        blackElo: null,
        result: "*",
        date: "",
        event: "",
        site: "",
        round: "",
        eco: "",
        annotator: "",
        plies: 0,
        deleted: false,
        hasVariations: false,
        hasComments: false,
        hasAnnotations: false,
        hasSetup: false,
        opening: "",
      },
      headers: blankHeaders(),
      startFen: null,
      pgn: "",
      notation: { rootComment: "", moves: [] },
      opening: null,
    };
  }

  const isNew = $derived(gameId === null);
  const canWrite = $derived(access === "write" || access === "owner");

  let resolved = $derived(resolve(tree, path));
  let moves = $derived(resolved.moves);
  let posNode = $derived(resolved.pos);
  let curPath = $derived(resolved.path);
  let selMove = $derived(moves.length ? moves[moves.length - 1] : null);
  let selIsAlt = $derived.by(() => {
    if (!curPath.length) return false;
    const parent = resolve(tree, curPath.slice(0, -1)).pos;
    const id = curPath[curPath.length - 1];
    return parent.children.findIndex((c) => c.id === id) > 0;
  });
  let appliedFen = $derived(startFen || START_FEN);
  let played = $derived(positionOf(moves, appliedFen));
  let pos = $derived(played.position);
  let dests = $derived(pos.gameOver ? new Map<string, string[]>() : legalDests(played.chess));
  let sideWhite = $derived(pos.fen.split(" ")[1] !== "b");
  let engineLine = $derived(engineSnap?.lines[0]);
  let whiteShare = $derived(winChance(engineLine, sideWhite));
  let evalText = $derived(engineLine?.score ? formatScore(engineLine.score, sideWhite) : "—");
  let pgnNow = $derived(serializePgn(headers, startFen, rootComment, tree));
  let mainLineIds = $derived(mainLinePath(tree));
  let mainLineMoves = $derived(resolve(tree, mainLineIds).moves);
  /** Maps `<fen without counters>|<uci>` to the names of repertoire lines holding that move. */
  let repertoireMoves = $derived.by(() => {
    const map: Record<string, string[]> = {};
    for (const line of repertoireLines) {
      const chess = new Chess(line.startFen || START_FEN);
      for (const uci of line.moves) {
        const key = `${fenKey(chess.fen())}|${uci.toLowerCase()}`;
        (map[key] ??= []).push(line.name);
        if (!playUci(chess, uci)) break;
      }
    }
    return map;
  });
  /** Move nodes (any branch) that are in the user's repertoire. */
  let myMoveIds = $derived.by(() => {
    const set = new Set<number>();
    const walk = (node: PosNode, chess: Chess) => {
      for (const child of node.children) {
        const key = `${fenKey(chess.fen())}|${child.uci.toLowerCase()}`;
        if (repertoireMoves[key]) set.add(child.id);
        const next = new Chess(chess.fen());
        if (playUci(next, child.uci)) walk(child.next, next);
      }
    };
    try {
      walk(tree, new Chess(appliedFen));
    } catch {
      // An unreadable start FEN leaves no repertoire highlighting.
    }
    return set;
  });
  let mainLinePly = $derived.by(() => {
    const ml = mainLineIds;
    if (curPath.length <= ml.length && curPath.every((v, i) => v === ml[i])) return curPath.length;
    return -1;
  });

  let shapes = $derived.by(() => {
    const list: Array<{ orig: string; dest?: string; brush?: string }> = [];
    const last = moves[moves.length - 1];
    if (last) {
      for (const s of last.shapes ?? []) {
        list.push(s.dest ? { orig: s.orig, dest: s.dest, brush: s.brush } : { orig: s.orig, brush: s.brush });
      }
      for (const comment of [last.commentBefore, last.commentAfter]) {
        const parsed = parseAnnotations(comment);
        for (const c of parsed.circles) list.push({ orig: c.orig, brush: c.brush });
        for (const a of parsed.arrows) list.push({ orig: a.orig, dest: a.dest, brush: a.brush });
      }
    }
    const best = engineSnap?.lines[0]?.pv[0];
    if (best && best.length >= 4) {
      list.push({ orig: best.slice(0, 2), dest: best.slice(2, 4), brush: "blue" });
    }
    return list;
  });

  function describeError(e: unknown): string {
    if (e instanceof ApiError) {
      if (e.status === 409 && e.code === "staleIds") {
        return "The database was compacted since this page loaded, so game ids changed. Reload the database and try again.";
      }
      if (e.status === 507 || e.code === "quotaExceeded") {
        return "The database is at its storage quota; the save was not made. Ask the owner or admin to raise it.";
      }
      if (e.status === 403) return "You only have read access to this database.";
      return e.message;
    }
    return e instanceof Error ? e.message : String(e);
  }

  function startBlankGame() {
    loadSeq++;
    loading = false;
    error = "";
    notice = "";
    progressNote = "";
    detail = blankDetail();
    headers = blankHeaders();
    startFen = null;
    fenInput = "";
    rootComment = "";
    tree = { children: [] };
    path = [];
    promo = null;
    notice = "";
    engineSnap = null;
    dirty = false;
    orientation = "white";
    nextSyntheticId = -1;
    setTimeout(() => {
      focusField("game-white");
    });
  }

  function focusField(id: string) {
    const el = document.getElementById(id) as HTMLInputElement | null;
    el?.focus();
  }

  async function loadGame(db: string, id: number) {
    const mine = ++loadSeq;
    loading = true;
    error = "";
    detail = null;
    tree = { children: [] };
    path = [];
    promo = null;
    notice = "";
    progressNote = "";
    dirty = false;
    engineSnap = null;
    try {
      const g = await api.gameDetail(db, id);
      if (mine !== loadSeq) return;
      detail = g;
      headers = copyHeaders(g.headers);
      startFen = g.startFen;
      fenInput = g.startFen ?? "";
      rootComment = g.notation.rootComment ?? "";
      nextSyntheticId = -1;
      tree = buildTree(g.notation);
      path = [];
      orientation = "white";
    } catch (e) {
      if (mine === loadSeq) error = describeError(e);
    } finally {
      if (mine === loadSeq) loading = false;
    }
  }

  $effect(() => {
    const db = dbId;
    const id = gameId;
    void db;
    untrack(() => {
      if (id === null) startBlankGame();
      else void loadGame(db, id);
    });
  });

  function normalizeUci(uci: string): string {
    return uci.length > 4 ? uci.slice(0, 4) + uci[4].toLowerCase() : uci;
  }

  /** A FEN's position fields only: board, turn, castling and en passant. */
  function fenKey(fen: string): string {
    return fen.split(" ").slice(0, 4).join(" ");
  }

  /** Plays a UCI move from the board position, as an existing or synthetic variation. */
  function playMoveUci(raw: string) {
    const uci = normalizeUci(raw);
    promo = null;
    const existing = posNode.children.find((c) => c.uci.toLowerCase() === uci);
    if (existing) {
      path = [...curPath, existing.id];
      return;
    }
    const parts = pos.fen.split(" ");
    const white = parts[1] !== "b";
    const moveNumber = Number(parts[5]) || 1;
    const test = new Chess(pos.fen);
    const m = playUci(test, uci);
    if (!m) return;
    const node: MoveNode = {
      id: nextSyntheticId--,
      san: m.san,
      uci,
      moveNumber,
      white,
      nags: [],
      commentBefore: "",
      commentAfter: "",
      clock: null,
      eval: null,
      shapes: [],
      next: { children: [] },
      synthetic: true,
    };
    posNode.children.push(node);
    path = [...curPath, node.id];
    dirty = true;
  }

  function onBoardMove(orig: string, dest: string) {
    if (!detail) return;
    if (isPromotion(played.chess, orig, dest)) {
      promo = { orig, dest };
      return;
    }
    playMoveUci(orig + dest);
  }

  function choosePromotion(piece: string) {
    const p = promo;
    if (!p) return;
    playMoveUci(p.orig + p.dest + piece);
  }

  function cancelPromotion() {
    promo = null;
    sync++;
  }

  function goFirst() {
    path = [];
  }

  function goPrev() {
    if (curPath.length > 0) path = curPath.slice(0, -1);
  }

  function goNext() {
    if (posNode.children.length > 0) path = [...curPath, posNode.children[0].id];
  }

  function goLast() {
    path = mainLinePath(tree);
  }

  function flip() {
    orientation = orientation === "white" ? "black" : "white";
  }

  async function playLine(ucis: string[]) {
    for (const uci of ucis) {
      playMoveUci(uci);
      await tick();
    }
  }

  async function playRepertoire(ucis: string[]) {
    path = [];
    await tick();
    await playLine(ucis);
  }

  function selectMainLinePly(ply: number) {
    const n = Math.max(0, Math.min(mainLineIds.length, ply));
    path = mainLineIds.slice(0, n);
  }

  function playFromHere() {
    try {
      sessionStorage.setItem("chessdb.playFen", pos.fen);
      sessionStorage.setItem("chessdb.playSide", sideWhite ? "white" : "black");
    } catch {
      // Session storage may be unavailable; Play still opens from the standard start.
    }
    location.hash = "#/play";
  }

  function applyAnnotations(updates: AnnotationUpdate[]) {
    let count = 0;
    for (const u of updates) {
      const node = findMoveById(tree, u.id);
      if (!node) continue;
      if (u.eval !== undefined) node.eval = u.eval;
      if (u.nag !== undefined && !node.nags.includes(u.nag)) {
        node.nags = [...node.nags, u.nag].sort((a, b) => a - b);
      }
      if (u.comment !== undefined) {
        const existing = node.commentAfter.trim();
        if (!existing) node.commentAfter = u.comment;
        else if (!existing.includes(u.comment)) node.commentAfter = `${existing} ${u.comment}`;
      }
      count++;
    }
    if (count > 0) {
      dirty = true;
      notice = `Marked ${count} moves with engine annotations (not saved yet).`;
    }
  }

  async function copyText(text: string, what: string) {
    try {
      await navigator.clipboard.writeText(text);
      notice = `Copied ${what}.`;
    } catch {
      notice = `Could not copy ${what} (clipboard unavailable).`;
    }
    setTimeout(() => {
      if (notice.startsWith("Copied")) notice = "";
    }, 2500);
  }

  function safe(s: string) {
    return s.replace(/[^\p{L}\p{N}_-]+/gu, "_").replace(/^_+|_+$/g, "");
  }

  function downloadPgn() {
    if (!detail) return;
    const blob = new Blob([pgnNow], { type: "application/x-chess-pgn" });
    const url = URL.createObjectURL(blob);
    const name = `${safe(headers.white) || "white"}-${safe(headers.black) || "black"}-${gameId ?? "new"}.pgn`;
    const a = document.createElement("a");
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  async function save(asNew: boolean) {
    if (!canWrite) return;
    busy = true;
    error = "";
    notice = "";
    progressNote = "";
    try {
      const pgn = serializePgn(headers, startFen, rootComment, tree);
      let started;
      if (!asNew && !isNew && gameId !== null) {
        started = await api.saveGame(dbId, gameId, pgn, idEpoch);
      } else {
        started = await api.addGames(dbId, pgn, idEpoch);
      }
      progressNote = started.count > 1 ? `Saving ${started.count} games…` : "Saving game…";
      await waitForJob(started.job, (done, total) => {
        if (total > 0) progressNote = `Saving… ${done}/${total}`;
      });
      progressNote = "";
      dirty = false;
      const savedId = started.game;
      await loadGame(dbId, savedId);
      notice = `Saved game #${savedId}.`;
      onChanged?.();
      onSaved?.(savedId);
    } catch (e) {
      error = describeError(e);
    } finally {
      progressNote = "";
      busy = false;
    }
  }

  async function setDeleted(deleted: boolean) {
    if (gameId === null) return;
    busy = true;
    error = "";
    notice = "";
    try {
      const r = await api.markDeleted(dbId, [gameId], deleted, idEpoch);
      if (detail) detail.row = { ...detail.row, deleted };
      notice = deleted ? "Marked this game as deleted." : `Restored this game${r.changed ? "" : " (was already restored)"}.`;
      onChanged?.();
    } catch (e) {
      error = describeError(e);
    } finally {
      busy = false;
    }
  }

  function toggleNag(nag: number) {
    if (!selMove) return;
    const has = selMove.nags.includes(nag);
    selMove.nags = has
      ? selMove.nags.filter((n) => n !== nag)
      : [...selMove.nags, nag].sort((a, b) => a - b);
    dirty = true;
    notice = "";
  }

  function setComment(which: "before" | "after", value: string) {
    if (!selMove) return;
    if (which === "before") selMove.commentBefore = value;
    else selMove.commentAfter = value;
    dirty = true;
  }

  function addArrow() {
    if (!selMove) return;
    const from = arrowFrom.trim().toLowerCase();
    const to = arrowTo.trim().toLowerCase();
    if (!/^[a-h][1-8]$/.test(from) || !/^[a-h][1-8]$/.test(to) || from === to) {
      error = "Arrow squares must be like e2 and e4 (different squares).";
      return;
    }
    const shapes = selMove.shapes ?? [];
    if (shapes.some((s) => s.orig === from && s.dest === to && s.brush === arrowBrush)) return;
    selMove.shapes = [...shapes, { orig: from, dest: to, brush: arrowBrush }];
    arrowFrom = "";
    arrowTo = "";
    error = "";
    dirty = true;
  }

  function addCircle() {
    if (!selMove) return;
    const square = circleSquare.trim().toLowerCase();
    if (!/^[a-h][1-8]$/.test(square)) {
      error = "A highlighted square must be like e4.";
      return;
    }
    const shapes = selMove.shapes ?? [];
    if (shapes.some((s) => s.orig === square && !s.dest && s.brush === circleBrush)) return;
    selMove.shapes = [...shapes, { orig: square, brush: circleBrush }];
    circleSquare = "";
    error = "";
    dirty = true;
  }

  function removeShape(idx: number) {
    if (!selMove) return;
    const shapes = [...(selMove.shapes ?? [])];
    shapes.splice(idx, 1);
    selMove.shapes = shapes;
    dirty = true;
  }

  function deleteSelected() {
    if (!selMove || guardUnsaved()) return;
    const parentPath = curPath.slice(0, -1);
    if (deleteMoveAt(tree, curPath)) {
      path = parentPath;
      dirty = true;
      notice = "Move removed (not saved yet).";
    }
  }

  function promoteSelected() {
    if (!selMove || guardUnsaved()) return;
    if (promoteMoveAt(tree, curPath)) {
      dirty = true;
      notice = "Variation promoted to main line (not saved yet).";
    }
  }

  function guardUnsaved(): boolean {
    if (!dirty) return false;
    return !window.confirm("Discard the unsaved changes to this game?");
  }

  function reload() {
    if (guardUnsaved()) return;
    if (gameId === null) {
      startBlankGame();
      return;
    }
    void loadGame(dbId, gameId);
  }

  function applyFen() {
    const value = fenInput.trim();
    if (value) {
      try {
        new Chess(value);
      } catch {
        error = "That is not a valid FEN.";
        return;
      }
    }
    startFen = value || null;
    error = "";
    dirty = true;
    sync++;
  }

  function useStandardStart() {
    fenInput = "";
    startFen = null;
    error = "";
    dirty = true;
    sync++;
  }

  function markDirty() {
    dirty = true;
    notice = "";
  }

  function setElo(which: "whiteElo" | "blackElo", raw: string) {
    const t = raw.trim();
    if (!t) headers[which] = null;
    else {
      const n = Number(t);
      headers[which] = Number.isFinite(n) && n > 0 ? Math.round(n) : null;
    }
    markDirty();
  }

  function addExtra() {
    headers.extra = [...headers.extra, ["", ""]];
    markDirty();
  }

  function removeExtra(idx: number) {
    headers.extra = headers.extra.filter((_, i) => i !== idx);
    markDirty();
  }

  onMount(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      if (el && ["INPUT", "SELECT", "TEXTAREA"].includes(el.tagName)) return;
      if (!detail) return;
      if (e.key === "ArrowLeft") {
        goPrev();
        e.preventDefault();
      } else if (e.key === "ArrowRight") {
        goNext();
        e.preventDefault();
      } else if (e.key === "Home") {
        goFirst();
        e.preventDefault();
      } else if (e.key === "End") {
        goLast();
        e.preventDefault();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });
</script>

{#snippet moveToken(node: MoveNode, prefix: number[], forceNumber: boolean)}
  {@const active = curPath.length === prefix.length && prefix.every((v, i) => curPath[i] === v)}
  <span class="move-entry" class:synthetic={node.synthetic}>
    {#if node.commentBefore}<span class="comment">{node.commentBefore}</span>{/if}
    <button class="move" class:active onclick={() => (path = prefix)} title={node.uci}>
      {#if node.white}
        <span class="num">{node.moveNumber}.</span>
      {:else if forceNumber}
        <span class="num">{node.moveNumber}...</span>
      {/if}
      {node.san}
      {#each node.nags as nag (nag)}
        {#if nagGlyph(nag)}<span class="nag">{nagGlyph(nag)}</span>{/if}
      {/each}
      {#if myMoveIds.has(node.id)}<span class="my-move" title="In your repertoire">★</span>{/if}
      {#if node.shapes?.length}<span class="shape-dot" title={`${node.shapes.length} arrow(s)/square(s)`}></span>{/if}
    </button>
    {#if node.eval}<span class="eval-tag">{node.eval}</span>{/if}
    {#if node.clock}<span class="clock">{node.clock}</span>{/if}
    {#if node.commentAfter}<span class="comment">{node.commentAfter}</span>{/if}
  </span>
{/snippet}

{#snippet sequence(node: PosNode, prefix: number[], forceNumber: boolean)}
  {#if node.children.length > 0}
    {@const main = node.children[0]}
    {@const np = [...prefix, main.id]}
    {@render moveToken(main, np, forceNumber)}
    {#if node.children.length > 1}
      <span class="variation">
        <span class="paren">(</span>
        {#each node.children.slice(1) as alt (alt.id)}
          {@render branch(alt, prefix)}
        {/each}
        <span class="paren">)</span>
      </span>
    {/if}
    {@render sequence(main.next, np, false)}
  {/if}
{/snippet}

{#snippet branch(node: MoveNode, prefix: number[])}
  {@const np = [...prefix, node.id]}
  {@render moveToken(node, np, true)}
  {@render sequence(node.next, np, false)}
{/snippet}

<div class="viewer">
  <div class="viewer-bar">
    <button onclick={onBack}>← Back to games</button>
    {#if detail}
      <div class="game-title">
        <strong>{headers.white || "?"}</strong>
        <span class="badge result">{headers.result || "*"}</span>
        <strong>{headers.black || "?"}</strong>
        {#if isNew}<span class="badge">new game</span>{/if}
        {#if dirty}<span class="badge unsaved">unsaved changes</span>{/if}
      </div>
    {/if}
  </div>

  {#if error && !detail}
    <div class="panel">
      <p class="error" role="alert">{error}</p>
      <button onclick={onBack}>Back to games</button>
    </div>
  {:else if loading}
    <div class="panel"><p class="muted">Loading game #{gameId}…</p></div>
  {:else if detail}
    {@const topWhite = orientation === "black"}
    {@const turnWhite = pos.fen.split(" ")[1] === "w"}
    {@const top = {
      name: topWhite ? headers.white : headers.black,
      elo: topWhite ? headers.whiteElo : headers.blackElo,
      turn: turnWhite === topWhite,
    }}
    {@const bottom = {
      name: topWhite ? headers.black : headers.white,
      elo: topWhite ? headers.blackElo : headers.whiteElo,
      turn: turnWhite !== topWhite,
    }}
    <div class="game-layout">
      <div class="board-column">
        <div class="player-row" class:to-move={top.turn && !pos.gameOver}>
          <span class="turn-dot" class:on={top.turn && !pos.gameOver}></span>
          <strong>{top.name || (topWhite ? "White" : "Black")}</strong>
          {#if top.elo}<span class="elo">{top.elo}</span>{/if}
        </div>

        <div class="board-stack">
          <Board
            fen={pos.fen}
            {orientation}
            lastMove={pos.lastMove}
            check={pos.check}
            {shapes}
            movableColor={pos.gameOver ? undefined : pos.turn === "w" ? "white" : "black"}
            {dests}
            onMove={onBoardMove}
            {sync}
          />
          {#if promo}
            <div class="promo" role="dialog" aria-label="Choose promotion piece">
              <span class="small muted">Promote to</span>
              {#each ["q", "r", "b", "n"] as piece (piece)}
                <button class="promo-btn" onclick={() => choosePromotion(piece)}>
                  {piece.toUpperCase()}
                </button>
              {/each}
              <button class="small" onclick={cancelPromotion}>Cancel</button>
            </div>
          {/if}
        </div>

        <div class="player-row" class:to-move={bottom.turn && !pos.gameOver}>
          <span class="turn-dot" class:on={bottom.turn && !pos.gameOver}></span>
          <strong>{bottom.name || (topWhite ? "Black" : "White")}</strong>
          {#if bottom.elo}<span class="elo">{bottom.elo}</span>{/if}
        </div>

        <div class="eval-row">
          <div
            class="eval-bar"
            title="Stockfish evaluation from White's side"
            role="img"
            aria-label={`Evaluation: ${evalText}`}
          >
            <div class="eval-white" style:width={`${(whiteShare * 100).toFixed(1)}%`}></div>
          </div>
          <span class="eval-number" title="Engine evaluation">{evalText}</span>
          {#if engineSnap}
            <span class="muted small">depth {engineSnap.depth}</span>
          {/if}
        </div>

        <div class="controls">
          <button onclick={goFirst} title="Start (Home)" aria-label="First move">⏮</button>
          <button onclick={goPrev} title="Previous (←)" aria-label="Previous move" disabled={curPath.length === 0}>◀</button>
          <button onclick={goNext} title="Next (→)" aria-label="Next move" disabled={posNode.children.length === 0}>▶</button>
          <button onclick={goLast} title="End (End)" aria-label="Last move">⏭</button>
          <button onclick={flip} title="Flip board">Flip ↺</button>
        </div>
      </div>

      <div class="details-column">
        <div class="panel head-card">
          <div class="head-top">
            <div class="head-meta muted small">
              {#if detail.opening}
                <strong>{detail.opening.eco}</strong> {detail.opening.name} ·
              {/if}
              {headers.event || "Event"} · {headers.date || "Date"}
              {#if headers.round} · Round {headers.round}{/if}
              {#if headers.site} · {headers.site}{/if}
              {#if headers.eco && !detail.opening} · ECO {headers.eco}{/if}
              {#if headers.annotator} · Annotated by {headers.annotator}{/if}
            </div>
            <span class="badge" class:server={detail.row.eco}>{headers.eco || "Game"}</span>
          </div>
          <div class="head-actions">
            <button onclick={() => void copyText(pos.fen, "FEN")}>Copy FEN</button>
            <button onclick={() => void copyText(pgnNow, "PGN")}>Copy PGN</button>
            <button onclick={downloadPgn}>Download PGN</button>
            <button onclick={playFromHere} title="Play this position against the engine on the Play page">
              Play from here
            </button>
            <button class="primary" onclick={() => onSearchFen(pos.fen)} title="Find all games in this database reaching this position">
              Search this position
            </button>
          </div>
          {#if canWrite}
            <div class="head-actions save-row">
              <button class="primary" onclick={() => void save(false)} disabled={busy || (!dirty && !isNew)}>
                {isNew ? "Create game" : "Save changes"}
              </button>
              {#if !isNew}
                <button onclick={() => void save(true)} disabled={busy} title="Save a copy as a new game">
                  Save as new
                </button>
              {/if}
              {#if !isNew}
                {#if detail.row.deleted}
                  <button onclick={() => void setDeleted(false)} disabled={busy}>Restore game</button>
                {:else}
                  <button class="danger" onclick={() => void setDeleted(true)} disabled={busy}>Delete game</button>
                {/if}
              {/if}
              <button onclick={reload} disabled={busy}>Reload</button>
            </div>
          {:else}
            <p class="muted small">Read-only access: you can analyse with the engine and board, but not save.</p>
          {/if}
          {#if progressNote}<p class="muted small" role="status">{progressNote}</p>{/if}
          {#if notice}<p class="success small" role="status">{notice}</p>{/if}
          {#if error}<p class="error small" role="alert">{error}</p>{/if}
          {#if detail.row.deleted}<p class="note small">This game is marked as deleted.</p>{/if}
        </div>

        <details class="panel edit-card" open={isNew}>
          <summary><h3>Edit game</h3></summary>
          <div class="edit-grid">
            <label>White <input id="game-white" bind:value={headers.white} oninput={markDirty} /></label>
            <label>Black <input bind:value={headers.black} oninput={markDirty} /></label>
            <label>Result
              <select bind:value={headers.result} onchange={markDirty}>
                <option value="*">*</option>
                <option value="1-0">1-0</option>
                <option value="0-1">0-1</option>
                <option value="1/2-1/2">1/2-1/2</option>
              </select>
            </label>
            <label>White Elo
              <input inputmode="numeric" value={headers.whiteElo ?? ""} oninput={(e) => setElo("whiteElo", e.currentTarget.value)} />
            </label>
            <label>Black Elo
              <input inputmode="numeric" value={headers.blackElo ?? ""} oninput={(e) => setElo("blackElo", e.currentTarget.value)} />
            </label>
            <label>Date <input bind:value={headers.date} placeholder="YYYY.MM.DD" oninput={markDirty} /></label>
            <label>Event <input bind:value={headers.event} oninput={markDirty} /></label>
            <label>Site <input bind:value={headers.site} oninput={markDirty} /></label>
            <label>Round <input bind:value={headers.round} oninput={markDirty} /></label>
            <label>ECO <input bind:value={headers.eco} placeholder="A00" oninput={markDirty} /></label>
            <label>Annotator <input bind:value={headers.annotator} oninput={markDirty} /></label>
          </div>

          {#if headers.extra.length > 0}
            <div class="extra-head small muted">Extra tags</div>
            <div class="extra-list">
              {#each headers.extra as pair, i (i)}
                <div class="extra-row">
                  <input placeholder="Tag" bind:value={pair[0]} oninput={markDirty} aria-label={`Extra tag ${i + 1} name`} />
                  <input placeholder="Value" bind:value={pair[1]} oninput={markDirty} aria-label={`Extra tag ${i + 1} value`} />
                  <button class="small" onclick={() => removeExtra(i)} aria-label={`Remove extra tag ${i + 1}`}>✕</button>
                </div>
              {/each}
            </div>
          {/if}
          <button class="small" onclick={addExtra}>Add tag</button>

          <div class="edit-section">
            <h4>Start position</h4>
            <div class="fen-row">
              <input bind:value={fenInput} placeholder="Standard start (or paste a FEN)" aria-label="Start position FEN" />
              <button class="small" onclick={applyFen}>Set</button>
              <button class="small" onclick={useStandardStart}>Standard</button>
            </div>
            {#if startFen}<p class="muted small">Set-up start: <code>{startFen}</code></p>{/if}
          </div>

          <div class="edit-section">
            <h4>Root comment</h4>
            <textarea rows="2" value={rootComment} oninput={(e) => { rootComment = e.currentTarget.value; markDirty(); }} placeholder="Comment before the first move"></textarea>
          </div>
        </details>

        <div class="panel moves-card">
          <div class="moves-head">
            <h3>Moves</h3>
            {#if moves.some((m) => m.synthetic)}
              <span class="badge">{canWrite ? "saved with Save" : "analysis moves"}</span>
            {/if}
          </div>
          {#if rootComment}<p class="comment root-comment">{rootComment}</p>{/if}
          <div class="moves-scroll">
            {#if tree.children.length === 0}
              <p class="muted small">This game has no moves. Play on the board to add them.</p>
            {:else}
              <div class="moves-line">
                {@render sequence(tree, [], false)}
              </div>
            {/if}
          </div>
          <p class="muted small moves-hint">
            Drag pieces on the board to add a variation; use ← / → / Home / End to step through the game. Select a move to annotate it below; click Save changes to keep edits.
          </p>

          {#if selMove}
            <div class="move-editor">
              <div class="move-editor-head">
                <strong>Selected move:</strong> {selMove.moveNumber}{selMove.white ? "." : "..."} {selMove.san}
                {#if selIsAlt}<span class="badge">variation</span>{/if}
              </div>
              {#if selIsAlt}
                <label class="comment-field">Comment before move
                  <textarea rows="2" value={selMove.commentBefore} oninput={(e) => setComment("before", e.currentTarget.value)}></textarea>
                </label>
              {/if}
              <label class="comment-field">Comment after move
                <textarea rows="2" value={selMove.commentAfter} oninput={(e) => setComment("after", e.currentTarget.value)} placeholder="Your comment…"></textarea>
              </label>
              <div class="nag-row">
                <span class="small muted">NAG</span>
                {#each NAGS as n (n.value)}
                  <button
                    class="nag-btn"
                    class:active={selMove.nags.includes(n.value)}
                    onclick={() => toggleNag(n.value)}
                    title={`Toggle NAG $${n.value}`}
                    aria-pressed={selMove.nags.includes(n.value)}
                  >{n.label}</button>
                {/each}
              </div>
              <div class="shapes-edit">
                {#if (selMove.shapes ?? []).length > 0}
                  <ul class="shape-list">
                    {#each selMove.shapes ?? [] as s, i (i)}
                      <li>
                        <span class={`swatch ${s.brush}`}></span>
                        {#if s.dest}arrow {s.orig}→{s.dest}{:else}square {s.orig}{/if} ({s.brush})
                        <button class="link" onclick={() => removeShape(i)} aria-label={`Remove ${s.dest ? "arrow" : "square"} ${s.orig}${s.dest ?? ""}`}>remove</button>
                      </li>
                    {/each}
                  </ul>
                {:else}
                  <p class="muted small">No arrows or highlighted squares on this move.</p>
                {/if}
                <div class="shape-form">
                  <label>Arrow from <input class="square" bind:value={arrowFrom} placeholder="e2" maxlength="2" /></label>
                  <label>to <input class="square" bind:value={arrowTo} placeholder="e4" maxlength="2" /></label>
                  <label>colour
                    <select bind:value={arrowBrush}>
                      {#each BRUSHES as b (b)}<option value={b}>{b}</option>{/each}
                    </select>
                  </label>
                  <button class="small" onclick={addArrow}>Add arrow</button>
                </div>
                <div class="shape-form">
                  <label>Square <input class="square" bind:value={circleSquare} placeholder="e4" maxlength="2" /></label>
                  <label>colour
                    <select bind:value={circleBrush}>
                      {#each BRUSHES as b (b)}<option value={b}>{b}</option>{/each}
                    </select>
                  </label>
                  <button class="small" onclick={addCircle}>Add square</button>
                </div>
              </div>
              <div class="move-actions">
                {#if selIsAlt && canWrite}
                  <button class="small" onclick={promoteSelected}>Promote to main line</button>
                {/if}
                {#if canWrite}
                  <button class="small danger" onclick={deleteSelected}>Delete move</button>
                {/if}
              </div>
            </div>
          {:else}
            <p class="muted small editor-tip">Select a move in the list to edit its comment, NAG or shapes.</p>
          {/if}
        </div>

        <AnalysisPanel
          startFen={appliedFen}
          moves={mainLineMoves}
          currentPly={mainLinePly}
          canAnnotate={canWrite}
          onSelectPly={selectMainLinePly}
          onAnnotate={applyAnnotations}
        />

        <EnginePanel
          fen={pos.fen}
          onPlayUci={playMoveUci}
          onPlayLine={(ucis) => void playLine(ucis)}
          onUpdate={(snap) => (engineSnap = snap)}
        />

        <ReferencePanel
          dbId={dbId}
          fen={pos.fen}
          repertoire={repertoireMoves}
          onPlayUci={playMoveUci}
          onPlayLine={(ucis) => void playLine(ucis)}
          onOpenGame={onOpenGame}
        />

        <RepertoirePanel
          startFen={appliedFen}
          moves={mainLineMoves}
          onChange={(lines) => (repertoireLines = lines)}
          onPlayLine={(ucis) => void playRepertoire(ucis)}
        />

        <NoveltyPanel
          startFen={appliedFen}
          moves={mainLineMoves}
          currentDbId={dbId}
          onSelectPly={selectMainLinePly}
        />
      </div>
    </div>
  {/if}
</div>

<style>
  .viewer {
    display: flex;
    flex-direction: column;
    gap: 0.75rem;
  }

  .viewer-bar {
    display: flex;
    align-items: center;
    gap: 0.9rem;
    flex-wrap: wrap;
  }

  .game-title {
    display: flex;
    align-items: center;
    gap: 0.45rem;
    flex-wrap: wrap;
  }

  .badge.result {
    font-weight: 600;
  }

  .badge.unsaved {
    border-color: var(--danger);
    color: var(--danger);
  }

  .game-layout {
    display: grid;
    grid-template-columns: minmax(300px, 540px) minmax(0, 1fr);
    gap: 1.25rem;
    align-items: start;
  }

  @media (max-width: 900px) {
    .game-layout {
      grid-template-columns: minmax(0, 1fr);
    }
  }

  .board-column {
    display: flex;
    flex-direction: column;
    gap: 0.4rem;
    min-width: 0;
  }

  .board-stack {
    position: relative;
  }

  .player-row {
    display: flex;
    align-items: center;
    gap: 0.4rem;
    padding: 0.25rem 0.55rem;
    border-radius: 6px;
    background: var(--panel);
    border: 1px solid var(--line);
    font-size: 0.95rem;
  }

  .player-row.to-move {
    border-color: var(--accent);
  }

  .turn-dot {
    width: 0.55rem;
    height: 0.55rem;
    border-radius: 50%;
    background: var(--line);
    flex: none;
  }

  .turn-dot.on {
    background: var(--accent);
  }

  .elo {
    color: var(--muted);
    font-size: 0.85em;
  }

  .eval-row {
    display: flex;
    align-items: center;
    gap: 0.5rem;
  }

  .eval-bar {
    flex: 1;
    height: 0.7rem;
    border-radius: 999px;
    overflow: hidden;
    background: #1e1e1e;
    border: 1px solid var(--line);
  }

  .eval-white {
    height: 100%;
    background: #f4f4f4;
    transition: width 160ms ease-out;
  }

  .eval-number {
    font-variant-numeric: tabular-nums;
    font-weight: 700;
    min-width: 3.5rem;
    text-align: right;
  }

  .controls {
    display: flex;
    gap: 0.4rem;
    flex-wrap: wrap;
    justify-content: center;
  }

  .promo {
    position: absolute;
    top: 50%;
    left: 50%;
    transform: translate(-50%, -50%);
    display: flex;
    gap: 0.35rem;
    align-items: center;
    background: var(--panel);
    border: 1px solid var(--line);
    border-radius: 8px;
    padding: 0.5rem 0.65rem;
    box-shadow: 0 4px 16px rgb(0 0 0 / 0.25);
    flex-wrap: wrap;
    z-index: 5;
  }

  .promo-btn {
    font-weight: 700;
    min-width: 2.2rem;
  }

  .details-column {
    display: flex;
    flex-direction: column;
    gap: 0.75rem;
    min-width: 0;
  }

  .details-column > :global(.panel) {
    margin-bottom: 0;
  }

  .head-top {
    display: flex;
    justify-content: space-between;
    align-items: flex-start;
    gap: 0.6rem;
    margin-bottom: 0.5rem;
  }

  .head-meta {
    line-height: 1.4;
  }

  .head-actions {
    display: flex;
    flex-wrap: wrap;
    gap: 0.4rem;
  }

  .save-row {
    margin-top: 0.55rem;
    padding-top: 0.55rem;
    border-top: 1px solid var(--line);
  }

  .edit-card summary {
    cursor: pointer;
    list-style: revert;
  }

  .edit-card summary h3 {
    display: inline;
    margin: 0;
  }

  .edit-grid {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(10rem, 1fr));
    gap: 0.6rem;
    margin: 0.7rem 0;
  }

  .extra-head {
    margin: 0.5rem 0 0.3rem;
  }

  .extra-list {
    display: flex;
    flex-direction: column;
    gap: 0.35rem;
    margin-bottom: 0.4rem;
  }

  .extra-row {
    display: flex;
    gap: 0.35rem;
    align-items: center;
  }

  .extra-row input {
    flex: 1;
  }

  .edit-section {
    margin-top: 0.8rem;
  }

  .edit-section h4 {
    margin: 0 0 0.35rem;
    font-size: 0.85rem;
    color: var(--muted);
  }

  .fen-row {
    display: flex;
    gap: 0.4rem;
    align-items: center;
  }

  .fen-row input {
    flex: 1;
  }

  textarea {
    width: 100%;
    font: inherit;
    color: inherit;
    background: var(--panel);
    border: 1px solid var(--line);
    border-radius: 6px;
    padding: 0.35rem 0.5rem;
    resize: vertical;
  }

  textarea:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 1px;
  }

  .moves-head {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    margin-bottom: 0.35rem;
  }

  .moves-head h3 {
    margin: 0;
  }

  .moves-scroll {
    max-height: 15rem;
    overflow-y: auto;
    padding-right: 0.25rem;
  }

  .moves-line {
    line-height: 1.9;
    font-size: 0.92rem;
  }

  .moves-hint {
    margin: 0.45rem 0 0;
  }

  .move-entry {
    display: inline;
    white-space: normal;
  }

  .move {
    border: none;
    background: none;
    padding: 0.08rem 0.28rem;
    margin: 0 0.05rem;
    font: inherit;
    font-weight: 500;
    border-radius: 4px;
    cursor: pointer;
  }

  .move:hover {
    background: var(--row-hover);
  }

  .move.active {
    background: var(--accent);
    color: var(--accent-text);
  }

  .move-entry.synthetic .move {
    font-style: italic;
    color: var(--accent);
  }

  .move-entry.synthetic .move.active {
    color: var(--accent-text);
  }

  .num {
    color: var(--muted);
    font-family: ui-monospace, "SFMono-Regular", Menlo, Consolas, monospace;
    font-size: 0.85em;
    margin-right: 0.15rem;
  }

  .move.active .num {
    color: inherit;
    opacity: 0.85;
  }

  .nag {
    color: var(--danger);
    font-weight: 700;
    margin-left: 0.1rem;
  }

  .move.active .nag {
    color: inherit;
  }

  .my-move {
    color: #b8860b;
    font-weight: 700;
    margin-left: 0.12rem;
  }

  .shape-dot {
    display: inline-block;
    width: 0.38rem;
    height: 0.38rem;
    border-radius: 50%;
    background: var(--accent);
    margin-left: 0.2rem;
    vertical-align: middle;
  }

  .move.active .shape-dot {
    background: var(--accent-text);
  }

  .eval-tag,
  .clock {
    font-size: 0.75rem;
    color: var(--muted);
    font-variant-numeric: tabular-nums;
    margin-right: 0.15rem;
  }

  .variation {
    color: var(--muted);
    font-size: 0.9em;
  }

  .paren {
    margin: 0 0.1rem;
  }

  .comment {
    color: var(--muted);
    font-style: italic;
    font-size: 0.88em;
    margin: 0 0.15rem;
    white-space: normal;
  }

  .root-comment {
    margin: 0 0 0.35rem;
    font-size: 0.9rem;
  }

  .move-editor {
    margin-top: 0.7rem;
    padding-top: 0.7rem;
    border-top: 1px solid var(--line);
  }

  .move-editor-head {
    margin-bottom: 0.45rem;
  }

  .comment-field {
    margin-bottom: 0.5rem;
  }

  .nag-row {
    display: flex;
    flex-wrap: wrap;
    gap: 0.25rem;
    align-items: center;
    margin-bottom: 0.55rem;
  }

  .nag-btn {
    min-width: 1.9rem;
    padding: 0.12rem 0.3rem;
    font-size: 0.85rem;
  }

  .nag-btn.active {
    background: var(--accent);
    border-color: var(--accent);
    color: var(--accent-text);
  }

  .shape-list {
    margin: 0 0 0.5rem;
    padding-left: 1rem;
    font-size: 0.88rem;
  }

  .shape-list li {
    margin-bottom: 0.2rem;
  }

  .swatch {
    display: inline-block;
    width: 0.7rem;
    height: 0.7rem;
    border-radius: 50%;
    margin-right: 0.25rem;
    border: 1px solid var(--line);
    vertical-align: middle;
  }

  .swatch.green {
    background: #3d9970;
  }

  .swatch.red {
    background: #c0392b;
  }

  .swatch.blue {
    background: #2f6fb0;
  }

  .swatch.yellow {
    background: #d4a017;
  }

  .shape-form {
    display: flex;
    flex-wrap: wrap;
    gap: 0.4rem;
    align-items: flex-end;
    margin-bottom: 0.4rem;
  }

  .shape-form label {
    min-width: 0;
  }

  input.square {
    width: 3.4rem;
  }

  .move-actions {
    display: flex;
    gap: 0.4rem;
    flex-wrap: wrap;
    margin-top: 0.5rem;
  }

  .editor-tip {
    margin: 0.55rem 0 0;
  }
</style>
