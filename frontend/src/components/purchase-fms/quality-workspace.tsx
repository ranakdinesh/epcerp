"use client";

import { useEffect, useRef, useState } from "react";
import { ValidatedInput } from "@/components/ui/validated-controls";
import { PurchaseSectionHeader } from "./purchase-layout";

type SupportWorkspace = {
  version: number;
  done: boolean;
  done_at: string | null;
  can_upload: boolean;
  can_complete: boolean;
  source: { number: string; supplier_name: string; description: string; blockers: string[] };
  files: { id: string; name: string }[];
  existing_references: { title: string; cert_number: string; file_name: string }[];
};

const button = "inline-flex min-h-11 items-center justify-center rounded-xl border border-slate-300 px-4 py-2 text-sm font-semibold disabled:opacity-50";
const primary = `${button} border-transparent bg-blue-700 text-white`;

function errorMessage(value: { detail?: unknown }) {
  if (typeof value.detail === "string") return value.detail;
  if (Array.isArray(value.detail)) return value.detail.map(error => String(error.msg)).join(" ");
  return "Could not save supporting documents. Refresh before retrying.";
}

export function QualityWorkspace({ project, packageId }: { project: string; packageId: string }) {
  const url = `/api/projects/${project}/purchase-workflow/${packageId}/quality/support`;
  const fileInput = useRef<HTMLInputElement>(null);
  const [data, setData] = useState<SupportWorkspace | null>(null);
  const [error, setError] = useState("");
  const [pending, setPending] = useState<"upload" | "done" | null>(null);
  const [notice, setNotice] = useState("");

  useEffect(() => {
    const abort = new AbortController();
    fetch(url, { cache: "no-store", signal: abort.signal })
      .then(async response => {
        const body = await response.json();
        if (!response.ok) throw new Error(errorMessage(body));
        if (!abort.signal.aborted) { setData(body); setError(""); }
      })
      .catch(error => { if (!abort.signal.aborted) setError(error.message); });
    return () => abort.abort();
  }, [url]);

  async function save(file?: File) {
    if (!data || pending) return;
    setPending(file ? "upload" : "done");
    setError("");
    setNotice("");
    try {
      const command = JSON.stringify({ version: data.version });
      let response: Response;
      if (file) {
        const form = new FormData();
        form.set("file", file);
        form.set("reason", command);
        response = await fetch(url + "/upload", { method: "POST", body: form });
      } else {
        response = await fetch(url, { method: "POST", body: command, headers: { "Content-Type": "application/json" } });
      }
      const body = await response.json();
      if (!response.ok) throw new Error(errorMessage(body));
      setData(body);
      setNotice(file ? "Supporting document uploaded." : "Supporting documents marked Done.");
      window.dispatchEvent(new CustomEvent("purchase-progress-saved", { detail: project }));
    } catch (error) {
      setError(error instanceof Error ? error.message : "Could not save supporting documents.");
    } finally {
      setPending(null);
    }
  }

  return <section className="space-y-4">
    <PurchaseSectionHeader title="Supporting Documents for Dispatch Clearance"
      description={data?.source.number ? `${data.source.number} · ${data.source.supplier_name}` : undefined}/>
    {error && <p role="alert" className="rounded-lg border border-red-200 p-3 text-sm text-red-800">{error}</p>}
    {!data && !error && <p role="status">Loading supporting documents…</p>}
    {data && <>
      <p className="text-sm">{data.source.description}</p>
      {data.source.blockers.length > 0 && <p role="alert" className="text-sm">{data.source.blockers.join(" · ")}</p>}
      <p role="status" className="text-sm font-semibold">
        {data.done ? "Done" : "Pending"}{data.done_at && ` · ${new Date(data.done_at).toLocaleString("en-IN", { timeZone: "Asia/Kolkata" })}`}
      </p>
      {notice && <p role="status" className="text-sm">{notice}</p>}
      {data.files.length > 0 && <ul className="divide-y rounded-xl border">
        {data.files.map(file => <li key={file.id} className="px-4 py-3 text-sm">
          <a className="break-all underline" href={`${url}/files/${file.id}`}>{file.name}</a>
        </li>)}
      </ul>}
      {data.existing_references.length > 0 && <section className="space-y-2 text-sm">
        <h3 className="font-semibold">Existing certificate references</h3>
        <ul className="space-y-1">
          {data.existing_references.map(reference => <li key={reference.title}>
            {[reference.title, reference.cert_number, reference.file_name].filter(Boolean).join(" · ")}
          </li>)}
        </ul>
      </section>}
      {!data.done && (data.can_upload || data.can_complete) && <>
        <p id="dispatch-support-help" className="text-sm">Upload at least one PDF, PNG or JPEG before marking Done.</p>
        <ValidatedInput ref={fileInput} type="file" accept="application/pdf,image/png,image/jpeg" className="hidden" onChange={event => {
          const file = event.currentTarget.files?.[0];
          event.currentTarget.value = "";
          if (file) void save(file);
        }}/>
        <div className="flex flex-wrap gap-3">
          <button type="button" className={button} disabled={!data.can_upload || !!pending}
            onClick={() => fileInput.current?.click()}>{pending === "upload" ? "Uploading…" : "Upload"}</button>
          <button type="button" className={primary} disabled={!data.can_complete || !!pending}
            aria-describedby="dispatch-support-help" onClick={() => void save()}>{pending === "done" ? "Saving…" : "Done"}</button>
        </div>
      </>}
    </>}
  </section>;
}
