"use client";

import { useEffect, useState, type SubmitEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { UserIdentity } from "@/components/personal-profile";
import { ValidatedForm, ValidatedInput, ValidatedLabel } from "@/components/ui/validated-controls";
import { displayServerErrors } from "@/components/ui/server-field-errors";
import { clearanceReceiptCommand, type ClearanceReceipt } from "./client-clearance-model";
import { read } from "./data";
import { PurchaseSectionHeader } from "./purchase-layout";

const button = "inline-flex min-h-11 items-center rounded-xl border border-slate-300 px-4 py-2 text-sm font-semibold disabled:opacity-50";
const primary = `${button} border-transparent bg-blue-700 text-white`;

export function ClientClearanceWorkspace({ project, packageId }: { project: string; packageId: string }) {
  const router = useRouter();
  const url = `/api/projects/${project}/purchase-workflow/${packageId}/client-clearance`;
  const dispatchUrl = `/dashboard?${new URLSearchParams({ screen: "purchase-fms", project, step: "PUR-16", package: packageId })}`;
  const [data, setData] = useState<ClearanceReceipt | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [refresh, setRefresh] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    read<ClearanceReceipt>(url + "/receipt", controller.signal)
      .then(result => { if (!controller.signal.aborted) { setData(result); setError(""); } })
      .catch(error => { if (!controller.signal.aborted) setError(error.message); });
    return () => controller.abort();
  }, [url, refresh]);

  async function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!data || busy) return;
    const form = event.currentTarget;
    const command = clearanceReceiptCommand(data, new FormData(form));
    setBusy(true);
    setError("");
    try {
      const response = await fetch(url + "/receipt", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(command),
      });
      const body = await response.json();
      if (!response.ok) {
        if (!displayServerErrors(form, body)) setError(typeof body.detail === "string" ? body.detail : "Unable to save client clearance.");
        return;
      }
      setData(body);
      window.dispatchEvent(new CustomEvent("purchase-progress-saved", { detail: project }));
      router.push(dispatchUrl);
    } catch {
      setError("Unable to confirm the save. Reload the clearance before trying again.");
    } finally {
      setBusy(false);
    }
  }

  return <section className="space-y-4">
    <PurchaseSectionHeader title="Dispatch Clearance (Client)" description={data?.po ? `${data.po} · ${data.item}` : undefined}/>
    {error && <div role="alert" className="rounded-lg border border-red-200 p-3 text-sm text-red-800">
      {error} <button type="button" className="ml-2 underline" onClick={() => setRefresh(value => value + 1)}>Reload clearance</button>
    </div>}
    {!data && !error && <p role="status">Loading client clearance…</p>}
    {data?.blockers.length ? <ul role="alert" className="list-disc space-y-1 pl-5 text-sm">
      {data.blockers.map((blocker, index) => <li key={index}>{blocker}</li>)}
    </ul> : null}
    {data?.completed && <div className="space-y-3">
      <p role="status" className="font-semibold">Done</p>
      <dl className="grid gap-2 text-sm sm:grid-cols-[max-content_1fr]">
        <dt className="font-semibold">{data.completed.by_email ? "Client email received" : "Client clearance date"}</dt>
        <dd>{data.completed.date.split("-").reverse().join("-")}</dd>
        <dt className="font-semibold">Recorded by</dt>
        <dd><UserIdentity id={data.completed.by} name="Clearance recorder"/></dd>
        <dt className="font-semibold">Recorded on</dt>
        <dd>{new Date(data.completed.at).toLocaleString("en-IN", { timeZone: "Asia/Kolkata" })}</dd>
      </dl>
      {data.completed.certificate && <a className="block text-sm underline" href={url + "/evidence"}>Download client clearance certificate</a>}
      <Link className={button} href={dispatchUrl}>Open Material Dispatch</Link>
    </div>}
    {data?.can_complete && <ValidatedForm onSubmit={submit} className="space-y-3">
      <ValidatedLabel className="block">Date the client clearance email was received
        <ValidatedInput className="mt-2 block min-h-11 w-full max-w-xs rounded-lg border border-slate-300 px-3 py-2"
          name="received_date" type="date" required min={data.earliest_date} max={data.today} disabled={busy}/>
      </ValidatedLabel>
      <button type="submit" className={primary} disabled={busy}>{busy ? "Saving…" : "Done"}</button>
    </ValidatedForm>}
    {data && !data.can_complete && !data.completed && !data.blockers.length &&
      <p role="status">The assigned client-clearance owner can record the receipt date.</p>}
  </section>;
}
