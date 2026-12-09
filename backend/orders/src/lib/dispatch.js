// Dispatch queue rules: pure functions only (no database, no network), so every rule can be unit-tested.
// A confirmed order (DeskOrder.stage === 'dispatch') walks four steps, each with its own deadline:
//   slip      Generate label            -> the team picks Shipway / Shiprocket and presses DONE: the AWB is fetched from that service. NO AWB = the order stays here
//   manifest  Schedule pickup / Manifest         -> the order must be part of a manifest (Shiprocket: looked up; Shipway: created here). Not part of one = query "Manifest Missing"
//   packed    Pack Orders             -> the orders are grouped by manifest; DONE on a manifest packs every order on it (photo optional)
//   handover  Handover Orders         -> ONE image of the manifest hands over the whole group; the order then leaves the queue (stage 'dispatched' = In-transit orders)
// The service (services/deskService.js) stores what these functions return.
const { istParts, istToDate, startOfDay, fmtDate, parseYmd, DAY } = require('./istTime');
const PR = require('./providers');

const STEPS = ['slip', 'manifest', 'packed', 'handover'];
const STEP_LABEL = { slip: 'Generate label', manifest: 'Schedule pickup / Manifest', packed: 'Pack Orders', handover: 'Handover Orders' };
const MAX_HANDOVER_BATCH = 2000; // orders packed / handed over in one go (a safety cap only; it used to be 50)
const MAX_MANIFEST_BATCH = 50; // orders sent to Shipway / Shiprocket in ONE create-manifest call (the courier services' own limit)
const MAX_PHOTOS = 20; // photos per package / per handover
const { CUTOFF_HOUR } = require('./afterHours');
const MANIFEST_MISSING = 'manifest_missing'; // the query raised when an order at Schedule pickup / Manifest is not part of any manifest
const MANIFEST_MISSING_LABEL = 'Manifest Missing';

const httpErr = (status, message, extra = {}) => Object.assign(new Error(message), { status, ...extra });

// ------------------------------------------------------------------------------------------------ settings
// workingDays: 0 = Monday ... 6 = Sunday (same numbering as istParts().dow). holidays: 'YYYY-MM-DD' (IST).
// dayOffset: working days after the day the step starts. 0 = the same working day, unless the cut-off time has already passed: then the next working day.
// allowManualAwb: the AWB and courier come from Shipway by themselves. When Shipway has none for an order yet, true lets the person type the AWB so the box is not stuck;
// false makes them wait for Shipway.
const DEFAULT_DISPATCH_CONFIG = {
  workingDays: [0, 1, 2, 3, 4, 5],
  holidays: [],
  allowManualAwb: true,
  stages: {
    slip: { dueTime: '12:00', dayOffset: 0 },
    manifest: { dueTime: '14:00', dayOffset: 0 },
    packed: { dueTime: '12:00', dayOffset: 0 },
    handover: { dueTime: '18:00', dayOffset: 0, requirePhoto: true },
  },
};

const TIME_RX = /^([01]\d|2[0-3]):([0-5]\d)$/;

function normaliseDispatchConfig(body = {}, current = DEFAULT_DISPATCH_CONFIG) {
  const base = { ...DEFAULT_DISPATCH_CONFIG, ...current, stages: { ...DEFAULT_DISPATCH_CONFIG.stages } };
  for (const k of STEPS) base.stages[k] = { ...DEFAULT_DISPATCH_CONFIG.stages[k], ...((current && current.stages && current.stages[k]) || {}) };
  const next = { workingDays: [...base.workingDays], holidays: [...base.holidays], allowManualAwb: base.allowManualAwb !== false, stages: base.stages };
  if (body.allowManualAwb !== undefined) next.allowManualAwb = !!body.allowManualAwb;

  if (body.workingDays !== undefined) {
    const days = [...new Set((Array.isArray(body.workingDays) ? body.workingDays : []).map(Number))];
    if (!days.length || days.some((d) => !Number.isInteger(d) || d < 0 || d > 6)) throw httpErr(400, 'Choose at least one working day');
    next.workingDays = days.sort((a, b) => a - b);
  }
  if (body.holidays !== undefined) {
    const list = [...new Set((Array.isArray(body.holidays) ? body.holidays : []).map((s) => String(s).trim()).filter(Boolean))];
    const bad = list.find((s) => !parseYmd(s));
    if (bad) throw httpErr(400, `Holiday “${bad}” must look like 2026-11-08`);
    if (list.length > 200) throw httpErr(400, 'Keep the holiday list under 200 dates');
    next.holidays = list.sort();
  }
  if (body.stages !== undefined) {
    for (const k of STEPS) {
      const s = body.stages && body.stages[k];
      if (!s) continue;
      const cur = { ...next.stages[k] };
      if (s.dueTime !== undefined) {
        if (!TIME_RX.test(String(s.dueTime))) throw httpErr(400, `${STEP_LABEL[k]}: time must look like 12:00 (24-hour)`);
        cur.dueTime = String(s.dueTime);
      }
      if (s.dayOffset !== undefined) {
        const n = Number(s.dayOffset);
        if (!Number.isInteger(n) || n < 0 || n > 10) throw httpErr(400, `${STEP_LABEL[k]}: days must be a whole number from 0 to 10`);
        cur.dayOffset = n;
      }
      if (s.requirePhoto !== undefined && k === 'handover') cur.requirePhoto = !!s.requirePhoto;
      next.stages[k] = cur;
    }
  }
  return next;
}

// ------------------------------------------------------------------------------------------------ working days and deadlines
const isWorkingDay = (date, conf) => conf.workingDays.includes(istParts(date).dow) && !conf.holidays.includes(fmtDate(date));

function nextWorkingDay(dayStart, conf) { // dayStart: IST midnight. Returns the first working day AFTER it.
  let d = new Date(dayStart.getTime() + DAY);
  for (let i = 0; i < 400 && !isWorkingDay(d, conf); i++) d = new Date(d.getTime() + DAY);
  return d;
}

// When is a step due, given when it started? Pure and deterministic: used for the card timer and for the on-time record.
function dueFor(startAt, stageConf, conf) {
  const start = new Date(startAt);
  const [hh, mm] = stageConf.dueTime.split(':').map(Number);
  const p = istParts(start);
  let day = startOfDay(start);
  let late = false;
  if (!isWorkingDay(day, conf)) {
    day = nextWorkingDay(day, conf); // a slip confirmed on Sunday is planned for Monday's cut-off, not for an already-past Sunday
  } else {
    // After the step's own cut-off, or after 6 PM (the company-wide cut-off), the order belongs to the NEXT working day: it is not overdue next morning
    // and does not count against the day it arrived.
    const mins = p.h * 60 + p.mi;
    late = mins >= hh * 60 + mm || mins >= CUTOFF_HOUR * 60;
  }
  let remaining = stageConf.dayOffset === 0 && late ? 1 : stageConf.dayOffset;
  while (remaining > 0) { day = nextWorkingDay(day, conf); remaining--; }
  const dp = istParts(day);
  return istToDate(dp.y, dp.m, dp.d, hh, mm);
}

// ------------------------------------------------------------------------------------------------ where an order is
// Orders confirmed before this feature existed have no dq record: they simply start at the Generate label step step.
const stepOf = (doc) => (doc && doc.stage === 'dispatch' ? (doc.dq && doc.dq.step) || 'slip' : null);
const stepStart = (doc) => (doc.dq && doc.dq.stepAt) || doc.confirmedAt || doc.orderAt || null;
// An order can be put on hold at any step. It keeps its step, but the deadline clock is paused (no due time, never overdue) until someone resumes it.
const isHeld = (doc) => !!(doc && doc.stage === 'dispatch' && doc.dq && doc.dq.hold && doc.dq.hold.at);
function dueAt(doc, conf) {
  if (isHeld(doc)) return null;
  const step = stepOf(doc); const from = step && stepStart(doc);
  return step && from ? dueFor(from, conf.stages[step], conf) : null;
}

const wrongStep = (doc, want) => {
  const at = stepOf(doc);
  if (isHeld(doc)) return httpErr(409, `Order #${doc.orderId} is on hold. Resume it first.`);
  return httpErr(409, at
    ? `Order #${doc.orderId} is at “${STEP_LABEL[at]}”, not “${STEP_LABEL[want]}”. Refresh to see its latest step.`
    : `Order #${doc.orderId} is no longer in the dispatch queue. Refresh to see its latest status.`);
};

// ------------------------------------------------------------------------------------------------ transitions
// Each returns { set, entries } like lib/desk.js transition(), or throws an error with a plain-language message.
const base = (doc, who, now) => ({ at: now, by: who.name, byId: who.id, stage: 'dispatch', fu: '' });
const timing = (doc, conf, now) => { const due = dueAt(doc, conf); return { dueAt: due, late: !!due && now.getTime() > due.getTime() }; };

// input: { provider } = which service books this order, Shipway or Shiprocket. The packing team picks it when marking the slip done.
// Left out only by old callers that predate Shiprocket (then nothing is stored and the order counts as Shipway); the service always asks.
function cleanProvider(raw) {
  const p = PR.norm(raw);
  if (!p) throw httpErr(400, 'Choose where this order ships from: Shipway or Shiprocket');
  return p;
}

// An AWB the person typed (or the service gave): letters, digits and - _ / only, 5 to 40 long. Upper-cased so the same AWB typed twice always matches.
function cleanAwb(raw) {
  const s = String(raw || '').replace(/\s+/g, '').toUpperCase();
  if (!/^[A-Z0-9\-_/]{5,40}$/.test(s)) throw httpErr(400, 'Enter the AWB number: letters and numbers, 5 to 40 characters');
  return s;
}
const cleanCourier = (raw) => String(raw || '').replace(/\s+/g, ' ').trim().slice(0, 60);

// The AWB and courier of an order: what the packing team typed or the service gave (dq.awb).
// At Generate label and Schedule pickup / Manifest ONLY dq.awb counts: a stale dq.packed.awb left from an earlier trip through the queue (or from before a service switch)
// must never make an order look like it has an AWB, or it would never be sent back to Generate label. From Pack Orders on, the AWB saved when it was packed counts too (older orders).
const awbOf = (doc) => {
  const dq = (doc && doc.dq) || {};
  const own = dq.awb || {};
  const early = !dq.step || dq.step === 'slip' || dq.step === 'manifest'; // by dq.step, so it works even when a query did not load `stage`
  const pk = early ? {} : (dq.packed || {});
  return { awb: own.awb || pk.awb || '', courier: own.courier || pk.courier || '' };
};

// input: { provider, awb, courier, source? } = which service books this order, and the AWB that service gave. The AWB is REQUIRED: without one the order stays at
// the Generate label step and nothing is saved (the service layer fetches the AWB first, then calls this).
function slipDone(doc, conf, who = { id: 'system', name: 'System' }, now = new Date(), input = {}) {
  if (stepOf(doc) !== 'slip' || isHeld(doc)) throw wrongStep(doc, 'slip');
  const provider = cleanProvider(input.provider);
  if (!input.awb) throw httpErr(422, `No AWB for order #${doc.orderId} from ${PR.labelOf(provider)} yet. It stays at “${STEP_LABEL.slip}” until the AWB is there.`, { code: 'no_awb' });
  const t = timing(doc, conf, now);
  const got = { awb: cleanAwb(input.awb), courier: cleanCourier(input.courier) };
  const source = input.source === 'manual' ? 'manual' : 'provider';
  const dq = {
    ...(doc.dq || {}), step: 'manifest', stepAt: now,
    slip: { at: now, byName: who.name, byId: who.id, ...t },
    provider: { name: provider, at: now, byName: who.name, byId: who.id },
    awb: { ...got, source, at: now, byName: who.name, byId: who.id },
  };
  return { set: { dq }, entries: [{ ...base(doc, who, now), action: 'slip_done', label: `Generate label done · ${PR.labelOf(provider)} · AWB ${got.awb}${got.courier ? ` (${got.courier})` : ''} ${source === 'manual' ? 'typed' : 'fetched'}${t.late ? ' (late)' : ''}` }] };
}

// An order at Schedule pickup / Manifest / Pack Orders / Handover Orders that has no AWB cannot go on: it is brought back to "Generate label" (the manifest and query it had are cleared).
// Also used to send an order at Pack Orders that is not on any manifest back to Schedule pickup / Manifest, where it is checked again.
function movedBack(doc, toStep, reason, who = { id: 'system', name: 'System' }, now = new Date()) {
  const from = stepOf(doc);
  if (!from || from === toStep) throw wrongStep(doc, toStep);
  const dq = { ...(doc.dq || {}), step: toStep, stepAt: now, manifest: null, manifestError: null, query: null, shipCheck: null };
  if (toStep === 'slip') { dq.awb = null; dq.provider = (doc.dq && doc.dq.provider) || null; }
  if (dq.hold && dq.hold.at) dq.hold = { ...dq.hold, step: toStep };
  return { set: { dq }, entries: [{ ...base(doc, who, now), action: 'moved_back', label: `Brought back to “${STEP_LABEL[toStep]}” from “${STEP_LABEL[from]}” · ${reason}` }] };
}

// Save the AWB of an order that is waiting for its manifest. "provider": the service gave it. "manual": a person typed it because the service had none.
function awbSaved(doc, input = {}, who = { id: 'system', name: 'System' }, now = new Date()) {
  if (stepOf(doc) !== 'manifest' || isHeld(doc)) throw wrongStep(doc, 'manifest');
  const awb = cleanAwb(input.awb);
  const courier = cleanCourier(input.courier);
  if (!courier) throw httpErr(400, 'Enter the courier name too (for example Delhivery). The manifest is made per courier.');
  const source = input.source === 'provider' ? 'provider' : 'manual';
  const dq = { ...(doc.dq || {}), awb: { awb, courier, source, at: now, byName: who.name, byId: who.id }, shipCheck: null };
  return { set: { dq }, entries: [{ ...base(doc, who, now), action: 'awb', label: `AWB ${awb}${courier ? ` · ${courier}` : ''} ${source === 'manual' ? 'typed' : 'fetched'}` }] };
}

// Change which service an order ships through. Only at "Schedule pickup / Manifest", before it is on a manifest: the AWB belongs to the service that made it.
// Needed for orders that were already past the slip step before Shiprocket existed (they count as Shipway), and for a wrong tap.
function providerChanged(doc, input = {}, who = { id: 'system', name: 'System' }, now = new Date()) {
  if (stepOf(doc) !== 'manifest') {
    throw httpErr(409, stepOf(doc) === 'slip'
      ? `Order #${doc.orderId} is still at the Generate label step: choose Shipway or Shiprocket when you press DONE.`
      : `Order #${doc.orderId} is already on a manifest, so its service cannot be changed any more. Refresh to see its latest step.`);
  }
  const to = cleanProvider(input.provider);
  const from = PR.providerOf(doc);
  if (to === from) throw httpErr(409, `Order #${doc.orderId} already ships through ${PR.labelOf(to)}.`);
  const dq = { ...(doc.dq || {}), provider: { name: to, at: now, byName: who.name, byId: who.id, from }, shipCheck: null, awb: null }; // the saved answers belong to the other service
  return { set: { dq }, entries: [{ ...base(doc, who, now), action: 'provider_switch', label: `Switched from ${PR.labelOf(from)} to ${PR.labelOf(to)}` }] };
}

// One photo (photoId / manifestId) or several (photoIds / manifestIds): the first one is kept in photoId / manifestId too, so older screens still find it.
const idsOf = (many, one) => [...new Set((Array.isArray(many) && many.length ? many : one ? [one] : []).map(String).filter(Boolean))];

// Pack Orders: the box is packed. The AWB and the manifest were settled in the steps before, so nothing is typed here. input: { photoIds } (photoId still works for one photo)
function packedDone(doc, input = {}, conf, who = { id: 'system', name: 'System' }, now = new Date()) {
  if (stepOf(doc) !== 'packed' || isHeld(doc)) throw wrongStep(doc, 'packed');
  if (!manifestOf(doc)) throw httpErr(409, `Order #${doc.orderId} is not on a manifest yet. It goes back to Schedule pickup / Manifest, where its manifest is fetched.`);
  const known = awbOf(doc);
  const awb = cleanAwb(input.awb || known.awb);
  const photoIds = idsOf(input.photoIds, input.photoId);
  if (photoIds.length > MAX_PHOTOS) throw httpErr(400, `Add at most ${MAX_PHOTOS} photos`);
  const courier = cleanCourier(input.courier || known.courier);
  const t = timing(doc, conf, now);
  const dq = { ...(doc.dq || {}), step: 'handover', stepAt: now, packed: { at: now, byName: who.name, byId: who.id, awb, courier, photoId: photoIds[0] || null, photoIds, ...t } };
  return { set: { dq }, entries: [{ ...base(doc, who, now), action: 'packed', label: `${STEP_LABEL.packed} done · AWB ${awb}${manifestOf(doc) ? ` · Manifest ${manifestOf(doc)}` : ''}${t.late ? ' (late)' : ''}` }] };
}

// input: { manifestIds, courier } (manifestId still works for one photo). The order leaves the queue and becomes an In-transit order.
function handoverDone(doc, input = {}, conf, who = { id: 'system', name: 'System' }, now = new Date()) {
  if (stepOf(doc) !== 'handover' || isHeld(doc)) throw wrongStep(doc, 'handover');
  const manifestIds = idsOf(input.manifestIds, input.manifestId);
  if (manifestIds.length > MAX_PHOTOS) throw httpErr(400, `Add at most ${MAX_PHOTOS} photos`);
  if (conf.stages.handover.requirePhoto && !manifestIds.length) throw httpErr(400, 'Add at least one photo of the manifest first');
  const packed = (doc.dq && doc.dq.packed) || {};
  const courier = String(input.courier || packed.courier || '').trim().slice(0, 60);
  const t = timing(doc, conf, now);
  const dq = { ...(doc.dq || {}), step: 'done', stepAt: now, handover: { at: now, byName: who.name, byId: who.id, manifestId: manifestIds[0] || null, manifestIds, manifestRef: manifestOf(doc) || null, ...t } };
  const provider = PR.providerOf(doc);
  return {
    set: { stage: 'dispatched', dq, dispatch: { at: now, byName: who.name, awb: packed.awb || '', courier, note: '', provider } },
    // action "dispatch" on purpose: the Overview's per-person "dispatched" count reads it
    entries: [{ ...base(doc, who, now), action: 'dispatch', label: `Handed over to courier${courier ? ` (${courier})` : ''} via ${PR.labelOf(provider)}${packed.awb ? ` · AWB ${packed.awb}` : ''}${t.late ? ' (late)' : ''}` }],
  };
}

// ------------------------------------------------------------------------------------------------ manifests
// A manifest is created at the service by this app for every order of one courier that is at 'manifest' with an AWB (not on hold, not yet on a manifest).
// Putting an order on a manifest moves it to 'packed'. The manifest id then groups the orders at 'handover': one photo of the manifest hands the whole group over.
const manifestOf = (doc) => (doc && doc.dq && doc.dq.manifest && doc.dq.manifest.id) || '';
const manifestError = (doc) => (doc && doc.dq && doc.dq.manifestError && doc.dq.manifestError.message ? doc.dq.manifestError : null);
const sameCourier = (a, b) => String(a || '').trim().toLowerCase() === String(b || '').trim().toLowerCase();
// Needs an AWB and a courier name: the manifest is made per courier from the AWBs.
const eligibleForManifest = (doc) => needsOwnManifest(doc) && stepOf(doc) === 'manifest' && !isHeld(doc) && !manifestOf(doc) && !!awbOf(doc).awb && !!awbOf(doc).courier;

function manifestAssigned(doc, input = {}, who = { id: 'system', name: 'System' }, now = new Date()) {
  if (stepOf(doc) !== 'manifest' || isHeld(doc)) throw wrongStep(doc, 'manifest');
  const id = String(input.manifestId || '').trim().slice(0, 60);
  if (!id) throw httpErr(400, 'Shipway sent no manifest id');
  if (manifestOf(doc)) throw httpErr(409, `Order #${doc.orderId} is already on manifest ${manifestOf(doc)}.`);
  const courier = String(input.courier || '').trim().slice(0, 60);
  const provider = PR.providerOf(doc); // a manifest always belongs to the order's own provider
  const url = /^https?:\/\//i.test(String(input.url || '')) ? String(input.url).slice(0, 500) : '';
  const dq = { ...(doc.dq || {}), step: 'packed', stepAt: now, manifest: { id, courier, provider, url, at: now, byName: who.name, byId: who.id }, manifestError: null, query: null };
  return { set: { dq }, entries: [{ ...base(doc, who, now), action: 'manifest', label: `Added to ${PR.labelOf(provider)} manifest ${id}${courier ? ` (${courier})` : ''}` }] };
}

// Schedule pickup / Manifest CHECK, found: the order IS part of a manifest, so it goes ahead to Pack Orders with that manifest saved (and any query is closed).
function manifestChecked(doc, input = {}, who = { id: 'system', name: 'System' }, now = new Date()) {
  if (stepOf(doc) !== 'manifest' || isHeld(doc)) throw wrongStep(doc, 'manifest');
  const id = String(input.manifestId || '').trim().slice(0, 60);
  if (!id) throw httpErr(400, 'No manifest id to save');
  const courier = String(input.courier || awbOf(doc).courier || '').trim().slice(0, 60);
  const provider = PR.providerOf(doc);
  const url = /^https?:\/\//i.test(String(input.url || '')) ? String(input.url).slice(0, 500) : '';
  const dq = { ...(doc.dq || {}), step: 'packed', stepAt: now, manifest: { id, courier, provider, url, at: now, byName: who.name, byId: who.id, fetched: true }, manifestError: null, query: null };
  return { set: { dq }, entries: [{ ...base(doc, who, now), action: 'manifest', label: `Part of ${PR.labelOf(provider)} manifest ${id}${courier ? ` (${courier})` : ''} · moved to ${STEP_LABEL.packed}` }] };
}

// Schedule pickup / Manifest CHECK, not found: the order is not part of any manifest. It stays at Schedule pickup / Manifest and a "Manifest Missing" query is raised on it.
// Asked again and again by the background check: the query is raised once, not once per check.
const queryOf = (doc) => (doc && doc.dq && doc.dq.query && doc.dq.query.type ? doc.dq.query : null);
function manifestMissing(doc, input = {}, who = { id: 'system', name: 'System' }, now = new Date()) {
  if (stepOf(doc) !== 'manifest' || isHeld(doc)) throw wrongStep(doc, 'manifest');
  if (queryOf(doc) && queryOf(doc).type === MANIFEST_MISSING) return { set: {}, entries: [] };
  const provider = PR.providerOf(doc);
  const message = String(input.reason || `${PR.labelOf(provider)} has no manifest for this order`).replace(/\s+/g, ' ').trim().slice(0, 300);
  const courier = String(input.courier || awbOf(doc).courier || '').trim().slice(0, 60);
  const dq = { ...(doc.dq || {}), query: { type: MANIFEST_MISSING, label: MANIFEST_MISSING_LABEL, message, courier, at: now, byName: who.name } };
  return { set: { dq }, entries: [{ ...base(doc, who, now), action: 'query', label: `Query raised: ${MANIFEST_MISSING_LABEL} · ${message}` }] };
}

function manifestRejected(doc, input = {}, who = { id: 'system', name: 'System' }, now = new Date()) {
  if (stepOf(doc) !== 'manifest' || isHeld(doc)) throw wrongStep(doc, 'manifest');
  const message = String(input.reason || `${PR.labelOf(PR.providerOf(doc))} rejected this order`).replace(/\s+/g, ' ').trim().slice(0, 300);
  const courier = String(input.courier || '').trim().slice(0, 60);
  const dq = { ...(doc.dq || {}), manifestError: { message, courier, at: now, byName: who.name }, query: { type: MANIFEST_MISSING, label: MANIFEST_MISSING_LABEL, message, courier, at: now, byName: who.name } };
  return { set: { dq }, entries: [{ ...base(doc, who, now), action: 'manifest_rejected', label: `${PR.labelOf(PR.providerOf(doc))} rejected it for a manifest · ${message}` }] };
}

// Shiprocket makes its own manifest (the team creates it in the Shiprocket panel), so this app never creates one for those orders.
// A Shiprocket order at "Schedule pickup / Manifest" that has its AWB goes straight to "Order packed". Nothing is sent to Shiprocket and no manifest id is saved.
const needsOwnManifest = (doc) => PR.providerOf(doc) !== 'shiprocket';
const skipsManifest = (doc) => stepOf(doc) === 'manifest' && !isHeld(doc) && !needsOwnManifest(doc) && !manifestOf(doc) && !!awbOf(doc).awb;
function manifestSkipped(doc, who = { id: 'system', name: 'System' }, now = new Date()) {
  if (stepOf(doc) !== 'manifest' || isHeld(doc)) throw wrongStep(doc, 'manifest');
  if (needsOwnManifest(doc)) throw httpErr(409, `Order #${doc.orderId} ships through ${PR.labelOf(PR.providerOf(doc))}: its manifest is created here.`);
  const a = awbOf(doc);
  if (!a.awb) throw httpErr(409, `Order #${doc.orderId} has no AWB yet. Fetch or type it first.`);
  const dq = { ...(doc.dq || {}), step: 'packed', stepAt: now, manifestError: null };
  return { set: { dq }, entries: [{ ...base(doc, who, now), action: 'manifest_skipped', label: `Shiprocket creates the manifest itself · AWB ${a.awb}${a.courier ? ` (${a.courier})` : ''} · moved to Order packed` }] };
}

// A Shiprocket manifest that was made in the Shiprocket panel and is now read back from Shiprocket. The order stays at its step (packed or handover):
// only the manifest id is saved on it, so Order handover can group it with the other orders of that manifest.
function manifestFetched(doc, input = {}, who = { id: 'system', name: 'System' }, now = new Date()) {
  const st = stepOf(doc);
  if ((st !== 'packed' && st !== 'handover') || isHeld(doc)) throw wrongStep(doc, 'packed or handover');
  if (PR.providerOf(doc) !== 'shiprocket') throw httpErr(409, `Order #${doc.orderId} is not a Shiprocket order.`);
  const id = String(input.manifestId || '').trim().slice(0, 60);
  if (!id) throw httpErr(400, 'Shiprocket sent no manifest id');
  if (manifestOf(doc) === id) return { set: {}, entries: [] };
  const courier = String(input.courier || awbOf(doc).courier || '').trim().slice(0, 60);
  const url = String(input.url || '').trim().slice(0, 500);
  const dq = { ...(doc.dq || {}), manifest: { id, courier, provider: 'shiprocket', url, at: now, byName: who.name, byId: who.id, fetched: true }, manifestError: null };
  return { set: { dq }, entries: [{ ...base(doc, who, now), action: 'manifest', label: `Found on Shiprocket manifest ${id}${courier ? ` (${courier})` : ''}` }] };
}

// Groups the handover column by manifest id. cards: board cards (with dq.manifest). -> { groups: [{ manifestId, courier, at, byName, orders }], loose: [cards without a manifest] }
function groupByManifest(cards) {
  const groups = new Map(); const loose = [];
  for (const c of cards) {
    const m = c.dq && c.dq.manifest;
    if (!m || !m.id) { loose.push(c); continue; }
    if (!groups.has(m.id)) groups.set(m.id, { manifestId: m.id, courier: m.courier || '', provider: PR.norm(m.provider) || PR.norm(typeof (c.dq && c.dq.provider) === 'string' ? c.dq.provider : c.dq && c.dq.provider && c.dq.provider.name) || PR.DEFAULT_PROVIDER, url: m.url || '', at: m.at || null, byName: m.byName || '', orders: [] });
    groups.get(m.id).orders.push(c);
  }
  return { groups: [...groups.values()].sort((a, b) => new Date(b.at || 0) - new Date(a.at || 0)), loose };
}
// Which couriers can get a manifest now: [{ courier, count, orders }]. Orders without an AWB or a courier name cannot be put on a manifest (see eligibleForManifest).
function manifestCouriers(docs, provider) {
  const m = new Map();
  for (const d of docs) {
    if (!eligibleForManifest(d)) continue;
    if (provider && PR.providerOf(d) !== provider) continue; // each provider makes its own manifests
    const { awb, courier } = awbOf(d);
    const c = String(courier || '').trim();
    if (!c) continue;
    const k = c.toLowerCase(); const cur = m.get(k) || { courier: c, count: 0, orders: [] };
    cur.count += 1; cur.orders.push({ orderId: d.orderId, awb: awb || '' }); m.set(k, cur);
  }
  return [...m.values()].map((x) => ({ ...x, orders: x.orders.sort((a, b) => a.orderId - b.orderId) })).sort((a, b) => b.count - a.count || a.courier.localeCompare(b.courier));
}

// ------------------------------------------------------------------------------------------------ hold and cancel
// Both need a note, so the next person can see why. Hold: { note }. Resume: { note } optional. Cancel goes through lib/desk.js transition('cancel'); cancelWithNote adds the "note is required" rule.
const MAX_NOTE = 300;
function cleanNote(raw, { required = true, label = 'note' } = {}) {
  const n = String(raw || '').trim().replace(/\s+/g, ' ');
  if (required && n.length < 3) throw httpErr(400, `Write a short ${label} first (at least 3 characters)`);
  if (n.length > MAX_NOTE) throw httpErr(400, `Keep the ${label} under ${MAX_NOTE} characters`);
  return n;
}

function holdOrder(doc, input = {}, who = { id: 'system', name: 'System' }, now = new Date()) {
  if (!stepOf(doc)) throw wrongStep(doc, 'slip');
  if (isHeld(doc)) throw httpErr(409, `Order #${doc.orderId} is already on hold.`);
  const note = cleanNote(input.note, { label: 'note saying why the order is on hold' });
  const step = stepOf(doc);
  const dq = { ...(doc.dq || {}), step, hold: { at: now, byName: who.name, byId: who.id, note, step, fu: 1 } };
  return { set: { dq }, entries: [{ ...base(doc, who, now), action: 'hold', label: `Put on hold at “${STEP_LABEL[step]}” · ${note}` }] };
}

// A held order is chased in two follow-up calls. Logging a call at FU1 moves the order to FU2; a call at FU2 stays in FU2 and just records it.
function holdFollowUp(doc, input = {}, who = { id: 'system', name: 'System' }, now = new Date()) {
  if (!isHeld(doc)) throw httpErr(409, `Order #${doc.orderId} is not on hold. Refresh to see its latest status.`);
  const note = cleanNote(input.note, { required: false, label: 'note' });
  const from = doc.dq.hold.fu === 2 ? 2 : 1;
  const hold = { ...doc.dq.hold, fu: 2, fuAt: now, fuByName: who.name, fuNote: note || null, calls: (doc.dq.hold.calls || 0) + 1 };
  const dq = { ...doc.dq, hold };
  return { set: { dq }, entries: [{ ...base(doc, who, now), action: 'hold_followup', label: `Held order: follow-up ${from} call done${from === 1 ? ' · moved to FU2' : ''}${note ? ` · ${note}` : ''}` }] };
}

// The deadline restarts from the moment of resuming, so the time spent on hold never counts against the packing team.
function resumeOrder(doc, input = {}, who = { id: 'system', name: 'System' }, now = new Date()) {
  if (!isHeld(doc)) throw httpErr(409, `Order #${doc.orderId} is not on hold. Refresh to see its latest status.`);
  const note = cleanNote(input.note, { required: false, label: 'note' });
  const step = stepOf(doc);
  const dq = { ...(doc.dq || {}), step, stepAt: now, hold: null };
  return { set: { dq }, entries: [{ ...base(doc, who, now), action: 'resume', label: `Resumed at “${STEP_LABEL[step]}”${note ? ` · ${note}` : ''}` }] };
}

// ------------------------------------------------------------------------------------------------ numbers for the tab bar and the board
// docs: DeskOrder rows in stage 'dispatch'. Returns { slip, manifest, packed, handover, overdue, overdueBy }
function stepCounts(docs, conf, now = new Date()) {
  const out = { slip: 0, manifest: 0, packed: 0, handover: 0, hold: 0, queries: 0, overdue: 0, overdueBy: { slip: 0, manifest: 0, packed: 0, handover: 0 }, byProvider: { shipway: { manifest: 0, packed: 0, handover: 0 }, shiprocket: { manifest: 0, packed: 0, handover: 0 } } };
  for (const d of docs) {
    const step = stepOf(d); if (!step) continue;
    if (isHeld(d)) { out.hold++; continue; } // on hold: not in a column, never overdue
    out[step]++;
    if (queryOf(d)) out.queries++;
    if (step !== 'slip') out.byProvider[PR.providerOf(d)][step]++;
    const due = dueAt(d, conf);
    if (due && due.getTime() < now.getTime()) { out.overdue++; out.overdueBy[step]++; }
  }
  return out;
}

// "12:00" -> "12:00 PM"
const timeLabel = (hhmm) => { const [h, m] = hhmm.split(':').map(Number); return `${((h + 11) % 12) + 1}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`; };

module.exports = {
  STEPS, STEP_LABEL, MAX_HANDOVER_BATCH, MAX_MANIFEST_BATCH, MAX_PHOTOS, MANIFEST_MISSING, MANIFEST_MISSING_LABEL, queryOf, movedBack, manifestChecked, manifestMissing, DEFAULT_DISPATCH_CONFIG, httpErr, idsOf,
  normaliseDispatchConfig, isWorkingDay, nextWorkingDay, dueFor, stepOf, stepStart, dueAt,
  manifestOf, manifestError, needsOwnManifest, skipsManifest, manifestSkipped, manifestFetched, eligibleForManifest, sameCourier, manifestAssigned, manifestRejected, groupByManifest, manifestCouriers,
  slipDone, awbSaved, awbOf, cleanCourier, cleanProvider, providerChanged, packedDone, handoverDone, holdOrder, holdFollowUp, resumeOrder, cleanNote, isHeld, cleanAwb, stepCounts, timeLabel,
};
