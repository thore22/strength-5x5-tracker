import { useState } from "react";
import type { ReturnChange, State } from "../model";
import { acceptReturnPlan } from "../engine";
import {
  confirmReturnRecovery,
  inactivity,
  inactivityPercent,
  recommendedWeight,
  returnPlanBlock,
  returnPrescription,
  returnRows,
  roundReturnWeight,
  welcomeBack,
} from "../return-training";
import type { Change } from "./Program";
import ModalSheet from "./ModalSheet";

const date = (value: string | null) =>
  value ? new Date(value).toLocaleDateString() : "No logged training";
const volumeLabel = (p: { sets: number; minReps: number; maxReps: number }) =>
  `${p.sets} × ${p.minReps}${p.maxReps === p.minReps ? "" : `–${p.maxReps}`}`;

export default function ReturnTraining({
  data,
  change,
  busy,
}: {
  data: State;
  change: Change;
  busy: boolean;
}) {
  const [open, setOpen] = useState(false);
  const activity = inactivity(data);
  const plans = Object.entries(data.returnTraining.plans);
  const rows = plans.length ? returnRows(data) : [];
  return (
    <>
      {welcomeBack(data) && (
        <article>
          <h2>Welcome Back</h2>
          <p>
            Your last logged workout was {date(activity.lastDate)} ·{" "}
            {activity.days} days ago. Review a gentler starting point.
          </p>
          <div className="row">
            <button disabled={busy} onClick={() => setOpen(true)}>
              Review return plan
            </button>
            <button
              disabled={busy}
              onClick={() =>
                change((s) => {
                  s.returnTraining.dismissedPeriod = inactivity(s).period;
                })
              }
            >
              Dismiss Welcome Back
            </button>
          </div>
        </article>
      )}
      <button className="wide" disabled={busy} onClick={() => setOpen(true)}>
        Return to Training / Deload
      </button>
      {plans.length > 0 && (
        <article>
          <h2>Return-to-training phase</h2>
          <p>
            Weight stays steady while volume returns. After a successful stage,
            confirm that you feel recovered before advancing. Calendar time does
            not advance this phase.
          </p>
          {plans.map(([id, plan]) => {
            const row = rows.find((r) => r.exercise.id === id);
            const name = data.exercises.find((e) => e.id === id)!.name;
            return (
              <div key={id} className="return-stage">
                <strong>
                  {name} · Stage {plan.stage + 1} of 3
                </strong>
                {row && (
                  <p>
                    {volumeLabel(
                      returnPrescription(row.prescription, plan.stage),
                    )}{" "}
                    · {data.progression[id].weight} {data.settings.units}
                  </p>
                )}
                <button
                  disabled={
                    busy || !plan.readySessionId || !!returnPlanBlock(data)
                  }
                  onClick={() => change((s) => confirmReturnRecovery(s, id))}
                >
                  {plan.stage === 2
                    ? `Confirm recovery & resume progression: ${name}`
                    : `Confirm recovery & advance volume: ${name}`}
                </button>
                <p className="muted">
                  {plan.readySessionId
                    ? "Successful session logged. Advance only when you feel recovered."
                    : "Complete all prescribed working sets and repetitions at the target load first."}
                </p>
              </div>
            );
          })}
          {returnPlanBlock(data) && <p>{returnPlanBlock(data)}</p>}
        </article>
      )}
      {open && (
        <ReturnEditor
          data={data}
          change={change}
          busy={busy}
          close={() => setOpen(false)}
        />
      )}
    </>
  );
}
function ReturnEditor({
  data,
  change,
  busy,
  close,
}: {
  data: State;
  change: Change;
  busy: boolean;
  close: () => void;
}) {
  const [rows] = useState(() => returnRows(data));
  const [global, setGlobal] = useState<number | null>(null);
  const [overrides, setOverrides] = useState<
    Record<string, { percent?: number; weight?: number; step?: number }>
  >({});
  const [selected, setSelected] = useState(() =>
    rows
      .filter(
        (r) => r.previousWeight !== null && !r.handled && (r.days ?? 0) >= 7,
      )
      .map((r) => r.exercise.id),
  );
  const [volume, setVolume] = useState(false);
  const [preview, setPreview] = useState(false);
  const [error, setError] = useState("");
  const block = returnPlanBlock(data);
  const changes: ReturnChange[] = rows
    .filter(
      (r) =>
        selected.includes(r.exercise.id) &&
        r.previousWeight !== null &&
        r.period,
    )
    .map((r) => {
      const o = overrides[r.exercise.id];
      const percent = o?.percent ?? global ?? r.percent;
      const step = o?.step ?? r.step;
      const weight =
        o?.weight === undefined
          ? recommendedWeight(
              r.exercise,
              r.previousWeight!,
              percent,
              step,
              data.settings.barWeight,
            )
          : ["bodyweight", "timed"].includes(r.exercise.equipment)
            ? 0
            : roundReturnWeight(
                o.weight,
                step,
                r.exercise.equipment === "barbell"
                  ? data.settings.barWeight
                  : 0,
                r.exercise.equipment === "assisted bodyweight",
              );
      return {
        exerciseId: r.exercise.id,
        previousWeight: r.previousWeight!,
        period: r.period!,
        percent,
        step,
        weight,
      };
    });
  function override(
    id: string,
    value: { percent?: number; weight?: number; step?: number },
  ) {
    setOverrides((old) => ({ ...old, [id]: { ...old[id], ...value } }));
  }
  const valid = changes.every(
    (c) =>
      Number.isFinite(c.weight) &&
      c.weight >= 0 &&
      c.weight <= 2000 &&
      Number.isFinite(c.percent) &&
      c.percent >= 0 &&
      c.percent <= 100 &&
      Number.isFinite(c.step) &&
      c.step > 0 &&
      c.step <= 100,
  );
  return (
    <ModalSheet
      title={preview ? "Preview return plan" : "Return to Training / Deload"}
      closeLabel="Close return plan"
      close={close}
      busy={busy}
    >
      <p>
        Last logged workout: {date(inactivity(data).lastDate)}
        {inactivity(data).days !== null
          ? ` · ${inactivity(data).days} days inactive`
          : ""}
        .
      </p>
      <p>
        These percentages are conservative training heuristics, not
        scientifically validated predictions of individual strength loss.
        Recommendations use your latest successful comparable working sets,
        including edited loads.
      </p>
      {block && <p role="alert">{block}</p>}
      {error && <p role="alert">{error}</p>}
      {!preview ? (
        <>
          <fieldset disabled={busy}>
            <label>
              Global reduction: {global ?? "exercise-specific"}
              {global === null ? "" : "%"}
              <input
                type="range"
                min="0"
                max="100"
                step="1"
                aria-label="Global reduction percentage"
                value={global ?? inactivityPercent(inactivity(data).days ?? 0)}
                onChange={(e) => {
                  setGlobal(Number(e.target.value));
                  setOverrides({});
                }}
              />
            </label>
            <button
              onClick={() => {
                setGlobal(null);
                setOverrides({});
              }}
            >
              Use inactivity recommendations
            </button>
            <p>
              Moving the slider resets individual overrides. You can then change
              each exercise below.
            </p>
            {rows.map((r) => {
              const id = r.exercise.id,
                o = overrides[id];
              const loaded = !["bodyweight", "timed"].includes(
                r.exercise.equipment,
              );
              const target =
                changes.find((c) => c.exerciseId === id)?.weight ?? r.weight;
              return (
                <article key={id}>
                  <label className="return-select">
                    <input
                      type="checkbox"
                      checked={selected.includes(id)}
                      disabled={r.handled || r.previousWeight === null}
                      onChange={(e) =>
                        setSelected((old) =>
                          e.target.checked
                            ? [...old, id]
                            : old.filter((x) => x !== id),
                        )
                      }
                    />
                    {r.exercise.name}
                  </label>
                  <p>
                    Last trained: {date(r.lastDate)}
                    {r.days !== null ? ` · ${r.days} days inactive` : ""}
                  </p>
                  <p>
                    Previous successful weight:{" "}
                    {r.previousWeight === null
                      ? "No comparable successful sets"
                      : `${r.previousWeight} ${data.settings.units} · ${date(r.successfulDate)}`}
                  </p>
                  {target !== null && (
                    <p>
                      Recommended return target:{" "}
                      <strong>
                        {target} {data.settings.units}
                      </strong>{" "}
                      · {o?.percent ?? global ?? r.percent}% easing before
                      rounding
                    </p>
                  )}
                  <p>
                    {r.exercise.equipment === "barbell"
                      ? "Total load including bar; minimum is the configured bar weight."
                      : r.exercise.equipment === "dumbbell"
                        ? "Load per dumbbell; increment applies to each dumbbell."
                        : r.exercise.equipment === "assisted bodyweight"
                          ? "Assistance increases to ease the exercise, rounded up. Body mass is not estimated; adjust assistance manually if needed."
                          : r.exercise.equipment === "weighted bodyweight"
                            ? "Only added external load is reduced; body mass is not estimated."
                            : loaded
                              ? "Load rounded down to the configured increment."
                              : "No load reduction; use the optional volume phase."}
                  </p>
                  {r.handled ? (
                    <p>
                      This inactivity period has already been handled. Targets
                      will not be deloaded again.
                    </p>
                  ) : r.previousWeight === null ? (
                    <p>
                      Log a complete comparable exercise first. No weight is
                      inferred from scheduled targets or personal records.
                    </p>
                  ) : (
                    <div className="row">
                      <label>
                        Reduction (%) · {r.exercise.name}
                        <input
                          aria-label={`Reduction for ${r.exercise.name}`}
                          type="number"
                          min="0"
                          max="100"
                          value={o?.percent ?? global ?? r.percent}
                          onChange={(e) =>
                            override(id, {
                              percent: Number(e.target.value),
                              weight: undefined,
                            })
                          }
                        />
                      </label>
                      {loaded && (
                        <>
                          <label>
                            Equipment increment ({data.settings.units})
                            <input
                              aria-label={`Increment for ${r.exercise.name}`}
                              type="number"
                              min="0.01"
                              max="100"
                              step="any"
                              value={o?.step ?? r.step}
                              onChange={(e) =>
                                override(id, { step: Number(e.target.value) })
                              }
                            />
                          </label>
                          <label>
                            Optional load override ({data.settings.units})
                            <input
                              aria-label={`Load override for ${r.exercise.name}`}
                              type="number"
                              min="0"
                              max="2000"
                              step="any"
                              value={o?.weight ?? ""}
                              placeholder="Use recommendation"
                              onChange={(e) =>
                                override(id, {
                                  weight:
                                    e.target.value === ""
                                      ? undefined
                                      : Number(e.target.value),
                                })
                              }
                            />
                          </label>
                        </>
                      )}
                    </div>
                  )}
                </article>
              );
            })}
            <label className="return-select">
              <input
                type="checkbox"
                checked={volume}
                onChange={(e) => setVolume(e.target.checked)}
              />
              Use a temporary volume phase
            </label>
            <p>
              Core 5×5 lifts return through 3×5 → 4×5 → 5×5. Deadlifts stay 1×5.
              Accessories start with fewer sets and lower repetition targets.
              Every stage requires success and your recovery confirmation.
              Weight progression resumes after the final stage; templates stay
              unchanged.
            </p>
          </fieldset>
          {!valid && (
            <p role="alert">
              Use finite loads from 0 to 2000, percentages from 0 to 100 and
              increments above 0 up to 100.
            </p>
          )}
          <button
            className="primary wide"
            disabled={busy || !!block || !changes.length || !valid}
            onClick={() => setPreview(true)}
          >
            Preview changes
          </button>
        </>
      ) : (
        <>
          {changes.map((c) => {
            const r = rows.find((r) => r.exercise.id === c.exerciseId)!;
            const actual =
              c.previousWeight > 0
                ? (r.exercise.equipment === "assisted bodyweight"
                    ? c.weight / c.previousWeight - 1
                    : 1 - c.weight / c.previousWeight) * 100
                : 0;
            return (
              <article key={c.exerciseId}>
                <h3>{r.exercise.name}</h3>
                <p>
                  Previous successful: {c.previousWeight} {data.settings.units}{" "}
                  → Return target:{" "}
                  <strong>
                    {c.weight} {data.settings.units}
                  </strong>
                </p>
                <p>
                  {c.percent}% requested easing
                  {overrides[c.exerciseId]?.weight !== undefined
                    ? " · manual load override"
                    : ""}
                  . After rounding: {actual.toFixed(1)}%{" "}
                  {r.exercise.equipment === "assisted bodyweight"
                    ? "more assistance"
                    : "external load reduction"}
                  .
                </p>
                <p>
                  Current scheduled target:{" "}
                  {data.progression[c.exerciseId].weight} {data.settings.units}.
                  Failure/success counters and accessory increase suggestions
                  will be cleared.
                </p>
                <p>
                  {volume
                    ? `Temporary volume: ${[0, 1, 2].map((stage) => volumeLabel(returnPrescription(r.prescription, stage as 0 | 1 | 2))).join(" → ")}`
                    : `Volume: ${volumeLabel(r.prescription)}`}
                </p>
              </article>
            );
          })}
          <p>
            {data.active
              ? "Your empty active workout keeps its identity and notes; selected targets and sets will be updated."
              : "The selected targets will be used when you start your next workout."}{" "}
            Historical records and personal records are preserved.
          </p>
          <div className="row">
            <button disabled={busy} onClick={() => setPreview(false)}>
              Modify plan
            </button>
            <button
              className="primary"
              disabled={busy || !!block || !valid}
              onClick={async () => {
                try {
                  if (await change((s) => acceptReturnPlan(s, changes, volume)))
                    close();
                  else
                    setError(
                      "The plan could not be saved. Close this preview and check the storage error before trying again.",
                    );
                } catch (e) {
                  setError(String(e));
                }
              }}
            >
              Accept return plan
            </button>
          </div>
        </>
      )}
      <button
        disabled={busy}
        onClick={async () => {
          if (
            await change((s) => {
              s.returnTraining.dismissedPeriod = inactivity(s).period;
            })
          )
            close();
        }}
      >
        Decline recommendation
      </button>
      <details>
        <summary>Background references</summary>
        <p>
          The NSCA/CSCCa guidance supports reduced training demands during
          return periods in collegiate athletes; it does not validate this
          percentage table. Halonen et al. studied detraining and retraining in
          previously untrained adults, not individual load prescriptions.
        </p>
        <p>
          <a
            href="https://stronglifts.com/stronglifts-5x5/progress/"
            target="_blank"
            rel="noreferrer"
          >
            StrongLifts progression
          </a>{" "}
          ·{" "}
          <a
            href="https://www.nsca.com/contentassets/202023e9d6c440dab582d9d87c0f3729/cscca_and_nsca_joint_consensus_guidelines_for.1.pdf"
            target="_blank"
            rel="noreferrer"
          >
            NSCA/CSCCa (2019)
          </a>{" "}
          ·{" "}
          <a
            href="https://doi.org/10.1111/sms.14739"
            target="_blank"
            rel="noreferrer"
          >
            Halonen et al. (2024)
          </a>
        </p>
      </details>
    </ModalSheet>
  );
}
