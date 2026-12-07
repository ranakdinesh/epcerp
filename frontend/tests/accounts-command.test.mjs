import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import ts from 'typescript';
const source=readFileSync(new URL('../src/components/purchase-fms/accounts-model.ts',import.meta.url),'utf8');
const compiled=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.ESNext}}).outputText;
const {accountsCompletionCommand}=await import(`data:text/javascript;base64,${Buffer.from(compiled).toString('base64')}`);

test('Accounts Done sends only the current versions and optional voucher reference',()=>{
 const form = new FormData();
 form.set('voucher_ref','Voucher 102');
 form.set('officer_name','forged');
 form.set('acceptance_date','2000-01-01');
 form.set('booked_amount','789');
 const records={record:{version:2},source:{engineer_version:3}};
 assert.deepEqual(accountsCompletionCommand(records,form),{version:2,engineer_version:3,voucher_ref:'Voucher 102'});
 assert.deepEqual(accountsCompletionCommand({...records,record:null},new FormData()),{version:0,engineer_version:3,voucher_ref:''});
});
