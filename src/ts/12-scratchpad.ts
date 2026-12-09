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
import {
  clampScratchpadBox,
  computeExpandedRect,
  computeScratchpadLayout,
  normalizeSizeStep,
} from "./12-scratchpad-layout.ts";
import type {
  DisplayProfileInput,
  LayoutObstacles,
  ScratchpadBoxRect,
  ScratchpadLayoutPlan,
  ScratchpadSizeStep,
  ScreenRect,
} from "./12-scratchpad-layout.ts";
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

const DEFAULT_PEN_WIDTH = 3;
const DEFAULT_ERASER_WIDTH = 20;
const MAX_UNDO = 60;
const RESIZE_STEP = 24;
const MIN_SIZE_STEP: ScratchpadSizeStep = -2;
const MAX_SIZE_STEP: ScratchpadSizeStep = 2;

const COLOR_SPECS: readonly ColorSpec[] = [
  { id: "black", label: "黒", ariaLabel: "ペンの色：黒", hex: "#1e293b" },
  { id: "red", label: "赤", ariaLabel: "ペンの色：赤", hex: "#c82828" },
  { id: "blue", label: "青", ariaLabel: "ペンの色：青", hex: "#1557b0" },
];

const PEN_ICON_PATH =
  "M3 17l3.2-.8L15.6 6.8a1.6 1.6 0 0 0 0-2.3l-.1-.1a1.6 1.6 0 0 0-2.3 0L3.8 13.8 3 17z M11.5 6l2.5 2.5";
const ERASER_ICON_PATH =
  "M3 16h14 M6 14l7.5-7.5a1.8 1.8 0 0 1 2.5 0l1.5 1.5a1.8 1.8 0 0 1 0 2.5L11.5 16H7.5L5.5 14z M10 10l3.5 3.5";
const ZOOM_OUT_ICON_PATH =
  "M8 2.5a5.5 5.5 0 1 0 0 11a5.5 5.5 0 1 0 0-11z M12 12L17.5 17.5 M5.2 8H10.8";
const ZOOM_IN_ICON_PATH =
  "M8 2.5a5.5 5.5 0 1 0 0 11a5.5 5.5 0 1 0 0-11z M12 12L17.5 17.5 M5.2 8H10.8 M8 5.2V10.8";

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

function viewportBounds(): { vw: number; vh: number; margin: number } {
  const vp = window.visualViewport;
  const vw = Math.max(240, Math.round(vp?.width || window.innerWidth));
  const vh = Math.max(200, Math.round(vp?.height || window.innerHeight));
  const margin = vw >= 760 ? 12 : 8;
  return { vw, vh, margin };
}

function readDisplayProfile(): DisplayProfileInput {
  const { vw, vh } = viewportBounds();
  return {
    viewportW: vw,
    viewportH: vh,
    screenW: Math.max(vw, Math.round(window.screen?.width || vw)),
    screenH: Math.max(vh, Math.round(window.screen?.height || vh)),
    dpr: Math.max(0.5, window.devicePixelRatio || 1),
    coarsePointer:
      typeof window.matchMedia === "function"
        ? window.matchMedia("(pointer: coarse)").matches
        : false,
    maxTouchPoints: window.navigator?.maxTouchPoints ?? 0,
  };
}

function toScreenRect(node: Element | null): ScreenRect | null {
  if (!node) return null;
  const r = node.getBoundingClientRect();
  if (r.width <= 0 && r.height <= 0) return null;
  return {
    left: r.left,
    top: r.top,
    right: r.right,
    bottom: r.bottom,
  };
}

function clampBox(box: ScratchpadBoxRect): ScratchpadBoxRect {
  const { vw, vh } = viewportBounds();
  return clampScratchpadBox(box, vw, vh);
}

function transformStrokeList(
  list: readonly DrawStroke[],
  fromPlan: ScratchpadLayoutPlan,
  toPlan: ScratchpadLayoutPlan,
): DrawStroke[] {
  if (
    fromPlan.padLeftPx === toPlan.padLeftPx &&
    fromPlan.padTopPx === toPlan.padTopPx &&
    fromPlan.cellPx === toPlan.cellPx &&
    fromPlan.rowPx === toPlan.rowPx
  ) {
    return list.map((s) => ({
      tool: s.tool,
      color: s.color,
      width: s.width,
      points: s.points.map((p) => ({ x: p.x, y: p.y })),
    }));
  }
  const scaleX = toPlan.cellPx / Math.max(1, fromPlan.cellPx);
  const scaleY = toPlan.rowPx / Math.max(1, fromPlan.rowPx);
  const widthScale = (scaleX + scaleY) / 2;
  return list.map((s) => ({
    tool: s.tool,
    color: s.color,
    width: Math.max(1, s.width * widthScale),
    points: s.points.map((p) => ({
      x: toPlan.padLeftPx + (p.x - fromPlan.padLeftPx) * scaleX,
      y: toPlan.padTopPx + (p.y - fromPlan.padTopPx) * scaleY,
    })),
  }));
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
  let userMoved = false;
  let userResized = false;
  let sizeStep: ScratchpadSizeStep = 0;
  let tool: DrawTool = "pen";
  let penColor: PenColorId = "black";
  let strokes: DrawStroke[] = [];
  let undoStack: DrawStroke[][] = [];
  let currentRunId: string | null = null;
  let currentQuestionId: string | null = null;
  let currentQuestion: Question | null = null;
  let renderedQuestionId: string | null = null;
  let renderedGrade = -1;
  let currentPlan: ScratchpadLayoutPlan | null = null;
  let rect: ScratchpadBoxRect = { x: 16, y: 16, w: 460, h: 380 };
  let savedNormalRect: ScratchpadBoxRect | null = null;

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
  let sizeGroupEl: HTMLDivElement | null = null;
  let sizeDownBtn: HTMLButtonElement | null = null;
  let sizeAutoBtn: HTMLButtonElement | null = null;
  let sizeUpBtn: HTMLButtonElement | null = null;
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

  function isUserPositioned(): boolean {
    return userMoved || userResized;
  }

  function readObstacles(): LayoutObstacles {
    return {
      answerRect: toScreenRect(app.querySelector('[data-testid="answer"]')),
      submitRect: toScreenRect(app.querySelector('[data-testid="submit"]')),
      problemRect: toScreenRect(
        app.querySelector('[data-testid="problem"] > .math-text') ||
          app.querySelector('[data-testid="problem"]'),
      ),
      keypadRect: toScreenRect(app.querySelector(".keypad-panel")),
    };
  }

  function buildLayout(
    forExpanded: boolean,
    fixedUserRect: boolean,
    targetRect: ScratchpadBoxRect | null,
    step: ScratchpadSizeStep = sizeStep,
  ): ScratchpadLayoutPlan {
    return computeScratchpadLayout({
      display: readDisplayProfile(),
      question: currentQuestion,
      grade: uiGrade(),
      sizeStep: step,
      expanded: forExpanded,
      userPositioned: fixedUserRect,
      currentRect: targetRect ? { ...targetRect } : null,
      obstacles: readObstacles(),
    });
  }

  function applyLayoutCssVars(plan: ScratchpadLayoutPlan): void {
    if (!panelEl) return;
    panelEl.style.setProperty("--sp-cell", `${plan.cellPx}px`);
    panelEl.style.setProperty("--sp-row", `${plan.rowPx}px`);
    panelEl.style.setProperty("--sp-font", `${plan.fontPx}px`);
    panelEl.style.setProperty("--sp-pad-top", `${plan.padTopPx}px`);
    panelEl.style.setProperty("--sp-pad-left", `${plan.padLeftPx}px`);
    panelEl.style.setProperty("--sp-hook-w", `${plan.hookWidthPx}px`);
    panelEl.style.setProperty(
      "--sp-hook-pad",
      `${plan.prefixPaddingRightPx}px`,
    );
    panelEl.style.setProperty("--sp-dot", `${plan.dotPitchPx}px`);
  }

  function minRequiredBoxForPlan(plan: ScratchpadLayoutPlan): {
    w: number;
    h: number;
  } {
    if (!plan.isWritten) return { w: 280, h: 220 };
    const prefixPx = Math.ceil(
      plan.geometry.prefixEm * plan.fontPx + plan.prefixPaddingRightPx,
    );
    const stageW =
      plan.padLeftPx + prefixPx + plan.cols * plan.cellPx + plan.padRightPx;
    const stageH =
      plan.padTopPx + (2 + plan.geometry.bottomMarginRows) * plan.rowPx;
    const chromeH =
      panelEl?.isConnected && headerEl && toolbarEl
        ? headerEl.offsetHeight + toolbarEl.offsetHeight + 4
        : rect.w >= 540
          ? 100
          : rect.w >= 340
            ? 138
            : 175;
    return { w: Math.ceil(stageW + 4), h: Math.ceil(stageH + chromeH) };
  }

  function rescaleDrawingsForPlan(
    prevPlan: ScratchpadLayoutPlan | null,
    nextPlan: ScratchpadLayoutPlan,
  ): void {
    if (!prevPlan) return;
    if (strokes.length) {
      strokes = transformStrokeList(strokes, prevPlan, nextPlan);
    }
    if (undoStack.length) {
      undoStack = undoStack.map((snap) =>
        transformStrokeList(snap, prevPlan, nextPlan),
      );
    }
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
    const isWritten = Boolean(currentQuestion?.written);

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
    if (sizeGroupEl) {
      sizeGroupEl.hidden = !isWritten;
    }
    if (sizeDownBtn) {
      sizeDownBtn.disabled = !isWritten || sizeStep <= MIN_SIZE_STEP;
      sizeDownBtn.classList.toggle("is-active", isWritten && sizeStep < 0);
    }
    if (sizeAutoBtn) {
      sizeAutoBtn.disabled = !isWritten || sizeStep === 0;
      sizeAutoBtn.classList.toggle("is-active", isWritten && sizeStep === 0);
    }
    if (sizeUpBtn) {
      sizeUpBtn.disabled = !isWritten || sizeStep >= MAX_SIZE_STEP;
      sizeUpBtn.classList.toggle("is-active", isWritten && sizeStep > 0);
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
        isWritten ? "written" : "blank",
      );
      panelEl.setAttribute("data-scratchpad-expanded", String(expanded));
      panelEl.setAttribute("data-scratchpad-size-step", String(sizeStep));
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
    if (sizeGroupEl) {
      sizeGroupEl.setAttribute("aria-label", r("筆算の大きさ"));
    }
    if (sizeDownBtn) {
      const downLabel = r("筆算を小さくする");
      sizeDownBtn.setAttribute("aria-label", downLabel);
      sizeDownBtn.setAttribute("title", downLabel);
    }
    if (sizeAutoBtn) {
      const autoLabel = r("筆算を自動の大きさに戻す");
      sizeAutoBtn.textContent = r("自動");
      sizeAutoBtn.setAttribute("aria-label", autoLabel);
      sizeAutoBtn.setAttribute("title", autoLabel);
    }
    if (sizeUpBtn) {
      const upLabel = r("筆算を大きくする");
      sizeUpBtn.setAttribute("aria-label", upLabel);
      sizeUpBtn.setAttribute("title", upLabel);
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

  function applySizeStep(nextStepRaw: number, announcement: string): void {
    if (!currentQuestion?.written) return;
    const nextStep = normalizeSizeStep(nextStepRaw);
    if (nextStep === sizeStep) return;
    const prevStep = sizeStep;
    const prevPlan = currentPlan;
    sizeStep = nextStep;

    const { vw, vh } = viewportBounds();
    let nextPlan: ScratchpadLayoutPlan;
    if (!userResized && !expanded) {
      nextPlan = buildLayout(false, false, null, sizeStep);
      if (userMoved) {
        rect = clampScratchpadBox(
          { x: rect.x, y: rect.y, w: nextPlan.rect.w, h: nextPlan.rect.h },
          vw,
          vh,
        );
        if (rect.w < nextPlan.rect.w || rect.h < nextPlan.rect.h) {
          nextPlan = buildLayout(false, true, rect, sizeStep);
        }
      } else {
        rect = nextPlan.rect;
      }
    } else {
      nextPlan = buildLayout(expanded, true, rect, sizeStep);
      if (
        nextStep > prevStep &&
        prevPlan &&
        nextPlan.cellPx <= prevPlan.cellPx
      ) {
        const freePlan = buildLayout(false, false, null, sizeStep);
        if (freePlan.cellPx > prevPlan.cellPx) {
          expanded = false;
          rect = clampScratchpadBox(
            {
              x: rect.x,
              y: rect.y,
              w: Math.max(rect.w, freePlan.rect.w),
              h: Math.max(rect.h, freePlan.rect.h),
            },
            vw,
            vh,
          );
          nextPlan = buildLayout(false, true, rect, sizeStep);
        }
      }
    }

    rescaleDrawingsForPlan(prevPlan, nextPlan);
    currentPlan = nextPlan;
    applyLayoutCssVars(nextPlan);
    applyBoxStyles();
    syncCanvasSize();
    redraw();
    updateControls();
    scheduleCanvasSync();
    announce(announcement);
  }

  function stepWrittenSize(delta: -1 | 1): void {
    applySizeStep(
      sizeStep + delta,
      delta > 0 ? "筆算を大きくしました。" : "筆算を小さくしました。",
    );
  }

  function resetWrittenSize(): void {
    applySizeStep(0, "筆算を自動の大きさに戻しました。");
  }

  function toggleExpand(): void {
    const { vw, vh } = viewportBounds();
    if (!expanded) {
      savedNormalRect = { ...rect };
      expanded = true;
      rect = computeExpandedRect(vw, vh, rect);
    } else {
      expanded = false;
      rect = clampBox(
        savedNormalRect ??
          currentPlan?.rect ??
          buildLayout(false, false, null, sizeStep).rect,
      );
    }
    userResized = true;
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
      width:
        tool === "eraser"
          ? (currentPlan?.eraserWidthPx ?? DEFAULT_ERASER_WIDTH)
          : (currentPlan?.penWidthPx ?? DEFAULT_PEN_WIDTH),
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
      userMoved = true;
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
        userResized = true;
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
    userResized = true;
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

    sizeDownBtn = el(
      "button",
      {
        type: "button",
        class: "scratchpad-size-btn",
        "data-testid": "scratchpad-size-down",
        "aria-label": "筆算を小さくする",
        title: "筆算を小さくする",
        onClick: () => stepWrittenSize(-1),
      },
      [makeSvgIcon(ZOOM_OUT_ICON_PATH)],
    );
    sizeAutoBtn = button("自動", resetWrittenSize, {
      class: "scratchpad-size-btn",
      "data-testid": "scratchpad-size-auto",
      "aria-label": "筆算を自動の大きさに戻す",
      title: "筆算を自動の大きさに戻す",
    });
    sizeUpBtn = el(
      "button",
      {
        type: "button",
        class: "scratchpad-size-btn",
        "data-testid": "scratchpad-size-up",
        "aria-label": "筆算を大きくする",
        title: "筆算を大きくする",
        onClick: () => stepWrittenSize(1),
      },
      [makeSvgIcon(ZOOM_IN_ICON_PATH)],
    );
    sizeGroupEl = el(
      "div",
      {
        class: "scratchpad-size-group",
        role: "group",
        "data-testid": "scratchpad-size-group",
        "aria-label": "筆算の大きさ",
      },
      [sizeDownBtn, sizeAutoBtn, sizeUpBtn],
    );

    toolbarEl = el(
      "div",
      {
        class: "scratchpad-toolbar",
        role: "toolbar",
        "aria-label": "計算ゾーンのどうぐ",
      },
      [penBtn, colorsGroupEl, eraserBtn, undoBtn, clearBtn, sizeGroupEl],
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
        "data-scratchpad-size-step": "0",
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
    const grade = uiGrade();
    const gradeChanged = renderedGrade !== grade;
    const qid = currentQuestion.questionId ?? null;
    const needsBg =
      gradeChanged ||
      renderedQuestionId !== qid ||
      (!bgEl?.childElementCount && Boolean(currentQuestion.written));

    if (!hasPlaced || !currentPlan) {
      const plan = buildLayout(
        expanded,
        isUserPositioned(),
        isUserPositioned() ? rect : null,
        sizeStep,
      );
      currentPlan = plan;
      rect = plan.rect;
      hasPlaced = true;
    } else if (needsBg) {
      const userLocked = expanded || isUserPositioned();
      let plan = buildLayout(
        expanded,
        userLocked,
        userLocked ? rect : null,
        sizeStep,
      );
      if (userLocked && !expanded) {
        const req = minRequiredBoxForPlan(plan);
        if (rect.w < req.w || rect.h < req.h) {
          rect = clampBox({
            x: rect.x,
            y: rect.y,
            w: Math.max(rect.w, req.w),
            h: Math.max(rect.h, req.h),
          });
          plan = buildLayout(false, true, rect, sizeStep);
        }
      } else if (!userLocked) {
        rect = plan.rect;
      }
      currentPlan = plan;
    }

    if (currentPlan) {
      applyLayoutCssVars(currentPlan);
    }
    if (gradeChanged) {
      refreshLabels();
    } else {
      updateControls();
    }
    if (needsBg) {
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
        userMoved = false;
        userResized = false;
        sizeStep = 0;
        savedNormalRect = null;
        currentPlan = null;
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
        userMoved = false;
        userResized = false;
        sizeStep = 0;
        savedNormalRect = null;
        currentPlan = null;
        resetDrawingState();
      }

      const questionChanged = currentQuestionId !== qid;
      currentQuestion = q;
      if (questionChanged) {
        currentQuestionId = qid;
        renderedQuestionId = null;
        resetDrawingState();
        if (!expanded && !isUserPositioned()) {
          hasPlaced = false;
        }
      }

      const paused = run.pauseReasons.includes("manual");
      const support =
        run.phase === "HINT_READING" || run.phase === "SOLUTION_READING";
      temporarilyHidden = paused || support;

      if (open && !temporarilyHidden) {
        mountIfVisible();
      } else {
        root.replaceChildren();
      }
      syncToggleButton();
    },
    reposition: (): void => {
      if (!open || temporarilyHidden || !panelEl?.isConnected) return;
      const { vw, vh } = viewportBounds();
      if (expanded) {
        rect = computeExpandedRect(vw, vh, rect);
      } else if (!isUserPositioned()) {
        const prevPlan = currentPlan;
        const nextPlan = buildLayout(false, false, null, sizeStep);
        rect = nextPlan.rect;
        if (prevPlan && (strokes.length || undoStack.length)) {
          rescaleDrawingsForPlan(prevPlan, nextPlan);
        }
        currentPlan = nextPlan;
        applyLayoutCssVars(nextPlan);
      } else {
        rect = clampBox(rect);
      }
      applyBoxStyles();
      syncCanvasSize();
      redraw();
    },
  });
})();
