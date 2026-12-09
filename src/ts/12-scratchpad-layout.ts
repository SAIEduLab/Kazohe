/* Adaptive layout, cell sizing, and placement optimizer for the floating scratchpad. */
import { KZ } from "./07-run-and-save.ts";
import type { ArithmeticOp, Question } from "../types/contracts.d.ts";

export type DisplayProfileKind =
  | "chromebook-giga"
  | "tablet"
  | "mobile"
  | "desktop";

export type ScratchpadSizeStep = -2 | -1 | 0 | 1 | 2;

export interface DisplayProfileInput {
  readonly viewportW: number;
  readonly viewportH: number;
  readonly screenW: number;
  readonly screenH: number;
  readonly dpr: number;
  readonly coarsePointer: boolean;
  readonly maxTouchPoints: number;
}

export interface DisplayProfile {
  readonly profileKind: DisplayProfileKind;
  readonly baseCellPx: number;
  readonly minCellPx: number;
  readonly maxCellPx: number;
  readonly isTouchPreferred: boolean;
  readonly isCompactHeight: boolean;
}

export interface ScreenRect {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}

export interface ScratchpadBoxRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface LayoutObstacles {
  readonly answerRect: ScreenRect | null;
  readonly submitRect: ScreenRect | null;
  readonly problemRect: ScreenRect | null;
  readonly keypadRect: ScreenRect | null;
}

export interface WrittenGeometry {
  readonly isWritten: boolean;
  readonly operation: ArithmeticOp | null;
  readonly cols: number;
  readonly divisorDigits: number;
  readonly divisorText: string;
  readonly hasDecimal: boolean;
  readonly decimalShiftNeeded: boolean;
  readonly multiplierDigits: number;
  readonly divisionSteps: number;
  readonly leftOverflowCols: number;
  readonly rightExtraCols: number;
  readonly prefixEm: number;
  readonly topMarginCells: number;
  readonly bottomMarginRows: number;
  readonly leftMarginCells: number;
  readonly rightMarginCells: number;
  readonly totalRowsNeeded: number;
}

export interface ScratchpadLayoutInput {
  readonly display: DisplayProfileInput;
  readonly question: Question | null;
  readonly grade: number;
  readonly sizeStep: ScratchpadSizeStep;
  readonly expanded: boolean;
  readonly userPositioned: boolean;
  readonly currentRect: ScratchpadBoxRect | null;
  readonly obstacles: LayoutObstacles;
}

export interface ScratchpadLayoutPlan {
  readonly rect: ScratchpadBoxRect;
  readonly cellPx: number;
  readonly rowPx: number;
  readonly fontPx: number;
  readonly hookWidthPx: number;
  readonly prefixPaddingRightPx: number;
  readonly padTopPx: number;
  readonly padLeftPx: number;
  readonly padRightPx: number;
  readonly penWidthPx: number;
  readonly eraserWidthPx: number;
  readonly dotPitchPx: number;
  readonly profileKind: DisplayProfileKind;
  readonly effectiveScale: number;
  readonly stepScale: number;
  readonly sizeStep: ScratchpadSizeStep;
  readonly cols: number;
  readonly totalRowsNeeded: number;
  readonly isWritten: boolean;
  readonly geometry: WrittenGeometry;
}

interface StageMetrics {
  readonly cellPx: number;
  readonly rowPx: number;
  readonly fontPx: number;
  readonly hookWidthPx: number;
  readonly prefixPaddingRightPx: number;
  readonly prefixPx: number;
  readonly padTopPx: number;
  readonly padLeftPx: number;
  readonly padRightPx: number;
  readonly reqStageW: number;
  readonly reqStageH: number;
}

interface PlacementCandidate {
  readonly rect: ScratchpadBoxRect;
  readonly metrics: StageMetrics;
  readonly score: number;
}

const BASELINE_CELL_PX = 34;

const STEP_SCALES: Readonly<Record<ScratchpadSizeStep, number>> = Object.freeze(
  {
    "-2": 0.76,
    "-1": 0.87,
    "0": 1,
    "1": 1.14,
    "2": 1.3,
  },
);

const EMPTY_GEOMETRY: WrittenGeometry = Object.freeze({
  isWritten: false,
  operation: null,
  cols: 0,
  divisorDigits: 0,
  divisorText: "",
  hasDecimal: false,
  decimalShiftNeeded: false,
  multiplierDigits: 0,
  divisionSteps: 0,
  leftOverflowCols: 0,
  rightExtraCols: 0,
  prefixEm: 1.3,
  topMarginCells: 0,
  bottomMarginRows: 0,
  leftMarginCells: 0,
  rightMarginCells: 0,
  totalRowsNeeded: 0,
});

function finiteOr(value: number, fallback: number): number {
  return Number.isFinite(value) ? value : fallback;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(value, max));
}

function viewportMargin(vw: number): number {
  return vw >= 760 ? 12 : 8;
}

function viewportGap(vw: number): number {
  return vw >= 760 ? 10 : 8;
}

function stripPoint(text: string): string {
  return text.replaceAll(".", "");
}

function fracLength(text: string): number {
  const dot = text.indexOf(".");
  return dot >= 0 ? text.length - dot - 1 : 0;
}

function padDecimalPlaces(text: string, scale: number): string {
  if (!scale) return text;
  const dot = text.indexOf(".");
  const whole = dot >= 0 ? text.slice(0, dot) : text;
  const frac = dot >= 0 ? text.slice(dot + 1) : "";
  return `${whole}.${frac.padEnd(scale, "0")}`;
}

function effectiveMultiplierDigits(bText: string): number {
  const raw = stripPoint(bText).replace(/^0+/, "");
  if (!raw.length) return 1;
  let count = 0;
  for (let i = 0; i < raw.length; i++) {
    if (raw[i] !== "0" || i === raw.length - 1) count++;
  }
  return Math.max(1, Math.min(4, count));
}

function estimateDivisionSteps(
  av: ReturnType<typeof KZ.evaluate>,
  bv: ReturnType<typeof KZ.evaluate>,
  q: Question,
  quotientMode: boolean,
): { steps: number; shiftRight: number; decimalTailCols: number } {
  const sa = KZ.decimalPlaces(av);
  const sb = KZ.decimalPlaces(bv);
  if (!Number.isFinite(sa) || !Number.isFinite(sb)) {
    return { steps: 2, shiftRight: 0, decimalTailCols: 0 };
  }
  const bn = BigInt(bv.n);
  if (bn <= 0n) {
    return { steps: 2, shiftRight: 0, decimalTailCols: 0 };
  }
  const scaleFactor = 10n ** BigInt(sb);
  const movedA = KZ.calc("*", av, KZ.rat(scaleFactor));
  const movedD = (bn * scaleFactor) / BigInt(bv.d);
  let quotientPlaces = 0;
  if (!quotientMode) {
    if (q.roundPlaces !== undefined) {
      quotientPlaces = Math.max(0, Math.min(4, q.roundPlaces + 1));
    } else if (q.expressionAST) {
      const exactPlaces = KZ.decimalPlaces(KZ.evaluate(q.expressionAST));
      quotientPlaces = Number.isFinite(exactPlaces)
        ? Math.min(4, exactPlaces)
        : 3;
    }
  }
  const movedAStr = KZ.format(movedA, "decimal");
  const dotIdx = movedAStr.indexOf(".");
  const intPart = dotIdx >= 0 ? movedAStr.slice(0, dotIdx) : movedAStr;
  const fracPart = dotIdx >= 0 ? movedAStr.slice(dotIdx + 1) : "";
  const tail = quotientMode
    ? ""
    : fracPart.padEnd(quotientPlaces, "0").slice(0, quotientPlaces);
  const source = intPart + tail;

  let remainder = 0n;
  let started = false;
  let activeSteps = 0;
  let zeroSteps = 0;
  for (let i = 0; i < source.length; i++) {
    const partial = remainder * 10n + BigInt(source[i]);
    const qd = partial / movedD;
    const rem = partial - qd * movedD;
    if (qd > 0n || started || i >= intPart.length - 1) {
      started = true;
      if (qd > 0n) activeSteps++;
      else zeroSteps++;
    }
    remainder = rem;
  }
  const steps = Math.max(1, Math.min(5, activeSteps + zeroSteps * 0.25));
  const shiftRight = Math.max(0, sb - sa);
  const decimalTailCols = Math.max(0, tail.length - sa);
  return { steps, shiftRight, decimalTailCols };
}

export function normalizeSizeStep(step: number): ScratchpadSizeStep {
  const rounded = Math.round(finiteOr(step, 0));
  if (rounded <= -2) return -2;
  if (rounded === -1) return -1;
  if (rounded === 1) return 1;
  if (rounded >= 2) return 2;
  return 0;
}

export function classifyDisplayProfile(
  input: DisplayProfileInput,
  grade = 3,
): DisplayProfile {
  const safeDpr = clamp(finiteOr(input.dpr, 1), 0.5, 4);
  const vw = Math.max(240, Math.round(finiteOr(input.viewportW, 1280)));
  const vh = Math.max(200, Math.round(finiteOr(input.viewportH, 800)));
  const sw = Math.max(vw, Math.round(finiteOr(input.screenW, vw)));
  const sh = Math.max(200, Math.round(finiteOr(input.screenH, vh)));
  const safeGrade = clamp(Math.round(finiteOr(grade, 3)), 1, 6);
  const isTouchPreferred = Boolean(
    input.coarsePointer || finiteOr(input.maxTouchPoints, 0) > 0,
  );
  const shortEdge = Math.min(vw, vh);
  const isCompactHeight = vh <= 840;

  let profileKind: DisplayProfileKind;
  if (vw < 600 || (shortEdge < 540 && input.coarsePointer)) {
    profileKind = "mobile";
  } else if (
    (input.coarsePointer && shortEdge >= 600) ||
    (isTouchPreferred && vw < 1024 && shortEdge >= 600) ||
    (vw >= 600 && vw < 960 && vh >= 800)
  ) {
    profileKind = "tablet";
  } else if (
    (sw <= 1600 && sh <= 960) ||
    (safeDpr >= 1.25 && sw <= 1920 && sh <= 1200) ||
    (vh <= 820 && sw <= 1920) ||
    (isTouchPreferred && sw <= 1920 && sh <= 1200)
  ) {
    profileKind = "chromebook-giga";
  } else {
    profileKind = "desktop";
  }

  let baseCellPx: number;
  if (profileKind === "chromebook-giga") {
    const smallDensityScreen = sw <= 1440 && safeDpr <= 1.3;
    baseCellPx = smallDensityScreen ? 60 : 56;
  } else if (profileKind === "tablet") {
    baseCellPx = 56;
  } else if (profileKind === "mobile") {
    baseCellPx = 46;
  } else {
    baseCellPx = 52;
  }

  if (safeGrade <= 3) {
    baseCellPx += profileKind === "mobile" ? 2 : 3;
  }
  if (
    isTouchPreferred &&
    (profileKind === "chromebook-giga" || profileKind === "desktop")
  ) {
    baseCellPx += 2;
  }

  const minCellPx =
    profileKind === "mobile" ? 24 : profileKind === "tablet" ? 28 : 30;
  const maxCellPx = profileKind === "mobile" ? 64 : 84;

  return {
    profileKind,
    baseCellPx,
    minCellPx,
    maxCellPx,
    isTouchPreferred,
    isCompactHeight,
  };
}

export function analyzeWrittenGeometry(
  question: Question | null,
): WrittenGeometry {
  const ast = question?.expressionAST;
  if (!question?.written || !ast || !ast.op) {
    return EMPTY_GEOMETRY;
  }
  const opSymbol = ast.op;
  let aStr = "";
  let bStr = "";
  let av: ReturnType<typeof KZ.evaluate>;
  let bv: ReturnType<typeof KZ.evaluate>;
  let resultStr = "";
  try {
    av = KZ.evaluate(ast.args[0]);
    bv = KZ.evaluate(ast.args[1]);
    aStr = KZ.format(av, "decimal");
    bStr = KZ.format(bv, "decimal");
    if (opSymbol !== "/") {
      resultStr = KZ.format(KZ.evaluate(ast), "decimal");
    }
  } catch {
    return EMPTY_GEOMETRY;
  }

  if (opSymbol === "+" || opSymbol === "-") {
    const scale = Math.max(fracLength(aStr), fracLength(bStr));
    aStr = padDecimalPlaces(aStr, scale);
    bStr = padDecimalPlaces(bStr, scale);
  }

  const aDigits = stripPoint(aStr).length;
  const bDigits = stripPoint(bStr).length;
  const cols =
    opSymbol === "/" ? Math.max(2, aDigits) : Math.max(2, aDigits, bDigits);

  const hasDecimal =
    aStr.includes(".") ||
    bStr.includes(".") ||
    question.answerSpec.type === "decimal" ||
    Boolean(question.answerSpec.decimalRemainder) ||
    question.roundPlaces !== undefined;

  if (opSymbol === "/") {
    const quotientMode =
      question.answerSpec.type === "quotient" ||
      Boolean(question.integerQuotient);
    const divInfo = estimateDivisionSteps(av, bv, question, quotientMode);
    const divisorDigits = bStr.length;
    const prefixEm = Math.max(2.6, divisorDigits * 0.65 + 1.15);
    const topMarginCells = 0.42;
    const bottomMarginRows = divInfo.steps * 2 + 0.8;
    const leftMarginCells = 0.7;
    const rightExtraCols = Math.min(
      3,
      Math.max(divInfo.shiftRight, divInfo.decimalTailCols),
    );
    const rightMarginCells = 1.2 + rightExtraCols;
    const totalRowsNeeded = Number(
      (topMarginCells + 2 + bottomMarginRows).toFixed(2),
    );
    return {
      isWritten: true,
      operation: opSymbol,
      cols,
      divisorDigits,
      divisorText: bStr,
      hasDecimal,
      decimalShiftNeeded: divInfo.shiftRight > 0,
      multiplierDigits: 0,
      divisionSteps: divInfo.steps,
      leftOverflowCols: 0,
      rightExtraCols,
      prefixEm,
      topMarginCells,
      bottomMarginRows,
      leftMarginCells,
      rightMarginCells,
      totalRowsNeeded,
    };
  }

  const prefixEm = 1.3;
  if (opSymbol === "*") {
    const multiplierDigits = effectiveMultiplierDigits(bStr);
    const prodCoeffLen = aDigits + bDigits;
    const exactProdLen = stripPoint(resultStr).length;
    const leftOverflowCols = Math.max(
      0,
      Math.min(3, Math.max(exactProdLen, prodCoeffLen - 1) - cols),
    );
    const partialRows = multiplierDigits >= 2 ? multiplierDigits + 1 : 1;
    const topMarginCells = 0.88;
    const bottomMarginRows = partialRows + (hasDecimal ? 0.95 : 0.8);
    const leftMarginCells = 0.72 + Math.max(0, leftOverflowCols - 0.55);
    const rightMarginCells = hasDecimal ? 1.45 : 1.25;
    return {
      isWritten: true,
      operation: opSymbol,
      cols,
      divisorDigits: 0,
      divisorText: "",
      hasDecimal,
      decimalShiftNeeded: false,
      multiplierDigits,
      divisionSteps: 0,
      leftOverflowCols,
      rightExtraCols: 0,
      prefixEm,
      topMarginCells,
      bottomMarginRows,
      leftMarginCells,
      rightMarginCells,
      totalRowsNeeded: Number(
        (topMarginCells + 2 + bottomMarginRows).toFixed(2),
      ),
    };
  }

  const resultDigits = stripPoint(resultStr).length;
  const leftOverflowCols = Math.max(0, Math.min(2, resultDigits - cols));
  const topMarginCells = 0.92;
  const bottomMarginRows = 1.85;
  const leftMarginCells = 0.72 + Math.max(0, leftOverflowCols - 0.65);
  const rightMarginCells = hasDecimal ? 1.3 : 1.15;
  return {
    isWritten: true,
    operation: opSymbol,
    cols,
    divisorDigits: 0,
    divisorText: "",
    hasDecimal,
    decimalShiftNeeded: false,
    multiplierDigits: 0,
    divisionSteps: 0,
    leftOverflowCols,
    rightExtraCols: 0,
    prefixEm,
    topMarginCells,
    bottomMarginRows,
    leftMarginCells,
    rightMarginCells,
    totalRowsNeeded: Number((topMarginCells + 2 + bottomMarginRows).toFixed(2)),
  };
}

export function clampScratchpadBox(
  box: ScratchpadBoxRect,
  viewportW: number,
  viewportH: number,
): ScratchpadBoxRect {
  const vw = Math.max(240, Math.round(finiteOr(viewportW, 1280)));
  const vh = Math.max(200, Math.round(finiteOr(viewportH, 800)));
  const margin = viewportMargin(vw);
  const maxW = Math.max(220, vw - margin * 2);
  const maxH = Math.max(180, vh - margin * 2);
  const minW = Math.min(280, maxW);
  const minH = Math.min(220, maxH);
  const w = clamp(Math.round(box.w), minW, maxW);
  const h = clamp(Math.round(box.h), minH, maxH);
  const x = clamp(Math.round(box.x), margin, Math.max(margin, vw - w - margin));
  const y = clamp(Math.round(box.y), margin, Math.max(margin, vh - h - margin));
  return { x, y, w, h };
}

export function computeExpandedRect(
  viewportW: number,
  viewportH: number,
  anchor?: ScratchpadBoxRect | null,
): ScratchpadBoxRect {
  const vw = Math.max(240, Math.round(finiteOr(viewportW, 1280)));
  const vh = Math.max(200, Math.round(finiteOr(viewportH, 800)));
  const margin = viewportMargin(vw);
  const targetW =
    vw >= 760 ? Math.min(820, Math.round(vw * 0.72)) : vw - margin * 2;
  const targetH =
    vh >= 680 ? Math.min(640, Math.round(vh * 0.74)) : Math.round(vh * 0.68);
  return clampScratchpadBox(
    {
      x: anchor ? anchor.x : margin,
      y: anchor ? anchor.y : margin,
      w: targetW,
      h: targetH,
    },
    vw,
    vh,
  );
}

function estimateChromeHeight(boardW: number, vw: number): number {
  const headerH = vw >= 760 ? 47 : 45;
  const borderH = 4;
  if (boardW >= 540) return headerH + 49 + borderH;
  if (boardW >= 340) return headerH + 87 + borderH;
  return headerH + 124 + borderH;
}

function rowRatioForGeometry(geom: WrittenGeometry): number {
  if (!geom.isWritten) return 1.15;
  return geom.operation === "/" || geom.operation === "*" ? 1.13 : 1.16;
}

function measureStageForCell(
  cellPx: number,
  geom: WrittenGeometry,
): StageMetrics {
  const safeCell = Math.max(24, Math.round(cellPx));
  const rowPx = Math.round(safeCell * rowRatioForGeometry(geom));
  const fontPx = Math.max(17, Math.round(safeCell * 0.65));
  const hookWidthPx = Math.max(15, Math.round(safeCell * 0.54));
  const isDiv = geom.operation === "/";
  const prefixPaddingRightPx = isDiv
    ? hookWidthPx + 2
    : Math.max(5, Math.round(fontPx * 0.3));
  const prefixPx = Math.ceil(geom.prefixEm * fontPx + prefixPaddingRightPx);

  if (!geom.isWritten) {
    return {
      cellPx: safeCell,
      rowPx,
      fontPx,
      hookWidthPx,
      prefixPaddingRightPx,
      prefixPx: 0,
      padTopPx: Math.round(safeCell * 0.7),
      padLeftPx: Math.round(safeCell * 0.7),
      padRightPx: Math.round(safeCell * 0.7),
      reqStageW: 240,
      reqStageH: 180,
    };
  }

  const padTopPx = Math.max(16, Math.round(rowPx * geom.topMarginCells));
  const padLeftPx = Math.max(22, Math.round(safeCell * geom.leftMarginCells));
  const padRightPx = Math.max(28, Math.round(safeCell * geom.rightMarginCells));
  const boardBodyW = prefixPx + geom.cols * safeCell;
  const boardBodyH = (2 + geom.bottomMarginRows) * rowPx;
  return {
    cellPx: safeCell,
    rowPx,
    fontPx,
    hookWidthPx,
    prefixPaddingRightPx,
    prefixPx,
    padTopPx,
    padLeftPx,
    padRightPx,
    reqStageW: Math.ceil(padLeftPx + boardBodyW + padRightPx),
    reqStageH: Math.ceil(padTopPx + boardBodyH),
  };
}

function fitCellToStage(
  desiredCell: number,
  minCell: number,
  geom: WrittenGeometry,
  stageW: number,
  stageH: number,
): StageMetrics {
  const upper = Math.max(minCell, Math.round(desiredCell));
  for (let c = upper; c >= minCell; c--) {
    const m = measureStageForCell(c, geom);
    if (m.reqStageW <= stageW && m.reqStageH <= stageH) {
      return m;
    }
  }
  return measureStageForCell(minCell, geom);
}

function overlapAreaRect(box: ScratchpadBoxRect, r: ScreenRect | null): number {
  if (!r) return 0;
  const xOverlap = Math.max(
    0,
    Math.min(box.x + box.w, r.right) - Math.max(box.x, r.left),
  );
  const yOverlap = Math.max(
    0,
    Math.min(box.y + box.h, r.bottom) - Math.max(box.y, r.top),
  );
  return xOverlap * yOverlap;
}

function verticalOverlaps(
  y1: number,
  y2: number,
  r: ScreenRect | null,
): boolean {
  return Boolean(r && r.bottom > y1 && r.top < y2);
}

function availableRightLimit(
  xStart: number,
  yStart: number,
  yEnd: number,
  vw: number,
  margin: number,
  gap: number,
  obstacles: LayoutObstacles,
): number {
  let limit = vw - margin;
  for (const r of [obstacles.keypadRect, obstacles.submitRect]) {
    if (r && verticalOverlaps(yStart, yEnd, r) && r.left > xStart + 180) {
      limit = Math.min(limit, Math.round(r.left - gap));
    }
  }
  return Math.max(xStart + 220, limit);
}

function defaultBlankBoardSize(
  profileKind: DisplayProfileKind,
  vw: number,
  vh: number,
  stepScale: number,
): { w: number; h: number } {
  const margin = viewportMargin(vw);
  const baseW =
    profileKind === "chromebook-giga"
      ? 560
      : profileKind === "desktop"
        ? 560
        : profileKind === "tablet"
          ? 460
          : Math.min(358, vw - margin * 2);
  const baseH =
    profileKind === "chromebook-giga"
      ? 400
      : profileKind === "desktop"
        ? 390
        : profileKind === "tablet"
          ? 360
          : Math.min(280, Math.round(vh * 0.45));
  return {
    w: Math.round(baseW * stepScale),
    h: Math.round(baseH * stepScale),
  };
}

function buildWrittenCandidate(
  slotX: number,
  slotY: number,
  safeMaxW: number,
  safeMaxH: number,
  vw: number,
  vh: number,
  desiredCell: number,
  profile: DisplayProfile,
  geom: WrittenGeometry,
  sizeStep: ScratchpadSizeStep,
  obstacles: LayoutObstacles,
): PlacementCandidate {
  const margin = viewportMargin(vw);
  const allowExpandPastSafe = sizeStep > 0;
  const maxBoardW = allowExpandPastSafe ? vw - margin * 2 : safeMaxW;
  const maxBoardH = allowExpandPastSafe ? vh - margin * 2 : safeMaxH;

  let chosenMetrics = measureStageForCell(desiredCell, geom);
  let targetW = chosenMetrics.reqStageW + 4;
  let targetH = chosenMetrics.reqStageH + estimateChromeHeight(targetW, vw);

  const comfortMinW =
    vw >= 760
      ? Math.min(safeMaxW, profile.profileKind === "tablet" ? 420 : 540)
      : Math.min(safeMaxW, vw - margin * 2);
  if (targetW < comfortMinW) {
    targetW = comfortMinW;
    targetH = chosenMetrics.reqStageH + estimateChromeHeight(targetW, vw);
  }

  if (targetW > maxBoardW || targetH > maxBoardH) {
    const availW = Math.max(220, maxBoardW);
    const availH = Math.max(180, maxBoardH);
    const estChrome = estimateChromeHeight(availW, vw);
    chosenMetrics = fitCellToStage(
      desiredCell,
      profile.minCellPx,
      geom,
      availW - 4,
      Math.max(110, availH - estChrome),
    );
    targetW = clamp(
      Math.max(chosenMetrics.reqStageW + 4, Math.min(comfortMinW, availW)),
      Math.min(280, availW),
      availW,
    );
    const finalChrome = estimateChromeHeight(targetW, vw);
    chosenMetrics = fitCellToStage(
      chosenMetrics.cellPx,
      profile.minCellPx,
      geom,
      targetW - 4,
      Math.max(110, availH - finalChrome),
    );
    targetH = clamp(
      chosenMetrics.reqStageH + finalChrome,
      Math.min(220, availH),
      availH,
    );
  } else {
    const singleRowMinW = Math.min(safeMaxW, 540);
    if (targetW < singleRowMinW && profile.profileKind !== "mobile") {
      const altW = singleRowMinW;
      const altH = chosenMetrics.reqStageH + estimateChromeHeight(altW, vw);
      if (altH <= safeMaxH) {
        targetW = altW;
        targetH = altH;
      }
    }
    if (
      profile.profileKind === "chromebook-giga" &&
      targetH < Math.min(safeMaxH, 430)
    ) {
      targetH = Math.min(safeMaxH, Math.max(targetH, 420));
    }
  }

  const rect = clampScratchpadBox(
    { x: slotX, y: slotY, w: targetW, h: targetH },
    vw,
    vh,
  );
  const ansOv = overlapAreaRect(rect, obstacles.answerRect);
  const subOv = overlapAreaRect(rect, obstacles.submitRect);
  const keyOv = overlapAreaRect(rect, obstacles.keypadRect);
  const probOv = overlapAreaRect(rect, obstacles.problemRect);
  const cellDeficit = Math.max(0, desiredCell - chosenMetrics.cellPx);
  const comfortableRatio = chosenMetrics.cellPx / Math.max(1, desiredCell);
  const deficitPenalty =
    comfortableRatio >= 0.82 && chosenMetrics.cellPx >= 46
      ? cellDeficit * 400
      : cellDeficit * 6000;
  const score =
    ansOv * 100 +
    subOv * 80 +
    keyOv * 60 +
    deficitPenalty +
    probOv * 2 +
    rect.y * 0.05;

  return { rect, metrics: chosenMetrics, score };
}

function buildBlankCandidate(
  slotX: number,
  slotY: number,
  safeMaxW: number,
  safeMaxH: number,
  vw: number,
  vh: number,
  targetW: number,
  targetH: number,
  metrics: StageMetrics,
  sizeStep: ScratchpadSizeStep,
  obstacles: LayoutObstacles,
): PlacementCandidate {
  const margin = viewportMargin(vw);
  const maxW = sizeStep > 0 ? vw - margin * 2 : safeMaxW;
  const maxH = sizeStep > 0 ? vh - margin * 2 : safeMaxH;
  const rect = clampScratchpadBox(
    {
      x: slotX,
      y: slotY,
      w: Math.min(targetW, maxW),
      h: Math.min(targetH, maxH),
    },
    vw,
    vh,
  );
  const score =
    overlapAreaRect(rect, obstacles.answerRect) * 100 +
    overlapAreaRect(rect, obstacles.submitRect) * 80 +
    overlapAreaRect(rect, obstacles.keypadRect) * 60 +
    overlapAreaRect(rect, obstacles.problemRect) * 2 +
    Math.max(0, targetW * targetH - rect.w * rect.h) * 0.5;
  return { rect, metrics, score };
}

function collectSafeSlots(
  vw: number,
  vh: number,
  obstacles: LayoutObstacles,
  profileKind: DisplayProfileKind,
  isWritten: boolean,
): readonly { x: number; y: number; maxW: number; maxH: number }[] {
  const margin = viewportMargin(vw);
  const gap = viewportGap(vw);
  const slots: { x: number; y: number; maxW: number; maxH: number }[] = [];
  const fullW = vw - margin * 2;
  const fullH = vh - margin * 2;

  const ansTop = obstacles.answerRect
    ? Math.floor(obstacles.answerRect.top - gap)
    : vh - margin;
  const topMaxH =
    ansTop - margin >= 200
      ? profileKind === "mobile" && !isWritten
        ? Math.min(ansTop - margin, Math.round(vh * 0.48))
        : ansTop - margin
      : fullH;
  const topRight = availableRightLimit(
    margin,
    margin,
    margin + topMaxH,
    vw,
    margin,
    gap,
    obstacles,
  );
  slots.push({
    x: margin,
    y: margin,
    maxW: Math.max(220, topRight - margin),
    maxH: Math.max(180, topMaxH),
  });

  if (obstacles.problemRect && vw >= 1400) {
    const clearProblemW = Math.floor(obstacles.problemRect.left - gap - margin);
    if (clearProblemW >= 420) {
      slots.push({
        x: margin,
        y: margin,
        maxW: Math.min(clearProblemW, Math.max(220, topRight - margin)),
        maxH: Math.max(180, topMaxH),
      });
    }
  }

  if (obstacles.answerRect && vw >= 1400) {
    const leftClearW = Math.floor(obstacles.answerRect.left - gap - margin);
    if (leftClearW >= 360) {
      slots.push({
        x: margin,
        y: margin,
        maxW: leftClearW,
        maxH: fullH,
      });
    }
  }

  if (obstacles.answerRect) {
    const belowY = Math.ceil(obstacles.answerRect.bottom + gap);
    const belowH = vh - margin - belowY;
    if (belowH >= 240) {
      const xs = [margin];
      const alignedX = Math.max(
        margin,
        Math.round(obstacles.answerRect.left - 40),
      );
      if (alignedX > margin + 20) xs.push(alignedX);
      for (const sx of xs) {
        const rightLim = availableRightLimit(
          sx,
          belowY,
          vh - margin,
          vw,
          margin,
          gap,
          obstacles,
        );
        if (rightLim - sx >= 280) {
          slots.push({
            x: sx,
            y: belowY,
            maxW: rightLim - sx,
            maxH: belowH,
          });
        }
      }
    }
  }

  if (profileKind !== "mobile" && topMaxH >= 240) {
    const rightX = Math.max(margin, vw - margin - Math.min(540, fullW));
    const rightLim = availableRightLimit(
      rightX,
      margin,
      margin + topMaxH,
      vw,
      margin,
      gap,
      obstacles,
    );
    if (rightLim - rightX >= 280) {
      slots.push({
        x: rightX,
        y: margin,
        maxW: rightLim - rightX,
        maxH: topMaxH,
      });
    }
  }

  return slots;
}

function selectAutoCandidate(
  vw: number,
  vh: number,
  targetCell: number,
  stepScale: number,
  sizeStep: ScratchpadSizeStep,
  profile: DisplayProfile,
  geom: WrittenGeometry,
  obstacles: LayoutObstacles,
): { rect: ScratchpadBoxRect; metrics: StageMetrics } {
  const slots = collectSafeSlots(
    vw,
    vh,
    obstacles,
    profile.profileKind,
    geom.isWritten,
  );
  const blankSize = defaultBlankBoardSize(
    profile.profileKind,
    vw,
    vh,
    stepScale,
  );
  const blankMetrics = measureStageForCell(targetCell, geom);
  let best: PlacementCandidate | null = null;
  for (const slot of slots) {
    const candidate = geom.isWritten
      ? buildWrittenCandidate(
          slot.x,
          slot.y,
          slot.maxW,
          slot.maxH,
          vw,
          vh,
          targetCell,
          profile,
          geom,
          sizeStep,
          obstacles,
        )
      : buildBlankCandidate(
          slot.x,
          slot.y,
          slot.maxW,
          slot.maxH,
          vw,
          vh,
          blankSize.w,
          blankSize.h,
          blankMetrics,
          sizeStep,
          obstacles,
        );
    if (!best || candidate.score < best.score) {
      best = candidate;
    }
  }
  if (best) {
    return { rect: best.rect, metrics: best.metrics };
  }
  return {
    rect: clampScratchpadBox(
      { x: 12, y: 12, w: blankSize.w, h: blankSize.h },
      vw,
      vh,
    ),
    metrics: blankMetrics,
  };
}

function stepTargetCell(
  baseCell: number,
  sizeStep: ScratchpadSizeStep,
  minCell: number,
  maxCell: number,
): number {
  if (sizeStep === 0) return clamp(baseCell, minCell, maxCell);
  const scaled = Math.round(baseCell * STEP_SCALES[sizeStep]);
  if (sizeStep < 0) {
    const cap = sizeStep === -1 ? baseCell - 2 : baseCell - 5;
    return clamp(Math.min(scaled, cap), minCell, maxCell);
  }
  const floor = sizeStep === 1 ? baseCell + 2 : baseCell + 5;
  return clamp(Math.max(scaled, floor), minCell, maxCell);
}

export function computeScratchpadLayout(
  input: ScratchpadLayoutInput,
): ScratchpadLayoutPlan {
  const vw = Math.max(240, Math.round(finiteOr(input.display.viewportW, 1280)));
  const vh = Math.max(200, Math.round(finiteOr(input.display.viewportH, 800)));
  const sizeStep = normalizeSizeStep(input.sizeStep);
  const stepScale = STEP_SCALES[sizeStep];
  const profile = classifyDisplayProfile(input.display, input.grade);
  const geom = analyzeWrittenGeometry(input.question);

  let chosenRect: ScratchpadBoxRect;
  let chosenMetrics: StageMetrics;

  if (input.expanded || (input.userPositioned && input.currentRect)) {
    const fixedBox = input.expanded
      ? computeExpandedRect(vw, vh, input.currentRect)
      : clampScratchpadBox(
          input.currentRect ?? { x: 12, y: 12, w: 512, h: 388 },
          vw,
          vh,
        );
    chosenRect = fixedBox;
    const chromeH = estimateChromeHeight(fixedBox.w, vw);
    const stageW = Math.max(180, fixedBox.w - 4);
    const stageH = Math.max(110, fixedBox.h - chromeH);
    const step0Metrics = geom.isWritten
      ? fitCellToStage(
          profile.baseCellPx,
          profile.minCellPx,
          geom,
          stageW,
          stageH,
        )
      : measureStageForCell(profile.baseCellPx, geom);
    const steppedCell = stepTargetCell(
      step0Metrics.cellPx,
      sizeStep,
      profile.minCellPx,
      profile.maxCellPx,
    );
    chosenMetrics = geom.isWritten
      ? fitCellToStage(steppedCell, profile.minCellPx, geom, stageW, stageH)
      : measureStageForCell(steppedCell, geom);
  } else {
    const baseAuto = selectAutoCandidate(
      vw,
      vh,
      clamp(profile.baseCellPx, profile.minCellPx, profile.maxCellPx),
      1,
      0,
      profile,
      geom,
      input.obstacles,
    );
    if (sizeStep === 0) {
      chosenRect = baseAuto.rect;
      chosenMetrics = baseAuto.metrics;
    } else {
      const steppedCell = stepTargetCell(
        baseAuto.metrics.cellPx,
        sizeStep,
        profile.minCellPx,
        profile.maxCellPx,
      );
      const stepped = selectAutoCandidate(
        vw,
        vh,
        steppedCell,
        stepScale,
        sizeStep,
        profile,
        geom,
        input.obstacles,
      );
      chosenRect = stepped.rect;
      chosenMetrics = stepped.metrics;
    }
  }

  const cellPx = chosenMetrics.cellPx;
  const penWidthPx = Number(clamp(cellPx * 0.068, 2.5, 5.5).toFixed(1));
  const eraserWidthPx = Math.round(clamp(cellPx * 0.48, 16, 36));
  const dotPitchPx = Math.max(14, Math.round(cellPx / 2));
  const effectiveScale = Number((cellPx / BASELINE_CELL_PX).toFixed(3));

  return {
    rect: chosenRect,
    cellPx,
    rowPx: chosenMetrics.rowPx,
    fontPx: chosenMetrics.fontPx,
    hookWidthPx: chosenMetrics.hookWidthPx,
    prefixPaddingRightPx: chosenMetrics.prefixPaddingRightPx,
    padTopPx: chosenMetrics.padTopPx,
    padLeftPx: chosenMetrics.padLeftPx,
    padRightPx: chosenMetrics.padRightPx,
    penWidthPx,
    eraserWidthPx,
    dotPitchPx,
    profileKind: profile.profileKind,
    effectiveScale,
    stepScale,
    sizeStep,
    cols: geom.cols,
    totalRowsNeeded: geom.totalRowsNeeded,
    isWritten: geom.isWritten,
    geometry: geom,
  };
}
