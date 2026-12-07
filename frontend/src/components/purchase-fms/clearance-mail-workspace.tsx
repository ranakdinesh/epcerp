"use client";

import { useEffect, useState, type FormEvent } from "react";
import Link from "next/link";
import { ValidatedForm, ValidatedInput, ValidatedLabel, ValidatedTextarea } from "@/components/ui/validated-controls";
import { PurchaseSectionHeader } from "./purchase-layout";
import { read } from "./data";

type File = { id: string; name: string };
type Preview = { id: string; sender: { name: string; email: string }; recipient: string; subject: string; html: string; files: File[] };
type Workspace = {
  version: number;
  ready: boolean;
  can_record: boolean;
  can_send: boolean;
  send_problem: string;
  needs_check: boolean;
  in_flight: boolean;
  today: string;
  issued_date: string;
  po: string;
  item: string;
  files: File[];
  defaults: { subject: string; body: string };
  mail: {
    method: "legacy" | "erp" | "manual";
    state: "sent" | "rejected" | "sending" | "unconfirmed";
    recipient: string;
    subject: string;
    sent_date: string | null;
    reference: string;
  } | null;
};

const button = "inline-flex min-h-11 items-center justify-center rounded-xl border border-slate-300 px-4 py-2 text-sm font-semibold disabled:opacity-50";
const primary = `${button} border-transparent bg-blue-700 text-white`;
const input = "block w-full rounded-lg border border-slate-300 px-3 py-2";

async function post<T>(url: string, payload: unknown): Promise<T> {
  const response = await fetch(url, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload),
  });
  const body = await response.json();
  if (!response.ok) {
    const detail = body.detail;
    throw new Error(typeof detail === "string" ? detail : Array.isArray(detail)
      ? detail.map(error => error.msg).join(" ") : "Unable to save the client email.");
  }
  return body;
}

export function ClearanceMailWorkspace({ project, packageId }: { project: string; packageId: string }) {
  const url = `/api/projects/${project}/purchase-workflow/${packageId}/client-clearance/mail`;
  const [data, setData] = useState<Workspace | null>(null);
  const [mode, setMode] = useState<"erp" | "manual">("erp");
  const [preview, setPreview] = useState<Preview | null>(null);
  const [recipient, setRecipient] = useState("");
  const [subject, setSubject] = useState("");
  const [message, setMessage] = useState("");
  const [date, setDate] = useState("");
  const [reference, setReference] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [reload, setReload] = useState(0);

  useEffect(() => {
    const abort = new AbortController();
    read<Workspace>(url, abort.signal).then(workspace => {
      if (abort.signal.aborted) return;
      setData(workspace);
      setSubject(workspace.defaults.subject);
      setMessage(workspace.defaults.body);
      setMode(workspace.needs_check ? "manual" : "erp");
    }).catch(error => { if (!abort.signal.aborted) setError(error.message); });
    return () => abort.abort();
  }, [url, reload]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!data || pending) return;
    setPending(true);
    setError("");
    const common = { version: data.version, recipient, subject };
    const action = mode === "manual" ? "manual" : preview ? "send" : "preview";
    try {
      if (action === "preview") {
        setPreview(await post<Preview>(`${url}/preview`, { ...common, body: message }));
      } else {
        const updated = await post<Workspace>(`${url}/${action}`, mode === "manual"
          ? { ...common, sent_date: date, reference, confirmed }
          : { ...common, body: message, preview: preview?.id });
        setData(updated);
        setPreview(null);
        if (updated.mail?.state === "rejected")
          setError("The email service rejected the message. Review the details or record a manually sent email.");
        if (updated.needs_check) setMode("manual");
        if (updated.mail?.state === "sent") window.dispatchEvent(new CustomEvent("purchase-progress-saved", { detail: project }));
      }
    } catch (error) {
      setError(error instanceof Error ? error.message : "Unable to save the client email.");
      if (action === "send") setPreview(null);
    } finally {
      setPending(false);
    }
  }

  const refresh = () => {
    setError("");
    setPreview(null);
    setReload(value => value + 1);
  };
  const fileList = (files: File[]) => <ul className="space-y-1 text-sm">{files.map(file =>
    <li key={file.id}><a className="font-semibold underline" href={`${url}/files/${file.id}`}>{file.name}</a></li>
  )}</ul>;

  return <section className="space-y-4">
    <PurchaseSectionHeader title="Mail to Client for Dispatch Clearance" description={data?.po ? `${data.po} · ${data.item}` : undefined}/>
    {error && <div role="alert" className="rounded-lg border border-red-200 p-3 text-sm text-red-800">
      {error} <button type="button" className="ml-2 underline" onClick={refresh}>Reload status</button>
    </div>}
    {!data && !error && <p role="status">Loading client email…</p>}
    {data?.mail?.state === "sent" ? <div className="space-y-3">
      <p role="status" className="font-semibold">Done</p>
      {data.mail.method === "legacy" ? <p>Client clearance was recorded before this email step was introduced.</p> : <dl className="grid gap-2 sm:grid-cols-[max-content_1fr]">
        <dt className="font-semibold">Sent date</dt><dd>{data.mail.sent_date?.split("-").reverse().join("-")}</dd>
        <dt className="font-semibold">Method</dt><dd>{data.mail.method === "erp" ? "Sent from ERP" : "Sent manually"}</dd>
        <dt className="font-semibold">To</dt><dd>{data.mail.recipient}</dd>
        <dt className="font-semibold">Subject</dt><dd>{data.mail.subject}</dd>
        {data.mail.reference && <><dt className="font-semibold">Email reference</dt><dd className="break-all">{data.mail.reference}</dd></>}
      </dl>}
      <Link className={button} href={`/dashboard?screen=purchase-fms&project=${project}&step=PUR-15`}>Open Dispatch Clearance (Client)</Link>
    </div> : data && <>
      {!data.ready && <p role="status">Complete Supporting Documents for Dispatch Clearance for this package first.</p>}
      {data.in_flight && <p role="status">ERP is sending this email. <button type="button" className="underline" onClick={refresh}>Refresh status</button></p>}
      {data.ready && !data.can_record && !data.in_flight && <p role="status">The assigned client-clearance owner can record or send the email.</p>}
      {data.can_record && <ValidatedForm className="space-y-4" onSubmit={submit}>
        <fieldset className="flex flex-wrap gap-4" disabled={pending}>
          <legend className="mb-2 font-semibold">Email method</legend>
          <ValidatedLabel><ValidatedInput className="mr-2" type="radio" name="mail-method" checked={mode === "erp"} onChange={() => { setMode("erp"); setPreview(null); }}/>Send from ERP</ValidatedLabel>
          <ValidatedLabel><ValidatedInput className="mr-2" type="radio" name="mail-method" checked={mode === "manual"} onChange={() => { setMode("manual"); setPreview(null); }}/>Record manually sent email</ValidatedLabel>
        </fieldset>
        {data.needs_check && <p role="alert" className="rounded-lg bg-amber-50 p-3 text-sm text-amber-950">The earlier ERP send could not be confirmed. Check whether it was sent before sending another copy.</p>}
        {preview ? <section className="space-y-3 rounded-xl border border-slate-300 p-4" aria-label="Email preview">
          <h3 className="font-semibold">Email preview</h3>
          {preview.sender.email && <p><strong>From</strong> {preview.sender.name} · {preview.sender.email}</p>}
          <p><strong>To</strong> {preview.recipient}</p>
          <p><strong>Subject</strong> {preview.subject}</p>
          <iframe className="h-[30rem] w-full rounded-lg border" title="Dispatch clearance email preview" sandbox="" srcDoc={preview.html}/>
          {preview.files.length > 0 && <><h4 className="font-semibold">Attachments</h4>{fileList(preview.files)}</>}
          {data.send_problem && <p role="status" className="text-sm">{data.send_problem}</p>}
          <div className="flex flex-wrap gap-2">
            <button type="button" className={button} disabled={pending} onClick={() => setPreview(null)}>Edit email</button>
            <button type="submit" className={primary} disabled={pending || !data.can_send}>{pending ? "Sending…" : "Send email"}</button>
          </div>
        </section> : <fieldset className="space-y-4" disabled={pending}>
          <ValidatedLabel className="block space-y-1">Client email <ValidatedInput className={input} type="email" required maxLength={254} value={recipient} onChange={event => setRecipient(event.target.value)}/></ValidatedLabel>
          <ValidatedLabel className="block space-y-1">Subject <ValidatedInput className={input} required maxLength={250} value={subject} onChange={event => setSubject(event.target.value)}/></ValidatedLabel>
          {mode === "erp" ? <>
            <ValidatedLabel className="block space-y-1">Message <ValidatedTextarea className={input} required maxLength={8000} rows={12} value={message} onChange={event => setMessage(event.target.value)}/></ValidatedLabel>
            {data.send_problem && <p role="status" className="text-sm">{data.send_problem}</p>}
            <button type="submit" className={primary}>{pending ? "Loading preview…" : "Preview email"}</button>
          </> : <>
            <ValidatedLabel className="block space-y-1">Email sent date <ValidatedInput className={input} type="date" required min={data.issued_date} max={data.today} value={date} onChange={event => setDate(event.target.value)}/></ValidatedLabel>
            <ValidatedLabel className="block space-y-1">Sent-message reference {data.needs_check ? "(required)" : "(optional)"} <ValidatedInput className={input} maxLength={1000} required={data.needs_check} value={reference} onChange={event => setReference(event.target.value)}/></ValidatedLabel>
            {data.needs_check && <ValidatedLabel className="block"><ValidatedInput type="checkbox" className="mr-2" required checked={confirmed} onChange={event => setConfirmed(event.target.checked)}/>I verified that the email was sent.</ValidatedLabel>}
            {data.files.length > 0 && <><h3 className="font-semibold">Supporting documents</h3>{fileList(data.files)}</>}
            <button type="submit" className={primary}>{pending ? "Saving…" : "Record sent email"}</button>
          </>}
        </fieldset>}
      </ValidatedForm>}
    </>}
  </section>;
}
