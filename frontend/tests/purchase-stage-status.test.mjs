import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';

const path = new URL('../src/components/purchase-fms/stage-list-model.ts', import.meta.url);
const compiled = ts.transpileModule(readFileSync(path, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
}).outputText;
const { stageStatus } = await import(`data:text/javascript;base64,${Buffer.from(compiled).toString('base64')}`);

test('dispatch clearance, PE confirmation and Accounts lists each show their own status', () => {
    for (const state of ['completed', 'not_started', 'blocked']) {
        const shown = [15, 19, 20].map(stage => stageStatus(stage, { state, date: '', name: '' }));
        assert.equal(new Set(shown).size, 3);
        assert.ok(shown.every(label => !/released/i.test(label)));
    }
});

test('a package without recorded evidence is awaiting this step', () => {
    assert.equal(stageStatus(15), 'Awaiting client clearance');
    assert.equal(stageStatus(19), 'Awaiting engineer confirmation');
    assert.equal(stageStatus(20), 'Awaiting Accounts acceptance');
});
