import { indiaDate } from '../../personal-tasks/validation';
import { indiaInstant } from '../core/time';
import { compareDispatch, dispatchDelayed, dispatchStep, type DispatchComparison } from '../dispatch/schedule';
import { done } from './policy';
import type { Source, StageRecord } from './types';

// Lists for these steps show their own evidence instead of the LOI state.
const listedStages = [15, 19, 20];

export function purchaseDelays(source: Source, at = new Date()) {
    const today = { date: indiaDate(at), time: indiaInstant(at.toISOString()).slice(11, 16) };
    const delayedSteps = new Set<number>();
    const comparisons: Record<string, DispatchComparison> = {};
    const stageRecords: Record<string, Record<number, StageRecord>> = {};
    for (const bo of source.bos) {
        const grouped = new Map(bo.grouped.map(fact => [fact.number, fact]));
        for (const pkg of bo.packages) {
            const facts = new Map(pkg.evidence.map(fact => [fact.number, fact]));
            stageRecords[pkg.id] = Object.fromEntries(listedStages.map(number => {
                const fact = facts.get(number);
                return [number, { state: fact?.state ?? 'not_started', date: fact?.completion?.date ?? '', name: fact?.completion?.name ?? '' }];
            }));
            if (pkg.source_blockers.length) continue;
            const clearance = facts.get(15)?.recorded_at;
            const plan = pkg.coordination.find(step => step.number === dispatchStep);
            const comparison = compareDispatch(
                plan?.planned_date ? { date: plan.planned_date, time: plan.planned_time } : undefined,
                clearance ? indiaDate(new Date(clearance)) : '',
                facts.get(dispatchStep)?.actual_dispatch,
                today,
            );
            comparisons[pkg.id] = comparison;
            if (dispatchDelayed(comparison)) delayedSteps.add(dispatchStep);
            for (const step of pkg.coordination) {
                if (step.number === 18 || step.number === dispatchStep) continue;
                const fact = grouped.get(step.number) ?? facts.get(step.number);
                if (step.planned_date && step.planned_date < today.date && !done(fact?.state ?? '')) {
                    delayedSteps.add(step.number);
                }
            }
        }
    }
    return {
        dispatch_delayed: delayedSteps.has(dispatchStep),
        delayed_steps: [...delayedSteps].sort((a, b) => a - b),
        dispatch_comparisons: comparisons,
        stage_records: stageRecords,
    };
}
