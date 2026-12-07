import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { initializeAuth } from '../../src/server/auth/bootstrap';
import { createRole } from '../../src/server/auth/administration';
import { login } from '../../src/server/auth/sessions';
import { pool } from '../../src/server/db';
import { handleProjects } from '../../src/server/projects/http';
import { handlePurchasing } from '../../src/server/purchasing/http';
import { buildPurchaseSchedule } from '../../src/server/purchasing/schedule/plan';
import { project as createProject } from '../server-inbox/fixtures';

test('purchase schedule uses exact, consecutive allocations and active checkpoints', () => {
    for (const [end, days, first] of [
        ['2027-01-29', 60, 1.5],
        ['2027-05-29', 180, 4.5],
        ['2027-11-25', 360, 9],
        ['2026-12-01', 1, 0.025],
    ] as const) {
        const plan = buildPurchaseSchedule('2026-12-01', end)!;
        assert.equal(plan.committed_days, days);
        assert.equal(plan.allocated_percent, 61);
        assert.equal(plan.allocated_days, days * 61 / 100);
        assert.equal(plan.steps[0].allocated_days, first);
        assert.equal(plan.steps[0].planned_start, '2026-12-01T00:00:00.000+05:30');
        assert.equal(plan.steps.at(-1)?.planned_finish, plan.planned_purchase_finish);
        assert.equal(plan.steps.length, 22);
        assert.ok(!plan.steps.some(step => step.code === 'PUR-18'));
        assert.deepEqual(plan.steps.filter(step => step.allocated_days === null).map(step => step.code),
            ['PUR-VENDORS', 'PUR-PO-CLIENT', 'PUR-CLEARANCE-MAIL']);
        for (let i = 1; i < plan.steps.length; i++) {
            assert.equal(plan.steps[i].planned_start, plan.steps[i - 1].planned_finish);
        }
    }
    assert.equal(buildPurchaseSchedule('2026-12-01', '2027-01-29')!.steps[0].planned_finish, '2026-12-02T12:00:00.000+05:30');
    assert.equal(buildPurchaseSchedule('2026-12-01', '2026-12-01')!.steps[0].planned_finish, '2026-12-01T00:36:00.000+05:30');
    assert.equal(buildPurchaseSchedule('2028-02-28', '2028-03-01')!.committed_days, 3);
    assert.equal(buildPurchaseSchedule('2028-03-01', '2028-02-28'), null);
    assert.equal(buildPurchaseSchedule('', '2028-03-01'), null);
});

test('purchase schedule reads and saves committed project dates with scope, version checks and history', {
    skip: !process.env.EPCERP_DATABASE_URL,
}, async () => {
    assert.match(new URL(process.env.EPCERP_DATABASE_URL!).pathname, /^\/epcerp_auth_qa_purchase_/);
    await initializeAuth();
    const db = pool();
    try {
        const password = process.env.VTPL_BOOTSTRAP_SUPERADMIN_PASSWORD!;
        const admin = (await login('superadmin', password)).access_token;
        const owner = (await db.query("SELECT id FROM auth.users WHERE username='superadmin'")).rows[0].id;
        const project = await createProject(owner);
        const {client_id: client} = (await db.query("SELECT client_id FROM projects WHERE id=$1", [project])).rows[0];
        await db.query(`UPDATE projects SET purchase_enabled=true,lifecycle_status='active',loi_date='2026-11-27',
            planned_completion_date='2027-01-29' WHERE id=$1`, [project]);
        const role = await createRole(admin, {
            name: 'Schedule buyer ' + randomUUID(), description: 'Synthetic purchasing viewer',
            permission_codes: ['projects.purchase_workflow.view', 'projects.purchase_workflow.read'],
        });
        const buyerId = randomUUID();
        const username = 'qa' + buyerId.replaceAll('-', '');
        await db.query(`INSERT INTO auth.users(id,username,email,password_hash,is_active,is_superuser)
            SELECT $1,$2,$3,password_hash,true,false FROM auth.users WHERE id=$4`, [buyerId, username, username + '@fixture.invalid', owner]);
        await db.query('INSERT INTO auth.user_roles(user_id,role_id) VALUES($1,$2)', [buyerId, role.id]);
        const buyer = (await login(username, password)).access_token;
        const path = '/purchase-fms/projects/' + project + '/schedule';
        const request = async (method: string, expected: number, body?: object, token = admin, target = path) => {
            const response = await handlePurchasing(new Request('http://fixture.invalid/api/v1' + target, {
                method, headers: {Authorization: 'Bearer ' + token, 'Content-Type': 'application/json'},
                ...(body ? {body: JSON.stringify(body)} : {}),
            }));
            const result = await response.json();
            assert.equal(response.status, expected, JSON.stringify(result));
            return result;
        };
        const empty = await request('GET', 200);
        assert.equal(empty.loa_date, '');
        assert.equal(empty.schedule, null);
        assert.equal(empty.can_edit, true);
        await request('GET', 401, undefined, '');
        await request('GET', 403, undefined, buyer);
        await db.query(`INSERT INTO purchase_fms_workspaces(project_id,purchase_manager_id,version,is_active,updated_by_id)
            VALUES($1,$2,1,true,$3)`, [project, buyerId, owner]);
        assert.equal((await request('GET', 200, undefined, buyer)).can_edit, false);
        const command = {
            expected_version: empty.version, loa_date: '2026-12-01',
            planned_completion_date: '2027-01-29', reason: 'Record synthetic client LOA and committed dates',
        };
        await request('PATCH', 403, command, buyer);
        const invalidFinish = await request('PATCH', 422, {...command, planned_completion_date: '2026-11-30'});
        assert.deepEqual(invalidFinish.detail[0].loc, ['body', 'planned_completion_date']);
        const saved = await request('PATCH', 200, command);
        assert.equal(saved.schedule.committed_days, 60);
        assert.equal(saved.schedule.steps[0].allocated_days, 1.5);
        assert.equal(saved.schedule.planned_purchase_finish, '2027-01-06T14:24:00.000+05:30');
        await request('PATCH', 409, command);
        const revised = await request('PATCH', 200, {...command, expected_version: saved.version, planned_completion_date: '2027-05-29'});
        assert.equal(revised.schedule.committed_days, 180);
        assert.equal(revised.schedule.steps[0].allocated_days, 4.5);
        assert.equal((await request('GET', 200, undefined, buyer)).schedule.committed_days, 180);
        const events = (await db.query(`SELECT before_snapshot,after_snapshot FROM project_metadata_changes
            WHERE project_id=$1 ORDER BY project_version`, [project])).rows;
        assert.equal(events.length, 2);
        assert.equal(events[0].after_snapshot.LOADate, command.loa_date);
        assert.equal(events[1].after_snapshot.LOIDate, '2026-11-27');
        assert.equal(events[1].after_snapshot.PlannedCompletionDate, '2027-05-29');

        const creation = await handleProjects(new Request('http://fixture.invalid/api/v1/projects', {
            method: 'POST', headers: {Authorization: 'Bearer ' + admin, 'Content-Type': 'application/json'},
            body: JSON.stringify({
                name: 'Schedule creation ' + randomUUID(), client_id: client, project_manager_id: owner,
                project_type: 'electrical', site_state: 'Punjab', site_city: 'Amritsar', contract_value: '1000',
                schedule_start_basis: 'loa_date', loa_date: command.loa_date, planned_duration_days: '60', purchase_enabled: true,
            }),
        }));
        const created = await creation.json();
        assert.equal(creation.status, 201, JSON.stringify(created));
        const generated = await request('GET', 200, undefined, admin, '/purchase-fms/projects/' + created.id + '/schedule');
        assert.equal(generated.loa_date, command.loa_date);
        assert.equal(generated.planned_completion_date, '2027-01-29');
        assert.equal(generated.schedule.committed_days, 60);
    } finally {
        await db.end();
    }
});
