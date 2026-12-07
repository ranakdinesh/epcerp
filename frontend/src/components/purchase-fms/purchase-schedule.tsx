"use client";

import Link from "next/link";
import { useEffect, useState, type SubmitEvent } from "react";
import { ValidatedForm, ValidatedInput, ValidatedLabel, ValidatedTextarea } from "@/components/ui/validated-controls";
import { displayServerErrors } from "@/components/ui/server-field-errors";
import {purchaseProcess} from "@/components/processes/process-directory";
import type {FinishMilestone, PurchaseTat} from "@/server/purchasing/schedule/tat";
import type {ActualPurchaseStep} from "@/server/purchasing/schedule/actuals";
import {DelayBadge} from "./dispatch-comparison";
import type { PlannedPurchaseStep, PurchaseSchedule } from "@/server/purchasing/schedule/plan";
import { read, purchaseProjectHref } from "./data";
import { PurchaseSectionHeader } from "./purchase-layout";
import "./purchase-schedule.css";

type ScheduleData = {
  loa_date: string;
  planned_completion_date: string;
  version: number;
  can_edit: boolean;
  schedule: PurchaseSchedule | null;
  actuals: ActualPurchaseStep[];
  tat: PurchaseTat;
};

const dateFormat = new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
const daysFormat = new Intl.NumberFormat("en-IN", { maximumFractionDigits: 3 });
const dateLabel = (date: string) => dateFormat.format(new Date(date.slice(0, 10) + "T00:00:00Z"));
const daysLabel = (days: number) => `${daysFormat.format(days)} ${days === 1 ? "day" : "days"}`;

function DateTime({value}: {value: string}) {
  const time = value.slice(11, 23);
  const [hms, fraction = ""] = time.split(".");
  const ending = fraction.replace(/0+$/, "");
  const clock = ending ? `${hms}.${ending}` : hms.endsWith(":00") ? hms.slice(0, 5) : hms;
  return <time dateTime={value}>{dateLabel(value)} <span>{clock}</span></time>;
}

function Plan({schedule, project}: {schedule: PurchaseSchedule; project: string}) {
  const phases = new Map<string, PlannedPurchaseStep[]>();
  for (const step of schedule.steps) {
    const phase = phases.get(step.phase);
    if (phase) phase.push(step);
    else phases.set(step.phase, [step]);
  }
  return <>
    <section className="purchase-schedule-phases" aria-labelledby="purchase-phase-heading">
      <h3 id="purchase-phase-heading">Project time allocated to purchasing</h3>
      <p>{daysLabel(schedule.allocated_days)} of {daysLabel(schedule.committed_days)} · {schedule.allocated_percent}%</p>
      <div className="purchase-schedule-bar" aria-hidden="true">
        {[...phases].map(([phase, steps]) => {
          const weight = steps.reduce((sum, step) => sum + (step.weight_percent ?? 0), 0);
          return <span key={phase} style={{width: `${weight}%`}} />;
        })}
      </div>
      <ul className="purchase-schedule-phase-links" aria-label="Jump to a phase">
        {[...phases].map(([phase, steps], index) => <li key={phase}>
          <a href={`#purchase-phase-${index + 1}`}>{phase.split(" · ")[1] ?? phase}</a>
          <span>{daysLabel(steps.reduce((sum, step) => sum + (step.allocated_days ?? 0), 0))}</span>
        </li>)}
      </ul>
    </section>
    <section className="purchase-schedule-steps" aria-labelledby="purchase-steps-heading">
      <h3 id="purchase-steps-heading">Planned steps</h3>
      <p>Times are in India Standard Time. Checkpoints share the next step’s start time.</p>
      {[...phases].map(([phase, steps], index) => <section key={phase} id={`purchase-phase-${index + 1}`} className="purchase-schedule-phase">
        <h4>{phase}</h4>
        <div className="purchase-schedule-row purchase-schedule-column-labels" aria-hidden="true">
          <span>Step</span><span>Allocation</span><span>Planned start</span><span>Planned finish</span>
        </div>
        <ol className="purchase-schedule-list" start={steps[0].number} aria-label={phase}>
          {steps.map(step => <StepRow key={step.code} step={step} project={project}/>)}
        </ol>
      </section>)}
    </section>
  </>;
}

function StepRow({step, project}: {step: PlannedPurchaseStep; project: string}) {
  return <li className="purchase-schedule-row">
    <div className="purchase-schedule-task">
      <span aria-hidden="true">{step.number}</span>
      <Link href={purchaseProjectHref(project, step.code)}>{step.label}</Link>
    </div>
    <div className="purchase-schedule-weight">{step.allocated_days === null
      ? <span>Checkpoint</span>
      : <><strong>{daysLabel(step.allocated_days)}</strong><span>{step.weight_percent}%</span></>}</div>
    <div className="purchase-schedule-date"><span className="purchase-schedule-date-label">Start</span><DateTime value={step.planned_start}/></div>
    <div className="purchase-schedule-date"><span className="purchase-schedule-date-label">Finish</span><DateTime value={step.planned_finish}/></div>
  </li>;
}

const actualLabels: Record<ActualPurchaseStep["status"], string> = {
  waiting: "Waiting for prerequisites", unrecorded: "Start time unavailable", running: "In progress", overdue: "Overdue",
  on_time: "On time", late: "Completed late", completed: "Completed",
};

function elapsedLabel(ms: number) {
  if (ms > 0 && ms < 1000) return "<1 sec";
  const seconds = Math.floor(ms / 1000);
  const units = [[86400, "d"], [3600, "h"], [60, "min"], [1, "sec"]] as const;
  return units.map(([unit, name], index) => {
    const count = Math.floor((index ? seconds % units[index - 1][0] : seconds) / unit);
    return count ? `${count} ${name}` : "";
  }).filter(Boolean).join(" ") || "0 sec";
}

function ActualTimeline({actuals, project, schedule, overview = false}: {
  actuals: ActualPurchaseStep[];
  project: string;
  schedule?: PurchaseSchedule | null;
  overview?: boolean;
}) {
  const [delayedOnly, setDelayedOnly] = useState(false);
  const stepPlans = new Map(schedule?.steps.map(step => [step.code, step]));
  const delays = actuals.filter(step => step.status === "overdue" || step.status === "late").length;
  const byStep = new Map(actuals.map(timing => [timing.code, timing]));
  return <section className="purchase-schedule-steps" aria-labelledby="purchase-actual-heading">
    <div className="purchase-tat-list-heading">
      <div>
        <h3 id="purchase-actual-heading">{overview ? "Step performance" : "Actual timing and delay"}</h3>
        <p>Times are in IST. Time taken measures calendar time from availability to completion.</p>
      </div>
      {overview && <ValidatedLabel className="purchase-tat-filter">
        <ValidatedInput type="checkbox" checked={delayedOnly} onChange={event => setDelayedOnly(event.target.checked)}/>
        Delayed steps only ({delays})
      </ValidatedLabel>}
    </div>
    {delayedOnly && !delays ? <p className="purchase-schedule-empty" role="status">No steps show a delay against the plan.</p> : <div className="purchase-schedule-phase">
      <div className="purchase-schedule-row purchase-schedule-column-labels" aria-hidden="true">
        <span>Step</span><span>{overview ? "Allocated time" : "Available since"}</span><span>Planned / actual finish</span><span>Time taken / delay</span>
      </div>
      <ol className="purchase-schedule-list" aria-label="Actual purchase steps">
        {purchaseProcess.steps.map(step => {
          const actual = byStep.get(step.code);
          if (!actual || delayedOnly && actual.status !== "late" && actual.status !== "overdue") return null;
          const plan = stepPlans.get(step.code);
          return <li key={step.code} className="purchase-schedule-row purchase-actual-row">
            <div className="purchase-schedule-task">
              <span aria-hidden="true">{step.number}</span>
              <div><Link href={purchaseProjectHref(project, step.code)}>{step.label}</Link>
                <div className="purchase-actual-status">
                  {["late", "overdue"].includes(actual.status) && <DelayBadge/>}
                  <span>{actualLabels[actual.status]}</span>
                </div>
              </div>
            </div>
            {overview
              ? <div className="purchase-schedule-date">
                <span className="purchase-schedule-date-label">Allocated time</span>
                {plan ? plan.allocated_days === null ? "Checkpoint" : daysLabel(plan.allocated_days) : "Not planned"}
              </div>
              : <div className="purchase-schedule-date"><span className="purchase-schedule-date-label">Available since</span>{actual.started_at ? <ActualDateTime value={actual.started_at}/> : actual.status === "waiting" ? "Pending" : "Not recorded"}</div>}
            <dl className="purchase-actual-detail">
              <div><dt>Planned finish</dt><dd>{actual.planned_finish ? <DateTime value={actual.planned_finish}/> : "Not planned"}</dd></div>
              <div><dt>Actual finish</dt><dd>{actual.completed_at ? <ActualDateTime value={actual.completed_at}/> : "Not recorded"}</dd></div>
            </dl>
            <dl className="purchase-actual-detail">
              <div><dt>{actual.status === "running" || actual.status === "overdue" ? "Elapsed" : "Time taken"}</dt><dd>{actual.elapsed_ms === null ? "—" : elapsedLabel(actual.elapsed_ms)}</dd></div>
              <div><dt>Delay</dt><dd>{actual.delayed_ms === null ? "—" : elapsedLabel(actual.delayed_ms)}</dd></div>
            </dl>
          </li>;
        })}
      </ol>
    </div>}
  </section>;
}

function ActualDateTime({value}: {value: string}) {
  const local = new Date(Date.parse(value) + 19_800_000).toISOString().replace("Z", "+05:30");
  return <DateTime value={local}/>;
}

const milestoneLabels: Record<FinishMilestone["status"], string> = {
  in_progress: "In progress", overdue: "Overdue", on_time: "On time",
  late: "Completed late", completed: "Completed", unrecorded: "Completion date missing",
};

function MilestoneCard({milestone, purchase = false}: {milestone: FinishMilestone; purchase?: boolean}) {
  const delayed = milestone.status === "late" || milestone.status === "overdue";
  const finish = (value: string | null) => value
    ? purchase ? <ActualDateTime value={value}/> : <time dateTime={value}>{dateLabel(value)}</time>
    : null;
  return <section className="purchase-tat-card" aria-label={purchase ? "Purchase completion" : "Project completion"}>
    <div className="purchase-tat-card-heading">
      <h3>{purchase ? "Purchase completion" : "Project completion"}</h3>
      {delayed ? <DelayBadge>{milestoneLabels[milestone.status]}</DelayBadge> : <span>{milestoneLabels[milestone.status]}</span>}
    </div>
    <p>{purchase ? "Final Accounts Acceptance across required work packages" : "Actual end date recorded in the project record"}</p>
    <dl>
      <div><dt>Planned finish</dt><dd>{finish(milestone.planned_finish) ?? "Not planned"}</dd></div>
      <div><dt>Actual finish</dt><dd>{finish(milestone.actual_finish) ?? "Not recorded"}</dd></div>
      <div><dt>{milestone.status === "overdue" ? "Delay to date" : "Delay"}</dt><dd>{milestone.delay_ms === null
        ? "—" : purchase ? elapsedLabel(milestone.delay_ms) : daysLabel(milestone.delay_ms / 86_400_000)}</dd></div>
    </dl>
  </section>;
}

export function PurchaseScheduleWorkspace({project}: {project: string}) {
  const url = `/api/purchase-fms/projects/${encodeURIComponent(project)}/schedule`;
  const [data, setData] = useState<ScheduleData | null>(null);
  const [error, setError] = useState("");
  const [reload, setReload] = useState(0);
  const [editing, setEditing] = useState(false);
  const [notice, setNotice] = useState("");
  const [mode, setMode] = useState<"tat" | "plan" | "actual">("tat");

  useEffect(() => {
    const controller = new AbortController();
    read<ScheduleData>(url, controller.signal).then(value => {
      if (!controller.signal.aborted) { setData(value); setError(""); }
    }).catch(cause => {
      if (!controller.signal.aborted) setError(cause.message);
    });
    return () => controller.abort();
  }, [url, reload]);

  const showActual = mode !== "plan" || data?.schedule === null;
  useEffect(() => {
    if (!showActual || editing) return;
    const refresh = () => setReload(value => value + 1);
    const timer = window.setInterval(() => { if (document.visibilityState === "visible") refresh(); }, 30_000);
    window.addEventListener("focus", refresh);
    return () => { window.clearInterval(timer); window.removeEventListener("focus", refresh); };
  }, [editing, showActual]);

  return <section className="purchase-schedule">
    <PurchaseSectionHeader title="Purchase schedule">
      {data?.can_edit && !editing && <button type="button" className="purchase-schedule-button" onClick={() => {
        setNotice("");
        setEditing(true);
      }}>{data.schedule ? "Edit schedule dates" : "Set schedule dates"}</button>}
    </PurchaseSectionHeader>
    {error && <p role="alert">{error} <button type="button" className="underline" onClick={() => setReload(reload + 1)}>Retry</button></p>}
    {!data && !error && <p role="status">Loading purchase schedule…</p>}
    {notice && <p role="status">{notice}</p>}
    {data && editing && <ScheduleDates data={data} url={url} close={() => setEditing(false)} reloadDates={() => {
      setEditing(false);
      setReload(reload + 1);
    }} saved={value => {
      setData(value);
      setEditing(false);
      setNotice("Schedule dates saved.");
      window.dispatchEvent(new CustomEvent("purchase-progress-saved", {detail: project}));
    }}/>}
    {data && <>
      <dl className={`purchase-schedule-summary ${mode === "tat" ? "purchase-tat-context" : ""}`}>
        <div><dt>Client LOA</dt><dd>{data.loa_date ? dateLabel(data.loa_date) : "Not recorded"}</dd></div>
        <div><dt>Committed duration</dt><dd>{data.schedule ? daysLabel(data.schedule.committed_days) : "Pending dates"}</dd></div>
        {mode !== "tat" && <>
          <div><dt>Planned purchase finish</dt><dd>{data.schedule ? <DateTime value={data.schedule.planned_purchase_finish}/> : "Pending dates"}</dd></div>
          <div><dt>Planned project finish</dt><dd>{data.planned_completion_date ? dateLabel(data.planned_completion_date) : "Not recorded"}</dd></div>
        </>}
      </dl>
      <div className="purchase-stage-tabs purchase-tat-views" role="group" aria-label="Purchase schedule view">
        <button type="button" aria-pressed={mode === "tat"} onClick={() => setMode("tat")}>TAT overview</button>
        {data.schedule && <button type="button" aria-pressed={mode === "plan"} onClick={() => setMode("plan")}>Planned schedule</button>}
        <button type="button" aria-pressed={mode === "actual"} onClick={() => setMode("actual")}>Actual timing and delay</button>
      </div>
      {!data.schedule && !editing &&
        <p className="purchase-schedule-empty" role="status">Enter the client Letter of Award date and planned project finish to calculate delays.{!data.can_edit && " Ask the project manager to record these dates."}</p>}
      {mode === "tat" && <div className="purchase-tat-milestones">
        <MilestoneCard milestone={data.tat.purchasing} purchase/>
        <MilestoneCard milestone={data.tat.project}/>
      </div>}
      {showActual && <ActualTimeline key={mode} actuals={data.actuals} project={project} schedule={data.schedule} overview={mode === "tat"}/>}
      {data.schedule && !showActual && <Plan schedule={data.schedule} project={project}/>}
    </>}
  </section>;
}

function ScheduleDates({data, url, close, reloadDates, saved}: {
  data: ScheduleData;
  url: string;
  close: () => void;
  reloadDates: () => void;
  saved: (data: ScheduleData) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [stale, setStale] = useState(false);
  const [error, setError] = useState("");
  async function save(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const fields = new FormData(form);
    setBusy(true);
    setError("");
    try {
      const response = await fetch(url, {
        method: "PATCH",
        headers: {"Content-Type": "application/json"},
        body: JSON.stringify({...Object.fromEntries(fields), expected_version: data.version}),
      });
      const value = await response.json();
      if (!response.ok) {
        if (response.status === 409) setStale(true);
        if (!displayServerErrors(form, value)) setError(typeof value.detail === "string" ? value.detail : "Could not save schedule dates.");
        return;
      }
      saved(value);
    } catch {
      setStale(true);
      setError("Could not confirm the save. Reload the schedule before retrying.");
    } finally {
      setBusy(false);
    }
  }
  return <ValidatedForm onSubmit={save} className="purchase-schedule-form">
    <fieldset disabled={busy}>
      <legend>Project schedule dates</legend>
      <p>The LOA starts the schedule at midnight IST. The planned project finish is the last committed calendar day.</p>
      <div className="purchase-schedule-form-fields">
        <ValidatedLabel>Client Letter of Award date<ValidatedInput name="loa_date" type="date" required defaultValue={data.loa_date}/></ValidatedLabel>
        <ValidatedLabel>Planned project finish<ValidatedInput name="planned_completion_date" type="date" required defaultValue={data.planned_completion_date}/></ValidatedLabel>
      </div>
      <ValidatedLabel>Reason for setting or changing dates<ValidatedTextarea name="reason" rows={2} maxLength={2000} required/></ValidatedLabel>
      {error && <p role="alert">{error}</p>}
      <div className="purchase-schedule-actions">
        <button type="button" className="purchase-schedule-button purchase-schedule-secondary" onClick={close}>Cancel</button>
        {stale
          ? <button type="button" className="purchase-schedule-button" onClick={reloadDates}>Reload schedule</button>
          : <button type="submit" className="purchase-schedule-button">{busy ? "Saving…" : "Save dates"}</button>}
      </div>
    </fieldset>
  </ValidatedForm>;
}
