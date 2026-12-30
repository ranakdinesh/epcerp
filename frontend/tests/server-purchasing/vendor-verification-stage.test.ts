import { purchaseDelivery } from '../../src/lib/purchase-delivery';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { fork } from 'node:child_process';
import test, { after } from 'node:test';
import sharp from 'sharp';
import { handleAuth } from '../../src/server/auth/http';
import { initializeAuth } from '../../src/server/auth/bootstrap';
import { login } from '../../src/server/auth/sessions';
import { actor as setDatabaseActor, pool, transaction } from '../../src/server/db';
import { AppError } from '../../src/server/errors';
import { handleMaster } from '../../src/server/master/http';
import { seal } from '../../src/server/master/documents/files';
import { status, review } from '../../src/server/master/verification/service';
import { execute as saveBudget } from '../../src/server/projects/budgets/service';
import { deliverAdvanceEmail, queueAdvanceEmails } from '../../src/server/purchasing/advances/email';
import { handleInbox } from '../../src/server/inbox/http';
import { handlePurchasing } from '../../src/server/purchasing/http';
import { catalogue, permitted } from '../../src/server/purchasing/core/catalogue';
import { workspace as quoteApprovals } from '../../src/server/purchasing/approvals/service';
import { upload as uploadTechnical } from '../../src/server/purchasing/technical/evidence';
import { upload as uploadSignedOrder } from '../../src/server/purchasing/orders/evidence';
import { workspace as orderWorkspace } from '../../src/server/purchasing/orders/service';
import { source as legacyGRNSource } from '../../src/server/purchasing/grns/context';
import { store as engineerStore } from '../../src/server/purchasing/engineer-confirmations/repository';
import { store as legacyGRNStore } from '../../src/server/purchasing/grns/repository';
import { now } from '../../src/server/purchasing/core/time';
import { indiaDate } from '../../src/server/personal-tasks/validation';
import { project as createProject } from '../server-inbox/fixtures';
import { definition } from '../server-master/catalogue-fixtures';

after(async () => { if (process.env.EPCERP_DATABASE_URL) await pool().end(); });

const workflows = [
    { groupTotal: false, name: 'purchase workflow enforces vendor verification, advance evidence and client inspection clearance' },
    { groupTotal: true, name: 'a Finance-approved lump sum flows through PO release to item-level inspection and IR / IRN uploads' },
];
for (const { groupTotal, name } of workflows) test(name, { skip: !process.env.EPCERP_DATABASE_URL }, async () => {
    assert.match(new URL(process.env.EPCERP_DATABASE_URL!).pathname, /^\/epcerp_auth_qa_purchase_/);
    const sql = pool(), previousStorage = process.env.VTPL_STORAGE_ENDPOINT, financeID = randomUUID();
    const storage = fork(new URL('./object-fixture.mjs', import.meta.url), [], { stdio: ['ignore', 'ignore', 'inherit', 'ipc'] });
    try {
        const endpoint = await new Promise<number>((resolve, reject) => {
            storage.once('message', value => resolve((value as { port: number }).port));
            storage.once('error', reject);
        });
        process.env.VTPL_STORAGE_ENDPOINT = '127.0.0.1:' + endpoint;
        await initializeAuth();
        const password = process.env.VTPL_BOOTSTRAP_SUPERADMIN_PASSWORD!;
        const buyer = (await login('superadmin', password)).access_token;
        const buyerID = (await sql.query("SELECT id FROM auth.users WHERE username='superadmin'")).rows[0].id;
        const financeName = 'qa' + financeID.replaceAll('-', '').slice(0, 16);
        await sql.query("INSERT INTO auth.users(id,username,email,password_hash,is_active,is_superuser) SELECT $1,$2,$3,password_hash,true,true FROM auth.users WHERE id=$4", [financeID, financeName, financeName + '@fixture.invalid', buyerID]);
        const finance = (await login(financeName, password)).access_token;
        await sql.query('INSERT INTO organisation_director_designation(id,user_id,version) VALUES($1,$2,1) ON CONFLICT(slot) DO UPDATE SET user_id=EXCLUDED.user_id,is_active=true,version=organisation_director_designation.version+1', [randomUUID(), buyerID]);
        const project = await createProject(buyerID), reason = 'Synthetic vendor release workflow';
        await sql.query("UPDATE projects SET purchase_enabled=true,currency='INR',contract_value=10000 WHERE id=$1", [project]);
        const post = async (handler: typeof handleMaster, path: string, body: object, token = buyer) => {
            const response = await handler(new Request('http://fixture.invalid/api/v1' + path, {
                method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
            }));
            const data = await response.json();
            if (!response.ok)
                throw new AppError(response.status, path + ': ' + (typeof data.detail === 'string' ? data.detail : JSON.stringify(data.detail)));
            return data;
        };
        const dashboardResponse = await handlePurchasing(new Request(
            'http://fixture.invalid/api/v1/purchase-fms?search=nonexistent-' + randomUUID() + '&include_scope_total=true',
            { headers: { Authorization: 'Bearer ' + buyer } },
        ));
        assert.equal(dashboardResponse.status, 200);
        const dashboard = await dashboardResponse.json();
        assert.deepEqual(dashboard.items, []);
        assert.equal(dashboard.total, 0);
        assert.ok(dashboard.scope_total >= 1);
        const master = (path: string, body: object) => post(handleMaster, path, { reason, ...body });
        const purchase = (path: string, body: object, token = buyer) => post(handlePurchasing, '/projects/' + project + path, { reason, ...body }, token);
        const prefix = 'QAVG' + randomUUID().replaceAll('-', '').slice(0, 8).toUpperCase();
        const unit = await master('/categories/units', { code: prefix, name: prefix });
        const category = await master('/categories/categories', { code: prefix + 'C', name: prefix, unit_id: unit.id });
        const type = await master('/categories/subcategories', { code: prefix + 'T', name: prefix, category_id: category.id });
        const template = await master('/configuration-templates/' + type.id + '/publish', { definition: { ...definition(), subcategory_code: type.code, template_name: prefix }, expected_revision: 0 });
        const item = await post(handleMaster, '/catalogue-items', { configuration_id: template.id, specifications: { SIZE: 'S1' }, model: prefix });
        assert.equal(item.manufacturer_id, null);
        const checkItem = () => transaction(async db => permitted(db, project, await catalogue(db, item.id)));
        assert.equal((await checkItem()).id, item.id);
        const rule = randomUUID();
        await sql.query(
            'INSERT INTO client_purchase_rules(id,client_id,data,is_active,version) SELECT $1,client_id,$2,true,1 FROM projects WHERE id=$3',
            [rule, { project_id: project, scope_code: category.code, mode: 'approved_only', allowed: [], excluded: [], effective_from: '2000-01-01' }, project],
        );
        try {
            await assert.rejects(checkItem(), /Client manufacturer restriction/);
        } finally {
            await sql.query('UPDATE client_purchase_rules SET is_active=false,version=version+1 WHERE id=$1', [rule]);
        }
        const vendors = await Promise.all([1, 2, 3].map(i => master('/suppliers', { code: prefix + i, name: 'QA vendor ' + prefix + i, data: { phone: '987650000' + i, contact_address: 'Synthetic vendor address' } })));
        const vendor = vendors[0];
        assert.equal((await status(finance, vendor.id)).can_generate_purchase_order, false);

        const modeRequest = async (mode?: string) => {
            const response = await handlePurchasing(new Request('http://fixture.invalid/api/v1/purchase-fms/application-settings', {
                method: mode ? 'PATCH' : 'GET',
                headers: {Authorization: 'Bearer ' + buyer, 'Content-Type': 'application/json'},
                body: mode ? JSON.stringify({item_list_mode: mode}) : undefined,
            }));
            assert.equal(response.status, 200);
            return (await response.json()).item_list_mode;
        };
        const legacyProject = await createProject(buyerID);
        await sql.query("UPDATE projects SET purchase_enabled=true,currency='INR' WHERE id=$1", [legacyProject]);
        const alternateItem = await post(handleMaster, '/catalogue-items', { configuration_id: template.id, specifications: { SIZE: 'S2' }, model: prefix });
        const legacyDate = indiaDate(new Date(Date.now() + 30 * 86400000));
        const createPreparation = (id: string, itemID = item.id) => post(handlePurchasing, '/projects/' + legacyProject + '/purchase-bo/' + id, {
            version: 0, name: 'Purchase requirements', reason, lines: [{id: randomUUID(), item_id: itemID, quantity: '1', required_date: legacyDate}],
        });
        assert.equal(await modeRequest(), 'single');
        const firstPreparation = await createPreparation(randomUUID());
        await assert.rejects(createPreparation(randomUUID()), /already has purchase items/);
        assert.equal(await modeRequest('multiple'), 'multiple');
        const secondPreparation = await createPreparation(randomUUID(), alternateItem.id);
        assert.equal(await modeRequest('single'), 'single');
        const savedPreparations = await handlePurchasing(new Request('http://fixture.invalid/api/v1/projects/' + legacyProject + '/purchase-bo', {headers: {Authorization: 'Bearer ' + buyer}}));
        assert.equal(savedPreparations.status, 200);
        const register = await savedPreparations.json();
        assert.equal(register.item_list_mode, 'single');
        assert.deepEqual(register.lists.map((entry: {id: string})=>entry.id), [firstPreparation.id, secondPreparation.id]);
        await assert.rejects(createPreparation(randomUUID()), /already has purchase items/);

        const boID = randomUUID(), lineID = randomUUID(), groupID = randomUUID(), boPath = '/purchase-bo/' + boID;
        const secondLine = randomUUID(), lineIDs = groupTotal ? [lineID, secondLine] : [lineID];
        const date = indiaDate(new Date()), due = indiaDate(new Date(Date.now() + 30 * 86400000));
        let bo = await purchase(boPath, { name: 'Synthetic BO', version: 0, lines: lineIDs.map((id, index) => ({ id, item_id: index ? alternateItem.id : item.id, quantity: index ? '3' : '1', required_date: due, reference: '', notes: '' })) });
        const managerID = randomUUID(), managerName = 'qa' + managerID.replaceAll('-', '').slice(0, 16);
        const grants = ['projects.purchase_workflow.view', 'projects.purchase_workflow.read', 'projects.purchase_bo.read'];
        const createRole = (name: string, permission_codes: string[]) => post(handleAuth, '/roles', { name, permission_codes });
        const role = await createRole(managerName, grants);
        const get = async (handler: typeof handleMaster, path: string, token = buyer) => {
            const response = await handler(new Request('http://fixture.invalid/api/v1' + path, { headers: { Authorization: 'Bearer ' + token } }));
            assert.equal(response.status, 200);
            return response.json();
        };
        const permissionCatalogue = await get(handleAuth, '/roles/permissions') as {code: string; description: string}[];
        const completion = 'projects.purchase_bo.complete';
        assert.match(permissionCatalogue.find(permission => permission.code === completion)!.description, /Finalise/);
        const broadRole = await createRole(managerName + '-broad', permissionCatalogue.map(permission => permission.code));
        assert.ok(broadRole.permissions.length > 100);
        await sql.query("INSERT INTO auth.users(id,username,email,password_hash,is_active,is_superuser) SELECT $1,$2,$3,password_hash,true,false FROM auth.users WHERE id=$4", [managerID, managerName, managerName + '@fixture.invalid', buyerID]);
        await sql.query('INSERT INTO auth.user_roles(user_id,role_id) VALUES($1,$2)', [managerID, role.id]);
        await sql.query('INSERT INTO purchase_fms_workspaces(project_id,purchase_manager_id) VALUES($1,$2) ON CONFLICT(project_id) DO UPDATE SET purchase_manager_id=EXCLUDED.purchase_manager_id', [project, managerID]);
        const managerToken = (await login(managerName, password)).access_token;
        const registerPath = '/projects/' + project + '/purchase-bo';
        const managerRegister = () => get(handlePurchasing, registerPath, managerToken);
        const changeRegister = (action: string) => purchase('/purchase-bo/register-' + action, { records: [{id: bo.id, version: bo.version}] }, managerToken);
        assert.equal((await managerRegister()).can_complete, false);
        await assert.rejects(changeRegister('complete'), { status: 403 });
        const roles = await get(handleAuth, '/roles') as {id: string; user_count: number}[];
        assert.equal(roles.find(saved => saved.id === role.id)?.user_count, 1);
        assert.equal(roles.find(saved => saved.id === broadRole.id)?.user_count, 0);
        const updateRole = async (id: string, editVersion: number, permission_codes: string[]) => {
            const response = await handleAuth(new Request('http://fixture.invalid/api/v1/roles/' + id, {
                method: 'PATCH', headers: { Authorization: 'Bearer ' + buyer, 'Content-Type': 'application/json' },
                body: JSON.stringify({ expected_version: editVersion, permission_codes }),
            }));
            const data = await response.json();
            assert.equal(response.status, 200, JSON.stringify(data));
            return data;
        };
        const reduced = broadRole.permissions.filter((code: string) => code !== completion);
        assert.deepEqual((await updateRole(broadRole.id, broadRole.edit_version, reduced)).permissions, reduced);
        assert.ok((await updateRole(role.id, role.edit_version, [...grants, completion])).permissions.includes(completion));
        const permissions = await managerRegister();
        assert.equal(permissions.can_write, false);
        assert.equal(permissions.can_complete, true);
        assert.equal(permissions.can_manage_lists, true);
        bo = (await changeRegister('complete')).lists[0];
        assert.equal(bo.completed_by_id, managerID);
        assert.equal(bo.preparer_id, buyerID);
        const demandID = bo.lines[0].demand_id;
        bo = (await changeRegister('reopen')).lists[0];
        assert.equal(bo.state, 'draft');
        bo = await purchase(boPath + '/complete', { version: bo.version }, managerToken);
        assert.equal(bo.lines[0].demand_id, demandID);
        const groupsPath = boPath + '/indent-groups';
        let grouping = await purchase(groupsPath, { action: 'create_group', version: 0, bo_version: bo.version, groups: [{ id: groupID, name: 'Synthetic group', line_ids: lineIDs, vendor_ids: [] }] });
        grouping = await purchase(groupsPath, { action: 'set_vendors', version: grouping.record.version, bo_version: bo.version, group_id: groupID, vendor_ids: vendors.map(v => v.id) });
        const documentsPath = '/projects/' + project + boPath + '/indent-documents';
        let documents = await post(handlePurchasing, documentsPath, { action: 'generate', group_id: groupID, vendor_id: vendor.id, group_version: grouping.record.version, bo_version: bo.version, version: 0 });
        const doc = documents.documents[0];
        assert.deepEqual(doc.data.terms, { source: 'vendor_master', notes: [], conditions: [], delivery_basis: '' });
        assert.equal(doc.data.vendor.code, vendor.code);
        documents = await post(handlePurchasing, documentsPath, { action: 'send', document_id: doc.id, version: doc.version, sent_date: date, channel: 'manual', dispatch_reference: 'Synthetic recorded RFQ dispatch' });
        assert.equal(documents.documents[0].data.sent_date, date);

        const quotePath = boPath + '/group-quotations';
        const changeFreeze = (action: 'freeze' | 'unfreeze', version: number) =>
            post(handlePurchasing, '/projects/' + project + quotePath + '/' + action, {version});
        const readPurchase = async (path: string) => {
            const response = await handlePurchasing(new Request('http://fixture.invalid/api/v1' + path, {headers: {Authorization: 'Bearer ' + buyer}}));
            assert.equal(response.status, 200);
            return response.json();
        };
        const purchaseSchedule = () => readPurchase('/purchase-fms/projects/' + project + '/schedule');
        const actualTiming = async () => (await purchaseSchedule()).actuals;
        const atStep = (actuals: {code:string;started_at:string|null;completed_at:string|null;delay_ms:number|null;elapsed_ms:number|null;status:string}[], code: string) =>
            actuals.find(step => step.code === code)!;
        const projectProgress = async () => (await readPurchase('/purchase-fms/projects/' + project)).project;
        const quoteLines = lineIDs.map(line_id => ({ line_id, unit_price: groupTotal ? null : '10', discount_pct: '0', tax_pct: groupTotal ? '0' : '18',
            compliant: true, coverage_type: 'warranty', warranty_months: 12 }));
        const firstQuote = {
            document_id: doc.id, reference: 'QA quote', document_not_provided: true, no_document_reason: 'Synthetic manually received quotation',
            received_date: date, valid_until: due, currency: 'INR', freight: '0', other_charges: '0', delivery_days: groupTotal ? 0 : 14, delivery_terms: 'Ex works', payment_terms: 'Net 30',
            ...(groupTotal ? { amount_mode: 'total_only', total_amount: '500.00' } : {}), lines: quoteLines,
        };
        const remaining = [];
        for (const other of vendors.slice(1)) {
            const currentGroups = await readPurchase('/projects/' + project + groupsPath);
            const generated = await post(handlePurchasing, documentsPath, {action: 'generate', group_id: groupID, vendor_id: other.id, group_version: currentGroups.record.version, bo_version: bo.version, version: 0});
            remaining.push(generated.documents.find((candidate: {vendor_id: string}) => candidate.vendor_id === other.id));
        }
        const earlyTiming = await actualTiming();
        assert.ok(atStep(earlyTiming, 'PUR-01').completed_at);
        assert.equal(atStep(earlyTiming, 'PUR-02').started_at, atStep(earlyTiming, 'PUR-01').completed_at);
        assert.equal(atStep(earlyTiming, 'PUR-03').started_at, null);
        const blocked = await readPurchase('/projects/' + project + quotePath);
        assert.equal(blocked.dispatch_complete, false);
        assert.equal(blocked.documents.filter((entry: {data: {sent_date: string | null}})=>!entry.data.sent_date).length, 2);
        assert.equal((await projectProgress()).completed_steps.includes(2), false);
        await assert.rejects(changeFreeze('freeze', 0), /Complete vendor indent dispatch/);
        await assert.rejects(purchase(quotePath, {version: 0, quote: firstQuote}), /Complete vendor indent dispatch/);
        for (const indent of remaining)
            await post(handlePurchasing, documentsPath, {action: 'send', document_id: indent.id, version: indent.version, sent_date: date, channel: 'manual', dispatch_reference: 'Synthetic recorded RFQ dispatch'});
        assert.equal((await projectProgress()).completed_steps.includes(2), true);
        let receipt = await purchase(quotePath, {version: 0, quote: firstQuote});
        assert.equal(receipt.comparisons[0].eligible, true);
        await assert.rejects(changeFreeze('freeze', receipt.record.version), /every current vendor indent/);
        for (const indent of remaining) {
            receipt = await purchase(quotePath, {version: receipt.record.version, quote: {
                ...firstQuote, document_id: indent.id, reference: 'QA overall quote',
                amount_mode: 'total_only', total_amount: '200', lines: quoteLines.map(line => ({ ...line, unit_price: null, line_total: groupTotal ? null : '200' })),
            }});
        }
        assert.equal(receipt.ready_to_freeze, true);
        assert.equal((await projectProgress()).completed_steps.includes(3), false);
        const frozen = await changeFreeze('freeze', receipt.record.version);
        assert.equal(frozen.frozen, true);
        assert.equal((await readPurchase('/projects/' + project + quotePath)).frozen, true);
        assert.equal((await projectProgress()).completed_steps.includes(3), true);
        await assert.rejects(changeFreeze('unfreeze', receipt.record.version), /Quotations changed/);
        await assert.rejects(purchase(quotePath, {version: frozen.record.version, quote: {
            document_id: doc.id, reference: 'Frozen revision', document_not_provided: true, no_document_reason: 'Synthetic revision',
            received_date: date, valid_until: due, currency: 'INR', freight: '0', other_charges: '0', delivery_days: groupTotal ? 0 : 14, delivery_terms: 'Ex works', payment_terms: 'Net 30',
            ...(groupTotal ? { amount_mode: 'total_only', total_amount: '500.00' } : {}), lines: quoteLines,
        }}), /Unfreeze negotiations/);
        const reopened = await changeFreeze('unfreeze', frozen.record.version);
        assert.equal(reopened.frozen, false);
        assert.equal((await projectProgress()).completed_steps.includes(3), false);
        assert.equal((await projectProgress()).next_step, 'PUR-03');
        assert.deepEqual(reopened.history.slice(0, 2).map((entry: {action: string}) => entry.action), ['negotiation_unfrozen', 'negotiation_frozen']);

        const approvalPath = boPath + '/quotation-approvals', quoteKey = doc.id + ':1';
        await assert.rejects(purchase(approvalPath + '/submit', {version: 0, quote_key: quoteKey}), /Freeze vendor quotations/);
        await changeFreeze('freeze', reopened.record.version);
        let approval = await purchase(approvalPath + '/submit', { version: 0, quote_key: quoteKey });
        assert.equal(approval.attempts[0].effective_state, 'pending_accounts');
        const head = randomUUID();
        const budget = await saveBudget(finance, project, { action: 'save', version: 0, reason, data: {
            total: '1000', currency: 'INR', owner_id: buyerID, notes: reason,
            heads: [{ id: head, parent_id: null, name: 'Purchase', kind: 'purchase', amount: '1000', owner_id: buyerID, is_active: true }],
            allocations: groupTotal ? [] : [{ id: randomUUID(), bo_id: boID, line_id: lineID, head_id: head, amount: '1000', owner_id: buyerID, is_active: true }],
            ...(groupTotal ? { pricing_mode: 'lump_sum' } : {}),
        } });
        await saveBudget(finance, project, { action: 'approve', version: budget.record!.version, reason });
        approval = await purchase(approvalPath + '/review', {
            version: approval.version, attempt_id: approval.attempts[0].id, selected_quote_key: quoteKey,
            decisions: lineIDs.map(line_id => ({ line_id, decision: 'accept', comment: reason })),
        }, finance);
        assert.equal(approval.ready, true);
        assert.equal((await status(finance, vendor.id)).can_generate_purchase_order, false);

        // LOI and draft PO still use their ordinary supplier contact and address fields.
        const profile = await handleMaster(new Request('http://fixture.invalid/api/v1/suppliers/' + vendor.id, {
            method: 'PATCH', headers: { Authorization: 'Bearer ' + buyer, 'Content-Type': 'application/json' },
            body: JSON.stringify({ version: vendor.version, name: vendor.name, data: { qualification: 'unverified', registration_reference: 'QA registration', contact: 'QA contact', location: 'QA address' }, reason }),
        }));
        assert.equal(profile.status, 200);
        let packageIDs: string[];
        const fullProjectPath = '/projects/' + project;
        const download = async (path: string, mime = 'application/pdf') => {
            const response = await handlePurchasing(new Request('http://fixture.invalid/api/v1' + fullProjectPath + path,
                { headers: { Authorization: 'Bearer ' + buyer } }));
            if (!response.ok) throw Error(await response.text());
            assert.equal(response.headers.get('content-type'), mime);
            const data = Buffer.from(await response.arrayBuffer());
            if (mime === 'application/pdf') assert.equal(data.subarray(0, 5).toString(), '%PDF-');
            return data;
        };
        if (groupTotal) {
            const attemptID = approval.attempts[0].id;
            const awards = await readPurchase(fullProjectPath + '/purchase-awards');
            assert.equal(awards.rows[0].lump_sum, true);
            assert.equal(awards.rows[0].blocker, '');
            const awardDraft = await download('/purchase-awards/' + attemptID + '/draft-po');
            assert.match(awardDraft.toString('latin1'), /\/Subtype \/Image\b/);
            const handoff = await purchase('/purchase-awards', { attempt_id: attemptID, doer_id: buyerID, resolver_id: financeID, planned_date: due });
            packageIDs = handoff.Packages.map((pkg: { id: string }) => pkg.id);
            assert.equal(packageIDs.length, 2);
            const sourcingPath = '/purchase-workflow/' + packageIDs[0] + '/sourcing';
            const sourcing = await readPurchase(fullProjectPath + sourcingPath);
            const dispatched = { version: sourcing.case.version, action: 'release', sent_date: date, channel: 'email', dispatch_reference: 'Synthetic LOI email' };
            await assert.rejects(purchase(sourcingPath, dispatched), /Review the current group LOI PDF/);
            const loiPath = '/vendor-lois/' + attemptID;
            const loi = await post(handlePurchasing, fullProjectPath + loiPath, { reference: 'QA group LOI', date, format: 'general', notes: '' });
            await download(loiPath + '/files/' + loi.id);
            await post(handlePurchasing, fullProjectPath + loiPath + '/files/' + loi.id + '/complete-review',
                { details_correct: true, prices_correct: true, format_correct: true });
            await purchase(sourcingPath, dispatched);
            for (const packageID of packageIDs) {
                const item = await readPurchase(fullProjectPath + '/purchase-workflow/' + packageID + '/sourcing');
                assert.equal(item.case.loi_reference, 'QA group LOI');
                assert.equal(item.case.state, 'released');
                assert.equal(item.case.offers[0].group_total, '500.00');
                assert.equal(item.case.offers[0].unit_price, '');
            }
        } else {
            const indentData = { currency: 'INR', doer_id: buyerID, resolver_id: financeID, lines: [{ demand_id: bo.lines[0].demand_id, quantity: '1', budget: '100', full_kit: 'QA full kit' }], documents: 'Synthetic supporting references' };
            let indent = await purchase('/purchase-indents', { data: indentData, version: 1 });
            for (const action of ['submit', 'review', 'release'])
                indent = await purchase('/purchase-indents/' + indent.id + '/actions', { action, version: indent.version, evidence: reason, line_ids: action === 'release' ? [bo.lines[0].demand_id] : [] });
            let workflow = await purchase('/purchase-workflow', { indent_id: indent.id, demand_id: bo.lines[0].demand_id });
            packageIDs = [workflow.package.id];
            const packagePath = '/purchase-workflow/' + packageIDs[0];
            workflow = await purchase(packagePath + '/assignments', { version: workflow.package.version, rows: [3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16].map(number => ({ number, team: 'QA', doer_id: buyerID, resolver_id: financeID, planned_date: due })) });
            const sourcingPath = packagePath + '/sourcing';
            let sourcing = await purchase(sourcingPath, { version: 0, action: 'configure', approver_id: financeID });
            const approved = sourcing.approved_evidence[0], price = approved.price;
            sourcing = await purchase(sourcingPath, { version: 1, action: 'rfq', supplier_id: vendor.id, due_date: due, rfq_terms: 'QA terms' });
            const offer = sourcing.case.offers[0].id;
            await purchase(sourcingPath, { version: 2, action: 'dispatch', offer_id: offer, sent_date: date, channel: 'manual', dispatch_reference: 'QA RFQ' });
            await purchase(sourcingPath, { version: 3, action: 'quote', offer_id: offer, quote_reference: approved.quote_reference, evidence_reference: approved.evidence_reference, valid_until: due, pricing_mode: price.pricing_mode, unit_price: price.unit_price, discount: price.discount, tax: price.tax, freight: price.allocated_charges, other: '0', delivery_days: 14, payment_terms: 'Net 30', warranty: '12 months', compliant: true, compliance_notes: reason });
            await purchase(sourcingPath, { version: 4, action: 'propose', offer_id: offer, loi_terms: 'QA LOI terms' });
            await purchase(sourcingPath, { version: 5, action: 'decide', approve: true }, finance);
            sourcing = await purchase(sourcingPath, { version: 6, action: 'release', sent_date: date, channel: 'manual', dispatch_reference: 'QA LOI' });
            assert.equal(sourcing.case.state, 'released');

        }
        const [packageID] = packageIDs;
        const packagePath = '/purchase-workflow/' + packageID;
        const orderPath = packagePath + '/purchase-orders';
        const orderDetails = { date, issuer_name: 'QA EPC', issuer_address: 'QA office', issuer_tax_reference: '', issuer_registration: '',
            issuer_email: '', bill_to: 'QA buyer', delivery_address: 'QA site' };
        if (groupTotal) {
            await assert.rejects(purchase(orderPath, { version: 0, action: 'prepare', details: orderDetails }), /technical|source/i);
            await assert.rejects(purchase(packagePath + '/acceptance', { version: 0, action: 'record', response: {
                status: 'pending', dispatched_date: date, dispatch_reference: 'Synthetic premature email',
            } }), /released PO/i);
        }
        const pdf = Buffer.from('%PDF-1.7\nSynthetic evidence\n%%EOF');
        for (const packageID of packageIDs) {
            const technicalPath = '/purchase-workflow/' + packageID + '/technical';
            let tech = await purchase(technicalPath, { version: 0, action: 'configure' });
            const upload = (purpose: string) => uploadTechnical(buyer, project, packageID, { version: tech.case.version, purpose, reason, name: 'qa.pdf', media_type: 'application/pdf', data: pdf });
            const technicalDoc = await upload('document');
            for (const doc of tech.case.documents.filter((doc: { required: boolean }) => doc.required))
                tech = await purchase(technicalPath, { version: tech.case.version, action: 'document', document: { ...doc, status: 'received', received_date: date, file_id: technicalDoc.id, notes: reason } });
            tech = await purchase(technicalPath, { version: tech.case.version, action: 'team_review', approve: true, remarks: reason }, finance);
            const transmittal = await upload('transmittal');
            tech = await purchase(technicalPath, { version: tech.case.version, action: 'submit', submission: { reference: 'QA transmittal', date, target_date: due, authority: 'QA client', file_id: transmittal.id } });
            const stamped = await upload('client_approval');
            tech = await purchase(technicalPath, { version: tech.case.version, action: 'client_approval', approval: { status: 'approved', reference: 'QA client approval', date, approver_name: 'QA client', approver_designation: 'Engineer', file_id: stamped.id, closure_file_id: '', remarks: reason }, qap_approved: true, conditions_closed: false });
            assert.equal(tech.ready, true);

        }

        if (groupTotal)
            await assert.rejects(purchase(orderPath, { version: 0, action: 'prepare', details: orderDetails }), /lead time/i);
        if (groupTotal) {
            await assert.rejects(purchase(orderPath, { version: 0, action: 'prepare', details: {
                ...orderDetails, delivery_months: '121',
            } }), /whole calendar months/);
            await assert.rejects(purchase(orderPath, { version: 0, action: 'prepare', details: {
                ...orderDetails, delivery_months: '2', confirmed_delivery_days: '21',
            } }), /one agreed delivery term/);
        }
        let po = await purchase(orderPath, { version: 0, action: 'prepare', details: {
            ...orderDetails, ...(groupTotal ? { delivery_months: '2', notify_accounts_on_release: true } : {}),
        } });
        if (groupTotal) {
            assert.equal(po.order.source_snapshot.total, '500.00');
            assert.equal(po.order.source_snapshot.delivery_days, 0);
            assert.equal(po.order.details.delivery_months, '2');
            assert.equal(po.order.source_snapshot.unit_price, '');
            assert.equal(po.order.source_snapshot.group_scope.items.length, 2);
            assert.equal(po.actions.includes('release'), false);
            await download(orderPath + '/pdf');
            await assert.rejects(purchase('/purchase-workflow/' + packageIDs[1] + '/purchase-orders',
                { version: 0, action: 'prepare', details: orderDetails }), /source/i);
        }
        assert.equal(po.order.source_snapshot.supplier_verification, '');
        po = await purchase(orderPath, { version: po.order.version, action: 'submit_client', submission: { date, reference: 'QA PO submission' } });
        const signed = await uploadSignedOrder(buyer, project, packageID, po.order.version, 'qa-signed.pdf', 'application/pdf', pdf);
        po = await purchase(orderPath, { version: po.order.version, action: 'client_decision', client_decision: { status: 'approved', reference: 'QA signed PO', date, signatory: 'QA client', designation: 'Engineer', file_id: signed.id } });
        assert.equal(po.actions.includes('release'), false);
        assert.match(po.release_blocker, /Finance must verify.*before PO release/);
        const release = { version: po.order.version, action: 'release' };
        const sequence = () => sql.query('SELECT sum(last_value)::text AS total FROM purchase_order_sequences').then(result => result.rows[0].total);
        const beforeRelease = await sequence();
        await assert.rejects(purchase(orderPath, release), /Finance must verify.*before PO release/);
        assert.equal(await sequence(), beforeRelease);

        const evidence = seal(pdf), decisions = [];
        for (const kind of ['pan', 'cheque']) {
            const document_id = randomUUID();
            await sql.query("INSERT INTO supplier_documents(id,supplier_id,doc_type,title,original_filename,content_type,byte_size,encrypted_content,sha256,is_active,source_id,source_created_at,source_updated_at) VALUES($1,$2,$3::text,$3::text,$3::text||'.pdf','application/pdf',$4,$5,$6,true,$1,now(),now())", [document_id, vendor.id, kind, pdf.length, evidence.encrypted, evidence.sha256]);
            decisions.push({ document_id, decision: 'accept', comment: reason });
        }
        await assert.rejects(purchase(orderPath, release), /Finance must verify.*before PO release/);
        const pending = await status(finance, vendor.id);
        const verified = await review(finance, vendor.id, { version: 0, fingerprint: pending.fingerprint, decisions, reason });
        assert.equal(verified.can_generate_purchase_order, true);
        assert.equal((await quoteApprovals(buyer, project, boID)).ready, true);
        assert.ok((await orderWorkspace(buyer, project, packageID)).actions.includes('release'));
        const draftSource = po.order.source_snapshot, clientApproval = po.order.client_approval;
        po = await purchase(orderPath, release);
        assert.equal(po.order.state, 'released');
        assert.deepEqual(po.order.source_snapshot, draftSource);
        assert.deepEqual(po.order.client_approval, clientApproval);
        assert.equal(po.order.supplier_verification_at_release, verified.fingerprint);

        const expectedDelivery = purchaseDelivery(date, draftSource.delivery_days, groupTotal ? '2' : undefined, true);
        assert.ok(expectedDelivery?.expected_date);
        const releaseNotices = await sql.query(`SELECT n.id, n.title, n.link, n.recipient_id, e.notice_id AS email
            FROM communication_notices n LEFT JOIN purchase_advance_emails e ON n.id=e.notice_id
            WHERE n.project_id=$1 AND n.decision_id=$2 AND n.decision_action='release'`, [project, po.order.id]);
        if (groupTotal) {
            const releaseNotice = releaseNotices.rows.find(row => row.recipient_id === financeID);
            assert.ok(releaseNotice);
            assert.equal(releaseNotice.link, `/dashboard?screen=purchase-advances&project=${project}&package=${packageID}`);
            assert.match(releaseNotice.title, /PO released with agreed advance/);
            assert.equal(releaseNotice.email, null);
            assert.ok(releaseNotices.rows.every(row => row.recipient_id !== buyerID && row.email === null));
            await assert.rejects(purchase(orderPath, release), { status: 409 });
            const inbox = await get(handleInbox, '/inbox?status=unread', finance);
            assert.ok(inbox.items.some((row: { id: string }) => row.id === releaseNotice.id));
            const beforeAcceptance = await get(handlePurchasing, '/projects/' + project + packagePath + '/advances', finance);
            assert.deepEqual(beforeAcceptance.delivery_schedule, expectedDelivery);
            assert.match(beforeAcceptance.source.blockers.join(' '), /acceptance/);
        } else {
            assert.equal(releaseNotices.rowCount, 0);
        }

        const acceptancePath = packagePath + '/acceptance';
        let acceptanceVersion = 0;
        if (groupTotal) {
            const issued = await download(orderPath + '/pdf');
            assert.match(issued.toString('latin1'), /\/Subtype \/Image\b/);
            const response = { status: 'pending', dispatched_date: date, dispatch_reference: 'Synthetic sent email message ID' };
            const dispatch = await purchase(acceptancePath, { version: acceptanceVersion, action: 'record', response });
            assert.equal(dispatch.record.response.dispatched_date, date);
            assert.equal(dispatch.record.response.dispatch_reference, response.dispatch_reference);
            assert.equal(dispatch.source.group_item_count, 2);
            assert.equal(dispatch.record.order_snapshot.total, '500.00');
            assert.equal((await sql.query('SELECT count(*)::integer AS count FROM purchase_orders WHERE project_id=$1', [project])).rows[0].count, 1);
            const reservations = (await sql.query('SELECT count(*)::integer AS count,sum(amount)::text AS amount FROM purchase_sourcing_allocations WHERE project_id=$1 AND is_active', [project])).rows[0];
            assert.deepEqual(reservations, { count: 2, amount: '0.00' });
            const progress = await projectProgress();
            assert.ok(progress.completed_steps.includes(9));
            acceptanceVersion = dispatch.record.version;
        }
        const response = { status: 'accepted', accepted_date: date, signatory_name: 'QA vendor', document_reference: 'QA acknowledgement', remarks: '' };
        await assert.rejects(purchase(acceptancePath, { version: acceptanceVersion, action: 'record', response }), /dispatch date/);
        const accepted = await purchase(acceptancePath, { version: acceptanceVersion, action: 'record', response: {
            ...response, dispatched_date: date, dispatch_reference: 'QA dispatch',
        } });
        assert.deepEqual(accepted.delivery_schedule, expectedDelivery);
        const inspectionPath = packagePath + '/inspection';
        const inspection = { status: 'not_scheduled', request_date: date, request_reference: 'QA inspection request', witness_points: [] };
        await assert.rejects(purchase(inspectionPath, { version: 0, action: 'record', inspection }), /source|advance/i);

        const advancePath = packagePath + '/advances';
        let advance = await purchase(advancePath, { version: 0, action: 'prepare', details: {
            kind: 'payment', request_no: 'QA advance', request_date: date, advance_pct: '20',
            proforma_invoice_ref: 'QA invoice', proforma_invoice_date: date, bank_account_ref: 'QA supplier account', notes: '',
        } });
        assert.deepEqual(advance.delivery_schedule, expectedDelivery);
        advance = await purchase(advancePath, { version: advance.record.version, action: 'submit' });
        assert.equal(advance.record.state, 'requested');
        const notice = await sql.query(`SELECT id, version, source_event_id FROM communication_notices
            WHERE project_id=$1 AND recipient_id=$2 AND notice_kind='purchase_advance' AND decision_action='submit'`, [project, financeID]);
        assert.equal(notice.rowCount, 1);
        const readInbox = (path: string, token = finance, version?: number) => handleInbox(new Request('http://fixture.invalid/api/v1/inbox' + path, {
            headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
            ...(version === undefined ? {} : { method: 'POST', body: JSON.stringify({ version }) }),
        }));
        const unread = async () => (await readInbox('/unread-count')).json();
        const { total: unreadBefore } = await unread();
        const listing = await (await readInbox('?status=unread')).json();
        assert.equal(unreadBefore, listing.total);
        const card = listing.items.find((row: { id: string }) => row.id === notice.rows[0].id);
        assert.equal(card.link, `/dashboard?screen=purchase-advances&project=${project}&package=${packageID}`);
        const queue = await get(handlePurchasing, '/purchase-advances?offset=0', finance);
        assert.ok(queue.rows.some((row: { id: string }) => row.id === advance.record.id));
        const nextPage = await get(handlePurchasing, '/purchase-advances?offset=50', finance);
        assert.deepEqual(nextPage.rows, []);

        assert.equal((await readInbox('/' + card.id, buyer)).status, 404);
        assert.equal((await readInbox('/unread-count', '')).status, 401);
        assert.equal((await readInbox('/unread-count?recipient=' + buyerID)).status, 422);
        assert.equal((await readInbox('/' + card.id + '/read', finance, card.version)).status, 200);
        assert.deepEqual(await unread(), { total: unreadBefore - 1 });
        assert.equal((await readInbox('/' + card.id + '/read', finance, card.version)).status, 409);
        const emailState = async () => (await sql.query(
            'SELECT state,attempts,provider_message_id FROM purchase_advance_emails WHERE notice_id=$1', [card.id])).rows[0];
        await transaction(db => queueAdvanceEmails(db, notice.rows[0].source_event_id));
        const flags = ['EPCERP_EMAIL_DELIVERY_ENABLED', 'EPCERP_BREVO_API_KEY', 'EPCERP_EMAIL_SENDER_EMAIL',
            'EPCERP_PUBLIC_URL', 'EPCERP_ENVIRONMENT'];
        const oldFlags = flags.map(key => process.env[key]);
        const originalFetch = globalThis.fetch;
        const messages: {
            headers: { idempotencyKey: string }; to: { email: string }[];
            subject: string; textContent: string; htmlContent: string;
        }[] = [];
        try {
            globalThis.fetch = async (target, init) => {
                assert.equal(String(target), 'https://api.brevo.com/v3/smtp/email');
                const payload = JSON.parse(String(init?.body));
                messages.push(payload);
                return messages.length === 1 ? Response.json({}, { status: 503 }) :
                    Response.json({ messageId: '<synthetic-advance@fixture.invalid>' }, { status: 201 });
            };
            process.env.EPCERP_EMAIL_DELIVERY_ENABLED = 'false';
            assert.equal(await deliverAdvanceEmail(), false);
            assert.deepEqual(await emailState(), { state: 'pending', attempts: 0, provider_message_id: null });
            assert.equal(messages.length, 0);
            Object.assign(process.env, {
                EPCERP_EMAIL_DELIVERY_ENABLED: 'true', EPCERP_BREVO_API_KEY: 'fixture-only',
                EPCERP_EMAIL_SENDER_EMAIL: 'sender@fixture.invalid', EPCERP_PUBLIC_URL: 'http://127.0.0.1:9092',
                EPCERP_ENVIRONMENT: 'test',
            });
            assert.equal(await deliverAdvanceEmail(), true);
            assert.equal((await emailState()).state, 'pending');
            assert.equal(await deliverAdvanceEmail(), false);
            await sql.query('UPDATE purchase_advance_emails SET next_attempt_at=clock_timestamp() WHERE notice_id=$1', [card.id]);
            const workers = await Promise.all([deliverAdvanceEmail(), deliverAdvanceEmail()]);
            assert.deepEqual(workers.sort(), [false, true]);
            assert.equal(messages.length, 2);
            assert.deepEqual(messages[0], messages[1]);
            assert.equal(messages[1].headers.idempotencyKey, card.id);
            assert.deepEqual(messages[1].to, [{ email: financeName + '@fixture.invalid' }]);
            assert.match(messages[1].subject, /Advance payment request · PO/);
            assert.ok(messages[1].textContent.includes('Requested amount: INR ' + (groupTotal ? '100.00' : '2.36')));
            assert.match(messages[1].htmlContent, /Review advance request/);
            assert.ok(messages[1].textContent.includes('http://127.0.0.1:9092' + card.link));
            assert.ok(!messages[1].textContent.includes('QA supplier account'));
            assert.deepEqual(await emailState(), { state: 'accepted', attempts: 2, provider_message_id: '<synthetic-advance@fixture.invalid>' });
        } finally {
            globalThis.fetch = originalFetch;
            flags.forEach((key, index) => {
                if (oldFlags[index] === undefined) delete process.env[key];
                else process.env[key] = oldFlags[index];
            });
        }

        advance = await purchase(advancePath, { version: advance.record.version, action: 'approve' }, finance);
        assert.equal(advance.record.state, 'approved');
        const disbursement = { version: advance.record.version, action: 'disburse', reason,
            payment: { voucher_ref: 'QA voucher', disbursed_date: date, notes: '' } };
        await assert.rejects(purchase(advancePath, disbursement, finance), /payment confirmation screenshot/);

        const stageEvidence = async (path: string, command: object, file: Buffer, name: string, mime: string, token = buyer) => {
            const form = new FormData();
            const reportUpload = path.includes('/inspection-report/evidence/') || path.endsWith('/quality/support/upload');
            form.set('reason', JSON.stringify(reportUpload ? command : { reason, ...command }));
            form.set('file', new Blob([new Uint8Array(file)], { type: mime }), name);
            const result = await handlePurchasing(new Request('http://fixture.invalid/api/v1/projects/' + project + path + (reportUpload ? '' : '/evidence'), {
                method: 'POST', headers: { Authorization: 'Bearer ' + token }, body: form,
            }));
            const body = await result.json();
            assert.equal(result.status, 200, JSON.stringify(body));
            return body;
        };
        const png = await sharp({ create: { width: 8, height: 8, channels: 3, background: '#ffffff' } }).png().toBuffer();
        advance = await stageEvidence(advancePath, disbursement, png, 'payment.png', 'image/png', finance);
        assert.equal(advance.record.state, 'disbursed');
        assert.deepEqual(advance.delivery_schedule, expectedDelivery);
        assert.equal(advance.record.payment_evidence.name, 'payment.png');
        const paidNotice = await sql.query(`SELECT n.id, n.recipient_id, n.link, e.state
            FROM communication_notices n JOIN purchase_advance_emails e ON e.notice_id=n.id
            WHERE n.project_id=$1 AND n.decision_id=$2 AND n.decision_action='disburse'`, [project, advance.record.id]);
        assert.equal(paidNotice.rowCount, 1);
        const paid = paidNotice.rows[0];
        assert.equal(paid.recipient_id, buyerID);
        assert.equal(paid.link, `/dashboard?screen=purchase-fms&project=${project}&step=PUR-11&package=${packageID}`);
        assert.equal(paid.state, 'pending');
        assert.equal((await readInbox('/' + paid.id, finance)).status, 404);
        const buyerNotice = await readInbox('/' + paid.id, buyer);
        assert.equal(buyerNotice.status, 200);
        assert.match((await buyerNotice.json()).notice.title, /Advance payment recorded/);
        await assert.rejects(purchase(advancePath, disbursement, finance), { status: 409 });
        try {
            Object.assign(process.env, {
                EPCERP_EMAIL_DELIVERY_ENABLED: 'true', EPCERP_BREVO_API_KEY: 'fixture-only',
                EPCERP_EMAIL_SENDER_EMAIL: 'sender@fixture.invalid', EPCERP_PUBLIC_URL: 'http://127.0.0.1:9092',
                EPCERP_ENVIRONMENT: 'test',
            });
            globalThis.fetch = async (target, init) => {
                assert.equal(String(target), 'https://api.brevo.com/v3/smtp/email');
                messages.push(JSON.parse(String(init?.body)));
                return Response.json({ messageId: '<synthetic-paid@fixture.invalid>' }, { status: 201 });
            };
            assert.equal(await deliverAdvanceEmail(), true);
            assert.equal(await deliverAdvanceEmail(), false);
            assert.equal(messages.length, 3);
            const confirmation = messages[2];
            assert.equal(confirmation.headers.idempotencyKey, paid.id);
            assert.equal(confirmation.to[0].email, (await sql.query('SELECT email FROM auth.users WHERE id=$1', [buyerID])).rows[0].email);
            assert.match(confirmation.subject, /^Advance payment recorded/);
            assert.ok(confirmation.textContent.includes('Paid amount: INR ' + (groupTotal ? '100.00' : '2.36')));
            assert.match(confirmation.textContent, /Voucher reference: QA voucher/);
            assert.match(confirmation.textContent, /Payment date:/);
            assert.ok(confirmation.textContent.includes('http://127.0.0.1:9092' + paid.link));
            assert.match(confirmation.htmlContent, /View payment record/);
            assert.equal((await sql.query('SELECT state FROM purchase_advance_emails WHERE notice_id=$1', [paid.id])).rows[0].state, 'accepted');
        } finally {
            globalThis.fetch = originalFetch;
            flags.forEach((key, index) => {
                if (oldFlags[index] === undefined) delete process.env[key];
                else process.env[key] = oldFlags[index];
            });
        }


        const typed = (day: string) => day.split('-').reverse().join('-');
        const scheduled = { ...inspection, status: 'scheduled', call_date: date, call_notice_ref: 'QA vendor call',
            scheduled_date: typed(date), expected_ir_date: typed(due), expected_irn_date: typed(due),
            client_confirmed_date: date, client_confirmation_reference: 'QA client notice',
            inspection_agency: 'client_consultant', factory_location: 'QA factory' };
        const passed = { ...scheduled, status: 'cleared', actual_date: typed(date), inspector_name: 'QA inspector',
            findings: 'QA inspection passed', no_witness_points_reason: 'QA approved QAP has no mandatory witness points' };
        for (const [index, itemPackage] of packageIDs.entries()) {
            const itemPath = '/purchase-workflow/' + itemPackage;
            const inspectionPath = itemPath + '/inspection', reportPath = itemPath + '/inspection-report';
            await assert.rejects(purchase(inspectionPath, { version: 0, action: 'record', inspection: passed }), /Save the confirmed inspection schedule/);
            await assert.rejects(purchase(inspectionPath, { version: 0, action: 'record',
                inspection: { ...scheduled, expected_ir_date: '31-02-2030' } }), /expected receipt date/);
            const scheduledRecord = await purchase(inspectionPath, { version: 0, action: 'record', inspection: scheduled });
            assert.equal(scheduledRecord.record.inspection.scheduled_date, date);
            assert.equal(scheduledRecord.record.inspection.expected_ir_date, due);
            const inspectionResult = await purchase(inspectionPath, { version: scheduledRecord.record.version, action: 'record', inspection: passed });
            assert.equal(inspectionResult.record.inspection.status, 'cleared');
            assert.equal(inspectionResult.record.inspection.actual_date, date);
            assert.equal(inspectionResult.record.source_snapshot.order_id, po.order.id);
            if (groupTotal)
                assert.equal(inspectionResult.record.source_snapshot.quantity, po.order.source_snapshot.group_scope.items[index].quantity);

            const uploadedIR = await stageEvidence(reportPath + '/evidence/ir', { version: 0 }, pdf, 'qa-ir.pdf', 'application/pdf');
            const irFile = uploadedIR.record.report.files.ir;
            assert.ok(irFile.uploaded_at);
            assert.equal(uploadedIR.record.report.files.irn, undefined);
            assert.equal(uploadedIR.record.report.expected_ir_date, due);
            let uploaded = await stageEvidence(reportPath + '/evidence/irn', { version: uploadedIR.record.version }, pdf, 'qa-irn.pdf', 'application/pdf');
            assert.ok(uploaded.record.report.files.irn.uploaded_at);
            const report = { status: 'issued', ir_number: 'QA IR', irn_number: 'QA IRN', issue_date: typed(date),
                issuing_authority: 'QA inspector', cleared_quantity: '1', file_name: 'QA legacy reference' };
            let issued = await purchase(reportPath, { version: uploaded.record.version, action: 'record', report });
            assert.equal(issued.record.report.issue_date, date);
            assert.equal(issued.record.report.files.ir.id, irFile.id);
            if (!index) {
                const revised = await purchase(reportPath, { version: issued.record.version, action: 'revise' });
                assert.equal(revised.record.report.files, undefined);
                assert.equal(revised.record.report.expected_ir_date, due);
                assert.deepEqual(await download(reportPath + '/evidence/ir/' + irFile.id), pdf);
                uploaded = await stageEvidence(reportPath + '/evidence/ir', { version: revised.record.version }, pdf, 'qa-ir-revised.pdf', 'application/pdf');
                assert.notEqual(uploaded.record.report.files.ir.id, irFile.id);
                assert.ok(uploaded.record.report.files.ir.uploaded_at);
                uploaded = await stageEvidence(reportPath + '/evidence/irn', { version: uploaded.record.version }, pdf, 'qa-irn-revised.pdf', 'application/pdf');
                issued = await purchase(reportPath, { version: uploaded.record.version, action: 'record', report });
            }
            assert.equal(issued.record.report.status, 'issued');
        }
        for (const [index, itemPackage] of packageIDs.entries()) {
            const itemPath = '/purchase-workflow/' + itemPackage;
            const qualityPath = itemPath + '/quality', supportPath = qualityPath + '/support';
            const clearancePath = itemPath + '/client-clearance';
            const clearance = { status: 'cleared', mdcc_ref: 'QA MDCC', clearance_date: date, cleared_by_authority: 'QA client', remarks: '', file_name: 'qa-mdcc.pdf' };
            let expectedVersion = 0;
            if (!groupTotal) {
                // Existing certificates stay available as references after switching to the attachment flow.
                const legacy = await purchase(qualityPath, { version: 0, action: 'record', certificate_code: 'TC',
                    details: { cert_number: 'QA TC', issued_by: 'QA laboratory', valid_until: due, file_name: 'qa-quality.pdf' } });
                expectedVersion = legacy.record.version;
            }
            const before = await readPurchase(fullProjectPath + supportPath);
            assert.equal(before.done, false);
            assert.equal(before.can_complete, false);
            assert.equal(before.version, expectedVersion);
            await assert.rejects(post(handlePurchasing, fullProjectPath + supportPath, { version: expectedVersion }), /Upload at least one/);
            const uploaded = await stageEvidence(supportPath + '/upload', { version: expectedVersion }, pdf, 'qa-support.pdf', 'application/pdf');
            assert.equal(uploaded.done, false);
            assert.equal(uploaded.can_complete, true);
            assert.equal(uploaded.files.length, 1);
            if (!groupTotal) assert.equal(uploaded.existing_references[0].file_name, 'qa-quality.pdf');
            assert.deepEqual(await download(supportPath + '/files/' + uploaded.files[0].id), pdf);
            const beforeClearance = await readPurchase(fullProjectPath + clearancePath);
            assert.equal(beforeClearance.source.available, false);
            assert.match(beforeClearance.source.blockers.join(' '), /supporting documents/i);
            const done = await post(handlePurchasing, fullProjectPath + supportPath, { version: uploaded.version });
            assert.equal(done.done, true);
            assert.ok(done.done_at);
            assert.equal(done.can_upload, false);
            await assert.rejects(post(handlePurchasing, fullProjectPath + supportPath, { version: uploaded.version }), { status: 409 });
            if (index === packageIDs.length - 1) assert.ok((await projectProgress()).completed_steps.includes(14));
            const mailPath = fullProjectPath + clearancePath + '/mail';
            const blocked = await readPurchase(fullProjectPath + clearancePath);
            assert.deepEqual(blocked.actions, []);
            assert.match(blocked.source.blockers.join(' '), /record the client dispatch-clearance email/i);
            const send = (action: string, payload: object) => post(handlePurchasing, mailPath + '/' + action, payload);
            const workspace = await readPurchase(mailPath);
            assert.equal(workspace.ready, true);
            assert.equal(workspace.mail, null);
            assert.deepEqual(await download(clearancePath + '/mail/files/' + workspace.files[0].id), pdf);
            const message = { version: done.version, recipient: 'client@fixture.invalid', subject: workspace.defaults.subject, body: workspace.defaults.body };
            const manual = { version: done.version, recipient: message.recipient, subject: message.subject, sent_date: date, reference: 'QA sent message' };

            if (groupTotal && index === 1) {
                const toggles = ['EPCERP_EMAIL_DELIVERY_ENABLED', 'EPCERP_BREVO_API_KEY', 'EPCERP_EMAIL_SENDER_EMAIL'];
                const old = toggles.map(key => process.env[key]);
                const original = globalThis.fetch;
                const messages: Record<string, any>[] = [];
                try {
                    Object.assign(process.env, {
                        EPCERP_EMAIL_DELIVERY_ENABLED: 'true', EPCERP_BREVO_API_KEY: 'fixture-only',
                        EPCERP_EMAIL_SENDER_EMAIL: 'purchasing@fixture.invalid',
                    });
                    globalThis.fetch = async (target, init) => {
                        if (String(target) !== 'https://api.brevo.com/v3/smtp/email') return original(target, init);
                        messages.push(JSON.parse(String(init?.body)));
                        return messages.length === 1
                            ? Response.json({ code: 'invalid_parameter' }, { status: 400 })
                            : Response.json({ messageId: 'qa-client-clearance' }, { status: 201 });
                    };
                    const preview = await send('preview', message);
                    assert.equal(preview.recipient, message.recipient);
                    assert.match(preview.html, /Please review the supporting documents/);
                    assert.deepEqual(preview.files, workspace.files);
                    assert.equal(messages.length, 0);
                    await assert.rejects(send('send', { ...message, subject: 'Edited after preview', preview: preview.id }), { status: 409 });
                    assert.equal(messages.length, 0);
                    const payload = { ...message, preview: preview.id };
                    const rejected = await send('send', payload);
                    assert.equal(rejected.mail.state, 'rejected');
                    assert.deepEqual((await readPurchase(fullProjectPath + clearancePath)).actions, []);
                    const sent = await send('send', payload);
                    assert.equal(sent.mail.method, 'erp');
                    assert.equal(sent.mail.sent_date, date);
                    assert.equal(sent.mail.reference, 'qa-client-clearance');
                    assert.equal(messages[1].htmlContent, preview.html);
                    assert.deepEqual(messages[1].to, [{ email: message.recipient }]);
                    assert.deepEqual(messages[1].attachment, [{ name: 'qa-support.pdf', content: pdf.toString('base64') }]);
                    await assert.rejects(send('send', payload), { status: 409 });
                    assert.equal(messages.length, 2);
                } finally {
                    globalThis.fetch = original;
                    toggles.forEach((key, i) => old[i] === undefined ? delete process.env[key] : process.env[key] = old[i]);
                }
            } else {
                const preview = await send('preview', message);
                assert.equal(preview.subject, message.subject);
                await assert.rejects(send('manual', { ...manual, sent_date: '2999-01-01' }), /actual send date/);
                const attempts = await Promise.allSettled([send('manual', manual), send('manual', manual)]);
                assert.equal(attempts.filter(attempt => attempt.status === 'fulfilled').length, 1);
                const recorded = await readPurchase(mailPath);
                assert.equal(recorded.mail.method, 'manual');
                assert.equal(recorded.mail.sent_date, date);
                assert.equal(recorded.mail.reference, manual.reference);
            }
            if (index === packageIDs.length - 1) assert.ok((await projectProgress()).completed_steps.includes(22));
            const receiptPath = fullProjectPath + clearancePath + '/receipt';
            const dispatchPath = itemPath + '/dispatch';
            const dispatchBefore = await readPurchase(fullProjectPath + dispatchPath);
            assert.deepEqual(dispatchBefore.actions, []);
            assert.equal(dispatchBefore.timeline, null);

            if (groupTotal && index === 1) {
                // Legacy certificate records remain valid and readable from the simplified workspace.
                await assert.rejects(purchase(clearancePath, { version: 0, action: 'record', clearance }), /clearance certificate/);
                const legacy = await stageEvidence(clearancePath, { version: 0, action: 'record', clearance }, pdf, 'qa-mdcc.pdf', 'application/pdf');
                assert.equal(legacy.record.clearance.status, 'cleared');
                const displayed = await readPurchase(receiptPath);
                assert.equal(displayed.completed.certificate, 'qa-mdcc.pdf');
                assert.equal(displayed.completed.by_email, false);
                assert.deepEqual(await download(clearancePath + '/evidence'), pdf);
            } else {
                if (!groupTotal) {
                    await purchase(clearancePath, { version: 0, action: 'record',
                        clearance: { status: 'pending', mdcc_ref: '', clearance_date: '', cleared_by_authority: '', remarks: '', file_name: '' } });
                }
                const workspace = await readPurchase(receiptPath);
                assert.equal(workspace.can_complete, true);
                assert.equal(workspace.earliest_date, date);
                const receipt = { version: workspace.version, quality_version: workspace.quality_version, received_date: date };
                const save = (command: object, token = buyer) => post(handlePurchasing, receiptPath, command, token);
                await assert.rejects(save(receipt, ''), { status: 401 });
                await assert.rejects(save({ ...receipt, actor_id: financeID }), { status: 422 });
                await assert.rejects(save({ ...receipt, received_date: '2999-01-01' }), /actual email receipt date/);
                await assert.rejects(save({ ...receipt, received_date: '2000-01-01' }), /actual email receipt date/);
                await assert.rejects(save({ ...receipt, quality_version: receipt.quality_version + 1 }), { status: 409 });
                const concurrent = await Promise.allSettled([save(receipt), save(receipt)]);
                const successes = concurrent.filter(attempt => attempt.status === 'fulfilled');
                assert.equal(successes.length, 1);
                const cleared = await readPurchase(receiptPath);
                assert.equal(cleared.completed.by, buyerID);
                assert.equal(cleared.completed.date, date);
                assert.equal(cleared.completed.by_email, true);
                assert.equal(cleared.can_complete, false);
                assert.ok(cleared.completed.at);
                const legacy = await readPurchase(fullProjectPath + clearancePath);
                assert.equal(legacy.record.clearance.status, 'cleared');
                assert.match(legacy.record.clearance.mdcc_ref, /^EMAIL-/);
                assert.equal(await sql.query(`SELECT id FROM purchase_client_clearance_events
                    WHERE subject_id=$1 AND created_by_id=$2 AND reason='Recorded receipt of the client dispatch clearance email'`,
                [legacy.record.id, buyerID]).then(result => result.rowCount), 1);
            }

            const late = groupTotal && index === 0;
            const yesterday = indiaDate(new Date(Date.now() - 86_400_000));
            const workflow = await readPurchase(fullProjectPath + itemPath);
            const assignment = (number: number, planned_date: string) => ({
                number, planned_date, team: 'QA', doer_id: buyerID, resolver_id: financeID,
            });
            await purchase(itemPath + '/assignments', { version: workflow.package.version, rows: [
                ...(late ? [{ ...assignment(16, yesterday), planned_time: '14:30' }] : []),
                assignment(17, yesterday),
            ] });
            const dispatchAfter = await readPurchase(fullProjectPath + dispatchPath);
            assert.equal(dispatchAfter.source.available, true);
            assert.equal(dispatchAfter.source.clearance_date, date);
            assert.ok(dispatchAfter.actions.includes('record'));
            const receipt = await readPurchase(receiptPath);
            const start = indiaDate(new Date(receipt.completed.at));
            const deadline = new Date(Date.parse(start + 'T00:00:00Z') + 7 * 86_400_000).toISOString().slice(0, 10);
            assert.deepEqual(dispatchAfter.timeline, {
                start_date: start, due_date: deadline, days_elapsed: 0, days_remaining: 7, days_late: 0, status: 'pending',
            });
            const plannedDate = late ? yesterday : due;
            assert.deepEqual(dispatchAfter.comparison, {
                planned_date: plannedDate, planned_time: late ? '14:30' : '',
                actual_date: '', actual_time: '', status: late ? 'overdue' : 'pending',
            });
            const pendingProgress = await projectProgress();
            assert.ok(pendingProgress.delayed_steps.includes(17));
            assert.equal(pendingProgress.delayed_steps.includes(16), groupTotal);
            assert.deepEqual(pendingProgress.dispatch_comparisons[itemPackage], dispatchAfter.comparison);
            const command = { version: 0, clearance_version: dispatchAfter.source.clearance_version, action: 'record',
                dispatch: { status: 'dispatched', dispatch_date: date, ...(late ? { dispatch_time: '00:00' } : {}), transporter_name: 'QA transport', lr_number: 'QA LR',
                    file_name: 'A typed reference cannot satisfy the LR Docket upload' } };
            await assert.rejects(purchase(dispatchPath, { ...command, dispatch: { ...command.dispatch, dispatch_time: '25:00' } }), /actual dispatch time/i);
            await assert.rejects(purchase(dispatchPath, command), /upload the LR Docket/i);
            assert.equal((await readPurchase(fullProjectPath + dispatchPath)).record, null);

            let recordedDispatch;
            if (index === 0) {
                const pending = await stageEvidence(dispatchPath,
                    { ...command, dispatch: { ...command.dispatch, status: 'pending' } }, pdf, 'lr-docket.pdf', 'application/pdf');
                assert.equal(pending.timeline.status, 'pending');
                assert.ok(pending.record.lr_docket.id);
                recordedDispatch = await purchase(dispatchPath, { ...command, version: pending.record.version });
            } else {
                recordedDispatch = await stageEvidence(dispatchPath, command, pdf, 'lr-docket.pdf', 'application/pdf');
            }
            assert.equal(recordedDispatch.record.dispatch.status, 'dispatched');
            assert.equal(recordedDispatch.timeline.status, 'done');
            assert.equal(recordedDispatch.timeline.due_date, deadline);
            assert.deepEqual(recordedDispatch.comparison, {
                planned_date: plannedDate, planned_time: late ? '14:30' : '',
                actual_date: date, actual_time: late ? '00:00' : '', status: late ? 'late' : 'on_time',
            });
            const dispatchedProgress = await projectProgress();
            assert.deepEqual(dispatchedProgress.dispatch_comparisons[itemPackage], recordedDispatch.comparison);
            assert.equal(dispatchedProgress.dispatch_delayed, groupTotal);

            const evidencePath = dispatchPath + '/evidence/' + recordedDispatch.record.lr_docket.id;
            assert.deepEqual(await download(evidencePath), pdf);

            if (!groupTotal) {
                const revision = await purchase(dispatchPath, { version: recordedDispatch.record.version, action: 'revise' });
                assert.equal(revision.record.lr_docket, undefined);
                assert.equal(revision.timeline.status, 'pending');
                assert.equal(revision.timeline.due_date, deadline);
                assert.deepEqual(await download(evidencePath), pdf);
                await assert.rejects(purchase(dispatchPath, { ...command, version: revision.record.version }), /upload the LR Docket/i);
                await stageEvidence(dispatchPath, { ...command, version: revision.record.version }, pdf, 'lr-docket-revised.pdf', 'application/pdf');
            }
            if (index === packageIDs.length - 1) assert.ok((await projectProgress()).completed_steps.includes(15));
        }



        const siteRole = await createRole(managerName + '-site', [
            'projects.purchase_workflow.execute', 'projects.purchase_site_receipts.read', 'projects.purchase_site_receipts.write',
        ]);
        const siteUser = async (roleID = siteRole.id) => {
            const id = randomUUID(), username = 'site' + id.replaceAll('-', '').slice(0, 16);
            await sql.query(`INSERT INTO auth.users(id,username,email,password_hash,is_active,is_superuser)
                SELECT $1,$2,$3,password_hash,true,false FROM auth.users WHERE id=$4`,
            [id, username, username + '@fixture.invalid', buyerID]);
            await sql.query('INSERT INTO auth.user_roles(user_id,role_id) VALUES($1,$2)', [id, roleID]);
            return { id, token: (await login(username, password)).access_token };
        };
        const receiver = await siteUser(), unrelatedSiteUser = await siteUser();
        const assignedPath = '/purchase-fms/assigned-receipts';
        assert.deepEqual(await get(handlePurchasing, assignedPath, receiver.token), []);
        for (const itemPackage of packageIDs) {
            const itemPath = '/purchase-workflow/' + itemPackage;
            const workflow = await readPurchase(fullProjectPath + itemPath);
            await purchase(itemPath + '/assignments', { version: workflow.package.version, rows: [
                { number: 17, team: 'Site', doer_id: receiver.id, resolver_id: financeID, planned_date: due },
                { number: 19, team: 'QA engineer', doer_id: buyerID, resolver_id: financeID, planned_date: due },
            ] });
            const assigned = await get(handlePurchasing, assignedPath, receiver.token);
            assert.ok(assigned.some((row: { project_id: string; package_id: string }) => row.project_id === project && row.package_id === itemPackage));
            assert.ok(assigned.every((row: { project_id: string }) => row.project_id === project));
            assert.deepEqual(await get(handlePurchasing, assignedPath, unrelatedSiteUser.token), []);
            const sitePath = fullProjectPath + itemPath + '/site-receipt';
            const loadReceipt = () => get(handlePurchasing, sitePath + '/deliveries', receiver.token);
            const unassigned = await handlePurchasing(new Request('http://fixture.invalid/api/v1' + sitePath + '/deliveries', {
                headers: { Authorization: 'Bearer ' + unrelatedSiteUser.token },
            }));
            assert.equal(unassigned.status, 403);
            const awaiting = await loadReceipt();
            assert.equal(awaiting.can_receive, true);
            assert.equal(awaiting.received, '0');
            assert.equal(awaiting.remaining, awaiting.expected);
            const location = { latitude: 31.631, longitude: 74.882, accuracy: 8, located_at: new Date().toISOString() };
            const firstQuantity = String(Number(awaiting.expected) / 2);
            const receiptInput = { version: awaiting.version, dispatch_version: awaiting.dispatch_version,
                received_quantity: firstQuantity, arrival_date: date, packages_received: 1, packages_condition: 'intact',
                locations: [location, location] };
            async function submitPhotos(body: object, count: number) {
                const form = new FormData();
                form.set('reason', JSON.stringify(body));
                for (let i = 0; i < count; i++)
                    form.set(i ? 'file_' + (i + 1) : 'file', new Blob([new Uint8Array(png)], { type: 'image/png' }), 'delivery-' + i + '.png');
                const response = await handlePurchasing(new Request('http://fixture.invalid/api/v1' + sitePath + '/deliveries', {
                    method: 'POST', headers: { Authorization: 'Bearer ' + receiver.token }, body: form,
                }));
                return { status: response.status, body: await response.json() };
            }
            assert.equal((await submitPhotos({ ...receiptInput, locations: [] }, 0)).status, 422);
            assert.equal((await submitPhotos({ ...receiptInput, locations: [{ ...location, latitude: 181 }] }, 1)).status, 422);
            assert.equal((await submitPhotos({ ...receiptInput, received_quantity: '999999' }, 2)).status, 422);
            const partialResponse = await submitPhotos(receiptInput, 2);
            assert.equal(partialResponse.status, 200, JSON.stringify(partialResponse.body));
            const partial = partialResponse.body;
            assert.equal(partial.completed, false);
            assert.equal(partial.received, firstQuantity);
            assert.equal(partial.deliveries[0].actor_id, receiver.id);
            assert.equal(partial.deliveries[0].photos.length, 2);
            assert.equal(partial.deliveries[0].photos[0].latitude, location.latitude);
            assert.equal((await projectProgress()).completed_steps.includes(17), false);
            const premature = await readPurchase(fullProjectPath + itemPath + '/engineer-confirmation');
            assert.equal(premature.source.available,false);
            assert.deepEqual(premature.actions,[]);
            assert.equal((await submitPhotos(receiptInput, 2)).status, 409);

            const finalResponse = await submitPhotos({
                ...receiptInput, version: partial.version, received_quantity: partial.remaining, locations: [location],
            }, 1);
            assert.equal(finalResponse.status, 200, JSON.stringify(finalResponse.body));
            const delivered = finalResponse.body;
            assert.equal(delivered.completed, true);
            assert.equal(delivered.received, awaiting.expected);
            assert.equal(delivered.remaining, '0');
            assert.equal(delivered.deliveries.length, 2);
            assert.equal(delivered.warranties.length, 0);
            assert.deepEqual(await download(itemPath + '/site-receipt/photos/' + delivered.deliveries[0].photos[0].id, 'image/png'), png);
            const form = new FormData();
            form.set('file', new Blob([new Uint8Array(pdf)], { type: 'application/pdf' }), 'qa-warranty.pdf');
            const warrantyResponse = await handlePurchasing(new Request('http://fixture.invalid/api/v1' + sitePath + '/warranty', {
                method: 'POST', headers: { Authorization: 'Bearer ' + receiver.token }, body: form,
            }));
            const warranty = await warrantyResponse.json();
            assert.equal(warrantyResponse.status, 200, JSON.stringify(warranty));
            assert.equal(warranty.version, delivered.version);
            assert.equal(warranty.completed, true);
            assert.equal(warranty.warranties[0].uploaded_by_id, receiver.id);
            assert.deepEqual(await download(itemPath + '/site-receipt/warranty/' + warranty.warranties[0].file.id), pdf);
        }
        const receivedProgress = await projectProgress();
        assert.ok(receivedProgress.completed_steps.includes(17));
        assert.ok(!receivedProgress.delayed_steps.includes(17));
        assert.equal(receivedProgress.dispatch_delayed, groupTotal);
        const delayReport = await readPurchase(fullProjectPath + '/purchase-progress');
        assert.equal(delayReport.dispatch_delayed, groupTotal);
        const dispatchStage = delayReport.packages.find((bo: { bo_id: string }) => bo.bo_id === boID)
            .steps.find((step: { number: number }) => step.number === 16);
        assert.equal(dispatchStage.state, 'completed');
        assert.equal(dispatchStage.signal, groupTotal ? 'delayed' : 'complete');
        if (groupTotal) assert.equal(delayReport.packages.find((bo: { bo_id: string }) => bo.bo_id === boID).signal, 'delayed');
        assert.equal((await projectProgress()).next_step, 'PUR-19');
        for (const itemPackage of packageIDs) {
            const stages = receivedProgress.stage_records[itemPackage];
            assert.deepEqual([stages[15].state, stages[15].date], ['completed', date]);
            assert.equal(stages[19].state, 'not_started');
            assert.equal(stages[20].state, 'not_started');
        }
        const accountCodes = ['accounts.purchase_acceptance.view','accounts.purchase_acceptance.read','accounts.purchase_acceptance.write'];
        const accountRole = await createRole(managerName + '-accounts', accountCodes);
        const accountant = await siteUser(accountRole.id);
        const otherAccountant = await siteUser(accountRole.id);
        await sql.query(`INSERT INTO project_responsibility_profiles
            (id,project_id,user_id,bundle_id,responsibility,responsibility_key,permission_codes,is_active,version)
            VALUES ($1,$2,$3,$4,'QA Accounts','qa accounts',$5,true,1)`,
        [randomUUID(),project,accountant.id,accountRole.id,JSON.stringify(accountCodes)]);
        await sql.query(`INSERT INTO auth.user_profile (user_id,display_name,created_by_id,updated_by_id)
            VALUES ($1,'QA Accounts Officer',$1,$1)`, [accountant.id]);
        const accountCompletions: string[] = [];
        const archivePath = '/purchase-fms/projects/' + project + '/grn-archive';
        assert.deepEqual(await readPurchase(archivePath), []);
        for (const [index, itemPackage] of packageIDs.entries()) {
            const itemPath = '/purchase-workflow/' + itemPackage;
            const workflow = await readPurchase(fullProjectPath + itemPath);
            assert.equal(workflow.package.steps.some((step: { number: number }) => step.number === 18), false);
            await assert.rejects(purchase(itemPath + '/assignments', { version: workflow.package.version, rows: [
                { number: 18, team: 'QA archive', doer_id: buyerID, resolver_id: financeID, planned_date: due },
            ] }), /GRN is archived/);
            await assert.rejects(purchase(itemPath + '/grn', {version:0,action:'record'}), { status:410 });

            if (groupTotal && index === 1) {
                // Set up a record that would already exist on an upgraded installation.
                await transaction(async db => {
                    await setDatabaseActor(db, buyerID);
                    const source = await legacyGRNSource(db, project, itemPackage);
                    const at = now();
                    await db.query('ALTER TABLE purchase_grns DISABLE TRIGGER purchase_grns_read_only');
                    const record = await legacyGRNStore.save(db, {
                        id: randomUUID(), project_id: project, package_id: itemPackage, source_snapshot: source,
                        version:1, revision:1, is_active:true, created_at:at, updated_at:at, created_by_id:buyerID, updated_by_id:buyerID,
                        grn:{status:'issued',grn_number:'QA-ARCHIVED-GRN',grn_date:date,received_qty:source.cleared_quantity,
                            accepted_qty:source.cleared_quantity,rejected_qty:'0',uom:source.uom,store_keeper_name:'QA stores',
                            remarks:'Historical inwarding',warranty_ref:'QA-WARRANTY',warranty_valid_until:due,file_name:''},
                    });
                    await legacyGRNStore.event(db,null,record,'record','Historical GRN test fixture',buyerID);
                    await db.query('SET CONSTRAINTS ALL IMMEDIATE');
                    await db.query('ALTER TABLE purchase_grns ENABLE TRIGGER purchase_grns_read_only');
                    await db.query('SET CONSTRAINTS ALL DEFERRED');
                    const g = record.grn;
                    const snapshot = { ...record.source_snapshot, grn_id:record.id, grn_version:record.version, grn_revision:record.revision,
                        grn_number:g.grn_number,grn_date:g.grn_date,received_qty:g.received_qty,accepted_qty:g.accepted_qty,
                        rejected_qty:g.rejected_qty,warranty_ref:g.warranty_ref,warranty_valid_until:g.warranty_valid_until };
                    const engineer = {id:randomUUID(),project_id:project,package_id:itemPackage,version:1,revision:1,
                        is_active:true,created_at:at,updated_at:at,created_by_id:buyerID,updated_by_id:buyerID,source_snapshot:snapshot,
                        confirmation:{status:'confirmed',confirmation_date:date,engineer_name:'Recorded legacy engineer',
                            designation:'',mbook_ref:'',work_package_ref:'',remarks:''}};
                    await db.query('ALTER TABLE purchase_engineer_confirmations DISABLE TRIGGER purchase_engineer_confirmations_guard');
                    await db.query('ALTER TABLE purchase_engineer_confirmations DISABLE TRIGGER purchase_engineer_report_guard');
                    await db.query(`INSERT INTO purchase_engineer_confirmations
                        (id, project_id, package_id, grn_id, grn_version, revision, status, version, source_snapshot, data,
                         created_at, updated_at, created_by_id, updated_by_id)
                        VALUES ($1,$2,$3,$4,$5,1,'confirmed',1,$6,$7,$8,$8,$9,$9)`,
                    [engineer.id, project, itemPackage, record.id, record.version, JSON.stringify(snapshot), JSON.stringify(engineer), at, buyerID]);
                    await engineerStore.event(db,null,engineer,'record','Historical PE test fixture',buyerID);
                    await db.query('SET CONSTRAINTS ALL IMMEDIATE');
                    await db.query('ALTER TABLE purchase_engineer_confirmations ENABLE TRIGGER purchase_engineer_confirmations_guard');
                    await db.query('ALTER TABLE purchase_engineer_confirmations ENABLE TRIGGER purchase_engineer_report_guard');
                });
                assert.equal((await readPurchase(archivePath))[0].grn_number, 'QA-ARCHIVED-GRN');
                const archive = await readPurchase(fullProjectPath + itemPath + '/grn');
                assert.equal(archive.record.grn.warranty_ref, 'QA-WARRANTY');
                assert.deepEqual(archive.actions, []);
            }

            const engineerPath = itemPath + '/engineer-confirmation';
            let workspace = await readPurchase(fullProjectPath + engineerPath);
            if (groupTotal && index === 1) {
                assert.equal(workspace.record.confirmation.status, 'confirmed');
                assert.equal(workspace.record.source_snapshot.grn_number, 'QA-ARCHIVED-GRN');
                const legacyAccounts = await readPurchase(fullProjectPath + itemPath + '/accounts-acceptance');
                assert.equal(legacyAccounts.source.available,true);
                assert.equal(legacyAccounts.source.grn_number,'QA-ARCHIVED-GRN');
                workspace = await purchase(engineerPath,{version:workspace.record.version,action:'revise'});
                assert.equal(workspace.record.source_snapshot.grn_id,undefined);
            }
            assert.ok(workspace.actions.includes('record'));
            assert.ok(workspace.source.receipt_id);
            assert.equal(workspace.source.grn_id, undefined);
            const complete = (current: typeof workspace, token = buyer) => post(handlePurchasing, fullProjectPath + engineerPath + '/complete',
                { version: current.record?.version ?? 0, receipt_version: current.source.receipt_version }, token);
            const upload = async (current: typeof workspace, kind: 'report' | 'supporting', name: string) => {
                const form = new FormData();
                form.set('file', new Blob([new Uint8Array(pdf)], {type:'application/pdf'}), name);
                form.set('reason', JSON.stringify({kind,version:current.record?.version??0,receipt_version:current.source.receipt_version}));
                const response = await handlePurchasing(new Request('http://fixture.invalid/api/v1' + fullProjectPath + engineerPath + '/uploads',{
                    method:'POST', headers:{Authorization:'Bearer '+buyer}, body:form,
                }));
                const result = await response.json();
                assert.equal(response.status,200,JSON.stringify(result));
                return result;
            };
            const expectedVersion = workspace.record?.version ?? 0;
            const confirmation = {status:'confirmed',confirmation_date:date,engineer_name:'QA Engineer'};
            await assert.rejects(purchase(engineerPath, {version:expectedVersion,action:'record',confirmation:{...confirmation,confirmation_date:'2000-01-01'}}), /material receipt/);
            await assert.rejects(purchase(engineerPath, {version:expectedVersion,action:'record',confirmation}), /upload the site confirmation report/i);
            await assert.rejects(complete(workspace), /upload the site confirmation report/i);
            if (groupTotal && index === 1) {
                workspace = await upload(workspace,'supporting','qa-supporting.pdf');
                assert.equal(workspace.can_complete,false);
                assert.equal(workspace.record.supporting_documents.length,1);
                await assert.rejects(complete(workspace), /upload the site confirmation report/i);
            }
            workspace = await upload(workspace,'report','qa-site-confirmation.pdf');
            assert.equal(workspace.record.confirmation.status,'pending');
            assert.equal(workspace.can_complete,true);
            assert.deepEqual(await download(engineerPath+'/files/'+workspace.record.report.id),pdf);
            assert.ok(!(await projectProgress()).completed_steps.includes(19) || groupTotal && index === 1);
            if (!groupTotal) {
                const prepared = await readPurchase(fullProjectPath + itemPath);
                await purchase(itemPath+'/assignments',{version:prepared.package.version,rows:[
                    {number:19,team:'QA engineer',doer_id:financeID,resolver_id:buyerID,planned_date:due},
                ]});
                const asUnassigned = await readPurchase(fullProjectPath + engineerPath);
                assert.equal(asUnassigned.can_complete,false);
                await assert.rejects(complete(asUnassigned),/only the assigned Project Engineer/i);
                const newAssignee = await get(handlePurchasing,fullProjectPath + engineerPath,finance);
                assert.equal(newAssignee.can_complete,true);
                workspace = newAssignee;
            }
            const confirmed = await complete(workspace, groupTotal ? buyer : finance);
            assert.equal(confirmed.record.confirmation.status,'confirmed');
            assert.equal(confirmed.record.updated_by_id,groupTotal ? buyerID : financeID);
            assert.equal(confirmed.record.confirmation.confirmation_date,date);
            assert.equal(confirmed.can_complete,false);
            await assert.rejects(complete(workspace, groupTotal ? buyer : finance),{status:409});
            assert.equal(confirmed.record.source_snapshot.receipt_id, workspace.source.receipt_id);
            const next = await readPurchase(fullProjectPath + itemPath + '/accounts-acceptance');
            assert.equal(next.source.available, true, JSON.stringify(next.source.blockers));
            assert.equal(next.source.receipt_id, workspace.source.receipt_id);
            const accountPath = fullProjectPath + itemPath + '/accounts-acceptance';
            const accounts = await get(handlePurchasing, accountPath, accountant.token);
            assert.ok(accounts.actions.includes('record'));
            const command = {version:accounts.record?.version??0,engineer_version:accounts.source.engineer_version,
                ...(groupTotal ? {voucher_ref:'QA-VOUCHER'} : {})};
            const completeAccount = (body: object, token = accountant.token) => post(handlePurchasing, accountPath+'/complete', body, token);
            await assert.rejects(completeAccount(command,otherAccountant.token),{status:403});
            await assert.rejects(completeAccount(command,receiver.token),{status:403});
            await assert.rejects(completeAccount({...command,officer_name:'Forged',booked_amount:'999'}),{status:422});
            await assert.rejects(post(handlePurchasing, accountPath, {version:0,action:'record',reason:'Legacy completion bypass',
                acceptance:{status:'accepted',officer_name:'Forged',acceptance_date:date,booked_amount:'999'}}, accountant.token), /use Done/i);
            const accepted = await completeAccount(command);
            assert.equal(accepted.completed,true);
            accountCompletions.push(accepted.record.updated_at);
            if (groupTotal && index === 0) {
                const partialTat = (await purchaseSchedule()).tat;
                assert.equal(partialTat.purchasing.actual_finish, null);
                assert.equal(partialTat.project.actual_finish, null);
            }
            assert.equal(accepted.record.source_snapshot.receipt_id,workspace.source.receipt_id);
            assert.equal(accepted.record.updated_by_id,accountant.id);
            assert.equal(accepted.record.acceptance.officer_name,'QA Accounts Officer');
            assert.equal(accepted.record.acceptance.acceptance_date,date);
            assert.equal(indiaDate(new Date(accepted.record.updated_at)),date);
            assert.equal(accepted.record.acceptance.voucher_ref,groupTotal ? 'QA-VOUCHER' : '');
            await assert.rejects(completeAccount(command),{status:409});
            const notices = await sql.query(`SELECT n.decision_action FROM communication_notices n JOIN business_events e ON e.id=n.source_event_id
                WHERE e.source_module='finance_accounts_acceptance' AND e.entity_id=$1`,[accepted.record.id]);
            assert.deepEqual(notices.rows.map(row=>row.decision_action),['approved']);

        }
        assert.ok((await projectProgress()).completed_steps.includes(19));
        for (const itemPackage of packageIDs) {
            const stages = (await projectProgress()).stage_records[itemPackage];
            assert.equal(stages[19].state, 'completed');
            assert.equal(stages[19].date, date);
            assert.ok(stages[19].name);
            assert.deepEqual(stages[20], { state: 'completed', date, name: 'QA Accounts Officer' });
        }
        assert.ok((await projectProgress()).completed_steps.includes(20));
        assert.ok(!(await projectProgress()).completed_steps.includes(18));
        const priorMonth = indiaDate(new Date(Date.now() - 60 * 86_400_000));
        const yesterday = indiaDate(new Date(Date.now() - 86_400_000));
        const { version: scheduleVersion } = await readPurchase('/purchase-fms/projects/' + project + '/schedule');
        const scheduleSaved = await handlePurchasing(new Request('http://fixture.invalid/api/v1/purchase-fms/projects/' + project + '/schedule', {
            method: 'PATCH', headers: { Authorization: 'Bearer ' + buyer, 'Content-Type': 'application/json' },
            body: JSON.stringify({expected_version:scheduleVersion,loa_date:priorMonth,planned_completion_date:yesterday,reason:'Synthetic lateness baseline'}),
        }));
        assert.equal(scheduleSaved.status, 200, await scheduleSaved.clone().text());
        const finishedSchedule = await purchaseSchedule();
        const clocks = finishedSchedule.actuals;
        const acceptanceFinishedAt = accountCompletions.at(-1);
        assert.equal(finishedSchedule.tat.purchasing.actual_finish, acceptanceFinishedAt);
        assert.equal(finishedSchedule.tat.purchasing.planned_finish, finishedSchedule.schedule.planned_purchase_finish);
        assert.equal(finishedSchedule.tat.purchasing.status, 'late');
        assert.equal(finishedSchedule.tat.purchasing.delay_ms,
            Date.parse(acceptanceFinishedAt!) - Date.parse(finishedSchedule.schedule.planned_purchase_finish));
        assert.equal(finishedSchedule.tat.project.actual_finish, null);
        assert.equal(finishedSchedule.tat.project.status, 'overdue');
        await sql.query('UPDATE projects SET actual_start_date=$2, actual_end_date=$3 WHERE id=$1', [project, priorMonth, date]);
        const projectFinished = (await purchaseSchedule()).tat;
        assert.equal(projectFinished.purchasing.actual_finish, acceptanceFinishedAt);
        assert.equal(projectFinished.project.actual_finish, date);
        assert.equal(projectFinished.project.delay_ms, 86_400_000);
        assert.equal(projectFinished.project.status, 'late');
        for (const code of ['PUR-03','PUR-04','PUR-05','PUR-06','PUR-07','PUR-08','PUR-PO-CLIENT','PUR-09','PUR-10','PUR-11','PUR-12','PUR-13','PUR-14','PUR-CLEARANCE-MAIL','PUR-15','PUR-16','PUR-17','PUR-19','PUR-20']) {
            assert.ok(atStep(clocks, code).completed_at, code);
            assert.equal(atStep(clocks, code).status, 'late', code);
        }
        assert.equal(atStep(clocks, 'PUR-20').started_at, atStep(clocks, 'PUR-19').completed_at);
        assert.ok(atStep(clocks, 'PUR-20').elapsed_ms! >= 0);
        assert.ok(!clocks.some((step:{code:string})=>step.code==='PUR-18'));

    } finally {
        await sql.query('UPDATE auth.users SET is_active=false WHERE id=$1', [financeID]);
        storage.kill();
        if (previousStorage === undefined)
            delete process.env.VTPL_STORAGE_ENDPOINT;
        else
            process.env.VTPL_STORAGE_ENDPOINT = previousStorage;
    }
});
