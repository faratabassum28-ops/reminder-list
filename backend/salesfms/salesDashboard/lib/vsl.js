// VSL leads: read straight from the Tarot Mastery MasterSheet (LeadMasterSheet tab), cached for 5 minutes.
import mongoose from 'mongoose';
import { db } from '../../db.js';
import { Team } from '../../team.js';
import { fetchTab } from './sources.js';

const SHEET_ID = process.env.SD_VSL_SHEET_ID || '1bkWMhSekS4XAd4QCnanMXVJSSqhr5sQ495LMf54NY4c';
const TAB = process.env.SD_VSL_SHEET_TAB || 'LeadMasterSheet';
let cache = null;

const COLUMNS = {
  email: 'email', firstName: 'first name', lastName: 'last name', phone: 'phone', profession: 'profession',
  callSlot: 'call slot', state: 'state', source: 'ad source', campaign: 'campaign', adName: 'ad name',
  registered: 'registration date time', invest: 'willing to invest', start: 'when would you like to start',
};

// "26/11/2026 14:32:00" -> "202611261432" (sortable)
const sortKey = (v) => {
  const m = String(v).match(/(\d{1,2})\/(\d{1,2})\/(\d{4})(?:\s+(\d{1,2}):(\d{2}))?/);
  return m ? m[3] + [m[2], m[1], m[4] || 0, m[5] || 0].map((n) => String(n).padStart(2, '0')).join('') : '';
};

export function toLeads(matrix) {
  const [head = [], ...rows] = matrix;
  const headers = head.map((h) => String(h).replace(/\s+/g, ' ').trim().toLowerCase());
  const at = Object.entries(COLUMNS).map(([key, name]) => [key, headers.findIndex((h) => h.includes(name))]);
  if (at.find(([k]) => k === 'email')[1] < 0) throw new Error(`No "Email" column in the ${TAB} tab.`);
  return rows
    .map((r) => Object.fromEntries(at.map(([k, i]) => [k, String(r[i] ?? '').trim()])))
    // blank rows and the funnel test entries
    .filter((l) => (l.email || l.phone) && !/@funnelstraffic\.com$|^test@/i.test(l.email))
    .sort((a, b) => sortKey(b.registered).localeCompare(sortKey(a.registered)));
}

// ---- follow-ups: the sheet gives the lead, the database keeps the calls ----
const CLOSED = ['Already enrolled', 'Out of service', 'Invalid', 'Not interested', 'Wrong number'];
const OPEN = ['DNP', 'Call Later'];
const IST = 5.5 * 3600 * 1000;

const Call = db().models.VslFollowUp || db().model('VslFollowUp', new mongoose.Schema({
  key: { type: String, unique: true },
  calls: [{ _id: false, at: Date, status: String, note: String }],
  next: Date, // null = closed, nothing more to do
  assignedTo: String,
}));

// ---- assignment: auto = 1:1 (whoever has the fewest VSL leads gets the next one), manual = admin picks ----
const Settings = db().models.VslSettings || db().model('VslSettings', new mongoose.Schema({ mode: String, people: [String] }));

export const callerNames = async () => (await Team.callers()).map((u) => u.leadName || u.name);
export async function getAssignConfig() {
  const s = await Settings.findOne().lean();
  return { mode: s?.mode || 'auto', people: s?.people || [], callers: await callerNames() }; // no people ticked = all callers
}
export async function saveAssignConfig({ mode, people } = {}) {
  await Settings.updateOne({}, { mode: mode === 'manual' ? 'manual' : 'auto', people: Array.isArray(people) ? people.map(String) : [] }, { upsert: true });
}
export async function setAssignee({ key, assignedTo } = {}) {
  if (!key) throw new Error('Lead is missing.');
  await Call.updateOne({ key: String(key) }, { $set: { assignedTo: String(assignedTo || '') } }, { upsert: true });
}
export const assigneeOf = async (key) => (await Call.findOne({ key: String(key) }).lean())?.assignedTo || '';

let assigning = Promise.resolve(); // one run at a time, so two page loads cannot share out the same lead twice
function autoAssign(leads) {
  assigning = assigning.catch(() => {}).then(async () => {
    const cfg = await getAssignConfig();
    const pool = cfg.callers.filter((n) => !cfg.people.length || cfg.people.includes(n));
    if (cfg.mode !== 'auto' || !pool.length) return;
    const saved = new Map((await Call.find().lean()).map((c) => [c.key, c]));
    const load = new Map(pool.map((n) => [n, 0]));
    for (const l of leads) { const n = saved.get(keyOf(l))?.assignedTo; if (load.has(n)) load.set(n, load.get(n) + 1); }
    for (const l of [...leads].reverse()) { // oldest first
      const c = saved.get(keyOf(l));
      if (c?.assignedTo || (c?.calls?.length && !c.next)) continue;
      const [name] = [...load].sort((a, b) => a[1] - b[1])[0];
      await setAssignee({ key: keyOf(l), assignedTo: name });
      saved.set(keyOf(l), { ...c, assignedTo: name });
      load.set(name, load.get(name) + 1);
    }
  });
  return assigning;
}

const keyOf = (l) => (l.email || l.phone).toLowerCase();

// keep a due time inside 09:30 - 19:00 IST, never on a Sunday
function intoHours(date) {
  const d = new Date(+date + IST);
  const m = d.getUTCHours() * 60 + d.getUTCMinutes();
  if (m > 19 * 60) d.setUTCDate(d.getUTCDate() + 1);
  if (m > 19 * 60 || m < 9 * 60 + 30) d.setUTCHours(9, 30, 0, 0);
  if (d.getUTCDay() === 0) d.setUTCDate(d.getUTCDate() + 1);
  return new Date(+d - IST);
}

// first call is due when the lead registered
function firstDue(registered) {
  const k = sortKey(registered);
  if (!k) return intoHours(new Date());
  return intoHours(new Date(`${k.slice(0, 4)}-${k.slice(4, 6)}-${k.slice(6, 8)}T${k.slice(8, 10)}:${k.slice(10)}:00+05:30`));
}

let reading = null;
function readSheet() {
  reading ||= fetchTab(SHEET_ID, TAB)
    .then((m) => { cache = { at: Date.now(), leads: toLeads(m) }; })
    .finally(() => { reading = null; });
  return reading;
}

export async function getVslLeads(fresh) {
  if (fresh || !cache) await readSheet();
  else if (Date.now() - cache.at > 5 * 60 * 1000) readSheet().catch((e) => console.error('[vsl] refresh failed:', e.message)); // don't make the page wait
  await autoAssign(cache.leads);
  const saved = new Map((await Call.find().lean()).map((c) => [c.key, c]));
  return {
    leads: cache.leads.map((l) => {
      const c = saved.get(keyOf(l));
      const last = c?.calls?.at(-1);
      return { ...l, key: keyOf(l), assignedTo: c?.assignedTo || '', due: c?.calls?.length ? c.next : firstDue(l.registered), attempts: c?.calls?.length || 0, status: last?.status || '', note: last?.note || '' };
    }),
  };
}

export async function saveVslCall({ key, status, note, nextAt } = {}) {
  if (!key || ![...OPEN, ...CLOSED].includes(status)) throw new Error('Choose a call status.');
  if (status === 'Call Later' && !nextAt) throw new Error('Choose when to call again.');
  // no time chosen: try again tomorrow
  const next = CLOSED.includes(status) ? null : nextAt ? new Date(nextAt) : intoHours(new Date(Date.now() + 864e5));
  await Call.updateOne({ key: String(key) }, { $set: { next }, $push: { calls: { at: new Date(), status, note: String(note || '').slice(0, 500) } } }, { upsert: true });
}
