import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import test from 'node:test';
import { handleBudget } from '../../src/server/projects/budgets/http';
import { readIndentContent } from '../../src/lib/indent-content';
import { purchaseIndentReadPermissions } from '../../src/lib/purchase-indent-settings';
import { initializeAuth } from '../../src/server/auth/bootstrap';
import { login } from '../../src/server/auth/sessions';
import { pool, transaction } from '../../src/server/db';
import { currentReleasedFact } from '../../src/server/purchasing/sourcing/reader';
import { handleMaster } from '../../src/server/master/http';
import { save, change } from '../../src/server/purchasing/bo/service';
import { calculate, compare, quoteExclusions } from '../../src/server/purchasing/quotations/calculation';
import type { Document, Quote } from '../../src/server/purchasing/quotations/types';
import { decide, snapshot } from '../../src/server/purchasing/approvals/policy';
import type { ApprovalQuote, Source } from '../../src/server/purchasing/approvals/types';
import { input, normalizeMoney } from '../../src/server/purchasing/quotations/validation';
import { handlePurchasing } from '../../src/server/purchasing/http';
import { indiaDate } from '../../src/server/personal-tasks/validation';
import { project as createProject } from '../server-inbox/fixtures';
import { definition } from '../server-master/catalogue-fixtures';

test('an unallocated multi-item quotation can be compared and approved at the vendor total', () => {
    const today = '2026-12-06';
    const ids = ['cable', 'control'];
    const doc = {
        id: 'indent', group_id: 'group', vendor_id: 'vendor', vendor_available: true,
        data: { is_current: true, sent_date: today, scope_revision: 1, group_name: 'Cables',
            vendor: { name: 'Vendor' }, lines: ids.map(id => ({ id, quantity: '1' })) },
    } as Document;
    const quote = {
        document_id: doc.id, amount_mode: 'total_only', currency: 'INR', total_amount: '500000.00',
        reference: 'Quote', received_date: today, valid_until: today, revision: 1,
        lines: ids.map(line_id => ({ line_id, compliant: true, warranty_months: 48, coverage_type: 'guarantee',
            pricing_mode: 'line_total', line_total: null, unit_price: null, discount_pct: '0.00', tax_pct: '0.00', notes: '' })),
    } as Quote;
    quote.calculation = calculate(quote, doc, today);
    assert.deepEqual(quoteExclusions(quote, doc, today, 'INR'), []);
    const [comparison] = compare([quote], [doc], today, 'INR');
    assert.equal(comparison.rank, 1);
    assert.equal(comparison.total, '500000.00');
    assert.deepEqual(comparison.lines.map(line => line.landed), [null, null]);

    const offer: ApprovalQuote = {
        lowest: true, key: 'indent:1', document_id: doc.id, group_id: doc.group_id, group_name: 'Cables',
        vendor_id: doc.vendor_id, vendor: 'Vendor', reference: quote.reference, revision: 1,
        scope_revision: 1, terms: '', valid_until: today, eligible: comparison.eligible,
        exclusions: comparison.exclusions, total: comparison.total,
        lines: comparison.lines.map(line => ({
            line_id: line.line_id, quantity: line.quantity, quoted: line.landed ?? '', coverage: 'guarantee',
            months: 48, notes: '', item: { id: line.line_id, sku: line.line_id, description: 'Cable', uom: 'm', manufacturer: '', engineering_key: '' },
            price: { pricing_mode: 'line_total', unit_price: '', base: '', discount_percent: '0.00',
                tax_percent: '0.00', discount: '', tax: '', allocated_charges: '' },
        })),
    };
    const source: Source = {
        project_id: 'project', bo_id: 'bo', currency: 'INR', available: true, groups: [], quotes: [offer],
        budget: { revision: 1, currency: 'INR', decision_id: 'budget',
            allocations: ids.map(line_id => ({ bo_id: 'bo', line_id, amount: '240000.00' })) },
    };
    const submitted = snapshot(offer, source);
    assert.equal(submitted.budget_issue, undefined);
    assert.equal(submitted.budget_revision, 1);
    assert.deepEqual(submitted.lines.map(line => [line.quoted, line.budget, line.difference]),
        [['', '240000.00', undefined], ['', '240000.00', undefined]]);
    const approved = decide(submitted, ids.map(line_id => ({ line_id, decision: 'accept', comment: '' })));
    assert.equal(approved.state, 'approved');
    assert.equal(approved.total, '500000.00');

    const sharedBudget = { revision: 2, currency: 'INR', decision_id: 'shared-budget',
        purchase_total: '900000.00', allocations: [] };
    const lighting = { ...offer, key: 'lighting:1', group_id: 'lighting-group', group_name: 'Lighting',
        total: '350000.00', lines: [{ ...offer.lines[0], line_id: 'light' }] };
    for (const [group, bo_id] of [[offer, 'bo'], [lighting, 'another-bo']] as const) {
        const draft = snapshot(group, { ...source, bo_id, budget: sharedBudget });
        assert.equal(draft.budget_revision, 2);
        assert.equal(draft.budget_issue, undefined);
        assert.ok(draft.lines.every(line => line.budget === undefined));
        assert.equal(decide(draft, group.lines.map(line => ({
            line_id: line.line_id, decision: 'accept', comment: ''
        }))).total, group.total);
    }
});

test('vendor dispatch gates pricing and a sole Superadmin can submit and approve the resulting shortlist', {
    skip: !process.env.EPCERP_DATABASE_URL,
}, async () => {
    assert.match(new URL(process.env.EPCERP_DATABASE_URL!).pathname, /^\/epcerp_auth_qa_purchase_/);
    const sql = pool();
    try {
        await initializeAuth();
        const session = await login('superadmin', process.env.VTPL_BOOTSTRAP_SUPERADMIN_PASSWORD!);
        const { id: actor } = (await sql.query("SELECT id FROM auth.users WHERE username='superadmin'")).rows[0];
        const project = await createProject(actor);
        await sql.query("UPDATE projects SET purchase_enabled=true,currency='INR' WHERE id=$1", [project]);
        const headers = { Authorization: 'Bearer ' + session.access_token, 'Content-Type': 'application/json' };
        const root = 'http://fixture.invalid/api/v1';
        const request = (handler: (request: Request) => Promise<Response>, path: string, data?: unknown) =>
            handler(new Request(root + path, { method: data ? 'POST' : 'GET', headers, body: data ? JSON.stringify(data) : undefined }));
        async function json(handler: typeof handlePurchasing, path: string, data?: unknown, expected = 200) {
            const response = await request(handler, path, data);
            const result = await response.json();
            assert.equal(response.status, expected, JSON.stringify(result));
            return result;
        }
        const prefix = 'QA' + randomUUID().slice(0, 8).toUpperCase();
        const unit = await json(handleMaster, '/categories/units', { code: prefix, name: prefix, reason: 'Fixture unit' }, 201);
        const category = await json(handleMaster, '/categories/categories', {
            code: prefix + 'C', name: prefix, unit_id: unit.id, reason: 'Fixture category',
        }, 201);
        const sub = await json(handleMaster, '/categories/subcategories', {
            code: prefix + 'T', name: prefix, category_id: category.id, reason: 'Fixture subcategory',
        }, 201);
        const template = await json(handleMaster, '/configuration-templates/' + sub.id + '/publish', {
            definition: { ...definition(), subcategory_code: sub.code, template_name: prefix }, expected_revision: 0, reason: 'Fixture template',
        });
        const item = await json(handleMaster, '/catalogue-items', {
            configuration_id: template.id, specifications: { SIZE: 'S1' }, model: prefix,
        }, 201);
        const bo = randomUUID(), line = randomUUID(), today = indiaDate(new Date());
        const draft = await save(session.access_token, project, bo, {
            name: 'Fixture BO', version: 0, reason: 'Fixture preparation',
            lines: [{ id: line, item_id: item.id, quantity: '2.500', required_date: today, reference: '', notes: '' }],
        });
        const completed = await change(session.access_token, project, bo, 'complete', { version: draft.version, reason: 'Fixture completion' });
        const vendorIds = [randomUUID(), randomUUID(), randomUUID()];
        for (const [index, id] of vendorIds.entries()) {
            const code = prefix + 'V' + index;
            await sql.query("INSERT INTO suppliers(id,code,name,data,is_active) VALUES($1,$2,$2,$3,true)", [
                id, code, { registration_reference: 'QA registration', contact: 'QA contact', location: 'QA location' },
            ]);
        }
        const base = '/projects/' + project;
        const indent = base + '/purchase-indents/by-type';
        const dispatch = indent + '/dispatch';
        const quotes = base + '/purchase-bo/' + bo + '/group-quotations';
        const settingsPath = '/purchase-fms/indent-settings';
        const patchSettings = (terms: string, version: number, authorization = headers.Authorization) => handlePurchasing(new Request(root + settingsPath, {
            method: 'PATCH', headers: { ...headers, Authorization: authorization }, body: JSON.stringify({ terms, version }),
        }));
        const settings = await json(handlePurchasing, settingsPath);
        const updatedSettings = await patchSettings('First common clause\r\n\r\nSecond common clause', settings.version);
        assert.equal(updatedSettings.status, 200);
        assert.equal((await updatedSettings.json()).terms, 'First common clause\n\nSecond common clause');
        assert.equal((await patchSettings('Stale changes', settings.version)).status, 409);
        const reader = randomUUID(), role = randomUUID(), readerName = 'qa' + reader.replaceAll('-', '').slice(0, 16);
        await sql.query(`INSERT INTO auth.users(id,username,email,password_hash,is_active,is_superuser)
            SELECT $1,$2,$3,password_hash,true,false FROM auth.users WHERE id=$4`, [reader, readerName, readerName + '@fixture.invalid', actor]);
        await sql.query("INSERT INTO auth.roles(id,name,description,is_active) VALUES($1,$2,'Purchase Indent reader fixture',true)", [role, readerName]);
        await sql.query('INSERT INTO auth.user_roles(user_id,role_id) VALUES($1,$2)', [reader, role]);
        await sql.query(`INSERT INTO auth.role_permissions(role_id,permission_id)
            SELECT $1,id FROM auth.permissions WHERE code=ANY($2::text[])`, [role, purchaseIndentReadPermissions]);
        const readerAuthorization = 'Bearer ' + (await login(readerName, process.env.VTPL_BOOTSTRAP_SUPERADMIN_PASSWORD!)).access_token;
        const readOnly = await handlePurchasing(new Request(root + settingsPath, { headers: { Authorization: readerAuthorization } }));
        assert.equal(readOnly.status, 200);
        assert.equal((await readOnly.json()).can_write, false);
        assert.equal((await patchSettings('Restricted edit', settings.version + 1, readerAuthorization)).status, 403);
        await sql.query('UPDATE auth.users SET is_active=false WHERE id=$1', [reader]);
        await json(handlePurchasing, base + '/purchase-indents/project-vendors', {
            version: 0, itemSets: [{ category: category.code, itemIds: [line], vendorIds }],
        });
        const preview = await json(handlePurchasing, indent + '?defaults=1');
        const content = readIndentContent(undefined, preview.default_terms);
        assert.deepEqual(content.conditions, [[{ text: 'First common clause' }], [], [{ text: 'Second common clause' }]]);
        content.conditions[0] = [{ text: 'Edited on this indent', bold: true }];
        const legacyGroup = randomUUID(), boPath = base + '/purchase-bo/' + bo;
        const legacy = await json(handlePurchasing, boPath + '/indent-groups', {
            action: 'create', version: 0, bo_version: completed.version, reason: 'Fixture legacy group',
            groups: [{ id: legacyGroup, name: 'Legacy scope', line_ids: [line], vendor_ids: vendorIds }],
        });
        const legacyDocs = boPath + '/indent-documents';
        const generated = await json(handlePurchasing, legacyDocs, {
            action: 'generate', group_id: legacyGroup, vendor_id: vendorIds[0],
            group_version: legacy.record.version, bo_version: completed.version,
        });
        const older = generated.documents[0];
        await json(handlePurchasing, legacyDocs, {
            action: 'send', document_id: older.id, version: older.version, sent_date: today,
            channel: 'Email', dispatch_reference: 'Earlier fixture dispatch',
        });
        assert.equal((await json(handlePurchasing, indent)).reissue_required, true);
        const finalise = { category: category.code, version: 0, content };
        await json(handlePurchasing, indent, finalise, 409);
        await json(handlePurchasing, indent, { ...finalise, reissue: true });
        const historical = (await json(handlePurchasing, legacyDocs)).documents.find((row: { id: string }) => row.id === older.id);
        assert.equal(historical.data.sent_date, today);
        assert.equal(historical.data.is_current, false);
        await json(handlePurchasing, indent, { category: category.code, version: 1, content }, 409);
        const list = await json(handlePurchasing, dispatch);
        assert.equal(list.dispatches.length, 3);
        assert.equal(list.dispatch_complete, false);
        const [first] = list.dispatches;
        assert.equal((await patchSettings('Terms for future indents', settings.version + 1)).status, 200);
        const snapshot = await sql.query("SELECT data->'type_indent'->>'content' AS content FROM purchase_indent_documents WHERE id=$1", [first.id]);
        assert.deepEqual(readIndentContent(snapshot.rows[0].content), content);
        const pdf = await request(handlePurchasing, indent + '/pdf?document=' + first.id);
        assert.equal(pdf.status, 200);
        const bytes = Buffer.from(await pdf.arrayBuffer());
        assert.equal(bytes.subarray(0, 5).toString(), '%PDF-');
        if (process.env.EPCERP_INDENT_TEST_PDF) await writeFile(process.env.EPCERP_INDENT_TEST_PDF, bytes);

        const quotation = { version: 0, reason: 'Fixture prices', quote: {
            document_id: first.id, reference: 'Fixture quotation', document_not_provided: true,
            no_document_reason: 'Fixture prices provided manually', received_date: today, valid_until: today,
            currency: 'INR', freight: '0', other_charges: '0', delivery_days: 14,
            delivery_terms: 'Ex works', payment_terms: 'Fixture terms',
            lines: [{ line_id: line, unit_price: '12', discount_pct: '0', tax_pct: '12.5', compliant: true, warranty_months: 12 }],
        } };
        await json(handlePurchasing, quotes, quotation, 422);
        for (const [index, row] of list.dispatches.entries()) {
            const result = await json(handlePurchasing, dispatch, {
                document_id: row.id, version: row.version, sent_date: today, channel: 'Email', dispatch_reference: 'Fixture dispatch',
            });
            assert.equal(result.dispatch_complete, index === 2);
        }
        assert.equal((await json(handlePurchasing, quotes)).dispatch_complete, true);
        const savedQuote = (await json(handlePurchasing, quotes, quotation)).record.quotes[0];
        assert.equal(savedQuote.lines[0].unit_price, '12.00');
        assert.equal(savedQuote.lines[0].tax_pct, '12.50');
        assert.equal(savedQuote.calculation.total, '33.75');
        for (const tax_pct of ['', undefined]) {
            const noTax = normalizeMoney(input({ ...quotation, quote: {
                ...quotation.quote, lines: [{ ...quotation.quote.lines[0], tax_pct }],
            } }).quote);
            assert.equal(noTax.lines[0].tax_pct, '0.00');
            assert.equal(calculate(noTax, { ...older, id: first.id, data: { ...older.data, sent_date: today } }, today).total, '30.00');
        }
        const lumpSum = { ...quotation.quote, amount_mode: 'total_only', total_amount: '25.00',
            lines: [{ ...quotation.quote.lines[0], unit_price: null }] };
        await json(handlePurchasing, quotes, { ...quotation, version: 1, quote: {
            ...lumpSum, lines: [{ ...lumpSum.lines[0], warranty_months: null }],
        } }, 422);
        const secondLine = randomUUID();
        const synthetic = { ...older, data: { ...older.data, sent_date: today,
            lines: [...older.data.lines, { ...older.data.lines[0], id: secondLine }] } };
        const allocations = (other: string) => normalizeMoney(input({ ...quotation, quote: {
            ...lumpSum, lines: [{ ...lumpSum.lines[0], line_total: '10.00' },
                { ...lumpSum.lines[0], line_id: secondLine, line_total: other, warranty_months: 24 }],
        } }).quote);
        assert.throws(() => calculate(allocations('14.99'), synthetic, today), /add up/);
        const calculated = calculate(allocations('15.00'), synthetic, today);
        assert.deepEqual(calculated.lines.map(item => [item.warranty_months, item.landed]), [[12, '10.00'], [24, '15.00']]);
        let quoteVersion = 1;
        for (const row of list.dispatches) {
            const result = await json(handlePurchasing, quotes, {
                ...quotation, version: quoteVersion++, quote: { ...lumpSum, document_id: row.id },
            });
            assert.equal(result.record.quotes.find((entry: { document_id: string }) => entry.document_id === row.id)
                .calculation.lines[0].warranty_months, 12);
        }
        const last = list.dispatches.at(-1)!;
        const incomplete = await json(handlePurchasing, quotes, {
            ...quotation, version: quoteVersion++, quote: { ...lumpSum, document_id: last.id,
                lines: [{ ...lumpSum.lines[0], compliant: false }] },
        });
        assert.equal(incomplete.ready_to_freeze, false);
        assert.match(incomplete.freeze_blockers[0].exclusions.join(' '), /Technical compliance/);
        await json(handlePurchasing, quotes + '/freeze', { version: quoteVersion }, 422);
        const corrected = await json(handlePurchasing, quotes, {
            ...quotation, version: quoteVersion++, quote: { ...lumpSum, document_id: last.id },
        });
        assert.equal(corrected.ready_to_freeze, true);
        await json(handlePurchasing, quotes + '/freeze', { version: quoteVersion });
        assert.equal((await sql.query('SELECT count(*) FROM auth.users WHERE is_active')).rows[0].count, '1');
        const approval = await json(handlePurchasing, boPath + '/quotation-approvals/submit', {
            version: 0, reason: 'Fixture Finance handoff',
            proposals: [{ quote_key: first.id + ':2', best_price: true, preferred: true,
                best_price_comment: 'Lowest eligible amount', preferred_comment: 'Confirmed item warranty' }],
        });
        assert.equal(approval.attempts[0].effective_state, 'pending_accounts');
        assert.equal(approval.attempts[0].lines[0].months, 12);
        assert.equal(approval.attempts[0].lines[0].quoted, '25.00');
        const notices = await sql.query("SELECT title FROM communication_notices WHERE recipient_id=$1 AND project_id=$2 AND notice_kind='quotation'", [actor, project]);
        assert.match(notices.rows[0]?.title, /Quotation shortlist submitted/);
        assert.equal(approval.attempts[0].submitted_by_id, actor);
        const queued = await json(handlePurchasing, '/quotation-approvals');
        assert.ok(queued.rows.some((row: { attempt_id: string }) => row.attempt_id === approval.attempts[0].id));

        const reviewPath = boPath + '/quotation-approvals/review';
        const decision = {
            version: approval.version, attempt_id: approval.attempts[0].id,
            selected_quote_key: first.id + ':2', reason: 'Fixture Finance approval',
            decisions: [{ line_id: line, decision: 'accept', comment: '' }],
        };
        await json(handlePurchasing, reviewPath, decision, 422);
        await sql.query("UPDATE projects SET contract_value=1000 WHERE id=$1", [project]);
        await sql.query(
            'INSERT INTO organisation_director_designation(id,user_id,version) VALUES($1,$2,1)',
            [randomUUID(), actor],
        );
        const head = randomUUID(), budgetPath = base + '/budget';
        const budget = await json(handleBudget, budgetPath, {
            action: 'save', version: 0, reason: 'Fixture budget',
            data: {
                total: '100', currency: 'INR', owner_id: actor, notes: '',
                heads: [{ id: head, parent_id: null, name: 'Purchase', kind: 'purchase', amount: '100', owner_id: actor, is_active: true }],
                allocations: [{ id: randomUUID(), bo_id: bo, line_id: line, head_id: head, amount: '100', owner_id: actor, is_active: true }],
            },
        });
        await json(handleBudget, budgetPath, { action: 'approve', version: budget.record.version, reason: 'Fixture budget approval' });
        const purchaseManager = randomUUID(), purchaseRole = randomUUID();
        await sql.query(`INSERT INTO auth.users(id,username,email,password_hash,is_active,is_superuser)
            SELECT $1,$2,$3,password_hash,true,false FROM auth.users WHERE id=$4`,
        [purchaseManager, 'qa' + purchaseManager.replaceAll('-', ''), purchaseManager + '@fixture.invalid', actor]);
        await sql.query("INSERT INTO auth.roles(id,name,description,is_active) VALUES($1,$2,'Purchasing notice fixture',true)",
            [purchaseRole, 'Purchase QA ' + purchaseRole]);
        await sql.query('INSERT INTO auth.user_roles(user_id,role_id) VALUES($1,$2)', [purchaseManager, purchaseRole]);
        await sql.query(`INSERT INTO auth.role_permissions(role_id,permission_id)
            SELECT $1,id FROM auth.permissions WHERE code = ANY($2::text[])`,
        [purchaseRole, ['communication.inbox.read', 'projects.purchase_workflow.view', 'projects.purchase_workflow.read',
            'projects.group_comparisons.view', 'projects.group_comparisons.read']]);
        await sql.query(`INSERT INTO purchase_fms_workspaces(project_id,purchase_manager_id,created_by_id,updated_by_id)
            VALUES($1,$2,$3,$3) ON CONFLICT(project_id) DO UPDATE SET purchase_manager_id=EXCLUDED.purchase_manager_id,version=purchase_fms_workspaces.version+1`,
        [project, purchaseManager, actor]);
        const reviewed = await json(handlePurchasing, reviewPath, decision);
        const purchaseNotices = (await sql.query(`SELECT recipient_id,title,link FROM communication_notices
            WHERE project_id=$1 AND notice_kind='quotation' AND decision_action='accounts_decision'`, [project])).rows;
        assert.deepEqual(new Set(purchaseNotices.map(notice => notice.recipient_id)), new Set([actor,purchaseManager]));
        assert.equal(purchaseNotices.length, 2);
        assert.ok(purchaseNotices.every(notice => notice.title.startsWith('Finance approved quotation') &&
            notice.link.includes('step=PUR-04') && notice.link.includes('bo=' + bo)));
        const tasks = (await sql.query('SELECT kind,state FROM purchase_quotation_work_tasks WHERE attempt_id=$1',
            [reviewed.attempts[0].id])).rows;
        assert.ok(tasks.some(task => task.kind === 'finance'));
        assert.ok(tasks.some(task => task.kind === 'executive'));
        assert.ok(tasks.every(task => task.state === 'completed'));
        const completedQueue = await json(handlePurchasing, '/quotation-approvals');
        assert.equal(completedQueue.rows.find((row: { attempt_id: string }) => row.attempt_id === reviewed.attempts[0].id)?.state, 'approved');

        assert.equal(reviewed.attempts[0].effective_state, 'approved');
        assert.equal(reviewed.attempts[0].reviewed_by_id, actor);
        const decisionId = reviewed.attempts[0].decision_id;
        assert.deepEqual((await sql.query(
            'SELECT submitted_by_id, created_by_id FROM finance_quotation_decisions WHERE id=$1', [decisionId],
        )).rows, [{ submitted_by_id: actor, created_by_id: actor }]);
        assert.equal((await sql.query(
            'SELECT count(*) FROM communication_notices WHERE decision_id=$1 AND recipient_id=$2 AND notice_kind=$3',
            [decisionId, actor, 'director'],
        )).rows[0].count, '1');

        const nonAdmin = randomUUID();
        await sql.query(`INSERT INTO auth.users(id,username,email,password_hash,is_active,is_superuser)
            SELECT $1,$2,$3,password_hash,true,false FROM auth.users WHERE id=$4`,
            [nonAdmin, 'qa' + nonAdmin.replaceAll('-', ''), nonAdmin + '@fixture.invalid', actor]);
        await assert.rejects(sql.query(`
            INSERT INTO finance_quotation_decisions (
                id,project_id,bo_id,attempt_id,source_version,submitted_by_id,outcome,amount,currency,
                source_fingerprint,reason,is_active,created_at,updated_at,created_by_id,updated_by_id
            )
            SELECT $1,project_id,bo_id,$2,source_version,$3,outcome,amount,currency,
                   source_fingerprint,reason,is_active,created_at,updated_at,$3,$3
            FROM finance_quotation_decisions WHERE id=$4
        `, [randomUUID(), randomUUID(), nonAdmin, decisionId]), {
            code: '23514', message: 'Only the authenticated Superadmin can review their own quotation',
        });

        await sql.query('INSERT INTO auth.user_roles(user_id,role_id) VALUES($1,$2)', [nonAdmin, role]);
        await sql.query(
            'INSERT INTO auth.role_permissions(role_id,permission_id) SELECT $1,id FROM auth.permissions WHERE code=$2',
            [role, 'projects.purchase_workflow.resolve'],
        );
        const handoff = await json(handlePurchasing, base + '/purchase-awards', {
            attempt_id: reviewed.attempts[0].id, doer_id: actor, resolver_id: nonAdmin,
            planned_date: today, reason: 'Fixture award from existing Finance approval',
        });
        assert.equal(handoff.Packages.length, 1);
        const packageId = handoff.Packages[0].id;
        const sourcingPath = base + '/purchase-workflow/' + packageId + '/sourcing';
        const sourcing = await json(handlePurchasing, sourcingPath);
        assert.equal(sourcing.case.proposed_by_id, actor);
        assert.equal(sourcing.case.approved_by_id, actor);
        const loi = await json(handlePurchasing, sourcingPath, {
            version: sourcing.case.version, action: 'release', sent_date: today, channel: 'manual',
            dispatch_reference: 'Fixture LOI', reason: 'Fixture record of LOI dispatch',
        });
        assert.equal(loi.case.state, 'released');
        const released = await transaction(db => currentReleasedFact(db, project, packageId));
        assert.match(released!.loi_reference, /^LOI-/);


    } finally {
        await sql.end();
    }
});
