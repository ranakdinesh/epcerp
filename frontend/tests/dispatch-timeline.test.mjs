import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';

const path = new URL('../src/server/purchasing/dispatch/timeline.ts', import.meta.url);
const compiled = ts.transpileModule(readFileSync(path, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
}).outputText;
const { dispatchTimeline } = await import(`data:text/javascript;base64,${Buffer.from(compiled).toString('base64')}`);

test('dispatch has seven calendar days starting on the clearance completion day', () => {
    assert.deepEqual(dispatchTimeline('2026-12-29', '2026-12-29'), {
        start_date: '2026-12-29', due_date: '2027-01-05', days_elapsed: 0, days_remaining: 7, days_late: 0, status: 'pending',
    });
});

test('dispatch is still pending on the deadline and overdue the following day', () => {
    const start = '2026-12-29';
    assert.deepEqual(dispatchTimeline(start, '2027-01-05'), {
        start_date: start, due_date: '2027-01-05', days_elapsed: 7, days_remaining: 0, days_late: 0, status: 'pending',
    });
    assert.deepEqual(dispatchTimeline(start, '2027-01-06'), {
        start_date: start, due_date: '2027-01-05', days_elapsed: 8, days_remaining: 0, days_late: 1, status: 'overdue',
    });
});

test('recorded dispatch freezes the timer at the actual dispatch date', () => {
    const onTime = dispatchTimeline('2026-12-29', '2027-01-15', '2027-01-04');
    assert.equal(onTime.status, 'done');
    assert.equal(onTime.days_elapsed, 6);
    assert.equal(onTime.days_late, 0);
    const late = dispatchTimeline('2026-12-29', '2027-01-15', '2027-01-07');
    assert.equal(late.status, 'done');
    assert.equal(late.days_elapsed, 9);
    assert.equal(late.days_late, 2);
});

const timelineUrl = `data:text/javascript;base64,${Buffer.from(compiled).toString('base64')}`;
const source = readFileSync(new URL('../src/server/purchasing/dispatch/schedule.ts', import.meta.url), 'utf8');
const schedule = ts.transpileModule(source.replace('./timeline', timelineUrl), {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
}).outputText;
const { compareDispatch } = await import(`data:text/javascript;base64,${Buffer.from(schedule).toString('base64')}`);

test('dispatch compares known same-day IST times and supports older date-only records', () => {
    const date = '2027-01-06';
    const plan = { date, time: '09:00' };
    const today = { date, time: '18:00' };
    assert.equal(compareDispatch(plan, '', { date, time: '09:00' }, today).status, 'on_time');
    assert.equal(compareDispatch(plan, '', { date, time: '09:01' }, today).status, 'late');
    assert.equal(compareDispatch(plan, '', { date }, today).status, 'on_time');
    assert.equal(compareDispatch(plan, '', undefined, today).status, 'overdue');
    assert.equal(compareDispatch({ date }, '', undefined, today).status, 'pending');
    assert.equal(compareDispatch(undefined, '', undefined, today).status, 'unplanned');
});

test('dispatch uses the seven-day clearance deadline when a planned date is absent', () => {
    const today = { date: '2027-01-06', time: '01:00' };
    assert.equal(compareDispatch(undefined, '2026-12-29', undefined, today).status, 'overdue');
    assert.equal(compareDispatch(undefined, '2026-12-29', { date: '2027-01-05', time: '23:59' }, today).status, 'on_time');
});
