import { test, expect, type Page } from "@playwright/test";
import { freshState } from "../src/defaults";
import { finishSession, startSession } from "../src/engine";
import type { State } from "../src/model";
import { readFile } from "node:fs/promises";

function fixture() {
  const s = freshState();
  s.progression.squat.weight = 100;
  s.progression.bench.weight = 80;
  const old = new Date(Date.now() - 30 * 86400000).toISOString();
  startSession(s, "A", old);
  for (const l of s.active!.lifts)
    for (const set of l.sets) set.reps = l.prescription.maxReps;
  finishSession(s, old);
  return s;
}
async function seed(page: Page, state: State) {
  await page.goto("/");
  await expect(
    page.getByRole("button", { name: "Start Workout A →", exact: true }),
  ).toBeVisible();
  await page.evaluate(async (state) => {
    const db = await new Promise<IDBDatabase>((resolve) => {
      const request = indexedDB.open("strength-tracker", 2);
      request.onsuccess = () => resolve(request.result);
    });
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction("state", "readwrite");
      tx.objectStore("state").put({ state, revision: 1 }, "current");
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error);
    });
    db.close();
  }, state);
  await page.reload();
}
async function saved(page: Page): Promise<State> {
  return page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve) => {
      const request = indexedDB.open("strength-tracker", 2);
      request.onsuccess = () => resolve(request.result);
    });
    return new Promise<State>((resolve) => {
      const request = db
        .transaction("state")
        .objectStore("state")
        .get("current");
      request.onsuccess = () => {
        resolve(request.result.state);
        db.close();
      };
    });
  });
}
test("previews overrides, updates an empty workout, survives offline restart, and restores a complete backup", async ({
  page,
  context,
}, testInfo) => {
  const s = fixture();
  startSession(s, "A");
  s.active!.notes = "Keep my return notes";
  await seed(page, s);
  await expect(
    page.getByRole("heading", { name: "Welcome Back", exact: true }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "Review return plan", exact: true })
    .click();
  const sheet = page.getByRole("dialog");
  await expect(sheet).toContainText("30 days inactive");
  await expect(sheet).toContainText("Previous successful weight: 100 kg");
  await sheet
    .getByLabel("Global reduction percentage", { exact: true })
    .fill("10");
  await sheet
    .getByLabel("Reduction for Barbell Back Squat", { exact: true })
    .fill("20");
  await sheet
    .getByLabel("Load override for Barbell Bench Press", { exact: true })
    .fill("67");
  await sheet
    .getByRole("checkbox", {
      name: "Use a temporary volume phase",
      exact: true,
    })
    .check();
  await sheet
    .getByRole("button", { name: "Preview changes", exact: true })
    .click();
  await expect(sheet).toContainText("Return target: 80 kg");
  await expect(sheet).toContainText("Return target: 65 kg");
  await expect(sheet).toContainText("3 × 5 → 4 × 5 → 5 × 5");
  expect((await saved(page)).progression.squat.weight).toBe(102.5);
  await page.screenshot({ path: testInfo.outputPath("return-preview.png") });
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  await sheet.getByRole("button", { name: "Modify plan", exact: true }).click();
  await sheet
    .getByRole("button", { name: "Preview changes", exact: true })
    .click();
  await sheet
    .getByRole("button", { name: "Accept return plan", exact: true })
    .click();
  await expect(sheet).not.toBeVisible();
  const result = await saved(page);
  expect(result.history).toEqual(s.history);
  expect(result.templates).toEqual(s.templates);
  expect(result.active!.id).toBe(s.active!.id);
  expect(result.active!.notes).toBe(s.active!.notes);
  expect(result.active!.lifts[0].sets).toHaveLength(3);
  expect(result.progression.squat.weight).toBe(80);
  expect(result.progression.bench.weight).toBe(65);
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
  });
  await page.reload();
  await page.waitForFunction(() => !!navigator.serviceWorker.controller);
  await context.setOffline(true);
  await page.reload();
  await expect(
    page.getByRole("button", { name: "Barbell Back Squat set 3", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Barbell Back Squat set 4", exact: true }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("heading", { name: "Welcome Back", exact: true }),
  ).toHaveCount(0);
  await context.setOffline(false);
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  const download = page.waitForEvent("download");
  await page
    .getByRole("button", { name: "Generate JSON backup", exact: true })
    .click();
  const path = testInfo.outputPath("return-backup.json");
  await (await download).saveAs(path);
  const backup = JSON.parse(await readFile(path, "utf8"));
  expect(backup.version).toBe(4);
  expect(backup.data.returnTraining).toEqual(result.returnTraining);
  await page.locator("input[type=file]").setInputFiles(path);
  await page
    .getByRole("button", { name: "Replace with this backup", exact: true })
    .click();
  await page.getByRole("button", { name: "Workout", exact: true }).click();
  expect((await saved(page)).returnTraining).toEqual(result.returnTraining);
  await page
    .getByRole("button", { name: "Return to Training / Deload", exact: true })
    .click();
  await expect(sheet).toContainText("already been handled");
  await expect(
    sheet.getByRole("button", { name: "Preview changes", exact: true }),
  ).toBeDisabled();
});

test("dismissal and decline preserve targets and manual access remains available", async ({
  page,
}) => {
  const s = fixture();
  await seed(page, s);
  const trigger = page.getByRole("button", {
    name: "Return to Training / Deload",
    exact: true,
  });
  await page
    .getByRole("button", { name: "Dismiss Welcome Back", exact: true })
    .click();
  await page.reload();
  await expect(
    page.getByRole("heading", { name: "Welcome Back", exact: true }),
  ).toHaveCount(0);
  await trigger.click();
  const sheet = page.getByRole("dialog");
  await page.keyboard.press("Escape");
  await expect(trigger).toBeFocused();
  await trigger.click();
  await sheet
    .getByRole("button", { name: "Decline recommendation", exact: true })
    .click();
  expect((await saved(page)).progression).toEqual(s.progression);
  expect((await saved(page)).returnTraining.events).toEqual([]);
});

test("recent training suppresses Welcome Back while inactive exercises remain selectable", async ({
  page,
}) => {
  const s = fixture();
  startSession(s, "A");
  s.active!.lifts[0].sets.forEach((set) => {
    set.reps = 5;
  });
  finishSession(s);
  await seed(page, s);
  await expect(
    page.getByRole("heading", { name: "Welcome Back", exact: true }),
  ).toHaveCount(0);
  await page
    .getByRole("button", { name: "Return to Training / Deload", exact: true })
    .click();
  const sheet = page.getByRole("dialog");
  await expect(
    sheet.getByRole("checkbox", { name: "Barbell Back Squat", exact: true }),
  ).not.toBeChecked();
  await expect(
    sheet.getByRole("checkbox", { name: "Barbell Bench Press", exact: true }),
  ).toBeChecked();
  await expect(
    sheet.getByLabel("Reduction for Barbell Back Squat", { exact: true }),
  ).toHaveValue("0");
  await expect(
    sheet.getByLabel("Reduction for Barbell Bench Press", { exact: true }),
  ).toHaveValue("15");
});

test("logged sessions are protected and successful return sessions need recovery confirmation", async ({
  page,
}) => {
  const s = fixture();
  await seed(page, s);
  await page
    .getByRole("button", { name: "Return to Training / Deload", exact: true })
    .click();
  const sheet = page.getByRole("dialog");
  await sheet
    .getByRole("checkbox", {
      name: "Use a temporary volume phase",
      exact: true,
    })
    .check();
  await sheet
    .getByRole("button", { name: "Preview changes", exact: true })
    .click();
  await sheet
    .getByRole("button", { name: "Accept return plan", exact: true })
    .click();
  await page.getByRole("button", { name: "Workout A", exact: true }).click();
  await page
    .getByRole("button", { name: "Start Workout A →", exact: true })
    .click();
  await page
    .getByRole("button", { name: "Barbell Back Squat set 1", exact: true })
    .click();
  const before = await saved(page);
  await page
    .getByRole("button", { name: "Return to Training / Deload", exact: true })
    .click();
  await expect(sheet.getByRole("alert")).toContainText("already logged");
  await expect(
    sheet.getByRole("button", { name: "Preview changes", exact: true }),
  ).toBeDisabled();
  await sheet
    .getByRole("button", { name: "Close return plan", exact: true })
    .click();
  expect((await saved(page)).active).toEqual(before.active);
  for (const set of [2, 3])
    await page
      .getByRole("button", {
        name: `Barbell Back Squat set ${set}`,
        exact: true,
      })
      .click();
  await page
    .getByRole("button", { name: "Finish workout", exact: true })
    .click();
  await page
    .getByRole("button", { name: "Complete & save", exact: true })
    .click();
  const advance = page.getByRole("button", {
    name: "Confirm recovery & advance volume: Barbell Back Squat",
    exact: true,
  });
  await expect(advance).toBeEnabled();
  expect((await saved(page)).returnTraining.plans.squat.stage).toBe(0);
  await advance.click();
  expect((await saved(page)).returnTraining.plans.squat.stage).toBe(1);
  await page
    .getByRole("button", { name: "Start Workout B →", exact: true })
    .click();
  await expect(
    page.getByRole("button", { name: "Barbell Back Squat set 4", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Barbell Back Squat set 5", exact: true }),
  ).toHaveCount(0);
  expect((await saved(page)).progression.squat.weight).toBe(85);
});
