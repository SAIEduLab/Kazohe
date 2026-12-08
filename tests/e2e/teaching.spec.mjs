import { test, expect } from "@playwright/test";
import { pathToFileURL } from "node:url";
import { mkdirSync, writeFileSync } from "node:fs";
import {
  K,
  Teaching,
  Language,
  htmlPath,
} from "../../scripts/load-inline-core.mjs";
import { hash } from "../../scripts/report.mjs";
import { representatives } from "../fixtures/representatives.mjs";
const url = pathToFileURL(htmlPath).href,
  fixtures = representatives(K);
let navigation = 0;
async function open(page, q) {
  await page.goto(
    url +
      `?teaching=${++navigation}#` +
      encodeURIComponent(
        JSON.stringify({
          seed: 42,
          initialConfig: {
            selectedIds: [q.challengeId],
            mode: "practice",
            quantity: 10,
          },
          fixedQuestion: q,
        }),
      ),
  );
  await page.getByTestId("skip").click();
  await page.getByTestId("start").click();
  await page.getByTestId("help").click();
}
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.clear();
    window.__KAZOHE_TEST__ = JSON.parse(
      decodeURIComponent(location.hash.slice(1) || "%7B%7D"),
    );
  });
  await page.route(/^https?:/, (r) => r.abort());
});
test("TC-U13 TC-U14 exact decimal division and rounded quotients retain all digits and place alignment", async ({
  page,
}, info) => {
  const examples = [
    [
      "exact-122",
      "G5-C04",
      "48.8",
      "0.4",
      { integerQuotient: true },
      { type: "integer", decimalRemainder: true },
      "122",
    ],
    [
      "exact-zero",
      "G5-C04",
      "0",
      "5.4",
      { integerQuotient: true },
      { type: "integer", decimalRemainder: true },
      "0",
    ],
    [
      "round-10",
      "G5-C05",
      "9.99",
      "1",
      { roundPlaces: 1 },
      { type: "decimal" },
      "10",
    ],
    [
      "round-100",
      "G5-C05",
      "99.99",
      "1",
      { roundPlaces: 1 },
      { type: "decimal" },
      "100",
    ],
    [
      "round-10-hundredths",
      "G5-C05",
      "29.99",
      "3",
      { roundPlaces: 2 },
      { type: "decimal" },
      "10",
    ],
  ];
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const evidence = [];
  for (const width of [320, 1366]) {
    await page.setViewportSize({ width, height: 768 });
    for (const [name, id, a, b, options, spec, answer] of examples) {
      const q = K.complete(
        K.arithmetic(id, K.op("/", K.lit(a), K.lit(b)), spec, {
          written: true,
          ...options,
        }),
      );
      await open(page, q);
      const initial = await page.locator(".support").innerHTML();
      const frames = Teaching.steps(q);
      for (let i = 1; i < frames.length; i++)
        await page.getByTestId("solution-forward").click();
      const board = page.getByTestId("written-board");
      const quotient = board.locator('[data-row-kind="quotient"]');
      expect(
        await quotient.locator(".written-digit").allTextContents(),
      ).toEqual(expect.arrayContaining([...answer]));
      expect(
        (await quotient.locator(".written-digit").allTextContents()).join(""),
      ).toBe(answer);
      const geometry = await board.evaluate((board) => {
        const columns = {},
          errors = [];
        for (const cell of board.querySelectorAll(".written-cell")) {
          const rect = cell.getBoundingClientRect(),
            column = cell.dataset.column;
          const center = rect.left + rect.width / 2;
          if (
            columns[column] !== undefined &&
            Math.abs(columns[column] - center) > 1
          )
            errors.push("column-shift");
          columns[column] = center;
          const digit = cell
            .querySelector(".written-digit")
            .getBoundingClientRect();
          if (
            digit.width &&
            (digit.left < rect.left - 1 || digit.right > rect.right + 1)
          )
            errors.push("clipped-digit");
        }
        const dividend = board.querySelector('[data-row-kind="dividend"]');
        const point = dividend.querySelector(".decimal-mark")?.parentElement;
        const quotientCells = [
          ...board.querySelectorAll('[data-row-kind="quotient"] .written-cell'),
        ].filter((n) => n.dataset.value);
        // The integer unit of the quotient belongs above the dividend's unit.
        if (
          point &&
          quotientCells.at(-1)?.dataset.column !== point.dataset.column
        )
          errors.push("unit-shift");
        return { errors, columns };
      });
      expect(geometry.errors, name).toEqual([]);
      if (id === "G5-C04") {
        await expect(
          board.locator(
            '.written-equation:has([data-row-kind="dividend"]) .written-prefix',
          ),
        ).toHaveText(b);
        expect(
          (
            await board
              .locator('[data-row-kind="digits"]')
              .last()
              .locator(".written-digit")
              .allTextContents()
          )
            .join("")
            .replace(/^0+/, "") || "0",
        ).toBe("0");
      }
      const file = `reports/child-ux/${name}-${info.project.name}-${width}.png`;
      mkdirSync("reports/child-ux", { recursive: true });
      await page.screenshot({ path: file, fullPage: true });
      await info.attach(`${name}-${width}`, {
        path: file,
        contentType: "image/png",
      });
      const final = await page.locator(".support").innerHTML();
      await page.getByTestId("solution-back").click();
      await page.getByTestId("solution-forward").click();
      expect(await page.locator(".support").innerHTML()).toBe(final);
      for (let i = 1; i < frames.length; i++)
        await page.getByTestId("solution-back").click();
      expect(await page.locator(".support").innerHTML()).toBe(initial);
      await page.getByTestId("next").click();
      await expect(page.getByTestId("submit")).toBeEnabled();
      evidence.push({ name, width, answer, steps: frames.length, geometry });
    }
  }
  expect(errors).toEqual([]);
  writeFileSync(
    `reports/child-ux/decimal-${info.project.name}.json`,
    JSON.stringify({ hash, evidence }, null, 2),
  );
});
test("TC-U13 every challenge advances and restores each teaching state without scoring or clock changes", async ({
  page,
}, info) => {
  test.setTimeout(420000);
  await page.clock.install();
  const evidence = [];
  for (const c of K.CATALOG) {
    const q = fixtures[c.id].question;
    await open(page, q);
    const count = Teaching.steps(q).length;
    await expect(page.getByTestId("solution-back")).toBeDisabled();
    const initial = await page.locator(".support").innerHTML();
    const before = await page.evaluate(() => window.kazoheTest.snapshot().run);
    if (count > 1) {
      await page.getByTestId("solution-forward").click();
      await expect(page.getByTestId("solution-progress")).toHaveText(
        `2／${count}`,
      );
      await page.getByTestId("solution-back").click();
      expect(await page.locator(".support").innerHTML()).toBe(initial);
    }
    const geometry = await page.evaluate(
      (allocations) => {
        const errors = [],
          heights = [],
          states = [];
        const grade = window.kazoheTest.snapshot().run.config.languageGrade;
        const allowed = new Set(allocations.slice(0, grade - 1).join(""));
        for (let step = 0; step < 500; step++) {
          const support = document.querySelector(".support");
          const strings = [
            support.textContent,
            ...[...support.querySelectorAll("[aria-label], [title]")].flatMap(
              (n) => [
                n.getAttribute("aria-label") || "",
                n.getAttribute("title") || "",
              ],
            ),
          ];
          for (const string of strings)
            for (const char of string)
              if (/\p{Script=Han}/u.test(char) && !allowed.has(char))
                errors.push(`language/${grade}/${step}/${char}: ${string}`);
          const board = document.querySelector(".written-board");
          if (board) {
            if (board.querySelector(".written-row.annotation"))
              errors.push("stacked-history");
            const centers = new Map();
            const decimalColumn = (selector) =>
              board.querySelector(selector + " .decimal-mark")?.parentElement
                .dataset.column;
            const quotientPoint = decimalColumn('[data-row-kind="quotient"]');
            const dividendPoint = decimalColumn('[data-row-kind="dividend"]');
            if (quotientPoint !== undefined && quotientPoint !== dividendPoint)
              errors.push("quotient-decimal-shift");
            for (const cell of board.querySelectorAll(".written-cell")) {
              const rect = cell.getBoundingClientRect(),
                x = rect.left + rect.width / 2,
                col = cell.dataset.column;
              if (centers.has(col) && Math.abs(centers.get(col) - x) > 1)
                errors.push("column-shift");
              centers.set(col, x);
              const note = cell.querySelector(".written-annotation"),
                digit = cell.querySelector(".written-digit");
              if (note) {
                const a = note.getBoundingClientRect(),
                  b = digit.getBoundingClientRect();
                if (
                  a.bottom > b.top + 1 ||
                  a.left < rect.left - 1 ||
                  a.right > rect.right + 1
                )
                  errors.push("annotation-overlap");
              }
            }
            heights.push(board.getBoundingClientRect().height);
            states.push(board.innerHTML);
          }
          const next = document.querySelector(
            '[data-testid="solution-forward"]',
          );
          if (next.disabled) break;
          next.click();
          if (step === 499) throw Error("Nonterminating teaching steps");
        }
        return { errors, heights, states: states.length };
      },
      [...Language.allocations],
    );
    expect(geometry.errors, c.id).toEqual([]);
    if (q.written && ["+", "-"].includes(q.expressionAST.op))
      expect(new Set(geometry.heights).size, c.id).toBe(1);
    await expect(page.getByTestId("solution-forward")).toBeDisabled();
    await page.clock.runFor(1000);
    const after = await page.evaluate(() => window.kazoheTest.snapshot().run);
    expect(after.score).toBe(before.score);
    expect(after.activeTimeRemainingMs).toBe(before.activeTimeRemainingMs);
    expect(after.records).toEqual(before.records);
    await page.evaluate(() => {
      for (let i = 0; i < 500; i++) {
        const b = document.querySelector('[data-testid="solution-back"]');
        if (b.disabled) return;
        b.click();
      }
      throw Error("Back navigation did not terminate");
    });
    expect(await page.locator(".support").innerHTML(), c.id).toBe(initial);
    evidence.push({ id: c.id, count, geometry });
  }
  mkdirSync("reports/teaching", { recursive: true });
  writeFileSync(
    `reports/teaching/all-challenges-${info.project.name}.json`,
    JSON.stringify({ hash, evidence }, null, 2),
  );
});
test("TC-U14 textbook written calculations include integer/decimal edge cases at both widths", async ({
  page,
}, info) => {
  // The causal explanations add states; retain every case, width and image.
  test.setTimeout(600000);
  const examples = [
    ["sub-324", "G3-C02", "-", "324", "166"],
    ["sub-9910", "G3-C04", "-", "9910", "9541"],
    ["sub-zeros", "G3-C04", "-", "1000", "1"],
    ["add-carry", "G3-C01", "+", "999", "1"],
    ["mul-carry", "G3-C07", "*", "987", "6"],
    ["mul-partials", "G3-C08", "*", "306", "20"],
    ["mul-two", "G3-C08", "*", "87", "76"],
    ["div-zero", "G4-C05", "/", "824", "4"],
    ["decimal-sub", "G4-C09", "-", "10.01", "0.99"],
    ["decimal-add", "G4-C08", "+", "0.99", "0.01"],
    ["decimal-mul", "G5-C01", "*", "1.25", "0.4"],
    ["decimal-div", "G5-C03", "/", "7", "4"],
    ["decimal-shift", "G5-C03", "/", "4.2", "0.24"],
    ["division-trial", "G4-C06", "/", "832", "26"],
    ["integer-remainder", "G4-C06", "/", "832", "27", { type: "quotient" }],
    [
      "decimal-remainder",
      "G5-C04",
      "/",
      "7.6",
      "1.4",
      { type: "quotient", decimalRemainder: true },
    ],
    ["divisor-larger", "G5-C03", "/", "1.2", "4"],
    [
      "rounded-quotient",
      "G5-C05",
      "/",
      "2",
      "3",
      { type: "decimal" },
      { roundPlaces: 2 },
    ],
  ];
  for (const width of [320, 1366]) {
    await page.setViewportSize({ width, height: 844 });
    for (const [
      name,
      id,
      op,
      a,
      b,
      spec = { type: "decimal" },
      options = {},
    ] of examples) {
      const q = K.complete(
        K.arithmetic(id, K.op(op, K.lit(a), K.lit(b)), spec, {
          written: true,
          ...options,
        }),
      );
      expect(q.written, name).toBe(true);
      await open(page, q);
      const count = Teaching.steps(q).length;
      for (let i = 0; i < count; i++) {
        expect(await page.locator(".written-row.annotation").count()).toBe(0);
        expect(
          await page.evaluate(
            () => document.documentElement.scrollWidth <= innerWidth,
          ),
        ).toBe(true);
        if (info.project.name === "chromium") {
          mkdirSync(`reports/teaching/${name}-${width}`, { recursive: true });
          await page.locator(".support").screenshot({
            path: `reports/teaching/${name}-${width}/step-${String(i).padStart(2, "0")}.png`,
          });
        }
        if (i + 1 < count) await page.getByTestId("solution-forward").click();
      }
      await expect(page.locator(".support")).toContainText(K.answerText(q));
      if (op === "-")
        expect(await page.locator(".written-row").count()).toBe(3);
    }
  }
});
test("TC-U16 reasons, exchanges and fraction diagrams follow the visible teaching state", async ({
  page,
}, info) => {
  test.setTimeout(180000);
  const q = K.complete(
    K.arithmetic("G3-C04", K.op("-", K.lit(8012), K.lit(7566))),
  );
  const frames = Teaching.steps(q);
  for (const width of [320, 1366]) {
    await page.setViewportSize({ width, height: 844 });
    await open(page, q);
    for (let i = 0; i < frames.length; i++) {
      const frame = frames[i];
      await expect(page.getByTestId("solution-progress")).toHaveText(
        `${i + 1}／${frames.length}`,
      );
      if (frame.intent === "borrow-need" && frame.current === 2)
        expect(await page.locator(".written-annotation").count()).toBe(0);
      if (frame.intent === "borrow-exchange") {
        for (const [column, note] of Object.entries(
          frame.board.rows[0].annotations,
        ))
          await expect(
            page
              .locator(".written-row")
              .first()
              .locator(`[data-column="${column}"] .written-annotation`),
          ).toHaveText(note.value);
      }
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      ).toBe(true);
      if (info.project.name === "chromium") {
        mkdirSync(`reports/teaching/sub-8012-${width}`, { recursive: true });
        await page.locator(".support").screenshot({
          path: `reports/teaching/sub-8012-${width}/step-${String(i).padStart(2, "0")}.png`,
        });
      }
      if (i + 1 < frames.length)
        await page.getByTestId("solution-forward").click();
    }
    await expect(page.locator(".support")).toContainText("446");
  }
  await open(page, fixtures["G4-N05"].question);
  expect(await page.locator(".support .bar").count()).toBe(0);
  await page.getByTestId("solution-forward").click();
  await page.getByTestId("solution-forward").click();
  expect(await page.locator(".support .bar").count()).toBe(1);
  expect(await page.locator(".support .bar .filled").count()).toBe(1);
  await page.getByTestId("solution-forward").click();
  expect(await page.locator(".support .bar .filled").count()).toBe(2);
  await page.getByTestId("solution-back").click();
  expect(await page.locator(".support .bar .filled").count()).toBe(1);
  await page.evaluate(() => {
    for (let i = 0; i < 100; i++) {
      const next = document.querySelector('[data-testid="solution-forward"]');
      if (next.disabled) return;
      next.click();
    }
    throw Error("Nonterminating fraction steps");
  });
  expect(await page.locator(".support .bar").count()).toBe(2);
  await open(page, fixtures["G1-C04"].question);
  await page.getByTestId("solution-forward").click();
  expect(await page.locator(".counter.removed").count()).toBe(0);
  await page.getByTestId("solution-forward").click();
  expect(await page.locator(".counter.removed").count()).toBe(4);
});

test("TC-U15 start remains actionable in short viewports, zoom and transformed content containers", async ({
  page,
}, info) => {
  for (const [width, height] of [
    [320, 240],
    [568, 220],
    [1366, 400],
    [390, 844],
  ]) {
    await page.setViewportSize({ width, height });
    await page.goto(url + `?start=${++navigation}`);
    await page.getByTestId("skip").click();
    await page.evaluate(() => {
      const app = document.getElementById("app");
      app.style.transform = "translateZ(0)";
      app.style.overflow = "hidden";
      document.documentElement.style.fontSize = "24px";
    });
    await page.locator('[data-challenge="G1-C03"]').check();
    await page.locator('[data-challenge="G1-C01"]').uncheck();
    await page.evaluate(() => scrollTo(0, document.body.scrollHeight));
    await expect(page.getByTestId("start")).toBeInViewport({ ratio: 1 });
    await page.getByTestId("start").click();
    expect(
      (await page.evaluate(() => window.kazoheTest.snapshot())).run
        .currentQuestion.challengeId,
    ).toBe("G1-C03");
  }
  if (info.project.name === "chromium") {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(url + `?start=${++navigation}`);
    await page.getByTestId("skip").click();
    const session = await page.context().newCDPSession(page);
    await session.send("Emulation.setPageScaleFactor", { pageScaleFactor: 2 });
    await expect(page.getByTestId("start")).toBeInViewport({ ratio: 1 });
    await page.getByTestId("start").click();
  }
});

test("TC-U17 mixed grade final explanations, diagram labels and menus use the lowest grade", async ({
  page,
}, info) => {
  test.setTimeout(420000);
  const evidence = [];
  await page.clock.install();
  for (const c of K.CATALOG) {
    const q = fixtures[c.id].question;
    const options = {
      seed: 25,
      initialConfig: {
        selectedIds: [...new Set(["G1-C01", c.id])],
        mode: "practice",
        quantity: 10,
      },
      fixedQuestion: q,
    };
    await page.goto(
      url +
        `?language=${++navigation}#` +
        encodeURIComponent(JSON.stringify(options)),
    );
    await page.getByTestId("skip").click();
    const menuCheck = await page.evaluate((allocations) => {
      const unitErrors = [];
      const hanErrors = [];
      for (const root of document.querySelectorAll("#app, #start-dock-root")) {
        for (const el of root.querySelectorAll("[data-unit-text]")) {
          const grade = Number(el.getAttribute("data-unit-grade"));
          const allowed = new Set(allocations.slice(0, grade).join(""));
          const txt = el.textContent || "";
          for (const ch of txt) {
            if (/\p{Script=Han}/u.test(ch) && !allowed.has(ch)) {
              unitErrors.push({ grade, ch, txt });
            }
          }
        }
        const clone = root.cloneNode(true);
        for (const el of clone.querySelectorAll("[data-unit-text]"))
          el.remove();
        const strings = [
          clone.textContent || "",
          ...[...root.querySelectorAll("[aria-label]")].map((n) =>
            n.getAttribute("aria-label"),
          ),
        ];
        for (const s of strings)
          if (/\p{Script=Han}/u.test(s)) hanErrors.push(s);
      }
      return { unitErrors, hanErrors };
    }, [...Language.allocations]);
    expect(menuCheck.unitErrors, c.id + " unit").toEqual([]);
    expect(menuCheck.hanErrors, c.id + " menu").toEqual([]);
    await page.getByTestId("start").click();
    await page.getByTestId("help").click();
    const errors = await page.evaluate((allocations) => {
      const errors = [];
      for (let step = 0; step < 500; step++) {
        for (const root of document.querySelectorAll("#app, #announcer")) {
          for (const el of root.querySelectorAll("[data-unit-text]")) {
            const grade = Number(el.getAttribute("data-unit-grade"));
            const allowed = new Set(allocations.slice(0, grade).join(""));
            const txt = el.textContent || "";
            for (const ch of txt) {
              if (/\p{Script=Han}/u.test(ch) && !allowed.has(ch)) {
                errors.push({ step, grade, ch, txt });
              }
            }
          }
          const clone = root.cloneNode(true);
          for (const el of clone.querySelectorAll("[data-unit-text]"))
            el.remove();
          const strings = [
            clone.textContent || "",
            ...[...root.querySelectorAll("[aria-label]")].map((n) =>
              n.getAttribute("aria-label"),
            ),
          ];
          for (const text of strings)
            if (/\p{Script=Han}|かずえ|くりうえ|くりした/u.test(text))
              errors.push({ step, text });
        }
        const next = document.querySelector('[data-testid="solution-forward"]');
        if (next.disabled) return errors;
        next.click();
      }
      throw Error("solution did not terminate");
    }, [...Language.allocations]);
    expect(errors, c.id).toEqual([]);
    evidence.push(c.id);
    if (
      info.project.name === "chromium" &&
      ["G1-C03", "G2-C04", "G3-C07", "G5-C04", "G6-C05"].includes(c.id)
    ) {
      mkdirSync("reports/screens/language", { recursive: true });
      await page.screenshot({
        path: `reports/screens/language/${c.id}-mixed.png`,
        fullPage: true,
      });
    }
  }
  mkdirSync("reports/language", { recursive: true });
  writeFileSync(
    `reports/language/final-text-${info.project.name}.json`,
    JSON.stringify({ hash, grade: 1, evidence }, null, 2),
  );
});
