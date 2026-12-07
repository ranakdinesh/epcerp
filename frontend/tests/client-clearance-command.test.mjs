import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import ts from 'typescript';
const source=readFileSync(new URL('../src/components/purchase-fms/client-clearance-model.ts',import.meta.url),'utf8');
const compiled=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText;
const {clearanceReceiptCommand}=await import(`data:text/javascript;base64,${Buffer.from(compiled).toString('base64')}`);

test('client clearance submits the actual email receipt date and reviewed versions only',()=>{
 const form = new FormData();
 form.set('received_date', '2026-10-11');
 form.set('actor_id', 'forged');
 form.set('mdcc_ref', 'forged');
 assert.deepEqual(clearanceReceiptCommand({version:1, quality_version:2}, form),{
  version:1, quality_version:2, received_date:'2026-10-11',
 });
});
