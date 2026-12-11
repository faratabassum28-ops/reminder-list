'use strict';
// Bulk "move back to Generate label" for the orders whose Generate label step was marked done TODAY (India time).
// Pure helpers (no database): the script backend/move-back-to-label.cjs does the reading and writing.
const DP = require('./dispatch');
const IST_MS = 330 * 60000;
const todayStartIST = (now = new Date()) => { const d = new Date(now.getTime() + IST_MS); return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()) - IST_MS); };
// Steps that can safely go back: the order has not left the building. 'handover' = parcel already handed to the courier -> only with includeHandover.
const stepsFor = (includeHandover) => (includeHandover ? ['manifest', 'packed', 'handover'] : ['manifest', 'packed']);
const queryFor = (now = new Date(), { includeHandover = false } = {}) => ({ stage: 'dispatch', 'dq.step': { $in: stepsFor(includeHandover) }, 'dq.slip.at': { $gte: todayStartIST(now) } });
// -> { orderId, from, set, entries, before } for one order, using the app's own movedBack(): it clears the saved AWB, manifest, query and shipment check and keeps the chosen provider
function planOne(doc, { now = new Date(), reason = 'Generate label to be done again (extra AWBs were made today)', who = { id: 'system', name: 'Admin script' } } = {}) {
  const t = DP.movedBack(doc, 'slip', reason, who, now);
  return { orderId: doc.orderId, from: DP.stepOf(doc), awb: (doc.dq && doc.dq.awb && doc.dq.awb.awb) || (doc.dq && doc.dq.packed && doc.dq.packed.awb) || '', set: t.set, entries: t.entries, before: doc.dq || null };
}
module.exports = { todayStartIST, queryFor, stepsFor, planOne };
