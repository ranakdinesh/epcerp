"use client";
import {PurchaseSectionHeader} from "./purchase-layout";
import {useEffect,useId,useState,type SubmitEvent} from "react";
import {PlusIcon} from "@heroicons/react/24/outline";
import {DataGrid,GridAction} from "@/components/ui/data-grid";
import {RecordDrawer} from "@/components/ui/record-drawer";
import {ValidatedForm,ValidatedInput,ValidatedLabel,ValidatedSelect,ValidatedTextarea} from "@/components/ui/validated-controls";
import {displayServerErrors} from "@/components/ui/server-field-errors";
import {UserIdentity} from "@/components/personal-profile";
import {indiaDate} from "./acceptance-model";
import {dispatchDateTime, DispatchStatus as DispatchScheduleStatus} from "./dispatch-comparison";
import {dispatchCommand,dispatchLabels,type DispatchTimeline,type DispatchData,type DispatchRecord,type DispatchSource,type DispatchStatus} from "./dispatch-model";
const button="inline-flex min-h-11 items-center justify-center gap-2 rounded-xl border border-slate-300 px-4 py-2 text-sm font-semibold disabled:opacity-50";
const primary=`${button} border-transparent bg-blue-700 text-white`;
const input="mt-2 block min-h-11 w-full rounded-lg border border-slate-300 bg-white p-3";
export function DispatchWorkspace({project,packageId}:{project:string;packageId:string}){
 const url=`/api/projects/${project}/purchase-workflow/${packageId}/dispatch`;
 const [data,setData]=useState<DispatchData|null>(null),[error,setError]=useState(""),[reload,setReload]=useState(0),[action,setAction]=useState<"record"|"revise"|null>(null),[view,setView]=useState(false),[notice,setNotice]=useState("");
 useEffect(()=>{const c=new AbortController();fetch(url,{cache:"no-store",signal:c.signal}).then(async r=>{const body=await r.json();if(!r.ok)throw Error(typeof body.detail==="string"?body.detail:"Cannot load material dispatch");if(!c.signal.aborted){setData(body);setError("");}}).catch(e=>{if(!c.signal.aborted){setData(null);setError(e.message);}});return()=>c.abort();},[url,reload]);
 if(!data)return <section>{error?<p role="alert">{error}</p>:<p role="status">Loading Material Dispatch…</p>}<button className={button} onClick={()=>setReload(n=>n+1)}>Retry</button></section>;
 const record=data.record,canWrite=data.actions.includes("record");
 return <section className="space-y-4"><PurchaseSectionHeader title="Material dispatch & logistics" description={<>Record actual vendor dispatch and logistics against current client clearance.</>}>{canWrite&&!record&&<button className={`${primary} w-full sm:w-auto`} onClick={()=>setAction("record")}><PlusIcon className="h-5 w-5"/>Add Material Dispatch</button>}</PurchaseSectionHeader>
 {notice&&<p role="status">{notice}</p>}{data.source.blockers.length>0&&<p role="alert">{data.source.blockers.join("; ")}</p>}{data.task_only&&<p className="text-sm">Your assigned Material Dispatch task only.</p>}
 {data.comparison&&<section aria-label="Dispatch schedule" className="rounded-xl border p-4 text-sm">
  <dl className="grid gap-4 sm:grid-cols-3">
   <div><dt className="font-semibold">Planned dispatch</dt><dd>{data.comparison.planned_date ? dispatchDateTime(data.comparison.planned_date,data.comparison.planned_time) : "Not planned"}</dd></div>
   <div><dt className="font-semibold">Actual dispatch</dt><dd>{dispatchDateTime(data.comparison.actual_date,data.comparison.actual_time)}{data.comparison.actual_date&&!data.comparison.actual_time&&<p>Time not recorded</p>}</dd></div>
   <div><dt className="font-semibold">Schedule status</dt><dd><DispatchScheduleStatus comparison={data.comparison}/></dd></div>
  </dl>
 </section>}
 {data.timeline&&<DispatchDeadline timeline={data.timeline}/>}
 <DispatchSourceDetails source={data.source}/>
 {record?.lr_docket&&<DocketLink url={url} file={record.lr_docket}/>}
 {record?<><DataGrid<DispatchRecord> label="Material dispatch records" rows={[record]} columns={[{key:"number",label:"PO",value:r=>r.source_snapshot.number},{key:"status",label:"Status",value:r=>dispatchLabels[r.dispatch.status]},{key:"lr",label:"LR number",value:r=>r.dispatch.lr_number||"Pending"},{key:"transporter",label:"Transporter",value:r=>r.dispatch.transporter_name||"Pending"},{key:"date",label:"Dispatch date",value:r=>r.dispatch.dispatch_date||"Pending"},{key:"vehicle",label:"Vehicle",value:r=>r.dispatch.vehicle_number||"Not recorded"}]} actions={()=><><GridAction kind="view" label="View Material Dispatch" onClick={()=>setView(true)}/>{canWrite&&<GridAction kind="edit" label="Edit Material Dispatch" onClick={()=>setAction("record")}/>}</>}/>
 {data.actions.includes("revise")&&<button className={button} onClick={()=>setAction("revise")}>Start dispatch revision</button>}
 {record.dispatch.status==="dispatched"&&<p className="text-sm">Dispatched logistics evidence is retained. Corrections require a reasoned revision; site receipt remains a separate step.</p>}
</>:<p>No material dispatch has been recorded for this package.</p>}
 {action&&<DispatchEditor key={`${record?.version??0}:${action}`} data={data} action={action} url={url} close={()=>setAction(null)} saved={next=>{setData(next);setAction(null);setNotice("Material dispatch saved.");window.dispatchEvent(new CustomEvent("purchase-progress-saved",{detail:project}));}}/>}
 {view&&record&&<RecordDrawer title="Material Dispatch details" wide onClose={()=>setView(false)}><DispatchDetails record={record}/></RecordDrawer>}
 </section>;
}
function DispatchDeadline({timeline}:{timeline:DispatchTimeline}) {
 const {status, start_date, due_date, days_elapsed, days_remaining, days_late}=timeline;
 const date=(value:string)=>value.split("-").reverse().join("-");
 const statusLabel=status==="done"?"Done":status==="overdue"?"Overdue · Pending dispatch":"Pending dispatch";
 return <section aria-label="Dispatch deadline" className="space-y-3 rounded-xl border p-4 text-sm">
  <div className="flex flex-wrap items-center gap-3">
   <h3 className="font-semibold">7-calendar-day dispatch window</h3>
   <span role="status" className={`rounded-full px-3 py-1 font-semibold ${status==="overdue"?"bg-red-100 text-red-900":status==="done"?"bg-green-100 text-green-900":"bg-slate-100 text-slate-900"}`}>{statusLabel}</span>
  </div>
  <dl className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
   <div><dt>Started on</dt><dd className="font-semibold">{date(start_date)}</dd></div>
   <div><dt>Dispatch deadline</dt><dd className="font-semibold">{date(due_date)}</dd></div>
   <div><dt>Days elapsed</dt><dd className="font-semibold">{days_elapsed}</dd></div>
   {status!=="done"&&<div><dt>Days remaining</dt><dd className="font-semibold">{days_remaining}</dd></div>}
   {status==="done"&&days_late>0&&<div><dt>Days late</dt><dd className="font-semibold">{days_late}</dd></div>}
  </dl>
 </section>;
}
function DocketLink({url,file}:{url:string;file:{id:string;name:string}}) {
 return <p className="text-sm">LR Docket Dispatch Details <a className="break-words font-semibold underline" href={`${url}/evidence/${file.id}`}>{file.name}</a></p>;
}
function DispatchSourceDetails({source:s}:{source:DispatchSource}){return <section className="space-y-2 rounded-xl border p-4 text-sm"><h3 className="font-semibold">Current client clearance</h3><div className="grid gap-2 sm:grid-cols-2"><p>PO: {s.number||"Pending"}</p><p>Supplier: {s.supplier_name||"Pending"}</p><p className="break-words">{s.description}</p><p>Cleared allowance: {s.cleared_quantity} {s.uom}</p><p>Clearance reference: {s.mdcc_ref||"Pending"}</p><p>Client clearance: {s.clearance_date||"Pending"}</p><p>IRN: {s.irn_number||"Pending"}</p><p>Clearance revision: {s.clearance_revision||"Pending"} · Version {s.clearance_version||"Pending"}</p></div></section>;}
const dispatchFields=[{name:"dispatch_date",label:"Actual dispatch date",date:true},{name:"dispatch_time",label:"Actual dispatch time (IST)",time:true},{name:"transporter_name",label:"Transporter / logistics carrier",max:300},{name:"lr_number",label:"Lorry receipt (LR) number",max:200},{name:"lr_date",label:"LR date",date:true},{name:"vehicle_number",label:"Vehicle number",max:100},{name:"eway_bill_number",label:"E-way bill number",max:200},{name:"eway_bill_valid_until",label:"E-way bill valid until",date:true},{name:"invoice_number",label:"Invoice number",max:200},{name:"invoice_date",label:"Invoice date",date:true},{name:"driver_contact",label:"Driver contact",max:100},{name:"file_name",label:"Other logistics document reference",max:500}] as const;
function DispatchDetails({record}:{record:DispatchRecord}){const d=record.dispatch;return <section className="space-y-4 text-sm"><DispatchSourceDetails source={record.source_snapshot}/><dl className="grid gap-3 sm:grid-cols-2"><div><dt className="font-semibold">Status</dt><dd>{dispatchLabels[d.status]}</dd></div>{dispatchFields.map(f=><div key={f.name} className="min-w-0"><dt className="font-semibold">{f.label}</dt><dd className="mt-1 whitespace-pre-wrap break-words">{d[f.name]||"Not recorded"}</dd></div>)}</dl><p>Created by <UserIdentity id={record.created_by_id} name="Dispatch creator"/> · {new Date(record.created_at).toLocaleString()}</p><p>Updated by <UserIdentity id={record.updated_by_id} name="Dispatch recorder"/> · {new Date(record.updated_at).toLocaleString()} · Version {record.version} · Revision {record.revision}</p></section>;}
function DispatchEditor({data,action,url,close,saved}:{data:DispatchData;action:"record"|"revise";url:string;close:()=>void;saved:(data:DispatchData)=>void}){
 const formId=useId(),r=data.record?.dispatch;const [status,setStatus]=useState<DispatchStatus>(r?.status??"pending"),[busy,setBusy]=useState(false),[error,setError]=useState("");const dispatched=status==="dispatched";
 async function submit(event:SubmitEvent<HTMLFormElement>) {
  event.preventDefault();
  if(busy)return;
  const form=event.currentTarget;
  const fields=new FormData(form);
  const command={...dispatchCommand(data.record?.version??0,action,fields),clearance_version:data.source.clearance_version};
  const file=fields.get("lr_docket");
  const upload=file instanceof File&&file.size>0;
  setBusy(true);
  setError("");
  try {
   const payload=new FormData();
   if(upload){payload.set("file",file);payload.set("reason",JSON.stringify(command));}
   const response=await fetch(upload?`${url}/evidence`:url,{
    method:"POST",
    ...(upload?{body:payload}:{headers:{"Content-Type":"application/json"},body:JSON.stringify(command)}),
   });
   const body=await response.json();
   if(!response.ok){
    if(!displayServerErrors(form,body,{fieldNames:{file:"lr_docket"}}))
     setError(typeof body.detail==="string"?body.detail:"Cannot save dispatch. Review the current details before retrying.");
    return;
   }
   saved(body);
  }catch{
   setError("Cannot confirm the save. Check the dispatch status before retrying.");
  }finally{setBusy(false);}
 }
 return <RecordDrawer title={action==="revise"?"Start dispatch revision":data.record?"Edit Material Dispatch":"Add Material Dispatch"} wide onClose={close} footer={<div className="flex justify-end gap-3"><button type="button" className={button} disabled={busy} onClick={close}>Cancel</button><button type="submit" form={formId} className={primary} disabled={busy}>{busy?"Saving…":action==="revise"?"Start revision":"Save changes"}</button></div>}><ValidatedForm id={formId} onSubmit={submit} className="space-y-5"><DispatchSourceDetails source={data.source}/>{action==="revise"?<p className="text-sm">Reset dispatch to pending and capture current client clearance. Prior logistics fields and actor history remain retained for review.</p>:<fieldset disabled={busy} className="grid gap-4 sm:grid-cols-2"><ValidatedLabel className="block text-sm font-semibold">Dispatch status<ValidatedSelect name="status" required value={status} onChange={e=>setStatus(e.target.value as DispatchStatus)} className={input}>{Object.entries(dispatchLabels).map(([value,label])=><option key={value} value={value}>{label}</option>)}</ValidatedSelect></ValidatedLabel>{dispatchFields.map(f=><ValidatedLabel key={f.name} className={`block text-sm font-semibold ${f.name==="file_name"?"sm:col-span-2":""}`}>{f.label}<ValidatedInput name={f.name} type={"date" in f?"date":"time" in f?"time":"text"} required={dispatched&&["dispatch_date","transporter_name","lr_number"].includes(f.name)} min={f.name==="dispatch_date"?data.source.clearance_date:undefined} max={"date" in f&&f.name!=="eway_bill_valid_until"?indiaDate():undefined} maxLength={"max" in f?f.max:undefined} defaultValue={r?.[f.name]??""} className={input}/></ValidatedLabel>)}
  <div className="space-y-2 sm:col-span-2">
   {data.record?.lr_docket&&<DocketLink url={url} file={data.record.lr_docket}/>}
   <ValidatedLabel className="block text-sm font-semibold">Upload LR Docket Dispatch Details
    <ValidatedInput type="file" name="lr_docket" accept=".pdf,.png,.jpg,.jpeg" required={dispatched&&!data.record?.lr_docket}
      className={input} aria-describedby="dispatch-docket-help"/>
   </ValidatedLabel>
   <p id="dispatch-docket-help" className="text-sm">Required to mark material as dispatched. PDF, PNG or JPEG, up to 10 MB.</p>
  </div>
 </fieldset>}<ValidatedLabel className="block text-sm font-semibold">Reason<ValidatedTextarea name="reason" required disabled={busy} maxLength={2000} className={input}/></ValidatedLabel>{error&&<p role="alert">{error}</p>}</ValidatedForm></RecordDrawer>;
}
