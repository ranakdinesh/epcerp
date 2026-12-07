import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';

const source = readFileSync(new URL('../src/lib/purchase-delivery.ts', import.meta.url), 'utf8');
const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext } });
const { purchaseDelivery, deliveryTerm } = await import(`data:text/javascript;base64,${Buffer.from(outputText).toString('base64')}`);

test('calendar-month terms retain the PO day or use the last day of the target month', () => {
    for (const [date, months, expected] of [
        ['2026-01-31', '1', '2026-02-28'],
        ['2028-01-31', '1', '2028-02-29'],
        ['2027-08-31', '6', '2028-02-29'],
        ['2026-01-31', '2', '2026-03-31'],
        ['2026-12-25', '1', '2027-01-25'],
    ]) {
        assert.deepEqual(purchaseDelivery(date, 0, months, false, '2027-01-01'), {
            quantity: Number(months), unit: 'calendar months', basis: 'PO date', expected_date: expected,
        });
    }
    assert.equal(deliveryTerm(purchaseDelivery('2026-01-31', 0, '1')), '1 calendar month from PO date');
});

test('new day-based POs count from the printed date and historic terms retain the release basis', () => {
    assert.equal(purchaseDelivery('2026-12-01', 7, undefined, true, '2026-12-10').expected_date, '2026-12-08');
    assert.deepEqual(purchaseDelivery('2026-12-01', 7, undefined, false, '2026-12-10'), {
        quantity: 7, unit: 'calendar days', basis: 'PO release', expected_date: '2026-12-17',
    });
    assert.equal(purchaseDelivery('2026-12-01', 7).expected_date, null);
    assert.equal(purchaseDelivery('2026-02-30', 0, '1').expected_date, null);
    assert.equal(purchaseDelivery('2026-12-01', 0), null);
    assert.equal(purchaseDelivery('2026-12-01', 0, '121'), null);
});
