import React, { useEffect, useRef, useState } from "react";
import { noApi, fmtDate } from "./api.js";
import RecordModal from "./RecordModal.jsx";
import AddModal from "./AddModal.jsx";
import { usePolling } from "../hooks/usePolling.js";
import PageLoader from "../components/PageLoader.jsx";

const VIEWS = [["today", "My work today"], ["late", "Overdue"], ["open", "All open"], ["closed", "Closed"]];

export default function Records({ pipeline, pipelines, onChanged }) {
  const [view, setView] = useState("today");
  const [step, setStep] = useState("");
  const [q, setQ] = useState("");
  const [page, setPage] = useState(1);
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const [openId, setOpenId] = useState(null);
  const [adding, setAdding] = useState(false);
  const seq = useRef(0);
  const p = pipelines.find((x) => x.id === pipeline);

  const load = () => {
    const mine = ++seq.current;
    const qs = new URLSearchParams({ view, page, ...(pipeline ? { pipeline } : {}), ...(step ? { step } : {}), ...(q.trim() ? { q: q.trim() } : {}) });
    noApi.get(`/records?${qs}`).then((d) => { if (mine === seq.current) { setData(d); setError(""); } }).catch((e) => mine === seq.current && setError(e.message));
  };
  useEffect(() => { const t = setTimeout(load, q ? 250 : 0); return () => clearTimeout(t); }, [view, step, q, page]);
  usePolling(load, 30000);
  const changed = () => { load(); onChanged(); };
  const info = (r) => { const pl = pipelines.find((x) => x.id === r.pipeline); return { pl, st: pl?.steps.find((s) => s.key === r.step) }; };

  return (
    <>
      <div className="page-header">
        <div><h1>{p ? p.name : "All workflows"}</h1><p className="muted">{data ? `${data.total} ${data.total === 1 ? "student" : "students"}` : " "}</p></div>
        <button type="button" onClick={() => setAdding(true)}>+ Add student</button>
      </div>
      <div className="toolbar no-toolbar">
        <div className="no-seg">{VIEWS.map(([k, label]) => <button type="button" key={k} aria-pressed={view === k} onClick={() => { setView(k); setPage(1); }}>{label}</button>)}</div>
        {p && <select value={step} onChange={(e) => { setStep(e.target.value); setPage(1); }} aria-label="Step"><option value="">All steps</option>{p.steps.map((s) => <option key={s.key} value={s.key}>{s.name}</option>)}</select>}
        <input type="search" placeholder="Search name, phone, email, ID" value={q} onChange={(e) => { setQ(e.target.value); setPage(1); }} />
      </div>
      {error && <p className="error">{error}</p>}
      {!data ? <PageLoader /> : !data.rows.length ? (
        <p className="muted">{q ? "No match." : view === "today" ? "Nothing due for you today." : "Nothing here."}</p>
      ) : (
        <div className="table-wrap">
          <table className="table">
            <thead><tr><th>ID</th><th>Student</th><th>Program</th>{!p && <th>Workflow</th>}<th>Step</th><th>{view === "closed" ? "Closed" : "Due"}</th><th>Last status</th></tr></thead>
            <tbody>
              {data.rows.map((r) => {
                const { pl, st } = info(r);
                return (
                  <tr key={r._id} className="no-row" onClick={() => setOpenId(r._id)}>
                    <td><button type="button" className="link-btn" onClick={(e) => { e.stopPropagation(); setOpenId(r._id); }}>{r.code}</button></td>
                    <td><b>{r.name}</b><div className="muted">{r.phone}</div></td>
                    <td>{r.program || "—"}</td>
                    {!p && <td>{pl?.name}</td>}
                    <td>{st?.name}</td>
                    <td>{view === "closed" ? fmtDate(r.closedAt) : <span className={"badge " + (new Date(r.due) < new Date() ? "badge-bad" : "badge-neutral")}>{fmtDate(r.due)}</span>}</td>
                    <td>{r.lastStatus || "—"}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {data?.pages > 1 && (
        <div className="no-pager">
          <button type="button" className="btn-ghost" disabled={page <= 1} onClick={() => setPage(page - 1)}>← Previous</button>
          <span>Page {data.page} of {data.pages}</span>
          <button type="button" className="btn-ghost" disabled={page >= data.pages} onClick={() => setPage(page + 1)}>Next →</button>
        </div>
      )}
      {openId && <RecordModal id={openId} pipelines={pipelines} onClose={() => setOpenId(null)} onChanged={changed} onOpen={setOpenId} />}
      {adding && <AddModal pipelines={pipelines} initial={pipeline} onClose={() => setAdding(false)} onAdded={() => { setAdding(false); changed(); }} />}
    </>
  );
}
