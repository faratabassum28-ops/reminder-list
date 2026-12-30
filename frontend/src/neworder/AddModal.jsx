import React, { useState } from "react";
import { noApi, fromInput } from "./api.js";
import { useToast } from "../components/Toast.jsx";

// Replaces the Google Forms (due payment, old payment, batch shifting, invite a friend).
export default function AddModal({ pipelines, initial, onClose, onAdded }) {
  const toast = useToast();
  const [f, setF] = useState({ pipeline: initial || "onboarding", name: "", phone: "", email: "", program: "", amount: "", paidThrough: "", referredBy: "", screenshot: "", notes: "", anchor: "" });
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const field = (k, label, props = {}) => <label className="modal-field">{label}<input value={f[k]} onChange={set(k)} {...props} /></label>;

  const submit = async (e) => {
    e.preventDefault(); setBusy(true); setError("");
    try {
      const r = await noApi.post("/records", { ...f, amount: Number(f.amount) || 0, anchor: fromInput(f.anchor) });
      toast(`${r.code} added`, "good"); onAdded();
    } catch (err) { setError(err.message); setBusy(false); }
  };

  return (
    <div className="modal-scrim">
      <form className="modal no-modal" onSubmit={submit}>
        <div className="modal-head"><h3>Add a student</h3><button type="button" className="modal-x" onClick={onClose} aria-label="Close">×</button></div>
        {error && <p className="error">{error}</p>}
        <label className="modal-field">Workflow<select value={f.pipeline} onChange={set("pipeline")}>{pipelines.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
        <div className="no-two">
          {field("name", "Name", { required: true })}
          {field("phone", "Phone", { required: true, inputMode: "tel" })}
          {field("email", "Email", { type: "email" })}
          {field("program", "Program")}
          {field("amount", ["due", "old", "batch"].includes(f.pipeline) ? "Pending amount (₹)" : "Amount (₹)", { type: "number", min: 0 })}
          {field("paidThrough", "Paid through")}
        </div>
        {f.pipeline === "batch" && field("anchor", "Date the student wants to join", { type: "date", required: true })}
        {f.pipeline === "iaf" && field("referredBy", "Referred by (email)")}
        {["iaf", "verify"].includes(f.pipeline) && field("screenshot", "Screenshot link", { type: "url" })}
        <label className="modal-field">Notes<textarea rows={2} value={f.notes} onChange={set("notes")} /></label>
        <div className="modal-actions"><button type="button" className="btn-ghost" onClick={onClose}>Cancel</button><button type="submit" disabled={busy}>Add</button></div>
      </form>
    </div>
  );
}
