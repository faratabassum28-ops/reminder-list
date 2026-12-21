import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { api } from "./api.js";
import { readCache, writeCache } from "../utils/fmsCache.js";
import { useAuth } from "./auth.jsx";
import { useToast } from "../components/Toast.jsx";
import { usePolling } from "../hooks/usePolling.js";
import { UpdateModal } from "./ui.jsx";
import LeadDrawer from "./LeadDrawer.jsx";
import { NO_WS, dueAt, planLen, regsOf, setWork, stageWho } from "./leadUtils.js";

const Ctx = createContext(null);
export const useLeads = () => useContext(Ctx);

// Holds the leads + settings for the whole Lead FMS app so every page shares one copy:
// updating a follow-up on the Tasks page is instantly visible on Leads, Dashboard, etc.
export function LeadsProvider({ children }) {
  const { isLeadAdmin: admin, leadName } = useAuth();
  const toast = useToast();
  const [leads, setLeads] = useState(null);
  const [cfg, setCfg] = useState(null);
  const [callers, setCallers] = useState([]);
  const [now, setNow] = useState(() => new Date());
  const [busy, setBusy] = useState(false);
  const [modal, setModal] = useState(null);
  const [drawer, setDrawer] = useState(null); // id of the lead whose history is open
  const [tick, setTick] = useState(0); // bumps after every saved call so the live race refreshes at once
  const [workshop, setWorkshopRaw] = useState(() => sessionStorage.getItem("ld-workshop") || "");
  const who = admin ? "" : leadName;

  const cacheKey = `salesfms:${admin ? "admin" : leadName}`;
  const gotFresh = useRef(false);
  const load = useCallback(async () => {
    const [l, c] = await Promise.all([api.ldLeads(), api.ldConfig()]);
    gotFresh.current = true;
    setWork(c); // working hours -> every page judges "on time / overdue" the same way
    setLeads(l);
    setCfg(c);
    writeCache(cacheKey, { leads: l, cfg: c });
    if (admin) api.ldCallers().then(setCallers).catch(() => {});
  }, [admin, cacheKey]);

  // show the last saved copy straight away; the fresh data replaces it when it arrives
  useEffect(() => {
    readCache(cacheKey).then((saved) => {
      if (!saved || gotFresh.current) return;
      setWork(saved.cfg);
      setLeads(saved.leads);
      setCfg(saved.cfg);
    });
  }, [cacheKey]);

  useEffect(() => { load().catch((e) => toast(e.message, "bad")); }, [load]);
  usePolling(() => load().catch(() => {}), 90000); // pick up leads imported / updated by others
  useEffect(() => { const t = setInterval(() => setNow(new Date()), 30000); return () => clearInterval(t); }, []); // overdue flips live

  // CALL LATER: a time the caller chose must fire at that exact minute — don't wait for the 30-second tick.
  // Sleep until the next chosen time, refresh the clock then, and say it out loud (toast + browser notification when allowed).
  const told = useRef(new Set());
  useEffect(() => {
    if (!leads) return;
    const me = (leadName || "").toLowerCase(), t0 = Date.now();
    let next = Infinity;
    for (const l of leads) {
      const mine = (l.assignedTo || "").toLowerCase() === me;
      (l.fus || []).forEach((f, i) => {
        if (!f.fixed || f.actual || f.skipped || !f.planned) return;
        const at = +new Date(f.planned);
        if (at > t0) { next = Math.min(next, at); return; }
        const id = l._id + ":" + i + ":" + at;
        if (mine && t0 - at < 15 * 60000 && !told.current.has(id)) {
          told.current.add(id);
          toast(`📞 Time to call ${l.name} — you asked for this call now`, "good");
          try { if (window.Notification && Notification.permission === "granted") new Notification("Call " + l.name + " now", { body: "Scheduled call-later time reached" }); } catch { /* notifications are optional */ }
        }
      });
    }
    if (next === Infinity) return;
    const t = setTimeout(() => setNow(new Date()), Math.min(next - t0 + 400, 2 ** 31 - 1));
    return () => clearTimeout(t);
  }, [leads, now, leadName]);

  // HEADS-UP: "3 calls are due in the next 10 minutes" — so a call never arrives as a surprise.
  // Looks at each of MY leads' next open follow-up; tells once per call, at most one toast per 30-second tick.
  const warned = useRef(new Set());
  useEffect(() => {
    if (!leads || !cfg || !leadName) return;
    const me = leadName.toLowerCase(), t0 = +now, soon = [];
    for (const l of leads) {
      if (l.source === "razorpay" || stageWho(l, "fus") !== me) continue;
      const fus = (l.fus || []).slice(0, planLen(cfg, "fus")), f = fus.find((x) => !x.actual && !x.skipped && x.planned);
      if (!f || f.fixed) continue; // a time the caller chose has its own exact reminder above
      const at = +dueAt(f), id = l._id + ":" + at;
      if (at > t0 && at - t0 <= 10 * 60000 && !warned.current.has(id)) { warned.current.add(id); soon.push(l.name); }
    }
    if (soon.length) toast(`⏰ ${soon.length === 1 ? "1 call is" : soon.length + " calls are"} due in the next 10 minutes — ${soon.slice(0, 3).join(", ")}${soon.length > 3 ? " …" : ""}`, "good");
  }, [leads, cfg, now, leadName]);

  const replace = (u) => setLeads((p) => p.map((x) => (x._id === u._id ? u : x)));
  const saveFollowUp = async (l, n, body, set) => {
    replace(await api.ldSaveFollowUp(l._id, n, { ...body, set }));
    setTick((t) => t + 1);
    toast(admin ? `Saved: ${body.status}` : "Saved ✓ Nice work!", "good");
  };
  const patchLead = async (l, body) => replace(await api.ldPatchLead(l._id, body));
  const sync = async () => {
    setBusy(true);
    try {
      const r = await api.ldSync();
      await load();
      toast(`Sheet synced: ${r.added} new leads, ${r.updated} updated`, "good");
    } catch (e) { toast(e.message, "bad"); }
    setBusy(false);
  };

  const all = leads || [];
  // callers: the Leads tab / Dashboard show their own lead-qualification leads (Day 1/2 live in Attendance)
  // Sales FMS is visible to everyone: callers see every lead (their own WORK lists still show only their own calls)
  const lqLeads = all;
  const names = useMemo(() => [...new Set([...callers, ...all.map((l) => l.assignedTo).filter(Boolean)])].sort(), [callers, all]);

  // Workshops come straight from the "Workshop Name" column: the moment a lead arrives with a new name, it gets a filter.
  // Newest workshop first.
  const workshops = useMemo(() => {
    const m = new Map();
    for (const l of all) {
      if (!l.workshop) continue;
      const x = m.get(l.workshop) || { name: l.workshop, count: 0, latest: 0 };
      x.count++; x.latest = Math.max(x.latest, +new Date(l.ts || 0));
      m.set(l.workshop, x);
    }
    return [...m.values()].sort((a, b) => b.latest - a.latest || a.name.localeCompare(b.name));
  }, [all]);
  // a remembered workshop that no longer exists simply means "all"
  const ws = workshop === NO_WS || workshops.some((w) => w.name === workshop) ? workshop : "";
  const setWorkshop = (v) => { setWorkshopRaw(v); sessionStorage.setItem("ld-workshop", v); };
  const inWs = useCallback((l) => !ws || (ws === NO_WS ? !l.workshop : l.workshop === ws), [ws]);
  const openLead = (l) => setDrawer(l._id);
  // every registration of the same person: regOf(l) -> { n: this is registration number n, of: how many in total, others: the other leads }
  const regs = useMemo(() => regsOf(all), [all]);
  const regOf = useCallback((l) => {
    const list = regs.get(String(l.phone10 || l.phone || "").slice(-10)) || [l];
    return { n: Math.max(1, list.findIndex((x) => x._id === l._id) + 1), of: list.length, others: list.filter((x) => x._id !== l._id) };
  }, [regs]);

  const value = { leads: all, loaded: leads !== null, lqLeads, cfg, callers: names, now, admin, who, busy, load, saveFollowUp, patchLead, sync, setModal, toast, tick, workshops, workshop: ws, setWorkshop, inWs, openLead, regOf };
  const open = drawer && all.find((x) => x._id === drawer);
  return (
    <Ctx.Provider value={value}>
      {children}
      {open && cfg && <LeadDrawer lead={open} cfg={cfg} admin={admin} callers={names} now={now} workshops={workshops} onClose={() => setDrawer(null)} onRefresh={() => load().catch(() => {})}
        onUpdate={async (body) => { try { await patchLead(open, body); toast("Saved", "good"); } catch (e) { toast(e.message, "bad"); } }}
        onCall={(set, n) => { setDrawer(null); setModal({ l: open, n, set }); }} />}
      {modal && cfg && (
        <>
          <UpdateModal m={modal} cfg={cfg} leads={all} admin={admin} onClose={() => setModal(null)}
            onSave={async (b) => { try { await saveFollowUp(modal.l, modal.n, b, modal.set); setModal(null); } catch (e) { toast(e.message, "bad"); } }} />
        </>
      )}
    </Ctx.Provider>
  );
}
