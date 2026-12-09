import { completeSolution } from "../fixtures/support-navigation.mjs";
import { test, expect } from "@playwright/test";
import { pathToFileURL } from "node:url";
import { K, Language, htmlPath } from "../../scripts/load-inline-core.mjs";
import { rawAnswer } from "../../scripts/independent-math-oracle.mjs";
import { representatives } from "../fixtures/representatives.mjs";

const url = pathToFileURL(htmlPath).href;
const fixtures = representatives(K);
let visitCount = 0;

const snapshot = (page) => page.evaluate(() => window.kazoheTest.snapshot());

async function openPlay(page, id, extra = {}) {
  const opts = {
    seed: 20260925,
    initialConfig: { selectedIds: [id], mode: "practice", quantity: 10 },
    ...(fixtures[id] ? { fixedQuestion: fixtures[id].question } : {}),
    ...extra,
  };
  await page.goto(
    url +
      `?scratchpad=${encodeURIComponent(id)}&n=${++visitCount}#` +
      encodeURIComponent(JSON.stringify(opts)),
  );
  if (await page.getByTestId("skip").isVisible()) {
    await page.getByTestId("skip").click();
  }
  await page.getByTestId("start").click();
}

async function drawLineOnCanvas(page, fromRatio, toRatio, steps = 8) {
  const box = await page.getByTestId("scratchpad-canvas").boundingBox();
  expect(box).not.toBeNull();
  const x1 = box.x + box.width * fromRatio[0];
  const y1 = box.y + box.height * fromRatio[1];
  const x2 = box.x + box.width * toRatio[0];
  const y2 = box.y + box.height * toRatio[1];
  await page.mouse.move(x1, y1);
  await page.mouse.down();
  await page.mouse.move(x2, y2, { steps });
  await page.mouse.up();
}

async function drawAtStageOffset(page, fromPx, toPx, steps = 8) {
  const box = await page.getByTestId("scratchpad-canvas").boundingBox();
  expect(box).not.toBeNull();
  await page.mouse.move(box.x + fromPx[0], box.y + fromPx[1]);
  await page.mouse.down();
  await page.mouse.move(box.x + toPx[0], box.y + toPx[1], { steps });
  await page.mouse.up();
}

async function canvasPixelStats(page) {
  return page.getByTestId("scratchpad-canvas").evaluate((canvas) => {
    const ctx = canvas.getContext("2d");
    const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
    let opaque = 0;
    let black = 0;
    let red = 0;
    let blue = 0;
    for (let i = 0; i < data.length; i += 4) {
      const a = data[i + 3];
      if (a < 20) continue;
      opaque++;
      const r = data[i];
      const g = data[i + 1];
      const b = data[i + 2];
      if (r < 90 && g < 90 && b < 90) black++;
      else if (r > 150 && g < 90 && b < 90) red++;
      else if (b > 130 && r < 90) blue++;
    }
    return { opaque, black, red, blue };
  });
}

async function sampleRegionOpaque(page, cssX, cssY, radius = 10) {
  return page.getByTestId("scratchpad-canvas").evaluate(
    (canvas, { x, y, r }) => {
      const ctx = canvas.getContext("2d");
      const bounds = canvas.getBoundingClientRect();
      const scaleX = canvas.width / Math.max(1, bounds.width);
      const scaleY = canvas.height / Math.max(1, bounds.height);
      const sx = Math.max(0, Math.floor((x - r) * scaleX));
      const sy = Math.max(0, Math.floor((y - r) * scaleY));
      const sw = Math.min(canvas.width - sx, Math.ceil(r * 2 * scaleX));
      const sh = Math.min(canvas.height - sy, Math.ceil(r * 2 * scaleY));
      if (sw <= 0 || sh <= 0) return 0;
      const { data } = ctx.getImageData(sx, sy, sw, sh);
      let count = 0;
      for (let i = 3; i < data.length; i += 4) {
        if (data[i] >= 20) count++;
      }
      return count;
    },
    { x: cssX, y: cssY, r: radius },
  );
}

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    if (location.protocol !== "file:") return;
    localStorage.clear();
    window.__KAZOHE_TEST__ = JSON.parse(
      decodeURIComponent(location.hash.slice(1) || "%7B%7D"),
    );
  });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.route(/^https?:/, (route) => {
    errors.push(route.request().url());
    return route.abort();
  });
  page.__errors = errors;
});

test.afterEach(async ({ page }) => {
  expect(page.__errors).toEqual([]);
});

test("non-modal scratchpad stays open while entering multi-field answers and survives wrong-answer re-renders", async ({
  page,
}) => {
  await page.clock.install();
  await page.setViewportSize({ width: 1280, height: 800 });
  await openPlay(page, "G4-C07");

  const toggle = page.getByTestId("scratchpad-toggle");
  await expect(toggle).toHaveAttribute("aria-pressed", "false");
  await expect(page.getByTestId("scratchpad")).toBeHidden();

  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByTestId("scratchpad")).toBeVisible();

  const initialRect = await page.getByTestId("scratchpad").boundingBox();
  const answerRect = await page.getByTestId("answer").boundingBox();
  const submitRect = await page.getByTestId("submit").boundingBox();
  const overlap = (a, b) =>
    Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)) *
    Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y));
  expect(overlap(initialRect, answerRect)).toBe(0);
  expect(overlap(initialRect, submitRect)).toBe(0);

  await drawLineOnCanvas(page, [0.25, 0.72], [0.75, 0.72]);
  const beforeWrong = await canvasPixelStats(page);
  expect(beforeWrong.opaque).toBeGreaterThan(40);

  // Enter quotient via keyboard and remainder via next-field + on-screen keypad while board is open.
  await page.getByTestId("answer-quotient").click();
  await page.keyboard.type("99");
  await page.getByTestId("next-field").click();
  await expect(page.getByTestId("answer-remainder")).toBeFocused();
  await page.locator('[data-key="1"]').click();
  await expect(page.getByTestId("answer-quotient")).toHaveValue("99");
  await expect(page.getByTestId("answer-remainder")).toHaveValue("1");

  // Submit wrong answer: #app re-renders, but board position, size and drawing remain intact.
  await page.getByTestId("submit").click();
  await page.clock.runFor(420);
  await expect(page.getByTestId("scratchpad")).toBeVisible();
  const afterWrongRect = await page.getByTestId("scratchpad").boundingBox();
  expect(Math.abs(afterWrongRect.x - initialRect.x)).toBeLessThanOrEqual(1);
  expect(Math.abs(afterWrongRect.y - initialRect.y)).toBeLessThanOrEqual(1);
  expect((await canvasPixelStats(page)).opaque).toBe(beforeWrong.opaque);

  // Close and reopen on the same question preserves strokes.
  await page.getByTestId("scratchpad-close").click();
  await expect(page.getByTestId("scratchpad")).toBeHidden();
  await expect(toggle).toHaveAttribute("aria-pressed", "false");
  await toggle.click();
  await expect(page.getByTestId("scratchpad")).toBeVisible();
  expect((await canvasPixelStats(page)).opaque).toBe(beforeWrong.opaque);

  // Escape inside scratchpad closes it cleanly and returns focus to toggle.
  await page.getByTestId("scratchpad-tool-pen").focus();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("scratchpad")).toBeHidden();
  await expect(toggle).toBeFocused();

  // Reopen and submit the real answer while board stays visible.
  await toggle.click();
  const q = (await snapshot(page)).run.currentQuestion;
  const expected = rawAnswer(q);
  await page.getByTestId("answer-quotient").fill(String(expected.quotient));
  await page.getByTestId("answer-remainder").fill(String(expected.remainder));
  await page.getByTestId("submit").click();
  expect((await snapshot(page)).run.records[0].terminal).toBe("correct");
});

test("pen colors, eraser, undo and clear operate at canvas pixel level without erasing written background", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await openPlay(page, "G3-C02");
  await page.getByTestId("scratchpad-toggle").click();

  await expect(page.getByTestId("scratchpad-written-board")).toBeVisible();
  await expect(page.getByTestId("scratchpad-undo")).toBeDisabled();
  await expect(page.getByTestId("scratchpad-clear")).toBeDisabled();
  expect((await canvasPixelStats(page)).opaque).toBe(0);

  // Stroke 1: Black pen
  await drawLineOnCanvas(page, [0.15, 0.72], [0.85, 0.72]);
  const s1 = await canvasPixelStats(page);
  expect(s1.black).toBeGreaterThan(40);
  await expect(page.getByTestId("scratchpad-undo")).toBeEnabled();
  await expect(page.getByTestId("scratchpad-clear")).toBeEnabled();

  // Stroke 2: Red pen
  await page.getByTestId("scratchpad-color-red").click();
  await expect(page.getByTestId("scratchpad-color-red")).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(page.getByTestId("scratchpad-color-black")).toHaveAttribute(
    "aria-pressed",
    "false",
  );
  await drawLineOnCanvas(page, [0.15, 0.8], [0.85, 0.8]);
  const s2 = await canvasPixelStats(page);
  expect(s2.red).toBeGreaterThan(40);
  expect(s2.opaque).toBeGreaterThan(s1.opaque);

  // Stroke 3: Blue pen
  await page.getByTestId("scratchpad-color-blue").click();
  await expect(page.getByTestId("scratchpad-color-blue")).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await drawLineOnCanvas(page, [0.15, 0.88], [0.85, 0.88]);
  const s3 = await canvasPixelStats(page);
  expect(s3.blue).toBeGreaterThan(40);
  expect(s3.opaque).toBeGreaterThan(s2.opaque);

  // Eraser removes part of the black stroke while written arithmetic stays intact.
  await page.getByTestId("scratchpad-tool-eraser").click();
  await expect(page.getByTestId("scratchpad-tool-eraser")).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await drawLineOnCanvas(page, [0.3, 0.72], [0.7, 0.72]);
  const afterErase = await canvasPixelStats(page);
  expect(afterErase.opaque).toBeLessThan(s3.opaque);
  expect(afterErase.red).toBeGreaterThan(30);
  expect(afterErase.blue).toBeGreaterThan(30);
  await expect(page.getByTestId("scratchpad-written-board")).toBeVisible();

  // Undo restores erased pixels.
  await page.getByTestId("scratchpad-undo").click();
  expect((await canvasPixelStats(page)).opaque).toBe(s3.opaque);

  // Clear all wipes hand-drawn ink only; written background remains intact.
  await page.getByTestId("scratchpad-clear").click();
  expect((await canvasPixelStats(page)).opaque).toBe(0);
  await expect(page.getByTestId("scratchpad-clear")).toBeDisabled();
  await expect(page.getByTestId("scratchpad-undo")).toBeEnabled();
  await expect(page.getByTestId("scratchpad-written-board")).toBeVisible();

  // Undo after clear restores all strokes.
  await page.getByTestId("scratchpad-undo").click();
  expect((await canvasPixelStats(page)).opaque).toBe(s3.opaque);

  // Picking a color while eraser is active returns automatically to pen tool.
  await page.getByTestId("scratchpad-tool-eraser").click();
  await page.getByTestId("scratchpad-color-red").click();
  await expect(page.getByTestId("scratchpad-tool-pen")).toHaveAttribute(
    "aria-pressed",
    "true",
  );
});

test("drag move, corner resize, wide toggle and viewport clamping keep strokes aligned with written board", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await openPlay(page, "G3-C07");
  await page.getByTestId("scratchpad-toggle").click();

  const stageBefore = await page.getByTestId("scratchpad-stage").boundingBox();
  const writtenBefore = await page
    .getByTestId("scratchpad-written-board")
    .boundingBox();
  const relWrittenX = writtenBefore.x - stageBefore.x;
  const relWrittenY = writtenBefore.y - stageBefore.y;

  // Draw a mark right over the written arithmetic's top-left digit area.
  const markX = Math.round(relWrittenX + 45);
  const markY = Math.round(relWrittenY + 18);
  await drawAtStageOffset(
    page,
    [markX - 10, markY - 8],
    [markX + 10, markY + 8],
  );
  expect(await sampleRegionOpaque(page, markX, markY, 12)).toBeGreaterThan(20);

  // Drag header by (+120, +60).
  const box0 = await page.getByTestId("scratchpad").boundingBox();
  const header0 = await page.getByTestId("scratchpad-header").boundingBox();
  await page.mouse.move(header0.x + 60, header0.y + header0.height / 2);
  await page.mouse.down();
  await page.mouse.move(header0.x + 180, header0.y + header0.height / 2 + 60, {
    steps: 6,
  });
  await page.mouse.up();
  const boxMoved = await page.getByTestId("scratchpad").boundingBox();
  expect(boxMoved.x).toBeGreaterThan(box0.x + 60);
  expect(boxMoved.y).toBeGreaterThan(box0.y + 30);

  // Extreme drag must clamp cleanly inside the viewport.
  const headerMoved = await page.getByTestId("scratchpad-header").boundingBox();
  await page.mouse.move(headerMoved.x + 40, headerMoved.y + 12);
  await page.mouse.down();
  await page.mouse.move(3000, 3000, { steps: 5 });
  await page.mouse.up();
  const boxClamped = await page.getByTestId("scratchpad").boundingBox();
  expect(boxClamped.x).toBeGreaterThanOrEqual(0);
  expect(boxClamped.y).toBeGreaterThanOrEqual(0);
  expect(boxClamped.x + boxClamped.width).toBeLessThanOrEqual(1280);
  expect(boxClamped.y + boxClamped.height).toBeLessThanOrEqual(800);

  // Move back near top-left and resize from bottom-right corner.
  const headerClamped = await page
    .getByTestId("scratchpad-header")
    .boundingBox();
  await page.mouse.move(headerClamped.x + 40, headerClamped.y + 12);
  await page.mouse.down();
  await page.mouse.move(60, 40, { steps: 5 });
  await page.mouse.up();

  const beforeResize = await page.getByTestId("scratchpad").boundingBox();
  const handle = await page.getByTestId("scratchpad-resize").boundingBox();
  await page.mouse.move(
    handle.x + handle.width / 2,
    handle.y + handle.height / 2,
  );
  await page.mouse.down();
  await page.mouse.move(
    handle.x + handle.width / 2 + 130,
    handle.y + handle.height / 2 + 90,
    { steps: 6 },
  );
  await page.mouse.up();
  const afterResize = await page.getByTestId("scratchpad").boundingBox();
  expect(afterResize.width).toBeGreaterThan(beforeResize.width + 90);
  expect(afterResize.height).toBeGreaterThan(beforeResize.height + 60);

  // Verify zero drift between written board and drawn mark after corner resize.
  const stageAfter = await page.getByTestId("scratchpad-stage").boundingBox();
  const writtenAfter = await page
    .getByTestId("scratchpad-written-board")
    .boundingBox();
  expect(
    Math.abs(writtenAfter.x - stageAfter.x - relWrittenX),
  ).toBeLessThanOrEqual(1);
  expect(
    Math.abs(writtenAfter.y - stageAfter.y - relWrittenY),
  ).toBeLessThanOrEqual(1);
  expect(await sampleRegionOpaque(page, markX, markY, 12)).toBeGreaterThan(20);

  // Wide / normal size toggle preserves strokes and alignment.
  await page.getByTestId("scratchpad-expand").click();
  await expect(page.getByTestId("scratchpad-expand")).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  const wideBox = await page.getByTestId("scratchpad").boundingBox();
  expect(wideBox.width).toBeGreaterThan(afterResize.width);
  expect(await sampleRegionOpaque(page, markX, markY, 12)).toBeGreaterThan(20);

  await page.getByTestId("scratchpad-expand").click();
  await expect(page.getByTestId("scratchpad-expand")).toHaveAttribute(
    "aria-pressed",
    "false",
  );
  const restoredBox = await page.getByTestId("scratchpad").boundingBox();
  expect(Math.abs(restoredBox.width - afterResize.width)).toBeLessThanOrEqual(
    2,
  );
  expect(await sampleRegionOpaque(page, markX, markY, 12)).toBeGreaterThan(20);

  // Shrinking the browser viewport clamps the board inside the viewport without losing ink.
  await page.setViewportSize({ width: 375, height: 667 });
  const mobileBox = await page.getByTestId("scratchpad").boundingBox();
  expect(mobileBox.x).toBeGreaterThanOrEqual(0);
  expect(mobileBox.y).toBeGreaterThanOrEqual(0);
  expect(mobileBox.x + mobileBox.width).toBeLessThanOrEqual(375);
  expect(mobileBox.y + mobileBox.height).toBeLessThanOrEqual(667);
  expect(await sampleRegionOpaque(page, markX, markY, 12)).toBeGreaterThan(20);
});

test("written freeboard covers integer and decimal +, -, *, / with ample margins, and non-written opens blank", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const writtenIds = [
    "G2-C02",
    "G3-C02",
    "G3-C07",
    "G4-C07",
    "G4-C08",
    "G4-C09",
    "G5-C02",
    "G5-C04",
  ];
  for (const id of writtenIds) {
    await openPlay(page, id);
    await page.getByTestId("scratchpad-toggle").click();
    await expect(page.getByTestId("scratchpad")).toHaveAttribute(
      "data-scratchpad-mode",
      "written",
    );
    const bgPointer = await page
      .getByTestId("scratchpad-bg")
      .evaluate((n) => getComputedStyle(n).pointerEvents);
    expect(bgPointer, id).toBe("none");

    const stage = await page.getByTestId("scratchpad-stage").boundingBox();
    const board = await page
      .getByTestId("scratchpad-written-board")
      .boundingBox();
    const isDiv = fixtures[id].question.expressionAST.op === "/";
    expect(board.x - stage.x, id + " left margin").toBeGreaterThanOrEqual(36);
    expect(
      stage.x + stage.width - (board.x + board.width),
      id + " right margin",
    ).toBeGreaterThanOrEqual(40);
    expect(board.y - stage.y, id + " top margin").toBeGreaterThanOrEqual(
      isDiv ? 20 : 40,
    );
    expect(
      stage.y + stage.height - (board.y + board.height),
      id + " bottom margin",
    ).toBeGreaterThanOrEqual(80);
  }

  // Non-written question opens a clean blank freeboard without written board background.
  await openPlay(page, "G1-C03");
  await page.getByTestId("scratchpad-toggle").click();
  await expect(page.getByTestId("scratchpad")).toHaveAttribute(
    "data-scratchpad-mode",
    "blank",
  );
  await expect(page.getByTestId("scratchpad-written-board")).toHaveCount(0);
  await drawLineOnCanvas(page, [0.2, 0.5], [0.8, 0.5]);
  expect((await canvasPixelStats(page)).opaque).toBeGreaterThan(40);
});

test("state transitions: next question clears and stays open, pause/hint/solution hide temporarily, result closes, clock keeps running", async ({
  page,
}) => {
  await page.clock.install();
  await page.setViewportSize({ width: 1280, height: 800 });
  await openPlay(page, "G3-C01", {
    initialConfig: {
      selectedIds: ["G3-C01", "G1-C03"],
      mode: "time",
      timeLimitMs: 60000,
    },
    fixedQuestion: fixtures["G3-C01"].question,
  });

  await page.getByTestId("scratchpad-toggle").click();
  await expect(page.getByTestId("scratchpad")).toBeVisible();
  await expect(page.getByTestId("scratchpad")).toHaveAttribute(
    "data-scratchpad-mode",
    "written",
  );
  await drawLineOnCanvas(page, [0.2, 0.75], [0.75, 0.75]);
  const drawnCount = (await canvasPixelStats(page)).opaque;
  expect(drawnCount).toBeGreaterThan(40);

  // Time-attack remaining time keeps running while scratchpad is open.
  const tBefore = (await snapshot(page)).run.activeTimeRemainingMs;
  await page.clock.runFor(3000);
  const tAfter = (await snapshot(page)).run.activeTimeRemainingMs;
  expect(tAfter).toBeLessThan(tBefore - 1500);

  // Pause hides board temporarily; resume restores it with strokes intact.
  await page.getByTestId("pause").click();
  await expect(page.getByTestId("scratchpad")).toBeHidden();
  await page.getByTestId("resume").click();
  await expect(page.getByTestId("scratchpad")).toBeVisible();
  expect((await canvasPixelStats(page)).opaque).toBe(drawnCount);

  // Hint screen hides board temporarily; continue restores it with strokes intact.
  for (let i = 0; i < 2; i++) {
    await page.getByTestId("answer-value").fill("999999");
    await page.getByTestId("submit").click();
    await page.clock.runFor(420);
  }
  await expect(page.getByTestId("hint-continue")).toBeVisible();
  await expect(page.getByTestId("scratchpad")).toBeHidden();
  await page.getByTestId("hint-continue").click();
  await expect(page.getByTestId("scratchpad")).toBeVisible();
  expect((await canvasPixelStats(page)).opaque).toBe(drawnCount);

  // Advancing to the next question clears strokes and keeps the board open for the next question.
  const q1 = (await snapshot(page)).run.currentQuestion;
  await page.getByTestId("answer-value").fill(String(rawAnswer(q1).value));
  await page.getByTestId("submit").click();
  await page.clock.runFor(820);
  const q2 = (await snapshot(page)).run.currentQuestion;
  expect(q2.questionId).not.toBe(q1.questionId);
  await expect(page.getByTestId("scratchpad")).toBeVisible();
  expect((await canvasPixelStats(page)).opaque).toBe(0);
  await expect(page.getByTestId("scratchpad")).toHaveAttribute(
    "data-scratchpad-mode",
    q2.written ? "written" : "blank",
  );

  // Draw on Q2, open Help (solution reading) -> hidden temporarily -> next moves to Q3 cleared.
  await drawLineOnCanvas(page, [0.2, 0.7], [0.7, 0.7]);
  expect((await canvasPixelStats(page)).opaque).toBeGreaterThan(30);
  await page.getByTestId("help").click();
  await expect(page.getByTestId("scratchpad")).toBeHidden();
  await completeSolution(page);
  await page.getByTestId("next").click();
  await expect(page.getByTestId("scratchpad")).toBeVisible();
  expect((await canvasPixelStats(page)).opaque).toBe(0);

  // Ending to result screen closes and clears the board; save format stays v0.2-compatible.
  await page.getByTestId("end").click();
  await page.getByTestId("confirm-accept").click();
  await expect(page.getByTestId("result")).toBeVisible();
  await expect(page.getByTestId("scratchpad")).toBeHidden();
  const saved = (await snapshot(page)).saved;
  expect(() => K.validateBackup(JSON.stringify(saved))).not.toThrow();
  expect(saved.appVersion).toBe("0.2");

  // Returning to menu keeps scratchpad closed.
  await page.getByTestId("menu").click();
  await expect(page.getByTestId("scratchpad")).toBeHidden();
});

test("grade 1-6 kanji rules and responsive layout at desktop, tablet and mobile widths", async ({
  page,
}) => {
  const gradeSamples = [
    [1, "G1-C03"],
    [2, "G2-C02"],
    [3, "G3-C07"],
    [4, "G4-C07"],
    [5, "G5-C04"],
    [6, "G6-C03"],
  ];

  const collectScratchpadTexts = async () =>
    page.evaluate(() => {
      const roots = [
        document.querySelector("#scratchpad-root"),
        document.querySelector('[data-testid="scratchpad-toggle"]'),
        document.querySelector("#announcer"),
      ].filter(Boolean);
      const texts = [];
      for (const node of roots) {
        texts.push(node.textContent || "");
        for (const el of node.querySelectorAll("[aria-label], [title]")) {
          if (el.getAttribute("aria-label")) {
            texts.push(el.getAttribute("aria-label"));
          }
          if (el.getAttribute("title")) {
            texts.push(el.getAttribute("title"));
          }
        }
        if (node.getAttribute("aria-label")) {
          texts.push(node.getAttribute("aria-label"));
        }
      }
      return texts;
    });

  await page.setViewportSize({ width: 1280, height: 800 });
  for (const [grade, id] of gradeSamples) {
    await openPlay(page, id);
    await page.getByTestId("scratchpad-toggle").click();
    await drawLineOnCanvas(page, [0.2, 0.7], [0.6, 0.7]);
    await page.getByTestId("scratchpad-expand").click();
    for (const value of await collectScratchpadTexts()) {
      expect(
        Language.forbidden(value, grade),
        `G${grade} expanded: ${value}`,
      ).toEqual([]);
    }
    await page.getByTestId("scratchpad-clear").click();
    await page.getByTestId("scratchpad-undo").click();
    for (const value of await collectScratchpadTexts()) {
      expect(
        Language.forbidden(value, grade),
        `G${grade} undo: ${value}`,
      ).toEqual([]);
    }
    await page.getByTestId("scratchpad-close").click();
    for (const value of await collectScratchpadTexts()) {
      expect(
        Language.forbidden(value, grade),
        `G${grade} closed: ${value}`,
      ).toEqual([]);
    }
  }

  // Responsive check across 4 widths (desktop, tablet, mobile, narrow mobile).
  for (const [width, height] of [
    [1280, 800],
    [768, 1024],
    [375, 667],
    [320, 568],
  ]) {
    await page.setViewportSize({ width, height });
    await openPlay(page, "G3-C07");
    await page.getByTestId("scratchpad-toggle").click();
    await expect(page.getByTestId("scratchpad")).toBeVisible();
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      ),
      `overflow at ${width}x${height}`,
    ).toBe(true);
    const box = await page.getByTestId("scratchpad").boundingBox();
    expect(box.x, `${width} left`).toBeGreaterThanOrEqual(0);
    expect(box.y, `${width} top`).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width, `${width} right`).toBeLessThanOrEqual(width + 1);
    expect(box.y + box.height, `${width} bottom`).toBeLessThanOrEqual(
      height + 1,
    );
    // Answer input stays accessible without closing the scratchpad.
    await page.getByTestId("answer-value").fill("1222");
    await expect(page.getByTestId("answer-value")).toHaveValue("1222");
  }
});

const rectOverlapArea = (a, b) =>
  !a || !b
    ? 0
    : Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)) *
      Math.max(
        0,
        Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y),
      );

async function emulateDisplay(page, { vw, vh, sw, sh, dpr }) {
  await page.setViewportSize({ width: vw, height: vh });
  await page.addInitScript(
    ({ screenW, screenH, pixelRatio }) => {
      Object.defineProperty(window, "devicePixelRatio", {
        value: pixelRatio,
        configurable: true,
      });
      Object.defineProperty(window.screen, "width", {
        value: screenW,
        configurable: true,
      });
      Object.defineProperty(window.screen, "height", {
        value: screenH,
        configurable: true,
      });
    },
    { screenW: sw, screenH: sh, pixelRatio: dpr },
  );
}

async function writtenMetrics(page) {
  return page.evaluate(() => {
    const sp = document.querySelector('[data-testid="scratchpad"]');
    const tb = sp.querySelector(".scratchpad-toolbar");
    const st = document.querySelector('[data-testid="scratchpad-stage"]');
    const wb = document.querySelector(
      '[data-testid="scratchpad-written-board"]',
    );
    const eq = wb?.querySelector(".written-equation");
    const cell = wb?.querySelector(".written-cell");
    const hook = wb?.querySelector(".division-hook");
    const divisorMath = wb?.querySelector(".written-prefix .math-text");
    const spRect = sp.getBoundingClientRect();
    const stRect = st.getBoundingClientRect();
    const wbRect = wb?.getBoundingClientRect();
    const hookRect = hook?.getBoundingClientRect();
    const divRect = divisorMath?.getBoundingClientRect();
    return {
      panel: {
        x: spRect.left,
        y: spRect.top,
        width: spRect.width,
        height: spRect.height,
      },
      toolbarOverflow: tb.scrollWidth > tb.clientWidth + 1,
      cellWidth: cell ? cell.getBoundingClientRect().width : 0,
      rowHeight: eq ? eq.getBoundingClientRect().height : 0,
      fontSize: eq ? Number.parseFloat(getComputedStyle(eq).fontSize) : 0,
      hookWidth: hookRect ? hookRect.width : 0,
      divisorClearsHook:
        divRect && hookRect ? divRect.right <= hookRect.left + 2 : true,
      margins: wbRect
        ? {
            left: wbRect.left - stRect.left,
            top: wbRect.top - stRect.top,
            right: stRect.right - wbRect.right,
            bottom: stRect.bottom - wbRect.bottom,
          }
        : null,
    };
  });
}

test("auto-sizing optimizes cell sizes for GIGA Chromebook, tablet, mobile and desktop without overlapping controls", async ({
  page,
}) => {
  const gigaProfiles = [
    {
      label: "GIGA 1366x768 dpr=1",
      vw: 1366,
      vh: 768,
      sw: 1366,
      sh: 768,
      dpr: 1,
    },
    {
      label: "GIGA 1280x800 dpr=1.25",
      vw: 1280,
      vh: 800,
      sw: 1280,
      sh: 800,
      dpr: 1.25,
    },
  ];
  for (const prof of gigaProfiles) {
    await emulateDisplay(page, prof);
    for (const id of ["G2-C02", "G3-C07", "G4-C07", "G5-C04"]) {
      await openPlay(page, id);
      await page.getByTestId("scratchpad-toggle").click();
      await expect(page.getByTestId("scratchpad")).toBeVisible();

      const m = await writtenMetrics(page);
      expect(
        m.cellWidth,
        `${prof.label} ${id} cell > 34`,
      ).toBeGreaterThanOrEqual(50);
      expect(m.rowHeight, `${prof.label} ${id} row > cell`).toBeGreaterThan(
        m.cellWidth,
      );
      expect(m.fontSize, `${prof.label} ${id} font`).toBeGreaterThanOrEqual(32);
      expect(m.toolbarOverflow, `${prof.label} ${id} toolbar`).toBe(false);
      expect(m.margins.left, `${prof.label} ${id} left`).toBeGreaterThanOrEqual(
        24,
      );
      expect(m.margins.top, `${prof.label} ${id} top`).toBeGreaterThanOrEqual(
        18,
      );
      expect(
        m.margins.right,
        `${prof.label} ${id} right`,
      ).toBeGreaterThanOrEqual(32);
      expect(
        m.margins.bottom,
        `${prof.label} ${id} bottom`,
      ).toBeGreaterThanOrEqual(80);
      if (fixtures[id].question.expressionAST.op === "/") {
        expect(m.hookWidth, `${prof.label} ${id} hook`).toBeGreaterThanOrEqual(
          26,
        );
        expect(m.divisorClearsHook, `${prof.label} ${id} hook clear`).toBe(
          true,
        );
      }

      const answerBox = await page.getByTestId("answer").boundingBox();
      const submitBox = await page.getByTestId("submit").boundingBox();
      const keypadBox = await page.locator(".keypad-panel").boundingBox();
      expect(
        rectOverlapArea(m.panel, answerBox),
        `${prof.label} ${id} answer overlap`,
      ).toBe(0);
      expect(
        rectOverlapArea(m.panel, submitBox),
        `${prof.label} ${id} submit overlap`,
      ).toBe(0);
      expect(
        rectOverlapArea(m.panel, keypadBox),
        `${prof.label} ${id} keypad overlap`,
      ).toBe(0);
    }

    // Answer fields and keypad remain directly operable on G4-C07 while open.
    const q = (await snapshot(page)).run.currentQuestion;
    const expected = rawAnswer(q);
    await page.getByTestId("answer-quotient").fill(String(expected.quotient));
    await page.getByTestId("answer-remainder").fill(String(expected.remainder));
    await page.getByTestId("submit").click();
    expect((await snapshot(page)).run.records[0].terminal).toBe("correct");
  }

  const deviceProfiles = [
    {
      label: "Mobile 375x667",
      vw: 375,
      vh: 667,
      sw: 375,
      sh: 667,
      dpr: 2,
      minCell: 40,
    },
    {
      label: "Tablet 768x1024",
      vw: 768,
      vh: 1024,
      sw: 768,
      sh: 1024,
      dpr: 2,
      minCell: 45,
    },
    {
      label: "Desktop 1920x1080",
      vw: 1920,
      vh: 1080,
      sw: 1920,
      sh: 1080,
      dpr: 1,
      minCell: 48,
    },
  ];
  for (const dev of deviceProfiles) {
    await emulateDisplay(page, dev);
    await openPlay(page, "G3-C07");
    await page.getByTestId("scratchpad-toggle").click();
    const m = await writtenMetrics(page);
    expect(m.cellWidth, `${dev.label} cell`).toBeGreaterThanOrEqual(
      dev.minCell,
    );
    expect(m.toolbarOverflow, `${dev.label} toolbar`).toBe(false);
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      ),
      `${dev.label} doc overflow`,
    ).toBe(true);
    expect(m.panel.x).toBeGreaterThanOrEqual(0);
    expect(m.panel.y).toBeGreaterThanOrEqual(0);
    expect(m.panel.x + m.panel.width).toBeLessThanOrEqual(dev.vw + 1);
    expect(m.panel.y + m.panel.height).toBeLessThanOrEqual(dev.vh + 1);
    const answerBox = await page.getByTestId("answer").boundingBox();
    const submitBox = await page.getByTestId("submit").boundingBox();
    expect(rectOverlapArea(m.panel, answerBox), `${dev.label} ans`).toBe(0);
    expect(rectOverlapArea(m.panel, submitBox), `${dev.label} sub`).toBe(0);
  }
});

test("question transitions and viewport resizes auto-reoptimize unmoved board while preserving manual placement", async ({
  page,
}) => {
  await page.clock.install();
  await emulateDisplay(page, {
    vw: 1366,
    vh: 768,
    sw: 1366,
    sh: 768,
    dpr: 1,
  });
  await openPlay(page, "G2-C02", {
    initialConfig: {
      selectedIds: ["G4-C07"],
      mode: "practice",
      quantity: 10,
    },
    fixedQuestion: fixtures["G2-C02"].question,
  });

  await page.getByTestId("scratchpad-toggle").click();
  await expect(page.getByTestId("scratchpad-size-group")).toBeVisible();
  const q1Metrics = await writtenMetrics(page);
  expect(q1Metrics.cellWidth).toBeGreaterThanOrEqual(60);

  // Answer Q1 (G2-C02) and advance in-run to Q2 (G4-C07): unmoved panel auto-reoptimizes for division!
  const q1 = (await snapshot(page)).run.currentQuestion;
  await page.getByTestId("answer-value").fill(String(rawAnswer(q1).value));
  await page.getByTestId("submit").click();
  await page.clock.runFor(820);

  const q2 = (await snapshot(page)).run.currentQuestion;
  expect(q2.challengeId).toBe("G4-C07");
  await expect(page.getByTestId("scratchpad")).toBeVisible();
  const divMetrics = await writtenMetrics(page);
  expect(divMetrics.panel.height).toBeGreaterThan(q1Metrics.panel.height);
  expect(divMetrics.cellWidth).toBeLessThanOrEqual(q1Metrics.cellWidth);
  expect(divMetrics.cellWidth).toBeGreaterThanOrEqual(48);

  // Confirm multi-step 3-digit / 2-digit division fixture (987 / 24) adapts cellWidth smaller than 2-digit + 2-digit.
  await openPlay(page, "G4-C07");
  await page.getByTestId("scratchpad-toggle").click();
  const fixedDivMetrics = await writtenMetrics(page);
  expect(fixedDivMetrics.cellWidth).toBeLessThan(q1Metrics.cellWidth);
  expect(fixedDivMetrics.cellWidth).toBeGreaterThanOrEqual(48);

  // Draw on unmoved board, then resize viewport: unmoved board re-optimizes and ink remains on target digit.
  const firstCell = await page
    .getByTestId("scratchpad-written-board")
    .locator(".written-cell")
    .first()
    .boundingBox();
  const stageBeforeResize = await page
    .getByTestId("scratchpad-stage")
    .boundingBox();
  const relX0 = firstCell.x + firstCell.width / 2 - stageBeforeResize.x;
  const relY0 = firstCell.y + firstCell.height / 2 - stageBeforeResize.y;
  await drawAtStageOffset(page, [relX0 - 8, relY0 - 8], [relX0 + 8, relY0 + 8]);
  expect(await sampleRegionOpaque(page, relX0, relY0, 10)).toBeGreaterThan(15);

  await page.setViewportSize({ width: 768, height: 1024 });
  await expect(async () => {
    const m = await writtenMetrics(page);
    expect(m.panel.width).toBeLessThan(500);
    expect(m.cellWidth).toBeLessThan(fixedDivMetrics.cellWidth);
  }).toPass();
  const firstCellAfter = await page
    .getByTestId("scratchpad-written-board")
    .locator(".written-cell")
    .first()
    .boundingBox();
  const stageAfterResize = await page
    .getByTestId("scratchpad-stage")
    .boundingBox();
  const relX1 =
    firstCellAfter.x + firstCellAfter.width / 2 - stageAfterResize.x;
  const relY1 =
    firstCellAfter.y + firstCellAfter.height / 2 - stageAfterResize.y;
  expect(await sampleRegionOpaque(page, relX1, relY1, 10)).toBeGreaterThan(15);

  // Manual drag preserves user position across question transition while clearing strokes.
  await page.setViewportSize({ width: 1366, height: 768 });
  const headerBox = await page.getByTestId("scratchpad-header").boundingBox();
  await page.mouse.move(headerBox.x + 50, headerBox.y + 12);
  await page.mouse.down();
  await page.mouse.move(headerBox.x + 420, headerBox.y + 12, { steps: 6 });
  await page.mouse.up();
  const movedBox = await page.getByTestId("scratchpad").boundingBox();

  const qCur = (await snapshot(page)).run.currentQuestion;
  const ans = rawAnswer(qCur);
  await page.getByTestId("answer-quotient").fill(String(ans.quotient));
  await page.getByTestId("answer-remainder").fill(String(ans.remainder));
  await page.getByTestId("submit").click();
  await page.clock.runFor(820);

  const afterNextBox = await page.getByTestId("scratchpad").boundingBox();
  expect(Math.abs(afterNextBox.x - movedBox.x)).toBeLessThanOrEqual(2);
  expect(Math.abs(afterNextBox.y - movedBox.y)).toBeLessThanOrEqual(2);
  expect((await canvasPixelStats(page)).opaque).toBe(0);

  // Transitioning from written Q1 (G2-C02) to blank Q2 (G1-C03) hides size controls.
  await openPlay(page, "G2-C02", {
    initialConfig: {
      selectedIds: ["G1-C03"],
      mode: "practice",
      quantity: 10,
    },
    fixedQuestion: fixtures["G2-C02"].question,
  });
  await page.getByTestId("scratchpad-toggle").click();
  await expect(page.getByTestId("scratchpad-size-group")).toBeVisible();
  const qWritten = (await snapshot(page)).run.currentQuestion;
  await page
    .getByTestId("answer-value")
    .fill(String(rawAnswer(qWritten).value));
  await page.getByTestId("submit").click();
  await page.clock.runFor(820);
  await expect(page.getByTestId("scratchpad")).toHaveAttribute(
    "data-scratchpad-mode",
    "blank",
  );
  await expect(page.getByTestId("scratchpad-size-group")).toBeHidden();
});

test("auxiliary size controls scale written board, keep strokes aligned across steps and undo, and isolate corner resize", async ({
  page,
}) => {
  await emulateDisplay(page, {
    vw: 1366,
    vh: 768,
    sw: 1366,
    sh: 768,
    dpr: 1,
  });
  await openPlay(page, "G4-C07");
  await page.getByTestId("scratchpad-toggle").click();

  const sp = page.getByTestId("scratchpad");
  const sizeDown = page.getByTestId("scratchpad-size-down");
  const sizeAuto = page.getByTestId("scratchpad-size-auto");
  const sizeUp = page.getByTestId("scratchpad-size-up");

  await expect(sp).toHaveAttribute("data-scratchpad-size-step", "0");
  await expect(sizeAuto).toBeDisabled();
  await expect(sizeDown).toBeEnabled();
  await expect(sizeUp).toBeEnabled();

  const sampleDigitCenter = async () => {
    const stage = await page.getByTestId("scratchpad-stage").boundingBox();
    const cell = await page
      .getByTestId("scratchpad-written-board")
      .locator('.written-row[data-row-kind="dividend"] .written-cell')
      .first()
      .boundingBox();
    return {
      cellWidth: cell.width,
      x: cell.x + cell.width / 2 - stage.x,
      y: cell.y + cell.height / 2 - stage.y,
    };
  };

  // Stroke 1 across the dividend's leftmost digit center; Stroke 2 one row below it.
  const c0 = await sampleDigitCenter();
  await drawAtStageOffset(page, [c0.x - 10, c0.y - 10], [c0.x + 10, c0.y + 10]);
  await drawAtStageOffset(
    page,
    [c0.x - 10, c0.y + c0.cellWidth - 8],
    [c0.x + 10, c0.y + c0.cellWidth + 8],
  );
  expect(await sampleRegionOpaque(page, c0.x, c0.y, 10)).toBeGreaterThan(15);

  // Step up (+1 -> +2): cell size grows, upper bound disables +, stroke tracks digit center.
  await sizeUp.click();
  await expect(sp).toHaveAttribute("data-scratchpad-size-step", "1");
  await expect(sizeAuto).toBeEnabled();
  const c1 = await sampleDigitCenter();
  expect(c1.cellWidth).toBeGreaterThan(c0.cellWidth);
  expect(await sampleRegionOpaque(page, c1.x, c1.y, 10)).toBeGreaterThan(15);

  await sizeUp.click();
  await expect(sp).toHaveAttribute("data-scratchpad-size-step", "2");
  await expect(sizeUp).toBeDisabled();
  const c2 = await sampleDigitCenter();
  expect(c2.cellWidth).toBeGreaterThanOrEqual(c1.cellWidth);
  expect(await sampleRegionOpaque(page, c2.x, c2.y, 10)).toBeGreaterThan(15);

  // Undo Stroke 2 while zoomed, then step down to -2: Stroke 1 stays aligned through -2 and undo!
  await page.getByTestId("scratchpad-undo").click();
  expect(await sampleRegionOpaque(page, c2.x, c2.y, 10)).toBeGreaterThan(15);

  for (const expectedStep of ["1", "0", "-1", "-2"]) {
    await sizeDown.click();
    await expect(sp).toHaveAttribute("data-scratchpad-size-step", expectedStep);
  }
  await expect(sizeDown).toBeDisabled();
  const cMin = await sampleDigitCenter();
  expect(cMin.cellWidth).toBeLessThan(c0.cellWidth);
  expect(await sampleRegionOpaque(page, cMin.x, cMin.y, 10)).toBeGreaterThan(
    15,
  );

  // Return to auto size (0): restores initial cell size and keeps stroke aligned.
  await sizeAuto.click();
  await expect(sp).toHaveAttribute("data-scratchpad-size-step", "0");
  await expect(sizeAuto).toBeDisabled();
  await expect(sizeDown).toBeEnabled();
  await expect(sizeUp).toBeEnabled();
  const cRestored = await sampleDigitCenter();
  expect(Math.abs(cRestored.cellWidth - c0.cellWidth)).toBeLessThanOrEqual(1);
  expect(
    await sampleRegionOpaque(page, cRestored.x, cRestored.y, 10),
  ).toBeGreaterThan(15);

  // Corner resize must NOT alter written cell size or stroke alignment.
  const handle = await page.getByTestId("scratchpad-resize").boundingBox();
  await page.mouse.move(
    handle.x + handle.width / 2,
    handle.y + handle.height / 2,
  );
  await page.mouse.down();
  await page.mouse.move(
    handle.x + handle.width / 2 + 60,
    handle.y + handle.height / 2 + 30,
    { steps: 4 },
  );
  await page.mouse.up();
  const cAfterResize = await sampleDigitCenter();
  expect(
    Math.abs(cAfterResize.cellWidth - cRestored.cellWidth),
  ).toBeLessThanOrEqual(1);
  expect(
    await sampleRegionOpaque(page, cAfterResize.x, cAfterResize.y, 10),
  ).toBeGreaterThan(15);
});

test("new size controls satisfy grade 1-6 kanji limits and axe-core contrast/a11y rules", async ({
  page,
}) => {
  await emulateDisplay(page, {
    vw: 1366,
    vh: 768,
    sw: 1366,
    sh: 768,
    dpr: 1,
  });

  // Check Grade 1 multi-grade scenario (G1 + G2 written question -> uiGrade() === 1) + Grades 2..6.
  const gradeCases = [
    {
      grade: 1,
      id: "G2-C02",
      selectedIds: ["G1-C03", "G2-C02"],
    },
    { grade: 2, id: "G2-C02", selectedIds: ["G2-C02"] },
    { grade: 3, id: "G3-C07", selectedIds: ["G3-C07"] },
    { grade: 4, id: "G4-C07", selectedIds: ["G4-C07"] },
    { grade: 5, id: "G5-C04", selectedIds: ["G5-C04"] },
  ];
  for (const item of gradeCases) {
    await openPlay(page, item.id, {
      initialConfig: {
        selectedIds: item.selectedIds,
        mode: "practice",
        quantity: 10,
      },
      fixedQuestion: fixtures[item.id].question,
    });
    await page.getByTestId("scratchpad-toggle").click();
    await page.getByTestId("scratchpad-size-up").click();
    await page.getByTestId("scratchpad-size-auto").click();
    await page.getByTestId("scratchpad-size-down").click();

    const texts = await page.evaluate(() => {
      const root = document.querySelector("#scratchpad-root");
      const announcer = document.querySelector("#announcer");
      const out = [root?.textContent || "", announcer?.textContent || ""];
      for (const el of root?.querySelectorAll("[aria-label], [title]") || []) {
        if (el.getAttribute("aria-label"))
          out.push(el.getAttribute("aria-label"));
        if (el.getAttribute("title")) out.push(el.getAttribute("title"));
      }
      return out;
    });
    for (const value of texts) {
      expect(
        Language.forbidden(value, item.grade),
        `G${item.grade} size controls: ${value}`,
      ).toEqual([]);
    }
  }

  // axe-core with color-contrast enabled on written (step 0 & 1) and blank modes.
  for (const scenario of [
    { id: "G4-C07", stepUp: false },
    { id: "G4-C07", stepUp: true },
    { id: "G1-C03", stepUp: false },
  ]) {
    await openPlay(page, scenario.id);
    const toggle = page.getByTestId("scratchpad-toggle");
    await toggle.click();
    await page.mouse.move(0, 0);
    await expect(toggle).toHaveCSS("background-color", "rgb(0, 124, 117)");
    if (scenario.stepUp) {
      await page.getByTestId("scratchpad-size-up").click();
      await page.mouse.move(0, 0);
      await expect(page.getByTestId("scratchpad-size-up")).toHaveCSS(
        "background-color",
        "rgb(14, 89, 83)",
      );
    }
    await page.addScriptTag({ path: "node_modules/axe-core/axe.min.js" });
    const violations = await page.evaluate(async () => {
      const r = await window.axe.run(document, {
        rules: { "color-contrast": { enabled: true } },
      });
      return r.violations.map((v) => ({
        id: v.id,
        targets: v.nodes.map((n) => n.target),
      }));
    });
    expect(violations, JSON.stringify(scenario)).toEqual([]);
  }
});
