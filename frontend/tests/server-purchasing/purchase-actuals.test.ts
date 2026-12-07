import assert from 'node:assert/strict';
import test from 'node:test';
import { purchaseActuals } from '../../src/server/purchasing/schedule/actuals';
import { buildPurchaseSchedule } from '../../src/server/purchasing/schedule/plan';

const at = (day: string, time: string) => `2026-12-${day}T${time}:00+05:30`;
const started = at('01','00:00');
const deadline = at('02','12:00');
const completed = at('02','12:01');
const schedule = buildPurchaseSchedule('2026-12-01', '2027-01-29')!;
const noTender = { pending: false, recorded_at: null };

test('actual clocks measure from unlock and freeze with exact lateness at completion', () => {
    const progress = new Map([[1, completed]]);
    const result = purchaseActuals(progress, started, noTender, schedule, new Date(at('02','14:01')));
    const items = result.find(step => step.code === 'PUR-01')!;
    assert.equal(items.started_at, started);
    assert.equal(items.completed_at, completed);
    assert.equal(items.status, 'late');
    assert.equal(items.delayed_ms, 60_000);
    assert.equal(items.elapsed_ms, 129_660_000);
    for (const code of ['PUR-VENDORS', 'PUR-02']) {
        const step = result.find(step => step.code === code)!;
        assert.equal(step.started_at, completed);
        assert.equal(step.elapsed_ms, 7_200_000);
    }
    const quotes = result.find(step => step.code === 'PUR-03')!;
    assert.equal(quotes.status, 'waiting');
    assert.equal(quotes.elapsed_ms, null);

    const exactlyOnTime = purchaseActuals(new Map([[1, deadline]]), started, noTender, schedule, new Date(completed))[0];
    assert.equal(exactlyOnTime.status, 'on_time');
    assert.equal(exactlyOnTime.delayed_ms, 0);
    const open = purchaseActuals(new Map(), started, noTender, schedule, new Date(completed))[0];
    assert.equal(open.status, 'overdue');
    assert.equal(open.completed_at, null);
    assert.equal(open.delayed_ms, 60_000);
});

test('tender and missing historical records contribute to availability without guessed timestamps', () => {
    const ready = new Map<number, string | null>([[1, started], [2, started], [3, started], [4, started]]);
    const awardTime = at('02','12:00');
    const read = (progress: ReadonlyMap<number, string | null>, award: { pending: boolean; recorded_at: string | null }) =>
        purchaseActuals(progress, started, award, null, new Date(completed)).find(step => step.code === 'PUR-05')!;
    assert.equal(read(ready, { pending: true, recorded_at: null }).status, 'waiting');
    assert.equal(read(ready, { pending: false, recorded_at: awardTime }).started_at, awardTime);
    ready.set(4, null);
    assert.equal(read(ready, noTender).status, 'unrecorded');
    assert.equal(read(ready, noTender).elapsed_ms, null);
});
