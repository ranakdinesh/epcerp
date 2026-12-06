"use client";

import { useEffect, useState } from "react";
import { ValidatedLabel, ValidatedSelect } from "@/components/ui/validated-controls";
import { read } from "./data";
import { PurchaseSectionHeader } from "./purchase-layout";
import { ReceiptWorkspace } from "./receipt-workspace";

type Assignment = { project_id: string; project_name: string; project_number: string; package_id: string; code: string; description: string };
const select = "mt-1 block min-h-12 w-full rounded-lg border border-slate-300 px-3 py-2";

export function AssignedReceipts() {
  const [rows, setRows] = useState<Assignment[] | null>(null);
  const [error, setError] = useState("");
  const [project, setProject] = useState("");
  const [pkg, setPackage] = useState("");

  useEffect(() => {
    const controller = new AbortController();
    read<Assignment[]>("/api/purchase-fms/assigned-receipts", controller.signal)
      .then(result => { if (!controller.signal.aborted) setRows(result); })
      .catch(error => { if (!controller.signal.aborted) setError(error.message); });
    return () => controller.abort();
  }, []);

  const projects = [...new Map((rows ?? []).map(row => [row.project_id, row])).values()];
  const packages = (rows ?? []).filter(row => row.project_id === project);

  return <div className="mx-auto w-full max-w-3xl space-y-5">
    <PurchaseSectionHeader title="Site Material Receipts"/>
    {error && <p role="alert">{error}</p>}
    {!rows && !error && <p role="status">Loading assigned projects…</p>}
    {rows?.length === 0 && <p role="status">You have no assigned material receipt work packages.</p>}
    {projects.length > 0 && <div className="grid gap-3 sm:grid-cols-2">
      <ValidatedLabel className="min-w-0">Assigned project
        <ValidatedSelect className={select} value={project} onChange={event => { setProject(event.target.value); setPackage(""); }}>
          <option value="">Choose a project</option>
          {projects.map(row => <option key={row.project_id} value={row.project_id}>{row.project_number} · {row.project_name}</option>)}
        </ValidatedSelect>
      </ValidatedLabel>
      {project && <ValidatedLabel className="min-w-0">Material work package
        <ValidatedSelect className={select} value={pkg} onChange={event => setPackage(event.target.value)}>
          <option value="">Choose a package</option>
          {packages.map(row => <option key={row.package_id} value={row.package_id}>{row.code} · {row.description}</option>)}
        </ValidatedSelect>
      </ValidatedLabel>}
    </div>}
    {project && pkg && <ReceiptWorkspace key={pkg} project={project} packageId={pkg}/>}
  </div>;
}
