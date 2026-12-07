import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { initializeAuth } from '../../src/server/auth/bootstrap';
import { login } from '../../src/server/auth/sessions';
import { createRole } from '../../src/server/auth/administration';
import { pool } from '../../src/server/db';
import { handleProjects,ownsProjects } from '../../src/server/projects/http';
import { handlePurchasing } from '../../src/server/purchasing/http';
import { project as clientFixture } from '../server-inbox/fixtures';
const oracle=(Actor:string,Method:string,Path:string,Body?:unknown)=>JSON.parse(execFileSync(process.env.EPCERP_PROJECTS_ORACLE!,[],{input:JSON.stringify({Actor,Method,Path,Body})}).toString());
test('native Projects preserves Go creation, scope, schedules, handovers and audit history',{skip:!process.env.EPCERP_DATABASE_URL},async t=>{
    assert.match(new URL(process.env.EPCERP_DATABASE_URL!).pathname,/^\/epcerp_auth_qa_projects_/);await initializeAuth();const sql=pool(),password=process.env.VTPL_BOOTSTRAP_SUPERADMIN_PASSWORD!,token=(await login('superadmin',password)).access_token,actor=(await sql.query("SELECT id FROM auth.users WHERE username='superadmin'")).rows[0].id;
    const clientProject=await clientFixture(actor),client=(await sql.query('SELECT client_id FROM projects WHERE id=$1',[clientProject])).rows[0].client_id;
    const makeUser=async(permissions:string[])=>{const role=await createRole(token,{name:'ProjectQA'+randomUUID(),description:'Synthetic project grants',permission_codes:permissions}),id=randomUUID(),username='qa'+id.replaceAll('-','');await sql.query('INSERT INTO auth.users(id,username,email,password_hash,is_active,is_superuser)SELECT $1,$2,$3,password_hash,true,false FROM auth.users WHERE id=$4',[id,username,username+'@fixture.invalid',actor]);await sql.query('INSERT INTO auth.user_roles(user_id,role_id)VALUES($1,$2)',[id,role.id]);return {id,role:role.id,token:(await login(username,password)).access_token};};
    const manager=await makeUser(['projects.master.read','projects.master.write']),next=await makeUser(['projects.master.read','projects.master.write']),procurement=await makeUser(['projects.purchase_workflow.view','projects.purchase_workflow.read']),reader=await makeUser(['projects.master.read','projects.dashboard.read']);
    const raw=(method:string,path:string,value?:unknown,auth=token)=>handleProjects(new Request('http://fixture.invalid/api/v1/projects'+path,{method,headers:{Authorization:'Bearer '+auth,'Content-Type':'application/json'},...(value===undefined?{}:{body:JSON.stringify(value)})}));
    const json=async(method:string,path:string,value?:unknown,status=200,auth=token)=>{const r=await raw(method,path,value,auth),v=await r.json();assert.equal(r.status,status,JSON.stringify(v));return v;};
    const compare=async(path:string,auth=token,id=actor)=>{const v=await json('GET',path,undefined,200,auth),go=oracle(id,'GET',path);assert.equal(go.status,200,JSON.stringify(go));// The frozen Projects response predates the optional client LOA field.
        const legacy = JSON.parse(JSON.stringify(v, (key, field) => key === 'loa_date' && field === '' ? undefined : field));
        assert.deepEqual(legacy,go.body);return v;};
    const body=()=>({name:'Synthetic Project '+randomUUID(),client_id:client,project_manager_id:manager.id,procurement_executive_id:procurement.id,project_type:'electrical',site_state:'Maharashtra',site_city:'Mumbai',contract_value:'1000',currency:'INR',schedule_start_basis:'loi_date',loi_date:'2026-11-01',planned_duration_days:'30',purchase_enabled:true});
    let p:Awaited<ReturnType<typeof json>>;
    try{
        await t.test('anonymous and insufficiently privileged creation is denied',async()=>{await json('GET','',undefined,401,'');await json('POST','',body(),403,manager.token);await json('GET','/assignment-options',undefined,403,reader.token);});
        await t.test('assignment options match Go and contain only current eligible identities',async()=>{const options=await compare('/assignment-options');assert.ok(options.managers.some((r:{id:string})=>r.id===manager.id));assert.ok(!options.managers.some((r:{id:string})=>r.id===procurement.id));assert.ok(options.procurement_executives.some((r:{id:string})=>r.id===procurement.id));await sql.query('UPDATE auth.users SET is_active=false WHERE id=$1',[next.id]);assert.ok(!(await compare('/assignment-options')).managers.some((r:{id:string})=>r.id===next.id));await sql.query('UPDATE auth.users SET is_active=true WHERE id=$1',[next.id]);});
        await t.test('native creation writes Go-compatible project, assignment and initial procurement evidence atomically',async()=>{
            p=await json('POST','',body(),201);assert.match(p.project_number,/^PRJ-\d{6,}$/);assert.equal(p.procurement_executive_id,procurement.id);assert.equal(p.version,1);await compare('/'+p.id);const history=await compare('/'+p.id+'/manager-history');assert.equal(history.length,1);assert.equal(history[0].reason,'Initial project manager assignment');assert.equal((await sql.query('SELECT count(*)FROM purchase_fms_owner_history WHERE project_id=$1',[p.id])).rows[0].count,'1');assert.equal((await sql.query("SELECT count(*)FROM business_events WHERE scope_id=$1 AND action IN('created','owner_assigned')",[p.id])).rows[0].count,'2');
            const go=oracle(actor,'POST','',body());assert.equal(go.status,201,JSON.stringify(go));await compare('/'+go.body.id);
        });
        await t.test('invalid procurement or failed history insertion rolls back all project records',async()=>{
            const invalid=body();invalid.procurement_executive_id=reader.id;await json('POST','',invalid,422);assert.equal((await sql.query('SELECT count(*)FROM projects WHERE name=$1',[invalid.name])).rows[0].count,'0');
            const failed=body();await sql.query("CREATE FUNCTION qa_project_fail() RETURNS trigger LANGUAGE plpgsql AS $$BEGIN RAISE EXCEPTION 'synthetic history failure';END$$;CREATE TRIGGER qa_project_fail BEFORE INSERT ON purchase_fms_owner_history FOR EACH ROW EXECUTE FUNCTION qa_project_fail()");try{await json('POST','',failed,503);}finally{await sql.query('DROP TRIGGER qa_project_fail ON purchase_fms_owner_history;DROP FUNCTION qa_project_fail()');}assert.equal((await sql.query('SELECT count(*)FROM projects WHERE name=$1',[failed.name])).rows[0].count,'0');
        });
        await t.test('visibility respects managers, portfolio readers and live responsibility profiles',async()=>{
            await compare('',manager.token,manager.id);await json('GET','/'+p.id,undefined,403,reader.token);const profile=randomUUID();await sql.query("INSERT INTO project_responsibility_profiles(id,project_id,user_id,bundle_id,responsibility,responsibility_key,permission_codes,is_active,version)VALUES($1,$2,$3,$4,'Synthetic observer','synthetic observer',$5,true,1)",[profile,p.id,reader.id,reader.role,JSON.stringify(['projects.dashboard.read'])]);await compare('/'+p.id,reader.token,reader.id);const page=await compare('',reader.token,reader.id);assert.ok(page.items.some((r:{id:string})=>r.id===p.id));await sql.query('UPDATE project_responsibility_profiles SET is_active=false,version=version+1 WHERE id=$1',[profile]);await json('GET','/'+p.id,undefined,403,reader.token);
        });
        await t.test('literal wildcard search and bounded pagination match Go',async()=>{for(const q of ['?search=Synthetic','?search=%25_','?search=%E7%95%8C','?page=100000&page_size=100','?page_size=1'])await compare(q);for(const q of ['?page=0','?page_size=101','?search=x&search=y','?sort=name','?search='+encodeURIComponent('界'.repeat(256))])await json('GET',q,undefined,422);});
        await t.test('working calendar previews match Go, including weekends, holiday overlaps and percentage rounding',async()=>{
            await sql.query("UPDATE work_calendar_holidays SET is_active=false WHERE holiday_date='2026-11-04'");
            for(const d of ['2026-11-03','2026-11-14'])await sql.query("INSERT INTO work_calendar_holidays(id,name,holiday_date,is_active)VALUES($1,'Synthetic holiday',$2,true)ON CONFLICT(holiday_date)DO NOTHING",[randomUUID(),d]);
            const cases=[{...body(),actual_start_date:'2026-11-01',planned_completion_date:'2026-11-30',safety_buffer_percent:'10'}, {...body(),actual_start_date:'2026-11-02',planned_completion_date:'2026-11-30',safety_buffer_percent:'0.01'}, {...body(),actual_start_date:'2026-11-01',planned_completion_date:'2026-11-01',safety_buffer_percent:'100'}, {...body(),planned_start_date:'2026-11-02'},{}];
            for(const entry of cases){const {name:_,client_id:__,project_manager_id:___,procurement_executive_id:____,...c}=entry as ReturnType<typeof body>;void _;void __;void ___;void ____;const go=oracle(actor,'POST','/schedule-preview',c),r=await raw('POST','/schedule-preview',c);assert.equal(r.status,go.status,JSON.stringify(go));if(r.ok)assert.deepEqual(await r.json(),go.body);}
            const unfinished=await json('POST','/'+p.id+'/schedule-preview',{},200,manager.token);assert.equal(unfinished.completion_days,null);
        });
        await t.test('manager correction preserves ownership and writes history readable by Go',async()=>{
            const {project_manager_id:_,procurement_executive_id:__,...b}=body();void _;void __;const update={...b,name:p.name+' edited',expected_version:1,reason:'Synthetic project correction',actual_start_date:'2026-11-01',planned_completion_date:'2026-11-30',safety_buffer_percent:'10'};p=await json('PATCH','/'+p.id,update,200,manager.token);assert.equal(p.version,2);assert.equal(p.project_manager_id,manager.id);assert.equal(p.planned_duration_days,'22');assert.equal(p.safety_buffer_days,'19');await compare('/'+p.id);const history=await compare('/'+p.id+'/metadata-history');assert.equal(history.length,1);assert.equal(history[0].before.procurement_executive_id,null);assert.equal(history[0].after.procurement_executive_id,null);await json('PATCH','/'+p.id,update,409,manager.token);
            const go=oracle(actor,'PATCH','/'+p.id,{...update,expected_version:2,name:p.name+' Go'});assert.equal(go.status,200,JSON.stringify(go));p=await compare('/'+p.id);await compare('/'+p.id+'/metadata-history');assert.equal(p.version,3);
        });
        await t.test('unmigrated calendar recalculation consumes native projects and preserves schedule audit',async()=>{
            await sql.query("INSERT INTO work_calendar_holidays(id,name,holiday_date,is_active)VALUES($1,'Synthetic recalculation','2026-11-04',true)ON CONFLICT(holiday_date)DO UPDATE SET is_active=true",[randomUUID()]);
            const result=JSON.parse(execFileSync(process.env.EPCERP_PROJECTS_ORACLE!,[],{input:JSON.stringify({Actor:actor,Operation:'recalculate'})}).toString());assert.equal(result.error,undefined);assert.ok(result.count>=1);const before=p.version;p=await compare('/'+p.id);assert.equal(p.version,before+1);assert.equal(p.planned_duration_days,'21');assert.equal((await sql.query('SELECT count(*)FROM project_schedule_changes WHERE project_id=$1',[p.id])).rows[0].count,'1');
        });
        await t.test('handover is versioned and concurrent requests cannot both commit',async()=>{
            const before=p.project_manager_id,b={project_manager_id:next.id,expected_version:p.version,reason:'Synthetic handover'},rs=await Promise.all([raw('PATCH','/'+p.id+'/manager',b),raw('PATCH','/'+p.id+'/manager',b)]);assert.deepEqual(rs.map(r=>r.status).sort(),[200,409]);p=await compare('/'+p.id);assert.equal(p.project_manager_id,next.id);const h=await compare('/'+p.id+'/manager-history');assert.equal(h[0].previous_manager_id,before);await json('GET','/'+p.id,undefined,403,manager.token);const {project_manager_id:_,procurement_executive_id:__,...unauthorized}=body();void _;void __;await json('PATCH','/'+p.id,{...unauthorized,expected_version:p.version,reason:'Unauthorized old manager'},403,manager.token);
        });
        await t.test('draft-only correction, inactive-client retention and legacy operations identity remain enforced',async()=>{
            await sql.query('UPDATE clients SET is_active=false WHERE id=$1',[client]);const opts=await json('GET','/'+p.id+'/metadata-options',undefined,200,next.token);assert.ok(opts.clients.some((r:{id:string})=>r.id===client));
            const {project_manager_id:_,procurement_executive_id:__,...b}=body();void _;void __;await sql.query('UPDATE projects SET operations_manager_id=$2 WHERE id=$1',[p.id,actor]);p=await json('PATCH','/'+p.id,{...b,name:p.name,expected_version:p.version,reason:'Retain inactive client'},200,next.token);assert.equal(p.operations_manager_id,actor);await compare('/'+p.id+'/metadata-history');
            await sql.query("UPDATE projects SET lifecycle_status='active' WHERE id=$1",[p.id]);await json('PATCH','/'+p.id,{...b,name:p.name,expected_version:p.version,reason:'Active master correction'},422,next.token);await sql.query("UPDATE projects SET lifecycle_status='draft' WHERE id=$1",[p.id]);await sql.query('UPDATE clients SET is_active=true WHERE id=$1',[client]);
        });
        await t.test('duplicate names, unsupported lifecycle and ownership fields are rejected without unintended edits',async()=>{
            const b=body();b.name=p.name;await json('POST','',b,409);await json('PATCH','/'+p.id,{...b,lifecycle_status:'closed'},422);await json('POST','',{...body(),operations_manager_id:actor},422);for(const value of [null,'true',1])await json('POST','',{...body(),purchase_enabled:value},422);
        });
        await t.test('project management can suspend and restore an active project without deleting its records', async () => {
            const project = await json('POST', '', body(), 201);
            assert.equal(project.is_active, true);
            const projectPath = '/' + project.id;
            const search = '?search=' + encodeURIComponent(project.name);
            const purchase = async (path: string, status = 200) => {
                const response = await handlePurchasing(new Request('http://fixture.invalid/api/v1/purchase-fms' + path, {
                    headers: { Authorization: 'Bearer ' + token },
                }));
                assert.equal(response.status, status);
                return response.json();
            };
            const update = { is_active: false, expected_version: project.version };
            await json('PATCH', projectPath + '/status', update, 403, manager.token);
            await json('GET', search + '&status=inactive', undefined, 403, manager.token);
            assert.equal((await purchase(search)).items[0].id, project.id);

            const inactive = await json('PATCH', projectPath + '/status', update);
            assert.deepEqual(inactive, { is_active: false, version: project.version + 1 });
            await json('PATCH', projectPath + '/status', update, 409);
            assert.equal((await json('GET', search)).total, 0);
            assert.equal((await json('GET', search + '&status=inactive')).items[0].id, project.id);
            await json('GET', projectPath, undefined, 404);
            await purchase('/projects' + projectPath, 404);
            assert.equal((await purchase(search)).total, 0);
            assert.equal((await sql.query('SELECT count(*) FROM project_manager_history WHERE project_id=$1',[project.id])).rows[0].count,'1');

            const restored = await json('PATCH', projectPath + '/status', { is_active: true, expected_version: inactive.version });
            assert.equal(restored.is_active, true);
            assert.equal((await json('GET', search)).items[0].id, project.id);
            assert.equal((await json('GET', search + '&status=inactive')).total, 0);
            assert.equal((await purchase(search)).items[0].id, project.id);
        });
        await t.test('revoked accounts lose access and native path ownership excludes source workspaces',async()=>{
            await sql.query('UPDATE auth.roles SET is_active=false WHERE id=$1',[next.role]);await json('GET','/'+p.id,undefined,403,next.token);await sql.query('UPDATE auth.roles SET is_active=true WHERE id=$1',[next.role]);await sql.query('UPDATE auth.users SET is_active=false WHERE id=$1',[next.id]);await json('GET','/'+p.id,undefined,401,next.token);await sql.query('UPDATE auth.users SET is_active=true WHERE id=$1',[next.id]);
            assert.equal(ownsProjects('/projects/'+p.id+'/metadata-history'),true);for(const suffix of ['/purchase-workflow','/budget','/team','/items'])assert.equal(ownsProjects('/projects/'+p.id+suffix),false);
        });
    }finally{await sql.end();}
});
