// Shopify Desk: reads orders from Shopify only, keeps one DeskOrder per order, and applies the rules in lib/desk.js.
// Every change is checked against the state the person saw (rev), stamped with who did it, and appended to the order's log.
const crypto = require('crypto');
const { deskBus, DeskOrder, DeskShot, DispatchProof, ShopifyOrder, Order, ShipwayShipment, Setting, StaffUser } = require('../models');
const D = require('../lib/desk');
const FN = require('../lib/funnel');
const DP = require('../lib/dispatch');
const HS = require('../lib/holdSweep');
const PR = require('../lib/providers');
const AS = require('../lib/assign');
const OK = require('../lib/orderKey');
const F = require('../lib/flow');
const { resolveWindow } = require('../lib/windows');
const { parseYmd, fmtDate } = require('../lib/istTime');
const { rolesOf, isAdmin } = require('../lib/staffAuth');

const httpErr = D.httpErr;
const ACTIVE = ['confirm', 'pending', 'dispatch'];
const OPEN_STAGES = [...ACTIVE, 'cancelq', 'partialq']; // orders cancelled in Shopify are cancelled here too, from any of these
// Every stage where somebody has to work the order, so every one of them can be given to a person (see lib/assign.js for the slots).
const ASSIGNABLE = [...ACTIVE, 'cancelq', 'partialq', 'refundq'];
const ASSIGN_FIELDS = 'orderId stage fuNo dq assignee refund.step confirmedAt dueAt orderAt rev';

// ---------------------------------------------------------------- settings
// The queue starts from the day the desk was first opened, so the last 60 days of old orders do not flood it. Admins can move the date back.
async function getConfig() {
  const s = await Setting.findOne({ key: 'desk.config' }).lean();
  const cur = { ...D.DEFAULT_CONFIG, ...D.migrateConfig((s && s.value) || {}) }; // settings saved before pending follow-ups moved to hours are converted on read
  if (!cur.startFrom) {
    cur.startFrom = fmtDate(new Date());
    await Setting.findOneAndUpdate({ key: 'desk.config' }, { key: 'desk.config', value: cur }, { upsert: true });
  }
  return cur;
}
async function saveConfig(body) {
  const next = D.normaliseConfig(body || {}, await getConfig());
  await Setting.findOneAndUpdate({ key: 'desk.config' }, { key: 'desk.config', value: next }, { upsert: true });
  ingest().catch(() => {}); // a new start date may bring older orders in
  return next;
}

// ---------------------------------------------------------------- bringing Shopify orders into the queue
async function ingest(now = new Date()) {
  await sweepCancelQueue(now).catch((e) => console.warn('[desk] cancel-queue sweep failed:', e.message));
  const conf = await getConfig();
  const start = parseYmd(conf.startFrom);
  const orders = await ShopifyOrder.find({ createdAt: { $gte: start }, test: { $ne: true } }).select('orderId name createdAt cancelledAt replacementOf').lean();
  if (!orders.length) return { added: 0, cancelled: 0 };
  const have = await DeskOrder.find({ orderId: { $in: orders.map((o) => o.orderId) } }).select('orderId stage restoredAt').lean();
  const restored = new Set(have.filter((d) => d.restoredAt).map((d) => d.orderId)); // an admin restored these on purpose: leave them be
  const stageOf = new Map(have.map((d) => [d.orderId, d.stage]));
  const fresh = orders.filter((o) => !stageOf.has(o.orderId)).map((o) => D.initialState(o, conf, now));
  if (fresh.length) {
    try { await DeskOrder.insertMany(fresh, { ordered: false }); } catch (e) { if (e.code !== 11000 && !e.writeErrors) throw e; } // two syncs at once: the duplicate is simply skipped
  }
  await linkReplacements(orders, now); // "#1300-C" arrived: tell #1300 (and #1300-C) about each other
  const twinOf = new Map(orders.filter((o) => o.replacementOf && !o.cancelledAt).map((o) => [o.replacementOf, o])); // #1300 -> its live "-C" twin
  // Orders cancelled inside Shopify while the team was still working them
  let cancelled = 0;
  for (const o of orders.filter((x) => x.cancelledAt && !restored.has(x.orderId) && OPEN_STAGES.includes(stageOf.get(x.orderId)))) {
    const twin = twinOf.get(o.orderId); // cancelled because the team replaced it with "#1300-C" after a partial payment: not a lost sale
    const r = await DeskOrder.updateOne({ orderId: o.orderId, stage: { $in: OPEN_STAGES } }, {
      $set: { stage: 'cancelled', dueAt: null, cancel: { reason: twin ? `Partial payment: replaced by ${twin.name || OK.displayName(twin.orderId)}` : 'Cancelled in Shopify', note: '', at: new Date(o.cancelledAt), byName: 'Shopify', auto: true, fromStage: stageOf.get(o.orderId), ...(twin ? { replaced: true } : {}) } },
      $push: { log: { at: now, by: 'Shopify', action: 'shopify_cancel', stage: stageOf.get(o.orderId), fu: '', label: twin ? `Order was cancelled in Shopify and replaced by ${twin.name || OK.displayName(twin.orderId)}` : 'Order was cancelled in Shopify' } },
      $inc: { rev: 1 },
    });
    cancelled += r.modifiedCount || 0;
  }
  if (fresh.length) await autoAssign().catch((e) => console.warn('[desk] auto-assign failed:', e.message)); // new orders get their FU1 person at once
  return { added: fresh.length, cancelled };
}
// The 48-hour rule: a Pending order nobody confirmed or cancelled within cancelQueueHours moves to the Cancel queue, where the team takes the final
// decision. The system never cancels an order itself. Safe to repeat (only orders still in Pending are touched, and each write checks the order's revision).
async function sweepCancelQueue(now = new Date()) {
  const conf = await getConfig();
  const hours = Number(conf.cancelQueueHours) > 0 ? Number(conf.cancelQueueHours) : D.DEFAULT_CONFIG.cancelQueueHours;
  const cutoff = new Date(now.getTime() - hours * D.HOUR);
  const docs = await DeskOrder.find({ stage: 'pending', $or: [{ pendingSince: { $lte: cutoff } }, { pendingSince: null, lastDnpAt: { $lte: cutoff } }] }).select('orderId stage fuNo pendingSince lastDnpAt orderAt rev').limit(500).lean();
  let moved = 0;
  for (const doc of docs) {
    if (!D.cancelQueueDue(doc, conf, now)) continue;
    try { await applyTransition(doc, D.transition(doc, 'to_cancelq', {}, conf, { id: 'system', name: 'System' }, {}, now), { assign: false }); moved++; }
    catch (e) { if (e.status !== 409) console.warn(`[desk] cancel-queue move for #${doc.orderId} failed:`, e.message); } // 409: someone just decided it, which is exactly what we want
  }
  if (moved) await autoAssign().catch((e) => console.warn('[desk] auto-assign failed:', e.message)); // one pass for the whole batch: the Cancel queue has its own person rule
  return moved;
}
// "#1300-C" is in the desk: write the link on both sides (the original shows "replaced by #1300-C", the twin shows how much was already paid).
// Safe to repeat: only desk orders that are not linked yet are touched, so this is a few cheap lookups on every ingest.
async function linkReplacements(orders, now = new Date()) {
  const twins = orders.filter((o) => o.replacementOf);
  if (!twins.length) return 0;
  const todo = await DeskOrder.find({ orderId: { $in: twins.map((o) => o.orderId) }, 'replacement.linkedAt': null }).select('orderId').lean();
  let linked = 0;
  for (const t of todo) {
    const so = twins.find((o) => o.orderId === t.orderId); if (!so) continue;
    const baseId = so.replacementOf; const name = so.name || OK.displayName(so.orderId);
    // the original can itself be a "-C" (a second partial payment): its own key is baseId + (n - 1) * offset
    const origId = so.orderId - OK.C_OFFSET;
    const orig = await DeskOrder.findOne({ orderId: origId }).select('orderId partial stage').lean();
    const paid = orig && orig.partial && orig.partial.amount > 0 ? orig.partial.amount : null;
    await DeskOrder.updateOne({ orderId: so.orderId, 'replacement.linkedAt': null }, { $set: { replacementOf: origId, ...(paid != null ? { paidEarlier: paid } : {}), replacement: { orderId: origId, name: OK.displayName(origId), linkedAt: now } }, $push: { log: { at: now, by: 'System', action: 'partial_c_link', stage: 'dispatch', fu: '', label: paid != null ? `Balance order of ${OK.displayName(origId)}: ₹${paid} was already received there` : `Replaces ${OK.displayName(origId)}` } } });
    if (orig) await DeskOrder.updateOne({ orderId: origId }, { $set: { 'replacement.awaiting': false, 'replacement.orderId': so.orderId, 'replacement.name': name, 'replacement.linkedAt': now }, $push: { log: { at: now, by: 'System', action: 'partial_c_link', stage: orig.stage, fu: '', label: `${name} was created in Shopify and is in the Dispatch queue` } } });
    linked++;
  }
  return linked;
}
// Orders from before the start date that nobody has touched (see lib/staleQueue.js). preview = just count them.
async function staleQueue({ clear = false } = {}) {
  const SQ = require('../lib/staleQueue');
  const conf = await getConfig();
  const start = parseYmd(conf.startFrom);
  const filter = SQ.staleFilter(start);
  const count = await DeskOrder.countDocuments(filter);
  if (!clear) return { startFrom: conf.startFrom, count, removed: 0 };
  const r = await DeskOrder.deleteMany(filter);
  return { startFrom: conf.startFrom, count, removed: r.deletedCount || 0 };
}
let lastIngest = 0; let ingesting = null;
// Runs in the background: a tab switch never waits for it. (Before, the first request every 15 s sat through a full Shopify -> desk ingest.)
// The very first call after a server start still waits, so an empty desk is never shown.
async function ingestIfStale(maxAgeMs = 15000) {
  if (!CACHE_ON) { // test doubles: run it inline, as before
    if (Date.now() - lastIngest < maxAgeMs) return;
    lastIngest = Date.now();
    try { await ingest(); } catch (e) { console.warn('[desk] ingest failed:', e.message); }
    return;
  }
  if (ingesting || Date.now() - lastIngest < maxAgeMs) return;
  lastIngest = Date.now();
  // Never waits, not even the first time after a restart: the desk already holds every order it knew; new ones appear a moment later.
  ingesting = ingestIfChanged().catch((e) => console.warn('[desk] ingest failed:', e.message)).finally(() => { ingesting = null; });
}
// The full ingest reads every Shopify order and every desk order. Over a slow database link that competes with the people using the desk,
// so it only runs when the Shopify orders changed (count or newest update), and at least every 5 minutes regardless.
let ingestStamp = ''; let ingestFullAt = 0;
async function ingestIfChanged() {
  const [n, newest] = await Promise.all([ShopifyOrder.estimatedDocumentCount(), ShopifyOrder.findOne().sort({ updatedAt: -1 }).select('updatedAt').lean()]);
  const stamp = `${n}|${newest && newest.updatedAt ? new Date(newest.updatedAt).getTime() : 0}`;
  if (stamp === ingestStamp && Date.now() - ingestFullAt < 300000) { await sweepCancelQueue().catch((e) => console.warn('[desk] cancel-queue sweep failed:', e.message)); return; } // nothing new from Shopify, but the 48-hour clock keeps running
  const r = await ingest();
  ingestStamp = stamp; ingestFullAt = Date.now();
  return r;
}

// ---------------------------------------------------------------- actions
// assign: after the change, give the order (now in its next column) to the right person. The handover loop turns it off and does one pass for the whole batch.
async function applyTransition(doc, t, { assign = true } = {}) {
  // An order brought back from Cancelled is saved with dq: null, and MongoDB cannot write "dq.hold" (or any "dq.x") inside null. Remove the null first.
  if (doc.dq === null) await DeskOrder.updateOne({ orderId: doc.orderId, dq: null }, { $unset: { dq: 1 } });
  const upd = await DeskOrder.findOneAndUpdate({ orderId: doc.orderId, rev: doc.rev || 0 }, { $set: t.set, $push: { log: { $each: t.entries } }, $inc: { rev: 1 } }, { new: true }).lean();
  if (!upd) throw httpErr(409, 'Someone else just updated this order. Refresh to see its latest status.');
  if (assign) await autoAssign({ orderIds: [doc.orderId] }).catch((e) => console.warn('[desk] auto-assign failed:', e.message));
  return upd;
}
// With "team members see only their own orders" switched on, an order held by someone else can only be worked by them (or an admin).
async function assertCanWork(user, doc) {
  if (!user || isAdmin(user) || !doc.assignee || !doc.assignee.id) return;
  const cfg = await getAssignConfig();
  if (!AS.canWork(user, doc, cfg.visibility)) throw httpErr(403, `Order #${doc.orderId} is assigned to ${doc.assignee.name || 'someone else'}. Ask an admin to reassign it.`);
}
async function loadForAction(orderId, user = null) {
  const doc = await DeskOrder.findOne({ orderId }).lean();
  if (!doc) throw httpErr(404, `Order #${orderId} is not in the Shopify Desk`);
  await assertCanWork(user, doc);
  const so = await ShopifyOrder.findOne({ orderId }).select('total financialStatus').lean();
  return { doc, total: so ? so.total : null, financialStatus: so ? so.financialStatus : '' };
}

async function act(user, orderId, action, input = {}) {
  if (action === 'partial_paid') throw httpErr(400, 'Use the partial payment form');
  if (action === 'to_cancelq') throw httpErr(400, 'Orders move to the Cancel queue by themselves');
  const { doc, total, financialStatus } = await loadForAction(orderId, user);
  if (action === 'restore' && doc.cancel && doc.cancel.refunded) throw httpErr(409, `${OK.displayName(orderId)} was refunded and cancelled in Shiprocket, Shipway and Shopify. It cannot be restored: ask the customer to place a new order.`);
  if (action === 'restore' && doc.cancel && doc.cancel.replaced && doc.replacement && doc.replacement.orderId) {
    // A partial-paid original whose "-C" order is live: bringing it back would make two live orders for one customer (double dispatch).
    const twin = await DeskOrder.findOne({ orderId: doc.replacement.orderId }).select('orderId stage').lean();
    if (twin && twin.stage !== 'cancelled') throw httpErr(409, `${OK.displayName(orderId)} was replaced by ${doc.replacement.name || OK.displayName(twin.orderId)} after a partial payment, and that order is still live. Restoring this one would create a duplicate. Cancel ${doc.replacement.name || OK.displayName(twin.orderId)} first if it was a mistake.`);
  }
  const t = D.transition(doc, action, input, await getConfig(), user, { total, orderId, financialStatus });
  const out = brief(await applyTransition(doc, t)); // the order is now in its next column: give it to that column's person (refund steps have their own too)
  if (action === 'refund_process') out.refundResult = await propagateRefund(orderId); // awaited on purpose: the money has moved, so the team must see at once what could not be cancelled
  tagShopify(orderId, action === 'ppq_followup' && out.stage === 'dispatch' ? 'confirm' : action); // not awaited: Shopify being slow must never slow the team down
  if (action === 'cancel') out.cancelResult = await propagateCancel(orderId); // awaited, so the screen can say what was NOT cancelled
  return out;
}

// Step 1 of the Refund queue is done (the money was refunded by a person): cancel the order everywhere and tag it "team-refund".
// Each part logs its own result in the order's history and none can throw. The combined result is also saved on the order (refund.cancelResult)
// and returned, so the screen can say exactly which system still needs a hand-cancel. Safe to repeat: every part treats "already cancelled" as done.
async function propagateRefund(orderId) {
  const [shipway, shiprocket] = await Promise.all([cancelInShipway(orderId), cancelInShiprocket(orderId, { force: true })]);
  const shopify = await cancelInShopify(orderId, { refunded: true });
  await tagShopify(orderId, 'refund');
  const tag = await DeskOrder.findOne({ orderId }).select({ log: { $slice: -6 } }).lean().then((d) => ((d && d.log) || []).some((e) => e.action === 'shopify_tag_failed') ? 'failed' : 'done').catch(() => 'failed');
  const res = { shipway: shipway || { state: 'skipped' }, shiprocket, shopify, tag: { state: tag } };
  await DeskOrder.updateOne({ orderId }, { $set: { 'refund.cancelResult': res } }).catch(() => {});
  return res;
}

async function savePartial(user, orderId, { amount, notes, file }) {
  const { doc, total } = await loadForAction(orderId, user);
  const conf = await getConfig();
  let kind = null;
  if (file) {
    kind = F.sniffMedia(file.buffer);
    if (kind !== 'photo') throw httpErr(400, 'The screenshot must be a photo (JPG, PNG or WebP).');
  }
  const input = { amount, notes, screenshotId: file ? 'pending' : null };
  D.transition(doc, 'partial_paid', input, conf, user, { total, orderId }); // dry run: every rule is checked before anything is stored
  let shot = null;
  if (file) shot = await DeskShot.create({ orderId, mime: F.mimeOf(file.buffer), size: file.buffer.length, sha256: crypto.createHash('sha256').update(file.buffer).digest('hex'), data: file.buffer, byName: user.name });
  try {
    const t = D.transition(doc, 'partial_paid', { ...input, screenshotId: shot ? String(shot._id) : null }, conf, user, { total, orderId });
    const out = brief(await applyTransition(doc, t));
    tagShopify(orderId, 'partial_paid');
    if (conf.partialReplace === false) recordPartialInShopify(orderId); // old way. In the "-C" way the order is cancelled and re-created, so nothing is written onto it (and nothing is changed in Shiprocket)
    else {
      out.createNext = { name: OK.displayName(OK.replacementIdFor(orderId, OK.replacementNo(orderId) + 1)), total: t.set.partial ? t.set.partial.balance : null, original: OK.displayName(orderId) };
      if (conf.partialVia === 'shiprocket') out.autoReplace = await replaceInShiprocket(orderId); // the website makes the -C order in Shiprocket itself; never throws
    }
    return out;
  } catch (e) {
    if (shot) await DeskShot.deleteOne({ _id: shot._id }).catch(() => {});
    throw e;
  }
}
// PARTIAL PAYMENT, THE SHIPROCKET WAY (setting partialVia = "shiprocket"). The order was just cancelled in the website as "replaced by #1300-C". Here the
// website creates #1300-C in Shiprocket (COD = the balance) and cancels #1300 there, then adds #1300-C to its own orders so the usual "-C" rules take over
// (auto-confirmed, straight to the packing slip step). Nothing is done in Shopify. NEVER throws and never undoes the team's action: whatever goes wrong, the
// answer says so and the team does it the Shopify way instead (cancel in Shopify, create the "-C" order there). Result is written to the order's history.
// -> { state: 'done' | 'dry' | 'manual' | 'failed', name, original, total, reason?, cancelError? }
async function replaceInShiprocket(orderId) {
  const original = OK.displayName(orderId);
  const twinId = OK.replacementIdFor(orderId, OK.replacementNo(orderId) + 1);
  const name = OK.displayName(twinId);
  const log = (action, label) => DeskOrder.updateOne({ orderId }, { $push: { log: { at: new Date(), by: 'System', action, stage: '', fu: '', label } } }).catch(() => {});
  const out = { name, original, total: null };
  try {
    const SR = require('./shiprocketClient');
    if (!SR.isConfigured()) return { ...out, state: 'manual', reason: 'Shiprocket login is not set up on the server' };
    const doc = await DeskOrder.findOne({ orderId }).select('partial').lean();
    const so = await ShopifyOrder.findOne({ orderId }).lean();
    const paid = Number(doc && doc.partial && doc.partial.amount); const balance = Number(doc && doc.partial && doc.partial.balance);
    if (!so || !(paid > 0) || !(balance > 0)) return { ...out, state: 'manual', reason: 'the order amounts are not known' };
    out.total = balance;
    const r = await SR.replaceWithBalanceOrder(orderId, twinId, { orderTotal: paid + balance, paid, phone: (so.address && so.address.phone) || (so.customer && so.customer.phone) || '' });
    if (r.skipped === 'off') return { ...out, state: 'manual', reason: 'automatic Shiprocket creation is switched off on the server (SHIPROCKET_PARTIAL_SYNC)' };
    if (r.skipped) { await log('shiprocket_replace_skipped', `${name} was NOT created in Shiprocket automatically: ${r.skipped}. Create it the Shopify way.`); return { ...out, state: 'manual', reason: r.skipped }; }
    if (r.dry) { await log('shiprocket_replace_dry', `Test run (nothing sent): would create ${name} in Shiprocket with COD ₹${r.wantCod} and cancel ${original} there.`); return { ...out, state: 'dry', reason: 'test mode: nothing was sent to Shiprocket' }; }
    // Shiprocket now holds #1300-C. Add it to our own orders so the website shows it and the "-C" rules (auto-confirm, Dispatch) apply.
    const { _id, __v, ...base } = so; const now = new Date();
    await ShopifyOrder.updateOne({ orderId: twinId }, { $set: { ...base, orderId: twinId, shopifyId: '', name, replacementOf: orderId, createdAt: now, updatedAt: now, syncedAt: now, cancelledAt: null, test: false,
      financialStatus: 'PENDING', fulfillmentStatus: 'UNFULFILLED', subtotal: balance, shipping: 0, discounts: 0, total: balance, tags: [],
      note: `Balance order of ${original}: ₹${paid} was already received. Created in Shiprocket by the website.` } }, { upsert: true });
    await ingest(now);
    await log('shiprocket_replace', `${name} created in Shiprocket for ₹${balance} (Shiprocket order ${r.newOrderId || ''})${r.cancelled ? `; ${original} cancelled in Shiprocket` : `; ${original} could NOT be cancelled in Shiprocket (${r.cancelError || 'no reason'}): cancel it there by hand`}. Nothing was done in Shopify.`);
    return { ...out, state: 'done', cancelError: r.cancelled ? '' : (r.cancelError || 'unknown reason') };
  } catch (e) {
    console.warn(`[desk] Shiprocket balance order for #${orderId} failed:`, e.message);
    await log('shiprocket_replace_failed', `${name} was NOT created in Shiprocket: ${e.message}`);
    return { ...out, state: 'failed', reason: e.message };
  }
}
// What the team did -> the tag the Shopify order gets (Shipway shows tags Shopify holds, if your Shipway setup syncs them).
// Never blocks or fails the team's action: the result is written to the order's history instead.
// Off until SHOPIFY_SCOPES includes write_orders (the app must be re-approved in Shopify for that scope).
const TEAM_TAG = { confirm: 'team-confirmed', restore: 'team-confirmed', cancel: 'team-cancelled', partial_paid: 'team-partial-pay', hold: 'team_onhold', refund: D.REFUND_TAG }; // hold = Dispatch "Hold"; Resume goes back to team-confirmed (tagShopify removes team_onhold)
// Tag writes for ONE order run strictly one after the other (Hold, then Resume, in the order they were pressed). They used to run side by side, so a slow
// "team_onhold" call could finish AFTER the "team-confirmed" call that followed it and leave the order on hold in Shopify.
const tagChain = new Map();
function tagShopify(orderId, action) {
  const next = (tagChain.get(orderId) || Promise.resolve()).then(() => tagShopifyNow(orderId, action));
  tagChain.set(orderId, next);
  next.finally(() => { if (tagChain.get(orderId) === next) tagChain.delete(orderId); });
  return next; // never rejects (tagShopifyNow catches everything)
}
async function tagShopifyNow(orderId, action) {
  const tag = TEAM_TAG[action];
  if (!tag) return;
  const log = (action2, label) => DeskOrder.updateOne({ orderId }, { $push: { log: { at: new Date(), by: 'System', action: action2, stage: '', fu: '', label } } }).catch(() => {});
  try {
    const SC = require('./shopifyClient'); const cfg = require('../config');
    if (!SC.isConfigured() || !/(^|,)write_orders(,|$)/.test(cfg.shopify.scopes)) return; // not switched on: do nothing, no noise
    const so = await ShopifyOrder.findOne({ orderId }).select('shopifyId').lean();
    if (!so || !so.shopifyId) throw new Error('the order has no Shopify id yet');
    const others = Object.values(TEAM_TAG).filter((t) => t !== tag);
    await SC.setTeamTag(so.shopifyId, tag, others);
    await ShopifyOrder.updateOne({ orderId }, { $addToSet: { tags: tag } }).then(() => ShopifyOrder.updateOne({ orderId }, { $pull: { tags: { $in: others } } }));
    await log('shopify_tag', `Tag “${tag}” added in Shopify`);
  } catch (e) {
    console.warn(`[desk] Shopify tag ${tag} for #${orderId} failed:`, e.message);
    await log('shopify_tag_failed', `Tag “${tag}” NOT added in Shopify: ${e.message}`);
  }
}
// Self-healing for the hold tag. What the order's state says it must carry: held -> team_onhold, confirmed and not held (still in Dispatch, or handed over) -> team-confirmed.
// Any single Shopify call can fail (busy store, token refresh, a restart between the desk change and the tag call), and nothing retried it, so Shopify kept saying "on hold"
// after the team had resumed the order. This sweep compares the two and fixes the difference. Every try, good or bad, is written to the order's history by tagShopifyNow.
const HOLD_TAG = TEAM_TAG.hold;
const healTried = new Map(); // orderId -> when we last tried, so one order that keeps failing is not hammered
async function healTeamTags({ limit = 25, retryAfterMs = 30 * 60 * 1000, now = Date.now() } = {}) {
  const out = { resumed: 0, held: 0, skipped: 0 };
  const fresh = (id) => !(healTried.get(id) > now - retryAfterMs);
  const touch = (id) => healTried.set(id, now);
  // 1. Shopify still shows team_onhold, but the desk order is not held any more (resumed, packed or handed over)
  const tagged = await ShopifyOrder.find({ tags: HOLD_TAG, shopifyId: { $nin: [null, ''] } }).select('orderId').limit(500).lean();
  if (tagged.length) {
    const desks = await DeskOrder.find({ orderId: { $in: tagged.map((t) => t.orderId) }, stage: { $in: ['dispatch', 'dispatched'] } }).select('orderId stage dq.hold').lean();
    for (const d of desks) {
      if (out.resumed + out.held >= limit) break;
      if (DP.isHeld(d) || !fresh(d.orderId)) { out.skipped++; continue; }
      touch(d.orderId); await tagShopify(d.orderId, 'confirm'); out.resumed++;
    }
  }
  // 2. The desk order IS held, but Shopify does not show team_onhold
  const held = await DeskOrder.find({ stage: 'dispatch', 'dq.hold.at': { $ne: null } }).select('orderId stage dq.hold').limit(500).lean();
  if (held.length) {
    const have = new Set((await ShopifyOrder.find({ orderId: { $in: held.map((d) => d.orderId) }, tags: HOLD_TAG }).select('orderId').lean()).map((x) => x.orderId));
    const real = new Set((await ShopifyOrder.find({ orderId: { $in: held.map((d) => d.orderId) }, shopifyId: { $nin: [null, ''] } }).select('orderId').lean()).map((x) => x.orderId)); // wholesale rows have no Shopify order
    for (const d of held) {
      if (out.resumed + out.held >= limit) break;
      if (!DP.isHeld(d) || have.has(d.orderId) || !real.has(d.orderId) || !fresh(d.orderId)) { out.skipped++; continue; }
      touch(d.orderId); await tagShopify(d.orderId, 'hold'); out.held++;
    }
  }
  return out;
}

// Held orders whose parcel has already moved (booked outside this app, picked up, in transit, NDR, RTO, delivered), or whose "-C" balance order has shipped.
// Nothing looked at a held order again, so these stayed in the Hold queue for good. See lib/holdSweep.js for the rules. Safe to repeat: every write checks the
// order's revision, and an order that has left Hold is not looked at again.  dryRun: only report what would change.
let holdSweepBusy = false;
// The AWB(s) the packing team worked with. The courier lookup by ORDER NUMBER can answer with a newer, re-booked shipment (other AWB, status "Unknown") or with
// nothing at all, while the AWB the parcel really travelled on is still tracked: so a held order is also looked up by its own AWB.
const heldAwbs = (d) => [...new Set([d.dq && d.dq.awb && d.dq.awb.awb, d.dq && d.dq.packed && d.dq.packed.awb, d.dispatch && d.dispatch.awb].filter(Boolean).map(String))];
async function trackHeldByAwb(d, cache) {
  const rocket = require('./shiprocketClient');
  const { fromShiprocket, normalizeShiprocket } = require('../lib/shiprocketMap');
  const chosen = d.dq && d.dq.provider && d.dq.provider.name;
  if (chosen === 'shipway' || !rocket.isConfigured()) return null; // Shipway has no lookup by AWB here; a Shipway order is judged by its saved status
  for (const awb of heldAwbs(d)) {
    if (!cache.has(awb)) {
      let td = null;
      try { td = await rocket.trackByAwb(awb); } catch (e) { if (e.code === 'auth' || e.code === 'not_configured') throw e; }
      const shaped = td && fromShiprocket({ channel_order_id: OK.channelId(d.orderId), shipments: [{ awb, courier: '' }] }, td);
      cache.set(awb, shaped ? { ...normalizeShiprocket(shaped, OK.channelId(d.orderId)), provider: 'shiprocket', awbMatch: true } : null);
      await new Promise((r) => setTimeout(r, 120));
    }
    const hit = cache.get(awb);
    if (HS.usableShip(hit, d)) return hit;
  }
  return null;
}
// "#1300-C" looked up in Shiprocket by its name -> its stored shape when its parcel has moved, else null. Remembers the answer for this run.
async function twinAtShiprocket(twinKey, cache, asked, forOrderId) {
  const rocket = require('./shiprocketClient');
  if (!rocket.isConfigured()) return null;
  if (!cache.has(twinKey)) {
    let doc = null; let said = 'not found';
    try {
      const r = await rocket.getOrderShipment(twinKey);
      if (r.found) {
        const { fromShiprocket, normalizeShiprocket } = require('../lib/shiprocketMap');
        const shaped = fromShiprocket(r.response.order, r.response.track);
        if (shaped) { doc = { ...normalizeShiprocket(shaped, r.id), provider: 'shiprocket', awbMatch: true }; said = `${doc.status} [${doc.group}] AWB ${doc.awb}`; } else said = 'in Shiprocket, no AWB yet';
      }
    } catch (e) { said = `lookup failed: ${e.message}`; } // never stops the sweep: the reason is shown in the report
    cache.set(twinKey, { doc, said });
    await new Promise((r) => setTimeout(r, 120));
  }
  const hit = cache.get(twinKey);
  asked.set(forOrderId, `${OK.displayName(twinKey)} at Shiprocket: ${hit.said}`);
  return hit.doc && HS.usableShip(hit.doc, { dq: {} }) ? hit.doc : null;
}
// Admin helper: what Shiprocket's tracking really answers for these AWBs (status fields only), for orders that stay "Unknown".
async function trackDebug(awbs) {
  const rocket = require('./shiprocketClient');
  if (!rocket.isConfigured()) throw httpErr(400, 'Shiprocket is not connected on this server');
  const out = [];
  for (const awb of [...new Set((awbs || []).map((a) => String(a).trim()).filter(Boolean))].slice(0, 20)) {
    const td = await rocket.trackByAwb(awb);
    const t = (td && td.shipment_track && td.shipment_track[0]) || {};
    out.push(td ? { awb, track_status: td.track_status, shipment_status: td.shipment_status, error: td.error || null, current_status: t.current_status || null, courier: t.courier_name || null, pickup_date: t.pickup_date || null, delivered_date: t.delivered_date || null, activities: (td.shipment_track_activities || []).slice(0, 4).map((a) => ({ date: a.date, status: a.status, label: a['sr-status-label'], activity: a.activity, location: a.location })) } : { awb, tracking: 'none' });
    await new Promise((r) => setTimeout(r, 120));
  }
  return out;
}
async function reconcileHeld({ limit = 300, refresh = true, dryRun = false, now = new Date() } = {}) {
  if (holdSweepBusy) throw httpErr(409, 'The Hold queue check is already running');
  holdSweepBusy = true;
  const out = { checked: 0, handedOver: [], replaced: [], left: [], refreshed: 0, trackedByAwb: 0, failed: [] };
  try {
    const held = await DeskOrder.find({ stage: 'dispatch', 'dq.hold.at': { $ne: null } }).sort({ 'dq.hold.at': 1 }).limit(limit).lean();
    out.checked = held.length;
    if (!held.length) return out;
    const heldIds = held.map((d) => d.orderId);
    // The "-C" twin of each held original: linked on the original, pointing back at it, or simply the next key (#1300 -> #1300-C = 10001300, #1300-C2 = 20001300).
    // The links are missing on orders whose twin was made by hand, so the key is the safety net.
    const keyTwins = (d) => (d.orderId < OK.C_OFFSET ? [OK.replacementIdFor(d.orderId, 1), OK.replacementIdFor(d.orderId, 2)] : []);
    const twinKeys = [...new Set([...held.map((d) => d.replacement && d.replacement.orderId).filter(Boolean), ...held.flatMap(keyTwins)])];
    const twins = await DeskOrder.find({ $or: [{ orderId: { $in: twinKeys } }, { replacementOf: { $in: heldIds } }] }).lean();
    const twinFor = (d) => {
      const mine = twins.filter((t) => t.replacementOf === d.orderId || (d.replacement && d.replacement.orderId === t.orderId) || keyTwins(d).includes(t.orderId) && t.stage !== 'cancelled');
      return mine.find((t) => t.stage === 'dispatched') || mine.find((t) => t.stage === 'dispatch') || mine[0] || null; // the twin that has gone furthest
    };
    const watchIds = [...new Set([...heldIds, ...twinKeys, ...twins.map((t) => t.orderId)])];
    // ask the couriers again for anything we have not asked about lately (only where the shipment can still change)
    if (refresh) {
      const shipSync = require('./shipwaySync'); const client = require('./shipwayClient'); const rocket = require('./shiprocketClient');
      const have = new Map((await ShipwayShipment.find({ orderId: { $in: watchIds } }).select('orderId final checkedAt provider found awb').lean()).map((h) => [h.orderId, h]));
      const docOf = new Map([...held, ...twins].map((d) => [d.orderId, d]));
      for (const id of watchIds) {
        const h = have.get(id);
        if (h && (h.final || Date.now() - new Date(h.checkedAt || 0).getTime() < 30 * 60 * 1000)) continue;
        if (!docOf.has(id)) continue; // a key that is no order of ours is not worth a courier call
        const chosen = docOf.get(id).dq && docOf.get(id).dq.provider && docOf.get(id).dq.provider.name;
        const tryProviders = chosen ? [chosen] : ['shipway', 'shiprocket'];
        for (const p of tryProviders) {
          if (p === 'shiprocket' ? !rocket.isConfigured() : !client.isConfigured()) continue;
          try { const r = await shipSync.refreshOne(id, p); out.refreshed++; if (r.found) break; } catch (e) { if (e.code === 'auth' || e.code === 'not_configured') break; out.failed.push({ orderId: id, error: e.message }); }
        }
        await new Promise((r) => setTimeout(r, 120)); // be gentle with the couriers
      }
    }
    const ships = await ShipwayShipment.find({ orderId: { $in: watchIds }, found: true }).lean();
    const shipOf = new Map(ships.map((x) => [x.orderId, x]));
    const awbCache = new Map(); const twinCache = new Map(); const asked = new Map(); // asked: what the couriers said about orders that stay on hold
    // the saved answer when it proves the parcel moved; otherwise (refresh on) ask the courier about the AWB the team used
    const shipFor = async (d) => {
      const saved = shipOf.get(d.orderId);
      if (HS.usableShip(saved, d)) return saved;
      if (!refresh) return saved;
      try { const t = await trackHeldByAwb(d, awbCache); if (t) { out.trackedByAwb++; return t; } } catch (e) { out.failed.push({ orderId: d.orderId, error: e.message }); }
      // The team may have booked it in one service and shipped it from the other (Shipway lookups need no AWB). Trusted only when it carries the AWB the team used.
      const client = require('./shipwayClient');
      if (client.isConfigured() && !(saved && (saved.provider || 'shipway') === 'shipway' && HS.usableShip(saved, d))) {
        try {
          const r = await client.getOrderShipmentDetails(d.orderId);
          if (r.found) {
            const { normalizeShipment } = require('../lib/shipwayMap');
            const x = { ...normalizeShipment(r.response, r.id), provider: 'shipway' };
            // Shipway answered for this exact order number with a tracking number, so the order really is in Shipway. When its parcel has moved (usableShip checks the group),
            // that is proof enough, even if the AWB is not the one the team typed here (the team booked it again in Shipway, or shipped it from there directly).
            if (x.awb) { x.awbMatch = true; if (HS.usableShip(x, d)) { out.trackedByAwb++; return x; } }
            asked.set(d.orderId, `Shipway: ${x.status || '?'} [${x.group || '-'}] (AWB ${x.awb || '-'})`);
          }
        } catch (e) { if (e.code !== 'auth' && e.code !== 'not_configured') out.failed.push({ orderId: d.orderId, error: e.message }); }
      }
      return saved;
    };
    for (const d of held) {
      let twin = twinFor(d); let twinShip = null;
      if (twin && twin.stage === 'cancelled') twin = null; // a cancelled -C order proves nothing: look for the live one below (key, then Shiprocket by name)
      if (twin) twinShip = await shipFor(twin);
      else { // no desk order for the twin, but the courier may still hold one under its key
        const k = keyTwins(d).find((id) => HS.usableShip(shipOf.get(id), { dq: {} }));
        if (k) { twin = { orderId: k, stage: null }; twinShip = shipOf.get(k); }
      }
      // A "-C" twin made in Shiprocket itself leaves no trace here (no desk order, no saved status): ask Shiprocket for "<number>-C" by name.
      const twinProven = twin && (twin.stage === 'dispatched' || HS.usableShip(twinShip, twin.dq ? twin : { dq: {} }));
      if (refresh && !twinProven && !d.replacementOf && d.orderId < OK.C_OFFSET) {
        const notes = [];
        for (const n of [1, 2]) { // #1300-C, then #1300-C2
          const key = OK.replacementIdFor(d.orderId, n);
          const t = await twinAtShiprocket(key, twinCache, asked, d.orderId);
          notes.push(asked.get(d.orderId));
          if (t) { twin = twin && twin.orderId === key ? twin : { orderId: key, stage: null }; twinShip = t; break; }
        }
        if (!twinShip || !HS.usableShip(twinShip, { dq: {} })) asked.set(d.orderId, notes.filter(Boolean).join(' | '));
      }
      const own = await shipFor(d);
      const verdict = HS.decide({ doc: d, ship: own, twin, twinShip });
      if (!verdict) { // why it stays: what we saw, so a person can tell "nothing yet" from "we cannot see it"
        const seen = heldAwbs(d).map((a) => (awbCache.has(a) ? `${a}: ${awbCache.get(a) ? awbCache.get(a).status + ' [' + awbCache.get(a).group + ']' : 'courier has no tracking'}` : null)).filter(Boolean);
        out.left.push({ orderId: d.orderId, name: OK.displayName(d.orderId), step: d.dq && d.dq.step, provider: (d.dq && d.dq.provider && d.dq.provider.name) || null, deskAwb: heldAwbs(d), saved: own ? `${own.status} [${own.group}] AWB ${own.awb || '-'} (${own.provider || 'shipway'})` : 'none', byAwb: seen, other: asked.get(d.orderId) || null, twin: twin ? OK.displayName(twin.orderId) : null });
        continue;
      }
      try {
        if (verdict.action === 'handed_over') {
          if (!dryRun) await applyTransition(d, HS.handedOverUpdate(d, verdict.ship, now), { assign: false });
          out.handedOver.push({ orderId: d.orderId, name: OK.displayName(d.orderId), status: verdict.ship.status, group: verdict.ship.group, awb: verdict.ship.awb });
        } else {
          const name = (d.replacement && d.replacement.orderId === twin.orderId && d.replacement.name) || OK.displayName(twin.orderId);
          if (!dryRun) await applyTransition(d, HS.replacedUpdate(d, twin, name, now), { assign: false });
          out.replaced.push({ orderId: d.orderId, name: OK.displayName(d.orderId), twin: name });
        }
      } catch (e) { if (e.status !== 409) out.failed.push({ orderId: d.orderId, error: e.message }); } // 409: someone just resumed or moved it, which is fine
    }
    if (out.left.length || out.failed.length) console.log(`[desk] Hold sweep: ${out.left.length} still on hold (${out.left.slice(0, 15).map((x) => `${x.name}: ${x.other || x.saved}`).join('; ')}), ${out.failed.length} lookup/save problems${out.failed.length ? ` (${out.failed.slice(0, 5).map((f) => `#${f.orderId}: ${f.error}`).join('; ')})` : ''}`);
    if (!dryRun && (out.handedOver.length || out.replaced.length)) {
      transitCache = new Map(); // the In-transit tab must show the new orders at once
      console.log(`[desk] Hold sweep: ${out.handedOver.length} moved to In-transit orders, ${out.replaced.length} closed as replaced by their -C order`);
    }
    return out;
  } finally { holdSweepBusy = false; }
}

// A partial payment is also recorded ON the Shopify order (a manual payment), so Shopify's Paid and Balance lines show it, not only a note.
// Never blocks the team's action: the result, good or bad, is written to the order's history. Needs the write_orders scope.
async function recordPartialInShopify(orderId) {
  // Shopify (manual payment, or note + tag on Basic plan) and then Shiprocket COD balance. Logs its own result in the order's history and never throws.
  const log = (action, label) => DeskOrder.updateOne({ orderId }, { $push: { log: { at: new Date(), by: 'System', action, stage: '', fu: '', label } } }).catch(() => {});
  try {
    const SP = require('./shopifyPartial');
    if (!SP.enabled()) { await log('shopify_payment_failed', 'Partial payment NOT sent to Shopify or Shiprocket: SHOPIFY_SCOPES does not include write_orders'); return; }
    await SP.syncDesk(orderId);
  } catch (e) {
    console.warn(`[desk] partial sync for #${orderId} failed:`, e.message);
    await log('shopify_payment_failed', `Partial payment NOT sent to Shopify or Shiprocket: ${e.message}`);
  }
}
// The team cancelled an order (the \"team-cancelled\" action): cancel it in Shipway too, straight away, so no AWB or pickup is made for it.
// Orders the team booked with Shiprocket are left alone (they are Shiprocket's to cancel). Never blocks or fails the team's action:
// the result is written to the order's history. Off with SHIPWAY_CANCEL_ON_TEAM_CANCEL=0.
async function cancelInShipway(orderId) {
  const log = (action, label) => DeskOrder.updateOne({ orderId }, { $push: { log: { at: new Date(), by: 'System', action, stage: '', fu: '', label } } }).catch(() => {});
  try {
    const cfg = require('../config'); const client = require('./shipwayClient');
    if (!cfg.shipway.cancelOnTeamCancel || !(client.isConfigured() || client.isMock())) return { state: 'off' };
    const d = await DeskOrder.findOne({ orderId }).select('dq').lean();
    if (d && PR.providerOf(d) !== 'shipway' && d.dq && d.dq.provider) return { state: 'skipped', message: 'booked with another service' }; // booked with another service
    const r = await client.cancelOrder(orderId);
    if (r.cancelled) { await log('shipway_cancel', 'Order cancelled in Shipway too'); return { state: 'cancelled' }; }
    else if (r.notFound) { await log('shipway_cancel_skipped', 'Not cancelled in Shipway: the order is not in Shipway'); return { state: 'not_found' }; }
    else { await log('shipway_cancel_failed', `NOT cancelled in Shipway: ${r.message}`); return { state: 'failed', message: r.message }; }
  } catch (e) {
    console.warn(`[desk] Shipway cancel for #${orderId} failed:`, e.message);
    await log('shipway_cancel_failed', `NOT cancelled in Shipway: ${e.message}`);
    return { state: 'failed', message: e.message };
  }
}
// Cancel the order in Shopify itself, so the three systems agree. Never blocks the action, never throws; the result goes to the order's history.
// Skipped (and said so in the history) when Shopify already shows it cancelled, when the order is paid (a refund is a money decision for a person),
// when it is a "-C" order the website created in Shiprocket (it has no Shopify order), or when write_orders is not granted.
// -> { state: 'cancelled' | 'already' | 'skipped' | 'failed' | 'off', message }
async function cancelInShopify(orderId, { refunded = false } = {}) {
  const log = (action, label) => DeskOrder.updateOne({ orderId }, { $push: { log: { at: new Date(), by: 'System', action, stage: '', fu: '', label } } }).catch(() => {});
  try {
    const SC = require('./shopifyClient'); const cfg = require('../config');
    if (!cfg.shopify.cancelOnCancel || !SC.isConfigured() || !/(^|,)write_orders(,|$)/.test(cfg.shopify.scopes)) {
      await log('shopify_cancel_skipped', 'NOT cancelled in Shopify: Shopify cancel is off or SHOPIFY_SCOPES does not include write_orders');
      return { state: 'off', message: 'Shopify cancel is off or write_orders is not granted' };
    }
    const so = await ShopifyOrder.findOne({ orderId }).select('shopifyId cancelledAt financialStatus').lean();
    if (!so || !so.shopifyId) { await log('shopify_cancel_skipped', 'Not cancelled in Shopify: this order has no Shopify order'); return { state: 'skipped', message: 'no Shopify id' }; }
    if (so.cancelledAt) return { state: 'already', message: 'Already cancelled in Shopify' };
    if (!refunded && /^(PAID|PARTIALLY_PAID|PARTIALLY_REFUNDED)$/i.test(String(so.financialStatus || ''))) { await log('shopify_cancel_skipped', `NOT cancelled in Shopify: it is ${so.financialStatus}. Cancel it in Shopify with the refund by hand.`); return { state: 'skipped', message: 'paid order' }; }
    const r = await SC.cancelOrder(so.shopifyId, { note: refunded ? 'Refunded and cancelled from the Reminder Hub (team-refund)' : 'Cancelled from the Reminder Hub' });
    await ShopifyOrder.updateOne({ orderId }, { $set: { cancelledAt: new Date() } }).catch(() => {});
    await log('shopify_cancel', r.already ? 'Already cancelled in Shopify' : 'Order cancelled in Shopify too');
    return { state: r.already ? 'already' : 'cancelled', message: '' };
  } catch (e) {
    console.warn(`[desk] Shopify cancel for #${orderId} failed:`, e.message);
    await log('shopify_cancel_failed', `NOT cancelled in Shopify: ${e.message}`);
    return { state: 'failed', message: e.message };
  }
}
// One place for "this order was cancelled here": cancel it everywhere else. Each part logs its own result and none can fail the team's action.
async function propagateCancel(orderId) {
  const [shipway, shiprocket, shopify] = await Promise.all([cancelInShipway(orderId), cancelInShiprocket(orderId, { force: true }), cancelInShopify(orderId)]);
  return { shipway, shiprocket, shopify };
}
// Cancel an order in Shiprocket too, so nothing is booked or picked up for it. (The system no longer cancels orders itself: this runs when the team cancels.)
// Never blocks the action and never throws: the result is written to the order's history. Off with SHIPROCKET_CANCEL_ON_AUTO_CANCEL=0.
// -> { state: 'cancelled' | 'already' | 'not_found' | 'blocked' | 'failed' | 'off', message }
async function cancelInShiprocket(orderId, { force = false } = {}) {
  const log = (action, label) => DeskOrder.updateOne({ orderId }, { $push: { log: { at: new Date(), by: 'System', action, stage: '', fu: '', label } } }).catch(() => {});
  try {
    const cfg = require('../config'); const client = require('./shiprocketClient');
    if ((!force && !cfg.shiprocket.cancelOnAutoCancel) || !(client.isConfigured() || client.isMock())) return { state: 'off', message: 'Shiprocket cancel is off or Shiprocket is not set up' };
    const r = await client.cancelOrder(orderId);
    if (r.cancelled) { await log('shiprocket_cancel', 'Order cancelled in Shiprocket too'); return { state: 'cancelled', message: r.message }; }
    if (r.already) { await log('shiprocket_cancel_skipped', 'Already cancelled in Shiprocket'); return { state: 'already', message: r.message }; }
    if (r.notFound) { await log('shiprocket_cancel_skipped', 'Not cancelled in Shiprocket: the order is not in Shiprocket'); return { state: 'not_found', message: r.message }; }
    await log('shiprocket_cancel_failed', `NOT cancelled in Shiprocket: ${r.message}`);
    return { state: r.moving ? 'blocked' : 'failed', message: r.message };
  } catch (e) {
    console.warn(`[desk] Shiprocket cancel for #${orderId} failed:`, e.message);
    await log('shiprocket_cancel_failed', `NOT cancelled in Shiprocket: ${e.message}`);
    return { state: 'failed', message: e.message };
  }
}
// A cancelled order goes straight back to the first Dispatch step (Generate label), not to the confirm queue: it was already confirmed by the customer once.
// Used by the one-off cleanup of recently cancelled low-risk orders (recancel-sweep.mjs). The Shopify / Shiprocket side is NOT touched: cancelling there is final.
async function restoreToDispatch(orderId, who = { id: 'system', name: 'System' }, note = '') {
  const doc = await DeskOrder.findOne({ orderId }).lean();
  if (!doc) throw httpErr(404, `Order #${orderId} is not in the Shopify Desk`);
  if (doc.stage !== 'cancelled') throw httpErr(409, `Order #${orderId} is not cancelled.`);
  if (doc.cancel && doc.cancel.refunded) throw httpErr(409, `Order #${orderId} was refunded: it cannot be restored.`);
  const now = new Date();
  const set = { stage: 'dispatch', fuNo: 0, dueAt: null, cancel: null, replacement: null, pendingSince: null, dq: null, confirmedAt: now, confirmedAtFu: 'Restored', confirmedBy: who.name, confirmedVia: 'restore_low_risk', restoredAt: now };
  const entries = [{ at: now, by: who.name, byId: who.id, stage: 'dispatch', fu: '', action: 'restore', label: `Brought back from Cancelled to the Dispatch queue (Generate label)${note ? ` · ${note}` : ''}` }];
  return brief(await applyTransition(doc, { set, entries }, { assign: true }));
}
const brief = (d) => ({ orderId: d.orderId, stage: d.stage, fuNo: d.fuNo, status: D.statusLabel(d), dueAt: d.dueAt || null });

async function shotFile(id) {
  if (!/^[0-9a-f]{24}$/i.test(String(id))) throw httpErr(404, 'Screenshot not found');
  const s = await DeskShot.findById(id).lean();
  if (!s) throw httpErr(404, 'Screenshot not found');
  return s;
}

// ---------------------------------------------------------------- cards
const SHOP_FIELDS = 'orderId name createdAt cancelledAt financialStatus fulfillmentStatus paymentGateways currency subtotal shipping discounts total note tags customer address items itemsSummary marketing';
const addressLine = (a = {}) => [a.line1, a.line2, a.city, a.state, a.zip].filter(Boolean).join(', ');
const paymentLabel = (s) => (s && ((s.paymentGateways || []).join(', ') || s.financialStatus)) || '';

// null until the Generate label step is marked done and the team has chosen. Orders already past the slip step before Shiprocket existed count as Shipway.
const deskProviderOrNull = (desk) => (desk.dq && desk.dq.provider && desk.dq.provider.name ? PR.norm(desk.dq.provider.name) : desk.dq && desk.dq.step && desk.dq.step !== 'slip' ? PR.DEFAULT_PROVIDER : (desk.stage === 'dispatched' ? PR.DEFAULT_PROVIDER : null));

function cardOf(desk, shop, conf, ship) {
  const s = shop || {};
  const c = s.customer || {};
  const a = s.address || {};
  const rawPhone = c.phone || a.phone || null;
  const total = s.total == null ? null : s.total;
  const collect = D.collectAmount(total, s.financialStatus, desk.partial);
  const itemsShort = String(s.itemsSummary || '').slice(0, 90);
  const text = D.renderTemplate(conf.whatsappTemplate, { name: D.firstName(c.name || a.name), order: s.name || OK.displayName(desk.orderId), items: itemsShort, amount: total == null ? '' : Math.round(total), balance: collect == null ? '' : Math.round(collect) });
  const last = (desk.log || []).filter((e) => e.action !== 'enter_queue' && e.action !== 'assign').slice(-1)[0];
  const slotNow = AS.slotOf(desk);
  const asg = desk.assignee && desk.assignee.id && (!desk.assignee.slot || !slotNow || desk.assignee.slot === slotNow) ? desk.assignee : null; // a person given the order in an earlier column does not show here
  return {
    orderId: desk.orderId, orderName: s.name || OK.displayName(desk.orderId), orderAt: desk.orderAt, stage: desk.stage, fuNo: desk.fuNo, fu: D.fuLabel(desk), fuShown: D.fuName(conf.labels, D.fuLabel(desk)), status: D.statusLabel(desk, conf.labels),
    assignee: asg ? { id: asg.id, name: asg.name, auto: !!asg.auto, at: asg.at || null } : null,
    dueAt: desk.dueAt || null, pendingSince: desk.pendingSince || null, dnpCount: desk.dnpCount || 0, lastDnpAt: desk.lastDnpAt || null, lastAction: last ? { label: last.label, by: last.by, at: last.at } : null,
    name: c.name || a.name || null, phone: D.dialNumber(rawPhone), wa: D.waLink(rawPhone, text), email: c.email || null,
    city: a.city || null, state: a.state || null, address: addressLine(a),
    items: s.itemsSummary || '', itemsList: s.items || [], total, collect, payment: paymentLabel(s), financialStatus: s.financialStatus || '',
    source: s.marketing && (s.marketing.sourceGroup || s.marketing.utmSource) || '', campaign: s.marketing && s.marketing.utmCampaign || '',
    cancelQueue: desk.stage === 'cancelq' ? (desk.cancelQueue || null) : null,
    partial: desk.partial && desk.partial.amount ? desk.partial : null, cancel: desk.cancel && desk.cancel.reason ? desk.cancel : null,
    dispatch: desk.dispatch && desk.dispatch.at ? desk.dispatch : null, confirmedAt: desk.confirmedAt || null, confirmedAtFu: desk.confirmedAtFu || '',
    shipway: ship ? { status: ship.status, group: ship.group, carrier: ship.carrier, awb: ship.awb, provider: ship.provider || 'shipway' } : null,
    provider: deskProviderOrNull(desk),
    dq: desk.dq && desk.dq.step ? { step: desk.dq.step, provider: deskProviderOrNull(desk), shipCheck: desk.dq.shipCheck && desk.dq.shipCheck.state ? desk.dq.shipCheck : null, slip: desk.dq.slip || null, awb: desk.dq.awb && desk.dq.awb.awb ? desk.dq.awb : null, packed: desk.dq.packed || null, handover: desk.dq.handover || null, manifest: desk.dq.manifest && desk.dq.manifest.id ? desk.dq.manifest : null, manifestError: DP.manifestError(desk), hold: desk.dq.hold && desk.dq.hold.at ? desk.dq.hold : null } : null,
    partialQueue: desk.partialQueue && desk.partialQueue.at ? desk.partialQueue : null, confirmedVia: desk.confirmedVia || '',
    rtoRisk: desk.rtoRisk && desk.rtoRisk.level ? { level: desk.rtoRisk.level, label: desk.rtoRisk.label || '' } : null,
    refundDue: !!(desk.stage === 'cancelled' && desk.partial && desk.partial.amount && !(desk.cancel && (desk.cancel.replaced || desk.cancel.refunded))),
    refund: desk.refund && desk.refund.at ? desk.refund : null, refundable: D.refundable(desk, s), // refundable: { kind, amount } when the Send to Refund queue button applies
    // "-C" flow: on the original -> what it was replaced by (or is still waiting for); on the twin -> what was already paid on the original
    replacement: desk.replacement && (desk.replacement.awaiting || desk.replacement.name) ? { awaiting: !!desk.replacement.awaiting, expectedName: desk.replacement.expectedName || '', expectedTotal: desk.replacement.expectedTotal == null ? null : desk.replacement.expectedTotal, name: desk.replacement.name || '' } : null,
    replacementOf: desk.replacementOf || null, replacesName: desk.replacementOf ? OK.displayName(desk.replacementOf) : '', paidEarlier: desk.paidEarlier || null,
  };
}

// An order cancelled in Shopify and later brought back to Dispatch has total 0 and no items in the Shopify copy (Shopify zeroes cancelled orders).
// The sheet row still has the real amount and product, so fill the gaps from it. Display only: nothing is saved.
async function fillFromSheet(shops) {
  const gaps = shops.filter((s) => !s.total || !s.itemsSummary);
  if (!gaps.length) return;
  const rows = await Order.find({ orderId: { $in: gaps.map((s) => s.orderId) }, excluded: null }).select('orderId amount product').lean();
  const by = new Map(rows.map((r) => [r.orderId, r]));
  for (const s of gaps) {
    const r = by.get(s.orderId);
    if (!r) continue;
    if (!s.total && r.amount > 0) s.total = r.amount;
    if (!s.itemsSummary && r.product) s.itemsSummary = r.product;
  }
}

async function withShop(desks, { ship = false } = {}) {
  const ids = desks.map((d) => d.orderId);
  const [conf, shops, ships] = await Promise.all([
    getConfig(),
    ShopifyOrder.find({ orderId: { $in: ids } }).select(SHOP_FIELDS).lean(),
    ship ? ShipwayShipment.find({ orderId: { $in: ids }, found: true }).select('orderId status group carrier awb provider').lean() : [],
  ]);
  await fillFromSheet(shops).catch((e) => console.warn('[desk] sheet fallback failed:', e.message));
  const sBy = new Map(shops.map((s) => [s.orderId, s]));
  const hBy = new Map(ships.map((s) => [s.orderId, s]));
  return desks.map((d) => cardOf(d, sBy.get(d.orderId), conf, hBy.get(d.orderId)));
}

const esc = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// Search by order number, customer name, phone, email or item. Returns null when there is nothing to search for.
async function searchIds(q) {
  const exact = String(q || '').trim().match(/^#(\d{1,9})(?:-C(\d{0,2}))?$/i); // "#1300" or "#1300-C" means that one order only
  if (exact) return [exact[2] === undefined ? Number(exact[1]) : OK.replacementIdFor(exact[1], Number(exact[2] || 1))];
  const t = String(q || '').trim().replace(/^#/, '');
  if (!t) return null;
  const or = [];
  if (/^\d{1,9}$/.test(t)) or.push({ orderId: Number(t) });
  const digits = t.replace(/\D/g, '');
  if (digits.length >= 4) or.push({ 'customer.phone': new RegExp(esc(digits.slice(-10)) + '$') }, { 'address.phone': new RegExp(esc(digits.slice(-10)) + '$') });
  const rx = new RegExp(esc(t), 'i');
  or.push({ 'customer.name': rx }, { 'address.name': rx }, { 'customer.email': rx }, { itemsSummary: rx });
  return (await ShopifyOrder.find({ $or: or }).select('orderId').limit(2000).lean()).map((o) => o.orderId);
}

// ---------------------------------------------------------------- queue tabs
const SORT = { confirm: { dueAt: 1 }, pending: { dueAt: 1 }, todo: { confirmedAt: 1 }, done: { 'dispatch.at': -1 }, cancelled: { 'cancel.at': -1 }, partial: { 'partial.at': -1 } };

// counts() is asked for by the tab bar, the sidebar badges and every list: one answer is shared for a few seconds,
// and any write to a desk order throws it away so numbers still move the moment someone acts.
let countsCache = null; let countsInflight = null; const COUNTS_TTL = 4000;
let transitCache = new Map(); const TRANSIT_TTL = 8000;
const CACHE_ON = !!deskBus; // test doubles for ../models have no write bus: then nothing is cached
if (CACHE_ON) deskBus.on('write', () => { countsCache = null; transitCache = new Map(); });
async function counts(now = new Date()) {
  if (!CACHE_ON) return countsFresh(now);
  if (countsCache && Date.now() - countsCache.at < COUNTS_TTL) return { ...countsCache.value, now };
  if (!countsInflight) {
    countsInflight = countsFresh(new Date()).then((v) => { countsCache = { at: Date.now(), value: v }; return v; }).finally(() => { countsInflight = null; });
  }
  return { ...(await countsInflight), now };
}
async function countsFresh(now = new Date()) {
  await ingestIfStale();
  // everything counts() needs is asked for at the same moment (one round trip to the database, not three)
  const [agg, dueAgg, partialN, inQueue, dconf] = await Promise.all([
    DeskOrder.aggregate([{ $group: { _id: { stage: '$stage', fuNo: '$fuNo' }, n: { $sum: 1 } } }]),
    DeskOrder.aggregate([{ $match: { stage: { $in: ['confirm', 'pending'] }, dueAt: { $lte: now } } }, { $group: { _id: { stage: '$stage', fuNo: '$fuNo' }, n: { $sum: 1 } } }]),
    DeskOrder.countDocuments({ 'partial.amount': { $gt: 0 } }),
    DeskOrder.find({ stage: 'dispatch' }).select('orderId dq confirmedAt orderAt').lean(),
    getDispatchConfig(),
  ]);
  const dueBy = new Map(dueAgg.map((r) => [`${r._id.stage}:${r._id.fuNo}`, r.n]));
  const out = { confirm: { total: 0, due: 0, fu: [0, 0, 0], dueFu: [0, 0, 0] }, pending: { total: 0, due: 0, fu: [0, 0, 0], dueFu: [0, 0, 0] }, partialq: { total: 0, fu: [0, 0, 0] }, cancelq: 0, refundq: 0, dispatch: 0, dispatched: 0, cancelled: 0, partial: 0, now };
  for (const r of agg) {
    const { stage, fuNo } = r._id;
    if (stage === 'confirm' || stage === 'pending') {
      const o = out[stage]; const due = dueBy.get(`${stage}:${fuNo}`) || 0; o.total += r.n; o.due += due;
      if (fuNo >= 1 && fuNo <= 3) { o.fu[fuNo - 1] += r.n; o.dueFu[fuNo - 1] += due; }
    } else if (stage === 'partialq') {
      out.partialq.total += r.n; if (fuNo >= 1 && fuNo <= 3) out.partialq.fu[fuNo - 1] += r.n;
    } else out[stage] = (out[stage] || 0) + r.n;
  }
  out.partial = partialN;
  out.dispatchSteps = DP.stepCounts(inQueue, dconf, now); // { slip, packed, handover, overdue, overdueBy }
  out.hold = out.dispatchSteps.hold; // orders on hold, shown on the On hold tab
  return out;
}

// key: confirm | pending | dispatch | cancelled | partial. opts: fu (1-3), section (todo|done, dispatch only), q, page, limit
async function queue(key, opts = {}) {
  await ingestIfStale();
  const now = new Date();
  const filter = {}; let sort;
  if (key === 'confirm' || key === 'pending') {
    filter.stage = key; sort = SORT[key];
    const fu = Number(opts.fu); if (fu >= 1 && fu <= 3) filter.fuNo = fu;
  } else if (key === 'dispatch') {
    const done = opts.section === 'done';
    filter.stage = done ? 'dispatched' : 'dispatch'; sort = done ? SORT.done : SORT.todo;
  } else if (key === 'cancelled') { filter.stage = 'cancelled'; sort = SORT.cancelled; }
  else if (key === 'partial') { filter['partial.amount'] = { $gt: 0 }; sort = SORT.partial; }
  else throw httpErr(404, 'Unknown list');
  const ids = await searchIds(opts.q);
  if (ids) filter.orderId = { $in: ids };
  const limit = Math.min(200, Math.max(1, parseInt(opts.limit) || 100));
  const page = Math.max(1, parseInt(opts.page) || 1);
  const [total, desks] = await Promise.all([DeskOrder.countDocuments(filter), DeskOrder.find(filter).sort(sort).skip((page - 1) * limit).limit(limit).select({ log: { $slice: -10 } }).lean()]);
  const [items, c] = await Promise.all([withShop(desks, { ship: key === 'dispatch' || key === 'partial' }), counts(now)]);
  let sums = null;
  if (key === 'cancelled' || key === 'partial') { // totals across the whole list, not just this page
    const all = await DeskOrder.find(filter).select('orderId partial cancel').lean();
    const shops = await ShopifyOrder.find({ orderId: { $in: all.map((d) => d.orderId) } }).select('orderId total').lean();
    const tBy = new Map(shops.map((s) => [s.orderId, s.total || 0]));
    sums = key === 'cancelled'
      ? { orders: all.length, value: D.rupees(all.filter((d) => !(d.cancel && d.cancel.replaced)).reduce((n, d) => n + (tBy.get(d.orderId) || 0), 0)), auto: all.filter((d) => d.cancel && d.cancel.auto).length, refundDue: D.rupees(all.filter((d) => !(d.cancel && d.cancel.replaced)).filter((d) => !(d.cancel && d.cancel.refunded)).reduce((n, d) => n + ((d.partial && d.partial.amount) || 0), 0)) } // a partial-paid original replaced by its -C twin is neither lost value nor a refund
      : { orders: all.length, collected: D.rupees(all.filter((d) => d.cancel == null || !d.cancel.reason || d.cancel.replaced).reduce((n, d) => n + ((d.partial && d.partial.amount) || 0), 0)), balance: D.rupees(all.filter((d) => d.cancel == null || !d.cancel.reason).reduce((n, d) => n + ((d.partial && d.partial.balance) || 0), 0)) };
  }
  return { now, total, page, limit, items, counts: c, sums };
}


// ---------------------------------------------------------------- who works which order (see lib/assign.js)
async function getAssignConfig() {
  const s = await Setting.findOne({ key: 'desk.assign' }).lean();
  return AS.normaliseAssignConfig({}, (s && s.value) || AS.DEFAULT_ASSIGN);
}
const activeTeam = async () => (await StaffUser.find({ active: true }).select('name role roles').sort({ role: 1, name: 1 }).lean()).map((u) => ({ id: String(u._id), name: u.name, role: u.role, roles: rolesOf(u), active: true }));
// Anyone signed in may see the names (the card's "assigned to" and the filter); only admins change them.
async function team() { return (await activeTeam()).map(({ id, name, role, roles }) => ({ id, name, role, roles })); }

// What a board needs to know about assignment: is it on for these columns, and who can an admin pick.
const assignBrief = (cfg, slots) => ({ visibility: cfg.visibility, modes: Object.fromEntries(slots.map((k) => [k, cfg.slots[k].mode])) });

// Narrow a list to one person's orders. admin: any person, "me", or "none" (unassigned). With "own only" on, a team member only ever gets their own plus the unassigned ones.
function assigneeFilter(opts, cfg) {
  const v = opts.viewer; const want = String(opts.assignee || ''); const f = {};
  if (v && !isAdmin(v) && cfg.visibility === 'own') {
    if (want === 'none') f['assignee.id'] = null; else if (want === 'me') f['assignee.id'] = v.id; else f.$or = [{ 'assignee.id': v.id }, { 'assignee.id': null }];
    return f;
  }
  if (want === 'none') f['assignee.id'] = null; else if (want === 'me' && v) f['assignee.id'] = v.id; else if (want) f['assignee.id'] = want;
  return f;
}

// Orders open for work, oldest due first, so the longest-waiting order is handed out first.
const urgency = (d) => new Date(d.dueAt || (d.dq && d.dq.stepAt) || d.confirmedAt || d.orderAt || 0).getTime();
const loadsOf = (docs) => {
  const loads = {};
  for (const d of docs) { const slot = AS.slotOf(d); const a = d.assignee; if (slot && a && a.id && a.slot === slot) { (loads[slot] = loads[slot] || new Map()).set(a.id, ((loads[slot].get(a.id)) || 0) + 1); } }
  return loads;
};

// Gives every open order its person, following each column's rule. Safe to run any time: orders that are fine are not touched, and an order someone
// just worked on (its rev moved) is simply picked up on the next run. One run at a time.
let assignChain = Promise.resolve();
function autoAssign(opts = {}) { const run = assignChain.then(() => doAutoAssign(opts)); assignChain = run.catch(() => {}); return run; }
async function doAutoAssign({ orderIds = null } = {}) {
  const [cfg, users] = await Promise.all([getAssignConfig(), StaffUser.find({ active: true }).select('name').lean()]);
  if (AS.SLOTS.every((k) => cfg.slots[k].mode === 'off') && !(await DeskOrder.exists({ stage: { $in: ASSIGNABLE }, 'assignee.id': { $ne: null } }))) return { assigned: 0 };
  const nameOf = new Map(users.map((u) => [String(u._id), u.name]));
  const all = await DeskOrder.find({ stage: { $in: ASSIGNABLE } }).select(ASSIGN_FIELDS).lean();
  const loads = loadsOf(all);
  const want = orderIds ? new Set(orderIds) : null;
  const targets = all.filter((d) => !want || want.has(d.orderId)).sort((x, y) => urgency(x) - urgency(y));
  const now = new Date(); const ops = []; let assigned = 0;
  for (const d of targets) {
    const slot = AS.slotOf(d); if (!slot) continue;
    const r = AS.decide(d, cfg.slots[slot], { keepSamePerson: cfg.keepSamePerson, load: loads[slot] || new Map(), isActive: (id) => nameOf.has(String(id)) });
    if (!r) continue;
    const filter = { orderId: d.orderId, rev: d.rev || 0 };
    if (!r.assigneeId) { ops.push({ updateOne: { filter, update: { $unset: { assignee: '' } } } }); continue; }
    const same = d.assignee && d.assignee.id === r.assigneeId;
    const name = nameOf.get(String(r.assigneeId)) || '';
    const set = { assignee: { id: r.assigneeId, name, slot, at: same ? d.assignee.at || now : now, by: 'auto', auto: true } };
    const update = { $set: set };
    if (!same) { update.$push = { log: { at: now, by: 'System', byId: 'system', action: 'assign', stage: d.stage, fu: '', label: `Assigned to ${name} (auto)` } }; assigned++; }
    ops.push({ updateOne: { filter, update } });
    (loads[slot] = loads[slot] || new Map()).set(r.assigneeId, ((loads[slot].get(r.assigneeId)) || 0) + 1);
  }
  if (ops.length) await DeskOrder.bulkWrite(ops, { ordered: false });
  return { assigned };
}

async function assignOverview() {
  const [config, people, docs] = await Promise.all([getAssignConfig(), team(), DeskOrder.find({ stage: { $in: ASSIGNABLE } }).select('orderId stage fuNo dq assignee refund.step').lean()]);
  const load = Object.fromEntries(AS.SLOTS.map((k) => [k, { none: 0 }]));
  for (const d of docs) { const slot = AS.slotOf(d); if (!slot) continue; const a = d.assignee && d.assignee.id && d.assignee.slot === slot ? d.assignee.id : null; if (a) load[slot][a] = (load[slot][a] || 0) + 1; else load[slot].none++; }
  return { config, team: people, load, slots: AS.SLOTS };
}
async function saveAssignConfig(body = {}) {
  const next = AS.normaliseAssignConfig(body, await getAssignConfig(), await activeTeam());
  await Setting.findOneAndUpdate({ key: 'desk.assign' }, { key: 'desk.assign', value: next }, { upsert: true });
  await autoAssign();
  return assignOverview();
}

// An admin gives an order to a person (or takes it back: userId empty). A team member may only take an order nobody holds yet ("me").
async function assignManual(user, orderId, userId) {
  const { doc } = await loadForAction(orderId);
  const slot = AS.slotOf(doc);
  if (!slot) throw httpErr(409, `Order #${orderId} is no longer waiting for anyone. Refresh to see its latest status.`);
  if ((await getAssignConfig()).slots[slot].mode === 'off') throw httpErr(409, 'Assigning is switched off for this column. An admin can turn on Manual or Auto in Settings, Team assignment.');
  const target = userId === 'me' ? user.id : (userId || null);
  if (!isAdmin(user)) {
    if (String(target) !== String(user.id)) throw httpErr(403, 'Only an admin can give an order to someone else.');
    if (doc.assignee && doc.assignee.id && doc.assignee.id !== user.id) throw httpErr(409, `Order #${orderId} was just taken by ${doc.assignee.name}.`);
    if (!AS.roleFits(slot, user)) throw httpErr(403, 'Your role cannot work this column.');
  }
  const filter = { orderId, rev: doc.rev || 0 };
  const now = new Date();
  let upd;
  if (!target) {
    upd = await DeskOrder.findOneAndUpdate(filter, { $unset: { assignee: '' }, $push: { log: { at: now, by: user.name, byId: user.id, action: 'assign', stage: doc.stage, fu: '', label: 'Taken off the person it was assigned to' } } }, { new: true }).lean();
  } else {
    const u = await StaffUser.findById(target).select('name role roles active').lean();
    if (!u || !u.active) throw httpErr(400, 'That person is not an active team member.');
    if (!AS.roleFits(slot, u)) throw httpErr(400, `${u.name} is in a different team and cannot work this column.`);
    const self = String(target) === String(user.id);
    upd = await DeskOrder.findOneAndUpdate(filter, { $set: { assignee: { id: String(u._id), name: u.name, slot, at: now, by: user.name, auto: false } }, $push: { log: { at: now, by: user.name, byId: user.id, action: 'assign', stage: doc.stage, fu: '', label: self && !isAdmin(user) ? `${u.name} took this order` : `Assigned to ${u.name} by ${user.name}` } } }, { new: true }).lean();
  }
  if (!upd) throw httpErr(409, 'Someone else just updated this order. Refresh to see its latest status.');
  return { orderId, assignee: upd.assignee && upd.assignee.id ? { id: upd.assignee.id, name: upd.assignee.name, auto: false } : null };
}
async function assignBulk(user, orderIds, userId) {
  const ids = [...new Set((orderIds || []).map(Number).filter((n) => Number.isInteger(n) && n > 0))].slice(0, 300);
  if (!ids.length) throw httpErr(400, 'Pick at least one order');
  let done = 0; const failed = [];
  for (const id of ids) { try { await assignManual(user, id, userId); done++; } catch (e) { failed.push({ orderId: id, error: e.message }); } }
  return { done, failed };
}

// "Share out again": every open order of an Auto column is redistributed to match the shares, moving as few orders as possible.
// slot omitted = every Auto column. Useful right after adding people, when the old ones still hold everything.
async function rebalance(user, slot = null) {
  const [cfg, users] = await Promise.all([getAssignConfig(), StaffUser.find({ active: true }).select('name').lean()]);
  const nameOf = new Map(users.map((u) => [String(u._id), u.name]));
  const slots = slot ? [slot] : AS.SLOTS.filter((k) => cfg.slots[k].mode === 'auto');
  if (slot && !AS.SLOTS.includes(slot)) throw httpErr(400, 'Unknown column');
  if (slot && cfg.slots[slot].mode !== 'auto') throw httpErr(400, 'Share out again only works on a column set to Auto.');
  await autoAssign(); // first make sure every order has someone
  const all = await DeskOrder.find({ stage: { $in: ASSIGNABLE } }).select(ASSIGN_FIELDS).lean();
  const now = new Date(); const ops = []; let moved = 0;
  for (const k of slots) {
    const docs = all.filter((d) => AS.slotOf(d) === k).sort((x, y) => urgency(x) - urgency(y));
    const members = cfg.slots[k].members.filter((m) => nameOf.has(String(m.id)));
    const plan = AS.planRebalance(docs.map((d) => ({ orderId: d.orderId, assigneeId: d.assignee && d.assignee.slot === k ? d.assignee.id : null })), members);
    for (const d of docs) {
      const to = plan.get(d.orderId); if (!to) continue;
      const name = nameOf.get(String(to));
      ops.push({ updateOne: { filter: { orderId: d.orderId, rev: d.rev || 0 }, update: { $set: { assignee: { id: to, name, slot: k, at: now, by: user.name, auto: true } }, $push: { log: { at: now, by: user.name, byId: user.id, action: 'assign', stage: d.stage, fu: '', label: `Re-shared to ${name} by ${user.name}` } } } } });
      moved++;
    }
  }
  if (ops.length) await DeskOrder.bulkWrite(ops, { ordered: false });
  return { moved, overview: await assignOverview() };
}

// The Confirm queue and the Pending orders boards: one column per follow-up, like the Dispatch queue.
async function callBoard(kind, opts = {}) {
  if (kind !== 'confirm' && kind !== 'pending' && kind !== 'partialq' && kind !== 'cancelq' && kind !== 'refundq') throw httpErr(404, 'Unknown board');
  await ingestIfStale();
  const now = new Date();
  const [acfg, ids] = await Promise.all([getAssignConfig(), searchIds(opts.q)]);
  const filter = { stage: kind, ...assigneeFilter(opts, acfg) };
  if (ids) filter.orderId = { $in: ids };
  const desks = await DeskOrder.find(filter).sort(kind === 'partialq' ? { 'partialQueue.at': 1 } : kind === 'cancelq' ? { 'cancelQueue.at': 1 } : kind === 'refundq' ? { 'refund.at': 1 } : { dueAt: 1 }).limit(1000).select({ log: { $slice: -10 } }).lean();
  const [cards, c] = await Promise.all([withShop(desks), counts(now)]);
  const columns = { 0: [], 1: [], 2: [], 3: [] }; // 0: the Cancel queue has no follow-up columns, every card sits at 0
  for (const card of cards) { const col = kind === 'refundq' ? (card.refund && card.refund.step === 'inform' ? 2 : 1) : card.fuNo; if (columns[col]) columns[col].push(card); } // Refund queue: column 1 = Process refund, 2 = Inform the customer
  const slots = kind === 'cancelq' || kind === 'partialq' ? [kind] : kind === 'refundq' ? ['refund1', 'refund2'] : [1, 2, 3].map((n) => `${kind}${n}`);
  return { now, kind, counts: c, columns, shown: cards.length, assign: assignBrief(acfg, slots) };
}

// ---------------------------------------------------------------- Dispatch queue: Generate label -> order packed -> order handover -> in-transit
async function getDispatchConfig() {
  const s = await Setting.findOne({ key: 'desk.dispatch' }).lean();
  return DP.normaliseDispatchConfig((s && s.value) || {}, DP.DEFAULT_DISPATCH_CONFIG);
}
async function saveDispatchConfig(body) {
  const next = DP.normaliseDispatchConfig(body || {}, await getDispatchConfig());
  await Setting.findOneAndUpdate({ key: 'desk.dispatch' }, { key: 'desk.dispatch', value: next }, { upsert: true });
  return next;
}

// The AWB and the courier come from the order's provider (Shipway or Shiprocket, chosen at the Generate label step step), not from typing.
// Asking again right now matters: the label may have been made a minute ago. If the provider cannot be reached the last saved answer is used.
const providerClient = (provider) => (provider === 'shiprocket' ? require('./shiprocketClient') : require('./shipwayClient'));
const deskProvider = async (orderId) => PR.providerOf(await DeskOrder.findOne({ orderId }).select('dq.provider').lean());

async function liveAwb(orderId, { refresh = true, provider: forced } = {}) {
  const provider = forced || await deskProvider(orderId); // at the Generate label step the order has no saved provider yet: the one just chosen is passed in
  const client = providerClient(provider);
  if (refresh && client.isConfigured()) {
    try { await require('./shipwaySync').refreshOne(orderId, provider); } catch (e) { /* provider busy or offline: fall back to what is saved */ }
  }
  const ship = await ShipwayShipment.findOne({ orderId, found: true }).select('awb carrier provider').lean();
  const dconf = await getDispatchConfig();
  const base = { provider, providerLabel: PR.labelOf(provider), configured: client.isConfigured(), shipwayConfigured: client.isConfigured(), allowManual: true };
  // a saved shipment only counts when it came from this order's own provider
  if (ship && ship.awb && (ship.provider || 'shipway') === provider) {
    const out = { ...base, awb: ship.awb, courier: ship.carrier || '', source: PR.labelOf(provider) };
    await keepAwb(orderId, out.awb, out.courier);
    return out;
  }
  return { ...base, awb: '', courier: '', source: null };
}

// An AWB the service gave is saved on the order, so Schedule pickup / Manifest can use it later without asking the service again. A typed AWB is never overwritten.
async function keepAwb(orderId, awb, courier) {
  if (!awb) return;
  const doc = await DeskOrder.findOne({ orderId, stage: 'dispatch', 'dq.step': 'manifest' }).select('dq.awb dq.hold dq.step').lean();
  if (!doc || (doc.dq && doc.dq.hold && doc.dq.hold.at)) return;
  const cur = doc.dq && doc.dq.awb;
  if (cur && cur.awb && cur.source === 'manual') return;
  if (cur && cur.awb === awb && cur.courier === courier) return;
  await DeskOrder.updateOne({ orderId, stage: 'dispatch', 'dq.step': 'manifest' }, { $set: { 'dq.awb': { awb, courier: courier || '', source: 'provider', at: new Date(), byName: 'Auto', byId: 'system' }, 'dq.shipCheck': null } });
}

// Orders at "Schedule pickup / Manifest" whose AWB the service already gave (saved by the background sync) but that were never opened: save it on the order now.
async function hydrateAwbs(docs) {
  const need = docs.filter((d) => DP.stepOf(d) === 'manifest' && !DP.isHeld(d) && !(d.dq && d.dq.awb && d.dq.awb.awb));
  if (!need.length) return;
  const ships = await ShipwayShipment.find({ orderId: { $in: need.map((d) => d.orderId) }, found: true }).select('orderId awb carrier provider').lean();
  const m = new Map(ships.map((x) => [x.orderId, x]));
  for (const d of need) {
    const x = m.get(d.orderId);
    if (x && x.awb && (x.provider || 'shipway') === PR.providerOf(d)) { d.dq = { ...d.dq, awb: { awb: x.awb, courier: x.carrier || '', source: 'provider' } }; await keepAwb(d.orderId, x.awb, x.carrier || '').catch(() => {}); }
  }
}

// Orders from the old three-step queue (Slip, Packed, Handover) that are still open: the manifest now comes before Packed.
// Packed or handover WITHOUT a manifest means the box is packed but not manifested yet, so it goes back to Schedule pickup / Manifest with its AWB kept.
async function upgradeOldOrders() {
  const old = await DeskOrder.find({ stage: 'dispatch', 'dq.step': { $in: ['packed', 'handover'] }, 'dq.manifest.id': { $in: [null, ''] }, 'dq.awb.awb': { $in: [null, ''] } }).select('orderId dq').lean();
  for (const d of old) {
    const fromPacked = d.dq.step === 'handover' && d.dq.packed && d.dq.packed.awb;
    if (d.dq.step === 'packed' || fromPacked) {
      const set = { 'dq.step': 'manifest' };
      if (fromPacked) set['dq.awb'] = { awb: d.dq.packed.awb, courier: d.dq.packed.courier || '', source: 'provider', at: new Date(), byName: 'Upgrade', byId: 'system' };
      await DeskOrder.updateOne({ orderId: d.orderId, 'dq.step': d.dq.step }, { $set: set }).catch(() => {});
    }
  }
}

// Order packed is grouped by manifest, so an order at Order packed that is on no manifest cannot be packed: it goes back to Schedule pickup / Manifest (AWB kept),
// where its manifest is fetched (Shiprocket) or created (Shipway). Orders on hold are left where they are.
async function returnUnmanifestedPacked() {
  const rows = await DeskOrder.find({ stage: 'dispatch', 'dq.step': 'packed' }).select('orderId dq').lean();
  for (const d of rows) {
    if (DP.isHeld(d) || DP.manifestOf(d)) continue;
    try { await applyTransition(d, DP.movedBack(d, 'manifest', 'its manifest is not known yet'), { assign: false }); } catch (e) { /* someone moved it meanwhile */ }
  }
}

// The two clean-up sweeps scan the whole dispatch queue. Opening the board no longer waits for them: they run in the background, at most every 30 s.
let sweepAt = 0; let sweeping = null;
async function sweepDispatch() {
  await upgradeOldOrders().catch((e) => console.warn('[desk] old-order upgrade failed:', e.message));
  await returnUnmanifestedPacked().catch((e) => console.warn('[desk] packed sweep failed:', e.message));
}
function sweepDispatchSoon() {
  if (!CACHE_ON) return sweepDispatch(); // test doubles: run it inline, as before
  if (sweeping || Date.now() - sweepAt < 30000) return undefined;
  sweepAt = Date.now();
  sweeping = sweepDispatch().finally(() => { sweeping = null; });
  return undefined;
}

async function dispatchBoard(opts = {}) {
  await ingestIfStale();
  adoptSoon();
  await sweepDispatchSoon();
  const now = new Date();
  const [dconf, acfg] = await Promise.all([getDispatchConfig(), getAssignConfig()]);
  const filter = { stage: 'dispatch', ...assigneeFilter(opts, acfg) };
  const ids = await searchIds(opts.q);
  if (ids) filter.orderId = { $in: ids };
  const desks = await DeskOrder.find(filter).sort({ confirmedAt: 1 }).limit(3000).select({ log: { $slice: -10 } }).lean();
  const [cards, all] = await Promise.all([
    withShop(desks, { ship: true }),
    DeskOrder.find({ stage: 'dispatch' }).select('orderId stage dq confirmedAt orderAt').lean(),
  ]);
  await hydrateAwbs(all).catch((e) => console.warn('[desk] AWB save failed:', e.message));
  const awbById = new Map(all.filter((d) => d.dq && d.dq.awb && d.dq.awb.awb).map((d) => [d.orderId, d.dq.awb]));
  desks.forEach((d) => { if (!(d.dq && d.dq.awb && d.dq.awb.awb) && awbById.has(d.orderId)) d.dq = { ...d.dq, awb: awbById.get(d.orderId) }; });
  const everyone = all; // all orders in the queue: the courier list for "Schedule pickup / Manifest" counts all of them, whatever the search box says
  const columns = { slip: [], manifest: [], packed: [], handover: [] }; const hold = [];
  cards.forEach((c, i) => {
    const d = desks[i]; const step = DP.stepOf(d); const due = DP.dueAt(d, dconf);
    (DP.isHeld(d) ? hold : columns[step]).push({
      ...c,
      dq: {
        step, stepAt: DP.stepStart(d), dueAt: due, overdue: !!due && due.getTime() < now.getTime(),
        slip: (d.dq && d.dq.slip) || null, packed: (d.dq && d.dq.packed) || null, awb: d.dq && d.dq.awb && d.dq.awb.awb ? d.dq.awb : null,
        hold: DP.isHeld(d) ? d.dq.hold : null,
        provider: deskProviderOrNull(d), // null at the Generate label step step: not chosen yet
        shipCheck: d.dq && d.dq.shipCheck && d.dq.shipCheck.state ? d.dq.shipCheck : null, // last Shipway / Shiprocket answer, shown on the Order packed card
        suggestedAwb: (c.shipway && (c.shipway.provider || 'shipway') === PR.providerOf(d) && c.shipway.awb) || '', // from the order's own provider
        suggestedCourier: (c.shipway && (c.shipway.provider || 'shipway') === PR.providerOf(d) && c.shipway.carrier) || '',
        manifest: (d.dq && d.dq.manifest && d.dq.manifest.id) ? d.dq.manifest : null,
        manifestError: DP.manifestError(d),
      },
    });
  });
  for (const k of DP.STEPS) columns[k].sort((a, b) => new Date(a.dq.dueAt || 0) - new Date(b.dq.dueAt || 0));
  hold.sort((a, b) => new Date(a.dq.hold.at) - new Date(b.dq.hold.at)); // longest on hold first
  const collect = cards.reduce((n, c) => n + (c.collect || 0), 0);
  const { groups, loose } = DP.groupByManifest(columns.handover);
  const packedBy = DP.groupByManifest(columns.packed); // Order packed is grouped by manifest too: one DONE packs a whole manifest
  const provOfCard = (c) => PR.providerOf({ dq: { provider: { name: c.dq.provider } } });
  // Schedule pickup / Manifest and Order handover are each split per provider. Schedule pickup / Manifest lists the orders waiting for one plus the couriers that can get one now;
  // Order handover lists the manifests ready to go (and any old order that reached handover without one).
  const sideOf = (provider) => ({
    provider, label: PR.labelOf(provider),
    manifests: groups.filter((g) => g.provider === provider),
    packedGroups: packedBy.groups.filter((g) => g.provider === provider).map((g) => ({ ...g, orders: g.orders.map((c) => c.orderId) })),
    packedLoose: packedBy.loose.filter((c) => provOfCard(c) === provider).map((c) => c.orderId),
    loose: loose.filter((c) => provOfCard(c) === provider).map((c) => c.orderId),
    couriers: DP.manifestCouriers(everyone, provider),
    count: columns.handover.filter((c) => provOfCard(c) === provider).length,
    configured: providerClient(provider).isConfigured(),
  });
  return { now, config: dconf, cancelReasons: (await getConfig()).cancelReasons, columns, manifests: groups, looseHandover: loose.map((c) => c.orderId), manifestCouriers: DP.manifestCouriers(everyone), handover: { shipway: sideOf('shipway'), shiprocket: sideOf('shiprocket') }, hold, counts: DP.stepCounts(all, dconf, now), collectTotal: D.rupees(collect), shown: cards.length, assign: assignBrief(acfg, ['slip', 'manifest', 'packed', 'handover', 'hold']) };
}

// provider: 'shipway' | 'shiprocket'. The packing team must say which one this order ships from before the slip can be marked done.
// The AWB is FETCHED from that service right here (nothing is booked or charged): the slip only moves on once the AWB already exists there.
// awb / courier: optional, only when the service had none and the person typed it.
async function dispatchSlip(user, orderId, { provider, awb, courier } = {}) {
  const chosen = DP.cleanProvider(provider);
  const { doc } = await loadForAction(orderId, user);
  const input = { provider: chosen };
  let note = ''; let assigned = false;
  if (awb) {
    if (!String(courier || '').trim()) throw httpErr(400, 'Enter the courier name too (for example Delhivery). The manifest is made per courier.');
    input.awb = awb; input.courier = courier; input.source = 'manual'; await assertAwbFree(orderId, awb, chosen);
  } else if (DP.stepOf(doc) === 'slip' && !DP.isHeld(doc)) { // any other step: slipDone below gives the "wrong step" error without calling the service
    const got = await slipAwb(orderId, chosen);
    if (got.awb) { await assertAwbFree(orderId, got.awb, chosen); input.awb = got.awb; input.courier = got.courier; assigned = !!got.assigned; } else note = got.note;
  }
  let t;
  try { t = DP.slipDone(doc, await getDispatchConfig(), user, new Date(), input); }
  catch (e) { if (e.code === 'no_awb' && note) e.message = `${e.message} ${note}`; throw e; }
  const out = brief(await applyTransition(doc, t));
  return { ...out, awb: input.awb || '', courier: input.courier || '', assigned };
}

// -> { awb, courier, assigned? } | { awb: '', note }. note says why there is no AWB, in words the packing team can act on.
// A saved answer from the service counts even when the service cannot be reached right now (liveAwb falls back to it).
async function slipAwb(orderId, provider) {
  const client = providerClient(provider); const label = PR.labelOf(provider);
  let live = null; let offline = '';
  try { live = await liveAwb(orderId, { provider }); } catch (e) { offline = `Could not reach ${label}: ${e.message}`; }
  const ship = await ShipwayShipment.findOne({ orderId, found: true }).select('status provider').lean();
  if (ship && (ship.provider || 'shipway') === provider && /cancel/i.test(String(ship.status || ''))) return { awb: '', note: `The shipment is cancelled in ${label}, so it will never get an AWB.` };
  if (live && live.awb) return { awb: live.awb, courier: live.courier };
  if (offline) return { awb: '', note: offline };
  if (!client.isConfigured()) return { awb: '', note: `${label} is not connected on the server, so the AWB cannot be fetched. Type it instead.` };
  if (provider !== 'shiprocket') return { awb: '', note: `${label} has no AWB for this order yet. Create the shipment in ${label}, or type the AWB.` };
  // Fetch only: this step NEVER books a courier or touches the wallet. The AWB is created in Shiprocket (Ship Now); the 5-minute check (autoSlipSweep) then moves the order on by itself.
  return { awb: '', note: 'Shiprocket has no AWB for this order yet. Create it in Shiprocket (Ship Now). This order moves on by itself within 5 minutes of the AWB appearing.' };
}

const awbClash = async (orderId, raw) => {
  const clean = DP.cleanAwb(raw);
  const clash = await DeskOrder.findOne({ orderId: { $ne: orderId }, $or: [{ 'dq.awb.awb': clean }, { 'dq.packed.awb': clean }] }).select('orderId').lean();
  return { clean, clash };
};
async function assertAwbFree(orderId, raw, provider) {
  const { clean, clash } = await awbClash(orderId, raw);
  if (clash) throw httpErr(409, `AWB ${clean} is already on order #${clash.orderId}. Check the shipment in ${PR.labelOf(provider)}.`);
}

// The service had no AWB for this order, so the person types it (and the courier name: manifests are made per courier).
async function dispatchAwb(user, orderId, { awb, courier } = {}) {
  const { doc } = await loadForAction(orderId, user);
  await assertAwbFree(orderId, awb, PR.providerOf(doc));
  const t = DP.awbSaved(doc, { awb, courier, source: 'manual' }, user);
  return brief(await applyTransition(doc, t, { assign: false }));
}

// Ask the services about every order at "Order packed" and save the answer on each card (lib/shipState.js says what the answers mean).
async function dispatchCheck({ provider } = {}) {
  const sync = require('./shipwaySync');
  if (PR.norm(provider) === 'shiprocket') { // Fetch from Shiprocket: pick up manifests made there, then refresh the AWB checks
    const adopted = await adoptShiprocketManifests();
    let checked = null; try { checked = await sync.checkPacked({ provider: 'shiprocket' }); } catch (e) { if (!adopted.checked) throw Object.assign(e, { status: e.status || (e.code === 'auth' || e.code === 'not_configured' ? 400 : 502) }); }
    return { ...(checked || { checked: adopted.checked, skipped: 0, at: new Date(), summary: null, problems: [], notConnected: [] }), manifests: { moved: adopted.moved.length, waiting: adopted.waiting.length }, problems: [...((checked && checked.problems) || []), ...adopted.problems] };
  }
  try { return await sync.checkPacked({ provider: PR.norm(provider) || undefined }); } // one board's button checks only that service's orders
  catch (e) { if (!e.status) e.status = e.code === 'auth' || e.code === 'not_configured' ? 400 : 502; throw e; }
}

// Move an order at "Order packed" to the other service (see lib/dispatch.js providerChanged).
async function dispatchProvider(user, orderId, { provider } = {}) {
  const { doc } = await loadForAction(orderId, user);
  const t = DP.providerChanged(doc, { provider }, user);
  return brief(await applyTransition(doc, t, { assign: false }));
}

// Hold, resume and cancel from the Dispatch queue (packing team and admins). Hold and cancel both need a note.
async function dispatchHold(user, orderId, { note }) {
  const { doc } = await loadForAction(orderId, user);
  const out = brief(await applyTransition(doc, DP.holdOrder(doc, { note }, user))); // moves to the Hold list: its own person rule
  tagShopify(orderId, 'hold'); // not awaited: Shopify being slow must never slow the team down
  return out;
}
async function dispatchHoldFollowUp(user, orderId, { note } = {}) {
  const { doc } = await loadForAction(orderId, user);
  return brief(await applyTransition(doc, DP.holdFollowUp(doc, { note }, user), { assign: false }));
}
async function dispatchResume(user, orderId, { note } = {}) {
  const { doc } = await loadForAction(orderId, user);
  const out = brief(await applyTransition(doc, DP.resumeOrder(doc, { note }, user)));
  tagShopify(orderId, 'confirm'); // back to team-confirmed; this also removes team_onhold
  return out;
}
async function dispatchCancel(user, orderId, { reason, note }) {
  const { doc, total } = await loadForAction(orderId, user);
  if (doc.stage !== 'dispatch') throw httpErr(409, `Order #${orderId} is no longer in the dispatch queue. Refresh to see its latest status.`);
  const clean = DP.cleanNote(note, { label: 'note saying why the order is cancelled' });
  const t = D.transition(doc, 'cancel', { reason, note: clean }, await getConfig(), user, { total, orderId });
  t.set['dq.hold'] = null; // a cancelled order is not "on hold" any more
  const out = brief(await applyTransition(doc, t)); // it leaves every queue: whoever held it is released
  tagShopify(orderId, 'cancel');
  out.cancelResult = await propagateCancel(orderId); // Shipway + Shiprocket + Shopify
  return out;
}

const PHOTO_ERR = 'Every file must be a photo (JPG, PNG or WebP).';
async function storeProof(kind, file, user, extra) {
  return DispatchProof.create({ kind, ...extra, mime: F.mimeOf(file.buffer), size: file.buffer.length, sha256: crypto.createHash('sha256').update(file.buffer).digest('hex'), data: file.buffer, byName: user.name });
}
const checkPhotos = (files) => {
  if (files.length > DP.MAX_PHOTOS) throw httpErr(400, `Add at most ${DP.MAX_PHOTOS} photos.`);
  if (files.some((f) => F.sniffMedia(f.buffer) !== 'photo')) throw httpErr(400, PHOTO_ERR);
};
const dropProofs = (proofs) => (proofs.length ? DispatchProof.deleteMany({ _id: { $in: proofs.map((x) => x._id) } }).catch(() => {}) : null);

// Order packed: the box is packed. The AWB and the manifest were settled in the steps before. Photos of the box are optional (Settings can require them).
async function dispatchPacked(user, orderId, { files = [] } = {}) {
  const { doc } = await loadForAction(orderId, user);
  const dconf = await getDispatchConfig();
  checkPhotos(files);
  DP.packedDone(doc, { photoIds: files.map((_, i) => `pending${i}`) }, dconf, user); // dry run: every rule is checked before anything is stored
  const proofs = [];
  try {
    for (const f of files) proofs.push(await storeProof('package', f, user, { orderId }));
    const t = DP.packedDone(doc, { photoIds: proofs.map((x) => String(x._id)) }, dconf, user);
    return brief(await applyTransition(doc, t));
  } catch (e) { await dropProofs(proofs); throw e; }
}


// DONE on a manifest: every order on it is packed in one go and moves to Order handover. Photos of the boxes are only needed when Settings ask for them;
// the same photos are kept on every order of the manifest. All orders are checked first, then everything is saved (or nothing).
async function dispatchPackedGroup(user, orderIds, { files = [], manifestRef = '' } = {}) {
  const ids = [...new Set((orderIds || []).map(Number).filter((n) => Number.isInteger(n) && n > 0))];
  if (!ids.length) throw httpErr(400, 'Pick at least one order');
  if (ids.length > DP.MAX_HANDOVER_BATCH) throw httpErr(400, `Pack at most ${DP.MAX_HANDOVER_BATCH} orders at a time`);
  const ref = String(manifestRef || '').trim();
  if (!ref) throw httpErr(400, 'Say which manifest these orders are on');
  const dconf = await getDispatchConfig();
  checkPhotos(files);
  const docs = await DeskOrder.find({ orderId: { $in: ids } }).lean();
  const by = new Map(docs.map((d) => [d.orderId, d]));
  const dry = files.map((_, i) => `pending${i}`);
  const problems = [];
  for (const id of ids) {
    const d = by.get(id);
    if (!d) { problems.push(`#${id}: not in the Shopify Desk`); continue; }
    if (DP.manifestOf(d) !== ref) { problems.push(`#${id}: is not on manifest ${ref}. Refresh the board.`); continue; }
    try { await assertCanWork(user, d); DP.packedDone(d, { photoIds: dry }, dconf, user); } catch (e) { problems.push(`#${id}: ${e.message}`); }
  }
  if (problems.length) throw httpErr(409, `Nothing was saved. ${problems.join(' ')}`);
  const proofs = [];
  try {
    for (const f of files) proofs.push(await storeProof('package', f, user, { orderId: ids[0], orderIds: ids, manifestRef: ref }));
    const photoIds = proofs.map((x) => String(x._id));
    const done = []; const failed = [];
    for (const id of ids) {
      try { done.push(brief(await applyTransition(by.get(id), DP.packedDone(by.get(id), { photoIds }, dconf, user), { assign: false }))); }
      catch (e) { failed.push({ orderId: id, error: e.message }); }
    }
    if (!done.length) await dropProofs(proofs);
    return { manifestId: ref, done, failed };
  } catch (e) { await dropProofs(proofs); throw e; }
}

// The Fetch manifest button at Order packed (Shiprocket): read Shiprocket now. Every order waiting at Schedule pickup / Manifest whose shipment is on a manifest there
// moves to Order packed with its manifest saved, so the board shows it under that manifest.
async function syncShiprocketManifests(user, { force = false } = {}) {
  if (force) adoptState.last = 0;
  const r = await adoptShiprocketManifests();
  const refs = new Set();
  if (r.moved.length) {
    const moved = await DeskOrder.find({ orderId: { $in: r.moved } }).select('orderId dq').lean();
    moved.forEach((d) => { const m = DP.manifestOf(d); if (m) refs.add(m); });
  }
  return { found: r.moved.length, missing: r.waiting.length, groups: [...refs], checked: r.checked, busy: !!r.busy, problems: r.problems, waiting: r.waiting };
}

// ---------------------------------------------------------------- Shiprocket manifests are made INSIDE Shiprocket
// For Shiprocket orders this app never creates the manifest. The team does that in Shiprocket; here we READ Shiprocket, and every order at "Schedule pickup / Manifest"
// whose shipment is on a manifest there moves to "Order packed" by itself (its AWB, courier and a manifest reference are saved). The reference groups the
// orders of one pickup day and one courier at Order handover. Runs on a timer, when the board opens (at most once a minute) and from the Fetch button.
const SYSTEM = { id: 'system', name: 'Shiprocket (auto)' };
const adoptState = { running: false, last: 0 };
async function adoptShiprocketManifests({ orderIds } = {}) {
  const sync = require('./shipwaySync');
  const rocket = require('./shiprocketClient');
  const out = { checked: 0, moved: [], waiting: [], problems: [] };
  if (!rocket.isConfigured()) { out.problems.push('Shiprocket is not connected on the server.'); return out; }
  if (adoptState.running) return { ...out, busy: true };
  adoptState.running = true;
  try {
    const filter = { stage: 'dispatch', 'dq.step': 'manifest', 'dq.provider.name': 'shiprocket' };
    if (Array.isArray(orderIds) && orderIds.length) filter.orderId = { $in: orderIds.map(Number).filter(Number.isInteger) };
    const docs = await DeskOrder.find(filter).sort({ confirmedAt: 1 }).limit(300).lean();
    const { groupRef } = require('../lib/shiprocketManifest');
    for (const d of docs) {
      if (DP.isHeld(d)) continue;
      let st;
      try { st = await sync.shiprocketManifestState(d.orderId, { awb: DP.awbOf(d).awb }); }
      catch (e) { if (e.code === 'auth' || e.code === 'not_configured') { out.problems.push(e.message); break; } out.waiting.push({ orderId: d.orderId, status: 'error', note: e.message }); continue; }
      out.checked++;
      const keep = DP.awbOf(d);
      // remember the AWB and courier Shiprocket gave, so the card is complete even while it waits (a typed AWB is never overwritten)
      if (st.awb && !(keep.awb && d.dq.awb && d.dq.awb.source === 'manual')) { await keepAwb(d.orderId, st.awb, st.courier).catch(() => {}); }
      if (!st.manifested) { out.waiting.push({ orderId: d.orderId, status: st.status || (st.found ? '' : 'not found'), awb: st.awb || '' }); continue; }
      try {
        const fresh = await DeskOrder.findOne({ orderId: d.orderId }).lean();
        if (!fresh || DP.stepOf(fresh) !== 'manifest' || DP.isHeld(fresh)) continue; // someone moved it while we were asking
        const awb = DP.awbOf(fresh);
        const courier = st.courier || awb.courier || 'Courier';
        let doc = fresh;
        if (!awb.awb && st.awb) doc = { ...fresh, dq: { ...fresh.dq, awb: { awb: st.awb, courier, source: 'provider', at: new Date(), byName: 'Auto', byId: 'system' } } };
        const t = DP.manifestAssigned(doc, { manifestId: st.manifestId ? `SR-${st.manifestId}` : groupRef(courier, st.pickupDate), courier, url: st.url }, SYSTEM);
        t.set.dq.awb = (doc.dq && doc.dq.awb && doc.dq.awb.source === 'manual') ? doc.dq.awb : { ...(doc.dq.awb || {}), awb: st.awb || awb.awb, courier, source: (doc.dq.awb && doc.dq.awb.source) || 'provider' };
        t.set.dq.shipCheck = null;
        await applyTransition(fresh, t, { assign: false });
        out.moved.push(d.orderId);
      } catch (e) { out.problems.push(`#${d.orderId}: ${e.message}`); }
      await new Promise((r) => setTimeout(r, 100));
    }
    return out;
  } finally { adoptState.running = false; adoptState.last = Date.now(); }
}
// Wholesale: the sheet is the team's own record. A row whose Status says Dispatched / Delivered (and has an AWB, on the card or in the sheet) was manifested and picked up
// outside this app, so its card must not sit at Schedule pickup / Manifest for ever. It moves to Order packed with a manifest reference of its own (WH-<day>-<courier>),
// because an order at Order packed with no manifest is sent straight back by returnUnmanifestedPacked. items: [{ orderId, awb }]. -> { moved: [orderId], skipped: [{ orderId, why }] }
const WH_SYSTEM = { id: 'system', name: 'Wholesale sheet (auto)' };
async function advanceFromSheet(items = []) {
  const out = { moved: [], skipped: [] };
  const byId = new Map(items.map((i) => [Number(i.orderId), i]));
  if (!byId.size) return out;
  const docs = await DeskOrder.find({ orderId: { $in: [...byId.keys()] }, stage: 'dispatch', 'dq.step': 'manifest' }).lean();
  for (const d of docs) {
    try {
      if (DP.isHeld(d)) { out.skipped.push({ orderId: d.orderId, why: 'on hold' }); continue; }
      const have = DP.awbOf(d);
      const awb = have.awb || (byId.get(d.orderId).awb ? DP.cleanAwb(byId.get(d.orderId).awb) : '');
      if (!awb) { out.skipped.push({ orderId: d.orderId, why: 'no AWB on the card or in the sheet' }); continue; }
      if (!have.awb) { const { clash } = await awbClash(d.orderId, awb); if (clash) { out.skipped.push({ orderId: d.orderId, why: `AWB ${awb} is already on order #${clash.orderId}` }); continue; } }
      const courier = have.courier || 'Wholesale';
      const now = new Date();
      const day = fmtDate(now).replace(/-/g, '').slice(2);
      const ref = `WH-${day}-${String(courier).toUpperCase().replace(/[^A-Z0-9]+/g, '').slice(0, 10) || 'COURIER'}`;
      const doc = have.awb ? d : { ...d, dq: { ...d.dq, awb: { awb, courier, source: 'manual', at: now, byName: WH_SYSTEM.name, byId: 'system' } } };
      const t = DP.manifestChecked(doc, { manifestId: ref, courier }, WH_SYSTEM, now);
      t.set.dq.awb = doc.dq.awb;
      await applyTransition(d, t, { assign: false });
      out.moved.push(d.orderId);
    } catch (e) { out.skipped.push({ orderId: d.orderId, why: e.message }); }
  }
  return out;
}
// Board opened: look in Shiprocket in the background (not awaited) so the cards move on without anyone pressing a button.
function adoptSoon() {
  if (adoptState.running || Date.now() - adoptState.last < 60000) return;
  adoptState.last = Date.now();
  adoptShiprocketManifests().catch((e) => console.warn('[desk] Shiprocket manifest check failed:', e.message));
}

// Create one manifest at the order's provider for every packed order of one courier. Neither Shipway nor Shiprocket can list a manifest back, so the id it returns
// (Shiprocket sends only a PDF link, so we make a reference from it) is saved on each accepted order and Handover groups by it. An order the provider rejects
// stays out of the group; the reason is saved on it and shown on its card. Shipway and Shiprocket orders are never mixed: `provider` picks which half.
const manifestBusy = new Set();
async function createManifest(user, { courier, orderIds, provider }) {
  const prov = DP.cleanProvider(provider);
  const label = PR.labelOf(prov);
  if (prov === 'shiprocket') throw httpErr(400, 'Shiprocket manifests are created inside Shiprocket, not here. Create the manifest in Shiprocket and this order moves to Order packed by itself (or press Fetch from Shiprocket).');
  const want = String(courier || '').trim();
  if (!want) throw httpErr(400, 'Pick a courier first');
  const client = providerClient(prov);
  if (!client.isConfigured() && !(prov === 'shipway' && client.isMock())) throw httpErr(400, `${label} is not connected on the server, so a manifest cannot be created.`);
  const key = `${prov}:${want.toLowerCase()}`;
  if (manifestBusy.has(key)) throw httpErr(409, `A ${want} manifest is already being created at ${label}. Wait a few seconds and refresh.`);
  manifestBusy.add(key);
  try {
    const raw = await DeskOrder.find({ stage: 'dispatch', 'dq.step': 'manifest' }).sort({ confirmedAt: 1 }).lean();
    await hydrateAwbs(raw).catch(() => {});
    const docs = raw
      .filter((d) => DP.eligibleForManifest(d) && PR.providerOf(d) === prov && DP.sameCourier(DP.awbOf(d).courier, want));
    // The team ticks the orders that are really packed. Only those go on the manifest; the rest stay waiting.
    const ticked = Array.isArray(orderIds) ? new Set(orderIds.map(Number).filter(Number.isInteger)) : null;
    if (ticked && !ticked.size) throw httpErr(400, 'Tick at least one order');
    const pool = ticked ? docs.filter((d) => ticked.has(d.orderId)) : docs;
    const allowed = []; const skipped = [];
    if (ticked) for (const id of ticked) if (!docs.some((d) => d.orderId === id)) skipped.push({ orderId: id, reason: `No longer waiting for a ${label} manifest (already on one, held, another courier, or booked with the other service)` });
    for (const d of pool) { try { await assertCanWork(user, d); allowed.push(d); } catch (e) { skipped.push({ orderId: d.orderId, reason: e.message }); } }
    if (!allowed.length) throw httpErr(409, `No ${want} orders with an AWB are waiting for a ${label} manifest.${skipped.length ? ` ${skipped.length} are assigned to someone else.` : ''}`);
    const batch = allowed.slice(0, DP.MAX_MANIFEST_BATCH);
    const leftOver = allowed.length - batch.length;
    const readKnown = async () => new Map((await ShipwayShipment.find({ orderId: { $in: batch.map((d) => d.orderId) } }).select('orderId shipwayOrderId shipmentId provider status checkedAt').lean()).filter((k) => (k.provider || 'shipway') === prov).map((k) => [k.orderId, k]));
    let kmap = await readKnown();
    // Look at what the courier shows for each order NOW (only when the saved status is older than 10 minutes). An order that has already gone out,
    // is on its way back (RTO), was delivered or cancelled can never go on a manifest: say so up front instead of asking the courier and getting a refusal.
    const syncSvc = require('./shipwaySync');
    for (const d of batch) { const k = kmap.get(d.orderId); if (!k || !k.checkedAt || Date.now() - new Date(k.checkedAt).getTime() > 10 * 60000) { try { await syncSvc.refreshOne(d.orderId, prov); } catch (e) { /* the courier is asked anyway below */ } } }
    kmap = await readKnown();
    const MOVING = /(\brto\b|return|deliver|in[\s-]?transit|out for|cancel|\blost\b|picked[\s-]?up)/i;
    const blocked = []; const live = [];
    for (const d of batch) { const k = kmap.get(d.orderId); if (k && k.status && MOVING.test(k.status)) blocked.push({ orderId: d.orderId, reason: `${label} shows this order as "${k.status}", so it cannot go on a manifest. It has already left or is coming back: reship it with a new AWB, or cancel it here.` }); else live.push(d); }
    let sent; let reply; let out;
    const pre = [...blocked]; // orders we could not even send (already moving, or Shiprocket shipment id unknown)

    if (prov === 'shiprocket') {
      // A Shiprocket manifest is made from shipment ids. Look up any we do not have yet.
      const sync = require('./shipwaySync');
      const have = []; 
      for (const d of live) {
        let k = kmap.get(d.orderId);
        if (!k || !k.shipmentId) { try { await sync.refreshOne(d.orderId, 'shiprocket'); k = await ShipwayShipment.findOne({ orderId: d.orderId, provider: 'shiprocket', found: true }).select('orderId shipmentId').lean(); } catch (e) { k = null; } }
        if (k && k.shipmentId) have.push({ orderId: d.orderId, shipmentId: k.shipmentId }); else pre.push({ orderId: d.orderId, reason: 'Shiprocket has no shipment for this order yet. Create it in Shiprocket, then try again.' });
      }
      sent = have;
      if (!sent.length) { out = { manifestId: null, accepted: [], rejected: pre, message: '' }; reply = null; }
      else {
        try { reply = await client.createManifest({ shipmentIds: sent.map((x) => x.shipmentId) }); }
        catch (e) { throw httpErr(502, e.message || 'Shiprocket could not be reached. Nothing was changed.'); }
        let rawReply = (() => { try { return JSON.stringify(reply.data || reply.raw).slice(0, 1500); } catch { return String(reply.raw).slice(0, 1500); } })();
        console.log('[manifest] Shiprocket reply for', want, ':', rawReply);
        out = require('../lib/shiprocketManifest').parseShiprocketManifest(reply, sent);
        // Shiprocket refuses a manifest for a shipment whose pickup is not scheduled yet ("Manifest not generated"). When NOTHING was accepted,
        // schedule the pickup for these shipments and ask once more. Switch off with SHIPROCKET_AUTO_PICKUP=0. If this does not help either,
        // the original reason is kept and shown, together with what the pickup request answered.
        if (!out.manifestId && process.env.SHIPROCKET_AUTO_PICKUP !== '0' && typeof client.generatePickup === 'function') {
          try {
            const pk = await client.generatePickup({ shipmentIds: sent.map((x) => x.shipmentId) });
            const pkRaw = (() => { try { return JSON.stringify(pk.data || pk.raw).slice(0, 800); } catch { return ''; } })();
            console.log('[manifest] Shiprocket pickup reply for', want, ':', pkRaw);
            reply = await client.createManifest({ shipmentIds: sent.map((x) => x.shipmentId) });
            rawReply = (() => { try { return JSON.stringify(reply.data || reply.raw).slice(0, 1500); } catch { return String(reply.raw).slice(0, 1500); } })();
            console.log('[manifest] Shiprocket reply (after pickup) for', want, ':', rawReply);
            const again = require('../lib/shiprocketManifest').parseShiprocketManifest(reply, sent);
            if (again.manifestId) out = again;
            else {
              const pkMsg = pk && pk.data && (pk.data.message || (pk.data.response && pk.data.response.data) || '');
              // Say what Shiprocket currently shows for each refused order (status + AWB), so the team can see WHY without opening Shiprocket.
              const seen = new Map();
              for (const r of again.rejected.slice(0, 8)) {
                try { const g = await client.getOrderShipment(r.orderId); const o = g && g.found && g.response && g.response.order; if (o) { const st = client.simple(o); seen.set(r.orderId, `Shiprocket shows it as "${st.status || 'unknown'}"${st.awb ? `, AWB ${st.awb}` : ', no AWB'}`); } } catch (e) { /* the reason below still stands */ }
              }
              out = { ...again, rejected: again.rejected.map((r) => ({ ...r, reason: `${r.reason}${pkMsg ? ` (pickup request said: ${String(pkMsg).slice(0, 200)})` : ''}${seen.has(r.orderId) ? `. ${seen.get(r.orderId)}.` : ''}` })) };
            }
          } catch (e) { console.log('[manifest] Shiprocket pickup/retry failed:', e.message); }
        }
        out.rejected = [...pre, ...out.rejected];
        out.rawReply = out.manifestId ? undefined : rawReply;
      }
    } else {
      sent = live.map((d) => ({ orderId: d.orderId, shipwayId: client.shipwayIdFor(d.orderId, kmap.get(d.orderId) && kmap.get(d.orderId).shipwayOrderId) }));
      if (!sent.length) return { provider: prov, providerLabel: label, manifestId: null, manifestUrl: '', courier: want, created: [], rejected: await (async () => { for (const r of blocked) { try { await applyTransition(batch.find((d) => d.orderId === r.orderId), DP.manifestRejected(batch.find((d) => d.orderId === r.orderId), { reason: r.reason, courier: want }, user), { assign: false }); } catch (e) { /* the reason is still returned to the screen */ } } return blocked; })(), failed: [], skipped, leftOver, shipwayMessage: '' };
      try { reply = await client.createManifest({ orders: sent, courier: DP.awbOf(live[0]).courier || want }); }
      catch (e) { throw httpErr(502, e.message || 'Shipway could not be reached. Nothing was changed.'); } // 502, not 401: a provider login problem must not sign the person out
      const rawReply = (() => { try { return JSON.stringify(reply).slice(0, 1500); } catch { return String(reply).slice(0, 1500); } })();
      console.log('[manifest] Shipway reply for', want, ':', rawReply); // so support can see exactly what Shipway sent
      out = require('../lib/manifest').parseManifestReply(reply, sent);
      out.rejected = [...blocked, ...out.rejected];
      if (out.noId) return { provider: prov, manifestId: null, courier: want, created: [], rejected: [], failed: [], skipped, leftOver, shipwayMessage: out.message, noId: true, rawReply };
      out.rawReply = out.manifestId ? undefined : rawReply;
    }

    const by = new Map(batch.map((d) => [d.orderId, d]));
    const created = []; const rejected = []; const failed = [];
    for (const id of out.accepted) {
      try { await applyTransition(by.get(id), DP.manifestAssigned(by.get(id), { manifestId: out.manifestId, courier: want, url: out.url }, user), { assign: false }); created.push(id); }
      catch (e) { failed.push({ orderId: id, reason: `${label} accepted it on manifest ${out.manifestId} but saving failed: ${e.message}` }); }
    }
    for (const r of out.rejected) {
      rejected.push(r);
      try { await applyTransition(by.get(r.orderId), DP.manifestRejected(by.get(r.orderId), { reason: r.reason, courier: want }, user), { assign: false }); }
      catch (e) { /* the reason is still returned to the screen */ }
    }
    return { provider: prov, providerLabel: label, manifestId: created.length ? out.manifestId : null, manifestUrl: created.length ? (out.url || '') : '', courier: want, created, rejected, failed, skipped, leftOver, shipwayMessage: out.message, rawReply: out.rawReply };
  } finally { manifestBusy.delete(key); }
}

// One manifest (one or more photos of it) can cover a whole courier pickup: orderIds is every order on it. All are checked first, then saved.
async function dispatchHandover(user, orderIds, { courier, files = [], manifestRef = '', manifestRefs = [] }) {
  const ids = [...new Set((orderIds || []).map(Number).filter((n) => Number.isInteger(n) && n > 0))];
  if (!ids.length) throw httpErr(400, 'Pick at least one order');
  if (ids.length > DP.MAX_HANDOVER_BATCH) throw httpErr(400, `Hand over at most ${DP.MAX_HANDOVER_BATCH} orders at a time`);
  const dconf = await getDispatchConfig();
  checkPhotos(files);
  // One or several manifests, with one or SEVERAL images of them (a long manifest is often photographed in parts). Every order must be on one of the manifests named.
  const refs = [...new Set([manifestRef, ...(Array.isArray(manifestRefs) ? manifestRefs : [])].map((x) => String(x || '').trim()).filter(Boolean))];
  if (refs.length && !files.length) throw httpErr(400, 'Add at least one image of the manifest. It hands over every order on it.');
  const docs = await DeskOrder.find({ orderId: { $in: ids } }).lean();
  const by = new Map(docs.map((d) => [d.orderId, d]));
  const dry = files.map((_, i) => `pending${i}`);
  const problems = []; const ref = refs.length === 1 ? refs[0] : '';
  for (const id of ids) {
    const d = by.get(id);
    if (!d) { problems.push(`#${id}: not in the Shopify Desk`); continue; }
    if (refs.length && !refs.includes(DP.manifestOf(d))) { problems.push(`#${id}: is not on ${refs.length === 1 ? `manifest ${refs[0]}` : 'one of the selected manifests'}. Refresh the board.`); continue; }
    try { await assertCanWork(user, d); DP.handoverDone(d, { courier, manifestIds: dry }, dconf, user); } catch (e) { problems.push(`#${id}: ${e.message}`); }
  }
  const sides = new Set(docs.map((d) => PR.providerOf(d)));
  if (sides.size > 1) problems.push('Shipway and Shiprocket orders cannot be handed over together: they are collected on different manifests. Hand over each side separately.');
  if (problems.length) throw httpErr(409, `Nothing was saved. ${problems.join(' ')}`);
  const proofs = [];
  for (const f of files) proofs.push(await storeProof('manifest', f, user, { orderIds: ids, manifestRef: ref || undefined }));
  const manifestIds = proofs.map((x) => String(x._id));
  const done = []; const failed = [];
  for (const id of ids) {
    try {
      const t = DP.handoverDone(by.get(id), { courier, manifestIds }, dconf, user);
      done.push(brief(await applyTransition(by.get(id), t, { assign: false })));
    } catch (e) { failed.push({ orderId: id, error: e.message }); }
  }
  if (!done.length) await dropProofs(proofs);
  return { done, failed };
}

async function proofFile(id) {
  if (!/^[0-9a-f]{24}$/i.test(String(id))) throw httpErr(404, 'Photo not found');
  const p = await DispatchProof.findById(id).lean();
  if (!p) throw httpErr(404, 'Photo not found');
  return p;
}

// ---------------------------------------------------------------- In-transit orders (handed over, tracked through Shipway)
const TRANSIT_GROUPS = ['transit', 'ndr', 'rto', 'delivered', 'other'];
// The rows (before the chip / service / page filters) depend only on the search text, so they are kept for a few seconds:
// changing a chip, a service or a page is then instant instead of re-reading up to 3000 orders.
async function transitRows(q) {
  const key = String(q || '').trim();
  if (!CACHE_ON) return transitRowsFresh(key);
  const hit = transitCache.get(key);
  if (hit && Date.now() - hit.at < TRANSIT_TTL) return hit.p;
  const p = transitRowsFresh(key);
  transitCache.set(key, { at: Date.now(), p });
  if (transitCache.size > 30) transitCache.delete(transitCache.keys().next().value);
  p.catch(() => transitCache.delete(key));
  return p;
}
async function transitRowsFresh(q) {
  await ingestIfStale();
  const filter = { stage: 'dispatched' };
  const ids = await searchIds(q);
  if (ids) filter.orderId = { $in: ids };
  const desks = await DeskOrder.find(filter).sort({ 'dispatch.at': -1 }).limit(3000).lean();
  const orderIds = desks.map((d) => d.orderId);
  const [shops, ships, conf] = await Promise.all([
    ShopifyOrder.find({ orderId: { $in: orderIds } }).select(SHOP_FIELDS).lean(),
    ShipwayShipment.find({ orderId: { $in: orderIds }, found: true }).select('orderId status statusCode group final carrier awb statusAt checkedAt provider').lean(),
    getConfig(),
  ]);
  const sBy = new Map(shops.map((x) => [x.orderId, x])); const hBy = new Map(ships.map((x) => [x.orderId, x]));
  const now = Date.now();
  const rows = desks.map((d) => {
    const h0 = hBy.get(d.orderId); const h = h0 && (h0.provider || 'shipway') === PR.providerOf(d) ? h0 : undefined; // a status left by the other service must not stand in
    const c = cardOf(d, sBy.get(d.orderId), conf, h);
    const at = d.dispatch && d.dispatch.at;
    return {
      orderId: c.orderId, orderName: c.orderName, name: c.name, phone: c.phone, city: c.city, state: c.state, total: c.total, collect: c.collect, payment: c.payment, items: c.items,
      handedOverAt: at || null, handedOverBy: d.dispatch && d.dispatch.byName, awb: (h && h.awb) || (d.dispatch && d.dispatch.awb) || '', courier: (h && h.carrier) || (d.dispatch && d.dispatch.courier) || '',
      provider: PR.providerOf(d), providerLabel: PR.labelOf(PR.providerOf(d)), // the team's choice at the Generate label step is the truth
      manifestId: (d.dq && d.dq.handover && d.dq.handover.manifestId) || null, manifestIds: (d.dq && d.dq.handover && d.dq.handover.manifestIds) || [], packagePhotoId: (d.dq && d.dq.packed && d.dq.packed.photoId) || null,
      shipway: h ? { status: h.status, code: h.statusCode, group: h.group || 'other', final: !!h.final, statusAt: h.statusAt, checkedAt: h.checkedAt } : null,
      days: at ? Math.max(0, Math.floor((now - new Date(at).getTime()) / 864e5)) : null,
    };
  });
  return rows;
}
async function transitList(opts = {}) {
  const rows = await transitRows(opts.q);
  const byProv = { all: rows.length, shipway: rows.filter((r) => r.provider === 'shipway').length, shiprocket: rows.filter((r) => r.provider === 'shiprocket').length };
  const want = PR.norm(opts.provider);
  const pool = want ? rows.filter((r) => r.provider === want) : rows; // the status chips count only the chosen service
  const counts = { all: pool.length, none: 0 }; TRANSIT_GROUPS.forEach((g) => { counts[g] = 0; });
  for (const r of pool) { if (!r.shipway) counts.none++; else counts[TRANSIT_GROUPS.includes(r.shipway.group) ? r.shipway.group : 'other']++; }
  const g = String(opts.group || '');
  const shown = !g ? pool : g === 'none' ? pool.filter((r) => !r.shipway) : pool.filter((r) => r.shipway && (TRANSIT_GROUPS.includes(r.shipway.group) ? r.shipway.group : 'other') === g);
  const limit = Math.min(200, Math.max(1, parseInt(opts.limit) || 50));
  const page = Math.max(1, parseInt(opts.page) || 1);
  const client = require('./shipwayClient');
  return { now: new Date(), total: shown.length, page, limit, items: shown.slice((page - 1) * limit, page * limit), counts, byProvider: byProv, shipwayConfigured: client.isConfigured(), shiprocketConfigured: require('./shiprocketClient').isConfigured() };
}

// Ask Shipway about handed-over orders whose status can still change. ids = specific orders (the button); otherwise the oldest-checked ones (the timer).
let transitBusy = false;
async function refreshTransit({ ids = null, limit = 60, minAgeMin = 0 } = {}) {
  const client = require('./shipwayClient'); const rocket = require('./shiprocketClient');
  if (!client.isConfigured() && !rocket.isConfigured()) throw httpErr(400, 'Neither Shipway nor Shiprocket is connected yet. Add a login in the server settings.');
  if (transitBusy) throw httpErr(409, 'Courier status is already being fetched. Try again in a moment.');
  transitBusy = true;
  try {
    const shipSync = require('./shipwaySync');
    let want = ids && ids.length ? ids.map(Number).filter(Number.isInteger) : (await DeskOrder.find({ stage: 'dispatched' }).sort({ 'dispatch.at': -1 }).limit(3000).select('orderId').lean()).map((d) => d.orderId);
    const rocketIds = new Set((await DeskOrder.find({ orderId: { $in: want }, 'dq.provider.name': 'shiprocket' }).select('orderId').lean()).map((d) => d.orderId));
    const usable = (id) => (rocketIds.has(id) ? rocket.isConfigured() : client.isConfigured()); // an order whose provider is not connected is skipped, not failed
    want = want.filter(usable);
    const have = await ShipwayShipment.find({ orderId: { $in: want } }).select('orderId final checkedAt provider').lean();
    const hBy = new Map(have.map((h) => [h.orderId, h]));
    want = want.filter((id) => { const h = hBy.get(id); if (h && (h.provider || 'shipway') !== (rocketIds.has(id) ? 'shiprocket' : 'shipway')) hBy.delete(id); const k = hBy.get(id); return !k || (!k.final && Date.now() - new Date(k.checkedAt || 0).getTime() >= minAgeMin * 60000); }); // a record from the other service counts as "never checked"
    want.sort((a, b) => new Date((hBy.get(a) || {}).checkedAt || 0) - new Date((hBy.get(b) || {}).checkedAt || 0)); // never-checked first, then the stalest
    const queue = want.slice(0, Math.min(limit, 200));
    let checked = 0; let changed = 0; let failed = 0; let authErr = null;
    const worker = async () => {
      while (queue.length && !authErr) {
        const id = queue.shift();
        try { const r = await shipSync.refreshOne(id, rocketIds.has(id) ? 'shiprocket' : 'shipway'); checked++; if (r.error) failed++; else if (r.changed) changed++; } catch (e) { authErr = e; }
        await new Promise((r) => setTimeout(r, 120));
      }
    };
    await Promise.all([worker(), worker(), worker()]);
    transitCache = new Map();
    if (authErr) throw httpErr(502, authErr.message || 'The courier service refused the login');
    return { checked, changed, failed, remaining: Math.max(0, want.length - checked) };
  } finally { transitBusy = false; }
}

// ---------------------------------------------------------------- all Shopify orders
async function ordersList(q = {}) {
  await ingestIfStale();
  const dconf = await getConfig();
  const w = resolveWindow(q.window || 'this_month', new Date(), { from: q.from, to: q.to });
  const base = { test: { $ne: true } };
  if (w.start) base.createdAt = { $gte: w.start, $lt: w.end };
  const ids = await searchIds(q.q);
  if (ids) base.orderId = { $in: ids };
  const all = await ShopifyOrder.find(base).select('orderId total createdAt').sort({ createdAt: -1 }).limit(50000).lean();
  const desks = await DeskOrder.find({ orderId: { $in: all.map((o) => o.orderId) } }).select('orderId stage fuNo partial.amount').lean();
  const dBy = new Map(desks.map((d) => [d.orderId, d]));
  const keyOf = (o) => { const d = dBy.get(o.orderId); return !d ? 'none' : d.stage === 'confirm' ? `confirm${d.fuNo}` : d.stage === 'pending' ? `pending${d.fuNo}` : d.stage; };
  const stageCounts = {};
  for (const o of all) { const d = dBy.get(o.orderId); const k = d ? d.stage : 'none'; stageCounts[k] = (stageCounts[k] || 0) + 1; }
  const want = String(q.stage || '');
  const rows = all.filter((o) => { if (!want) return true; const k = keyOf(o); return k === want || (want === 'partial' ? !!(dBy.get(o.orderId) && dBy.get(o.orderId).partial && dBy.get(o.orderId).partial.amount) : k.replace(/\d$/, '') === want); });
  const limit = Math.min(200, Math.max(1, parseInt(q.limit) || 50));
  const page = Math.max(1, parseInt(q.page) || 1);
  const slice = rows.slice((page - 1) * limit, page * limit);
  const [shops, deskFull] = await Promise.all([
    ShopifyOrder.find({ orderId: { $in: slice.map((o) => o.orderId) } }).select(SHOP_FIELDS).lean(),
    DeskOrder.find({ orderId: { $in: slice.map((o) => o.orderId) } }).lean(),
  ]);
  const sBy = new Map(shops.map((s) => [s.orderId, s])); const fBy = new Map(deskFull.map((d) => [d.orderId, d]));
  const out = slice.map((o) => {
    const s = sBy.get(o.orderId) || {}; const d = fBy.get(o.orderId) || null;
    return {
      orderId: o.orderId, orderName: s.name || OK.displayName(o.orderId), createdAt: s.createdAt, name: (s.customer && s.customer.name) || (s.address && s.address.name) || null,
      phone: D.dialNumber((s.customer && s.customer.phone) || (s.address && s.address.phone)), city: s.address && s.address.city, items: s.itemsSummary || '',
      total: s.total, payment: paymentLabel(s), financialStatus: s.financialStatus, held: DP.isHeld(d), stage: d ? d.stage : 'none', fu: d ? D.fuLabel(d) : '', fuShown: d ? D.fuName(dconf.labels, D.fuLabel(d)) : '', status: D.statusLabel(d, dconf.labels),
      partialAmount: d && d.partial ? d.partial.amount : null, collect: D.collectAmount(s.total, s.financialStatus, d && d.partial), cancelReason: d && d.cancel ? d.cancel.reason : null,
      source: s.marketing && (s.marketing.sourceGroup || s.marketing.utmSource) || '',
      rtoRisk: d && d.rtoRisk && d.rtoRisk.level ? { level: d.rtoRisk.level, label: d.rtoRisk.label || '' } : null,
    };
  });
  const value = all.reduce((n, o) => n + (o.total || 0), 0);
  return {
    range: { key: w.key, label: w.label, partial: w.partial, start: w.start ? fmtDate(w.start) : null, end: w.end ? fmtDate(new Date(w.end - 1)) : null },
    total: rows.length, page, limit, rows: out, stageCounts, summary: { orders: all.length, value: D.rupees(value), avg: all.length ? D.rupees(value / all.length) : null },
  };
}

async function orderDetail(orderId) {
  await ingestIfStale();
  const [shop, desk, ship, conf] = await Promise.all([
    ShopifyOrder.findOne({ orderId }).lean(), DeskOrder.findOne({ orderId }).lean(), ShipwayShipment.findOne({ orderId, found: true }).lean(), getConfig(),
  ]);
  if (!shop && !desk) throw httpErr(404, `Order #${orderId} was not found`);
  const card = cardOf(desk || { orderId, stage: 'none', fuNo: 0, log: [] }, shop, conf, ship);
  if (!desk) card.status = D.statusLabel(null, conf.labels);
  return {
    card, inQueue: !!desk,
    shopify: shop ? { ...shop, _id: undefined } : null,
    log: desk ? desk.log : [],
    shipway: ship ? { status: ship.status, carrier: ship.carrier, awb: ship.awb, statusAt: ship.statusAt, checkedAt: ship.checkedAt } : null,
    queueStart: conf.startFrom,
  };
}

// ---------------------------------------------------------------- order analysis: what happened to each order, all at once (on screen and as Excel)
// q: { orderId } for one order, or the same window / stage / q filters as the Orders list. Capped at 5000 orders.
// Times in the rows are shifted by +5:30 so that formatting them as UTC shows IST (Excel has no time zones).
const STAGE_NAME_FOR_SCOPE = (k) => ({ confirm: 'Confirm queue', pending: 'Pending', cancelq: 'Cancel queue', dispatch: 'To dispatch', dispatched: 'Dispatched', cancelled: 'Cancelled', partial: 'Partial paid', none: 'Not in queue' }[k] || k);
async function analysisRows(q = {}) {
  await ingestIfStale();
  const A = require('../lib/analysisSheet');
  const one = Number(q.orderId);
  const w = resolveWindow(q.window || 'this_month', new Date(), { from: q.from, to: q.to });
  const base = { test: { $ne: true } };
  let scope = `Order #${one}`;
  if (Number.isInteger(one) && one > 0) base.orderId = one;
  else {
    if (w.start) base.createdAt = { $gte: w.start, $lt: w.end };
    const ids = await searchIds(q.q);
    if (ids) base.orderId = { $in: ids };
    scope = `${w.label || 'All time'}${q.stage ? ` · ${STAGE_NAME_FOR_SCOPE(q.stage)}` : ''}${q.q ? ` · search “${String(q.q).slice(0, 40)}”` : ''}`;
  }
  const shops = await ShopifyOrder.find(base).select(SHOP_FIELDS).sort({ createdAt: -1 }).limit(5000).lean();
  const ids = shops.map((x) => x.orderId);
  const [desks, ships, dconf] = await Promise.all([
    DeskOrder.find({ orderId: { $in: ids } }).lean(),
    ShipwayShipment.find({ orderId: { $in: ids }, found: true }).select('orderId status carrier awb statusAt').lean(),
    getDispatchConfig(),
  ]);
  const dBy = new Map(desks.map((d) => [d.orderId, d])); const hBy = new Map(ships.map((h) => [h.orderId, h]));
  const now = new Date();
  let rows = shops.map((x) => A.journeyRow({ orderId: x.orderId, shop: x, desk: dBy.get(x.orderId), ship: hBy.get(x.orderId), dconf, now }));
  const want = String(q.stage || '');
  if (want && !Number.isInteger(one)) rows = rows.filter((r) => r.stage === want || (want === 'partial' && r.partialAmount > 0));
  if (Number.isInteger(one) && one > 0 && !rows.length) throw httpErr(404, `Order #${one} was not found`);
  return { rows, scope, w: { key: w.key, label: w.label, start: w.start ? fmtDate(w.start) : null, end: w.end ? fmtDate(new Date(w.end - 1)) : null }, one };
}

async function analysisSheet(q = {}) {
  const A = require('../lib/analysisSheet');
  const { rows, scope, one } = await analysisRows(q);
  return { buffer: await A.buildWorkbook(rows, { title: Number.isInteger(one) && one > 0 ? `Order #${one}: what happened` : 'Order analysis', scope }), count: rows.length };
}

async function analysisData(q = {}) {
  const A = require('../lib/analysisSheet');
  const { rows, scope, w } = await analysisRows(q);
  const limit = Math.min(200, Math.max(1, parseInt(q.limit) || 50));
  const page = Math.max(1, parseInt(q.page) || 1);
  const sum = A.summarise(rows);
  const chips = {}; for (const r of rows) chips[r.stage] = (chips[r.stage] || 0) + 1;
  return { scope, range: w, total: rows.length, page, limit, summary: sum, chips, rows: rows.slice((page - 1) * limit, page * limit) };
}

// ---------------------------------------------------------------- Overview
// Orders placed in a window, each with its desk record and Shipway shipment. Shared by the Overview and the Order funnel tab.
async function loadWindow(w) {
  const base = { test: { $ne: true } };
  if (w.start) base.createdAt = { $gte: w.start, $lt: w.end };
  const shops = await ShopifyOrder.find(base).select('orderId name total createdAt financialStatus paymentGateways').limit(50000).lean();
  const ids = shops.map((s) => s.orderId);
  const [desks, ships] = await Promise.all([
    DeskOrder.find({ orderId: { $in: ids } }).lean(),
    ShipwayShipment.find({ orderId: { $in: ids }, found: true }).select('orderId group found').lean(),
  ]);
  const dBy = new Map(desks.map((d) => [d.orderId, d]));
  const hBy = new Map(ships.map((h) => [h.orderId, h]));
  return shops.map((s) => ({ desk: dBy.get(s.orderId) || null, shop: s, ship: hBy.get(s.orderId) || null, total: s.total, createdAt: s.createdAt }));
}

async function statsFor(w, now) {
  const rows = await loadWindow(w);
  return { stats: D.overviewStats(rows, now), funnel: FN.funnelStats(rows), rows };
}

async function overview(q = {}) {
  await ingestIfStale();
  const now = new Date();
  const w = resolveWindow(q.window || 'this_month', now, { from: q.from, to: q.to });
  const cur = await statsFor(w, now);
  const prevAll = w.prev ? await statsFor({ start: w.prev.start, end: w.prev.end }, now) : null;
  const prev = prevAll && prevAll.stats;
  const days = new Map();
  for (const r of cur.rows) {
    if (!r.createdAt) continue;
    const k = fmtDate(new Date(r.createdAt));
    if (!days.has(k)) days.set(k, { date: k, orders: 0, value: 0, confirmed: 0, cancelled: 0, open: 0 });
    const e = days.get(k); e.orders++; e.value += r.total || 0;
    const st = r.desk && r.desk.stage;
    if (st === 'dispatch' || st === 'dispatched') e.confirmed++; else if (st === 'cancelled') e.cancelled++; else e.open++;
  }
  const slim = (s) => (s ? { totalOrders: s.totalOrders, confirmRate: s.confirmRate, cancelRate: s.cancelRate, value: s.money.all, pendingRate: s.pendingRate } : null);
  return {
    range: { key: w.key, label: w.label, partial: w.partial, start: w.start ? fmtDate(w.start) : null, end: w.end ? fmtDate(new Date(w.end - 1)) : null },
    stats: cur.stats, prev: slim(prev), funnel: cur.funnel, prevFunnel: prevAll && prevAll.funnel, daily: [...days.values()].sort((a, b) => (a.date < b.date ? -1 : 1)).map((d) => ({ ...d, value: D.rupees(d.value) })),
  };
}

// ---------------------------------------------------------------- Order funnel tab: totals, a count per day, and the same counts added up over time
async function funnel(q = {}) {
  await ingestIfStale();
  const now = new Date();
  const w = resolveWindow(q.window || 'this_month', now, { from: q.from, to: q.to });
  const rows = await loadWindow(w);
  const prevRows = w.prev ? await loadWindow({ start: w.prev.start, end: w.prev.end }) : null;
  const end = w.end && w.end > now ? new Date(Math.min(w.end.getTime(), require('../lib/istTime').startOfDay(now).getTime() + 864e5)) : w.end; // a running period stops at today
  return {
    range: { key: w.key, label: w.label, partial: w.partial, start: w.start ? fmtDate(w.start) : null, end: w.start ? fmtDate(new Date((w.end || now).getTime() - 1)) : null },
    stats: FN.funnelStats(rows), prev: prevRows ? FN.funnelStats(prevRows) : null,
    ...FN.funnelDaily(rows, w.start, end),
    lists: FN.orderLists(rows),
  };
}

// ---------------------------------------------------------------- refresh now
async function refresh() {
  const shopify = require('./shopifySync');
  const client = require('./shopifyClient');
  if (!client.isConfigured()) throw httpErr(400, 'Shopify is not connected yet. Connect it in Settings first.');
  let pulled = null;
  try { pulled = await shopify.run({}); } catch (e) { if (e.status !== 409) throw e; } // 409 = a sync is already running; use what it has so far
  lastIngest = Date.now();
  const r = await ingest();
  await autoAssign().catch(() => {});
  return { pulled: pulled ? pulled.saved : null, ...r };
}

// ------------------------------------------------------------------------------------------------ 5-minute AWB check at Generate label
// Every 5 minutes: orders waiting at Generate label whose AWB now exists at the service move on to Schedule pickup / Manifest by themselves (same result as pressing DONE).
// Fetch only: nothing is booked, nothing is charged. An AWB that was cancelled and the order sent back (see log "moved_back") is never taken again.
// Turn off with AUTO_SLIP_SWEEP=0. Change the rhythm with AUTO_SLIP_SWEEP_MIN (default 5).
const slipCheckedAt = new Map(); // orderId -> last time it was checked, so a big queue is covered in turns
let slipSweepRunning = false;
async function autoSlipSweep({ limit = 80 } = {}) {
  if (slipSweepRunning) return { skipped: 'already running' };
  slipSweepRunning = true;
  const out = { waiting: 0, checked: 0, moved: 0, noAwb: 0, skipped: 0, errors: 0 };
  try {
    const who = { id: 'system', name: 'Auto (5-min AWB check)' };
    const dconf = await getDispatchConfig();
    const docs = (await DeskOrder.find({ stage: 'dispatch', 'dq.step': { $in: ['slip', null] } }).lean()).filter((d) => DP.stepOf(d) === 'slip' && !DP.isHeld(d));
    out.waiting = docs.length;
    docs.sort((a, b) => (slipCheckedAt.get(a.orderId) || 0) - (slipCheckedAt.get(b.orderId) || 0));
    for (const doc of docs.slice(0, limit)) {
      slipCheckedAt.set(doc.orderId, Date.now()); out.checked++;
      try {
        // Provider: the one saved on the order. Never chosen yet -> ask Shiprocket first, then Shipway (the background sync only asks Shipway for such orders).
        const saved = PR.norm(doc.dq && doc.dq.provider && doc.dq.provider.name);
        const tries = saved ? [saved] : ['shiprocket', 'shipway'].filter((p) => providerClient(p).isConfigured());
        const wasCancelled = (awb) => (doc.log || []).some((l) => l.action === 'moved_back' && String(l.label || '').includes(awb));
        let got = null; let provider = null;
        for (const p of tries) {
          let g = await slipAwb(doc.orderId, p);
          if (g.awb && wasCancelled(g.awb)) { // we cancelled this AWB earlier: forget the saved copy and ask the service afresh
            await ShipwayShipment.updateOne({ orderId: doc.orderId }, { $set: { awb: '', found: false } });
            g = await slipAwb(doc.orderId, p);
            // If the service STILL gives this AWB, the cancel never took (for example the parcel was already out for pickup): the AWB is live, so the order moves on with it.
          }
          if (g.awb) { got = g; provider = p; break; }
        }
        if (!got) { out.noAwb++; continue; }
        await assertAwbFree(doc.orderId, got.awb, provider);
        const t = DP.slipDone(doc, dconf, who, new Date(), { provider, awb: got.awb, courier: got.courier, source: 'provider' });
        await applyTransition(doc, t, { assign: false });
        out.moved++;
      } catch (e) { if (e.status !== 409) { out.errors++; console.warn(`[desk] AWB check #${doc.orderId}:`, e.message); } else out.skipped++; }
    }
    if (out.moved || out.errors) console.log(`[desk] AWB check: ${out.moved} moved to Schedule pickup / Manifest, ${out.noAwb} still waiting for an AWB, ${out.errors} errors`);
    return out;
  } finally { slipSweepRunning = false; }
}

function start() {
  setTimeout(() => { ingestIfStale(0); counts().catch(() => {}); }, 2000); // warm up right after start, so the first person to open the desk does not pay for it
  setInterval(() => ingestIfStale(0), 60 * 1000);
  if (process.env.AUTO_SLIP_SWEEP !== '0') { // the 5-minute AWB check at Generate label
    const min = Math.max(1, Number(process.env.AUTO_SLIP_SWEEP_MIN) || 5);
    setTimeout(() => autoSlipSweep().catch((e) => console.warn('[desk] AWB check failed:', e.message)), 90 * 1000);
    setInterval(() => autoSlipSweep().catch((e) => console.warn('[desk] AWB check failed:', e.message)), min * 60 * 1000);
  }
  const cfg = require('../config');
  const every = Math.min(...[cfg.shipway.syncIntervalMin, cfg.shiprocket.syncIntervalMin].filter((n) => n > 0), Infinity); // Shipway and Shiprocket share one rhythm (0 = only by button)
  if (Number.isFinite(every) && (require('./shipwayClient').isConfigured() || require('./shiprocketClient').isConfigured())) { // either service is enough: a Shiprocket-only setup must refresh too
    const tick = () => refreshTransit({ limit: 80, minAgeMin: Math.min(30, every) }).catch((e) => { if (e.status !== 409) console.warn('[desk] in-transit refresh failed:', e.message); });
    setTimeout(tick, 45000);
    setInterval(tick, every * 60 * 1000);
  }
  if (process.env.HOLD_SWEEP !== '0') { // held orders whose parcel moved on (turn off with HOLD_SWEEP=0)
    const run = () => reconcileHeld().catch((e) => { if (e.status !== 409) console.warn('[desk] Hold sweep failed:', e.message); });
    setTimeout(run, 100 * 1000);
    setInterval(run, 15 * 60 * 1000);
  }
  if (process.env.HEAL_TEAM_TAGS !== '0') { // fixes Shopify tags that disagree with the order's state (turn off with HEAL_TEAM_TAGS=0)
    const run = () => healTeamTags().catch((e) => console.warn('[desk] tag heal failed:', e.message));
    setTimeout(run, 2 * 60 * 1000);
    setInterval(run, 10 * 60 * 1000);
  }
  try { require('./recancelSweep').start(); } catch (e) { console.warn('[desk] weekly cancelled-orders sweep did not start:', e.message); } // off unless RECANCEL_SWEEP=1
}

module.exports = { advanceFromSheet, healTeamTags, reconcileHeld, trackDebug, tagShopify, sweepCancelQueue, restoreToDispatch, cancelInShiprocket, cancelInShopify, propagateCancel, autoSlipSweep, keepAwb, staleQueue, getAssignConfig, saveAssignConfig, assignOverview, autoAssign, assignManual, assignBulk, rebalance, team, callBoard, analysisData, analysisSheet, getConfig, saveConfig, getDispatchConfig, saveDispatchConfig, liveAwb, createManifest, adoptShiprocketManifests, dispatchBoard, dispatchHold, dispatchHoldFollowUp, dispatchResume, dispatchCancel, dispatchSlip, dispatchAwb, dispatchProvider, dispatchCheck, dispatchPacked, dispatchPackedGroup, syncShiprocketManifests, dispatchHandover, proofFile, transitList, refreshTransit, ingest, ingestIfStale, act, savePartial, shotFile, counts, queue, ordersList, orderDetail, overview, funnel, refresh, start, cardOf };
