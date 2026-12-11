// Shiprocket cleanup for orders that are cancelled in Shopify but still live in Shiprocket, plus read-only checks.
//   node shiprocket-cleanup.mjs                          REPORT ONLY: every Shiprocket entry (N and N-C) for the orders below. Changes nothing.
//   node shiprocket-cleanup.mjs --cancel                 DRY RUN of the cancel step (groups A and C only): shows what it would cancel.
//   node shiprocket-cleanup.mjs --cancel --live          really cancels those entries in Shiprocket.
//   node shiprocket-cleanup.mjs --orders 3788,3941 ...   use your own list for the cancel step instead of groups A and C.
// Only entries that have not been picked up are cancelled. Anything picked up, in transit, delivered, returning or already cancelled is left alone and reported.
// Group B (parcel shipped or fulfilled orders) is never cancelled: those need a person to decide.
import "dotenv/config";
const live = process.argv.includes("--live"); const doCancel = process.argv.includes("--cancel");
const oi = process.argv.indexOf("--orders");
const custom = oi > -1 ? String(process.argv[oi + 1] || "").split(",").map((x) => Number(x.trim().replace("#", ""))).filter((n) => Number.isInteger(n) && n > 0) : [];
if (oi > -1 && !custom.length) { console.error("--orders needs order numbers, e.g.  --orders 3788,3941"); process.exit(1); }
const A = [3788, 3941, 3813, 3557, 3808, 3737]; // cancelled in Shopify, still active in Shiprocket
const C = [3565, 3466, 3633, 3706, 3679, 3892]; // cancelled here and in Shopify, Shiprocket refused earlier
const B = [2838, 3228, 3327, 3113, 3287];       // shipped / fulfilled / unchecked: report only
const cancelList = custom.length ? custom : [...A, ...C];
const targets = [...new Set([...cancelList, ...(custom.length ? [] : B)])];
const email = (process.env.SHIPROCKET_EMAIL || "").trim(); const password = (process.env.SHIPROCKET_PASSWORD || "").trim();
const base = (process.env.SHIPROCKET_API_BASE || "https://apiv2.shiprocket.in").trim().replace(/\/+$/, "");
if (!email || !password) { console.error("Shiprocket is not set up (SHIPROCKET_EMAIL / SHIPROCKET_PASSWORD)."); process.exit(1); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let token = "";
async function api(method, path, { query, body } = {}) {
  const qs = query ? `?${new URLSearchParams(query)}` : "";
  const headers = { Accept: "application/json" }; if (token) headers.Authorization = `Bearer ${token}`;
  const opts = { method, headers, signal: AbortSignal.timeout(30000) };
  if (body !== undefined) { headers["Content-Type"] = "application/json"; opts.body = JSON.stringify(body); }
  const res = await fetch(`${base}/v1/external/${path}${qs}`, opts);
  const raw = await res.text(); let data = null; try { data = JSON.parse(raw); } catch { /* not json */ }
  return { status: res.status, data, raw };
}
const said = (r) => (r.data && (r.data.message || r.data.msg || r.data.error)) || (r.data && r.data.errors ? JSON.stringify(r.data.errors) : "") || String(r.raw || "").slice(0, 160);
const login = await api("POST", "auth/login", { body: { email, password } });
if (!login.data || !login.data.token) { console.error(`Shiprocket login failed (HTTP ${login.status}): ${said(login)}`); process.exit(1); }
token = login.data.token;

// Read the newest Shiprocket orders and keep the entries for our numbers (plain "N" and clone "N-C").
const want = new Set(targets); const found = {}; let seen = 0;
for (let page = 1; page <= 25; page++) {
  const r = await api("GET", "orders", { query: { per_page: "100", page: String(page), sort: "DESC", sort_by: "created_at" } });
  if (r.status === 401) { console.error("Shiprocket rejected the login token."); process.exit(1); }
  const list = r.data && Array.isArray(r.data.data) ? r.data.data : [];
  seen += list.length;
  for (const o of list) {
    const m = String(o.channel_order_id || "").trim().replace(/^#/, "").match(/^(\d+)(-C)?$/i);
    if (m && want.has(Number(m[1]))) (found[Number(m[1])] ||= []).push(o);
  }
  if (list.length < 100) break;
}
const awbOf = (o) => { const sh = Array.isArray(o.shipments) ? o.shipments.filter((x) => x && (x.awb || x.awb_code)).pop() : o.shipments && (o.shipments.awb || o.shipments.awb_code) ? o.shipments : null; return sh ? { awb: String(sh.awb || sh.awb_code), courier: String(sh.courier || sh.courier_name || "") } : { awb: "", courier: "" }; };
const dead = /(cancel|deliver|transit|\brto\b|return|lost|picked|reached back)/i;
console.log(`${live && doCancel ? "LIVE" : doCancel ? "DRY RUN (cancel)" : "REPORT"}: read ${seen} Shiprocket orders\n`);
const tally = {};
for (const n of targets.sort((a, b) => a - b)) {
  const entries = found[n] || [];
  const group = A.includes(n) ? "A" : C.includes(n) ? "C" : B.includes(n) ? "B" : "-";
  if (!entries.length) { console.log(`#${n} [${group}]  not found in the newest ${seen} Shiprocket orders`); continue; }
  for (const o of entries) {
    const { awb, courier } = awbOf(o); const status = String(o.status || "?");
    const canCancel = cancelList.includes(n) && !dead.test(status);
    let note = "";
    if (doCancel && cancelList.includes(n)) note = canCancel ? (live ? "" : "  -> would cancel") : "  -> left alone (not cancellable now)";
    console.log(`#${n} [${group}]  ${o.channel_order_id}  id ${o.id}  ${status}${awb ? `  AWB ${awb} ${courier}` : ""}${note}`);
    tally[canCancel ? "cancellable" : "left alone"] = (tally[canCancel ? "cancellable" : "left alone"] || 0) + 1;
    if (!(live && doCancel && canCancel)) continue;
    try {
      let r = await api("POST", "orders/cancel", { body: { ids: [Number(o.id)] } });
      let ok = r.status < 400 && !/(fail|cannot|unable|not allowed)/i.test(said(r));
      if (!ok && awb) { // an AWB is already assigned: cancel the shipment first, then the order
        const a = await api("POST", "orders/cancel/shipment/awbs", { body: { awbs: [awb] } });
        console.log(`        shipment ${awb}: ${said(a) || "HTTP " + a.status}`);
        await sleep(800);
        r = await api("POST", "orders/cancel", { body: { ids: [Number(o.id)] } });
        ok = r.status < 400 && !/(fail|cannot|unable|not allowed)/i.test(said(r));
      }
      const chk = await api("GET", `orders/show/${o.id}`);
      const after = chk.data && chk.data.data && chk.data.data.status ? chk.data.data.status : "";
      console.log(`        ${ok ? "cancel sent" : "REFUSED"}: ${said(r) || "HTTP " + r.status}${after ? `  | status now: ${after}` : ""}`);
      tally[ok ? "cancel sent" : "refused"] = (tally[ok ? "cancel sent" : "refused"] || 0) + 1;
    } catch (e) { console.log(`        FAILED: ${e.message}`); tally.failed = (tally.failed || 0) + 1; }
    await sleep(700);
  }
}
console.log("\nSummary:", tally);
if (!live && doCancel) console.log("\nNothing was changed. Run again with --live to cancel.");
if (!doCancel) console.log("\nReport only. Nothing was changed. Add --cancel (dry run) and then --cancel --live to cancel groups A and C.");
process.exit(0);
