"use client";
import {InspectionDateInput} from "./inspection-date-input";
import {inspectionDateDisplay} from "@/lib/purchase-inspection-date";
import {PurchaseSectionHeader} from "./purchase-layout";
import {useEffect,useId,useState,type SubmitEvent} from "react";
import {PlusIcon} from "@heroicons/react/24/outline";
import {DataGrid,GridAction} from "@/components/ui/data-grid";
import {RecordDrawer} from "@/components/ui/record-drawer";
import {ValidatedForm,ValidatedInput,ValidatedLabel,ValidatedSelect,ValidatedTextarea} from "@/components/ui/validated-controls";
import {displayServerErrors} from "@/components/ui/server-field-errors";
import {UserIdentity} from "@/components/personal-profile";
import {reportCommand,reportLabels,type ReportData,type ReportKind,type ReportRecord,type ReportSource,type ReportStatus} from "./inspection-report-model";
const button="inline-flex min-h-11 items-center justify-center gap-2 rounded-xl border border-slate-300 px-4 py-2 text-sm font-semibold disabled:opacity-50";
const primary=`${button} border-transparent bg-blue-700 text-white`;
const input="mt-2 block min-h-11 w-full rounded-lg border border-slate-300 bg-white p-3";
export function InspectionReportWorkspace({project,packageId}:{project:string;packageId:string}){
 const url=`/api/projects/${project}/purchase-workflow/${packageId}/inspection-report`;
 const [data,setData]=useState<ReportData|null>(null),[error,setError]=useState(""),[reload,setReload]=useState(0),[action,setAction]=useState<"record"|"revise"|null>(null),[view,setView]=useState(false),[notice,setNotice]=useState("");
 useEffect(()=>{const c=new AbortController();fetch(url,{cache:"no-store",signal:c.signal}).then(async r=>{const body=await r.json();if(!r.ok)throw Error(typeof body.detail==="string"?body.detail:"Cannot load inspection report");if(!c.signal.aborted){setData(body);setError("");}}).catch(e=>{if(!c.signal.aborted){setData(null);setError(e.message);}});return()=>c.abort();},[url,reload]);
 if(!data)return <section>{error?<p role="alert">{error}</p>:<p role="status">Loading IR / IRN…</p>}<button className={button} onClick={()=>setReload(n=>n+1)}>Retry</button></section>;
 const record=data.record,canWrite=data.actions.includes("record");
 return <section className="space-y-4"><PurchaseSectionHeader title="Inspection report & release note" description={<>Record the actual IR / IRN and cleared quantity against current inspection clearance.</>}>{canWrite&&!record&&<button className={`${primary} w-full sm:w-auto`} onClick={()=>setAction("record")}><PlusIcon className="h-5 w-5"/>Add IR / IRN</button>}</PurchaseSectionHeader>
 {notice&&<p role="status">{notice}</p>}{data.source.blockers.length>0&&<p role="alert">{data.source.blockers.join("; ")}</p>}{data.task_only&&<p className="text-sm">Your assigned IR / IRN task only.</p>}
 <ReportSourceDetails source={data.source}/>
 {data.source.available&&<div className="grid gap-4 sm:grid-cols-2">
 {(["ir","irn"] as const).map(kind=><ReportReceipt key={kind} kind={kind} data={data} url={url} canUpload={canWrite} saved={next=>{setData(next);setNotice(kind.toUpperCase()+" uploaded.");window.dispatchEvent(new CustomEvent("purchase-progress-saved",{detail:project}));}}/>)}
 </div>}
 {record?<><DataGrid<ReportRecord> label="Inspection reports" rows={[record]} columns={[{key:"number",label:"PO",value:r=>r.source_snapshot.number},{key:"status",label:"Status",value:r=>reportLabels[r.report.status]},{key:"ir",label:"IR number",value:r=>r.report.ir_number||"Pending"},{key:"irn",label:"IRN number",value:r=>r.report.irn_number||"Pending"},{key:"quantity",label:"Cleared quantity",value:r=>`${r.report.cleared_quantity} ${r.report.uom}`},{key:"date",label:"Issue date",value:r=>inspectionDateDisplay(r.report.issue_date)||"Pending"}]} actions={()=><><GridAction kind="view" label="View IR / IRN" onClick={()=>setView(true)}/>{canWrite&&<GridAction kind="edit" label="Edit IR / IRN" onClick={()=>setAction("record")}/>}</>}/>
 {data.actions.includes("revise")&&<button className={button} onClick={()=>setAction("revise")}>Start report revision</button>}
 {record.report.status==="issued"&&<p className="text-sm">Issued evidence is retained. Corrections require a reasoned revision. Certificates and client dispatch clearance remain separate steps.</p>}
</>:<p>No IR / IRN has been recorded for this package.</p>}
 {action&&<ReportEditor key={`${record?.version??0}:${action}`} data={data} action={action} url={url} close={()=>setAction(null)} saved={next=>{setData(next);setAction(null);setNotice("Report saved.");window.dispatchEvent(new CustomEvent("purchase-progress-saved",{detail:project}));}}/>}
 {view&&record&&<RecordDrawer title="IR / IRN details" wide onClose={()=>setView(false)}><ReportDetails record={record}/><ReportFilesHistory data={data} url={url}/></RecordDrawer>}
 </section>;
}
function ReportSourceDetails({source:s}:{source:ReportSource}){return <section className="space-y-2 rounded-xl border p-4 text-sm"><h3 className="font-semibold">Cleared inspection source</h3><div className="grid gap-2 sm:grid-cols-2"><p>PO: {s.number||"Pending"}</p><p>Supplier: {s.supplier_name||"Pending"}</p><p className="break-words">{s.description}</p><p>Ordered quantity: {s.quantity} {s.uom}</p><p>Actual inspection: {inspectionDateDisplay(s.actual_date)||"Pending"}</p><p>Inspection revision: {s.inspection_revision||"Pending"} · Version {s.inspection_version||"Pending"}</p><p className="break-words sm:col-span-2">Approved QAP: {s.qap_reference||"Pending"}</p></div></section>;}
function ReportDetails({record}:{record:ReportRecord}){const r=record.report;return <section className="space-y-4 text-sm"><ReportSourceDetails source={record.source_snapshot}/><dl className="grid gap-3 sm:grid-cols-2">{[["Status",reportLabels[r.status]],["Inspection Report (IR) number",r.ir_number],["Inspection Release Note (IRN) number",r.irn_number],["Issue date",inspectionDateDisplay(r.issue_date)],["Issuing authority",r.issuing_authority],["Cleared quantity",`${r.cleared_quantity} ${r.uom}`],["External document reference",r.file_name]].map(([label,value])=><div key={label} className="min-w-0"><dt className="font-semibold">{label}</dt><dd className="mt-1 whitespace-pre-wrap break-words">{value||"Not recorded"}</dd></div>)}</dl><p>Created by <UserIdentity id={record.created_by_id} name="Report creator"/> · {new Date(record.created_at).toLocaleString()}</p><p>Updated by <UserIdentity id={record.updated_by_id} name="Report recorder"/> · {new Date(record.updated_at).toLocaleString()} · Version {record.version} · Revision {record.revision}</p></section>;}
function ReportEditor({data,action,url,close,saved}:{data:ReportData;action:"record"|"revise";url:string;close:()=>void;saved:(data:ReportData)=>void}){
 const formId=useId(),r=data.record?.report;const [status,setStatus]=useState<ReportStatus>(r?.status??"pending"),[busy,setBusy]=useState(false),[error,setError]=useState("");const issued=status==="issued";
 async function submit(event:SubmitEvent<HTMLFormElement>){event.preventDefault();const form=event.currentTarget;setBusy(true);setError("");try{const response=await fetch(url,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(reportCommand(data.record?.version??0,action,new FormData(form)))});const body=await response.json();if(!response.ok){if(!displayServerErrors(form,body))setError(typeof body.detail==="string"?body.detail:"Cannot save report. Your draft is retained; review the current source and version before retrying.");return;}saved(body);}catch{setError("Cannot save report. Your draft is retained; check saved state before retrying.");}finally{setBusy(false);}}
 return <RecordDrawer title={action==="revise"?"Start report revision":data.record?"Edit IR / IRN":"Add IR / IRN"} wide onClose={close} footer={<div className="flex justify-end gap-3"><button type="button" className={button} disabled={busy} onClick={close}>Cancel</button><button type="submit" form={formId} className={primary} disabled={busy}>{busy?"Saving…":action==="revise"?"Start revision":"Save changes"}</button></div>}><ValidatedForm id={formId} onSubmit={submit} className="space-y-5"><ReportSourceDetails source={data.source}/>{action==="revise"?<p className="text-sm">A revision resets current issuance and captures the current cleared inspection. Previous report numbers, quantities and actor history remain retained.</p>:<fieldset disabled={busy} className="grid gap-4 sm:grid-cols-2"><ValidatedLabel className="block text-sm font-semibold">IRN issue status<ValidatedSelect name="status" required value={status} onChange={e=>setStatus(e.target.value as ReportStatus)} className={input}>{Object.entries(reportLabels).map(([value,label])=><option key={value} value={value}>{label}</option>)}</ValidatedSelect></ValidatedLabel><ValidatedLabel className="block text-sm font-semibold">Inspection Report (IR) number<ValidatedInput name="ir_number" required={issued} maxLength={200} defaultValue={r?.ir_number??""} className={input}/></ValidatedLabel><ValidatedLabel className="block text-sm font-semibold">Inspection Release Note (IRN) number<ValidatedInput name="irn_number" required={issued} maxLength={200} defaultValue={r?.irn_number??""} className={input}/></ValidatedLabel><ValidatedLabel className="block text-sm font-semibold">Actual issue date<InspectionDateInput name="issue_date" required={issued} date={r?.issue_date} className={input}/></ValidatedLabel><ValidatedLabel className="block text-sm font-semibold">Expected IR receipt date<InspectionDateInput name="expected_ir_date" date={r?.expected_ir_date??data.expected?.expected_ir_date} className={input}/></ValidatedLabel><ValidatedLabel className="block text-sm font-semibold">Expected IRN receipt date<InspectionDateInput name="expected_irn_date" date={r?.expected_irn_date??data.expected?.expected_irn_date} className={input}/></ValidatedLabel><ValidatedLabel className="block text-sm font-semibold">Issuing authority<ValidatedInput name="issuing_authority" maxLength={300} defaultValue={r?.issuing_authority??""} className={input}/></ValidatedLabel><ValidatedLabel className="block text-sm font-semibold">{`Cleared quantity (${data.source.uom})`}<ValidatedInput name="cleared_quantity" type="number" inputMode="decimal" step="0.000001" required={issued} min={issued?"0.000001":"0"} max={data.source.quantity} defaultValue={r?.cleared_quantity??"0"} className={input}/></ValidatedLabel><p className="text-sm sm:col-span-2">Unit is inherited from the inspected order: {data.source.uom}. Partial clearance is allowed up to {data.source.quantity} {data.source.uom}.</p><ValidatedLabel className="block text-sm font-semibold sm:col-span-2">External document reference<ValidatedInput name="file_name" maxLength={500} defaultValue={r?.file_name??""} className={input}/></ValidatedLabel></fieldset>}<ValidatedLabel className="block text-sm font-semibold">Reason<ValidatedTextarea name="reason" required disabled={busy} maxLength={2000} className={input}/></ValidatedLabel>{error&&<p role="alert">{error}</p>}</ValidatedForm></RecordDrawer>;
}

function ReportReceipt({kind,data,url,canUpload,saved}:{
 kind:ReportKind;data:ReportData;url:string;canUpload:boolean;saved:(next:ReportData)=>void;
}){
 const [busy,setBusy]=useState(false),[error,setError]=useState("");
 const file=data.record?.report.files?.[kind], field=kind==="ir"?"expected_ir_date":"expected_irn_date";
 const planned=data.record?.report[field]??data.expected?.[field]??"";
 const label=kind==="ir"?"Inspection Report (IR)":"Inspection Release Note (IRN)";
 async function upload(event:SubmitEvent<HTMLFormElement>){
  event.preventDefault();
  const form=event.currentTarget, input=new FormData(form);
  input.set("reason",JSON.stringify({version:data.record?.version??0}));
  setBusy(true);setError("");
  try{
   const response=await fetch(`${url}/evidence/${kind}`,{method:"POST",body:input});
   const result=await response.json();
   if(!response.ok){if(!displayServerErrors(form,result))setError(typeof result.detail==="string"?result.detail:"Cannot upload this report. Refresh before retrying.");return}
   form.reset();
   saved(result);
  }catch{setError("Upload could not be confirmed. Refresh to check whether it was saved.");}
  finally{setBusy(false);}
 }
 return <section className="space-y-2 rounded-xl border p-4 text-sm">
  <h3 className="font-semibold">{label}</h3>
  <p role="status">{file?"Received":"Pending"} · Expected {inspectionDateDisplay(planned)||"date not set"}</p>
  {file&&<p><a className="break-all underline" href={`${url}/evidence/${kind}/${file.id}`}>{file.name}</a><br/>Uploaded {new Date(file.uploaded_at).toLocaleString("en-IN",{timeZone:"Asia/Kolkata"})}</p>}
  {canUpload&&<ValidatedForm onSubmit={upload} className="space-y-2">
   <ValidatedLabel className="block">Select {kind.toUpperCase()} file<ValidatedInput name="file" type="file" accept="application/pdf,image/png,image/jpeg" required disabled={busy} className={input}/></ValidatedLabel>
   <button className={button} disabled={busy}>{busy?"Uploading…":`Upload ${kind.toUpperCase()}`}</button>
  </ValidatedForm>}
  {error&&<p role="alert">{error}</p>}
 </section>;
}

function ReportFilesHistory({data,url}:{data:ReportData;url:string}){
 const versions=new Map(data.history.flatMap(event=> {
  const report=event.after, files=report?.report.files;
  if(!report||!files)return [];
  return (["ir","irn"] as const).flatMap(kind=>{
   const file=files[kind];
   return file&&data.record?.report.files?.[kind]?.id!==file.id?[[file.id,{kind,file,revision:report.revision}] as const]:[];
  });
 }));
 if(!versions.size)return null;
 return <details className="mt-4 rounded-xl border p-4 text-sm"><summary className="cursor-pointer font-semibold">Previous uploads</summary>
  <ul className="mt-2 space-y-2">{[...versions.values()].map(({kind,file,revision})=><li key={file.id}>
   <a className="break-all underline" href={`${url}/evidence/${kind}/${file.id}`}>{kind.toUpperCase()} revision {revision} · {file.name}</a>
   <p>Uploaded {new Date(file.uploaded_at).toLocaleString("en-IN",{timeZone:"Asia/Kolkata"})}</p>
  </li>)}</ul>
 </details>;
}
