/* Non-modal floating scratchpad whiteboard and written arithmetic freeboard for #kazohe-app. */
import { KZUI } from "./10-view.ts";
import {
  $,
  announce,
  app,
  button,
  dialog,
  el,
  text,
  uiGrade,
} from "./11-app-helpers.ts";
import type { Question, RunState, ScreenName } from "../types/contracts.d.ts";

export interface ScratchpadContext {
  readonly screen: ScreenName;
  readonly run: RunState | null;
}

export interface ScratchpadApi {
  readonly isOpen: () => boolean;
  readonly toggle: () => void;
  readonly close: () => void;
  readonly sync: (context: ScratchpadContext) => void;
  readonly reposition: () => void;
}

type DrawTool = "pen" | "eraser";
type PenColorId = "black" | "red" | "blue";

interface StrokePoint {
  readonly x: number;
  readonly y: number;
}

interface DrawStroke {
  readonly tool: DrawTool;
  readonly color: string;
  readonly width: number;
  readonly points: StrokePoint[];
}

interface BoxRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

interface ColorSpec {
  readonly id: PenColorId;
  readonly label: string;
  readonly ariaLabel: string;
  readonly hex: string;
}

const PEN_WIDTH = 3;
const ERASER_WIDTH = 20;
const MAX_UNDO = 60;
const RESIZE_STEP = 24;

const COLOR_SPECS: readonly ColorSpec[] = [
  { id: "black", label: "黒", ariaLabel: "ペンの色：黒", hex: "#1e293b" },
  { id: "red", label: "赤", ariaLabel: "ペンの色：赤", hex: "#c82828" },
  { id: "blue", label: "青", ariaLabel: "ペンの色：青", hex: "#1557b0" },
];

const PEN_ICON_PATH =
  "M3 17l3.2-.8L15.6 6.8a1.6 1.6 0 0 0 0-2.3l-.1-.1a1.6 1.6 0 0 0-2.3 0L3.8 13.8 3 17z M11.5 6l2.5 2.5";
const ERASER_ICON_PATH =
  "M3 16h14 M6 14l7.5-7.5a1.8 1.8 0 0 1 2.5 0l1.5 1.5a1.8 1.8 0 0 1 0 2.5L11.5 16H7.5L5.5 14z M10 10l3.5 3.5";

function makeSvgIcon(pathD: string): SVGSVGElement {
  const svgNs = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(svgNs, "svg");
  svg.setAttribute("viewBox", "0 0 20 20");
  svg.setAttribute("width", "16");
  svg.setAttribute("height", "16");
  svg.setAttribute("class", "scratchpad-icon");
  svg.setAttribute("aria-hidden", "true");
  const p = document.createElementNS(svgNs, "path");
  p.setAttribute("d", pathD);
  p.setAttribute("fill", "none");
  p.setAttribute("stroke", "currentColor");
  p.setAttribute("stroke-width", "1.8");
  p.setAttribute("stroke-linecap", "round");
  p.setAttribute("stroke-linejoin", "round");
  svg.append(p);
  return svg;
}

function clampValue(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(value, max));
}

function overlapArea(
  a: { left: number; top: number; right: number; bottom: number },
  b: { left: number; top: number; right: number; bottom: number } | null,
): number {
  if (!b) return 0;
  const xOverlap = Math.max(
    0,
    Math.min(a.right, b.right) - Math.max(a.left, b.left),
  );
  const yOverlap = Math.max(
    0,
    Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top),
  );
  return xOverlap * yOverlap;
}

function viewportBounds(): { vw: number; vh: number; margin: number } {
  const vp = window.visualViewport;
  const vw = Math.max(240, Math.round(vp?.width || window.innerWidth));
  const vh = Math.max(200, Math.round(vp?.height || window.innerHeight));
  const margin = vw >= 760 ? 12 : 8;
  return { vw, vh, margin };
}

function clampBox(box: BoxRect): BoxRect {
  const { vw, vh, margin } = viewportBounds();
  const maxW = Math.max(220, vw - margin * 2);
  const maxH = Math.max(180, vh - margin * 2);
  const minW = Math.min(280, maxW);
  const minH = Math.min(220, maxH);
  const w = clampValue(Math.round(box.w), minW, maxW);
  const h = clampValue(Math.round(box.h), minH, maxH);
  const x = clampValue(
    Math.round(box.x),
    margin,
    Math.max(margin, vw - w - margin),
  );
  const y = clampValue(
    Math.round(box.y),
    margin,
    Math.max(margin, vh - h - margin),
  );
  return { x, y, w, h };
}

function colorHex(id: PenColorId): string {
  return COLOR_SPECS.find((c) => c.id === id)?.hex ?? COLOR_SPECS[0].hex;
}

function drawStroke(ctx: CanvasRenderingContext2D, stroke: DrawStroke): void {
  const pts = stroke.points;
  if (!pts.length) return;
  ctx.save();
  ctx.globalCompositeOperation =
    stroke.tool === "eraser" ? "destination-out" : "source-over";
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.lineWidth = stroke.width;
  ctx.strokeStyle = stroke.color;
  ctx.fillStyle = stroke.color;
  if (pts.length === 1) {
    ctx.beginPath();
    ctx.arc(pts[0].x, pts[0].y, stroke.width / 2, 0, Math.PI * 2);
    ctx.fill();
  } else {
    ctx.beginPath();
    ctx.moveTo(pts[0].x, pts[0].y);
    if (pts.length === 2) {
      ctx.lineTo(pts[1].x, pts[1].y);
    } else {
      for (let i = 1; i < pts.length - 1; i++) {
        const mx = (pts[i].x + pts[i + 1].x) / 2;
        const my = (pts[i].y + pts[i + 1].y) / 2;
        ctx.quadraticCurveTo(pts[i].x, pts[i].y, mx, my);
      }
      const last = pts[pts.length - 1];
      ctx.lineTo(last.x, last.y);
    }
    ctx.stroke();
  }
  ctx.restore();
}

export const scratchpad: ScratchpadApi = (() => {
  const root = $("#scratchpad-root");

  let open = false;
  let temporarilyHidden = false;
  let expanded = false;
  let hasPlaced = false;
  let userPositioned = false;
  let tool: DrawTool = "pen";
  let penColor: PenColorId = "black";
  let strokes: DrawStroke[] = [];
  let undoStack: DrawStroke[][] = [];
  let currentRunId: string | null = null;
  let currentQuestionId: string | null = null;
  let currentQuestion: Question | null = null;
  let renderedQuestionId: string | null = null;
  let renderedGrade = -1;
  let rect: BoxRect = { x: 16, y: 16, w: 460, h: 380 };
  let savedNormalRect: BoxRect | null = null;

  let panelEl: HTMLElement | null = null;
  let headerEl: HTMLDivElement | null = null;
  let titleEl: HTMLElement | null = null;
  let expandBtn: HTMLButtonElement | null = null;
  let closeBtn: HTMLButtonElement | null = null;
  let toolbarEl: HTMLDivElement | null = null;
  let penBtn: HTMLButtonElement | null = null;
  let penLabelEl: HTMLSpanElement | null = null;
  let colorsGroupEl: HTMLDivElement | null = null;
  const colorBtns = new Map<PenColorId, HTMLButtonElement>();
  const colorLabelEls = new Map<PenColorId, HTMLSpanElement>();
  let eraserBtn: HTMLButtonElement | null = null;
  let eraserLabelEl: HTMLSpanElement | null = null;
  let undoBtn: HTMLButtonElement | null = null;
  let clearBtn: HTMLButtonElement | null = null;
  let stageEl: HTMLDivElement | null = null;
  let bgEl: HTMLDivElement | null = null;
  let canvasEl: HTMLCanvasElement | null = null;
  let resizeBtn: HTMLButtonElement | null = null;

  let drawPointerId: number | null = null;
  let activeStroke: DrawStroke | null = null;
  let dragState: {
    pointerId: number;
    startX: number;
    startY: number;
    origX: number;
    origY: number;
  } | null = null;
  let resizeState: {
    pointerId: number;
    startX: number;
    startY: number;
    origW: number;
    origH: number;
  } | null = null;
  let lastDrawEvent: Event | null = null;
  let pendingSyncFrame = 0;
  let canvasDpr = 1;

  function syncToggleButton(): void {
    const toggleBtn = app.querySelector('[data-testid="scratchpad-toggle"]');
    if (toggleBtn instanceof HTMLButtonElement) {
      toggleBtn.setAttribute("aria-pressed", String(open));
    }
  }

  function computeDefaultRect(q: Question | null): BoxRect {
    const { vw, vh, margin } = viewportBounds();
    const isWritten = Boolean(q?.written);
    const w =
      vw >= 900
        ? Math.min(512, vw - margin * 2)
        : vw >= 640
          ? Math.min(448, vw - margin * 2)
          : Math.min(358, vw - margin * 2);
    const h =
      vw >= 900
        ? Math.min(isWritten ? 388 : 326, vh - margin * 2)
        : vw >= 640
          ? Math.min(isWritten ? 376 : 326, Math.round(vh * 0.44))
          : Math.min(isWritten ? 316 : 264, Math.round(vh * 0.48));

    const answerRect =
      app.querySelector('[data-testid="answer"]')?.getBoundingClientRect() ??
      null;
    const submitRect =
      app.querySelector('[data-testid="submit"]')?.getBoundingClientRect() ??
      null;
    const problemRect =
      (
        app.querySelector('[data-testid="problem"] > .math-text') ||
        app.querySelector('[data-testid="problem"]')
      )?.getBoundingClientRect() ?? null;
    const keypadRect =
      app.querySelector(".keypad-panel")?.getBoundingClientRect() ?? null;

    const rawCandidates: readonly [number, number][] = [
      [
        answerRect ? Math.max(margin, answerRect.left - 40) : margin,
        answerRect ? answerRect.bottom + 12 : vh - h - margin,
      ],
      [margin, margin],
      [margin, answerRect ? answerRect.top - h - 12 : margin],
      [margin, vh - h - margin],
      [vw - w - margin, vh - h - margin],
      [vw - w - margin, margin],
    ];

    let best: BoxRect = clampBox({ x: margin, y: margin, w, h });
    let bestScore = Number.POSITIVE_INFINITY;
    for (const [cx, cy] of rawCandidates) {
      const candidate = clampBox({ x: cx, y: cy, w, h });
      const box = {
        left: candidate.x,
        top: candidate.y,
        right: candidate.x + candidate.w,
        bottom: candidate.y + candidate.h,
      };
      const score =
        overlapArea(box, answerRect) * 10 +
        overlapArea(box, submitRect) * 5 +
        overlapArea(box, problemRect) * 2 +
        overlapArea(box, keypadRect);
      if (score < bestScore) {
        bestScore = score;
        best = candidate;
      }
    }
    return best;
  }

  function applyBoxStyles(): void {
    if (!panelEl) return;
    rect = clampBox(rect);
    panelEl.style.left = `${rect.x}px`;
    panelEl.style.top = `${rect.y}px`;
    panelEl.style.width = `${rect.w}px`;
    panelEl.style.height = `${rect.h}px`;
    panelEl.setAttribute("data-scratchpad-expanded", String(expanded));
  }

  function syncCanvasSize(): boolean {
    if (!canvasEl || !stageEl || !panelEl?.isConnected) return false;
    const bounds = stageEl.getBoundingClientRect();
    const cssW = Math.max(1, Math.round(bounds.width));
    const cssH = Math.max(1, Math.round(bounds.height));
    const dpr = Math.max(1, Math.min(window.devicePixelRatio || 1, 3));
    const backingW = Math.round(cssW * dpr);
    const backingH = Math.round(cssH * dpr);
    canvasDpr = dpr;
    if (canvasEl.width !== backingW || canvasEl.height !== backingH) {
      canvasEl.width = backingW;
      canvasEl.height = backingH;
      return true;
    }
    return false;
  }

  function redraw(): void {
    if (!canvasEl || !panelEl?.isConnected) return;
    const ctx = canvasEl.getContext("2d");
    if (!ctx) return;
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvasEl.width, canvasEl.height);
    ctx.scale(canvasDpr, canvasDpr);
    for (const stroke of strokes) {
      drawStroke(ctx, stroke);
    }
    ctx.restore();
  }

  function scheduleCanvasSync(): void {
    if (pendingSyncFrame) window.cancelAnimationFrame(pendingSyncFrame);
    pendingSyncFrame = window.requestAnimationFrame(() => {
      pendingSyncFrame = 0;
      if (open && !temporarilyHidden && panelEl?.isConnected) {
        if (syncCanvasSize()) {
          redraw();
        }
      }
    });
  }

  function updateControls(): void {
    const grade = uiGrade();
    const r = (value: string): string => KZUI.readable(value, grade);

    if (penBtn) {
      penBtn.setAttribute("aria-pressed", String(tool === "pen"));
    }
    if (eraserBtn) {
      eraserBtn.setAttribute("aria-pressed", String(tool === "eraser"));
    }
    for (const spec of COLOR_SPECS) {
      const btn = colorBtns.get(spec.id);
      if (btn) {
        btn.setAttribute(
          "aria-pressed",
          String(tool === "pen" && penColor === spec.id),
        );
      }
    }
    if (undoBtn) {
      undoBtn.disabled = undoStack.length === 0;
    }
    if (clearBtn) {
      clearBtn.disabled = strokes.length === 0;
    }
    if (expandBtn) {
      expandBtn.setAttribute("aria-pressed", String(expanded));
      expandBtn.textContent = r(expanded ? "ふつう" : "広く");
      expandBtn.setAttribute(
        "aria-label",
        r(
          expanded
            ? "計算ゾーンの大きさをふつうに戻す"
            : "計算ゾーンを広くする",
        ),
      );
    }
    if (panelEl) {
      panelEl.setAttribute(
        "data-scratchpad-mode",
        currentQuestion?.written ? "written" : "blank",
      );
      panelEl.setAttribute("data-scratchpad-expanded", String(expanded));
    }
    if (canvasEl) {
      canvasEl.classList.toggle("is-eraser", tool === "eraser");
    }
  }

  function refreshLabels(): void {
    const grade = uiGrade();
    const r = (value: string): string => KZUI.readable(value, grade);
    renderedGrade = grade;
    if (panelEl) panelEl.setAttribute("aria-label", r("計算ゾーン"));
    if (headerEl) headerEl.setAttribute("aria-label", r("計算ゾーンを動かす"));
    if (titleEl) titleEl.textContent = r("計算ゾーン");
    if (closeBtn) {
      closeBtn.textContent = r("閉じる");
      closeBtn.setAttribute("aria-label", r("計算ゾーンを閉じる"));
    }
    if (toolbarEl)
      toolbarEl.setAttribute("aria-label", r("計算ゾーンのどうぐ"));
    if (penBtn) penBtn.setAttribute("aria-label", r("ペンで書く"));
    if (penLabelEl) penLabelEl.textContent = r("ペン");
    if (colorsGroupEl) colorsGroupEl.setAttribute("aria-label", r("ペンの色"));
    for (const spec of COLOR_SPECS) {
      const btn = colorBtns.get(spec.id);
      if (btn) btn.setAttribute("aria-label", r(spec.ariaLabel));
      const lbl = colorLabelEls.get(spec.id);
      if (lbl) lbl.textContent = r(spec.label);
    }
    if (eraserBtn) eraserBtn.setAttribute("aria-label", r("消しゴム"));
    if (eraserLabelEl) eraserLabelEl.textContent = r("消しゴム");
    if (undoBtn) {
      undoBtn.textContent = r("1つ戻す");
      undoBtn.setAttribute("aria-label", r("1つ戻す"));
    }
    if (clearBtn) {
      clearBtn.textContent = r("ぜんぶ消す");
      clearBtn.setAttribute("aria-label", r("ぜんぶ消す"));
    }
    if (canvasEl) {
      canvasEl.setAttribute("aria-label", r("計算ゾーンの手書きスペース"));
    }
    if (resizeBtn) {
      const resizeLabel = r("計算ゾーンの大きさを変える");
      resizeBtn.setAttribute("aria-label", resizeLabel);
      resizeBtn.setAttribute("title", resizeLabel);
    }
    updateControls();
  }

  function renderBackground(): void {
    if (!bgEl) return;
    const q = currentQuestion;
    const qid = q?.questionId ?? null;
    const grade = uiGrade();
    renderedQuestionId = qid;
    bgEl.replaceChildren();
    if (!q?.written) return;
    const writtenNode = KZUI.written(q, false, grade);
    const figure = writtenNode.querySelector(".written-figure");
    if (figure) figure.removeAttribute("tabindex");
    const board = writtenNode.querySelector(".written-board");
    if (board) board.setAttribute("data-testid", "scratchpad-written-board");
    const division = q.expressionAST?.op === "/";
    const anchor = el(
      "div",
      {
        class: "scratchpad-written-anchor" + (division ? " is-division" : ""),
        "data-testid": "scratchpad-written",
      },
      writtenNode,
    );
    bgEl.append(anchor);
  }

  function pushUndoSnapshot(): void {
    undoStack.push([...strokes]);
    if (undoStack.length > MAX_UNDO) {
      undoStack.shift();
    }
  }

  function clearDrawing(shouldAnnounce = false): void {
    if (!strokes.length) return;
    pushUndoSnapshot();
    strokes = [];
    redraw();
    updateControls();
    if (shouldAnnounce) announce("手書きをぜんぶ消しました。");
  }

  function undoDrawing(): void {
    const previous = undoStack.pop();
    if (previous === undefined) return;
    strokes = previous;
    redraw();
    updateControls();
    announce("手書きを1つ戻しました。");
  }

  function resetDrawingState(): void {
    strokes = [];
    undoStack = [];
    drawPointerId = null;
    activeStroke = null;
  }

  function toggleExpand(): void {
    const { vw, vh, margin } = viewportBounds();
    if (!expanded) {
      savedNormalRect = { ...rect };
      expanded = true;
      const targetW =
        vw >= 760 ? Math.min(820, Math.round(vw * 0.72)) : vw - margin * 2;
      const targetH =
        vh >= 680 ? Math.min(620, Math.round(vh * 0.7)) : Math.round(vh * 0.64);
      rect = clampBox({
        x: rect.x,
        y: rect.y,
        w: targetW,
        h: targetH,
      });
    } else {
      expanded = false;
      rect = clampBox(savedNormalRect ?? computeDefaultRect(currentQuestion));
    }
    userPositioned = true;
    applyBoxStyles();
    syncCanvasSize();
    redraw();
    updateControls();
    scheduleCanvasSync();
  }

  function canvasPoint(e: PointerEvent): StrokePoint {
    if (!canvasEl) return { x: 0, y: 0 };
    const bounds = canvasEl.getBoundingClientRect();
    return {
      x: e.clientX - bounds.left,
      y: e.clientY - bounds.top,
    };
  }

  function onCanvasPointerDown(e: PointerEvent): void {
    if (e.pointerType === "mouse" && e.button !== 0) return;
    if (drawPointerId !== null || !canvasEl) return;
    e.preventDefault();
    drawPointerId = e.pointerId;
    try {
      canvasEl.setPointerCapture(e.pointerId);
    } catch {
      /* Synthetic pointer events may not have an active browser pointer ID. */
    }
    syncCanvasSize();
    pushUndoSnapshot();
    const point = canvasPoint(e);
    const stroke: DrawStroke = {
      tool,
      color: tool === "eraser" ? "#000000" : colorHex(penColor),
      width: tool === "eraser" ? ERASER_WIDTH : PEN_WIDTH,
      points: [point],
    };
    activeStroke = stroke;
    strokes.push(stroke);
    redraw();
    updateControls();
  }

  function onCanvasPointerMove(e: PointerEvent): void {
    if (e === lastDrawEvent) return;
    lastDrawEvent = e;
    if (
      drawPointerId === null ||
      e.pointerId !== drawPointerId ||
      !activeStroke
    ) {
      return;
    }
    e.preventDefault();
    const coalesced =
      typeof e.getCoalescedEvents === "function" ? e.getCoalescedEvents() : [];
    const samples = coalesced.length ? coalesced : [e];
    let added = false;
    for (const sample of samples) {
      const pt = canvasPoint(sample);
      const prev = activeStroke.points[activeStroke.points.length - 1];
      if (!prev || Math.hypot(pt.x - prev.x, pt.y - prev.y) >= 0.5) {
        activeStroke.points.push(pt);
        added = true;
      }
    }
    if (added) redraw();
  }

  function finishDraw(e: PointerEvent): void {
    if (drawPointerId === null || e.pointerId !== drawPointerId) return;
    if (canvasEl) {
      try {
        if (canvasEl.hasPointerCapture(e.pointerId)) {
          canvasEl.releasePointerCapture(e.pointerId);
        }
      } catch {
        /* Release capture best-effort for synthetic pointer events. */
      }
    }
    drawPointerId = null;
    activeStroke = null;
    redraw();
    updateControls();
  }

  function onHeaderPointerDown(e: PointerEvent): void {
    if (e.pointerType === "mouse" && e.button !== 0) return;
    if (e.target instanceof Element && e.target.closest("button")) return;
    if (!headerEl || !panelEl) return;
    e.preventDefault();
    dragState = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      origX: rect.x,
      origY: rect.y,
    };
    panelEl.classList.add("is-dragging");
    try {
      headerEl.setPointerCapture(e.pointerId);
    } catch {
      /* Synthetic pointer events may not have an active browser pointer ID. */
    }
  }

  function onResizePointerDown(e: PointerEvent): void {
    if (e.pointerType === "mouse" && e.button !== 0) return;
    if (!resizeBtn || !panelEl) return;
    e.preventDefault();
    resizeState = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      origW: rect.w,
      origH: rect.h,
    };
    panelEl.classList.add("is-resizing");
    try {
      resizeBtn.setPointerCapture(e.pointerId);
    } catch {
      /* Synthetic pointer events may not have an active browser pointer ID. */
    }
  }

  function onWindowPointerMove(e: PointerEvent): void {
    if (drawPointerId !== null && e.pointerId === drawPointerId) {
      onCanvasPointerMove(e);
      return;
    }
    if (dragState && e.pointerId === dragState.pointerId) {
      e.preventDefault();
      rect = clampBox({
        x: dragState.origX + (e.clientX - dragState.startX),
        y: dragState.origY + (e.clientY - dragState.startY),
        w: rect.w,
        h: rect.h,
      });
      userPositioned = true;
      applyBoxStyles();
      return;
    }
    if (resizeState && e.pointerId === resizeState.pointerId) {
      e.preventDefault();
      const { vw, vh, margin } = viewportBounds();
      const maxW = Math.max(220, vw - rect.x - margin);
      const maxH = Math.max(180, vh - rect.y - margin);
      const minW = Math.min(280, maxW);
      const minH = Math.min(220, maxH);
      const nextW = clampValue(
        Math.round(resizeState.origW + (e.clientX - resizeState.startX)),
        minW,
        maxW,
      );
      const nextH = clampValue(
        Math.round(resizeState.origH + (e.clientY - resizeState.startY)),
        minH,
        maxH,
      );
      if (nextW !== rect.w || nextH !== rect.h) {
        rect = { x: rect.x, y: rect.y, w: nextW, h: nextH };
        if (expanded) {
          expanded = false;
          updateControls();
        }
        userPositioned = true;
        applyBoxStyles();
        syncCanvasSize();
        redraw();
      }
    }
  }

  function onWindowPointerUp(e: PointerEvent): void {
    if (drawPointerId !== null && e.pointerId === drawPointerId) {
      finishDraw(e);
    }
    if (dragState && e.pointerId === dragState.pointerId) {
      if (headerEl) {
        try {
          if (headerEl.hasPointerCapture(e.pointerId)) {
            headerEl.releasePointerCapture(e.pointerId);
          }
        } catch {
          /* Best-effort release for synthetic events. */
        }
      }
      dragState = null;
      panelEl?.classList.remove("is-dragging");
    }
    if (resizeState && e.pointerId === resizeState.pointerId) {
      if (resizeBtn) {
        try {
          if (resizeBtn.hasPointerCapture(e.pointerId)) {
            resizeBtn.releasePointerCapture(e.pointerId);
          }
        } catch {
          /* Best-effort release for synthetic events. */
        }
      }
      resizeState = null;
      panelEl?.classList.remove("is-resizing");
      syncCanvasSize();
      redraw();
    }
  }

  function onResizeKeyDown(e: KeyboardEvent): void {
    const deltaX =
      e.key === "ArrowRight"
        ? RESIZE_STEP
        : e.key === "ArrowLeft"
          ? -RESIZE_STEP
          : 0;
    const deltaY =
      e.key === "ArrowDown"
        ? RESIZE_STEP
        : e.key === "ArrowUp"
          ? -RESIZE_STEP
          : 0;
    if (!deltaX && !deltaY) return;
    e.preventDefault();
    const { vw, vh, margin } = viewportBounds();
    const maxW = Math.max(220, vw - rect.x - margin);
    const maxH = Math.max(180, vh - rect.y - margin);
    const minW = Math.min(280, maxW);
    const minH = Math.min(220, maxH);
    rect = {
      x: rect.x,
      y: rect.y,
      w: clampValue(rect.w + deltaX, minW, maxW),
      h: clampValue(rect.h + deltaY, minH, maxH),
    };
    expanded = false;
    userPositioned = true;
    applyBoxStyles();
    syncCanvasSize();
    redraw();
    updateControls();
  }

  function closePanel(returnFocusToToggle = false): void {
    if (!open) return;
    open = false;
    dragState = null;
    resizeState = null;
    drawPointerId = null;
    activeStroke = null;
    root.replaceChildren();
    syncToggleButton();
    announce("計算ゾーンを閉じました。");
    if (returnFocusToToggle) {
      const toggleBtn = app.querySelector('[data-testid="scratchpad-toggle"]');
      if (toggleBtn instanceof HTMLButtonElement && !toggleBtn.disabled) {
        toggleBtn.focus({ preventScroll: true });
      }
    }
  }

  function ensurePanel(): void {
    if (panelEl) return;

    titleEl = text("strong", "計算ゾーン", {
      class: "scratchpad-title",
      "data-testid": "scratchpad-title",
    });
    expandBtn = button("広く", toggleExpand, {
      class: "scratchpad-header-btn scratchpad-expand",
      "data-testid": "scratchpad-expand",
      "aria-pressed": "false",
      "aria-label": "計算ゾーンを広くする",
    });
    closeBtn = button("閉じる", () => closePanel(true), {
      class: "scratchpad-header-btn scratchpad-close",
      "data-testid": "scratchpad-close",
      "aria-label": "計算ゾーンを閉じる",
    });
    headerEl = el(
      "div",
      {
        class: "scratchpad-header",
        "data-testid": "scratchpad-header",
        "aria-label": "計算ゾーンを動かす",
      },
      [
        el("span", { class: "scratchpad-title-wrap" }, [
          el("span", { class: "scratchpad-grip", "aria-hidden": "true" }, "⋮⋮"),
          titleEl,
        ]),
        el("div", { class: "scratchpad-header-actions" }, [
          expandBtn,
          closeBtn,
        ]),
      ],
    );
    headerEl.addEventListener("pointerdown", onHeaderPointerDown);

    penLabelEl = text("span", "ペン");
    penBtn = el(
      "button",
      {
        type: "button",
        class: "scratchpad-tool",
        "data-testid": "scratchpad-tool-pen",
        "aria-pressed": "true",
        "aria-label": "ペンで書く",
        onClick: () => {
          tool = "pen";
          updateControls();
        },
      },
      [makeSvgIcon(PEN_ICON_PATH), penLabelEl],
    );

    const colorNodes: HTMLButtonElement[] = [];
    for (const spec of COLOR_SPECS) {
      const lbl = text("span", spec.label);
      const btn = el(
        "button",
        {
          type: "button",
          class: "scratchpad-color",
          "data-color": spec.id,
          "data-testid": `scratchpad-color-${spec.id}`,
          "aria-pressed": String(spec.id === penColor),
          "aria-label": spec.ariaLabel,
          onClick: () => {
            penColor = spec.id;
            tool = "pen";
            updateControls();
          },
        },
        [
          el("span", {
            class: "scratchpad-swatch",
            style: `--swatch:${spec.hex}`,
            "aria-hidden": "true",
          }),
          lbl,
        ],
      );
      colorBtns.set(spec.id, btn);
      colorLabelEls.set(spec.id, lbl);
      colorNodes.push(btn);
    }
    colorsGroupEl = el(
      "div",
      {
        class: "scratchpad-colors",
        role: "group",
        "aria-label": "ペンの色",
      },
      colorNodes,
    );

    eraserLabelEl = text("span", "消しゴム");
    eraserBtn = el(
      "button",
      {
        type: "button",
        class: "scratchpad-tool",
        "data-testid": "scratchpad-tool-eraser",
        "aria-pressed": "false",
        "aria-label": "消しゴム",
        onClick: () => {
          tool = "eraser";
          updateControls();
        },
      },
      [makeSvgIcon(ERASER_ICON_PATH), eraserLabelEl],
    );

    undoBtn = button("1つ戻す", undoDrawing, {
      class: "scratchpad-action",
      "data-testid": "scratchpad-undo",
      "aria-label": "1つ戻す",
      disabled: true,
    });
    clearBtn = button("ぜんぶ消す", () => clearDrawing(true), {
      class: "scratchpad-action scratchpad-clear",
      "data-testid": "scratchpad-clear",
      "aria-label": "ぜんぶ消す",
      disabled: true,
    });

    toolbarEl = el(
      "div",
      {
        class: "scratchpad-toolbar",
        role: "toolbar",
        "aria-label": "計算ゾーンのどうぐ",
      },
      [penBtn, colorsGroupEl, eraserBtn, undoBtn, clearBtn],
    );

    bgEl = el("div", {
      class: "scratchpad-bg",
      "data-testid": "scratchpad-bg",
      "aria-hidden": "true",
    });

    canvasEl = el("canvas", {
      class: "scratchpad-canvas",
      "data-testid": "scratchpad-canvas",
      "aria-label": "計算ゾーンの手書きスペース",
    });
    canvasEl.addEventListener("pointerdown", onCanvasPointerDown);
    canvasEl.addEventListener("pointermove", onCanvasPointerMove);
    canvasEl.addEventListener("pointerup", finishDraw);
    canvasEl.addEventListener("pointercancel", finishDraw);

    resizeBtn = el("button", {
      type: "button",
      class: "scratchpad-resize",
      "data-testid": "scratchpad-resize",
      "aria-label": "計算ゾーンの大きさを変える",
      title: "計算ゾーンの大きさを変える",
    });
    resizeBtn.addEventListener("pointerdown", onResizePointerDown);
    resizeBtn.addEventListener("keydown", onResizeKeyDown);

    stageEl = el(
      "div",
      { class: "scratchpad-stage", "data-testid": "scratchpad-stage" },
      [bgEl, canvasEl, resizeBtn],
    );

    panelEl = el(
      "section",
      {
        class: "scratchpad",
        role: "region",
        "aria-label": "計算ゾーン",
        "data-testid": "scratchpad",
        "data-scratchpad-mode": "blank",
        "data-scratchpad-expanded": "false",
      },
      [headerEl, toolbarEl, stageEl],
    );
    panelEl.addEventListener("keydown", (e: KeyboardEvent) => {
      if (e.key === "Escape" && !dialog.open) {
        e.preventDefault();
        closePanel(true);
      }
    });
  }

  function mountIfVisible(): void {
    if (!open || temporarilyHidden || !currentQuestion) {
      root.replaceChildren();
      return;
    }
    ensurePanel();
    if (!panelEl) return;
    if (!hasPlaced) {
      rect = computeDefaultRect(currentQuestion);
      hasPlaced = true;
    }
    const grade = uiGrade();
    const gradeChanged = renderedGrade !== grade;
    if (gradeChanged) {
      refreshLabels();
    } else {
      updateControls();
    }
    const qid = currentQuestion.questionId ?? null;
    if (
      gradeChanged ||
      renderedQuestionId !== qid ||
      (!bgEl?.childElementCount && Boolean(currentQuestion.written))
    ) {
      renderBackground();
    }
    applyBoxStyles();
    if (!panelEl.isConnected) {
      root.replaceChildren(panelEl);
    }
    syncCanvasSize();
    redraw();
    scheduleCanvasSync();
  }

  window.addEventListener("pointermove", onWindowPointerMove);
  window.addEventListener("pointerup", onWindowPointerUp);
  window.addEventListener("pointercancel", onWindowPointerUp);

  return Object.freeze({
    isOpen: (): boolean => open,
    toggle: (): void => {
      if (!currentQuestion || temporarilyHidden) return;
      if (open) {
        closePanel(false);
        return;
      }
      open = true;
      mountIfVisible();
      syncToggleButton();
      announce("計算ゾーンを開きました。");
    },
    close: (): void => {
      closePanel(false);
    },
    sync: (context: ScratchpadContext): void => {
      const { screen, run } = context;
      if (screen !== "play" || !run || !run.currentQuestion) {
        open = false;
        temporarilyHidden = false;
        expanded = false;
        hasPlaced = false;
        userPositioned = false;
        savedNormalRect = null;
        currentRunId = null;
        currentQuestionId = null;
        currentQuestion = null;
        renderedQuestionId = null;
        resetDrawingState();
        root.replaceChildren();
        syncToggleButton();
        return;
      }

      const q = run.currentQuestion;
      const qid = q.questionId ?? null;
      const runChanged = currentRunId !== run.runId;
      if (runChanged) {
        currentRunId = run.runId;
        open = false;
        expanded = false;
        hasPlaced = false;
        userPositioned = false;
        savedNormalRect = null;
        resetDrawingState();
      }

      const questionChanged = currentQuestionId !== qid;
      currentQuestion = q;
      if (questionChanged) {
        currentQuestionId = qid;
        renderedQuestionId = null;
        resetDrawingState();
      }

      const paused = run.pauseReasons.includes("manual");
      const support =
        run.phase === "HINT_READING" || run.phase === "SOLUTION_READING";
      temporarilyHidden = paused || support;

      if (open && !temporarilyHidden) {
        if (questionChanged && panelEl) {
          renderBackground();
        }
        mountIfVisible();
      } else {
        root.replaceChildren();
      }
      syncToggleButton();
    },
    reposition: (): void => {
      if (!open || temporarilyHidden || !panelEl?.isConnected) return;
      if (expanded) {
        const { vw, vh, margin } = viewportBounds();
        rect = clampBox({
          x: rect.x,
          y: rect.y,
          w: vw >= 760 ? Math.min(820, Math.round(vw * 0.72)) : vw - margin * 2,
          h:
            vh >= 680
              ? Math.min(620, Math.round(vh * 0.7))
              : Math.round(vh * 0.64),
        });
      } else if (!userPositioned) {
        rect = computeDefaultRect(currentQuestion);
      } else {
        rect = clampBox(rect);
      }
      applyBoxStyles();
      syncCanvasSize();
      redraw();
    },
  });
})();
