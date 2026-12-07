"use client";

import { useEffect, useState, type SubmitEvent } from "react";
import { ValidatedForm, ValidatedInput, ValidatedLabel } from "@/components/ui/validated-controls";
import { serverErrorMessage } from "@/components/ui/server-field-errors";
import { read } from "./data";
import { PurchaseSectionHeader } from "./purchase-layout";
import type { EngineerData, EngineerFile } from "./engineer-model";

const primary = "min-h-12 w-full rounded-lg bg-blue-700 px-4 py-2 font-semibold text-white disabled:opacity-50 sm:w-auto";
const secondary = "min-h-12 w-full rounded-lg border px-4 py-2 font-semibold disabled:opacity-50 sm:w-auto";
const input = "mt-1 block min-h-12 w-full min-w-0 rounded-lg border px-3 py-2";

export function EngineerWorkspace({ project, packageId }: { project: string; packageId: string }) {
  const url = `/api/projects/${project}/purchase-workflow/${packageId}/engineer-confirmation`;
  const [data, setData] = useState<EngineerData | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [reload, setReload] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    read<EngineerData>(url, controller.signal)
      .then(result => { if (!controller.signal.aborted) { setData(result); setError(""); } })
      .catch(error => { if (!controller.signal.aborted) setError(error.message); });
    return () => controller.abort();
  }, [url, reload]);

  function currentVersions() {
    return { version: data?.record?.version ?? 0, receipt_version: data?.source.receipt_version };
  }

  async function send(path: string, operation: string, payload: FormData | object, success: string) {
    if (busy) return false;
    setBusy(operation);
    setError("");
    setNotice("");
    try {
      const result = await fetch(url + path, { method: "POST",
        ...(payload instanceof FormData ? { body: payload }
          : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) }),
      });
      const body = await result.json();
      if (!result.ok) throw new Error(serverErrorMessage(body, "Could not save PE Site Confirmation."));
      setData(body);
      setNotice(success);
      window.dispatchEvent(new CustomEvent("purchase-progress-saved", { detail: project }));
      return true;
    } catch (error) {
      setError(error instanceof Error ? error.message : "Could not save PE Site Confirmation.");
      return false;
    } finally { setBusy(null); }
  }

  async function upload(event: SubmitEvent<HTMLFormElement>, kind: "report" | "supporting") {
    event.preventDefault();
    const form = event.currentTarget;
    const payload = new FormData(form);
    payload.set("reason", JSON.stringify({ ...currentVersions(), kind }));
    if (await send("/uploads", kind, payload, kind === "report" ? "Site confirmation report uploaded." : "Supporting document uploaded."))
      form.reset();
  }

  const fileLink = (file: EngineerFile) =>
    <a className="break-all font-semibold underline" href={`${url}/files/${file.id}`}>{file.name}</a>;
  const canUpload = data?.actions.includes("record");
  const record = data?.record;

  return <section className="mx-auto w-full max-w-3xl space-y-4">
    <PurchaseSectionHeader title="PE Site Confirmation"
      description={data?.source.number ? `${data.source.number} · ${data.source.description}` : undefined}/>
    {error && <p role="alert" className="rounded-lg border border-red-200 p-3 text-sm text-red-800">
      {error} <button type="button" className="ml-1 min-h-11 underline" onClick={()=>setReload(value=>value+1)}>Reload confirmation</button>
    </p>}
    {notice && <p role="status">{notice}</p>}
    {!data && !error && <p role="status">Loading PE Site Confirmation…</p>}
    {data?.source.blockers.length ? <ul role="status" className="list-disc space-y-1 pl-5 text-sm">
      {data.source.blockers.map((blocker,index)=><li key={index}>{blocker}</li>)}
    </ul> : null}
    {data?.source.arrival_date && <p className="text-sm">Material received {data.source.arrival_date.split("-").reverse().join("-")}
      {data.source.receiving_officer && ` · ${data.source.receiving_officer}`}</p>}

    {data?.completed && record && <div className="space-y-2 rounded-xl border p-4">
      <p role="status" className="font-semibold">Done</p>
      <p className="text-sm">Confirmed by {record.confirmation.engineer_name} on {record.confirmation.confirmation_date.split("-").reverse().join("-")}.</p>
      {record.confirmation.designation && <p className="text-sm">Designation {record.confirmation.designation}</p>}
      {record.confirmation.mbook_ref && <p className="text-sm">M-Book reference {record.confirmation.mbook_ref}</p>}
      {record.confirmation.work_package_ref && <p className="text-sm">Work package reference {record.confirmation.work_package_ref}</p>}
      {record.confirmation.remarks && <p className="text-sm">{record.confirmation.remarks}</p>}
      {record.source_snapshot.grn_number && <p className="text-sm">Historical GRN {record.source_snapshot.grn_number}</p>}
    </div>}

    {(canUpload || record?.report || !!record?.supporting_documents?.length) && <div className="space-y-4">
      <section className="space-y-2 rounded-xl border p-4">
        <h3 className="font-semibold">Site confirmation report</h3>
        {record?.report && <p className="text-sm">{fileLink(record.report)}</p>}
        {canUpload && <ValidatedForm className="space-y-2" onSubmit={event=>upload(event,"report")}>
          <ValidatedLabel>{record?.report ? "Select replacement report" : "Select report"} <ValidatedInput
            className={input} name="file" type="file" accept=".pdf,.png,.jpg,.jpeg" required disabled={!!busy}/>
          </ValidatedLabel>
          <button type="submit" className={secondary} disabled={!!busy}>{busy==="report" ? "Uploading…" : "Upload report"}</button>
        </ValidatedForm>}
      </section>
      <section className="space-y-2 rounded-xl border p-4">
        <h3 className="font-semibold">Supporting documents (optional)</h3>
        {!!record?.supporting_documents?.length && <ul className="space-y-1 text-sm">
          {record.supporting_documents.map(file=><li key={file.id}>{fileLink(file)}</li>)}
        </ul>}
        {canUpload && <ValidatedForm className="space-y-2" onSubmit={event=>upload(event,"supporting")}>
          <ValidatedLabel>Select supporting document <ValidatedInput className={input}
            name="file" type="file" accept=".pdf,.png,.jpg,.jpeg" required disabled={!!busy}/></ValidatedLabel>
          <button type="submit" className={secondary} disabled={!!busy}>{busy==="supporting" ? "Uploading…" : "Upload supporting document"}</button>
        </ValidatedForm>}
      </section>
    </div>}

    {data && !data.completed && canUpload && <div className="space-y-2">
      <p className="text-sm" id="pe-done-help">{data.assigned
        ? record?.report ? "Marking Done makes this package eligible for Accounts acceptance." : "Upload the site confirmation report before clicking Done."
        : "Only the assigned Project Engineer can mark Done."}</p>
      <button type="button" className={primary} disabled={!!busy || !data.can_complete} aria-describedby="pe-done-help"
        onClick={()=>void send("/complete","done",currentVersions(),"PE Site Confirmation marked Done.")}>{busy==="done" ? "Saving…" : "Done"}</button>
    </div>}
    {!!data?.history.length && data.history.some(event=>event.after.revision !== record?.revision) && <details className="rounded-xl border p-4 text-sm">
      <summary className="cursor-pointer font-semibold">Earlier confirmation revisions</summary>
      <ul className="mt-2 space-y-2">{data.history.filter(event=>event.after.revision !== record?.revision).map(event=><li key={event.id}>
        <p>Revision {event.after.revision} · {event.reason}</p>
        {event.after.report && fileLink(event.after.report)}
        {event.after.supporting_documents?.map(file=><p key={file.id}>{fileLink(file)}</p>)}
      </li>)}</ul>
    </details>}
    {data?.actions.includes("revise") && !data.completed && <button type="button" className={secondary} disabled={!!busy} onClick={()=>void send("","revision",
      {version:record?.version??0,action:"revise",reason:"Start PE Site Confirmation for the current receipt"},"Confirmation updated to the current site receipt.")}>
      Start confirmation for the current receipt
    </button>}
  </section>;
}
