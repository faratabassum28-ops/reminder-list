import React, { useEffect, useRef, useState } from "react";
import { api } from "../api.js";
import PageHeader from "../components/PageHeader.jsx";
import { useToast } from "../components/Toast.jsx";
import InlineLoader from "../components/InlineLoader.jsx";
import "./QuizCertificates.css";

export default function QuizCertificates() {
  const [data, setData] = useState(null);
  const [test, setTest] = useState({ name: "", email: "" });
  const [sending, setSending] = useState(false);
  const [sheet, setSheet] = useState(null);
  const [sheetLoading, setSheetLoading] = useState(true);
  const [tab, setTab] = useState("results");
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(null); // person shown in the side panel
  const drawer = useRef(null);
  useEffect(() => { if (open) drawer.current?.showModal(); }, [open]);
  const toast = useToast();
  const load = () => api.quizCert("").then(setData).catch((e) => toast(e.message, "bad"));
  useEffect(() => { load(); }, []);
  const loadSheet = () => {
    setSheetLoading(true);
    return api.quizCert("/responses").then(setSheet).catch((e) => toast(e.message, "bad")).finally(() => setSheetLoading(false));
  };
  useEffect(() => { loadSheet(); }, []);
  const act = (path, options) => api.quizCert(path, options).then(load).catch((e) => toast(e.message, "bad"));

  const sendTest = async (e) => {
    e.preventDefault();
    setSending(true);
    try {
      await api.quizCert("/test", { method: "POST", body: JSON.stringify(test) });
      toast(`Test certificate sent to ${test.email}`, "good");
    } catch (err) {
      toast(err.message, "bad");
    } finally {
      setSending(false);
    }
  };

  if (!data) return <p className="muted"><InlineLoader label="Loading certificates" block /></p>;

  const match = (text) => text.toLowerCase().includes(query.trim().toLowerCase());
  const results = data.rows.filter((r) => match(`${r.name} ${r.email}`));

  // Pick the columns to show in the list from the sheet's headings.
  const headers = sheet?.headers || [];
  const col = (re) => headers.findIndex((h) => re.test(h));
  const nameCol = col(/name/i), emailCol = col(/e-?mail/i), scoreCol = col(/score/i);
  const responses = (sheet?.rows || [])
    .map((r) => ({
      id: r.row,
      name: r.values[nameCol] || `Response ${r.row}`,
      email: r.values[emailCol] || "",
      score: r.values[scoreCol] ?? "",
      answers: headers.map((q, i) => ({ q, a: r.values[i] })).filter((_, i) => ![nameCol, emailCol, scoreCol].includes(i)),
    }))
    .filter((r) => match(`${r.name} ${r.email}`));

  const isResults = tab === "results";
  const list = isResults ? results.map((r) => ({ ...r, id: r._id })) : responses;
  const loading = !isResults && sheetLoading;

  return (
    <div className="qc">
      <PageHeader title="Quiz Certificates" subtitle={`Students scoring at least ${data.passMark} get a certificate by email.`} />

      <div className="qc-card">
        <label className="qc-switch">
          <input type="checkbox" checked={data.enabled}
            onChange={(e) => act("/settings", { method: "PUT", body: JSON.stringify({ enabled: e.target.checked }) })} />
          Send certificates automatically ({data.enabled ? "on" : "off"})
        </label>
      </div>

      <details className="qc-card">
        <summary>Send a test certificate</summary>
        <form className="inline-form" onSubmit={sendTest}>
          <input required aria-label="Name on certificate" placeholder="Name on certificate" value={test.name} onChange={(e) => setTest({ ...test, name: e.target.value })} />
          <input required type="email" aria-label="Email" placeholder="Email" value={test.email} onChange={(e) => setTest({ ...test, email: e.target.value })} />
          <button type="submit" disabled={sending}>{sending ? "Sending…" : "Send test certificate"}</button>
        </form>
      </details>

      <div className="qc-bar">
        <div className="qc-tabs">
          <button type="button" className="qc-tab" aria-pressed={isResults} onClick={() => setTab("results")}>Certificate results ({data.rows.length})</button>
          <button type="button" className="qc-tab" aria-pressed={!isResults} onClick={() => setTab("all")}>All responses{sheet ? ` (${sheet.rows.length})` : ""}</button>
          <button type="button" className="qc-tab" disabled={sheetLoading} onClick={() => { load(); loadSheet(); }}>{sheetLoading ? "Loading…" : "Refresh"}</button>
        </div>
        <input type="search" className="qc-search" aria-label="Search by name or email" placeholder="Search name or email" value={query} onChange={(e) => setQuery(e.target.value)} />
      </div>

      {loading ? <p className="muted"><InlineLoader label="Loading all responses, this can take a few seconds" block /></p> : (
        <div className="table-wrap">
          <table className="table">
            <thead><tr><th>Student</th><th>Score</th>{isResults && <th>Status</th>}<th /></tr></thead>
            <tbody>
              {list.length === 0 && <tr><td colSpan={4}>{query ? "No student matches that search." : "No results received yet."}</td></tr>}
              {list.map((r) => (
                <tr key={r.id} className="qc-row" onClick={() => setOpen(r)}>
                  <td><strong>{r.name}</strong><div className="qc-sub">{r.email}</div></td>
                  <td>{r.score}</td>
                  {isResults && (
                    <td>
                      <span className={`qc-status s-${r.status.replace(" ", "-")}`}>{r.status}</span>
                      {r.error && <div className="qc-sub">{r.error}</div>}
                    </td>
                  )}
                  <td style={{ textAlign: "right", whiteSpace: "nowrap" }}>
                    {isResults && data.enabled && ["held", "failed"].includes(r.status) && r.score >= data.passMark && (
                      <button type="button" onClick={(e) => { e.stopPropagation(); act(`/${r._id}/send`, { method: "POST" }); }}>Send</button>
                    )}{" "}
                    {r.answers?.length > 0 && <button type="button" className="btn-ghost">View answers</button>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {open && (
        <dialog ref={drawer} className="qc-drawer" onClose={() => setOpen(null)} onClick={(e) => e.target === drawer.current && drawer.current.close()}>
          <div className="qc-head">
            <div>
              <h3>{open.name}</h3>
              <div className="qc-sub">{open.email}</div>
              {open.score !== "" && <div className="qc-sub">Score: {open.score}</div>}
            </div>
            <div><button type="button" className="btn-ghost" onClick={() => drawer.current.close()}>Close</button></div>
          </div>
          {open.answers?.length ? (
            <ol>
              {open.answers.map((x, i) => (
                <li key={i}><div className="qc-q">{x.q}</div><div className="qc-a">{x.a || "—"}</div></li>
              ))}
            </ol>
          ) : <p style={{ padding: 20 }}>No answers saved for this student.</p>}
        </dialog>
      )}
    </div>
  );
}
