import React, { useEffect, useState } from "react";
import { api } from "../api.js";
import { Panel } from "../ui.jsx";

export default function VslAssign() {
  const [cfg, setCfg] = useState(null);
  const [message, setMessage] = useState("");
  useEffect(() => { api.sdVslConfig().then(setCfg).catch((e) => setMessage(e.message)); }, []);

  if (!cfg) return <Panel title="VSL lead assignment"><p>{message || "Loading…"}</p></Panel>;

  const ticked = (name) => !cfg.people.length || cfg.people.includes(name);
  const toggle = (name) => {
    const people = cfg.callers.filter((n) => (n === name ? !ticked(n) : ticked(n)));
    if (people.length) setCfg({ ...cfg, people: people.length === cfg.callers.length ? [] : people });
  };
  const save = () => api.sdSaveVslConfig({ mode: cfg.mode, people: cfg.people })
    .then(() => setMessage("Saved")).catch((e) => setMessage(e.message));

  return (
    <Panel title="VSL lead assignment">
      <p><label><input type="radio" checked={cfg.mode === "auto"} onChange={() => setCfg({ ...cfg, mode: "auto" })} /> Auto, 1:1 (each new lead goes to the person with the fewest)</label></p>
      <p><label><input type="radio" checked={cfg.mode === "manual"} onChange={() => setCfg({ ...cfg, mode: "manual" })} /> Manual (you pick on the VSL Leads page)</label></p>
      {cfg.mode === "auto" && (
        <p>
          {cfg.callers.length === 0 && "No callers yet. Give someone Sales FMS access on the Team page."}
          {cfg.callers.map((n) => <label key={n} style={{ marginRight: 16 }}><input type="checkbox" checked={ticked(n)} onChange={() => toggle(n)} /> {n}</label>)}
        </p>
      )}
      <button type="button" className="ld-btn ld-btn-solid" onClick={save}>Save assignment</button> {message}
    </Panel>
  );
}
