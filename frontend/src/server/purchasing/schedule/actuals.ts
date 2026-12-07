import { purchasePrerequisites, purchaseProcess } from '../../../components/processes/process-directory';
import { latestInstant } from './timestamps';
import type { PurchaseSchedule } from './plan';

export type ActualPurchaseStep = {
    code: string;
    started_at: string | null;
    completed_at: string | null;
    planned_finish: string | null;
    elapsed_ms: number | null;
    delayed_ms: number | null;
    status: 'waiting' | 'unrecorded' | 'running' | 'overdue' | 'on_time' | 'late' | 'completed';
};

export function purchaseActuals(
    completed: ReadonlyMap<number, string | null>,
    purchasingAvailableAt: string | null,
    award: { pending: boolean; recorded_at: string | null },
    schedule: PurchaseSchedule | null,
    asOf: Date,
): ActualPurchaseStep[] {
    const deadlines = new Map(schedule?.steps.map(step => [step.code, step.planned_finish]));
    return purchaseProcess.steps.map(step => {
        const number = step.sourceNumber ?? step.number;
        const isComplete = completed.has(number);
        const finished = completed.get(number) ?? null;
        const dependencies = purchasePrerequisites(number);
        const knownGates = [purchasingAvailableAt, ...dependencies.map(gate => completed.get(gate))];
        if (number >= 5 && (award.pending || award.recorded_at)) knownGates.push(award.recorded_at);
        const gatesCleared = !!purchasingAvailableAt && dependencies.every(gate => completed.has(gate)) && !(number >= 5 && award.pending);
        const available = gatesCleared ? latestInstant(knownGates) : null;
        const start = available && (!finished || Date.parse(available) <= Date.parse(finished)) ? available : null;
        const finishDeadline = deadlines.get(step.code) ?? null;
        const end = finished ? Date.parse(finished) : asOf.getTime();
        const canMeasure = !!start && (!isComplete || !!finished);
        const elapsed = canMeasure ? Math.max(0, end - Date.parse(start)) : null;
        const late = finishDeadline && (finished || !isComplete && start)
            ? Math.max(0, end - Date.parse(finishDeadline)) : null;
        const status = isComplete
            ? late === null ? 'completed' : late > 0 ? 'late' : 'on_time'
            : start ? late && late > 0 ? 'overdue' : 'running' : gatesCleared ? 'unrecorded' : 'waiting';
        return {
            code: step.code,
            started_at: start,
            completed_at: finished,
            planned_finish: finishDeadline,
            elapsed_ms: elapsed,
            delayed_ms: late,
            status,
        };
    });
}
