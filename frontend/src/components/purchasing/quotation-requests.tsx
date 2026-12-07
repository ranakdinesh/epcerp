"use client";
import {useRouter,useSearchParams} from "next/navigation";
import {useCallback,useEffect,useState} from "react";
import {DataGrid,GridAction} from "@/components/ui/data-grid";
import {RecordDrawer} from "@/components/ui/record-drawer";
import {ProjectBudgetPanel} from "@/components/projects/project-budget-panel";
import {useProjectUser} from "@/components/projects/project-permissions";
import {AccountsReview,approvalButton,useQuotationApprovals,type FinanceChoice} from "./quotation-approval-controls";
import {quotationMoney} from "./quotation-money";

type RequestRow={project_id:string;project_name:string;project_number:string;bo_id:string;version:number;updated_at:string;attempt_id:string;group_id:string;group_name:string;state:string;amount:string;currency:string;submitted_at:string};
type Page={rows:RequestRow[];next_offset:number|null};
export function QuotationRequests(){
 const router=useRouter(),params=useSearchParams(),requestedProject=params.get("project"),requestedBO=params.get("bo"),requestedGroup=params.get("group"),requestedAttempt=params.get("attempt");
 const [page,setPage]=useState<Page|null>(null),[offset,setOffset]=useState(0),[error,setError]=useState(""),[revision,setRevision]=useState(0),[tab,setTab]=useState("pending");
 const [notice,setNotice]=useState("");
 const [selected,setSelected]=useState<RequestRow|null>(()=>requestedProject&&requestedBO&&/^[0-9a-f-]{36}$/.test(requestedProject)&&/^[0-9a-f-]{36}$/.test(requestedBO)?{project_id:requestedProject,bo_id:requestedBO,project_name:"Quotation request",project_number:"Project",group_id:requestedGroup??"",group_name:"",attempt_id:requestedAttempt??"",state:"",amount:"",currency:"",submitted_at:"",version:0,updated_at:""}:null);
 useEffect(()=>{const c=new AbortController();fetch(`/api/quotation-approvals?offset=${offset}`,{cache:"no-store",signal:c.signal}).then(async r=>{const data=await r.json();if(!r.ok)throw Error(typeof data.detail==="string"?data.detail:"Cannot load quotation requests");if(!c.signal.aborted){setPage(data);setError("");}}).catch(e=>{if(!c.signal.aborted){setError(e.message);setPage(null);}});return()=>c.abort();},[offset,revision]);
 useEffect(()=>{function refresh(){if(document.visibilityState==="visible")setRevision(v=>v+1);}const timer=window.setInterval(refresh,30000);window.addEventListener("focus",refresh);document.addEventListener("visibilitychange",refresh);return()=>{clearInterval(timer);window.removeEventListener("focus",refresh);document.removeEventListener("visibilitychange",refresh);};},[]);
 const pending=page?.rows.filter(r=>r.state==="pending_accounts")??[],completed=page?.rows.filter(r=>r.state!=="pending_accounts")??[];
 return <section className="space-y-4"><header className="flex flex-wrap items-end justify-between gap-3"><div><h1 className="text-2xl font-bold">Quotation approvals</h1><p className="mt-1 text-sm text-slate-500">One review per submitted item group.</p></div><button className={approvalButton} onClick={()=>setRevision(v=>v+1)}>Refresh requests</button></header>
 <nav aria-label="Finance quotation status" className="flex gap-2 border-b pb-2">{[["pending",`Pending (${pending.length})`],["completed",`Completed (${completed.length})`]].map(([key,label])=><button key={key} className={`${approvalButton} ${tab===key?"bg-blue-50 text-blue-800":""}`} aria-pressed={tab===key} onClick={()=>setTab(key)}>{label}</button>)}</nav>
 {notice&&<p role="status" className="rounded-lg bg-green-50 p-3 text-green-800">{notice}</p>}
 {error?<p role="alert">{error}</p>:!page?<p role="status">Loading quotation requests…</p>:<><DataGrid<RequestRow&{id:string}> label="Finance group reviews" rows={(tab==="pending"?pending:completed).map(r=>({...r,id:r.attempt_id}))} columns={[
 {key:"project",label:"Project",value:r=>`${r.project_number} · ${r.project_name}`},
 {key:"group",label:"Item group",value:r=>r.group_name},
 {key:"amount",label:"Group amount",value:r=>r.amount,render:r=>quotationMoney(r.amount,r.currency)},
 {key:"state",label:"Status",value:r=>r.state==="pending_accounts"?"Pending review":r.state==="approved"?"Approved":"Rejected"},
 {key:"submitted",label:"Submitted",value:r=>r.submitted_at,render:r=>new Date(r.submitted_at).toLocaleString()}
 ]} actions={r=><GridAction kind="view" label={`Review ${r.group_name} · ${r.project_number}`} onClick={()=>{setNotice("");setSelected(r);}}/>}/>{(offset>0||page.next_offset!==null)&&<div className="flex gap-2"><button className={approvalButton} disabled={offset===0} onClick={()=>setOffset(Math.max(0,offset-50))}>Previous project batch</button><button className={approvalButton} disabled={page.next_offset===null} onClick={()=>page.next_offset!==null&&setOffset(page.next_offset)}>Next project batch</button></div>}</>}
 {selected&&<RequestReview key={`${selected.bo_id}:${selected.group_id}`} row={selected} onClose={()=>{setSelected(null);setRevision(v=>v+1);}} onReviewed={(attemptId,outcome)=>{
   setSelected(null);
   setPage(current=>current && {...current,rows:current.rows.map(row=>row.attempt_id===attemptId?{...row,state:outcome}:row)});
   setRevision(v=>v+1);
   setNotice(outcome==="approved"?"Quotation approved. Finance review complete.":"Quotation returned to Purchasing. Finance review complete.");
   if(requestedProject&&requestedBO){
     const query=new URLSearchParams(params.toString());
     for(const key of ["project","bo","group","attempt"]) query.delete(key);
     router.replace(`/dashboard?${query}`,{scroll:false});
   }
 }}/>}
 </section>;
}
function RequestReview({row,onClose,onReviewed}:{row:RequestRow;onClose:()=>void;onReviewed:(attemptId:string,outcome:"approved"|"rejected")=>void}){
 const user=useProjectUser(),approval=useQuotationApprovals(`/api/projects/${row.project_id}/purchase-bo/${row.bo_id}/quotation-approvals`,row.project_id),ws=approval.workspace;
 const [group,setGroup]=useState(row.group_id),[budget,setBudget]=useState(false),[dirty,setDirty]=useState(false),[choice,setChoice]=useState<FinanceChoice|null>(null);
 function close(){if(!dirty||window.confirm("Discard unsaved Finance notes and close this review?"))onClose();}
 function chooseGroup(id:string){if(id===group)return;if(dirty&&!window.confirm("Discard unsaved Finance notes and switch groups?"))return;setDirty(false);setChoice(null);setGroup(id);}
 const latest=Array.from(new Map(ws?.attempts.map(a=>[a.group_id,a])).values()),attempt=latest.find(a=>a.group_id===group);
 const money=useCallback((value:string|null|undefined)=>quotationMoney(value,ws?.currency??"INR"),[ws?.currency]);
 const currentChoice=choice?.attemptId===attempt?.id?choice:null;
 const budgetBlocked=Boolean(attempt&&(currentChoice ? currentChoice.budgetIssue : attempt.budget_issue||!attempt.budget_revision));
 const needsBudget=currentChoice?.decision==="accept"&&budgetBlocked;
 const formId=attempt?`finance-decision-${attempt.id}`:"",editable=Boolean(attempt&&attempt.effective_state==="pending_accounts"&&ws?.can_review&&(user.is_superuser||attempt.submitted_by_id!==user.id));
 return <RecordDrawer title={`${ws?.project_number??row.project_number} · ${attempt?.group_name??"Choose item group"}`} wide extraWide onClose={close} footer={<div className="flex flex-wrap items-center justify-between gap-2">{editable&&ws?.can_read_budget&&budgetBlocked&&!needsBudget&&<button type="button" className={approvalButton} onClick={()=>setBudget(true)}>{ws.can_update_budget?"Update budget":"View budget"}</button>}<div className="flex min-w-0 flex-wrap items-center justify-end gap-3"><p id="finance-budget-next-step" role="status" className="max-w-sm text-xs text-slate-600">{editable?(currentChoice?.decision==="reject"?"Return entire group · no vendor approved":currentChoice?.vendor?`One vendor: ${currentChoice.vendor} · ${currentChoice.amount}${needsBudget?" · Approved project budget required":""}`:"Choose one vendor from the comparison"):attempt?.message}</p><button type="button" className={approvalButton} onClick={close}>Close</button>{attempt&&<button form={needsBudget?undefined:formId} type={needsBudget?"button":"submit"} onClick={needsBudget&&ws?.can_read_budget?()=>setBudget(true):undefined} disabled={!editable||approval.busy||!currentChoice||currentChoice.blocked||(needsBudget&&!ws?.can_read_budget)} className={`min-h-11 rounded-lg px-5 font-semibold text-white disabled:opacity-50 ${currentChoice?.decision==="reject"?"bg-red-700":"bg-blue-700"}`}>{approval.busy?"Recording…":currentChoice?.decision==="reject"?"Return group to Purchasing":needsBudget?(ws?.can_update_budget?"Update budget to continue":ws?.can_read_budget?"View budget to continue":"Budget approval required"):"Approve selected vendor"}</button>}</div></div>}>
 <div className="flex flex-wrap items-center justify-between gap-3"><p className="text-sm text-slate-500">{ws?.project_name??row.project_name}</p><button className={approvalButton} disabled={approval.busy} onClick={approval.reload}>Refresh evidence</button></div>
 {attempt&&group===row.group_id&&row.attempt_id&&attempt.id!==row.attempt_id&&<p role="status" className="text-sm text-amber-900">This task has a newer submission. You are reviewing the latest attempt; earlier decisions remain in submission history.</p>}
 {approval.error&&<p role="alert" className="rounded-lg bg-red-50 p-3 text-red-800">{approval.error}</p>}
 {!ws?<p role="status">Loading submitted groups…</p>:<>{latest.length>1&&<nav className="flex flex-wrap gap-2" aria-label="Submitted item groups">{latest.map(a=><button key={a.group_id} className={`${approvalButton} ${a.group_id===group?"bg-blue-50 text-blue-800":""}`} aria-pressed={a.group_id===group} onClick={()=>chooseGroup(a.group_id)}>{a.group_name} · {a.effective_state==="pending_accounts"?"Pending":a.effective_state.replaceAll("_"," ")}</button>)}</nav>}{attempt?<AccountsReview key={attempt.id} formId={formId} onDraftChange={setDirty} onReviewed={outcome=>onReviewed(attempt.id,outcome)} onChoiceChange={setChoice} externalSubmit attempt={attempt} workspace={ws} busy={approval.busy} onReview={p=>approval.command("review",p)} money={money} printUrl={`/api/projects/${row.project_id}/purchase-bo/${row.bo_id}/quotation-approvals`}/>:<p role="status">Select the item group you want to review. {latest.length} submitted groups available.</p>}</>}
 {budget&&<RecordDrawer title={`${ws?.project_number??row.project_number} · Project budget`} wide extraWide onClose={()=>{setBudget(false);approval.reload();}}><ProjectBudgetPanel projectId={row.project_id} onSaved={approval.reload} onApproved={()=>setBudget(false)}/></RecordDrawer>}
 </RecordDrawer>;
}
