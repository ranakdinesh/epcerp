import 'server-only';
import { randomUUID } from 'node:crypto';
import { transaction, type DB } from '../../db';
import type { Actor } from '../core/access';
import { id } from '../approvals/validation';
import { now } from '../core/time';
import { object, string, version, invalid } from '../core/validation';
import * as context from './context';
import * as repo from './repository';
import type { Package, Assignment, Command } from './types';
import { guard, forbidden, missing, stale, duplicate, workGuard, text, assign as applyAssignments, command as applyCommand } from './policy';
import { definitions } from './catalogue';
const assigned = (s: Package['steps'][number], actor: string) => [s.doer_id, s.resolver_id, s.blocked_resolver_id].includes(actor);
export async function workspaceBound(db: DB, a: Actor, p: string, id: string) { const caps = await context.actions(db, a, p), r = await repo.get(db, p, id); if (!r?.is_active)
    throw missing(); const taskOnly = !caps.read; if (taskOnly && (!r.steps.some(s => s.number !== 18 && assigned(s, a.id)) || !caps.execute && !caps.resolve))
    throw forbidden(); const source = await context.source(db, p, r.indent_id, r.demand_id), record = structuredClone(r);
    record.steps = record.steps.filter(s => s.number !== 18 && (!taskOnly || assigned(s, a.id))); const actions: Record<number, string[]> = {}; for (const s of record.steps)
    actions[s.number] = ['save', 'start', 'block', 'resolve'].filter(action => { try {
        workGuard(a.id, caps, s, action);
        guard(source);
        return true;
    }
    catch {
        return false;
    } }); return { package: record, source, members: !taskOnly && caps.write ? await context.members(db) : [], actions, can_assign: caps.write && !taskOnly, task_only: taskOnly, history: taskOnly ? [] : await repo.history(db, p, id) }; }
export async function workspace(token: string, p: string, record: string) { return transaction(async (db) => { const a = await context.actor(db, token); id(p); id(record); return workspaceBound(db, a, p, record); }); }
export async function listing(token: string, p: string, raw: repo.Filter = {}) { return transaction(async (db) => { const a = await context.actor(db, token); id(p); const caps = await context.actions(db, a, p); if (!caps.read)
    throw forbidden(); const f = repo.filter(raw), page = await repo.page(db, p, f); return { total: page.total, page: f.page, page_size: f.size, packages: page.rows, candidates: caps.write ? await context.candidates(db, p) : [], members: caps.write ? await context.members(db) : [], can_create: caps.write, actor_id: a.id }; }); }
async function persist(db: DB, a: Actor, r: Package, before: Package | null, action: string, reason: string) { const saved = await repo.save(db, r, a.id); await repo.event(db, before, saved, action, reason, a.id, now()); return workspaceBound(db, a, saved.project_id, saved.id); }
export async function create(token: string, p: string, raw: Record<string, unknown>) { return transaction(async (db) => { const a = await context.actor(db, token); id(p); const c = object(raw, ['indent_id', 'demand_id', 'reason']), indent = id(c.indent_id), demand = id(c.demand_id), reason = text('reason', string(c.reason, 'reason', ''), 2000), caps = await context.actions(db, a, p); if (!caps.read || !caps.write)
    throw forbidden(); const source = await context.source(db, p, indent, demand); guard(source); if (await repo.exists(db, p, indent, demand))
    throw duplicate(); const at = now(), record = randomUUID(), steps = definitions().map(s => ({ ...s, state: s.number <= 2 ? 'source_linked' : s.state, updated_at: at, updated_by_id: a.id })), r: Package = { id: record, project_id: p, indent_id: indent, demand_id: demand, code: 'PF-' + record, description: source.description, source_snapshot: source, version: 1, is_active: true, created_at: at, updated_at: at, created_by_id: a.id, updated_by_id: a.id, steps }; return persist(db, a, r, null, 'create', reason); }); }
export async function assign(token: string, p: string, record: string, raw: Record<string, unknown>) { return transaction(async (db) => { const a = await context.actor(db, token); id(p); id(record); const c = object(raw, ['version', 'rows', 'reason']), reason = text('reason', string(c.reason, 'reason', ''), 2000), expected = version(c.version); if (expected < 1)
    invalid('version', 'Use the saved package version'); const caps = await context.actions(db, a, p); if (!caps.read || !caps.write)
    throw forbidden(); const r = await repo.get(db, p, record); if (!r?.is_active)
    throw missing(); if (r.version !== expected)
    throw stale(); guard(await context.source(db, p, r.indent_id, r.demand_id)); if (!Array.isArray(c.rows))
    invalid('rows', 'Assign1–18 preparation steps'); const rows: Assignment[] = c.rows.map(value => { const row = object(value, ['number', 'team', 'doer_id', 'resolver_id', 'planned_date', 'planned_time']); if (!Number.isInteger(row.number))
    invalid('rows', 'Use unique preparation steps3–20'); return { number: Number(row.number), team: string(row.team, 'team', ''), doer_id: string(row.doer_id, 'doer_id', ''), resolver_id: string(row.resolver_id, 'resolver_id', ''), planned_date: string(row.planned_date, 'planned_date', ''), ...(row.planned_time === undefined ? {} : { planned_time: string(row.planned_time, 'planned_time', '') }) }; }); const updated = applyAssignments(r, rows, await context.members(db), a.id, now()); updated.version++; return persist(db, a, updated, r, 'assign', reason); }); }
export async function command(token: string, p: string, record: string, number: number, raw: Record<string, unknown>) { return transaction(async (db) => { const a = await context.actor(db, token); id(p); id(record); const c = object(raw, ['version', 'action', 'notes', 'reason', 'resolution_due']), reason = text('reason', string(c.reason, 'reason', ''), 2000), expected = version(c.version); if (expected < 1)
    invalid('version', 'Use the saved package version'); const caps = await context.actions(db, a, p), r = await repo.get(db, p, record); if (!r?.is_active)
    throw missing(); if (r.version !== expected)
    throw stale(); const input: Command = { version: expected, reason, action: string(c.action, 'action', ''), notes: string(c.notes, 'notes', ''), resolution_due: c.resolution_due == null ? null : string(c.resolution_due, 'resolution_due', '') }; if (r.steps.length !== 20)
    invalid('package', 'Invalid package step catalogue'); if (!Number.isInteger(number) || number < 1 || number > 20)
    invalid('step', 'Unknown purchase step'); workGuard(a.id, caps, r.steps[number - 1], input.action); guard(await context.source(db, p, r.indent_id, r.demand_id)); const updated = applyCommand(r, number, input, a.id, caps, now()); updated.version++; return persist(db, a, updated, r, input.action, reason); }); }
