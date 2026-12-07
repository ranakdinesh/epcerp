import { randomUUID } from 'node:crypto';
import type { DB } from '../../db';
import { timeSQL, timestamp } from '../../inbox/repository';
import { journal } from '../core/journal';
import type { Order } from './types';
import { stale } from './policy';
const fields = `id,project_id,package_id,version,state,number,is_active,source_snapshot,data,created_by_id,updated_by_id,${timeSQL('created_at')} AS created_at,${timeSQL('updated_at')} AS updated_at`;
const view = (r: Order & {
    data: Order;
}): Order => { const { data, ...columns } = r; return { ...data, ...columns, number: r.number ?? '', created_at: timestamp(r.created_at)!, updated_at: timestamp(r.updated_at)!, created_by_id: r.created_by_id ?? '00000000-0000-0000-0000-000000000000', updated_by_id: r.updated_by_id ?? '00000000-0000-0000-0000-000000000000' }; };
export async function get(db: DB, p: string, id: string) { const r = (await db.query(`SELECT ${fields} FROM purchase_orders WHERE project_id=$1 AND package_id=$2 FOR UPDATE`, [p, id])).rows[0]; return r ? view(r) : null; }
export async function getByID(db: DB, id: string) { const r = (await db.query(`SELECT ${fields} FROM purchase_orders WHERE id=$1`, [id])).rows[0]; return r ? view(r) : null; }
export async function save(db: DB, o: Order) { let r; try {
    r = o.version === 1 ? await db.query(`INSERT INTO purchase_orders(id,project_id,package_id,sourcing_id,technical_id,version,state,source_snapshot,data,is_active,created_at,updated_at,created_by_id,updated_by_id)VALUES($1,$2,$3,$4,$5,1,'draft',$6,$7,true,$8,$8,$9,$9)RETURNING ${fields}`, [o.id, o.project_id, o.package_id, o.source_snapshot.sourcing_id, o.source_snapshot.technical.case_id, JSON.stringify(o.source_snapshot), JSON.stringify(o), o.created_at, o.created_by_id]) : await db.query(`UPDATE purchase_orders SET version=version+1,state=$3,number=$4,source_snapshot=$5,data=$6,updated_at=$7,updated_by_id=$8 WHERE id=$1 AND version=$2 AND state='draft' RETURNING ${fields}`, [o.id, o.version - 1, o.state, o.number || null, JSON.stringify(o.source_snapshot), JSON.stringify(o), o.updated_at, o.updated_by_id]);
}
catch (e) {
    if ((e as {
        code?: string;
    }).code === '23505')
        throw stale();
    throw e;
} if (!r.rowCount)
    throw stale(); return view(r.rows[0]); }
export async function nextNumber(db: DB, year: number) { return BigInt((await db.query('INSERT INTO purchase_order_sequences(fiscal_year,last_value)VALUES($1,1)ON CONFLICT(fiscal_year)DO UPDATE SET last_value=purchase_order_sequences.last_value+1 RETURNING last_value', [year])).rows[0].last_value); }
export async function history(db: DB, id: string) { return (await db.query(`SELECT id,subject_id AS order_id,action,reason,before_snapshot AS before,after_snapshot AS after,${timeSQL('created_at')} AS at,created_by_id AS actor_id FROM purchase_order_events WHERE subject_id=$1 ORDER BY created_at DESC,id LIMIT 200`, [id])).rows.map(r => ({ ...r, at: timestamp(r.at)! })); }
export async function event(db: DB, before: Order | null, after: Order, action: string, reason: string, actor: string) { const id = randomUUID(); await db.query('INSERT INTO purchase_order_events(id,subject_id,action,reason,before_snapshot,after_snapshot,created_at,created_by_id)VALUES($1,$2,$3,$4,$5,$6,$7,$8)', [id, after.id, action, reason, JSON.stringify(before), JSON.stringify(after), after.updated_at, actor]); await journal(db, { id, module: 'purchase_orders', type: 'purchase_order', entity: after.id, version: after.version, action, actor, project: after.project_id, at: after.updated_at }); return id; }
export async function documentEvent(db: DB, o: Order, actor: string, at: string) { const id = randomUUID(); await db.query('INSERT INTO purchase_order_document_events(id,order_id,order_version,created_at,created_by_id)VALUES($1,$2,$3,$4,$5)', [id, o.id, o.version, at, actor]); await journal(db, { id, module: 'purchase_orders', type: 'purchase_order_document_event', entity: id, version: 1, action: 'print_requested', actor, project: o.project_id, at }); }
