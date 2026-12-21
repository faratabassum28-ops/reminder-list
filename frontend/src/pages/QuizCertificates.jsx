import React, { useEffect, useState } from "react";
import { api } from "../api.js";
import PageHeader from "../components/PageHeader.jsx";
import { useToast } from "../components/Toast.jsx";
import InlineLoader from "../components/InlineLoader.jsx";

export default function QuizCertificates() {
  const [data, setData] = useState(null);
  const [test, setTest] = useState({ name: "", email: "" });
  const [sending, setSending] = useState(false);
  const [sheet, setSheet] = useState(null);
  const [sheetLoading, setSheetLoading] = useState(true);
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
  return (
    <>
      <PageHeader title="Quiz Certificates" subtitle={`Students scoring more than ${data.passMark} get a certificate by email.`} />
      <p>
        <label>
          <input type="checkbox" checked={data.enabled}
            onChange={(e) => act("/settings", { method: "PUT", body: JSON.stringify({ enabled: e.target.checked }) })} />
          {" "}Send certificates automatically ({data.enabled ? "on" : "off"})
        </label>
      </p>
      <form className="inline-form" onSubmit={sendTest} style={{ marginBottom: 16 }}>
        <input required aria-label="Name on certificate" placeholder="Name on certificate" value={test.name} onChange={(e) => setTest({ ...test, name: e.target.value })} />
        <input required type="email" aria-label="Email" placeholder="Email" value={test.email} onChange={(e) => setTest({ ...test, email: e.target.value })} />
        <button type="submit" disabled={sending}>{sending ? "Sending…" : "Send test certificate"}</button>
      </form>
      <div className="table-wrap">
        <table className="table">
          <thead><tr><th>Name</th><th>Email</th><th>Score</th><th>Status</th><th>Responses</th><th /></tr></thead>
          <tbody>
            {data.rows.length === 0 && <tr><td colSpan={6}>No results received yet.</td></tr>}
            {data.rows.map((r) => (
              <tr key={r._id}>
                <td>{r.name}</td><td>{r.email}</td><td>{r.score}</td>
                <td title={r.error}>{r.status}{r.error ? `: ${r.error}` : ""}</td>
                <td>{r.answers?.length ? (
                  <details>
                    <summary>View</summary>
                    <dl style={{ maxWidth: 420, margin: 0 }}>
                      {r.answers.map((x, i) => (
                        <React.Fragment key={i}><dt><strong>{x.q}</strong></dt><dd>{x.a || "—"}</dd></React.Fragment>
                      ))}
                    </dl>
                  </details>
                ) : "—"}</td>
                <td>{data.enabled && ["held", "failed"].includes(r.status) && (
                  <button type="button" onClick={() => act(`/${r._id}/send`, { method: "POST" })}>Send</button>
                )}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <h3 style={{ marginTop: 28 }}>All responses{sheet && !sheetLoading ? ` (${sheet.rows.length})` : ""}</h3>
      <p><button type="button" className="btn-ghost" disabled={sheetLoading} onClick={() => { load(); loadSheet(); }}>{sheetLoading ? "Loading…" : "Refresh"}</button></p>
      {sheetLoading && <p className="muted"><InlineLoader label="Loading all responses, this can take a few seconds" block /></p>}
      {!sheetLoading && sheet && sheet.rows.length === 0 && <p className="muted">No responses copied from the sheet yet.</p>}
      {!sheetLoading && sheet && sheet.rows.length > 0 && (
        <div className="table-wrap" style={{ maxHeight: "70vh", overflow: "auto" }}>
          <table className="table">
            <thead><tr>{sheet.headers.map((h, i) => <th key={i} style={{ minWidth: 160 }}>{h}</th>)}</tr></thead>
            <tbody>
              {sheet.rows.map((r) => (
                <tr key={r.row}>{sheet.headers.map((_, i) => <td key={i}>{r.values[i]}</td>)}</tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
