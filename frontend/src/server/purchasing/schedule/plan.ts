import { purchaseProcess } from '../../../components/processes/process-directory';
import { weights } from '../progress/policy';

export const calendarDay = 86_400_000;
export const maxCommittedDays = 36_501;
const indiaOffset = 19_800_000;
const weightScale = 1_000;

export type PlannedPurchaseStep = {
    code: string;
    number: number;
    label: string;
    phase: string;
    weight_percent: number | null;
    allocated_days: number | null;
    planned_start: string;
    planned_finish: string;
};

export type PurchaseSchedule = {
    committed_days: number;
    allocated_days: number;
    allocated_percent: number;
    planned_purchase_finish: string;
    steps: PlannedPurchaseStep[];
};

export function buildPurchaseSchedule(loaDate: string, projectFinish: string): PurchaseSchedule | null {
    if (!loaDate || !projectFinish) return null;
    const loa = Date.parse(loaDate + 'T00:00:00+05:30');
    const end = Date.parse(projectFinish + 'T00:00:00+05:30');
    const committedDays = (end - loa) / calendarDay + 1;
    if (!Number.isInteger(committedDays) || committedDays < 1 || committedDays > maxCommittedDays) return null;

    // Each weight unit is 0.1% of the committed duration. Every offset is an integer number of milliseconds.
    const unitMilliseconds = committedDays * (calendarDay / weightScale);
    const at = (units: number) => new Date(loa + units * unitMilliseconds + indiaOffset).toISOString().replace('Z', '+05:30');
    let cumulative = 0;
    const steps = purchaseProcess.steps.map(step => {
        const weight = weights[(step.sourceNumber ?? step.number) - 1] ?? null;
        const plannedStart = at(cumulative);
        cumulative += weight ?? 0;
        return {
            code: step.code,
            number: step.number,
            label: step.label,
            phase: step.group,
            weight_percent: weight === null ? null : weight / 10,
            allocated_days: weight === null ? null : committedDays * weight / weightScale,
            planned_start: plannedStart,
            planned_finish: at(cumulative),
        };
    });
    return {
        committed_days: committedDays,
        allocated_days: committedDays * cumulative / weightScale,
        allocated_percent: cumulative / 10,
        planned_purchase_finish: at(cumulative),
        steps,
    };
}
