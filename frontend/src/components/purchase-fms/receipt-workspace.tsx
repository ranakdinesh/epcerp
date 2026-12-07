"use client";

import { useEffect, useState, type SubmitEvent } from "react";
import { EngineerWorkspace } from "./engineer-workspace";
import { UserIdentity } from "@/components/personal-profile";
import { ValidatedForm, ValidatedInput, ValidatedLabel, ValidatedSelect, ValidatedTextarea } from "@/components/ui/validated-controls";
import { serverErrorMessage } from "@/components/ui/server-field-errors";
import { read } from "./data";
import { PurchaseSectionHeader } from "./purchase-layout";

type Location = { latitude: number; longitude: number; accuracy: number; located_at: string };
type FileReference = { id: string; name: string };
type Proof = { file: File; location: Location };
type Receipt = {
  po: string; item: string; lr: string; uom: string; dispatch_date: string; today: string; blockers: string[];
  version: number; dispatch_version: number; expected: string; received: string; remaining: string;
  completed: boolean; can_open_engineer: boolean; legacy: boolean; can_receive: boolean; can_revise: boolean; can_upload_warranty: boolean;
  deliveries: { quantity: string; arrival_date: string; actor_id: string; recorded_at: string; photos: (FileReference & Location)[] }[];
  warranties: { file: FileReference; uploaded_at: string; uploaded_by_id: string }[];
};

const input = "mt-1 block min-h-12 w-full min-w-0 rounded-lg border border-slate-300 px-3 py-2";
const primary = "min-h-12 w-full rounded-lg bg-blue-700 px-4 py-2 font-semibold text-white disabled:opacity-50 sm:w-auto";
const secondary = "min-h-12 w-full rounded-lg border border-slate-300 px-4 py-2 font-semibold disabled:opacity-50 sm:w-auto";
const dayLabel = (date: string) => date.split("-").reverse().join("-");
const localTime = (time: string) => new Date(time).toLocaleString("en-IN", { timeZone: "Asia/Kolkata" });

function locatePhoto(): Promise<Location> {
  if (!window.isSecureContext || !navigator.geolocation)
    return Promise.reject(new Error("Open this page over HTTPS to capture a photo with its location."));
  return new Promise((resolve, reject) => navigator.geolocation.getCurrentPosition(position => {
    const { latitude, longitude, accuracy } = position.coords;
    resolve({ latitude, longitude, accuracy, located_at: new Date(position.timestamp).toISOString() });
  }, error => reject(new Error(error.code === 1
    ? "Allow location access for this site, then take the photo again."
    : "Could not get the device location. Turn on location services and try again.")),
  { enableHighAccuracy: true, maximumAge: 0, timeout: 15000 }));
}

async function preparePhoto(file: File) {
  if (["image/jpeg", "image/png"].includes(file.type) && file.size <= 2 * 1024 * 1024) return file;
  let image: ImageBitmap;
  try { image = await createImageBitmap(file); }
  catch { throw new Error("Could not open this photo. Use the camera in JPEG mode or select a JPEG or PNG."); }
  try {
    const scale = Math.min(1, 1600 / Math.max(image.width, image.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(image.width * scale));
    canvas.height = Math.max(1, Math.round(image.height * scale));
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Unable to prepare the photo. Try a smaller JPEG or PNG.");
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, "image/jpeg", 0.8));
    if (!blob || blob.size > 2 * 1024 * 1024) throw new Error("This photo is too large. Take it again at a lower resolution.");
    return new File([blob], file.name.replace(/\.[^.]+$/, "") + ".jpg", { type: "image/jpeg" });
  } finally { image.close(); }
}

function normalizedQuantity(value: string) {
  if (!/^\d+(?:\.\d+)?$/.test(value)) return "";
  const [whole, fraction = ""] = value.split(".");
  const integer = whole.replace(/^0+(?=\d)/, "");
  const decimals = fraction.replace(/0+$/, "");
  return decimals ? `${integer}.${decimals}` : integer;
}

export function ReceiptWorkspace({ project, packageId }: { project: string; packageId: string }) {
  const url = `/api/projects/${project}/purchase-workflow/${packageId}/site-receipt`;
  const [data, setData] = useState<Receipt | null>(null);
  const [showEngineer, setShowEngineer] = useState(false);
  const [quantity, setQuantity] = useState("");
  const [photos, setPhotos] = useState<Proof[]>([]);
  const [capturing, setCapturing] = useState(false);
  const [fixStatus, setFixStatus] = useState("");
  const [busy, setBusy] = useState<"delivery" | "warranty" | "revision" | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [refresh, setRefresh] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    read<Receipt>(url + "/deliveries", controller.signal)
      .then(value => { if (!controller.signal.aborted) { setData(value); setError(""); } })
      .catch(error => { if (!controller.signal.aborted) setError(error.message); });
    return () => controller.abort();
  }, [url, refresh]);

  function reloadReceipt() {
    setPhotos([]);
    setQuantity("");
    setFixStatus("");
    setRefresh(value => value + 1);
  }

  async function capture(file?: File) {
    if (!file || photos.length >= 5 || capturing) return;
    setCapturing(true);
    setError("");
    setFixStatus("Finding the device location…");
    try {
      const [location, photo] = await Promise.all([locatePhoto(), preparePhoto(file)]);
      setPhotos(prior => [...prior, { file: photo, location }]);
      setFixStatus("Photo added with location.");
    } catch (error) {
      setFixStatus("");
      setError(error instanceof Error ? error.message : "Could not capture a geotagged photo.");
    } finally { setCapturing(false); }
  }

  async function submitDelivery(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!data || busy || capturing) return;
    if (!photos.length) { setError("Take at least one proof photo with location before saving."); return; }
    const form = event.currentTarget;
    const fields = new FormData(form);
    const payload = new FormData();
    photos.forEach(({ file }, index) => payload.set(index === 0 ? "file" : `file_${index + 1}`, file));
    payload.set("reason", JSON.stringify({
      version: data.version, dispatch_version: data.dispatch_version,
      received_quantity: quantity, arrival_date: fields.get("arrival_date"),
      packages_received: Number(fields.get("packages_received") || 0),
      packages_condition: fields.get("packages_condition"),
      notes: fields.get("notes"), gate_entry_ref: fields.get("gate_entry_ref"),
      locations: photos.map(photo => photo.location),
    }));
    setBusy("delivery");
    setError("");
    setNotice("");
    try {
      const response = await fetch(url + "/deliveries", { method: "POST", body: payload });
      const result = await response.json();
      if (!response.ok) throw new Error(serverErrorMessage(result, "Could not record delivery."));
      setData(result);
      setPhotos([]);
      setFixStatus("");
      setQuantity("");
      form.reset();
      setNotice(result.completed ? "Receipt marked Done." : "Partial delivery saved. Remaining material is still pending.");
      window.dispatchEvent(new CustomEvent("purchase-progress-saved", { detail: project }));
    } catch (error) { setError(error instanceof Error ? error.message : "Could not confirm the save. Reload the receipt before retrying."); }
    finally { setBusy(null); }
  }

  async function uploadWarranty(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const form = event.currentTarget;
    const payload = new FormData(form);
    setBusy("warranty");
    setError("");
    setNotice("");
    try {
      const response = await fetch(url + "/warranty", { method: "POST", body: payload });
      const result = await response.json();
      if (!response.ok) throw new Error(serverErrorMessage(result, "Could not upload the warranty document."));
      setData(result);
      form.reset();
      setNotice("Warranty or supporting document uploaded.");
    } catch (error) { setError(error instanceof Error ? error.message : "Unable to confirm the warranty upload."); }
    finally { setBusy(null); }
  }

  async function revise() {
    if (!data || busy) return;
    setBusy("revision");
    setError("");
    try {
      const response = await fetch(url, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ version: data.version, action: "revise", reason: "Start receipt for the current dispatch revision" }),
      });
      if (!response.ok) throw new Error(serverErrorMessage(await response.json(), "Unable to start the updated receipt."));
      reloadReceipt();
    } catch (error) { setError(error instanceof Error ? error.message : "Unable to start the updated receipt."); }
    finally { setBusy(null); }
  }

  if (data?.can_open_engineer && showEngineer) return <section className="space-y-4">
    <button type="button" className={secondary} onClick={()=>setShowEngineer(false)}>Back to site receipt</button>
    <EngineerWorkspace project={project} packageId={packageId}/>
  </section>;

  const markingDone = data && normalizedQuantity(quantity) === data.remaining;
  return <section className="mx-auto w-full max-w-3xl space-y-5">
    <PurchaseSectionHeader title="Material Received at Site" description={data?.po ? `${data.po} · ${data.item}` : undefined}/>
    {error && <div role="alert" className="rounded-lg border border-red-200 p-3 text-sm text-red-800">
      {error} <button type="button" className="ml-1 min-h-11 underline" onClick={reloadReceipt}>Reload receipt</button>
    </div>}
    {notice && <p role="status" className="rounded-lg border border-green-200 p-3 text-sm">{notice}</p>}
    {!data && !error && <p role="status">Loading the receipt…</p>}
    {data?.blockers.length ? <ul role="status" className="list-disc space-y-1 pl-5">{data.blockers.map((blocker,index) => <li key={index}>{blocker}</li>)}</ul> : null}

    {!!data?.expected && data.expected !== "0" && <section className="space-y-3 rounded-xl border p-4">
      <p role="status" className="font-semibold">{data.completed ? "Done" : data.deliveries.length ? "Partial delivery" : "Awaiting receipt"}</p>
      <dl className="grid grid-cols-1 gap-3 text-sm min-[360px]:grid-cols-3">
        {([["Expected", data.expected], ["Received", data.received], ["Remaining", data.remaining]] as const).map(([label,value]) =>
          <div key={label} className="min-w-0"><dt>{label}</dt><dd className="break-words font-semibold">{value} {data.uom}</dd></div>)}
      </dl>
      {data.lr && <p className="text-sm">LR {data.lr} · Dispatched {dayLabel(data.dispatch_date)}</p>}
      {data.can_open_engineer && <button type="button" className={secondary}
        onClick={()=>setShowEngineer(true)}>Open PE Site Confirmation</button>}
      {data.legacy && <p className="text-sm">This receipt was completed before photo evidence was introduced.</p>}
    </section>}

    {data?.can_revise && <div className="space-y-2"><p>Dispatch details changed. Start a receipt for the current dispatch revision.</p>
      <button type="button" className={secondary} onClick={() => void revise()} disabled={!!busy}>Start updated receipt</button></div>}

    {data?.can_receive && <ValidatedForm key={`${data.dispatch_version}:${data.version}:${refresh}`} className="space-y-4 rounded-xl border p-4" onSubmit={submitDelivery}>
      <h3 className="font-semibold">Record delivery</h3>
      <fieldset className="grid min-w-0 gap-3 sm:grid-cols-2" disabled={!!busy}>
        <ValidatedLabel className="min-w-0">Quantity received in {data.uom}
          <ValidatedInput className={input} name="received_quantity" inputMode="decimal" required
            value={quantity} onChange={event => setQuantity(event.target.value)} pattern="[0-9]{1,12}(\.[0-9]{1,6})?"
            title="Enter the actual quantity received in this delivery"/>
        </ValidatedLabel>
        <ValidatedLabel className="min-w-0">Date received
          <ValidatedInput className={input} name="arrival_date" type="date" required min={data.dispatch_date} max={data.today} defaultValue={data.today}/>
        </ValidatedLabel>
        <ValidatedLabel className="min-w-0">Package condition
          <ValidatedSelect className={input} name="packages_condition" defaultValue="intact">
            <option value="intact">Intact</option><option value="minor_damage">Minor damage</option>
            <option value="quarantine">Quarantine</option><option value="not_checked">Not checked</option>
          </ValidatedSelect>
        </ValidatedLabel>
        <ValidatedLabel className="min-w-0">Number of cartons or packages (optional)
          <ValidatedInput className={input} name="packages_received" type="number" inputMode="numeric" min={0} step={1}/>
        </ValidatedLabel>
        <ValidatedLabel className="min-w-0">Gate entry reference (optional)
          <ValidatedInput className={input} name="gate_entry_ref" maxLength={200}/>
        </ValidatedLabel>
        <ValidatedLabel className="min-w-0">Notes (optional)
          <ValidatedTextarea className={input} name="notes" maxLength={4000} rows={2}/>
        </ValidatedLabel>
      </fieldset>

      <div className="space-y-2">
        <ValidatedLabel className="inline-flex min-h-12 cursor-pointer items-center rounded-lg border px-4 font-semibold focus-within:outline focus-within:outline-2">
          Take proof photo
          <ValidatedInput type="file" aria-describedby="receipt-proof-help" className="sr-only" accept="image/*" capture="environment"
            disabled={!!busy || capturing || photos.length >= 5}
            onChange={event => { const file = event.target.files?.[0]; event.target.value = ""; void capture(file); }}/>
        </ValidatedLabel>
        <p className="text-sm" id="receipt-proof-help">Allow location access. Each delivery needs at least one photo with a device location.</p>
        {fixStatus && <p role="status" className="text-sm">{fixStatus}</p>}
        {photos.length > 0 && <ul className="space-y-2">{photos.map(({ file, location }, index) => <li key={index} className="flex flex-wrap items-center justify-between gap-2 text-sm">
          <span className="min-w-0 break-all">{file.name} · Location recorded (±{Math.round(location.accuracy)} m)</span>
          <button type="button" className="min-h-11 underline" disabled={!!busy || capturing} aria-label={`Remove photo ${index+1}`}
            onClick={() => setPhotos(prior => prior.filter((_, selected) => selected !== index))}>Remove</button>
        </li>)}</ul>}
      </div>
      <button type="submit" className={primary} disabled={!!busy || capturing}>{busy === "delivery" ? "Saving…" : markingDone ? "Done" : "Save partial delivery"}</button>
    </ValidatedForm>}

    {!!data?.deliveries.length && <section className="space-y-3" aria-label="Recorded deliveries">
      <h3 className="font-semibold">Recorded deliveries</h3>
      {data.deliveries.map((delivery,index) => <article key={index} className="space-y-2 rounded-xl border p-4">
        <p className="font-semibold">{delivery.quantity} {data.uom} · {dayLabel(delivery.arrival_date)}</p>
        <p className="text-sm">Recorded by <UserIdentity id={delivery.actor_id} name="Site receiver"/> · {localTime(delivery.recorded_at)}</p>
        <ul className="space-y-2">{delivery.photos.map(photo => <li key={photo.id} className="text-sm">
          <a className="break-all font-semibold underline" href={`${url}/photos/${photo.id}`}>{photo.name}</a>
          <p>{photo.latitude.toFixed(5)}, {photo.longitude.toFixed(5)} · ±{Math.round(photo.accuracy)} m · {localTime(photo.located_at)}</p>
        </li>)}</ul>
      </article>)}
    </section>}

    {data && (data.can_upload_warranty || data.warranties.length > 0) && <section className="space-y-3 rounded-xl border p-4">
      <h3 className="font-semibold">Warranty &amp; Supporting Documents</h3>
      {data.warranties.length > 0 && <ul className="space-y-2 text-sm">{data.warranties.map(({file, uploaded_at}) => <li key={file.id}>
        <a className="break-all font-semibold underline" href={`${url}/warranty/${file.id}`}>{file.name}</a> · {localTime(uploaded_at)}
      </li>)}</ul>}
      {data.can_upload_warranty && <ValidatedForm onSubmit={uploadWarranty} className="space-y-3">
        <ValidatedLabel>Choose warranty or supporting document
          <ValidatedInput className={input} name="file" type="file" required accept=".pdf,.png,.jpg,.jpeg" disabled={!!busy}/>
        </ValidatedLabel>
        <button type="submit" className={secondary} disabled={!!busy}>{busy === "warranty" ? "Uploading…" : "Upload warranty document"}</button>
      </ValidatedForm>}
    </section>}
  </section>;
}
