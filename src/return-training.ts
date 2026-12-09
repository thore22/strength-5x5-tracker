import {
  initialLift,
  type Exercise,
  type Prescription,
  type ReturnChange,
  type Session,
  type SessionLift,
  type State,
} from "./model";

const DAY = 86400000;
export function inactivityPercent(days: number): number {
  if (days < 7) return 0;
  if (days < 14) return 5;
  if (days < 28) return 10;
  if (days < 42) return 15;
  if (days < 56) return 20;
  if (days < 84) return 25;
  if (days < 168) return 30;
  return 40;
}
// Reps/seconds and the load actually logged matter; cached outcome labels do not.
export function hasTraining(lift: SessionLift): boolean {
  const zeroLoad = [
    "bodyweight",
    "weighted bodyweight",
    "assisted bodyweight",
    "timed",
  ].includes(lift.exercise.equipment);
  return lift.sets.some(
    (set) =>
      set.reps !== null &&
      set.reps > 0 &&
      Number.isFinite(set.weight) &&
      (zeroLoad ? set.weight >= 0 : set.weight > 0),
  );
}
function completed(s: State, now: number): Session[] {
  return s.history
    .filter((h) => h.completedAt && Date.parse(h.completedAt) <= now)
    .reverse()
    .sort((a, b) => Date.parse(b.completedAt!) - Date.parse(a.completedAt!));
}
export function inactivity(s: State, exerciseId?: string, now = Date.now()) {
  let last: Session | undefined;
  for (const h of s.history) {
    const time = h.completedAt ? Date.parse(h.completedAt) : NaN;
    if (
      time <= now &&
      (!last || time >= Date.parse(last.completedAt!)) &&
      h.lifts.some(
        (l) => (!exerciseId || l.exercise.id === exerciseId) && hasTraining(l),
      )
    )
      last = h;
  }
  return {
    lastDate: last?.completedAt ?? null,
    days: last
      ? Math.max(0, Math.floor((now - Date.parse(last.completedAt!)) / DAY))
      : null,
    period: last?.id ?? null,
  };
}
export function welcomeBack(s: State, now = Date.now()): boolean {
  const global = inactivity(s, undefined, now);
  return (
    global.days !== null &&
    global.days >= 7 &&
    s.returnTraining.dismissedPeriod !== global.period
  );
}
export function successfulWorkingWeight(lift: SessionLift): number | null {
  if (
    lift.skipped ||
    !hasTraining(lift) ||
    lift.sets.length !== lift.prescription.sets ||
    lift.sets.some(
      (set) => set.reps === null || set.reps < lift.prescription.minReps,
    )
  )
    return null;
  const weight = lift.sets[0].weight;
  return lift.sets.every((set) => set.weight === weight) ? weight : null;
}
export function comparable(
  lift: SessionLift,
  exercise: Exercise,
  p: Prescription,
): boolean {
  const normal = lift.returnTraining?.normal ?? lift.prescription;
  return (
    lift.exercise.id === exercise.id &&
    lift.exercise.equipment === exercise.equipment &&
    normal.core === p.core &&
    normal.sets === p.sets &&
    normal.minReps === p.minReps &&
    normal.maxReps === p.maxReps
  );
}
export function returnPrescription(
  p: Prescription,
  stage: 0 | 1 | 2,
): Prescription {
  const result = structuredClone(p);
  if (stage === 2) return result;
  if (p.core) {
    // A one-set deadlift prescription always stays one set.
    result.sets = Math.min(p.sets, stage === 0 ? 3 : 4);
  } else {
    result.sets = stage === 0 ? Math.max(1, p.sets - 1) : p.sets;
    const scale = stage === 0 ? 0.7 : 0.85;
    result.minReps = Math.max(1, Math.ceil(p.minReps * scale));
    result.maxReps = Math.max(result.minReps, Math.ceil(p.maxReps * scale));
  }
  return result;
}
export function roundReturnWeight(
  weight: number,
  step: number,
  minimum = 0,
  assistance = false,
): number {
  const units = Math.max(0, weight - minimum) / step;
  return Number(
    (
      minimum +
      (assistance ? Math.ceil(units - 1e-9) : Math.floor(units + 1e-9)) * step
    ).toFixed(6),
  );
}
export function recommendedWeight(
  ex: Exercise,
  previous: number,
  percent: number,
  step: number,
  bar: number,
): number {
  if (["bodyweight", "timed"].includes(ex.equipment)) return 0;
  const assisted = ex.equipment === "assisted bodyweight";
  return roundReturnWeight(
    previous * (1 + ((assisted ? 1 : -1) * percent) / 100),
    step,
    ex.equipment === "barbell" ? bar : 0,
    assisted,
  );
}
export function returnRows(s: State, now = Date.now()) {
  const history = completed(s, now);
  const prescriptions = new Map<string, Prescription>();
  for (const p of [...s.templates.A, ...s.templates.B])
    if (!prescriptions.has(p.exerciseId)) prescriptions.set(p.exerciseId, p);
  for (const l of s.active?.lifts ?? [])
    prescriptions.set(
      l.exercise.id,
      l.returnTraining?.normal ?? l.prescription,
    );
  return [...prescriptions].map(([id, prescription]) => {
    const exercise =
      s.active?.lifts.find((l) => l.exercise.id === id)?.exercise ??
      s.exercises.find((e) => e.id === id)!;
    const activity = inactivity(s, id, now);
    let previous: { lift: SessionLift; date: string } | undefined;
    for (const h of history) {
      const lift = h.lifts.find(
        (l) =>
          comparable(l, exercise, prescription) &&
          successfulWorkingWeight(l) !== null,
      );
      if (lift) {
        previous = { lift, date: h.completedAt! };
        break;
      }
    }
    const previousWeight = previous
      ? successfulWorkingWeight(previous.lift)
      : null;
    const percent = inactivityPercent(activity.days ?? 0);
    const step =
      exercise.equipment === "barbell"
        ? s.settings.plateIncrement
        : prescription.rule.increment;
    return {
      exercise,
      prescription,
      ...activity,
      previousWeight,
      successfulDate: previous?.date ?? null,
      percent,
      step,
      weight:
        previousWeight === null
          ? null
          : recommendedWeight(
              exercise,
              previousWeight,
              percent,
              step,
              s.settings.barWeight,
            ),
      handled:
        activity.period !== null &&
        s.returnTraining.handled[id] === activity.period,
    };
  });
}
export function returnPlanBlock(s: State): string | null {
  return s.active?.lifts.some(
    (l) =>
      l.sets.some((set) => set.reps !== null) || l.warmups.some((w) => w.done),
  )
    ? "Finish or discard the workout you have already logged before applying a return plan. Your logged sets will be preserved."
    : null;
}
export function applyReturnPlan(
  s: State,
  changes: ReturnChange[],
  volume: boolean,
  now = new Date().toISOString(),
): void {
  const block = returnPlanBlock(s);
  if (block) throw new Error(block);
  const rows = returnRows(s, Date.parse(now));
  if (
    !changes.length ||
    new Set(changes.map((c) => c.exerciseId)).size !== changes.length
  )
    throw new Error("Select at least one exercise, without duplicates.");
  for (const change of changes) {
    const row = rows.find((r) => r.exercise.id === change.exerciseId);
    if (
      !row ||
      row.handled ||
      row.period !== change.period ||
      row.previousWeight !== change.previousWeight ||
      row.previousWeight === null ||
      !Number.isFinite(change.percent) ||
      change.percent < 0 ||
      change.percent > 100 ||
      !Number.isFinite(change.step) ||
      change.step <= 0 ||
      change.step > 100 ||
      !Number.isFinite(change.weight) ||
      change.weight < 0 ||
      change.weight > 2000
    )
      throw new Error(
        "The return preview is out of date or invalid. Open it again.",
      );
    if (
      recommendedWeight(
        row.exercise,
        change.weight,
        0,
        change.step,
        s.settings.barWeight,
      ) !== change.weight
    )
      throw new Error("Choose an achievable equipment increment.");
  }
  const event = {
    id: crypto.randomUUID(),
    acceptedAt: now,
    activeSessionId: s.active?.id ?? null,
    volume,
    changes: structuredClone(changes),
  };
  s.returnTraining.events.push(event);
  for (const c of changes) {
    s.progression[c.exerciseId] = initialLift(c.weight);
    s.returnTraining.handled[c.exerciseId] = c.period;
    if (volume)
      s.returnTraining.plans[c.exerciseId] = {
        planId: event.id,
        stage: 0,
        readySessionId: null,
      };
    else delete s.returnTraining.plans[c.exerciseId];
  }
  s.returnTraining.dismissedPeriod = inactivity(
    s,
    undefined,
    Date.parse(now),
  ).period;
}
export function applyReturnPrescription(s: State, lift: SessionLift): void {
  const plan = s.returnTraining.plans[lift.exercise.id];
  const normal = structuredClone(
    lift.returnTraining?.normal ?? lift.prescription,
  );
  delete lift.returnTraining;
  lift.prescription = normal;
  if (plan) {
    lift.returnTraining = { planId: plan.planId, stage: plan.stage, normal };
    lift.prescription = returnPrescription(normal, plan.stage);
  }
  lift.sets = Array.from({ length: lift.prescription.sets }, () => ({
    weight: lift.prescribedWeight,
    reps: null,
  }));
}
export function confirmReturnRecovery(s: State, exerciseId: string): void {
  if (returnPlanBlock(s))
    throw new Error(
      "Finish your logged workout before changing return volume.",
    );
  const plan = s.returnTraining.plans[exerciseId];
  const last = s.history
    .find((h) => h.id === plan?.readySessionId)
    ?.lifts.find((l) => l.exercise.id === exerciseId);
  if (
    !plan ||
    !last ||
    successfulWorkingWeight(last) === null ||
    last.sets.some((set) => set.weight !== last.prescribedWeight) ||
    s.progression[exerciseId].weight !== last.prescribedWeight ||
    last.returnTraining?.planId !== plan.planId ||
    last.returnTraining.stage !== plan.stage
  )
    throw new Error(
      "Complete this stage successfully before confirming recovery.",
    );
  if (plan.stage === 2) delete s.returnTraining.plans[exerciseId];
  else {
    plan.stage = (plan.stage + 1) as 1 | 2;
    plan.readySessionId = null;
  }
  const active = s.active?.lifts.find((l) => l.exercise.id === exerciseId);
  if (active) applyReturnPrescription(s, active);
}
// Return sessions hold the working weight. Reps/volume advance only on confirmation.
export function finishReturnLift(
  s: State,
  lift: SessionLift,
  sessionId: string,
): boolean {
  if (!lift.returnTraining) return false;
  const success = successfulWorkingWeight(lift);
  lift.outcome =
    lift.skipped ||
    lift.sets.some(
      (set) => set.reps === null || set.weight !== lift.prescribedWeight,
    )
      ? "skipped"
      : success !== null
        ? "success"
        : "failure";
  lift.deload = false;
  const plan = s.returnTraining.plans[lift.exercise.id];
  if (
    plan?.planId === lift.returnTraining.planId &&
    plan.stage === lift.returnTraining.stage
  ) {
    // A failed/partial later attempt revokes readiness from a previous success.
    plan.readySessionId = lift.outcome === "success" ? sessionId : null;
  }
  if (lift.outcome !== "skipped")
    s.progression[lift.exercise.id] = initialLift(lift.prescribedWeight);
  return true;
}
