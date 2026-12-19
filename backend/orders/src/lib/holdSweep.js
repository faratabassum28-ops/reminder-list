// Held orders whose parcel has moved on without us.
// An order on hold sits at stage 'dispatch' with dq.hold set. Nothing used to look at it again, so when the parcel was booked, picked up, delivered or returned
// outside this app (the team shipped it from Shipway / Shiprocket directly), it stayed in the Hold queue for good. This file decides what to do with each one.
// Pure: no database, no network.
//
//   handed_over  the order's OWN shipment has moved (In transit, NDR, RTO, Delivered ...): it leaves Hold and becomes an In-transit order, tracked by its real status.
//   replaced     a "-C" balance order replaced this (original) order and that twin has shipped: the original is dead weight, it is closed as "replaced by #X-C".
//   null         leave it on hold (no shipment, only "booked", cancelled at the courier ...): a person still has to decide.

// Shipment groups (see CODES in shipwayMap.js / shiprocketMap.js) that prove a courier really has the parcel.
// NOT in the list: 'other' (booked, pickup failed, pending), 'cancelled' (the AWB is dead), 'reverse' (a return leg, not this order's delivery).
const MOVED_ON = ['transit', 'ndr', 'rto', 'delivered', 'lost'];

// ship: a ShipwayShipment row (either service). doc: the held DeskOrder.
// A row left by the OTHER service must not stand in: when the team chose a provider, the row has to be that provider's.
// With no provider chosen yet (held before the label step finished) any provider's row counts.
function usableShip(ship, doc) {
  if (!ship || ship.found === false || !ship.awb) return null;
  if (!MOVED_ON.includes(ship.group)) return null;
  const chosen = doc && doc.dq && doc.dq.provider && doc.dq.provider.name;
  if (chosen && (ship.provider || 'shipway') !== chosen && !ship.awbMatch) return null; // awbMatch: found under the AWB the team used, so whichever service answers is right
  return ship;
}

// doc: held DeskOrder. ship: its own ShipwayShipment. twin: the -C DeskOrder linked to it (or null). twinShip: the twin's ShipwayShipment (or null).
function decide({ doc, ship, twin = null, twinShip = null }) {
  if (!doc || doc.stage !== 'dispatch' || !(doc.dq && doc.dq.hold && doc.dq.hold.at)) return null;
  // The original of a partial payment: its "-C" twin is the order that ships, so the original is closed as replaced (never counted as a second dispatched order).
  // The twin counts as shipped when it was handed over here, or its parcel has moved. This comes BEFORE the order's own status.
  if (!doc.replacementOf && twin && twin.stage !== 'cancelled') {
    const twinMoved = twin.stage === 'dispatched' || !!usableShip(twinShip, twin);
    if (twinMoved) return { action: 'replaced', twin };
  }
  const own = usableShip(ship, doc);
  if (own) return { action: 'handed_over', ship: own };
  return null;
}

// What the held order becomes when its own parcel has moved. Same shape as lib/dispatch.js handoverDone: the order is now an In-transit order.
function handedOverUpdate(doc, ship, now = new Date()) {
  const provider = ship.provider || (doc.dq && doc.dq.provider && doc.dq.provider.name) || 'shipway';
  const dq = { ...(doc.dq || {}), step: 'done', stepAt: now, hold: null };
  if (!dq.provider || !dq.provider.name) dq.provider = { name: provider, at: now, byName: 'System', byId: 'system', from: 'hold sweep' };
  return {
    set: { stage: 'dispatched', dq, dispatch: { at: ship.statusAt || now, byName: 'System', awb: ship.awb || '', courier: ship.carrier || '', note: 'Left Hold by itself: the courier already has this parcel', provider } },
    // action is NOT "dispatch": the Overview counts that per person, and nobody on the team handed this order over
    entries: [{ at: now, by: 'System', byId: 'system', stage: 'dispatch', fu: '', action: 'hold_auto_released', label: `Left Hold by itself: ${ship.status || 'shipment moved'} at ${provider === 'shiprocket' ? 'Shiprocket' : 'Shipway'}${ship.awb ? ` · AWB ${ship.awb}` : ''}` }],
  };
}

// The original of a partial payment whose "-C" twin has shipped: closed like the Shopify-side replacement (no refund due, not a lost sale).
function replacedUpdate(doc, twin, twinName, now = new Date()) {
  const dq = { ...(doc.dq || {}), hold: null };
  return {
    set: { stage: 'cancelled', dueAt: null, dq, cancel: { reason: `Partial payment: replaced by ${twinName}`, note: '', at: now, byName: 'System', auto: true, fromStage: 'dispatch', replaced: true } },
    entries: [{ at: now, by: 'System', byId: 'system', stage: 'dispatch', fu: '', action: 'hold_auto_replaced', label: `Left Hold by itself: ${twinName} (its balance order) has already shipped` }],
  };
}

module.exports = { MOVED_ON, usableShip, decide, handedOverUpdate, replacedUpdate };
