"use client";
import {useEffect,useState,type SubmitEvent} from "react";
import Link from "next/link";
import {DataGrid,GridAction} from "@/components/ui/data-grid";
import {RecordDrawer} from "@/components/ui/record-drawer";
import {ValidatedForm,ValidatedLabel,ValidatedSelect,ValidatedInput,ValidatedTextarea} from "@/components/ui/validated-controls";
import {displayServerErrors,serverErrorMessage} from "@/components/ui/server-field-errors";
import {PurchaseSectionHeader} from "./purchase-layout";
import {SourcingWorkspace} from "./sourcing-workspace";
import {PurchaseOrderWorkspace} from "./purchase-order-workspace";
import {AcceptanceWorkspace} from "./acceptance-workspace";
import {VendorLOIDocuments} from "./vendor-loi-documents";
const button="inline-flex min-h-11 items-center justify-center gap-2 rounded-xl border border-slate-300 px-4 py-2 text-sm font-semibold disabled:opacity-50";
const primary=`${button} border-transparent bg-blue-700 text-white`;
const input="mt-2 block min-h-11 w-full rounded-lg border border-slate-300 bg-white p-3";
type Package={id:string;description:string;quantity:string;uom:string;state:string;loi_reference:string};
type Award={id:string;lump_sum:boolean;po_released:boolean;po_email_date:string;bo_id:string;group:string;vendor:string;reference:string;currency:string;total:string;items:number;state:string;blocker?:string;loi_review_complete:boolean;packages:Package[]};
type Workspace={rows:Award[];members:{id:string;label:string;can_execute:boolean;can_resolve:boolean}[];can_write:boolean};
export function VendorAwards({project}:{project:string}){
 const url=`/api/projects/${project}/purchase-awards`;
 const[data,setData]=useState<Workspace|null>(null),[error,setError]=useState(""),[revision,setRevision]=useState(0),[selected,setSelected]=useState<string|null>(null),[pkg,setPkg]=useState<Package|null>(null),[orderView,setOrderView]=useState<"client"|"release"|"dispatch"|null>(null);
 useEffect(()=>{const c=new AbortController();fetch(url,{cache:"no-store",signal:c.signal}).then(async r=>{const b=await r.json();if(!r.ok)throw Error(serverErrorMessage(b,"Cannot load vendor awards"));if(!c.signal.aborted){setData(b);setError("")}}).catch(e=>{if(!c.signal.aborted)setError(e.message)});return()=>c.abort()},[url,revision]);
 const row=data?.rows.find(r=>r.id===selected);
 const status=(r:Award)=>r.po_email_date?`PO emailed · ${r.po_email_date}`:r.po_released?"PO released":r.blocker?"Pricing unavailable":r.state==="loi_released"?"LOI released":r.state==="ready"?"Ready for award":"LOI pending";
 return <section className="space-y-4"><PurchaseSectionHeader title="Vendor award & LOI" description="Continue with the vendor and prices approved by Finance. Supplier document verification is required at PO release."><button className={button} onClick={()=>setRevision(v=>v+1)}>Refresh</button></PurchaseSectionHeader>
 {error&&<p role="alert">{error}</p>}
 <DataGrid<Award> label="Approved vendor groups" rows={data?.rows??[]} loading={!data&&!error} initialSort="group" columns={[{key:"group",label:"Group",value:r=>r.group},{key:"vendor",label:"Approved vendor",value:r=>r.vendor,render:r=><><strong>{r.vendor}</strong><p className="text-xs text-slate-500">{r.reference}</p></>},{key:"items",label:"Items",value:r=>r.items},{key:"total",label:"Approved total",value:r=>r.total,render:r=>`${r.currency} ${Number(r.total).toLocaleString("en-IN",{minimumFractionDigits:2})}`},{key:"review",label:"PDF review",value:r=>r.loi_review_complete?"Completed":"Pending",render:r=><span className={`rounded-full px-2 py-1 text-xs font-semibold ${r.loi_review_complete?"bg-green-50 text-green-800 dark:bg-green-950 dark:text-green-200":"bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-200"}`}>{r.loi_review_complete?"Completed":"Pending"}</span>},{key:"state",label:"Dispatch",value:status,render:r=><span className={`rounded-full px-2 py-1 text-xs font-semibold ${r.state==="loi_released"?"bg-green-50 text-green-700":"bg-amber-50 text-amber-800"}`}>{status(r)}</span>}]} actions={r=><GridAction kind="view" label={`View award ${r.group}`} onClick={()=>{setSelected(r.id)}}/>}/>
 {data&&!data.rows.length&&<p className="text-sm">Approved groups will appear here after Finance review. <Link className="text-blue-700 underline" href={`/dashboard?screen=purchase-fms&project=${project}&step=PUR-04`}>View quotation comparison</Link></p>}
 {row&&<RecordDrawer title={`${row.group} · ${row.vendor}`} wide extraWide onClose={()=>{setSelected(null);setOrderView(null);setRevision(v=>v+1)}}><section className="space-y-4">{row.state==="ready"&&!row.lump_sum&&<PurchaseSectionHeader title="Prepare approved award" description={`${row.reference} · ${row.currency} ${row.total}`}/>}
 {row.state!=="ready"&&<VendorLOIDocuments key={row.id} project={project} attempt={row.id} vendor={row.vendor} changed={()=>setRevision(v=>v+1)}/>}
 {row.lump_sum&&<section className="space-y-3 rounded-xl border border-slate-200 p-4 dark:border-slate-700">
 <h3 className="font-semibold">Lump-sum purchase order</h3>
 <p className="text-sm">The draft lists the approved items and quantities with one all-inclusive total. The vendor copy becomes available after PO release.</p>
 <a className={primary} href={`${url}/${row.id}/draft-po`}>Download draft PO PDF</a>
 {row.state==="loi_released"&&row.packages[0]&&<div className="flex flex-wrap gap-2">
 {!row.po_released&&<button type="button" className={button} onClick={()=>setOrderView("client")}>Prepare PO for client sign-off</button>}
 <button type="button" className={button} onClick={()=>setOrderView("release")}>{row.po_released?"View released PO":"PO release"}</button>
 {row.po_released&&<button type="button" className={button} onClick={()=>setOrderView("dispatch")}>{row.po_email_date?"View vendor email record":"Record vendor email"}</button>}
 </div>}
 </section>}
 {row.blocker?<p role="status" className="rounded-lg bg-amber-50 p-3 text-sm text-amber-900">{row.blocker}</p>:row.state==="ready"&&data?.can_write?<AwardForm row={row} data={data} url={url} saved={()=>{setRevision(v=>v+1);window.dispatchEvent(new CustomEvent("purchase-progress-saved",{detail:project}))}}/>:row.state==="ready"?<p className="text-sm">Confirm the procurement owner and resolver to prepare the approved items for LOI release. No new quotation or Finance decision is needed.</p>:<details className="rounded-xl border border-slate-200 p-4 dark:border-slate-700"><summary className="cursor-pointer text-sm font-semibold">{row.lump_sum&&row.state==="loi_pending"?"Record group LOI dispatch":"Awarded items & vendor dispatch"}</summary><div className="mt-4"><DataGrid<Package> label="Awarded items" rows={row.packages} columns={[{key:"description",label:"Item",value:p=>p.description},{key:"quantity",label:"Quantity",value:p=>`${p.quantity} ${p.uom}`},{key:"state",label:"LOI status",value:p=>p.state==="released"?"Released":"Awaiting dispatch"},{key:"reference",label:"LOI reference",value:p=>p.loi_reference||"Not released"}]} actions={p=>(!row.lump_sum||p.id===row.packages[0]?.id)&&<GridAction kind="view" label={row.lump_sum?"View group LOI":`View LOI ${p.description}`} onClick={()=>setPkg(p)}/>}/></div></details>}
 {row.state==="loi_released"&&<div className="flex justify-end"><Link className={primary} href={`/dashboard?screen=purchase-fms&project=${project}&step=PUR-06`}>Continue to technical documents</Link></div>}
 </section></RecordDrawer>}
 {row?.packages[0]&&orderView&&<RecordDrawer title={orderView==="dispatch"?"Vendor PO email and acceptance":"Lump-sum purchase order"} wide extraWide onClose={()=>{setOrderView(null);setRevision(v=>v+1)}}>
 {orderView==="dispatch"?<AcceptanceWorkspace project={project} packageId={row.packages[0].id}/>:<PurchaseOrderWorkspace project={project} packageId={row.packages[0].id} mode={orderView}/>}
 </RecordDrawer>}
 {pkg&&<RecordDrawer title={`${row?.vendor??"Vendor"} · LOI`} wide extraWide onClose={()=>{setPkg(null);setRevision(v=>v+1)}}><SourcingWorkspace project={project} packageId={pkg.id}/></RecordDrawer>}
 </section>
}
function AwardForm({row,data,url,saved}:{row:Award;data:Workspace;url:string;saved:()=>void}){
 const[busy,setBusy]=useState(false),[error,setError]=useState("");
 async function submit(e:SubmitEvent<HTMLFormElement>){e.preventDefault();const form=e.currentTarget;const f=new FormData(form);setBusy(true);setError("");try{const r=await fetch(url,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({attempt_id:row.id,doer_id:f.get("doer_id"),resolver_id:f.get("resolver_id"),planned_date:f.get("planned_date"),reason:f.get("reason")})});const b=await r.json();if(!r.ok){if(!displayServerErrors(form,b))setError(serverErrorMessage(b,"Cannot prepare this award"));return}saved()}catch{setError("Cannot confirm saved state. Refresh before retrying; existing awards are reused.")}finally{setBusy(false)}}
 return <ValidatedForm onSubmit={submit} className="space-y-4"><p className="text-sm">Creates the released item records and carries forward the existing Finance approval. Record actual LOI dispatch separately.</p><fieldset disabled={busy} className="grid gap-4 sm:grid-cols-2">{([['doer_id','Procurement owner','can_execute'],['resolver_id','Problem resolver','can_resolve']] as const).map(([name,label,permission])=><ValidatedLabel key={name}>{label}<ValidatedSelect required name={name} defaultValue="" className={input}><option value="">Choose a user</option>{data.members.filter(m=>m[permission]).map(m=><option key={m.id} value={m.id}>{m.label}</option>)}</ValidatedSelect></ValidatedLabel>)}<ValidatedLabel>Planned date<ValidatedInput required name="planned_date" type="date" className={input}/></ValidatedLabel><ValidatedLabel className="sm:col-span-2">Handoff note<ValidatedTextarea required name="reason" maxLength={2000} className={input}/></ValidatedLabel><div className="flex justify-end sm:col-span-2"><button className={primary}>{busy?"Preparing…":"Prepare approved award"}</button></div></fieldset>{error&&<p role="alert">{error}</p>}</ValidatedForm>
}
