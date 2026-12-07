"use client";

import { useEffect, useState, type SubmitEvent } from "react";
import { ValidatedForm, ValidatedInput, ValidatedLabel } from "@/components/ui/validated-controls";
import { serverErrorMessage } from "@/components/ui/server-field-errors";
import { accountsCompletionCommand, type AccountsData, type AccountsRecord } from "./accounts-model";
import { read } from "./data";
import { PurchaseSectionHeader } from "./purchase-layout";

const primary = "min-h-12 w-full rounded-lg bg-blue-700 px-4 py-2 font-semibold text-white disabled:opacity-50 sm:w-auto";
const secondary = "min-h-12 w-full rounded-lg border px-4 py-2 font-semibold disabled:opacity-50 sm:w-auto";

function RecordedAcceptance({ record }: { record: AccountsRecord }) {
  return <dl className="grid gap-3 text-sm sm:grid-cols-[max-content_1fr]">
    <dt className="font-semibold">Completed by</dt><dd>{record.acceptance.officer_name}</dd>
    <dt className="font-semibold">Recorded on</dt>
    <dd><time dateTime={record.updated_at}>{new Date(record.updated_at).toLocaleString("en-IN", { timeZone: "Asia/Kolkata" })} IST</time></dd>
    {record.acceptance.voucher_ref && <><dt className="font-semibold">Voucher reference</dt>
      <dd className="break-words">{record.acceptance.voucher_ref}</dd></>}
    {record.acceptance.notes && <><dt className="font-semibold">Notes</dt>
      <dd className="whitespace-pre-wrap break-words">{record.acceptance.notes}</dd></>}
  </dl>;
}

export function AccountsWorkspace({ project, packageId }: { project:string; packageId:string }) {
  const url = `/api/projects/${project}/purchase-workflow/${packageId}/accounts-acceptance`;
  const [data, setData] = useState<AccountsData | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [reload, setReload] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    read<AccountsData>(url, controller.signal)
      .then(value => { if (!controller.signal.aborted) { setData(value); setError(""); } })
      .catch(error => { if (!controller.signal.aborted) setError(error.message); });
    return () => controller.abort();
  }, [url, reload]);

  async function save(path: string, payload: object, notice: string) {
    if (busy) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const response = await fetch(url + path, { method:"POST", headers:{"Content-Type":"application/json"}, body:JSON.stringify(payload) });
      const result = await response.json();
      if (!response.ok) throw new Error(serverErrorMessage(result, "Could not save Accounts Acceptance."));
      setData(result);
      setNotice(notice);
      window.dispatchEvent(new CustomEvent("purchase-progress-saved", { detail: project }));
    } catch (error) { setError(error instanceof Error ? error.message : "Could not save Accounts Acceptance."); }
    finally { setBusy(false); }
  }

  function complete(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (data) void save("/complete", accountsCompletionCommand(data, new FormData(event.currentTarget)), "Accounts Acceptance marked Done.");
  }

  const record = data?.record;
  const canComplete = data?.actions.includes("record");
  const previous = record?.acceptance.status==="accepted" ? record : data?.history.find(event=>event.after.acceptance.status==="accepted")?.after;

  return <section className="mx-auto w-full max-w-3xl space-y-4">
    <PurchaseSectionHeader title="Accounts Acceptance Confirmation"
      description={data?.source.number ? `${data.source.number} · ${data.source.description}` : undefined}/>
    {error && <p role="alert" className="rounded-lg border border-red-200 p-3 text-sm text-red-800">
      {error} <button type="button" className="ml-1 min-h-11 underline" onClick={()=>setReload(value=>value+1)}>Reload acceptance</button>
    </p>}
    {notice && <p role="status">{notice}</p>}
    {!data && !error && <p role="status">Loading Accounts Acceptance…</p>}
    {data?.source.blockers.length ? <ul role="status" className="list-disc space-y-1 pl-5 text-sm">
      {data.source.blockers.map((blocker,index)=><li key={index}>{blocker}</li>)}
    </ul> : null}
    {data?.source.engineer_name && <p className="text-sm">PE Site Confirmation by {data.source.engineer_name}
      {data.source.confirmation_date && ` · ${data.source.confirmation_date.split("-").reverse().join("-")}`}</p>}

    {data?.completed && record && <section className="space-y-3 rounded-xl border p-4">
      <p role="status" className="font-semibold">Done</p>
      <RecordedAcceptance record={record}/>
    </section>}

    {canComplete && <ValidatedForm key={record?.version ?? 0} onSubmit={complete} className="space-y-3">
      <ValidatedLabel className="block">Voucher reference (optional)
        <ValidatedInput name="voucher_ref" maxLength={200} defaultValue={record?.acceptance.voucher_ref ?? ""} disabled={busy}
          className="mt-1 block min-h-12 w-full min-w-0 rounded-lg border px-3 py-2"/>
      </ValidatedLabel>
      <button type="submit" className={primary} disabled={busy}>{busy ? "Saving…" : "Done"}</button>
    </ValidatedForm>}

    {data && !data.completed && data.actions.includes("revise") && <section className="space-y-2">
      <p className="text-sm">The PE confirmation changed. Start an updated acceptance to continue.</p>
      <button type="button" className={secondary} disabled={busy} onClick={()=>void save("",
        {version:record?.version??0,action:"revise",reason:"Update Accounts Acceptance for the current PE confirmation"},
        "Accounts Acceptance updated to the current PE confirmation.")}>Start updated acceptance</button>
    </section>}

    {data && !data.completed && !data.actions.length && !data.source.blockers.length &&
      <p role="status">An Accounts user with authority for this project can mark Done.</p>}
    {!data?.completed && previous && <details className="rounded-xl border p-4">
      <summary className="cursor-pointer font-semibold">Previous acceptance</summary>
      <div className="mt-2"><RecordedAcceptance record={previous}/></div>
    </details>}
  </section>;
}
