import type { DB } from '../../db';
import { timeSQL, timestamp } from '../../inbox/repository';
import type { Case } from '../technical/types';

export async function technicalKitRecordedAt(db: DB, record: Case) {
    const documents = record.documents.filter(doc => doc.is_active && doc.required)
        .map(({id, file_id}) => ({id, file_id, status: 'received', is_active: true}));
    const result = await db.query<{at: string | null}>(`
        SELECT ${timeSQL('max(created_at)')} AS at
        FROM purchase_technical_events
        WHERE subject_id=$1 AND after_snapshot->>'revision'=$2
          AND after_snapshot->'documents' @> $3::jsonb
          AND (before_snapshot->>'revision' IS DISTINCT FROM $2
            OR NOT coalesce(before_snapshot->'documents' @> $3::jsonb, false))
    `, [record.id, String(record.revision), JSON.stringify(documents)]);
    return timestamp(result.rows[0].at);
}
