<script lang="ts">
  import { onMount } from "svelte";
  import { Chessground } from "@lichess-org/chessground";
  import type { Api } from "@lichess-org/chessground/api";
  import type { Key } from "@lichess-org/chessground/types";
  import type { DrawShape } from "@lichess-org/chessground/draw";

  interface Props {
    fen?: string;
    orientation?: "white" | "black";
    lastMove?: [string, string] | null;
    check?: boolean;
    /** Arrows (`dest` set) or coloured squares. */
    shapes?: Array<{ orig: string; dest?: string; brush?: string }>;
    /** Whose pieces may be moved; omitted means view only. */
    movableColor?: "white" | "black" | "both";
    dests?: Map<string, string[]>;
    /** Bumped by the parent to force the board to re-read `fen`. */
    sync?: number;
    onMove?: (orig: string, dest: string) => void;
  }

  let {
    fen = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
    orientation = "white",
    lastMove = null,
    check = false,
    shapes = [],
    movableColor,
    dests = new Map(),
    sync = 0,
    onMove,
  }: Props = $props();

  let el: HTMLDivElement;
  let cg: Api | undefined = $state();

  onMount(() => {
    cg = Chessground(el, {
      fen,
      orientation,
      coordinates: true,
      animation: { enabled: true, duration: 160 },
      highlight: { lastMove: true, check: true },
      movable: {
        free: false,
        color: movableColor,
        dests: movableColor ? (dests as unknown as Map<Key, Key[]>) : new Map(),
        showDests: true,
        events: {
          after: (orig, dest) => onMove?.(orig, dest),
        },
      },
      drawable: { enabled: true, visible: true },
    });

    const resize = new ResizeObserver(() => cg?.redrawAll());
    resize.observe(el);
    return () => {
      resize.disconnect();
      cg?.destroy();
    };
  });

  $effect(() => {
    if (!cg) return;
    // Read the reactive deps explicitly so every change re-syncs the board.
    const f = fen;
    const o = orientation;
    const lm = lastMove;
    const ch = check;
    void sync;
    cg.set({
      fen: f,
      orientation: o,
      lastMove: lm ? (lm as Key[]) : undefined,
      check: ch,
      turnColor: f.split(" ")[1] === "b" ? "black" : "white",
      movable: {
        free: false,
        color: movableColor,
        dests: movableColor ? (dests as unknown as Map<Key, Key[]>) : new Map(),
        showDests: true,
      },
    });
  });

  $effect(() => {
    if (!cg) return;
    const list: DrawShape[] = shapes.map((s) =>
      s.dest
        ? ({ orig: s.orig as Key, dest: s.dest as Key, brush: s.brush ?? "green" } as DrawShape)
        : ({ orig: s.orig as Key, brush: s.brush ?? "green" } as DrawShape),
    );
    cg.setAutoShapes(list);
  });
</script>

<div class="chessboard-container">
  <div class="chessboard is2d" bind:this={el}></div>
</div>

<style>
  .chessboard-container {
    width: 100%;
    max-width: min(68vh, 560px);
    aspect-ratio: 1 / 1;
    position: relative;
    user-select: none;
    margin: 0 auto;
  }

  .chessboard {
    width: 100%;
    height: 100%;
  }

  :global(.chessboard.cg-wrap cg-board) {
    background-color: #e6e2c8;
    background-image: conic-gradient(
      #6f8f6a 0 90deg,
      #e6e2c8 0 180deg,
      #6f8f6a 0 270deg,
      #e6e2c8 0
    );
    background-size: 25% 25%;
    border-radius: 4px;
    box-shadow: 0 4px 12px rgba(0, 0, 0, 0.15);
  }

  :global(.chessboard.cg-wrap cg-board square.last-move) {
    background-color: rgba(218, 165, 32, 0.45);
  }

  :global(.chessboard.cg-wrap cg-board square.selected) {
    background-color: rgba(20, 130, 80, 0.5);
  }

  :global(.chessboard.cg-wrap cg-board square.move-dest) {
    background: radial-gradient(rgba(20, 40, 30, 0.35) 19%, transparent 20%);
  }

  :global(.chessboard.cg-wrap cg-board square.oc.move-dest) {
    background: radial-gradient(transparent 0%, transparent 78%, rgba(20, 40, 30, 0.3) 80%);
  }

  :global(.chessboard.cg-wrap cg-board square.check) {
    background: radial-gradient(ellipse at center, rgba(220, 30, 20, 0.9) 0%, transparent 70%);
  }

  :global(.chessboard.cg-wrap cg-board square.current-premove) {
    display: none;
  }
</style>
