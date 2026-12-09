import "fake-indexeddb/auto";
import { describe, it, expect } from "vitest";
import { freshState } from "./defaults";
import {
  acceptReturnPlan,
  changeWorkingWeight,
  discardSession,
  finishSession,
  startSession,
} from "./engine";
import { initialLift, type State } from "./model";
import {
  confirmReturnRecovery,
  inactivity,
  inactivityPercent,
  recommendedWeight,
  returnRows,
  successfulWorkingWeight,
  welcomeBack,
} from "./return-training";
import { makeBackup, parseBackup } from "./backup";
import { loadState, openDatabase, recoveryState, saveState } from "./storage";
import { migrateState, validateState } from "./validation";
import { editHistory } from "./history";
import { accessoryOptions, swapAccessory } from "./accessories";

const NOW = Date.parse("2026-12-09T12:00:00Z"),
  DAY = 86400000;
const ago = (days: number) => new Date(NOW - days * DAY).toISOString();
function log(s: State, template: "A" | "B", days: number, ids?: string[]) {
  startSession(s, template, ago(days + 0.1));
  for (const l of s.active!.lifts)
    if (!ids || ids.includes(l.exercise.id))
      for (const set of l.sets) set.reps = l.prescription.minReps;
  return finishSession(s, ago(days));
}
function trained() {
  const s = freshState();
  for (const id of Object.keys(s.progression))
    s.progression[id] = initialLift(100);
  s.progression["leg-raise"].weight = 0;
  log(s, "A", 60);
  log(s, "B", 59);
  return s;
}
function changes(s: State, ids = ["squat"]) {
  return returnRows(s, NOW)
    .filter((r) => ids.includes(r.exercise.id))
    .map((r) => ({
      exerciseId: r.exercise.id,
      period: r.period!,
      previousWeight: r.previousWeight!,
      weight: r.weight!,
      percent: r.percent,
      step: r.step,
    }));
}
function accept(s: State, volume = false, ids = ["squat"]) {
  acceptReturnPlan(s, changes(s, ids), volume, ago(0));
}
describe("actual training and return recommendations", () => {
  it.each([
    [0, 0],
    [6, 0],
    [7, 5],
    [13, 5],
    [14, 10],
    [27, 10],
    [28, 15],
    [41, 15],
    [42, 20],
    [55, 20],
    [56, 25],
    [83, 25],
    [84, 30],
    [167, 30],
    [168, 40],
    [999, 40],
  ])("%s days recommends %s%%", (days, percent) => {
    expect(inactivityPercent(days)).toBe(percent);
  });
  it("ignores merely started, abandoned, empty, warm-up-only and zero-rep sessions, regardless of cached outcomes", () => {
    const s = freshState();
    expect(welcomeBack(s, NOW)).toBe(false);
    s.progression.squat.weight = 100;
    log(s, "A", 20, ["squat"]);
    const expected = inactivity(s, undefined, NOW);
    startSession(s, "A", ago(1));
    s.active!.lifts[0].sets[0].reps = 5;
    expect(inactivity(s, undefined, NOW)).toEqual(expected);
    discardSession(s);
    startSession(s, "B", ago(1));
    for (const l of s.active!.lifts) {
      l.sets.forEach((set) => {
        set.reps = 0;
      });
      l.warmups.forEach((set) => {
        set.done = true;
      });
    }
    finishSession(s, ago(1)).lifts.forEach((l) => {
      l.outcome = "success";
    });
    log(s, "A", 0, []);
    expect(inactivity(s, undefined, NOW)).toEqual(expected);
    expect(welcomeBack(s, NOW)).toBe(true);
    s.returnTraining.dismissedPeriod = expected.period;
    expect(welcomeBack(s, NOW)).toBe(false);
    log(s, "A", 8, ["squat"]);
    expect(welcomeBack(s, NOW)).toBe(true);
  });
  it("uses completion dates, elapsed full days and each exercise's own positive working sets", () => {
    const s = trained();
    const recent = log(s, "A", 6.99, ["squat"]);
    recent.startedAt = ago(30);
    recent.lifts[0].outcome = "skipped";
    expect(inactivity(s, undefined, NOW).days).toBe(6);
    expect(inactivity(s, "squat", NOW).days).toBe(6);
    expect(inactivity(s, "bench", NOW).days).toBe(60);
    expect(welcomeBack(s, NOW)).toBe(false);
    expect(
      returnRows(s, NOW).find((r) => r.exercise.id === "bench")!.percent,
    ).toBe(25);
    expect(
      returnRows(s, NOW).find((r) => r.exercise.id === "squat")!.percent,
    ).toBe(0);
  });
  it("uses the latest comparable successful actual load, not a PR, scheduled weight, cached status or missed reps", () => {
    const s = trained();
    s.history.reverse(); // Storage ordering must not choose the baseline.
    startSession(s, "A", ago(30));
    const lift = s.active!.lifts[0];
    lift.sets.forEach((set) => {
      set.reps = 5;
      set.weight = 87.5;
    });
    const record = finishSession(s, ago(29));
    expect(record.lifts[0].outcome).toBe("skipped");
    expect(successfulWorkingWeight(record.lifts[0])).toBe(87.5);
    changeWorkingWeight(s, "squat", 150);
    log(s, "A", 20, ["squat"]).lifts[0].sets[4].reps = 4;
    const row = returnRows(s, NOW).find((r) => r.exercise.id === "squat")!;
    expect(row.previousWeight).toBe(87.5);
    expect(row.days).toBe(20);
    expect(row.weight).toBe(77.5);
    const mixed = structuredClone(record.lifts[0]);
    mixed.sets[0].weight = 80;
    expect(successfulWorkingWeight(mixed)).toBeNull();
    s.templates.A[0].sets = 3;
    s.templates.B[0].sets = 3;
    expect(
      returnRows(s, NOW).find((r) => r.exercise.id === "squat")!.previousWeight,
    ).toBeNull();
  });
  it("does not infer a baseline from incompatible equipment, warm-ups, or an unloaded barbell", () => {
    const s = freshState();
    log(s, "A", 10, ["squat"]);
    s.history[0].lifts[0].sets.forEach((set) => {
      set.weight = 0;
    });
    expect(inactivity(s, undefined, NOW).days).toBeNull();
    s.history[0].lifts[0].sets.forEach((set) => {
      set.weight = 20;
    });
    s.exercises.find((e) => e.id === "squat")!.equipment = "dumbbell";
    expect(
      returnRows(s, NOW).find((r) => r.exercise.id === "squat")!.previousWeight,
    ).toBeNull();
  });
  it.each([
    ["barbell", 101, 10, 2.5, 20, 90],
    ["barbell", 20, 40, 2.5, 20, 20],
    ["barbell", 55, 10, 5, 15, 45],
    ["dumbbell", 17.5, 10, 2, 20, 14],
    ["machine", 43, 15, 5, 20, 35],
    ["weighted bodyweight", 10, 25, 2.5, 20, 7.5],
    ["assisted bodyweight", 21, 20, 5, 20, 30],
    ["assisted bodyweight", 0, 40, 5, 20, 0],
    ["bodyweight", 0, 40, 2.5, 20, 0],
    ["timed", 0, 40, 2.5, 20, 0],
    ["dumbbell", 1.2, 25, 0.1, 20, 0.9],
  ] as const)(
    "rounds %s %s at %s%% using its own equipment step",
    (equipment, previous, percent, step, bar, expected) => {
      expect(
        recommendedWeight(
          { id: "test", name: "Test", description: "", equipment },
          previous,
          percent,
          step,
          bar,
        ),
      ).toBe(expected);
    },
  );
});
describe("applying return plans without data loss", () => {
  it("clears only affected counters/suggestions, separates inactivity events from failure deloads, and prevents repeats", () => {
    const s = trained();
    s.progression.squat = {
      ...s.progression.squat,
      failures: 2,
      successes: 2,
      failureWeight: 100,
      suggestion: 105,
    };
    const before = structuredClone(s);
    const draft = changes(s);
    accept(s);
    expect(s.progression.squat).toEqual(initialLift(75));
    expect(s.progression.bench).toEqual(before.progression.bench);
    expect(s.history).toEqual(before.history);
    expect(s.templates).toEqual(before.templates);
    expect(s.returnTraining.events).toHaveLength(1);
    expect(() => acceptReturnPlan(s, draft, false, ago(0))).toThrow(
      "out of date",
    );
    expect(s.returnTraining.events).toHaveLength(1);
    expect(welcomeBack(s, NOW)).toBe(false);
    log(s, "A", 0, ["squat"]);
    expect(
      returnRows(s, NOW).find((r) => r.exercise.id === "squat")!.handled,
    ).toBe(false);
  });
  it("safely updates an empty active workout while preserving its identity, notes, custom warm-ups, and unaffected lifts", () => {
    const s = trained();
    startSession(s, "A", ago(0));
    s.active!.notes = "Keep these notes";
    s.active!.lifts[0].warmups.push({
      weight: 25,
      reps: 8,
      done: false,
      skipped: false,
      custom: true,
    });
    const active = structuredClone(s.active!);
    accept(s, true);
    expect(s.active!.id).toBe(active.id);
    expect(s.active!.startedAt).toBe(active.startedAt);
    expect(s.active!.notes).toBe(active.notes);
    expect(s.active!.lifts.slice(1)).toEqual(active.lifts.slice(1));
    expect(s.active!.lifts[0].sets).toEqual(
      Array.from({ length: 3 }, () => ({ weight: 75, reps: null })),
    );
    expect(s.active!.lifts[0].warmups).toContainEqual(
      active.lifts[0].warmups.at(-1),
    );
    expect(validateState(s)).toEqual(s);
  });
  it.each(["reps", "zero reps", "warmup"])(
    "blocks changes to a workout with logged %s atomically",
    (kind) => {
      const s = trained();
      startSession(s, "A", ago(0));
      if (kind === "warmup") s.active!.lifts[0].warmups[0].done = true;
      else s.active!.lifts[0].sets[0].reps = kind === "reps" ? 5 : 0;
      const before = structuredClone(s);
      expect(() => accept(s, true)).toThrow("already logged");
      expect(s).toEqual(before);
    },
  );
  it("rejects stale, invalid and unachievable previews before mutating state", () => {
    const s = trained(),
      draft = changes(s),
      before = structuredClone(s);
    expect(() =>
      acceptReturnPlan(s, [{ ...draft[0], weight: NaN }], false, ago(0)),
    ).toThrow();
    expect(() =>
      acceptReturnPlan(s, [{ ...draft[0], weight: 73 }], false, ago(0)),
    ).toThrow("achievable");
    expect(() =>
      acceptReturnPlan(s, [draft[0], draft[0]], false, ago(0)),
    ).toThrow("duplicates");
    expect(s).toEqual(before);
  });
  it("keeps ordinary failure-triggered progression after a weight-only return", () => {
    const s = trained();
    accept(s);
    for (let i = 0; i < 3; i++) {
      startSession(s, "A", ago(0));
      s.active!.lifts[0].sets.forEach((set) => {
        set.reps = 4;
      });
      finishSession(s, ago(0));
    }
    expect(s.history.at(-1)!.lifts[0].deload).toBe(true);
    expect(s.returnTraining.events).toHaveLength(1);
    expect(s.progression.squat.failures).toBe(0);
  });
  it("does not repeat an accepted deload after the last workout's date is corrected", () => {
    const s = trained();
    accept(s);
    const latest = s.history.at(-1)!;
    latest.completedAt = ago(58);
    expect(
      returnRows(s, NOW).find((r) => r.exercise.id === "squat")!.handled,
    ).toBe(true);
    expect(() => accept(s)).toThrow("out of date");
  });
});
describe("temporary return volume and recovery", () => {
  it("bases a later inactivity period on successful return-stage loads rather than an older heavier load", () => {
    const s = trained();
    accept(s, true);
    log(s, "A", 0, ["squat"]);
    const row = returnRows(s, NOW + 20 * DAY).find(
      (r) => r.exercise.id === "squat",
    )!;
    expect(row.previousWeight).toBe(75);
    expect(row.days).toBe(20);
    expect(row.percent).toBe(10);
    expect(row.weight).toBe(67.5);
    expect(row.handled).toBe(false);
  });
  it("holds weight through 3×5, 4×5, 5×5, then resumes normal progression without changing templates", () => {
    const s = trained(),
      templates = structuredClone(s.templates);
    accept(s, true, ["squat", "deadlift", "lateral"]);
    expect(() => confirmReturnRecovery(s, "squat")).toThrow("successfully");
    for (let stage = 0; stage < 3; stage++) {
      startSession(s, "B", ago(-stage));
      expect(s.active!.lifts[0].sets).toHaveLength(stage + 3);
      expect(s.active!.lifts[2].sets).toHaveLength(1);
      expect(s.active!.lifts[4].prescription.minReps).toBe([7, 9, 10][stage]);
      expect(s.active!.lifts[4].sets).toHaveLength([2, 3, 3][stage]);
      for (const lift of s.active!.lifts)
        for (const set of lift.sets) set.reps = lift.prescription.maxReps;
      finishSession(s, ago(-stage));
      expect(s.progression.squat).toEqual(initialLift(75));
      expect(s.progression.deadlift.weight).toBe(75);
      expect(s.progression.lateral.suggestion).toBeNull();
      expect(s.returnTraining.plans.squat.stage).toBe(stage);
      for (const id of ["squat", "deadlift", "lateral"])
        confirmReturnRecovery(s, id);
      expect(s.progression.squat.weight).toBe(75);
      expect(validateState(s)).toEqual(s);
    }
    expect(s.returnTraining.plans).toEqual({});
    expect(s.templates).toEqual(templates);
    log(s, "A", -3, ["squat"]);
    expect(s.progression.squat.weight).toBe(77.5);
    expect(s.history.at(-1)!.lifts[0].returnTraining).toBeUndefined();
  });
  it("does not restore volume by time, partial/skipped workouts or missed repetitions", () => {
    const s = trained();
    accept(s, true);
    log(s, "A", -100, []);
    expect(s.returnTraining.plans.squat.stage).toBe(0);
    startSession(s, "A", ago(-101));
    s.active!.lifts[0].sets.forEach((set) => {
      set.reps = 4;
    });
    finishSession(s, ago(-101));
    expect(s.returnTraining.plans.squat.readySessionId).toBeNull();
    expect(s.progression.squat).toEqual(initialLift(75));
    expect(() => confirmReturnRecovery(s, "squat")).toThrow();
    log(s, "A", -102, ["squat"]);
    const successful = structuredClone(s.history.at(-1)!);
    successful.lifts[0].sets[0].reps = 3;
    editHistory(s, successful, false);
    expect(s.returnTraining.plans.squat.readySessionId).toBeNull();
  });
  it("requires success at the current load before increasing set count", () => {
    const s = trained();
    accept(s, true);
    log(s, "A", -1, ["squat"]);
    changeWorkingWeight(s, "squat", 80);
    expect(() => confirmReturnRecovery(s, "squat")).toThrow();
    log(s, "A", -2, ["squat"]);
    confirmReturnRecovery(s, "squat");
    expect(s.returnTraining.plans.squat.stage).toBe(1);
    expect(s.progression.squat.weight).toBe(80);
  });
  it("preserves temporary and normal accessory snapshots through swaps and backup", async () => {
    const s = trained();
    accept(s, true, ["dips"]);
    startSession(s, "A", ago(0));
    const original = structuredClone(s.active!.lifts[3]);
    swapAccessory(s, 3, "triceps", 20);
    expect(s.active!.lifts[3].replaced!.returnTraining).toEqual(
      original.returnTraining,
    );
    const restored = (await parseBackup(await makeBackup(s))).state;
    swapAccessory(restored, 3, "dips", 75);
    expect(restored.active!.lifts[3].prescription).toEqual(
      original.prescription,
    );
    expect(restored.active!.lifts[3].returnTraining!.normal.sets).toBe(3);
    expect(validateState(restored)).toEqual(restored);
  });
  it("uses an accepted return target when restoring an original accessory in an empty swapped workout", () => {
    const s = trained();
    startSession(s, "A", ago(1));
    swapAccessory(s, 3, "triceps", 20);
    const original = structuredClone(s.active!.lifts[3].replaced);
    accept(s, true, ["dips"]);
    expect(s.active!.lifts[3].replaced).toEqual(original);
    const option = accessoryOptions(s, 3).find(
      (o) => o.exercise.id === "dips",
    )!;
    expect(option.weight).toBe(75);
    swapAccessory(s, 3, "dips", option.weight);
    expect(s.active!.lifts[3].prescribedWeight).toBe(75);
    expect(s.active!.lifts[3].sets).toHaveLength(2);
    expect(s.progression.dips.weight).toBe(75);
    expect(validateState(s)).toEqual(s);
  });
  it("history recalculation replays inactivity resets and holds return-session loads", () => {
    const s = trained();
    accept(s, true);
    log(s, "A", -1, ["squat"]);
    const prior = structuredClone(s.history[0]);
    prior.lifts[0].sets[0].reps = 3;
    editHistory(s, prior, true);
    expect(s.progression.squat).toEqual(initialLift(75));
    expect(s.returnTraining.plans.squat.stage).toBe(0);
  });
  it("history recalculation preserves normal progression at the same timestamp as acceptance", () => {
    const s = trained();
    accept(s);
    log(s, "A", 0, ["squat"]);
    expect(s.progression.squat.weight).toBe(77.5);
    editHistory(s, structuredClone(s.history[0]), true);
    expect(s.progression.squat.weight).toBe(77.5);
  });
});
describe("v3 compatibility, atomic restore and return-state persistence", () => {
  it("round-trips the entire phase, active snapshot, dismissals and processed periods, retaining a recovery snapshot", async () => {
    const s = trained();
    accept(s, true);
    log(s, "A", -1, ["squat"]);
    startSession(s, "B", ago(-2));
    const text = await makeBackup(s);
    expect(JSON.parse(text).version).toBe(4);
    const restored = (await parseBackup(text)).state;
    expect(restored).toEqual(s);
    const name = crypto.randomUUID(),
      before = trained();
    await saveState(before, 0, name);
    await saveState(restored, 1, name, true);
    expect((await loadState(name)).state).toEqual(s);
    expect(await recoveryState(name)).toEqual(before);
    confirmReturnRecovery(restored, "squat");
    expect(restored.active!.lifts[0].sets).toHaveLength(4);
    expect(restored.active!.lifts[0].prescribedWeight).toBe(75);
  });
  it("imports a checksum-protected version 3 backup and reopens a v3 IndexedDB record without changing data", async () => {
    const s = trained();
    startSession(s, "A", ago(0));
    swapAccessory(s, 3, "triceps", 15);
    s.active!.lifts[0].sets[0].reps = 4;
    const { returnTraining: _unused, ...fields } = s;
    const legacy = { ...fields, schemaVersion: 3 };
    const digest = await crypto.subtle.digest(
      "SHA-256",
      new TextEncoder().encode(JSON.stringify(legacy)),
    );
    const checksum = [...new Uint8Array(digest)]
      .map((n) => n.toString(16).padStart(2, "0"))
      .join("");
    const text = JSON.stringify({
      format: "strength-tracker",
      version: 3,
      exportedAt: ago(0),
      checksum,
      data: legacy,
    });
    const next = (await parseBackup(text)).state;
    expect(next).toEqual(s);
    expect(next.schemaVersion).toBe(4);
    expect(legacy).not.toHaveProperty("returnTraining");
    const name = crypto.randomUUID(),
      db = await openDatabase(name);
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction("state", "readwrite");
      tx.objectStore("state").put({ state: legacy, revision: 17 }, "current");
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error);
    });
    db.close();
    expect(await loadState(name)).toMatchObject({ state: s, revision: 17 });
    await saveState(next, 17, name, true);
    expect((await loadState(name)).state.history).toEqual(s.history);
    expect((await recoveryState(name))!.active).toEqual(s.active);
    expect(migrateState(next)).toEqual(next);
  });
  it("invalid return state cannot replace the database or its recovery snapshot", async () => {
    const s = trained();
    accept(s, true);
    const name = crypto.randomUUID();
    await saveState(s, 0, name);
    const invalid = structuredClone(s);
    invalid.returnTraining.plans.squat.readySessionId = "missing";
    await expect(saveState(invalid, 1, name, true)).rejects.toThrow(
      "references",
    );
    expect((await loadState(name)).state).toEqual(s);
    expect(await recoveryState(name)).toBeNull();
  });
});
