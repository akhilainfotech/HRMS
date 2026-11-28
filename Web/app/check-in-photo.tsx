"use client";

import { useEffect, useRef, useState } from "react";
import { fetchWithTimeout } from "@/lib/http";
import { formatBusinessDateTime } from "@/lib/business-time";

export function CheckInPhoto({ id, employeeName, occurredAt }: { id: string; employeeName: string; occurredAt: string }) {
  const [open, setOpen] = useState(false);
  const [photo, setPhoto] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const pending = useRef<AbortController | null>(null);
  useEffect(() => { if (open) dialog.current?.showModal(); }, [open]);
  useEffect(() => () => { pending.current?.abort(); }, []);
  useEffect(() => () => { if (photo) URL.revokeObjectURL(photo); }, [photo]);

  function close() {
    pending.current?.abort(); pending.current = null;
    dialog.current?.close(); setOpen(false); setPhoto(null); setError(""); setLoading(false);
  }

  async function load() {
    pending.current?.abort();
    const controller = new AbortController(); pending.current = controller;
    setOpen(true); setPhoto(null); setError(""); setLoading(true);
    try {
      const response = await fetchWithTimeout(`/api/attendance/${encodeURIComponent(id)}/photo`, { signal: controller.signal });
      if (!response.ok) {
        const result = await response.json().catch(() => ({}));
        throw new Error(result.error ?? "Could not load this selfie. Retry shortly.");
      }
      const blob = await response.blob();
      if (!["image/jpeg", "image/png"].includes(blob.type)) throw new Error("The server returned an unexpected image. Retry shortly.");
      if (pending.current === controller && !controller.signal.aborted) setPhoto(URL.createObjectURL(blob));
    } catch (error) {
      if (pending.current === controller && !controller.signal.aborted) setError(error instanceof Error ? error.message : "Could not load this selfie.");
    } finally { if (pending.current === controller) setLoading(false); }
  }

  return <>
    <button className="secondary-button" type="button" onClick={() => void load()}>View submitted selfie</button>
    {open && <dialog className="photo-dialog" ref={dialog} aria-labelledby={`photo-title-${id}`} onCancel={(event) => { event.preventDefault(); close(); }}>
      <div className="card-head"><div><h3 id={`photo-title-${id}`}>{employeeName}</h3><p>{formatBusinessDateTime(occurredAt)}</p></div>
        <button className="secondary-button" type="button" onClick={close}>Close</button></div>
      {loading && <p role="status">Loading submitted selfie…</p>}
      {error && <div role="alert"><p>{error}</p><button className="secondary-button" type="button" onClick={() => void load()}>Retry photo</button></div>}
      {photo && <img src={photo} alt={`Attendance selfie submitted by ${employeeName}`} />}
    </dialog>}
  </>;
}
