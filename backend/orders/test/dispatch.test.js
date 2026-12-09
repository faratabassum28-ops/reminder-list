const test = require('node:test');
const assert = require('node:assert/strict');
const P = require('../src/lib/dispatch');

const ist = (s) => new Date(`${s}+05:30`); // IST wall clock
const conf = P.normaliseDispatchConfig({}, P.DEFAULT_DISPATCH_CONFIG); // Mon-Sat, slip 12:00, manifest 14:00, packed 12:00, handover 18:00
const who = { id: 'u1', name: 'Ravi' };
// 2026-10-17 is a Saturday, 2026-10-18 a Sunday, 2026-10-19 a Monday
const confirmed = ist('2026-10-19T09:00:00');
const doc = (extra = {}) => ({ orderId: 1500, stage: 'dispatch', confirmedAt: confirmed, orderAt: confirmed, ...extra });
const apply = (d, t) => ({ ...d, ...t.set, log: [...(d.log || []), ...t.entries] });
const slipWith = (d = doc(), awb = 'ABC12345', at) => apply(d, P.slipDone(d, conf, who, at, { provider: 'shipway', awb, courier: 'Delhivery' })); // slip done, AWB typed -> at Schedule pickup / Manifest
const manifested = (d = slipWith(), at) => apply(d, P.manifestAssigned(d, { manifestId: 'm1', courier: 'Delhivery' }, who, at)); // -> at Order packed
const packed = (d = manifested(), at) => apply(d, P.packedDone(d, {}, conf, who, at)); // -> at Order handover

// ------------------------------------------------------------ deadlines
test('before the cut-off the step is due the same working day', () => {
  assert.equal(P.dueFor(ist('2026-10-19T09:00:00'), conf.stages.slip, conf).getTime(), ist('2026-10-19T12:00:00').getTime());
  assert.equal(P.dueFor(ist('2026-10-19T13:00:00'), conf.stages.handover, conf).getTime(), ist('2026-10-19T18:00:00').getTime());
});

test('after the cut-off it rolls to the next working day', () => {
  assert.equal(P.dueFor(ist('2026-10-19T15:00:00'), conf.stages.slip, conf).getTime(), ist('2026-10-20T12:00:00').getTime());
  assert.equal(P.dueFor(ist('2026-10-19T12:00:00'), conf.stages.slip, conf).getTime(), ist('2026-10-20T12:00:00').getTime()); // exactly at the cut-off counts as late
});

test('Sunday is skipped when Sunday is not a working day', () => {
  assert.equal(P.dueFor(ist('2026-10-17T15:00:00'), conf.stages.slip, conf).getTime(), ist('2026-10-19T12:00:00').getTime()); // Saturday afternoon -> Monday
  assert.equal(P.dueFor(ist('2026-10-18T10:00:00'), conf.stages.slip, conf).getTime(), ist('2026-10-19T12:00:00').getTime()); // confirmed on Sunday -> Monday 12:00, not an already-past Sunday
});

test('holidays are skipped like non-working days', () => {
  const c = P.normaliseDispatchConfig({ holidays: ['2026-10-20'] }, conf);
  assert.equal(P.dueFor(ist('2026-10-19T15:00:00'), c.stages.slip, c).getTime(), ist('2026-10-21T12:00:00').getTime());
});

test('working days are configurable (Sunday on)', () => {
  const c = P.normaliseDispatchConfig({ workingDays: [0, 1, 2, 3, 4, 5, 6] }, conf);
  assert.equal(P.dueFor(ist('2026-10-17T15:00:00'), c.stages.slip, c).getTime(), ist('2026-10-18T12:00:00').getTime());
});

test('dayOffset counts working days after the start day', () => {
  const c = P.normaliseDispatchConfig({ stages: { packed: { dayOffset: 1, dueTime: '11:30' } } }, conf);
  assert.equal(P.dueFor(ist('2026-10-17T08:00:00'), c.stages.packed, c).getTime(), ist('2026-10-19T11:30:00').getTime()); // Sat + 1 working day = Mon
});

// ------------------------------------------------------------ settings
test('settings are validated with plain messages', () => {
  assert.throws(() => P.normaliseDispatchConfig({ stages: { slip: { dueTime: '25:00' } } }, conf), /12:00/);
  assert.throws(() => P.normaliseDispatchConfig({ stages: { packed: { dayOffset: 2.5 } } }, conf), /whole number/);
  assert.throws(() => P.normaliseDispatchConfig({ workingDays: [] }, conf), /at least one working day/);
  assert.throws(() => P.normaliseDispatchConfig({ holidays: ['8 Nov'] }, conf), /2026-11-08/);
  const c = P.normaliseDispatchConfig({ stages: { handover: { dueTime: '17:30', requirePhoto: false } } }, conf);
  assert.equal(c.stages.handover.dueTime, '17:30'); assert.equal(c.stages.handover.requirePhoto, false);
  assert.equal(c.stages.slip.dueTime, '12:00'); // untouched
  assert.equal(P.normaliseDispatchConfig({ stages: { slip: { requirePhoto: true } } }, conf).stages.slip.requirePhoto, undefined); // the slip step has no photo
});

// ------------------------------------------------------------ the four steps
test('an order confirmed before this feature existed starts at the Generate label step', () => {
  assert.equal(P.stepOf(doc()), 'slip');
  assert.equal(P.stepOf({ ...doc(), stage: 'confirm' }), null);
});

test('the steps are slip, manifest, packed, handover in that order', () => {
  assert.deepEqual(P.STEPS, ['slip', 'manifest', 'packed', 'handover']);
});

test('slip -> manifest -> packed -> handover -> dispatched, each stamped with who and when', () => {
  let d = doc();
  d = apply(d, P.slipDone(d, conf, who, ist('2026-10-19T10:00:00'), { provider: 'shipway', awb: 'ABC12345', courier: 'Delhivery' }));
  assert.equal(P.stepOf(d), 'manifest');
  assert.equal(d.dq.slip.byName, 'Ravi'); assert.equal(d.dq.slip.late, false);
  assert.equal(P.dueAt(d, conf).getTime(), ist('2026-10-19T14:00:00').getTime()); // the manifest deadline counts from the slip

  d = apply(d, P.awbSaved(d, { awb: ' 1491 0510 8234 ', courier: 'Delhivery' }, who, ist('2026-10-19T10:05:00')));
  assert.equal(d.dq.awb.awb, '149105108234'); assert.equal(d.dq.awb.source, 'manual');
  d = apply(d, P.manifestAssigned(d, { manifestId: 'm1', courier: 'Delhivery' }, who, ist('2026-10-19T11:00:00')));
  assert.equal(P.stepOf(d), 'packed'); assert.equal(d.dq.manifest.id, 'm1');
  assert.equal(P.dueAt(d, conf).getTime(), ist('2026-10-19T12:00:00').getTime()); // packed deadline counts from the manifest

  d = apply(d, P.packedDone(d, { photoId: 'p1' }, conf, who, ist('2026-10-19T11:30:00')));
  assert.equal(P.stepOf(d), 'handover'); assert.equal(d.dq.packed.awb, '149105108234'); assert.equal(d.dq.packed.courier, 'Delhivery');
  assert.equal(P.dueAt(d, conf).getTime(), ist('2026-10-19T18:00:00').getTime());

  d = apply(d, P.handoverDone(d, { manifestId: 'photo1' }, conf, who, ist('2026-10-19T17:00:00')));
  assert.equal(d.stage, 'dispatched'); assert.equal(d.dq.step, 'done');
  assert.equal(d.dispatch.awb, '149105108234'); assert.equal(d.dispatch.courier, 'Delhivery'); assert.equal(d.dq.handover.manifestId, 'photo1'); assert.equal(d.dq.handover.manifestRef, 'm1');
  assert.equal(d.log[d.log.length - 1].action, 'dispatch'); // the Overview counts \"dispatched\" from this action
  assert.equal(P.stepOf(d), null);
});

test('a step done after its deadline is recorded as late', () => {
  let d = doc();
  const t = P.slipDone(d, conf, who, ist('2026-10-19T14:00:00'), { provider: 'shipway', awb: 'ABC12345', courier: 'Delhivery' }); // due 12:00
  assert.equal(t.set.dq.slip.late, true); assert.match(t.entries[0].label, /late/);
});

test('steps cannot be skipped or repeated', () => {
  const d = doc();
  assert.throws(() => P.awbSaved(d, { awb: 'ABC12345', courier: 'D' }, who), /at “Generate label”/);
  assert.throws(() => P.manifestAssigned(d, { manifestId: 'm' }, who), /at “Generate label”/);
  assert.throws(() => P.packedDone(d, {}, conf, who), /at “Generate label”/);
  assert.throws(() => P.handoverDone(d, { manifestId: 'm' }, conf, who), /not “Handover Orders”/);
  const d2 = slipWith(d);
  assert.throws(() => P.slipDone(d2, conf, who), /at “Schedule pickup \/ Manifest”/);
  assert.throws(() => P.packedDone(d2, {}, conf, who), /at “Schedule pickup \/ Manifest”, not “Pack Orders”/); // the manifest cannot be skipped
  assert.throws(() => P.slipDone({ ...d, stage: 'cancelled' }, conf, who), /no longer in the dispatch queue/);
});

test('the slip needs an AWB: without one nothing moves and the error says no_awb; an AWB that is not valid is refused', () => {
  const d0 = doc();
  for (const input of [{ provider: 'shiprocket' }, { provider: 'shipway', awb: '' }]) {
    assert.throws(() => P.slipDone(d0, conf, who, undefined, input), (e) => e.status === 422 && e.code === 'no_awb' && /stays at “Generate label”/.test(e.message));
  }
  assert.throws(() => P.slipDone(d0, conf, who, undefined, {}), /Choose where this order ships from/); // the service must be chosen too
  assert.throws(() => P.slipDone(d0, conf, who, undefined, { provider: 'shipway', awb: 'AB 12$45', courier: 'D' }), /AWB/);
  assert.throws(() => P.slipDone(d0, conf, who, undefined, { provider: 'shipway', awb: 'AB', courier: 'D' }), /5 to 40/);
  const t = P.slipDone(d0, conf, who, undefined, { provider: 'shiprocket', awb: 'sr 123456', courier: 'Delhivery Surface' });
  assert.equal(t.set.dq.step, 'manifest'); assert.equal(t.set.dq.awb.awb, 'SR123456'); assert.equal(t.set.dq.awb.source, 'provider'); assert.equal(t.set.dq.provider.name, 'shiprocket');
  const d = apply(d0, t);
  assert.throws(() => P.awbSaved(d, { awb: 'ABC12345', courier: '' }, who), /courier/i);
  assert.equal(P.awbSaved(d, { awb: 'abc12345', courier: ' Xpress  Bees ' }, who).set.dq.awb.awb, 'ABC12345'); // upper-cased
  assert.equal(P.awbSaved(d, { awb: 'abc12345', courier: ' Xpress  Bees ' }, who).set.dq.awb.courier, 'Xpress Bees');
  assert.equal(P.awbSaved(d, { awb: 'abc12345', courier: 'X', source: 'provider' }, who).set.dq.awb.source, 'provider');
});

test('Order packed needs nothing typed: the AWB comes from the earlier steps, photos are optional', () => {
  const d = manifested();
  assert.equal(P.packedDone(d, {}, conf, who).set.dq.packed.awb, 'ABC12345'); // no photo needed
  assert.throws(() => P.packedDone(slipWith(), {}, conf, who), /at “Schedule pickup \/ Manifest”/); // still waiting for its manifest
  const strict = P.normaliseDispatchConfig({ stages: { packed: { requirePhoto: true } } }, conf);
  assert.equal(strict.stages.packed.requirePhoto, undefined); // a photo can never be forced at Order packed
  assert.equal(P.packedDone(d, {}, strict, who).set.dq.packed.awb, 'ABC12345');
  assert.equal(P.packedDone(d, { photoId: 'p' }, strict, who).set.dq.packed.photoId, 'p');
});

test('Order handover needs the manifest photo unless settings say otherwise', () => {
  const d = packed();
  assert.throws(() => P.handoverDone(d, {}, conf, who), /manifest/);
  const off = P.normaliseDispatchConfig({ stages: { handover: { requirePhoto: false } } }, conf);
  assert.equal(P.handoverDone(d, {}, off, who).set.stage, 'dispatched');
});

test('stepCounts: how many orders sit in each step, and how many are past their deadline', () => {
  const now = ist('2026-10-19T13:00:00');
  const docs = [
    doc({ orderId: 1 }), // slip, due 12:00 -> overdue
    doc({ orderId: 2, confirmedAt: ist('2026-10-19T12:30:00') }), // slip, due tomorrow
    doc({ orderId: 3, dq: { step: 'packed', stepAt: ist('2026-10-19T11:00:00') } }), // packed, due 12:00 -> overdue
    doc({ orderId: 4, dq: { step: 'handover', stepAt: ist('2026-10-19T12:10:00') } }), // handover, due 18:00
    doc({ orderId: 5, stage: 'confirm' }), // not in the queue
    doc({ orderId: 6, dq: { step: 'manifest', stepAt: ist('2026-10-19T10:00:00') } }), // manifest, due 14:00
  ];
  const c = P.stepCounts(docs, conf, now);
  assert.deepEqual([c.slip, c.manifest, c.packed, c.handover, c.overdue], [2, 1, 1, 1, 2]);
  assert.deepEqual(c.overdueBy, { slip: 1, manifest: 0, packed: 1, handover: 0 });
});

test('timeLabel shows a 12-hour clock', () => {
  assert.equal(P.timeLabel('12:00'), '12:00 PM'); assert.equal(P.timeLabel('18:00'), '6:00 PM'); assert.equal(P.timeLabel('00:30'), '12:30 AM'); assert.equal(P.timeLabel('09:05'), '9:05 AM');
});

// ------------------------------------------------------------ several photos
test('several package photos are kept, the first is also kept as photoId, and one is enough', () => {
  const d = manifested();
  const t = P.packedDone(d, { courier: 'Delhivery', photoIds: ['p1', 'p2', 'p2', 'p3'] }, conf, who);
  assert.deepEqual(t.set.dq.packed.photoIds, ['p1', 'p2', 'p3']); assert.equal(t.set.dq.packed.photoId, 'p1');
  assert.deepEqual(P.packedDone(d, { photoIds: [] }, conf, who).set.dq.packed.photoIds, []);
  assert.throws(() => P.packedDone(d, { photoIds: Array.from({ length: 21 }, (_, i) => `p${i}`) }, conf, who), /at most 20/);
});

test('several manifest photos are kept for every order handed over', () => {
  const d = packed();
  const t = P.handoverDone(d, { manifestIds: ['m1', 'm2'] }, conf, who);
  assert.deepEqual(t.set.dq.handover.manifestIds, ['m1', 'm2']); assert.equal(t.set.dq.handover.manifestId, 'm1');
  assert.throws(() => P.handoverDone(d, { manifestIds: [] }, conf, who), /at least one photo/);
});

test('every step has its own deadline setting, and only Packed and Handover can ask for a photo', () => {
  assert.deepEqual(conf.stages.manifest, { dueTime: '14:00', dayOffset: 0 });
  assert.equal(P.normaliseDispatchConfig({ stages: { manifest: { dueTime: '15:30', dayOffset: 1 } } }, conf).stages.manifest.dueTime, '15:30');
  assert.equal(P.normaliseDispatchConfig({ stages: { manifest: { requirePhoto: true } } }, conf).stages.manifest.requirePhoto, undefined);
  assert.equal(P.normaliseDispatchConfig({ stages: { packed: { requirePhoto: true } } }, conf).stages.packed.requirePhoto, undefined);
});

// ------------------------------------------------------------ hold and resume
test('hold needs a note, keeps the step and pauses the deadline', () => {
  const d = doc();
  assert.throws(() => P.holdOrder(d, { note: '  ' }, who), /note/i);
  const held = apply(d, P.holdOrder(d, { note: 'Customer changing the address' }, who, ist('2026-10-19T10:00:00')));
  assert.equal(P.isHeld(held), true);
  assert.equal(P.stepOf(held), 'slip');
  assert.equal(P.dueAt(held, conf), null);
  assert.equal(held.log[0].action, 'hold');
  assert.throws(() => P.holdOrder(held, { note: 'again' }, who), /already on hold/);
});

test('a held order cannot be moved along until it is resumed', () => {
  const held = apply(doc(), P.holdOrder(doc(), { note: 'Out of stock' }, who));
  assert.throws(() => P.slipDone(held, conf, who), (e) => e.status === 409 && /on hold/.test(e.message));
  assert.throws(() => P.awbSaved({ ...held, dq: { ...held.dq, step: 'manifest' } }, { awb: 'AWB12345', courier: 'D' }, who), /on hold/);
  assert.throws(() => P.packedDone({ ...held, dq: { ...held.dq, step: 'packed' } }, { awb: 'AWB12345' }, conf, who), /on hold/);
  assert.throws(() => P.handoverDone({ ...held, dq: { ...held.dq, step: 'handover' } }, {}, conf, who), /on hold/);
});

test('resume restarts the deadline from now and keeps the step', () => {
  const held = apply(doc(), P.holdOrder(doc(), { note: 'Out of stock' }, who, ist('2026-10-19T10:00:00')));
  const back = apply(held, P.resumeOrder(held, { note: 'Stock arrived' }, who, ist('2026-10-21T09:00:00')));
  assert.equal(P.isHeld(back), false);
  assert.equal(P.stepOf(back), 'slip');
  assert.equal(P.dueAt(back, conf).getTime(), ist('2026-10-21T12:00:00').getTime());
  assert.throws(() => P.resumeOrder(back, {}, who), /not on hold/);
  assert.match(back.log[back.log.length - 1].label, /Stock arrived/);
});

test('held orders are counted separately and are never overdue', () => {
  const late = doc({ orderId: 1 });
  const held = apply(doc({ orderId: 2 }), P.holdOrder(doc({ orderId: 2 }), { note: 'Waiting' }, who));
  const c = P.stepCounts([late, held], conf, ist('2026-10-25T10:00:00'));
  assert.equal(c.slip, 1); assert.equal(c.hold, 1); assert.equal(c.overdue, 1);
});

test('cancelling from the dispatch queue records reason and note', () => {
  const D = require('../src/lib/desk');
  const d = doc();
  const t = D.transition(d, 'cancel', { reason: 'Address not serviceable', note: 'Courier does not go there' }, D.DEFAULT_CONFIG, who);
  assert.equal(t.set.stage, 'cancelled'); assert.equal(t.set.cancel.fromStage, 'dispatch'); assert.equal(t.set.cancel.note, 'Courier does not go there');
  assert.throws(() => P.cleanNote('', { label: 'note' }), /note/);
});

// ------------------------------------------------------------ Shiprocket makes its own manifest
test('a Shiprocket order with an AWB skips the manifest step and goes to Order packed; nothing is saved as a manifest', () => {
  const d = apply(doc(), P.slipDone(doc(), conf, who, undefined, { provider: 'shiprocket', awb: 'SR1234567', courier: 'Delhivery Surface' }));
  assert.equal(P.eligibleForManifest(d), false); // never offered for "Schedule pickup / Manifest" here
  assert.equal(P.skipsManifest(d), true);
  const n = apply(d, P.manifestSkipped(d, who));
  assert.equal(n.dq.step, 'packed'); assert.equal(P.manifestOf(n), ''); assert.equal(P.manifestError(n), null);
  // Order packed is grouped by manifest now: a box with no manifest cannot be packed until its manifest is fetched
  assert.throws(() => P.packedDone(n, {}, conf, who), /not on a manifest/);
  const m = apply(n, P.manifestFetched(n, { manifestId: 'SR-77', courier: 'Delhivery Surface' }, who));
  assert.equal(apply(m, P.packedDone(m, {}, conf, who)).dq.step, 'handover');
});

test('a Shipway order is never skipped past Schedule pickup / Manifest, and a skip needs an AWB', () => {
  assert.equal(P.skipsManifest(slipWith()), false);
  assert.throws(() => P.manifestSkipped(slipWith(), who), /manifest is created here/);
});

// ------------------------------------------------------------ Schedule pickup / Manifest: part of a manifest or the query "Manifest Missing"
test('Schedule pickup / Manifest check: found = goes ahead to Pack Orders with the manifest saved and the query closed', () => {
  let d = slipWith();
  d = apply(d, P.manifestMissing(d, { reason: 'none' }, who));
  assert.equal(P.queryOf(d).type, 'manifest_missing');
  const t = P.manifestChecked(d, { manifestId: 'SR-9001', courier: 'Delhivery' }, who);
  const n = apply(d, t);
  assert.equal(P.stepOf(n), 'packed'); assert.equal(P.manifestOf(n), 'SR-9001'); assert.equal(P.queryOf(n), null);
  assert.throws(() => P.manifestChecked(d, {}, who), /No manifest id/);
  assert.throws(() => P.manifestChecked(n, { manifestId: 'x' }, who), /at “Pack Orders”/); // only from Schedule pickup / Manifest
});

test('Schedule pickup / Manifest check: not found = stays at Schedule pickup / Manifest with the query "Manifest Missing", raised once', () => {
  const d = slipWith();
  const t = P.manifestMissing(d, { reason: 'Shiprocket has no manifest for this order' }, who);
  const n = apply(d, t);
  assert.equal(P.stepOf(n), 'manifest'); assert.equal(P.queryOf(n).label, 'Manifest Missing'); assert.match(t.entries[0].label, /Manifest Missing/);
  const again = P.manifestMissing(n, {}, who);
  assert.deepEqual(again.set, {}); assert.deepEqual(again.entries, []); // asked again by the background check: no second query, no second log line
  assert.equal(P.stepCounts([n], conf).queries, 1);
});

test('a manifest the provider refused also raises "Manifest Missing", and a manifest later accepted closes it', () => {
  const d = slipWith();
  const r = apply(d, P.manifestRejected(d, { reason: 'Pincode not serviceable' }, who));
  assert.equal(P.queryOf(r).type, 'manifest_missing'); assert.match(P.queryOf(r).message, /Pincode/);
  assert.equal(P.queryOf(apply(r, P.manifestAssigned(r, { manifestId: 'm9', courier: 'Delhivery' }, who))), null);
});

// ------------------------------------------------------------ orders that are in a later step without an AWB come back to Generate label
test('an order without an AWB is brought back to Generate label from any later step', () => {
  for (const step of ['manifest', 'packed', 'handover']) {
    const d = doc({ dq: { step, stepAt: confirmed, provider: { name: 'shipway' }, manifest: { id: 'm1' }, query: { type: 'manifest_missing' } } });
    assert.equal(P.awbOf(d).awb, '');
    const n = apply(d, P.movedBack(d, 'slip', 'no AWB yet', who));
    assert.equal(P.stepOf(n), 'slip'); assert.equal(P.manifestOf(n), ''); assert.equal(P.queryOf(n), null); assert.equal(n.dq.awb, null);
    assert.match(n.log[n.log.length - 1].label, /Brought back to “Generate label”/);
  }
  assert.throws(() => P.movedBack(doc(), 'slip', 'x', who), /at “Generate label”/); // already there
  const held = doc({ dq: { step: 'packed', hold: { at: confirmed, note: 'n', step: 'packed' } } });
  assert.equal(apply(held, P.movedBack(held, 'slip', 'no AWB yet', who)).dq.hold.step, 'slip'); // a held order keeps its hold but at the right step
});

test('an order at Pack Orders that is on no manifest goes back to Schedule pickup / Manifest to be checked', () => {
  const d = doc({ dq: { step: 'packed', stepAt: confirmed, provider: { name: 'shiprocket' }, awb: { awb: 'SR1234567', courier: 'Delhivery' } } });
  const n = apply(d, P.movedBack(d, 'manifest', 'not on any manifest', who));
  assert.equal(P.stepOf(n), 'manifest'); assert.equal(P.awbOf(n).awb, 'SR1234567'); // its AWB is kept
});

test('a step that starts after 6 PM is due the next working day, so it is never overdue next morning', () => {
  const conf = { ...P.DEFAULT_DISPATCH_CONFIG, stages: { ...P.DEFAULT_DISPATCH_CONFIG.stages, handover: { dueTime: '21:00', dayOffset: 0, requirePhoto: true } } };
  const due = P.dueFor(ist('2026-10-19T18:30:00'), conf.stages.handover, conf); // Monday 6:30 PM, step cut-off 9 PM
  assert.equal(due.getTime(), ist('2026-10-20T21:00:00').getTime());
});

test('packing and handing over are no longer capped at 50 orders, and handover takes several images', () => {
  assert.ok(P.MAX_HANDOVER_BATCH > 50);
  assert.equal(P.MAX_MANIFEST_BATCH, 50);
  assert.ok(P.MAX_PHOTOS >= 20);
});
