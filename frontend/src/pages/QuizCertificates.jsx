import React, { useEffect, useState } from "react";
import { api } from "../api.js";
import PageHeader from "../components/PageHeader.jsx";
import { useToast } from "../components/Toast.jsx";

export default function QuizCertificates() {
  const [data, setData] = useState(null);
  const toast = useToast();
  const load = () => api.quizCert("").then(setData).catch((e) => toast(e.message, "bad"));
  useEffect(() => { load(); }, []);
  const act = (path, options) => api.quizCert(path, options).then(load).catch((e) => toast(e.message, "bad"));

  if (!data) return <p className="muted">Loading…</p>;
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
      <div className="table-wrap">
        <table className="table">
          <thead><tr><th>Name</th><th>Email</th><th>Score</th><th>Status</th><th /></tr></thead>
          <tbody>
            {data.rows.length === 0 && <tr><td colSpan={5}>No results received yet.</td></tr>}
            {data.rows.map((r) => (
              <tr key={r._id}>
                <td>{r.name}</td><td>{r.email}</td><td>{r.score}</td>
                <td title={r.error}>{r.status}{r.error ? `: ${r.error}` : ""}</td>
                <td>{data.enabled && ["held", "failed"].includes(r.status) && (
                  <button type="button" onClick={() => act(`/${r._id}/send`, { method: "POST" })}>Send</button>
                )}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
