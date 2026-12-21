import React, { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { api } from "../api.js";
import PageHeader from "../components/PageHeader.jsx";
import { Empty } from "./ui.jsx";

export default function NoticesPage({ onChanged }) {
  const [rows, setRows] = useState(null);
  const [error, setError] = useState("");
  const load = () => api.att("/notices").then((r) => setRows(r.rows)).catch((e) => setError(e.message));
  useEffect(() => { load(); }, []);
  const readAll = async () => { await api.att("/notices/read", { method: "POST", body: JSON.stringify({}) }); await load(); onChanged?.(); };
  const readOne = (id) => api.att("/notices/read", { method: "POST", body: JSON.stringify({ ids: [id] }) }).then(() => { load(); onChanged?.(); }).catch(() => {});
  const unread = (rows || []).filter((n) => !n.read).length;
  return (
    <>
      <PageHeader title="Notifications" subtitle="New leave requests for you to approve, and decisions on your own requests." meta={unread > 0 && <button type="button" className="btn-ghost" onClick={readAll}>Mark all read</button>} />
      {error && <div className="modal-alert">{error}</div>}
      {rows && rows.length === 0 && <Empty>Nothing yet.</Empty>}
      {(rows || []).map((n) => (
        <Link key={n._id} to={n.link || "/attendance"} className={"at-notice" + (n.read ? "" : " unread")} onClick={() => !n.read && readOne(n._id)}>
          <b>{n.title}</b>
          {n.body && <div>{n.body}</div>}
          <small>{new Date(n.createdAt).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" })}</small>
        </Link>
      ))}
    </>
  );
}
