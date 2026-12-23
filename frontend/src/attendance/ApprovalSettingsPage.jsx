import React, { useEffect, useState } from "react";
import { api } from "../api.js";
import PageHeader from "../components/PageHeader.jsx";
import { useToast } from "../components/Toast.jsx";
import { useAtt } from "./ui.jsx";

// Admin only: pick exactly who may approve leave. Nobody ticked = the default rules (Coordinators and assigned approvers).
export default function ApprovalSettingsPage() {
  const { reloadMe, reloadCount } = useAtt();
  const toast = useToast();
  const [people, setPeople] = useState(null);
  const [chosen, setChosen] = useState([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => { api.att("/approvers").then((r) => { setPeople(r.people); setChosen(r.chosen); }).catch((e) => setError(e.message)); }, []);
  const toggle = (id) => setChosen((list) => (list.includes(id) ? list.filter((x) => x !== id) : [...list, id]));
  const save = async (e) => {
    e.preventDefault();
    setError("");
    setBusy(true);
    try {
      const r = await api.att("/approvers", { method: "PUT", body: JSON.stringify({ approverIds: chosen }) });
      setChosen(r.chosen);
      toast("Approvers saved", "good");
      reloadMe();
      reloadCount();
    } catch (err) { setError(err.message); } finally { setBusy(false); }
  };

  return (
    <>
      <PageHeader title="Approval Settings" subtitle="Only the people ticked here can approve or reject leave, and only they are notified." />
      <p className="at-note">Tick at least two, so an approver’s own leave can be decided by someone else. Tick nobody to go back to the default: Coordinators and assigned approvers.</p>
      {error && <p className="modal-alert">{error}</p>}
      {people && (
        <form className="at-form" onSubmit={save}>
          {people.map((p) => (
            <label key={p._id} style={{ display: "flex", gap: 10, alignItems: "center", padding: "6px 0" }}>
              <input type="checkbox" style={{ width: "auto" }} checked={chosen.includes(p._id)} onChange={() => toggle(p._id)} />
              <span><b>{p.name}</b> <small>{p.email}</small></span>
            </label>
          ))}
          <div className="modal-actions" style={{ justifyContent: "flex-start" }}>
            <button type="submit" disabled={busy}>{busy ? "Saving…" : `Save (${chosen.length} selected)`}</button>
          </div>
        </form>
      )}
    </>
  );
}
