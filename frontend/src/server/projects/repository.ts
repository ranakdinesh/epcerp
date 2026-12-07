import 'server-only';
import { randomUUID } from 'node:crypto';
import type { DB } from '../db';
import { timeSQL, timestamp } from '../inbox/repository';
import { blankCalculation, captureFields, ProjectError, type Capture } from './validation';
export type Project = Capture & {id:string;project_number:string;name:string;client_id:string;project_manager_id:string;version:number;is_active:boolean;lifecycle_status:string;created_at:string;updated_at:string;created_by_id:string|null;updated_by_id:string|null;procurement_executive_id:string|null;net_running_days:number|null};
const dates=['planned_start_date','planned_completion_date','loa_date','loi_date','po_date','actual_start_date','site_handover_date','actual_end_date'];
const numbers=['contract_value','planned_duration_days','safety_buffer_percent','safety_buffer_days'];
export const exact = [...dates,...numbers].map(k=>`COALESCE(${k}::text,'') AS ${k}`).concat([`${timeSQL('created_at')} AS created_at`,`${timeSQL('updated_at')} AS updated_at`]).join(',');
export function view(r: Record<string,unknown>): Project {
    const c=Object.fromEntries(captureFields.filter(k=>k!=='purchase_enabled').map(k=>[k,String(r[k]??'')])) as unknown as Capture;
    const calc={...blankCalculation(),...(r.schedule_calculation as object??{})};
    return {...c,purchase_enabled:r.purchase_enabled===true,operations_manager_id:String(r.operations_manager_id??''),schedule_calculation:calc,net_running_days:calc.completion_days,
        id:String(r.id),project_number:String(r.project_number),name:String(r.name),client_id:String(r.client_id),project_manager_id:String(r.project_manager_id),version:Number(r.version),is_active:r.is_active===true,lifecycle_status:String(r.lifecycle_status),created_at:timestamp(r.created_at as string)!,updated_at:timestamp(r.updated_at as string)!,created_by_id:r.created_by_id as string|null,updated_by_id:r.updated_by_id as string|null,procurement_executive_id:null};
}
export async function get(db: DB,id:string,lock=false) { const r=(await db.query(`SELECT p.*,${exact} FROM projects p WHERE id=$1${lock?' FOR UPDATE':''}`,[id])).rows[0];if(!r)throw new ProjectError(404,'project not found');return view(r); }
export async function owner(db:DB,p:Project){const r=(await db.query('SELECT purchase_manager_id FROM purchase_fms_workspaces WHERE project_id=$1 AND is_active',[p.id])).rows[0];return {...p,procurement_executive_id:r?.purchase_manager_id??null};}
export async function journal(db:DB,event:string,p:Project,action:string,actor:string){
    await db.query(`INSERT INTO business_events(id,source_module,entity_type,entity_id,entity_version,delivery_count,action,actor_id,actor_kind,correlation_id,scope_kind,scope_id,visibility,occurred_at)VALUES($1,'projects','project',$2,$3,0,$4,$5,'user',$1,'project',$2,'restricted',$6)`,[event,p.id,p.version,action,actor,p.updated_at]);
}
export async function assignment(db:DB,p:Project,previous:string|null,reason:string,actor:string){const event=randomUUID();await db.query('INSERT INTO project_manager_history(id,project_id,previous_manager_id,project_manager_id,project_version,reason,created_at,created_by_id)VALUES($1,$2,$3,$4,$5,$6,$7,$8)',[event,p.id,previous,p.project_manager_id,p.version,reason,previous?p.updated_at:p.created_at,actor]);await journal(db,event,p,previous?'manager_reassigned':'created',actor);}
// Go's domain.Project (embedded Capture) is the persisted metadata-history format.
const captureNames:Record<string,string>={purchase_enabled:'PurchaseEnabled',actual_end_date:'ActualEndDate',short_name:'ShortName',project_type:'ProjectType',site_name:'SiteName',site_state:'SiteState',site_city:'SiteCity',scope_summary:'ScopeSummary',operations_manager_id:'OperationsManagerID',contract_value:'ContractValue',currency:'Currency',loi_number:'LOINumber',po_number:'PONumber',schedule_start_basis:'ScheduleStartBasis',planned_start_date:'PlannedStartDate',planned_completion_date:'PlannedCompletionDate',loa_date:'LOADate',loi_date:'LOIDate',po_date:'PODate',actual_start_date:'ActualStartDate',site_handover_date:'SiteHandoverDate',planned_duration_days:'PlannedDurationDays',safety_buffer_percent:'SafetyBufferPercent',safety_buffer_days:'SafetyBufferDays',remarks:'Remarks'};
export function snapshot(p:Project,nameKey:string){return {ProcurementExecutiveID:'',...Object.fromEntries(Object.entries(captureNames).map(([k,v])=>[v,p[k as keyof Project]])),Calculation:p.schedule_calculation,ID:p.id,Number:p.project_number,Name:p.name,NameKey:nameKey,ClientID:p.client_id,ManagerID:p.project_manager_id,Version:p.version,Active:p.is_active,Lifecycle:p.lifecycle_status,CreatedAt:p.created_at,UpdatedAt:p.updated_at,CreatedBy:p.created_by_id??'',UpdatedBy:p.updated_by_id??''};}
export function fromSnapshot(r:Record<string,unknown>){return view({...Object.fromEntries(Object.entries(captureNames).map(([k,v])=>[k,r[v]])),schedule_calculation:r.Calculation,id:r.ID,project_number:r.Number,name:r.Name,client_id:r.ClientID,project_manager_id:r.ManagerID,version:r.Version,is_active:r.Active,lifecycle_status:r.Lifecycle,created_at:r.CreatedAt,updated_at:r.UpdatedAt,created_by_id:r.CreatedBy||null,updated_by_id:r.UpdatedBy||null});}
export async function recordMetadataChange(db: DB, before: Project, after: Project, nameKey: (name: string) => string, reason: string, actor: string) {
    const event = randomUUID();
    await db.query(
        'INSERT INTO project_metadata_changes(id,project_id,project_version,reason,before_snapshot,after_snapshot,created_by_id) VALUES($1,$2,$3,$4,$5,$6,$7)',
        [event, after.id, after.version, reason, snapshot(before, nameKey(before.name)), snapshot(after, nameKey(after.name)), actor]
    );
    await journal(db, event, after, 'metadata_updated', actor);
}
const textFields=['short_name','project_type','site_name','site_state','site_city','scope_summary','currency','loi_number','po_number','schedule_start_basis','remarks'] as const;
export function captureColumns(c:Capture){return [...textFields.map(k=>({key:k,value:c[k],cast:'text'})),{key:'operations_manager_id',value:c.operations_manager_id||null,cast:'uuid'},...dates.map(k=>({key:k,value:c[k as keyof Capture]||null,cast:'date'})),...numbers.map(k=>({key:k,value:c[k as keyof Capture]||null,cast:k.includes('percent')||k==='contract_value'?'numeric':'integer'})),{key:'schedule_calculation',value:c.schedule_calculation,cast:'jsonb'},{key:'purchase_enabled',value:c.purchase_enabled,cast:'boolean'}];}

export async function insert(db: DB, input: { name: string; nameKey: string; client: string; manager: string; actor: string; capture: Capture; reason: string }) {
    const id = randomUUID(), columns = captureColumns(input.capture);
    const values = [id, input.name, input.nameKey, input.client, input.manager, input.actor, ...columns.map(column => column.value)];
    await db.query(
        `WITH number AS (SELECT nextval('project_number_sequence') AS value)
         INSERT INTO projects(id,project_number,name,normalized_name,client_id,project_manager_id,created_by_id,updated_by_id,is_active,${columns.map(column => column.key).join(',')})
         SELECT $1,'PRJ-'||CASE WHEN value<1000000 THEN lpad(value::text,6,'0') ELSE value::text END,$2,$3,$4,$5,$6,$6,true,${columns.map((column,i) => '$'+(i+7)+'::'+column.cast).join(',')} FROM number`,
        values
    );
    const project = await get(db, id);
    await assignment(db, project, null, input.reason, input.actor);
    return project;
}
