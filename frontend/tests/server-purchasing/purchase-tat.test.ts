import assert from 'node:assert/strict';
import test from 'node:test';
import { buildPurchaseSchedule } from '../../src/server/purchasing/schedule/plan';
import { buildPurchaseTat } from '../../src/server/purchasing/schedule/tat';

const plan = buildPurchaseSchedule('2026-12-01', '2027-01-29')!;
const dueProject = '2027-01-29';
const asOf = new Date('2027-01-30T08:00:00+05:30');

test('purchasing and project completion are tracked against their respective planned milestones', () => {
    const completedAt = new Map([[20, '2027-01-07T14:24:00+05:30']]);
    const report = buildPurchaseTat({ schedule: plan, completedAt,
        plannedProjectFinish: dueProject, actualProjectFinish: '2027-01-29', projectClosed: true, asOf });
    assert.equal(report.purchasing.planned_finish, '2027-01-06T14:24:00.000+05:30');
    assert.equal(report.purchasing.actual_finish, completedAt.get(20));
    assert.equal(report.purchasing.status, 'late');
    assert.equal(report.purchasing.delay_ms, 86_400_000);
    assert.equal(report.project.actual_finish, '2027-01-29');
    assert.equal(report.project.status, 'on_time');
    assert.equal(report.project.delay_ms, 0);
});

test('open milestones accrue delay only after their own finish and stop at actual completion', () => {
    const build = (at: string, completedAt = new Map<number, string>()) => buildPurchaseTat({
        schedule: plan, completedAt, plannedProjectFinish: dueProject, actualProjectFinish: null, projectClosed: false, asOf: new Date(at),
    });
    const due = build('2027-01-29T23:59:59+05:30');
    assert.equal(due.purchasing.status, 'overdue');
    assert.equal(due.purchasing.actual_finish, null);
    assert.equal(due.project.status, 'in_progress');
    const late = build('2027-01-30T00:00:00+05:30');
    assert.equal(late.project.status, 'overdue');
    assert.equal(late.project.delay_ms, 86_400_000);
    const completed = build('2027-02-08T00:00:00+05:30', new Map([[20, plan.planned_purchase_finish]]));
    assert.equal(completed.purchasing.delay_ms, 0);
    assert.equal(completed.purchasing.status, 'on_time');
});

test('missing dates and historical completion evidence leave the relevant delay blank', () => {
    const complete = new Map<number, string | null>([[20, null]]);
    const unknown = buildPurchaseTat({ schedule: plan, completedAt: complete,
        plannedProjectFinish: dueProject, actualProjectFinish: null, projectClosed: true, asOf });
    assert.equal(unknown.purchasing.status, 'unrecorded');
    assert.equal(unknown.project.status, 'unrecorded');
    assert.equal(unknown.purchasing.delay_ms, null);
    assert.equal(unknown.project.delay_ms, null);
    const unplanned = buildPurchaseTat({ schedule: null, completedAt: new Map([[20, plan.planned_purchase_finish]]),
        plannedProjectFinish: null, actualProjectFinish: '2027-01-29', projectClosed: false, asOf });
    assert.equal(unplanned.purchasing.status, 'completed');
    assert.equal(unplanned.project.status, 'completed');
    assert.equal(unplanned.project.delay_ms, null);
});
