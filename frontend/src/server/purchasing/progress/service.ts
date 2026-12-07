import 'server-only';
import { transaction } from '../../db';
import { requireAnyPermission } from '../../auth/access';
import { scoped } from '../sourcing/context';
import { uuid, PurchaseError } from '../core/validation';
import { source } from './source';
import { purchaseDelays } from './delays';
import { build } from './policy';
export async function report(token: string, p: string) { return transaction(async (db) => { const a = await requireAnyPermission(db, token, ['projects.purchase_progress.view'], 'business'); p = uuid(p); if (!a.allows('projects.purchase_progress.read') || !await scoped(db, a, p, 'projects.purchase_progress.read', false))
    throw new PurchaseError(403, 'Current purchase progress permission and project scope required'); const progress = (await source(db, p)).source;
    const at = new Date();
    const delays = purchaseDelays(progress, at);
    return { ...build(progress, at, delays.dispatch_comparisons), dispatch_delayed: delays.dispatch_delayed }; }); }
