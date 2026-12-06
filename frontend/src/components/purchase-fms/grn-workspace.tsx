"use client";

import { useEffect, useState } from "react";
import { DataGrid, GridAction } from "@/components/ui/data-grid";
import { RecordDrawer } from "@/components/ui/record-drawer";
import { read } from "./data";
import { grnLabels, type GRNData, type GRNRecord } from "./grn-model";
import { PurchaseSectionHeader } from "./purchase-layout";

type Summary = {
  id: string;
  package_id: string;
  code: string;
  description: string;
  status: "pending" | "issued";
  grn_number: string;
  grn_date: string;
};

export function GRNArchive({ project }: { project: string }) {
  const [rows, setRows] = useState<Summary[] | null>(null);
  const [error, setError] = useState("");
  const [selected, setSelected] = useState<string | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    read<Summary[]>(`/api/purchase-fms/projects/${project}/grn-archive`, controller.signal)
      .then(data => { if (!controller.signal.aborted) setRows(data.map(row=>({...row,id:row.package_id}))); })
      .catch(error => { if (!controller.signal.aborted) setError(error.message); });
    return () => controller.abort();
  }, [project]);

  return <section className="space-y-4">
    <PurchaseSectionHeader title="GRN archive" description="View existing GRN inwarding and warranty records."/>
    {error && <p role="alert">{error}</p>}
    {!error && <DataGrid<Summary> label="Archived GRN records" rows={rows ?? []}
      loading={rows === null} initialSort="grn_date" columns={[
        {key:"grn_number",label:"GRN",value:row=>row.grn_number||"Pending"},
        {key:"grn_date",label:"GRN date",value:row=>row.grn_date},
        {key:"item",label:"Item",value:row=>row.description},
        {key:"status",label:"Recorded status",value:row=>grnLabels[row.status]},
      ]} actions={row=><GridAction kind="view" label={`View GRN ${row.grn_number||row.code}`} onClick={()=>setSelected(row.package_id)}/>}/>}
    {selected && <RecordDrawer title="Archived GRN and Warranty" wide onClose={()=>setSelected(null)}>
      <ArchiveRecord project={project} packageId={selected}/>
    </RecordDrawer>}
  </section>;
}

function ArchiveRecord({ project, packageId }: { project: string; packageId: string }) {
  const [data, setData] = useState<GRNData | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    read<GRNData>(`/api/projects/${project}/purchase-workflow/${packageId}/grn`, controller.signal)
      .then(result => { if (!controller.signal.aborted) setData(result); })
      .catch(error => { if (!controller.signal.aborted) setError(error.message); });
    return () => controller.abort();
  }, [project, packageId]);

  if (error) return <p role="alert">{error}</p>;
  if (!data?.record) return <p role="status">Loading GRN…</p>;
  return <section className="space-y-4">
    <GRNDetails record={data.record}/>
    {data.history.length > 1 && <details>
      <summary className="cursor-pointer font-semibold">Record history</summary>
      <ul className="mt-2 space-y-3">{data.history.map(event => <li key={event.id} className="rounded-lg border p-3">
        <details>
          <summary className="cursor-pointer">{event.reason} · {new Date(event.at).toLocaleString("en-IN")}</summary>
          <GRNDetails record={event.after}/>
        </details>
      </li>)}</ul>
    </details>}
  </section>;
}

function GRNDetails({ record }: { record: GRNRecord }) {
  const g = record.grn;
  const fields = [
    ["GRN",g.grn_number], ["Date",g.grn_date], ["Status",grnLabels[g.status]], ["PO",record.source_snapshot.number],
    ["Item",record.source_snapshot.description], ["Received",`${g.received_qty} ${g.uom}`],
    ["Accepted",`${g.accepted_qty} ${g.uom}`], ["Rejected",`${g.rejected_qty} ${g.uom}`],
    ["Store keeper",g.store_keeper_name], ["Remarks",g.remarks], ["Warranty reference",g.warranty_ref],
    ["Warranty valid until",g.warranty_valid_until], ["Document reference",g.file_name],
  ];
  return <dl className="grid gap-3 sm:grid-cols-2">{fields.map(([label,value])=><div className="min-w-0" key={label}>
    <dt className="font-semibold">{label}</dt><dd className="whitespace-pre-wrap break-words">{value||"Not recorded"}</dd>
  </div>)}</dl>;
}
